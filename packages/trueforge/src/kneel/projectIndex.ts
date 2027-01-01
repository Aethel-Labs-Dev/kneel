import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants, type Stats } from 'node:fs';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_CACHED_REPOS = 8;
export const MAX_INDEXED_FILES = 50_000;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_INDEX_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_STORED_LINES_PER_FILE = 1_500;
export const MAX_LINE_LENGTH = 2_000;
export const MAX_TERMS_PER_FILE = 500;
export const MAX_SYMBOLS_PER_FILE = 250;
export const MAX_REFS_PER_FILE = 300;
export const MAX_REF_LINES_PER_SYMBOL = 4;
export const MAX_EMBED_DIM = 256;
export const MAX_NEURAL_EMBED_BATCH = 64;
export const MAX_NEURAL_EMBED_FILES = 2_500;
export const MAX_CONTEXT_CHARS = 8_000;
export const MAX_SEARCH_RESULTS = 25;
export const MAX_PREVIEW_CHARS = 200;

const BINARY_PROBE_BYTES = 8_192;
const GIT_TIMEOUT_MS = 5_000;
const GIT_MAX_BUFFER = 32 * 1024 * 1024;
const RECENT_STAT_WINDOW_MS = 1_500;
const INDEX_IO_BATCH_SIZE = 32;
const MIN_SCORE_THRESHOLD = 0.25;
const BM25_K1 = 1.2;
const BM25_B = 0.75;

export interface ProjectSearchResult {
  path: string;
  line: number;
  preview: string;
  score: number;
}

export type SymbolKind =
  'function' | 'class' | 'interface' | 'type' | 'enum' | 'const' | 'method' | 'struct' | 'trait' | 'heading';

export interface ProjectSymbol {
  name: string;
  kind: SymbolKind;
  line: number;
  exported: boolean;
  signature: string;
}

export interface IndexDeltaStats {
  mode: 'git' | 'walk';
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  skippedSecret: number;
  skippedBinary: number;
  skippedSymlink: number;
  skippedOversize: number;
  skippedIgnored: number;
  skippedUnreadable: number;
  truncated: boolean;
}

export interface ProjectIndexStats {
  root: string;
  mode: 'git' | 'walk';
  gitHead: string | null;
  fileCount: number;
  symbolCount: number;
  storedBytes: number;
  edgeCount: number;
  truncated: boolean;
  lastDelta: IndexDeltaStats;
}

export interface DependencySnapshot {
  imports: string[];
  importedBy: string[];
}

export interface ProjectEmbeddingProvider {
  readonly id: string;
  readonly maxBatchSize?: number | undefined;
  embed(texts: readonly string[]): Promise<readonly Float32Array[]>;
}

export interface ProjectSearchOptions {
  embeddingProvider?: ProjectEmbeddingProvider | null | undefined;
}

interface ExtractedImport {
  specifier: string;
  line: number;
  names: string[];
  isTypeOnly: boolean;
}

interface FileFingerprint {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
}

interface IndexedFile {
  relPath: string;
  lowerPath: string;
  pathTokens: string[];
  isTest: boolean;
  isDoc: boolean;
  isConfig: boolean;
  fingerprint: FileFingerprint;
  contentHash: string;
  lineCount: number;
  storedBytes: number;
  lines: string[] | null;
  terms: Map<string, number>;
  rawTerms: Set<string>;
  concepts: Map<string, number>;
  docLength: number;
  embedding: Float32Array;
  neuralEmbedding?: Float32Array | null | undefined;
  neuralProviderId?: string | undefined;
  symbols: ProjectSymbol[];
  refs: Map<string, number[]>;
  rawImports: ExtractedImport[];
  priority: number;
}

interface SymbolLocation {
  path: string;
  name: string;
  kind: SymbolKind;
  line: number;
  exported: boolean;
  signature: string;
}

interface ReferenceLocation {
  path: string;
  lines: number[];
}

interface CandidateEntry {
  relPath: string;
  gitMode?: string | undefined;
}

interface RankedFile {
  doc: IndexedFile;
  score: number;
  lexicalScore: number;
  symbolScore: number;
  pathScore: number;
  semanticScore: number;
  graphScore: number;
  matchedSymbols: SymbolLocation[];
  matchedTerms: Set<string>;
  matchedStems: Set<string>;
  matchedConcepts: Set<string>;
  phraseMatched: boolean;
}

interface ParsedQuery {
  raw: string;
  lower: string;
  tokens: string[];
  stems: string[];
  identifiers: string[];
  concepts: Map<string, number>;
  embedding: Float32Array;
  wantsTests: boolean;
}

interface RepoIndex {
  canonicalRoot: string;
  mode: 'git' | 'walk';
  gitHead: string | null;
  gitRelToTop: string | null;
  lastDirtyPaths: Set<string>;
  files: Map<string, IndexedFile>;
  postings: Map<string, Map<string, number>>;
  termDocFreq: Map<string, number>;
  conceptPostings: Map<string, Map<string, number>>;
  conceptDocFreq: Map<string, number>;
  symbolDefs: Map<string, SymbolLocation[]>;
  symbolRefs: Map<string, ReferenceLocation[]>;
  forwardDeps: Map<string, string[]>;
  reverseDeps: Map<string, string[]>;
  totalDocLength: number;
  storedBytes: number;
  truncated: boolean;
  lastDelta: IndexDeltaStats;
}

interface IgnoreRule {
  pattern: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

const EXCLUDED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.parcel-cache',
  'coverage',
  '.nyc_output',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  'venv',
  'target',
  'vendor',
  '.gradle',
  '.terraform',
  '.serverless',
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.icns',
  '.tiff',
  '.tif',
  '.avif',
  '.heic',
  '.psd',
  '.ai',
  '.mp3',
  '.wav',
  '.ogg',
  '.flac',
  '.aac',
  '.m4a',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.wmv',
  '.flv',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.7z',
  '.rar',
  '.whl',
  '.gem',
  '.nupkg',
  '.jar',
  '.war',
  '.ear',
  '.aar',
  '.apk',
  '.ipa',
  '.deb',
  '.rpm',
  '.dmg',
  '.iso',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.a',
  '.lib',
  '.o',
  '.obj',
  '.class',
  '.pyc',
  '.pyo',
  '.wasm',
  '.node',
  '.bin',
  '.dat',
  '.elf',
  '.pdb',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.odt',
  '.ods',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.db-wal',
  '.db-shm',
  '.parquet',
  '.feather',
  '.arrow',
  '.pickle',
  '.pkl',
  '.npy',
  '.npz',
  '.safetensors',
  '.onnx',
  '.pt',
  '.pth',
  '.ckpt',
  '.gguf',
  '.lockb',
  '.map',
]);

const LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'cargo.lock',
  'poetry.lock',
  'composer.lock',
  'gemfile.lock',
  'go.sum',
  'pipfile.lock',
  'uv.lock',
]);

const SECRET_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.ppk',
  '.crt',
  '.cer',
  '.der',
  '.ovpn',
  '.kdbx',
  '.gpg',
  '.asc',
  '.p8',
  '.mobileprovision',
  '.tfstate',
  '.tfvars',
]);

const SECRET_BASENAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.htpasswd',
  '.pgpass',
  '.dockercfg',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'authorized_keys',
  'known_hosts',
  'master.key',
  'private.key',
  'server.key',
  'tls.key',
  'jwt.key',
  'encryption.key',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'secrets.toml',
  'secret.json',
  'secret.yaml',
  'secret.yml',
  'secret.toml',
  'credentials.json',
  'credentials.yaml',
  'credentials.yml',
  'credentials.toml',
  'aws-credentials',
  'aws_credentials',
]);

const SAFE_ENV_TEMPLATES = new Set(['.env.example', '.env.sample', '.env.template', '.env.schema']);

const SECRET_PATH_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.|$)/i,
  /(^|\/)(service[-_]?account|client[-_]?secret|gcp[-_]?key|aws[-_]?credentials)[^/]*\.(json|ya?ml|toml|ini|txt)$/i,
  /(^|\/)[^/]*[-_]credentials\.(json|ya?ml|toml)$/i,
  /\.tfstate(\.|$)/i,
  /\.tfvars(\.json)?$/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)(secrets?|credentials)\.(json|ya?ml|toml|ini)$/i,
];

const PRIVATE_KEY_HEADER_RE = /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|PGP\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----/;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
];

const JS_TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const PY_EXTENSIONS = new Set(['.py', '.pyi']);
const GO_EXTENSIONS = new Set(['.go']);
const RUST_EXTENSIONS = new Set(['.rs']);
const CLIKE_EXTENSIONS = new Set(['.java', '.kt', '.kts', '.cs', '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp']);
const DOC_EXTENSIONS = new Set(['.md', '.mdx', '.rst', '.txt', '.adoc']);
const CONFIG_EXTENSIONS = new Set(['.json', '.yaml', '.yml', '.toml', '.ini', '.xml']);

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'are',
  'but',
  'not',
  'you',
  'all',
  'can',
  'had',
  'her',
  'was',
  'one',
  'our',
  'out',
  'has',
  'his',
  'how',
  'its',
  'may',
  'new',
  'now',
  'old',
  'see',
  'two',
  'way',
  'who',
  'did',
  'get',
  'let',
  'put',
  'say',
  'she',
  'too',
  'use',
  'with',
  'this',
  'that',
  'from',
  'they',
  'have',
  'will',
  'what',
  'when',
  'where',
  'which',
  'while',
  'into',
  'does',
  'been',
  'more',
  'some',
  'than',
  'then',
  'them',
  'your',
  'also',
  'just',
  'only',
  'over',
  'such',
  'each',
  'both',
  'about',
  'after',
  'there',
  'their',
  'these',
  'those',
  'could',
  'would',
  'should',
  'using',
  'const',
  'var',
  'function',
  'return',
  'import',
  'export',
  'default',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
  'void',
  'super',
  'self',
  'none',
  'else',
  'elif',
  'case',
  'break',
  'continue',
  'switch',
  'try',
  'catch',
  'finally',
  'throw',
  'throws',
  'typeof',
  'instanceof',
  'public',
  'private',
  'protected',
  'readonly',
  'static',
  'abstract',
  'extends',
  'implements',
  'interface',
  'class',
  'struct',
  'enum',
  'type',
  'string',
  'number',
  'boolean',
  'object',
  'any',
  'unknown',
  'never',
  'def',
  'fn',
  'pass',
  'lambda',
  'yield',
  'func',
  'package',
  'pub',
  'impl',
  'trait',
  'match',
  'mut',
]);

const CODE_KEYWORDS = new Set([
  ...STOPWORDS,
  'as',
  'at',
  'be',
  'by',
  'do',
  'fn',
  'go',
  'if',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'to',
  'up',
  'console',
  'promise',
  'array',
  'record',
  'map',
  'set',
  'error',
  'math',
  'date',
  'json',
  'boolean',
  'length',
  'prototype',
  'toString',
  'valueOf',
  'constructor',
  'require',
  'module',
  'exports',
  'process',
  'window',
  'document',
  'global',
]);

const CONCEPT_GROUPS: Readonly<Record<string, readonly string[]>> = {
  auth: [
    'auth',
    'authenticate',
    'authentication',
    'authorize',
    'authorization',
    'login',
    'logout',
    'signin',
    'signup',
    'oauth',
    'oidc',
    'jwt',
    'token',
    'session',
    'credential',
    'credentials',
    'password',
    'passwd',
    'bearer',
    'cookie',
    'rbac',
    'permission',
    'role',
    'acl',
    'scope',
    'sso',
  ],
  security: [
    'security',
    'secret',
    'secrets',
    'redact',
    'sanitize',
    'escape',
    'xss',
    'csrf',
    'injection',
    'encrypt',
    'decrypt',
    'cipher',
    'hash',
    'digest',
    'hmac',
    'signature',
    'tls',
    'ssl',
    'cert',
    'symlink',
    'traversal',
    'policy',
    'guard',
    'audit',
    'verify',
  ],
  database: [
    'db',
    'database',
    'sql',
    'sqlite',
    'postgres',
    'postgresql',
    'mysql',
    'redis',
    'mongo',
    'query',
    'table',
    'schema',
    'migration',
    'migrate',
    'transaction',
    'repository',
    'dao',
    'orm',
    'kysely',
    'prisma',
    'drizzle',
    'row',
    'column',
  ],
  http: [
    'http',
    'https',
    'api',
    'rest',
    'route',
    'router',
    'endpoint',
    'handler',
    'controller',
    'middleware',
    'request',
    'response',
    'status',
    'header',
    'cors',
    'webhook',
    'fetch',
    'client',
    'server',
    'socket',
    'websocket',
    'grpc',
    'sse',
    'stream',
  ],
  error: [
    'error',
    'err',
    'exception',
    'throw',
    'catch',
    'fail',
    'failure',
    'fault',
    'retry',
    'backoff',
    'timeout',
    'fallback',
    'recover',
    'recovery',
    'reconcile',
    'crash',
    'restart',
    'panic',
    'abort',
    'cancel',
  ],
  cache: [
    'cache',
    'caching',
    'memo',
    'memoize',
    'lru',
    'ttl',
    'evict',
    'eviction',
    'invalidate',
    'invalidation',
    'stale',
    'warm',
    'buffer',
    'pool',
  ],
  search: [
    'search',
    'find',
    'lookup',
    'index',
    'indexing',
    'rank',
    'ranking',
    'score',
    'scoring',
    'relevance',
    'retrieve',
    'retrieval',
    'semantic',
    'embedding',
    'embeddings',
    'vector',
    'similarity',
    'cosine',
    'bm25',
    'tfidf',
    'tokenize',
    'tokenizer',
  ],
  file: [
    'file',
    'files',
    'filesystem',
    'fs',
    'path',
    'dir',
    'directory',
    'folder',
    'read',
    'write',
    'save',
    'load',
    'open',
    'close',
    'stat',
    'lstat',
    'watch',
    'glob',
    'walk',
    'tree',
    'upload',
    'download',
    'artifact',
    'storage',
    'blob',
  ],
  git: [
    'git',
    'repo',
    'repository',
    'commit',
    'branch',
    'diff',
    'status',
    'head',
    'tracked',
    'untracked',
    'ignore',
    'gitignore',
    'worktree',
    'checkout',
    'merge',
    'blame',
    'patch',
  ],
  test: [
    'test',
    'tests',
    'testing',
    'spec',
    'specs',
    'assert',
    'expect',
    'mock',
    'stub',
    'spy',
    'fixture',
    'fixtures',
    'suite',
    'verification',
    'unit',
    'integration',
    'e2e',
    'smoke',
  ],
  ui: [
    'ui',
    'view',
    'page',
    'component',
    'render',
    'layout',
    'style',
    'css',
    'html',
    'dom',
    'browser',
    'button',
    'form',
    'input',
    'modal',
    'dialog',
    'toast',
    'theme',
    'panel',
    'sidebar',
    'chat',
    'message',
    'thread',
    'timeline',
  ],
  state: [
    'state',
    'store',
    'reducer',
    'action',
    'dispatch',
    'event',
    'events',
    'emit',
    'subscribe',
    'listener',
    'notify',
    'sync',
    'snapshot',
    'persist',
    'durable',
    'journal',
    'ledger',
    'record',
  ],
  config: [
    'config',
    'configure',
    'configuration',
    'setting',
    'settings',
    'option',
    'options',
    'env',
    'environment',
    'flag',
    'param',
    'parameter',
    'manifest',
    'default',
    'override',
    'bootstrap',
    'init',
    'initialize',
  ],
  queue: [
    'queue',
    'job',
    'task',
    'worker',
    'scheduler',
    'schedule',
    'cron',
    'async',
    'background',
    'concurrent',
    'parallel',
    'mutex',
    'lock',
    'semaphore',
    'throttle',
    'debounce',
    'batch',
  ],
  billing: [
    'billing',
    'payment',
    'pay',
    'charge',
    'invoice',
    'subscription',
    'plan',
    'tier',
    'price',
    'pricing',
    'checkout',
    'stripe',
    'quota',
    'credit',
    'usage',
    'meter',
    'refund',
    'receipt',
  ],
  metrics: [
    'metric',
    'metrics',
    'telemetry',
    'trace',
    'span',
    'log',
    'logger',
    'logging',
    'monitor',
    'monitoring',
    'health',
    'healthcheck',
    'readiness',
    'liveness',
    'observe',
    'observability',
    'alert',
    'prometheus',
    'otel',
    'sentry',
    'debug',
  ],
  consent: [
    'consent',
    'approve',
    'approval',
    'reject',
    'rejection',
    'confirm',
    'confirmation',
    'decision',
    'pending',
    'expire',
    'expired',
    'review',
    'gate',
  ],
  agent: [
    'agent',
    'llm',
    'model',
    'prompt',
    'completion',
    'tool',
    'mcp',
    'turn',
    'context',
    'memory',
    'conversation',
    'reasoning',
    'instruction',
    'capability',
    'sandbox',
    'orchestrate',
    'orchestration',
    'delegate',
    'subagent',
  ],
  dependency: [
    'dep',
    'deps',
    'dependency',
    'dependencies',
    'import',
    'imports',
    'export',
    'exports',
    'module',
    'package',
    'graph',
    'caller',
    'callee',
    'reference',
    'references',
    'usage',
    'link',
    'resolve',
    'bundle',
  ],
  parse: [
    'parse',
    'parser',
    'ast',
    'syntax',
    'lex',
    'lexer',
    'grammar',
    'extract',
    'extractor',
    'serialize',
    'deserialize',
    'encode',
    'decode',
    'format',
    'transform',
    'convert',
    'json',
    'yaml',
    'toml',
    'xml',
    'markdown',
    'regex',
  ],
  user: [
    'user',
    'users',
    'account',
    'profile',
    'member',
    'team',
    'org',
    'organization',
    'tenant',
    'workspace',
    'project',
    'owner',
    'operator',
    'admin',
    'subject',
    'identity',
    'email',
    'notification',
  ],
  math: [
    'math',
    'calc',
    'calculate',
    'compute',
    'sum',
    'avg',
    'average',
    'mean',
    'median',
    'count',
    'total',
    'rate',
    'ratio',
    'percent',
    'statistics',
    'discount',
    'tax',
    'subtotal',
    'rounding',
  ],
  date: [
    'date',
    'time',
    'timestamp',
    'duration',
    'interval',
    'clock',
    'utc',
    'iso',
    'timezone',
    'delay',
    'wait',
    'deadline',
    'expiry',
  ],
  validate: [
    'validate',
    'validation',
    'validator',
    'verify',
    'verification',
    'check',
    'sanitize',
    'normalize',
    'canonical',
    'canonicalize',
    'constraint',
    'rule',
    'zod',
    'lint',
    'strict',
  ],
  network: [
    'net',
    'network',
    'dns',
    'ip',
    'host',
    'port',
    'proxy',
    'tunnel',
    'tcp',
    'udp',
    'url',
    'uri',
    'origin',
    'redirect',
    'limiter',
  ],
};

// Reverse index: token/stem -> list of concept IDs.
const TOKEN_TO_CONCEPTS: Map<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  const add = (key: string, concept: string) => {
    const existing = map.get(key);
    if (existing) {
      if (!existing.includes(concept)) {
        existing.push(concept);
      }
    } else {
      map.set(key, [concept]);
    }
  };
  for (const [concept, words] of Object.entries(CONCEPT_GROUPS)) {
    add(concept, concept);
    add(stemToken(concept), concept);
    for (const word of words) {
      add(word, concept);
      add(stemToken(word), concept);
    }
  }
  return map;
})();

// Bounded LRU map of canonical root -> RepoIndex.
const repoCache = new Map<string, RepoIndex>();

function touchRepoCache(key: string, value: RepoIndex): void {
  if (repoCache.has(key)) {
    repoCache.delete(key);
  }
  repoCache.set(key, value);
  while (repoCache.size > MAX_CACHED_REPOS) {
    const oldest = repoCache.keys().next();
    if (oldest.done) {
      break;
    }
    repoCache.delete(oldest.value);
  }
}

export function clearProjectIndexCache(root?: string): void {
  if (root === undefined) {
    repoCache.clear();
    return;
  }
  const resolved = path.resolve(root);
  repoCache.delete(resolved);
  for (const key of repoCache.keys()) {
    if (key === resolved || key === root) {
      repoCache.delete(key);
    }
  }
}

function emptyDelta(mode: 'git' | 'walk'): IndexDeltaStats {
  return {
    mode,
    added: 0,
    updated: 0,
    removed: 0,
    unchanged: 0,
    skippedSecret: 0,
    skippedBinary: 0,
    skippedSymlink: 0,
    skippedOversize: 0,
    skippedIgnored: 0,
    skippedUnreadable: 0,
    truncated: false,
  };
}

function toPosix(relPath: string): string {
  return relPath.split(path.sep).join('/');
}

function normalizeRelPath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  if (cleaned.length === 0 || cleaned.includes('\0') || path.isAbsolute(cleaned) || cleaned.startsWith('/')) {
    return null;
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      return null;
    }
  }
  return segments.join('/');
}

function isExcludedDirName(name: string): boolean {
  return EXCLUDED_DIRS.has(name.toLowerCase());
}

function hasExcludedDirSegment(relPath: string): boolean {
  const segments = relPath.split('/');
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (seg !== undefined && isExcludedDirName(seg)) {
      return true;
    }
  }
  return false;
}

function isSecretPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  if (SAFE_ENV_TEMPLATES.has(base)) {
    return false;
  }
  if (SECRET_BASENAMES.has(base)) {
    return true;
  }
  const ext = path.posix.extname(base);
  if (SECRET_EXTENSIONS.has(ext)) {
    return true;
  }
  for (const pattern of SECRET_PATH_PATTERNS) {
    if (pattern.test(lower)) {
      return true;
    }
  }
  return false;
}

function isBinaryOrNoisyPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  const base = path.posix.basename(lower);
  if (LOCKFILE_BASENAMES.has(base)) {
    return true;
  }
  if (base.endsWith('.min.js') || base.endsWith('.min.css') || base.endsWith('.bundle.js')) {
    return true;
  }
  const ext = path.posix.extname(base);
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }
  return false;
}

function isTestPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return (
    /(^|\/)(__tests__|tests?|spec|specs|fixtures?)(\/|$)/.test(lower) ||
    /\.(test|spec)\.[^./]+$/.test(lower) ||
    /(^|\/)test_[^/]+\.py$/.test(lower) ||
    /_test\.(go|py|rs)$/.test(lower)
  );
}

function computeFilePriority(relPath: string, size: number): number {
  let priority = 100;
  const ext = path.posix.extname(relPath).toLowerCase();
  if (JS_TS_EXTENSIONS.has(ext) || PY_EXTENSIONS.has(ext) || GO_EXTENSIONS.has(ext) || RUST_EXTENSIONS.has(ext)) {
    priority += 40;
  } else if (CLIKE_EXTENSIONS.has(ext)) {
    priority += 30;
  } else if (DOC_EXTENSIONS.has(ext)) {
    priority += 10;
  } else if (CONFIG_EXTENSIONS.has(ext)) {
    priority += 5;
  }
  if (isTestPath(relPath)) {
    priority -= 15;
  }
  if (size > 64 * 1024) {
    priority -= 15;
  }
  return priority;
}

function redactSecrets(text: string): string {
  let result = text;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    result = result.replace(pattern, '[REDACTED]');
  }
  return result;
}

function isProbablyBinaryBuffer(buffer: Buffer): boolean {
  const len = Math.min(buffer.length, BINARY_PROBE_BYTES);
  if (len === 0) {
    return false;
  }
  let controlCount = 0;
  for (let i = 0; i < len; i++) {
    const byte = buffer[i];
    if (byte === undefined) {
      continue;
    }
    if (byte === 0) {
      return true;
    }
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13 && byte !== 12 && byte !== 11) {
      controlCount++;
    }
  }
  if (controlCount / len > 0.1) {
    return true;
  }
  // Check UTF-8 validity on the probe, trimming up to 3 trailing incomplete multibyte bytes.
  let probeEnd = len;
  while (probeEnd > 0 && probeEnd >= len - 3) {
    const b = buffer[probeEnd - 1];
    if (b === undefined || (b & 0xc0) !== 0x80) {
      if (b !== undefined && (b & 0x80) !== 0) {
        probeEnd--;
      }
      break;
    }
    probeEnd--;
  }
  if (probeEnd > 0) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, probeEnd));
    } catch {
      return true;
    }
  }
  return false;
}

function stemToken(raw: string): string {
  const w = raw.toLowerCase();
  if (w.length < 4) {
    return w;
  }
  if (w.endsWith('ization') && w.length > 9) {
    return w.slice(0, -7) + 'iz';
  }
  if (w.endsWith('ation') && w.length > 7) {
    return w.slice(0, -5);
  }
  if (w.endsWith('ition') && w.length > 7) {
    return w.slice(0, -5);
  }
  if (w.endsWith('ting') && w.length > 6 && w[w.length - 5] === w[w.length - 6]) {
    return w.slice(0, -4);
  }
  if (w.endsWith('ing') && w.length > 5) {
    return w.slice(0, -3);
  }
  if (w.endsWith('ment') && w.length > 6) {
    return w.slice(0, -4);
  }
  if (w.endsWith('ness') && w.length > 6) {
    return w.slice(0, -4);
  }
  if (w.endsWith('ator') && w.length > 6) {
    return w.slice(0, -4);
  }
  if (w.endsWith('ies') && w.length > 5) {
    return w.slice(0, -3) + 'y';
  }
  if (w.endsWith('ied') && w.length > 5) {
    return w.slice(0, -3) + 'y';
  }
  if (w.endsWith('ed') && w.length > 4) {
    return w.slice(0, -2);
  }
  if (w.endsWith('es') && w.length > 4) {
    return w.slice(0, -2);
  }
  if (w.endsWith('er') && w.length > 4) {
    return w.slice(0, -2);
  }
  if (w.endsWith('ly') && w.length > 4) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) {
    return w.slice(0, -1);
  }
  return w;
}

function splitIdentifierParts(text: string): string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-./\\:@#$%^&*()+=[\]{}|;:'",<>?!~`]+/g, ' ');
  const out: string[] = [];
  for (const part of spaced.split(/\s+/)) {
    const lower = part.toLowerCase();
    if (lower.length >= 2 && lower.length <= 64) {
      out.push(lower);
    }
  }
  return out;
}

function extractRawIdentifiers(text: string): string[] {
  const matches = text.match(/[A-Za-z_][A-Za-z0-9_]{1,63}/g);
  return matches ?? [];
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function addHashedFeature(vec: Float32Array, feature: string, weight: number): void {
  const h = fnv1a32(feature);
  const idx = h % MAX_EMBED_DIM;
  const sign = (h & 0x80000000) === 0 ? 1 : -1;
  vec[idx] = (vec[idx] ?? 0) + sign * weight;
}

function normalizeVector(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (const v of vec) {
    sumSq += v * v;
  }
  if (sumSq > 0) {
    const inv = 1 / Math.sqrt(sumSq);
    for (let i = 0; i < vec.length; i++) {
      vec[i] = (vec[i] ?? 0) * inv;
    }
  }
  return vec;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

const MAX_NEURAL_VECTOR_CACHE = 50_000;
const MAX_QUERY_VECTOR_CACHE = 256;
const neuralVectorCache = new Map<string, Float32Array>();
const queryVectorCache = new Map<string, Float32Array>();
let registeredEmbeddingProvider: ProjectEmbeddingProvider | null | undefined;

function toNormalizedFloat32(values: readonly number[] | Float32Array): Float32Array {
  const vec = values instanceof Float32Array ? new Float32Array(values) : Float32Array.from(values);
  return normalizeVector(vec);
}

/** Register a process-wide neural embedding provider (or pass null to disable). */
export function registerProjectEmbeddingProvider(provider: ProjectEmbeddingProvider | null | undefined): void {
  registeredEmbeddingProvider = provider ?? null;
  queryVectorCache.clear();
}

export function getProjectEmbeddingProvider(): ProjectEmbeddingProvider | null {
  if (registeredEmbeddingProvider !== undefined) {
    return registeredEmbeddingProvider;
  }
  const envUrl = process.env['KNEEL_EMBEDDING_URL']?.trim();
  const envModel = process.env['KNEEL_EMBEDDING_MODEL']?.trim();
  if (envUrl && envModel) {
    const apiKey = process.env['KNEEL_EMBEDDING_API_KEY']?.trim();
    return createOpenAICompatibleEmbeddingProvider({
      endpointUrl: envUrl,
      model: envModel,
      ...(apiKey ? { apiKey } : {}),
    });
  }
  return null;
}

/** Create an OpenAI-compatible `/embeddings` HTTP client for semantic repo search. */
export function createOpenAICompatibleEmbeddingProvider(options: {
  endpointUrl: string;
  model: string;
  apiKey?: string | undefined;
  headers?: Record<string, string> | undefined;
  maxBatchSize?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}): ProjectEmbeddingProvider {
  const fetchFn = options.fetchImpl ?? fetch;
  const maxBatch = Math.max(1, Math.min(options.maxBatchSize ?? MAX_NEURAL_EMBED_BATCH, 256));
  return {
    id: `openai-compat:${options.endpointUrl}:${options.model}`,
    maxBatchSize: maxBatch,
    async embed(texts: readonly string[]): Promise<readonly Float32Array[]> {
      if (texts.length === 0) {
        return [];
      }
      const response = await fetchFn(options.endpointUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          ...options.headers,
        },
        body: JSON.stringify({
          model: options.model,
          input: [...texts],
        }),
      });
      if (!response.ok) {
        throw new Error(`Embedding request failed with status ${String(response.status)}`);
      }
      const payload = (await response.json()) as {
        data?: { index?: number; embedding?: number[] }[];
      };
      const items = Array.isArray(payload.data) ? payload.data : [];
      const sorted = [...items].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      return sorted.map(item => toNormalizedFloat32(Array.isArray(item.embedding) ? item.embedding : []));
    },
  };
}

function summarizeFileForEmbedding(doc: IndexedFile): string {
  const symbolSummary = doc.symbols
    .slice(0, 12)
    .map(s => `${s.kind} ${s.name}`)
    .join(', ');
  const conceptSummary = Array.from(doc.concepts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([concept]) => concept)
    .join(', ');
  const termSummary = Array.from(doc.terms.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 24)
    .map(([term]) => term)
    .join(' ');
  const headerLines = doc.lines ? doc.lines.slice(0, 8).join(' ').slice(0, 400) : '';
  return [
    `file: ${doc.relPath}`,
    symbolSummary ? `symbols: ${symbolSummary}` : '',
    conceptSummary ? `concepts: ${conceptSummary}` : '',
    termSummary ? `terms: ${termSummary}` : '',
    headerLines ? `preview: ${headerLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function cacheNeuralVector(key: string, vec: Float32Array): void {
  if (neuralVectorCache.size >= MAX_NEURAL_VECTOR_CACHE) {
    const oldest = neuralVectorCache.keys().next().value;
    if (oldest !== undefined) {
      neuralVectorCache.delete(oldest);
    }
  }
  neuralVectorCache.set(key, vec);
}

async function ensureNeuralEmbeddingsForIndex(index: RepoIndex, provider: ProjectEmbeddingProvider): Promise<void> {
  const pending: IndexedFile[] = [];
  for (const doc of index.files.values()) {
    if (doc.neuralProviderId === provider.id && doc.neuralEmbedding != null) {
      continue;
    }
    const cacheKey = `${provider.id}:${doc.contentHash}`;
    const cached = neuralVectorCache.get(cacheKey);
    if (cached !== undefined) {
      doc.neuralEmbedding = cached;
      doc.neuralProviderId = provider.id;
      continue;
    }
    pending.push(doc);
  }
  if (pending.length === 0) {
    return;
  }
  // Embed highest-priority files first so massive monorepos stay fast on cold queries.
  pending.sort((a, b) => b.priority - a.priority || a.relPath.localeCompare(b.relPath));
  const capped = pending.slice(0, MAX_NEURAL_EMBED_FILES);
  const batchSize = Math.max(1, Math.min(provider.maxBatchSize ?? MAX_NEURAL_EMBED_BATCH, 256));
  for (let i = 0; i < capped.length; i += batchSize) {
    const slice = capped.slice(i, i + batchSize);
    const inputs = slice.map(summarizeFileForEmbedding);
    const vectors = await provider.embed(inputs);
    for (let j = 0; j < slice.length; j++) {
      const doc = slice[j];
      const vec = vectors[j];
      if (!doc || !vec || vec.length === 0) {
        continue;
      }
      const normalized = normalizeVector(new Float32Array(vec));
      doc.neuralEmbedding = normalized;
      doc.neuralProviderId = provider.id;
      cacheNeuralVector(`${provider.id}:${doc.contentHash}`, normalized);
    }
  }
}

async function resolveQueryNeuralEmbedding(
  query: string,
  provider: ProjectEmbeddingProvider,
): Promise<Float32Array | null> {
  const cacheKey = `${provider.id}:${query.trim()}`;
  const cached = queryVectorCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const [rawVec] = await provider.embed([query]);
  if (!rawVec || rawVec.length === 0) {
    return null;
  }
  const normalized = normalizeVector(new Float32Array(rawVec));
  if (queryVectorCache.size >= MAX_QUERY_VECTOR_CACHE) {
    const oldest = queryVectorCache.keys().next().value;
    if (oldest !== undefined) {
      queryVectorCache.delete(oldest);
    }
  }
  queryVectorCache.set(cacheKey, normalized);
  return normalized;
}

function buildEmbedding(
  terms: Map<string, number>,
  concepts: Map<string, number>,
  pathTokens: string[],
  symbols: ProjectSymbol[],
): Float32Array {
  const vec = new Float32Array(MAX_EMBED_DIM);
  for (const [term, count] of terms) {
    const w = 1 + Math.log1p(count);
    addHashedFeature(vec, `t:${term}`, w);
    addHashedFeature(vec, `s:${stemToken(term)}`, w * 0.7);
    if (term.length >= 4) {
      const capped = term.slice(0, 20);
      for (let i = 0; i <= capped.length - 4; i++) {
        addHashedFeature(vec, `g:${capped.slice(i, i + 4)}`, w * 0.25);
      }
    }
  }
  for (const [concept, weight] of concepts) {
    addHashedFeature(vec, `c:${concept}`, Math.min(weight, 6) * 1.4);
  }
  for (const tok of pathTokens) {
    addHashedFeature(vec, `p:${tok}`, 1.2);
  }
  for (let i = 0; i < pathTokens.length - 1; i++) {
    const a = pathTokens[i];
    const b = pathTokens[i + 1];
    if (a && b) {
      addHashedFeature(vec, `pb:${a}_${b}`, 0.7);
    }
  }
  for (const sym of symbols) {
    const lower = sym.name.toLowerCase();
    addHashedFeature(vec, `sym:${lower}`, sym.exported ? 2.0 : 1.3);
    const parts = splitIdentifierParts(sym.name);
    for (const part of parts) {
      addHashedFeature(vec, `sp:${part}`, 0.9);
    }
  }
  return normalizeVector(vec);
}

function buildQueryEmbedding(parsed: Omit<ParsedQuery, 'embedding'>): Float32Array {
  const vec = new Float32Array(MAX_EMBED_DIM);
  for (const tok of parsed.tokens) {
    addHashedFeature(vec, `t:${tok}`, 1.5);
    addHashedFeature(vec, `sym:${tok}`, 0.8);
    addHashedFeature(vec, `p:${tok}`, 0.8);
    if (tok.length >= 4) {
      const capped = tok.slice(0, 20);
      for (let i = 0; i <= capped.length - 4; i++) {
        addHashedFeature(vec, `g:${capped.slice(i, i + 4)}`, 0.3);
      }
    }
  }
  for (const stem of parsed.stems) {
    addHashedFeature(vec, `s:${stem}`, 1.1);
  }
  for (const id of parsed.identifiers) {
    addHashedFeature(vec, `sym:${id.toLowerCase()}`, 1.4);
  }
  for (const [concept, weight] of parsed.concepts) {
    addHashedFeature(vec, `c:${concept}`, Math.min(weight, 4) * 1.8);
  }
  return normalizeVector(vec);
}

function expandConcepts(tokens: Iterable<string>): Map<string, number> {
  const concepts = new Map<string, number>();
  for (const raw of tokens) {
    const lower = raw.toLowerCase();
    const stem = stemToken(lower);
    const direct = TOKEN_TO_CONCEPTS.get(lower);
    const stemmed = stem !== lower ? TOKEN_TO_CONCEPTS.get(stem) : undefined;
    if (direct) {
      for (const c of direct) {
        concepts.set(c, (concepts.get(c) ?? 0) + 1);
      }
    }
    if (stemmed) {
      for (const c of stemmed) {
        if (!direct?.includes(c)) {
          concepts.set(c, (concepts.get(c) ?? 0) + 0.85);
        }
      }
    }
  }
  return concepts;
}

/**
 * Replace comments and (optionally) string literals with spaces while keeping newlines
 * so line numbers remain exact during symbol and reference extraction.
 */
function maskSource(content: string, style: 'c' | 'py', maskStrings: boolean): string {
  const out = new Array<string>(content.length);
  const len = content.length;
  let i = 0;
  while (i < len) {
    const ch = content[i] ?? '';
    const next = content[i + 1] ?? '';

    if (style === 'c') {
      if (ch === '/' && next === '/') {
        while (i < len && content[i] !== '\n') {
          out[i] = ' ';
          i++;
        }
        continue;
      }
      if (ch === '/' && next === '*') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
        while (i < len) {
          if (content[i] === '*' && content[i + 1] === '/') {
            out[i] = ' ';
            out[i + 1] = ' ';
            i += 2;
            break;
          }
          out[i] = content[i] === '\n' ? '\n' : ' ';
          i++;
        }
        continue;
      }
      if (maskStrings && (ch === '"' || ch === "'" || ch === '`')) {
        const quote = ch;
        out[i] = ' ';
        i++;
        while (i < len) {
          const c = content[i] ?? '';
          if (c === '\\') {
            out[i] = ' ';
            if (i + 1 < len) {
              out[i + 1] = content[i + 1] === '\n' ? '\n' : ' ';
              i += 2;
            } else {
              i++;
            }
            continue;
          }
          out[i] = c === '\n' ? '\n' : ' ';
          i++;
          if (c === quote) {
            break;
          }
        }
        continue;
      }
    } else {
      if (ch === '#') {
        while (i < len && content[i] !== '\n') {
          out[i] = ' ';
          i++;
        }
        continue;
      }
      if (maskStrings && (ch === '"' || ch === "'")) {
        const triple = next === ch && content[i + 2] === ch;
        if (triple) {
          out[i] = ' ';
          out[i + 1] = ' ';
          out[i + 2] = ' ';
          i += 3;
          while (i < len) {
            if (content[i] === ch && content[i + 1] === ch && content[i + 2] === ch) {
              out[i] = ' ';
              out[i + 1] = ' ';
              out[i + 2] = ' ';
              i += 3;
              break;
            }
            out[i] = content[i] === '\n' ? '\n' : ' ';
            i++;
          }
          continue;
        }
        out[i] = ' ';
        i++;
        while (i < len) {
          const c = content[i] ?? '';
          if (c === '\\') {
            out[i] = ' ';
            if (i + 1 < len) {
              out[i + 1] = content[i + 1] === '\n' ? '\n' : ' ';
              i += 2;
            } else {
              i++;
            }
            continue;
          }
          out[i] = c === '\n' ? '\n' : ' ';
          i++;
          if (c === ch || c === '\n') {
            break;
          }
        }
        continue;
      }
    }

    out[i] = ch;
    i++;
  }
  return out.join('');
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}

function extractSymbolsAndImports(
  relPath: string,
  content: string,
  lines: string[],
): {
  symbols: ProjectSymbol[];
  imports: ExtractedImport[];
  refs: Map<string, number[]>;
} {
  const ext = path.posix.extname(relPath).toLowerCase();
  const symbols: ProjectSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const defLineByLower = new Map<string, Set<number>>();
  const pushSymbol = (sym: ProjectSymbol) => {
    if (symbols.length >= MAX_SYMBOLS_PER_FILE) {
      return;
    }
    if (sym.name.length < 2 || sym.name.length > 80) {
      return;
    }
    const lower = sym.name.toLowerCase();
    const existingLines = defLineByLower.get(lower);
    if (existingLines?.has(sym.line)) {
      return;
    }
    if (existingLines) {
      existingLines.add(sym.line);
    } else {
      defLineByLower.set(lower, new Set([sym.line]));
    }
    symbols.push({
      ...sym,
      signature: redactSecrets(sym.signature.trim()).slice(0, 140),
    });
  };

  let codeOnlyText = '';

  if (JS_TS_EXTENSIONS.has(ext)) {
    const noComments = maskSource(content, 'c', false);
    codeOnlyText = maskSource(content, 'c', true);

    // Imports / re-exports
    const importRe = /(?:^|\n)[ \t]*(import|export)\s+(type\s+)?(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(noComments)) !== null) {
      const specifier = match[4];
      if (!specifier) {
        continue;
      }
      const line = lineNumberAt(noComments, match.index + (match[0].startsWith('\n') ? 1 : 0));
      const clause = match[3] ?? '';
      const names = clause
        ? extractRawIdentifiers(clause.replace(/\bas\s+\w+/g, ' '))
            .filter(n => !CODE_KEYWORDS.has(n.toLowerCase()))
            .slice(0, 20)
        : [];
      imports.push({
        specifier,
        line,
        names,
        isTypeOnly: Boolean(match[2]),
      });
    }

    const reqRe = /\b(?:require|import)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    while ((match = reqRe.exec(noComments)) !== null) {
      const specifier = match[1];
      if (!specifier) {
        continue;
      }
      imports.push({
        specifier,
        line: lineNumberAt(noComments, match.index),
        names: [],
        isTypeOnly: false,
      });
    }

    // Declarations
    const declLines = codeOnlyText.split('\n');
    for (let i = 0; i < declLines.length; i++) {
      const rawLine = lines[i] ?? '';
      const lineText = declLines[i] ?? '';
      const lineNum = i + 1;
      const trimmed = lineText.trim();
      if (trimmed.length === 0) {
        continue;
      }

      let m = /^(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*[<(]/.exec(
        trimmed,
      );
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'function', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'class', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'interface', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*=/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'type', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'enum', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m =
        /^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.exec(
          trimmed,
        );
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'function', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(export\s+)const\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'const', line: lineNum, exported: true, signature: rawLine });
        continue;
      }
      m =
        /^(?:(?:public|private|protected|static|readonly|override|async)\s+)+([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^)]*\)\s*(?::[^{;]+)?\{/.exec(
          trimmed,
        );
      if (m?.[1] && !CODE_KEYWORDS.has(m[1].toLowerCase())) {
        pushSymbol({ name: m[1], kind: 'method', line: lineNum, exported: false, signature: rawLine });
      }
    }
  } else if (PY_EXTENSIONS.has(ext)) {
    const noComments = maskSource(content, 'py', false);
    codeOnlyText = maskSource(content, 'py', true);
    const pyLines = noComments.split('\n');
    const pyCodeLines = codeOnlyText.split('\n');
    for (let i = 0; i < pyLines.length; i++) {
      const rawLine = lines[i] ?? '';
      const lineText = pyLines[i] ?? '';
      const codeLine = pyCodeLines[i] ?? '';
      const lineNum = i + 1;
      const trimmed = lineText.trim();
      const trimmedCode = codeLine.trim();

      let m = /^from\s+(\.*[A-Za-z0-9_.]*)\s+import\s+(.+)$/.exec(trimmed);
      if (m?.[1]) {
        const names = m[2]
          ? extractRawIdentifiers(m[2].replace(/\bas\s+\w+/g, ' '))
              .filter(n => !CODE_KEYWORDS.has(n.toLowerCase()))
              .slice(0, 20)
          : [];
        imports.push({ specifier: m[1], line: lineNum, names, isTypeOnly: false });
        continue;
      }
      m = /^import\s+([A-Za-z0-9_.,\s]+)/.exec(trimmed);
      if (m?.[1]) {
        for (const part of m[1].split(',')) {
          const spec = part.trim().split(/\s+/)[0];
          if (spec) {
            imports.push({ specifier: spec, line: lineNum, names: [], isTypeOnly: false });
          }
        }
        continue;
      }

      const indent = codeLine.length - codeLine.trimStart().length;
      m = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmedCode);
      if (m?.[1]) {
        pushSymbol({
          name: m[1],
          kind: indent > 0 ? 'method' : 'function',
          line: lineNum,
          exported: !m[1].startsWith('_'),
          signature: rawLine,
        });
        continue;
      }
      m = /^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(trimmedCode);
      if (m?.[1]) {
        pushSymbol({
          name: m[1],
          kind: 'class',
          line: lineNum,
          exported: !m[1].startsWith('_'),
          signature: rawLine,
        });
      }
    }
  } else if (GO_EXTENSIONS.has(ext)) {
    const noComments = maskSource(content, 'c', false);
    codeOnlyText = maskSource(content, 'c', true);
    const goLines = noComments.split('\n');
    let inImportBlock = false;
    for (let i = 0; i < goLines.length; i++) {
      const rawLine = lines[i] ?? '';
      const trimmed = (goLines[i] ?? '').trim();
      const lineNum = i + 1;
      if (inImportBlock) {
        if (trimmed.startsWith(')')) {
          inImportBlock = false;
          continue;
        }
        const m = /"([^"]+)"/.exec(trimmed);
        if (m?.[1]) {
          imports.push({ specifier: m[1], line: lineNum, names: [], isTypeOnly: false });
        }
        continue;
      }
      if (/^import\s*\(/.test(trimmed)) {
        inImportBlock = true;
        continue;
      }
      let m = /^import\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/.exec(trimmed);
      if (m?.[1]) {
        imports.push({ specifier: m[1], line: lineNum, names: [], isTypeOnly: false });
        continue;
      }
      m = /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
      if (m?.[1]) {
        pushSymbol({
          name: m[1],
          kind: 'function',
          line: lineNum,
          exported: /^[A-Z]/.test(m[1]),
          signature: rawLine,
        });
        continue;
      }
      m = /^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/.exec(trimmed);
      if (m?.[1] && m[2]) {
        pushSymbol({
          name: m[1],
          kind: m[2] === 'interface' ? 'interface' : 'struct',
          line: lineNum,
          exported: /^[A-Z]/.test(m[1]),
          signature: rawLine,
        });
      }
    }
  } else if (RUST_EXTENSIONS.has(ext)) {
    const noComments = maskSource(content, 'c', false);
    codeOnlyText = maskSource(content, 'c', true);
    const rsLines = noComments.split('\n');
    for (let i = 0; i < rsLines.length; i++) {
      const rawLine = lines[i] ?? '';
      const trimmed = (rsLines[i] ?? '').trim();
      const lineNum = i + 1;
      let m = /^(?:pub\s+)?use\s+([^;]+);/.exec(trimmed);
      if (m?.[1]) {
        imports.push({ specifier: m[1].trim(), line: lineNum, names: [], isTypeOnly: false });
        continue;
      }
      m = /^(?:pub\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/.exec(trimmed);
      if (m?.[1]) {
        imports.push({ specifier: `mod:${m[1]}`, line: lineNum, names: [m[1]], isTypeOnly: false });
        continue;
      }
      m = /^(pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(trimmed);
      if (m?.[2]) {
        pushSymbol({ name: m[2], kind: 'function', line: lineNum, exported: Boolean(m[1]), signature: rawLine });
        continue;
      }
      m = /^(pub(?:\([^)]*\))?\s+)?(struct|enum|trait|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(trimmed);
      if (m?.[2] && m[3]) {
        const kind = m[2];
        if (kind !== 'struct' && kind !== 'type' && kind !== 'enum' && kind !== 'trait') {
          continue;
        }
        pushSymbol({ name: m[3], kind, line: lineNum, exported: Boolean(m[1]), signature: rawLine });
      }
    }
  } else if (CLIKE_EXTENSIONS.has(ext)) {
    codeOnlyText = maskSource(content, 'c', true);
    const clLines = codeOnlyText.split('\n');
    for (let i = 0; i < clLines.length; i++) {
      const rawLine = lines[i] ?? '';
      const trimmed = (clLines[i] ?? '').trim();
      const lineNum = i + 1;
      let m =
        /^(?:public\s+|internal\s+)?(?:abstract\s+|final\s+)?(class|interface|enum|struct)\s+([A-Za-z_][A-Za-z0-9_]*)\b/.exec(
          trimmed,
        );
      if (m?.[1] && m[2]) {
        pushSymbol({
          name: m[2],
          kind: m[1] === 'class' || m[1] === 'interface' || m[1] === 'enum' ? m[1] : 'struct',
          line: lineNum,
          exported: trimmed.startsWith('public'),
          signature: rawLine,
        });
        continue;
      }
      m = /^(?:public|private|protected)\s+(?:static\s+)?[\w<>[\]]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
      if (m?.[1] && !CODE_KEYWORDS.has(m[1].toLowerCase())) {
        pushSymbol({
          name: m[1],
          kind: 'method',
          line: lineNum,
          exported: trimmed.startsWith('public'),
          signature: rawLine,
        });
      }
    }
  } else if (DOC_EXTENSIONS.has(ext)) {
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i] ?? '';
      const m = /^#{1,4}\s+(.+)$/.exec(lineText);
      if (m?.[1]) {
        const heading = m[1].trim();
        pushSymbol({
          name: heading.slice(0, 80),
          kind: 'heading',
          line: i + 1,
          exported: true,
          signature: heading,
        });
      }
    }
  }

  // Extract identifier references from comment-and-string-masked code.
  const refs = new Map<string, number[]>();
  if (codeOnlyText.length > 0) {
    const codeLines = codeOnlyText.split('\n');
    for (let i = 0; i < codeLines.length; i++) {
      const lineNum = i + 1;
      const lineText = codeLines[i] ?? '';
      const ids = lineText.match(/[A-Za-z_][A-Za-z0-9_]{2,63}/g);
      if (!ids) {
        continue;
      }
      const seenOnLine = new Set<string>();
      for (const id of ids) {
        const lower = id.toLowerCase();
        if (seenOnLine.has(lower) || CODE_KEYWORDS.has(lower)) {
          continue;
        }
        seenOnLine.add(lower);
        // Skip the exact declaration line for the symbol itself so refs point to usages.
        if (defLineByLower.get(lower)?.has(lineNum)) {
          continue;
        }
        const existing = refs.get(lower);
        if (existing) {
          if (existing.length < MAX_REF_LINES_PER_SYMBOL) {
            existing.push(lineNum);
          }
        } else if (refs.size < MAX_REFS_PER_FILE) {
          refs.set(lower, [lineNum]);
        }
      }
    }
  }

  return { symbols, imports, refs };
}

function buildFileTerms(
  relPath: string,
  content: string,
  symbols: ProjectSymbol[],
): { terms: Map<string, number>; rawTerms: Set<string>; concepts: Map<string, number>; docLength: number } {
  const counts = new Map<string, number>();
  const rawTerms = new Set<string>();
  const addToken = (tok: string, weight: number) => {
    const lower = tok.toLowerCase();
    if (lower.length < 2 || lower.length > 64 || STOPWORDS.has(lower)) {
      return;
    }
    rawTerms.add(lower);
    counts.set(lower, (counts.get(lower) ?? 0) + weight);
  };

  for (const part of splitIdentifierParts(relPath)) {
    addToken(part, 2);
  }
  for (const sym of symbols) {
    addToken(sym.name, sym.exported ? 3 : 2);
    for (const part of splitIdentifierParts(sym.name)) {
      addToken(part, sym.exported ? 2 : 1.5);
    }
  }
  const rawIds = extractRawIdentifiers(content);
  for (const id of rawIds) {
    const lower = id.toLowerCase();
    if (lower.length >= 2 && lower.length <= 64 && !STOPWORDS.has(lower)) {
      addToken(lower, 1);
    }
    const parts = splitIdentifierParts(id);
    if (parts.length > 1) {
      for (const p of parts) {
        addToken(p, 0.75);
      }
    }
  }

  const concepts = expandConcepts(rawTerms);
  // Keep top MAX_TERMS_PER_FILE terms by weight for bounded memory.
  const entries = Array.from(counts.entries());
  if (entries.length > MAX_TERMS_PER_FILE) {
    entries.sort((a, b) => b[1] - a[1]);
    entries.length = MAX_TERMS_PER_FILE;
  }
  const terms = new Map<string, number>();
  let docLength = 0;
  for (const [term, count] of entries) {
    terms.set(term, count);
    docLength += count;
  }
  return { terms, rawTerms, concepts, docLength };
}

function removeFileFromIndex(index: RepoIndex, relPath: string): void {
  const doc = index.files.get(relPath);
  if (!doc) {
    return;
  }
  index.files.delete(relPath);
  index.totalDocLength = Math.max(0, index.totalDocLength - doc.docLength);
  index.storedBytes = Math.max(0, index.storedBytes - doc.storedBytes);

  for (const term of doc.terms.keys()) {
    const posting = index.postings.get(term);
    if (posting) {
      posting.delete(relPath);
      if (posting.size === 0) {
        index.postings.delete(term);
        index.termDocFreq.delete(term);
      } else {
        index.termDocFreq.set(term, posting.size);
      }
    }
  }

  for (const concept of doc.concepts.keys()) {
    const posting = index.conceptPostings.get(concept);
    if (posting) {
      posting.delete(relPath);
      if (posting.size === 0) {
        index.conceptPostings.delete(concept);
        index.conceptDocFreq.delete(concept);
      } else {
        index.conceptDocFreq.set(concept, posting.size);
      }
    }
  }

  for (const sym of doc.symbols) {
    const lower = sym.name.toLowerCase();
    const list = index.symbolDefs.get(lower);
    if (list) {
      const next = list.filter(item => item.path !== relPath);
      if (next.length === 0) {
        index.symbolDefs.delete(lower);
      } else {
        index.symbolDefs.set(lower, next);
      }
    }
  }

  for (const refName of doc.refs.keys()) {
    const list = index.symbolRefs.get(refName);
    if (list) {
      const next = list.filter(item => item.path !== relPath);
      if (next.length === 0) {
        index.symbolRefs.delete(refName);
      } else {
        index.symbolRefs.set(refName, next);
      }
    }
  }

  index.forwardDeps.delete(relPath);
  index.reverseDeps.delete(relPath);
}

function addFileToIndex(index: RepoIndex, doc: IndexedFile): void {
  index.files.set(doc.relPath, doc);
  index.totalDocLength += doc.docLength;
  index.storedBytes += doc.storedBytes;

  for (const [term, tf] of doc.terms) {
    let posting = index.postings.get(term);
    if (!posting) {
      posting = new Map<string, number>();
      index.postings.set(term, posting);
    }
    posting.set(doc.relPath, tf);
    index.termDocFreq.set(term, posting.size);
  }

  for (const [concept, weight] of doc.concepts) {
    let posting = index.conceptPostings.get(concept);
    if (!posting) {
      posting = new Map<string, number>();
      index.conceptPostings.set(concept, posting);
    }
    posting.set(doc.relPath, weight);
    index.conceptDocFreq.set(concept, posting.size);
  }

  for (const sym of doc.symbols) {
    const lower = sym.name.toLowerCase();
    const entry: SymbolLocation = {
      path: doc.relPath,
      name: sym.name,
      kind: sym.kind,
      line: sym.line,
      exported: sym.exported,
      signature: sym.signature,
    };
    const list = index.symbolDefs.get(lower);
    if (list) {
      list.push(entry);
    } else {
      index.symbolDefs.set(lower, [entry]);
    }
  }

  for (const [refName, refLines] of doc.refs) {
    const list = index.symbolRefs.get(refName);
    const entry: ReferenceLocation = { path: doc.relPath, lines: refLines };
    if (list) {
      list.push(entry);
    } else {
      index.symbolRefs.set(refName, [entry]);
    }
  }
}

function resolveImportSpecifier(
  fromPath: string,
  specifier: string,
  knownFiles: Map<string, IndexedFile>,
): string | null {
  const fromDir = path.posix.dirname(fromPath);
  const ext = path.posix.extname(fromPath).toLowerCase();

  if (JS_TS_EXTENSIONS.has(ext) && (specifier.startsWith('./') || specifier.startsWith('../'))) {
    const base = path.posix.normalize(path.posix.join(fromDir, specifier));
    if (knownFiles.has(base)) {
      return base;
    }
    const baseExt = path.posix.extname(base).toLowerCase();
    const withoutExt = baseExt ? base.slice(0, -baseExt.length) : base;
    // Handle ESM TypeScript convention where './foo.js' maps to './foo.ts'.
    const candidateExts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
    for (const ce of candidateExts) {
      const candidate = withoutExt + ce;
      if (knownFiles.has(candidate)) {
        return candidate;
      }
    }
    for (const ce of ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs']) {
      const idxCandidate = path.posix.join(base, `index${ce}`);
      if (knownFiles.has(idxCandidate)) {
        return idxCandidate;
      }
    }
    return null;
  }

  if (PY_EXTENSIONS.has(ext)) {
    const dotMatch = /^(\.+)(.*)$/.exec(specifier);
    if (dotMatch) {
      const dots = dotMatch[1] ?? '.';
      const rest = (dotMatch[2] ?? '').replace(/\./g, '/');
      let dir = fromDir;
      for (let i = 1; i < dots.length; i++) {
        dir = path.posix.dirname(dir);
      }
      const target = rest ? path.posix.normalize(path.posix.join(dir, rest)) : dir;
      if (knownFiles.has(`${target}.py`)) {
        return `${target}.py`;
      }
      if (knownFiles.has(`${target}/__init__.py`)) {
        return `${target}/__init__.py`;
      }
      return null;
    }
    const asPath = specifier.replace(/\./g, '/');
    if (knownFiles.has(`${asPath}.py`)) {
      return `${asPath}.py`;
    }
    if (knownFiles.has(`${asPath}/__init__.py`)) {
      return `${asPath}/__init__.py`;
    }
    return null;
  }

  if (RUST_EXTENSIONS.has(ext)) {
    if (specifier.startsWith('mod:')) {
      const modName = specifier.slice(4);
      const sibling = path.posix.normalize(path.posix.join(fromDir, `${modName}.rs`));
      if (knownFiles.has(sibling)) {
        return sibling;
      }
      const dirMod = path.posix.normalize(path.posix.join(fromDir, modName, 'mod.rs'));
      if (knownFiles.has(dirMod)) {
        return dirMod;
      }
      return null;
    }
    if (specifier.startsWith('crate::')) {
      const parts = specifier.slice(7).split('::')[0];
      if (parts) {
        const clean = parts.replace(/[^A-Za-z0-9_]/g, '');
        if (clean) {
          for (const candidate of [`src/${clean}.rs`, `src/${clean}/mod.rs`]) {
            if (knownFiles.has(candidate)) {
              return candidate;
            }
          }
        }
      }
    }
  }

  return null;
}

function rebuildDependencyGraph(index: RepoIndex): void {
  index.forwardDeps.clear();
  index.reverseDeps.clear();
  const reverseSets = new Map<string, Set<string>>();

  for (const [relPath, doc] of index.files) {
    const resolved = new Set<string>();
    for (const imp of doc.rawImports) {
      const target = resolveImportSpecifier(relPath, imp.specifier, index.files);
      if (target && target !== relPath) {
        resolved.add(target);
        let rev = reverseSets.get(target);
        if (!rev) {
          rev = new Set<string>();
          reverseSets.set(target, rev);
        }
        rev.add(relPath);
      }
    }
    if (resolved.size > 0) {
      index.forwardDeps.set(relPath, Array.from(resolved).sort());
    }
  }

  for (const [target, callers] of reverseSets) {
    index.reverseDeps.set(target, Array.from(callers).sort());
  }
}

async function runGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    return stdout;
  } catch {
    return null;
  }
}

async function resolveGitSubdirPrefix(canonicalRoot: string): Promise<string | null> {
  const toplevel = await runGit(canonicalRoot, ['rev-parse', '--show-toplevel']);
  if (toplevel === null) {
    return null;
  }
  let canonicalTop: string;
  try {
    canonicalTop = await realpath(toplevel.trim());
  } catch {
    return null;
  }
  const relToTop = toPosix(path.relative(canonicalTop, canonicalRoot));
  if (relToTop.startsWith('..') || path.isAbsolute(relToTop)) {
    return null;
  }
  return relToTop;
}

function parseGitStatusPaths(
  statusRaw: string,
  relToTop: string,
): { dirtyPaths: Set<string>; hasGitignoreChange: boolean } {
  const dirtyPaths = new Set<string>();
  let hasGitignoreChange = false;
  const records = statusRaw.split('\0');
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record || record.length < 4) {
      continue;
    }
    const xy = record.slice(0, 2);
    const pathsToRecord = [record.slice(3)];
    if ((xy.startsWith('R') || xy.startsWith('C')) && i + 1 < records.length) {
      const orig = records[i + 1];
      if (orig) {
        pathsToRecord.push(orig);
      }
      i++;
    }
    for (const rawTopPath of pathsToRecord) {
      const normalizedTop = rawTopPath.replace(/\\/g, '/').replace(/^\.\//, '');
      if (normalizedTop === '.gitignore' || normalizedTop.endsWith('/.gitignore')) {
        hasGitignoreChange = true;
      }
      let scoped = normalizedTop;
      if (relToTop.length > 0) {
        const prefix = `${relToTop}/`;
        if (!normalizedTop.startsWith(prefix)) {
          continue;
        }
        scoped = normalizedTop.slice(prefix.length);
      }
      const relPath = normalizeRelPath(scoped);
      if (relPath) {
        dirtyPaths.add(relPath);
      }
    }
  }
  return { dirtyPaths, hasGitignoreChange };
}

async function discoverGitCandidates(canonicalRoot: string): Promise<{
  gitHead: string | null;
  relToTop: string;
  dirtyPaths: Set<string>;
  candidates: CandidateEntry[];
  skippedSymlink: number;
} | null> {
  const relToTop = await resolveGitSubdirPrefix(canonicalRoot);
  if (relToTop === null) {
    return null;
  }

  const [headRaw, trackedRaw, untrackedRaw, statusRaw] = await Promise.all([
    runGit(canonicalRoot, ['rev-parse', 'HEAD']),
    runGit(canonicalRoot, ['ls-files', '-z', '--cached', '-s']),
    runGit(canonicalRoot, ['ls-files', '-z', '--others', '--exclude-standard']),
    runGit(canonicalRoot, ['status', '--porcelain=v1', '-z', '-uall']),
  ]);
  const gitHead = headRaw ? headRaw.trim() : null;
  if (trackedRaw === null) {
    return null;
  }

  const dirtyPaths = statusRaw !== null ? parseGitStatusPaths(statusRaw, relToTop).dirtyPaths : new Set<string>();

  const seen = new Map<string, CandidateEntry>();
  let skippedSymlink = 0;

  for (const record of trackedRaw.split('\0')) {
    if (record.length === 0) {
      continue;
    }
    const tabIdx = record.indexOf('\t');
    if (tabIdx === -1) {
      continue;
    }
    const meta = record.slice(0, tabIdx);
    const mode = meta.split(/\s+/)[0];
    const relPath = normalizeRelPath(record.slice(tabIdx + 1));
    if (!relPath) {
      continue;
    }
    if (mode === '120000') {
      skippedSymlink++;
      continue;
    }
    if (mode === '160000') {
      // Skip gitlink submodules.
      continue;
    }
    seen.set(relPath, { relPath, gitMode: mode });
  }

  if (untrackedRaw !== null) {
    for (const record of untrackedRaw.split('\0')) {
      if (record.length === 0) {
        continue;
      }
      const relPath = normalizeRelPath(record);
      if (!relPath || seen.has(relPath)) {
        continue;
      }
      seen.set(relPath, { relPath });
    }
  }

  return {
    gitHead,
    relToTop,
    dirtyPaths,
    candidates: Array.from(seen.values()),
    skippedSymlink,
  };
}

function compileGitignoreLine(rawLine: string): IgnoreRule | null {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#')) {
    return null;
  }
  let negated = false;
  let pattern = trimmed;
  if (pattern.startsWith('!')) {
    negated = true;
    pattern = pattern.slice(1);
  }
  if (pattern.length === 0) {
    return null;
  }
  let dirOnly = false;
  if (pattern.endsWith('/')) {
    dirOnly = true;
    pattern = pattern.slice(0, -1);
  }
  let anchored = false;
  if (pattern.startsWith('/')) {
    anchored = true;
    pattern = pattern.slice(1);
  } else if (pattern.includes('/')) {
    anchored = true;
  }

  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0DOUBLE\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\0DOUBLE\0/g, '.*');
  const source = anchored ? `^${escaped}(?:/.*)?$` : `(?:^|/)${escaped}(?:/.*)?$`;
  return {
    pattern,
    negated,
    dirOnly,
    anchored,
    regex: new RegExp(source),
  };
}

async function loadRootGitignoreRules(canonicalRoot: string): Promise<IgnoreRule[]> {
  const safe = await safeOpenRegularFile(canonicalRoot, '.gitignore', new Map());
  if (safe.kind !== 'ok') {
    return [];
  }
  const rules: IgnoreRule[] = [];
  try {
    const content = await readSafeTextContent(safe.handle, safe.stat.size);
    if (!content) {
      return [];
    }
    for (const line of content.split(/\r?\n/)) {
      const rule = compileGitignoreLine(line);
      if (rule) {
        rules.push(rule);
      }
    }
  } finally {
    await safe.handle.close();
  }
  return rules;
}

function isIgnoredByRules(relPath: string, isDir: boolean, rules: IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) {
      // Check if an ancestor dir matches the dir-only rule.
      const dirPart = path.posix.dirname(relPath);
      if (dirPart === '.' || !rule.regex.test(dirPart)) {
        continue;
      }
    } else if (!rule.regex.test(relPath)) {
      continue;
    }
    ignored = !rule.negated;
  }
  return ignored;
}

async function discoverWalkCandidates(
  canonicalRoot: string,
): Promise<{ candidates: CandidateEntry[]; skippedSymlink: number; skippedIgnored: number }> {
  const rules = await loadRootGitignoreRules(canonicalRoot);
  const candidates: CandidateEntry[] = [];
  let skippedSymlink = 0;
  let skippedIgnored = 0;

  const stack: string[] = [''];
  let visitedDirs = 0;
  const maxDirs = 100_000;

  while (stack.length > 0 && visitedDirs < maxDirs && candidates.length < MAX_INDEXED_FILES * 3) {
    const relDir = stack.pop();
    if (relDir === undefined) {
      break;
    }
    visitedDirs++;
    const absDir = relDir ? path.join(canonicalRoot, relDir) : canonicalRoot;
    let entries;
    try {
      entries = await readdir(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relPath = relDir ? toPosix(path.posix.join(relDir, entry.name)) : entry.name;
      if (entry.isSymbolicLink()) {
        skippedSymlink++;
        continue;
      }
      if (entry.isDirectory()) {
        if (isExcludedDirName(entry.name)) {
          skippedIgnored++;
          continue;
        }
        if (rules.length > 0 && isIgnoredByRules(relPath, true, rules)) {
          skippedIgnored++;
          continue;
        }
        stack.push(relPath);
      } else if (entry.isFile()) {
        if (rules.length > 0 && isIgnoredByRules(relPath, false, rules)) {
          skippedIgnored++;
          continue;
        }
        candidates.push({ relPath });
      }
    }
  }

  return { candidates, skippedSymlink, skippedIgnored };
}

type SafeOpenResult =
  | { kind: 'ok'; handle: Awaited<ReturnType<typeof open>>; stat: Stats }
  | { kind: 'symlink' }
  | { kind: 'oversize' }
  | { kind: 'missing' }
  | { kind: 'unreadable' };

async function verifyNoSymlinkAncestors(
  canonicalRoot: string,
  relPath: string,
  dirCache: Map<string, boolean>,
): Promise<'ok' | 'symlink' | 'missing'> {
  const segments = relPath.split('/');
  let current = canonicalRoot;
  let relAcc = '';
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (!seg) {
      return 'missing';
    }
    current = path.join(current, seg);
    relAcc = relAcc ? `${relAcc}/${seg}` : seg;
    const cached = dirCache.get(relAcc);
    if (cached === true) {
      continue;
    }
    if (cached === false) {
      return 'symlink';
    }
    try {
      const st = await lstat(current);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        dirCache.set(relAcc, false);
        return 'symlink';
      }
      dirCache.set(relAcc, true);
    } catch {
      return 'missing';
    }
  }
  return 'ok';
}

async function safeStatRegularFile(
  canonicalRoot: string,
  relPath: string,
  dirCache: Map<string, boolean>,
): Promise<
  | { kind: 'ok'; stat: Stats }
  | { kind: 'symlink' }
  | { kind: 'oversize' }
  | { kind: 'missing' }
  | { kind: 'unreadable' }
> {
  const ancestor = await verifyNoSymlinkAncestors(canonicalRoot, relPath, dirCache);
  if (ancestor !== 'ok') {
    return { kind: ancestor };
  }
  const absPath = path.join(canonicalRoot, relPath);
  let st;
  try {
    st = await lstat(absPath);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'unreadable' };
  }
  if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1) {
    return { kind: 'symlink' };
  }
  if (st.size > MAX_FILE_BYTES) {
    return { kind: 'oversize' };
  }
  return { kind: 'ok', stat: st };
}

async function safeOpenRegularFile(
  canonicalRoot: string,
  relPath: string,
  dirCache: Map<string, boolean>,
): Promise<SafeOpenResult> {
  const ancestor = await verifyNoSymlinkAncestors(canonicalRoot, relPath, dirCache);
  if (ancestor !== 'ok') {
    return { kind: ancestor };
  }
  const absPath = path.join(canonicalRoot, relPath);
  const noFollow = fsConstants.O_NOFOLLOW | 0;
  let handle;
  try {
    handle = await open(absPath, fsConstants.O_RDONLY | noFollow);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (code === 'ELOOP') {
      return { kind: 'symlink' };
    }
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { kind: 'missing' };
    }
    return { kind: 'unreadable' };
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1) {
      await handle.close();
      return { kind: 'symlink' };
    }
    if (st.size > MAX_FILE_BYTES) {
      await handle.close();
      return { kind: 'oversize' };
    }
    return { kind: 'ok', handle, stat: st };
  } catch {
    await handle.close();
    return { kind: 'unreadable' };
  }
}

/**
 * Reads file content as UTF-8 text after probing the leading bytes for binary signatures.
 * Returns null if the file appears to be binary.
 */
async function readSafeTextContent(handle: Awaited<ReturnType<typeof open>>, fileSize: number): Promise<string | null> {
  const probeSize = Math.min(fileSize, BINARY_PROBE_BYTES);
  const probe = Buffer.allocUnsafe(probeSize);
  if (probeSize > 0) {
    const { bytesRead } = await handle.read(probe, 0, probeSize, 0);
    if (isProbablyBinaryBuffer(probe.subarray(0, bytesRead))) {
      return null;
    }
  }
  if (fileSize === 0) {
    return '';
  }
  if (fileSize <= BINARY_PROBE_BYTES) {
    return probe.subarray(0, fileSize).toString('utf8');
  }
  const restSize = fileSize - probeSize;
  const rest = Buffer.allocUnsafe(restSize);
  const { bytesRead } = await handle.read(rest, 0, restSize, probeSize);
  const full = Buffer.concat([probe, rest.subarray(0, bytesRead)]);
  if (full.includes(0)) {
    return null;
  }
  return full.toString('utf8');
}

function sameFingerprint(a: FileFingerprint, b: FileFingerprint): boolean {
  return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;
}

function toFingerprint(st: Stats): FileFingerprint {
  return {
    size: st.size,
    mtimeMs: st.mtimeMs,
    ctimeMs: st.ctimeMs,
    ino: st.ino,
  };
}

function createEmptyIndex(canonicalRoot: string, mode: 'git' | 'walk', gitHead: string | null): RepoIndex {
  return {
    canonicalRoot,
    mode,
    gitHead,
    gitRelToTop: null,
    lastDirtyPaths: new Set(),
    files: new Map(),
    postings: new Map(),
    termDocFreq: new Map(),
    conceptPostings: new Map(),
    conceptDocFreq: new Map(),
    symbolDefs: new Map(),
    symbolRefs: new Map(),
    forwardDeps: new Map(),
    reverseDeps: new Map(),
    totalDocLength: 0,
    storedBytes: 0,
    truncated: false,
    lastDelta: emptyDelta(mode),
  };
}

async function resolveCanonicalRoot(root: string): Promise<string | null> {
  if (typeof root !== 'string' || root.trim().length === 0) {
    return null;
  }
  try {
    const resolved = await realpath(root);
    const st = await stat(resolved);
    return st.isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

const refreshes = new Map<string, Promise<RepoIndex | null>>();
async function refreshProjectIndex(root: string): Promise<RepoIndex | null> {
  const current = refreshes.get(root);
  if (current) {
    return current;
  }
  const pending = buildProjectIndex(root);
  refreshes.set(root, pending);
  try {
    return await pending;
  } finally {
    refreshes.delete(root);
  }
}

type PreparedCandidateResult =
  | { status: 'unchanged'; relPath: string }
  | {
      status: 'remove';
      relPath: string;
      reason: 'symlink' | 'oversize' | 'unreadable' | 'binary' | 'secret' | 'missing';
    }
  | {
      status: 'ready';
      relPath: string;
      wasUpdate: boolean;
      fingerprint: FileFingerprint;
      contentHash: string;
      rawLines: string[];
      symbols: ProjectSymbol[];
      imports: ExtractedImport[];
      refs: Map<string, number[]>;
      terms: Map<string, number>;
      rawTerms: Set<string>;
      concepts: Map<string, number>;
      docLength: number;
      pathTokens: string[];
      ext: string;
      embedding: Float32Array;
      priority: number;
    };

async function prepareCandidateForIndex(
  canonicalRoot: string,
  relPath: string,
  existing: IndexedFile | undefined,
  dirCache: Map<string, boolean>,
  now: number,
  forceContentCheck: boolean,
): Promise<PreparedCandidateResult> {
  const statResult = await safeStatRegularFile(canonicalRoot, relPath, dirCache);
  if (statResult.kind !== 'ok') {
    const reason =
      statResult.kind === 'symlink'
        ? 'symlink'
        : statResult.kind === 'oversize'
          ? 'oversize'
          : statResult.kind === 'unreadable'
            ? 'unreadable'
            : 'missing';
    return { status: 'remove', relPath, reason };
  }

  const fp = toFingerprint(statResult.stat);
  const isRecent = now - fp.mtimeMs < RECENT_STAT_WINDOW_MS || now - fp.ctimeMs < RECENT_STAT_WINDOW_MS;
  if (!forceContentCheck && existing && sameFingerprint(existing.fingerprint, fp) && !isRecent) {
    return { status: 'unchanged', relPath };
  }

  const opened = await safeOpenRegularFile(canonicalRoot, relPath, dirCache);
  if (opened.kind !== 'ok') {
    const reason =
      opened.kind === 'symlink'
        ? 'symlink'
        : opened.kind === 'oversize'
          ? 'oversize'
          : opened.kind === 'unreadable'
            ? 'unreadable'
            : 'missing';
    return { status: 'remove', relPath, reason };
  }

  let content: string | null;
  try {
    content = await readSafeTextContent(opened.handle, opened.stat.size);
  } catch {
    content = null;
  } finally {
    await opened.handle.close();
  }

  if (content === null) {
    return { status: 'remove', relPath, reason: 'binary' };
  }

  if (PRIVATE_KEY_HEADER_RE.test(content)) {
    return { status: 'remove', relPath, reason: 'secret' };
  }

  const contentHash = createHash('sha256').update(content).digest('hex');
  if (existing?.contentHash === contentHash) {
    existing.fingerprint = toFingerprint(opened.stat);
    return { status: 'unchanged', relPath };
  }

  const sanitized = redactSecrets(content);
  const rawLines = sanitized.split(/\r?\n/);
  const { symbols, imports, refs } = extractSymbolsAndImports(relPath, sanitized, rawLines);
  const { terms, rawTerms, concepts, docLength } = buildFileTerms(relPath, sanitized, symbols);
  const pathTokens = splitIdentifierParts(relPath);
  const ext = path.posix.extname(relPath).toLowerCase();
  const embedding = buildEmbedding(terms, concepts, pathTokens, symbols);

  return {
    status: 'ready',
    relPath,
    wasUpdate: existing !== undefined,
    fingerprint: toFingerprint(opened.stat),
    contentHash,
    rawLines,
    symbols,
    imports,
    refs,
    terms,
    rawTerms,
    concepts,
    docLength,
    pathTokens,
    ext,
    embedding,
    priority: computeFilePriority(relPath, opened.stat.size),
  };
}

function recordRemoveReason(
  delta: IndexDeltaStats,
  reason: Extract<PreparedCandidateResult, { status: 'remove' }>['reason'],
): void {
  if (reason === 'symlink') {
    delta.skippedSymlink++;
  } else if (reason === 'oversize') {
    delta.skippedOversize++;
  } else if (reason === 'unreadable') {
    delta.skippedUnreadable++;
  } else if (reason === 'binary') {
    delta.skippedBinary++;
  } else if (reason === 'secret') {
    delta.skippedSecret++;
  }
}

function applyPreparedCandidate(index: RepoIndex, prepared: PreparedCandidateResult, delta: IndexDeltaStats): boolean {
  if (prepared.status === 'unchanged') {
    delta.unchanged++;
    return false;
  }
  if (prepared.status === 'remove') {
    let graphDirty = false;
    if (index.files.has(prepared.relPath)) {
      removeFileFromIndex(index, prepared.relPath);
      delta.removed++;
      graphDirty = true;
    }
    recordRemoveReason(delta, prepared.reason);
    return graphDirty;
  }

  if (prepared.wasUpdate) {
    removeFileFromIndex(index, prepared.relPath);
  }

  const boundedLines: string[] = [];
  let storedBytes = 0;
  const remainingBudget = Math.max(0, MAX_INDEX_TOTAL_BYTES - index.storedBytes);
  if (remainingBudget > 0) {
    const maxLineCount = Math.min(prepared.rawLines.length, MAX_STORED_LINES_PER_FILE);
    for (let i = 0; i < maxLineCount; i++) {
      const line = prepared.rawLines[i] ?? '';
      const safeLine = line.length > MAX_LINE_LENGTH ? line.slice(0, MAX_LINE_LENGTH) : line;
      const bytes = Buffer.byteLength(safeLine, 'utf8') + 1;
      if (storedBytes + bytes > remainingBudget) {
        break;
      }
      boundedLines.push(safeLine);
      storedBytes += bytes;
    }
  }

  const doc: IndexedFile = {
    relPath: prepared.relPath,
    lowerPath: prepared.relPath.toLowerCase(),
    pathTokens: prepared.pathTokens,
    isTest: isTestPath(prepared.relPath),
    isDoc: DOC_EXTENSIONS.has(prepared.ext),
    isConfig: CONFIG_EXTENSIONS.has(prepared.ext),
    fingerprint: prepared.fingerprint,
    contentHash: prepared.contentHash,
    lineCount: prepared.rawLines.length,
    storedBytes,
    lines: boundedLines.length > 0 ? boundedLines : null,
    terms: prepared.terms,
    rawTerms: prepared.rawTerms,
    concepts: prepared.concepts,
    docLength: prepared.docLength,
    embedding: prepared.embedding,
    symbols: prepared.symbols,
    refs: prepared.refs,
    rawImports: prepared.imports,
    priority: prepared.priority,
  };

  addFileToIndex(index, doc);
  if (prepared.wasUpdate) {
    delta.updated++;
  } else {
    delta.added++;
  }
  return true;
}

async function tryIncrementalGitDelta(index: RepoIndex): Promise<RepoIndex | null> {
  if (
    index.mode !== 'git' ||
    index.files.size === 0 ||
    index.gitHead === null ||
    index.gitRelToTop === null ||
    index.truncated
  ) {
    return null;
  }
  const relToTop = index.gitRelToTop;
  const [headRaw, statusRaw] = await Promise.all([
    runGit(index.canonicalRoot, ['rev-parse', 'HEAD']),
    runGit(index.canonicalRoot, ['status', '--porcelain=v1', '-z', '-uall']),
  ]);
  if (headRaw?.trim() !== index.gitHead || statusRaw === null) {
    return null;
  }

  const { dirtyPaths, hasGitignoreChange } = parseGitStatusPaths(statusRaw, relToTop);
  if (hasGitignoreChange) {
    return null;
  }
  for (const prev of index.lastDirtyPaths) {
    if (prev === '.gitignore' || prev.endsWith('/.gitignore')) {
      return null;
    }
  }

  const checkPaths = new Set<string>(dirtyPaths);
  for (const prev of index.lastDirtyPaths) {
    checkPaths.add(prev);
  }
  if (checkPaths.size + index.files.size > MAX_INDEXED_FILES) {
    return null;
  }

  touchRepoCache(index.canonicalRoot, index);
  const delta = emptyDelta('git');
  const dirCache = new Map<string, boolean>();
  const now = Date.now();
  const candidatesToCheck: string[] = [];

  for (const relPath of checkPaths) {
    if (hasExcludedDirSegment(relPath)) {
      delta.skippedIgnored++;
      continue;
    }
    if (isSecretPath(relPath)) {
      delta.skippedSecret++;
      continue;
    }
    if (isBinaryOrNoisyPath(relPath)) {
      delta.skippedBinary++;
      continue;
    }
    candidatesToCheck.push(relPath);
  }

  let graphDirty = false;
  let checkedCount = 0;
  for (let i = 0; i < candidatesToCheck.length; i += INDEX_IO_BATCH_SIZE) {
    const batch = candidatesToCheck.slice(i, i + INDEX_IO_BATCH_SIZE);
    const prepared = await Promise.all(
      batch.map(relPath =>
        prepareCandidateForIndex(index.canonicalRoot, relPath, index.files.get(relPath), dirCache, now, true),
      ),
    );
    for (const item of prepared) {
      checkedCount++;
      if (applyPreparedCandidate(index, item, delta)) {
        graphDirty = true;
      }
    }
  }

  delta.unchanged += Math.max(0, index.files.size - delta.added - delta.updated);
  if (checkedCount > 0 && delta.unchanged > index.files.size) {
    delta.unchanged = index.files.size;
  }
  index.lastDirtyPaths = dirtyPaths;
  if (graphDirty) {
    rebuildDependencyGraph(index);
  }
  index.lastDelta = delta;
  return index;
}

async function buildProjectIndex(root: string): Promise<RepoIndex | null> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  if (!canonicalRoot) {
    return null;
  }

  const cachedIndex = repoCache.get(canonicalRoot);
  if (cachedIndex) {
    const fastUpdated = await tryIncrementalGitDelta(cachedIndex);
    if (fastUpdated) {
      return fastUpdated;
    }
  }

  const gitResult = await discoverGitCandidates(canonicalRoot);
  const mode: 'git' | 'walk' = gitResult ? 'git' : 'walk';
  const gitHead = gitResult ? gitResult.gitHead : null;

  const index = cachedIndex?.mode === mode ? cachedIndex : createEmptyIndex(canonicalRoot, mode, gitHead);
  index.gitHead = gitHead;
  if (gitResult) {
    index.gitRelToTop = gitResult.relToTop;
    index.lastDirtyPaths = gitResult.dirtyPaths;
  }
  touchRepoCache(canonicalRoot, index);

  const delta = emptyDelta(mode);
  let candidates: CandidateEntry[];
  if (gitResult) {
    candidates = gitResult.candidates;
    delta.skippedSymlink += gitResult.skippedSymlink;
  } else {
    const walkResult = await discoverWalkCandidates(canonicalRoot);
    candidates = walkResult.candidates;
    delta.skippedSymlink += walkResult.skippedSymlink;
    delta.skippedIgnored += walkResult.skippedIgnored;
  }

  // Filter out excluded dirs, secrets, and known binary extensions BEFORE touching disk.
  const filtered: CandidateEntry[] = [];
  for (const cand of candidates) {
    if (hasExcludedDirSegment(cand.relPath)) {
      delta.skippedIgnored++;
      continue;
    }
    if (isSecretPath(cand.relPath)) {
      delta.skippedSecret++;
      continue;
    }
    if (isBinaryOrNoisyPath(cand.relPath)) {
      delta.skippedBinary++;
      continue;
    }
    filtered.push(cand);
  }

  // Sort deterministically with priority so bounded caps keep the highest-value files.
  filtered.sort((a, b) => {
    const pa = computeFilePriority(a.relPath, 0);
    const pb = computeFilePriority(b.relPath, 0);
    if (pa !== pb) {
      return pb - pa;
    }
    return a.relPath.localeCompare(b.relPath);
  });

  const activeSet = new Set<string>();
  const cappedCandidates: CandidateEntry[] = [];
  for (const cand of filtered) {
    if (cappedCandidates.length >= MAX_INDEXED_FILES) {
      delta.truncated = true;
      break;
    }
    cappedCandidates.push(cand);
    activeSet.add(cand.relPath);
  }

  // Remove deleted/newly-ignored/newly-symlinked paths FIRST to free memory budget.
  const toRemove: string[] = [];
  for (const existingPath of index.files.keys()) {
    if (!activeSet.has(existingPath)) {
      toRemove.push(existingPath);
    }
  }
  for (const relPath of toRemove) {
    removeFileFromIndex(index, relPath);
    delta.removed++;
  }

  const now = Date.now();
  const dirCache = new Map<string, boolean>();
  let graphDirty = toRemove.length > 0;

  for (let i = 0; i < cappedCandidates.length; i += INDEX_IO_BATCH_SIZE) {
    const batch = cappedCandidates.slice(i, i + INDEX_IO_BATCH_SIZE);
    const preparedBatch = await Promise.all(
      batch.map(cand =>
        prepareCandidateForIndex(canonicalRoot, cand.relPath, index.files.get(cand.relPath), dirCache, now, false),
      ),
    );
    for (const prepared of preparedBatch) {
      if (applyPreparedCandidate(index, prepared, delta)) {
        graphDirty = true;
      }
    }
  }

  if (graphDirty) {
    rebuildDependencyGraph(index);
  }
  index.truncated = delta.truncated;
  index.lastDelta = delta;

  return index;
}

function parseQuery(rawQuery: string): ParsedQuery {
  const raw = rawQuery.trim();
  const lower = raw.toLowerCase();
  const rawIds = extractRawIdentifiers(raw);
  const splitParts = splitIdentifierParts(raw);
  const tokenSet = new Set<string>();
  const stemSet = new Set<string>();

  for (const id of rawIds) {
    const idLower = id.toLowerCase();
    if (idLower.length >= 2 && !STOPWORDS.has(idLower)) {
      tokenSet.add(idLower);
      stemSet.add(stemToken(idLower));
    }
  }
  for (const part of splitParts) {
    if (part.length >= 2 && !STOPWORDS.has(part)) {
      tokenSet.add(part);
      stemSet.add(stemToken(part));
    }
  }
  if (tokenSet.size === 0 && lower.length >= 2) {
    tokenSet.add(lower);
    stemSet.add(stemToken(lower));
  }

  const tokens = Array.from(tokenSet);
  const stems = Array.from(stemSet);
  const identifiers = rawIds.filter(id => id.length >= 3 && !STOPWORDS.has(id.toLowerCase()));
  const concepts = expandConcepts([...tokens, ...identifiers]);
  const wantsTests = /\b(test|tests|testing|spec|specs|fixture|fixtures|mock|stub|assert|suite)\b/i.test(raw);

  const partial = { raw, lower, tokens, stems, identifiers, concepts, wantsTests };
  return {
    ...partial,
    embedding: buildQueryEmbedding(partial),
  };
}

function scoreDocuments(
  index: RepoIndex,
  parsed: ParsedQuery,
  queryNeuralEmbedding: Float32Array | null = null,
  neuralProviderId: string | null = null,
): RankedFile[] {
  const numDocs = index.files.size;
  if (numDocs === 0) {
    return [];
  }
  const avgDocLen = index.totalDocLength > 0 ? index.totalDocLength / numDocs : 1;
  const queryIdLowers = new Set(parsed.identifiers.map(id => id.toLowerCase()));
  const phraseQuery = parsed.lower.length >= 4 && parsed.tokens.length >= 2 ? parsed.lower : '';

  // Pre-compute IDF for query terms and concepts.
  const termIdf = new Map<string, number>();
  for (const term of parsed.tokens) {
    const df = index.termDocFreq.get(term) ?? 0;
    if (df > 0) {
      termIdf.set(term, Math.log(1 + (numDocs - df + 0.5) / (df + 0.5)));
    }
  }

  const conceptIdf = new Map<string, number>();
  for (const concept of parsed.concepts.keys()) {
    const df = index.conceptDocFreq.get(concept) ?? 0;
    if (df > 0) {
      conceptIdf.set(concept, Math.log(1 + (numDocs - df + 0.5) / (df + 0.5)));
    }
  }

  // Stem match lookup from index term vocabulary (fast pass only for terms matching a query stem).
  const queryStemSet = new Set(parsed.stems);
  const stemMatches = new Map<string, string[]>();
  for (const term of index.postings.keys()) {
    const st = stemToken(term);
    if (queryStemSet.has(st)) {
      const list = stemMatches.get(st);
      if (list) {
        list.push(term);
      } else {
        stemMatches.set(st, [term]);
      }
    }
  }

  const matchedSymbolDefsByFile = new Map<string, SymbolLocation[]>();
  const matchedSymbolNames = new Set<string>();
  for (const [symLower, defs] of index.symbolDefs) {
    let bestWeight = 0;
    if (queryIdLowers.has(symLower)) {
      bestWeight = 1.0;
    } else {
      for (const tok of parsed.tokens) {
        if (tok.length < 3) {
          continue;
        }
        if (symLower === tok) {
          bestWeight = Math.max(bestWeight, 1.0);
        } else if (symLower.startsWith(tok) || symLower.endsWith(tok)) {
          bestWeight = Math.max(bestWeight, 0.55);
        } else if (tok.length >= 4 && symLower.includes(tok)) {
          bestWeight = Math.max(bestWeight, 0.35);
        }
      }
    }
    if (bestWeight > 0) {
      matchedSymbolNames.add(symLower);
      for (const def of defs) {
        const list = matchedSymbolDefsByFile.get(def.path);
        if (list) {
          list.push(def);
        } else {
          matchedSymbolDefsByFile.set(def.path, [def]);
        }
      }
    }
  }

  const ranked: RankedFile[] = [];

  for (const doc of index.files.values()) {
    let lexicalScore = 0;
    const matchedTerms = new Set<string>();
    const matchedStems = new Set<string>();

    // Exact token BM25
    for (const term of parsed.tokens) {
      const tf = doc.terms.get(term);
      const idf = termIdf.get(term);
      if (tf !== undefined && idf !== undefined) {
        const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.docLength / avgDocLen));
        lexicalScore += idf * ((tf * (BM25_K1 + 1)) / denom);
        matchedTerms.add(term);
      }
    }

    // Stemmed BM25 bonus (discounted relative to exact match)
    for (const st of parsed.stems) {
      const candidates = stemMatches.get(st);
      if (!candidates) {
        continue;
      }
      for (const candTerm of candidates) {
        if (matchedTerms.has(candTerm)) {
          matchedStems.add(st);
          continue;
        }
        const tf = doc.terms.get(candTerm);
        if (tf !== undefined) {
          const df = index.termDocFreq.get(candTerm) ?? 1;
          const idf = Math.log(1 + (numDocs - df + 0.5) / (df + 0.5));
          const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.docLength / avgDocLen));
          lexicalScore += idf * ((tf * (BM25_K1 + 1)) / denom) * 0.6;
          matchedStems.add(st);
        }
      }
    }

    // Multi-word exact phrase bonus
    let phraseMatched = false;
    if (phraseQuery && doc.lines) {
      for (const line of doc.lines) {
        if (line.toLowerCase().includes(phraseQuery)) {
          phraseMatched = true;
          lexicalScore += 3.0;
          break;
        }
      }
    }

    // Symbol definition bonus
    let symbolScore = 0;
    const matchedSymbols = matchedSymbolDefsByFile.get(doc.relPath) ?? [];
    for (const sym of matchedSymbols) {
      const symLower = sym.name.toLowerCase();
      if (queryIdLowers.has(symLower) || parsed.tokens.includes(symLower)) {
        symbolScore += sym.exported ? 6.0 : 4.5;
      } else {
        symbolScore += sym.exported ? 2.4 : 1.7;
      }
    }
    symbolScore = Math.min(symbolScore, 14);

    // Path / filename match
    let pathScore = 0;
    const baseName = path.posix.basename(doc.lowerPath);
    for (const tok of parsed.tokens) {
      if (tok.length < 2) {
        continue;
      }
      if (doc.pathTokens.includes(tok)) {
        pathScore += baseName.includes(tok) ? 2.6 : 1.3;
      } else if (tok.length >= 4 && doc.lowerPath.includes(tok)) {
        pathScore += 1.0;
      }
    }
    pathScore = Math.min(pathScore, 8);

    // Semantic concept overlap + local dense embedding cosine similarity
    let conceptScore = 0;
    const matchedConcepts = new Set<string>();
    for (const [concept, qWeight] of parsed.concepts) {
      const docWeight = doc.concepts.get(concept);
      const idf = conceptIdf.get(concept) ?? 0;
      if (docWeight !== undefined && idf > 0) {
        matchedConcepts.add(concept);
        conceptScore += Math.min(docWeight, 5) * Math.min(qWeight, 2) * (0.45 + 0.55 * idf) * 0.65;
      }
    }
    conceptScore = Math.min(conceptScore, 6.5);

    const embCos = Math.max(0, cosineSimilarity(parsed.embedding, doc.embedding));
    const embeddingScore = embCos > 0.14 ? (embCos - 0.1) * 5.0 : 0;
    const neuralCos =
      queryNeuralEmbedding !== null &&
      doc.neuralEmbedding != null &&
      (neuralProviderId === null || doc.neuralProviderId === neuralProviderId)
        ? Math.max(0, cosineSimilarity(queryNeuralEmbedding, doc.neuralEmbedding))
        : 0;
    const neuralScore = neuralCos > 0.25 ? (neuralCos - 0.2) * 14.0 : 0;
    const semanticScore = conceptScore + embeddingScore + neuralScore;

    // Require a meaningful signal to avoid surfacing pure noise.
    const isCompoundIdentifier =
      !parsed.raw.includes(' ') &&
      parsed.identifiers.length === 1 &&
      (/[a-z0-9][A-Z]/.test(parsed.raw) || parsed.raw.includes('_'));
    const hasHardSignal = lexicalScore > 0 || symbolScore > 0 || pathScore > 0 || phraseMatched;
    const hasSemanticSignal =
      (isCompoundIdentifier ? embCos >= 0.42 : matchedConcepts.size > 0 || embCos >= 0.24) || neuralCos >= 0.35;
    if (!hasHardSignal && !hasSemanticSignal) {
      continue;
    }

    let baseScore = lexicalScore * 1.15 + symbolScore + pathScore + semanticScore;
    if (doc.isTest) {
      baseScore *= parsed.wantsTests ? 1.25 : 0.72;
    }

    ranked.push({
      doc,
      score: baseScore,
      lexicalScore,
      symbolScore,
      pathScore,
      semanticScore,
      graphScore: 0,
      matchedSymbols,
      matchedTerms,
      matchedStems,
      matchedConcepts,
      phraseMatched,
    });
  }

  if (ranked.length === 0) {
    return [];
  }

  // Pass 2: cross-file reference & dependency graph proximity boost.
  ranked.sort((a, b) => b.score - a.score || a.doc.relPath.localeCompare(b.doc.relPath));
  const seedDocs = ranked.slice(0, 5);
  const byPath = new Map<string, RankedFile>();
  for (const item of ranked) {
    byPath.set(item.doc.relPath, item);
  }

  // Boost files that reference matched symbol definitions.
  for (const symLower of matchedSymbolNames) {
    const refs = index.symbolRefs.get(symLower);
    if (!refs) {
      continue;
    }
    for (const ref of refs) {
      const target = byPath.get(ref.path);
      if (target) {
        const boost = queryIdLowers.has(symLower) ? 2.0 : 0.8;
        target.graphScore = Math.min(target.graphScore + boost, 4.5);
      } else {
        const refDoc = index.files.get(ref.path);
        if (refDoc && queryIdLowers.has(symLower)) {
          const entry: RankedFile = {
            doc: refDoc,
            score: 0,
            lexicalScore: 0,
            symbolScore: 0,
            pathScore: 0,
            semanticScore: 0,
            graphScore: 2.0,
            matchedSymbols: [],
            matchedTerms: new Set([symLower]),
            matchedStems: new Set([stemToken(symLower)]),
            matchedConcepts: new Set(),
            phraseMatched: false,
          };
          byPath.set(ref.path, entry);
          ranked.push(entry);
        }
      }
    }
  }

  // Boost direct imports / reverse dependents of top seed files.
  for (let i = 0; i < seedDocs.length; i++) {
    const seed = seedDocs[i];
    if (!seed || seed.score < 1.5) {
      continue;
    }
    const seedWeight = i === 0 ? 1.3 : 0.7;
    const neighbors = [
      ...(index.forwardDeps.get(seed.doc.relPath) ?? []),
      ...(index.reverseDeps.get(seed.doc.relPath) ?? []),
    ];
    for (const neighborPath of neighbors) {
      const neighbor = byPath.get(neighborPath);
      if (neighbor && neighbor.doc.relPath !== seed.doc.relPath) {
        neighbor.graphScore = Math.min(neighbor.graphScore + seedWeight, 4.5);
      }
    }
  }

  for (const item of ranked) {
    const testFactor = item.doc.isTest ? (parsed.wantsTests ? 1.25 : 0.72) : 1;
    item.score = Number((item.score + item.graphScore * testFactor).toFixed(4));
  }

  return ranked
    .filter(item => item.score >= MIN_SCORE_THRESHOLD)
    .sort((a, b) => b.score - a.score || a.doc.relPath.localeCompare(b.doc.relPath));
}

async function loadFileLinesFallback(canonicalRoot: string, doc: IndexedFile): Promise<string[]> {
  if (doc.lines && doc.lines.length > 0) {
    return doc.lines;
  }
  const opened = await safeOpenRegularFile(canonicalRoot, doc.relPath, new Map());
  if (opened.kind !== 'ok') {
    return [];
  }
  try {
    const text = await readSafeTextContent(opened.handle, opened.stat.size);
    if (!text || PRIVATE_KEY_HEADER_RE.test(text)) {
      return [];
    }
    return text
      .split(/\r?\n/)
      .slice(0, MAX_STORED_LINES_PER_FILE)
      .map(line => redactSecrets(line.length > MAX_LINE_LENGTH ? line.slice(0, MAX_LINE_LENGTH) : line));
  } finally {
    await opened.handle.close();
  }
}

function selectBestLines(
  ranked: RankedFile,
  parsed: ParsedQuery,
  lines: string[],
  maxLines: number,
): { line: number; score: number }[] {
  if (lines.length === 0) {
    const sym = ranked.matchedSymbols[0];
    return [{ line: sym ? sym.line : 1, score: ranked.score }];
  }

  const lineScores: { line: number; score: number }[] = [];
  const defLines = new Map<number, number>();
  const queryIdLowers = new Set(parsed.identifiers.map(id => id.toLowerCase()));
  for (const sym of ranked.matchedSymbols) {
    const exact = queryIdLowers.has(sym.name.toLowerCase()) || parsed.tokens.includes(sym.name.toLowerCase());
    defLines.set(sym.line, (defLines.get(sym.line) ?? 0) + (exact ? 8 : 4));
  }

  const phraseQuery = parsed.lower.length >= 4 && parsed.tokens.length >= 2 ? parsed.lower : '';

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    let s = defLines.get(lineNum) ?? 0;

    if (phraseQuery && lower.includes(phraseQuery)) {
      s += 6;
    }
    const lineTokens = splitIdentifierParts(trimmed);
    const seen = new Set<string>();
    for (const tok of lineTokens) {
      if (seen.has(tok)) {
        continue;
      }
      seen.add(tok);
      if (parsed.tokens.includes(tok)) {
        s += 2.2;
      } else if (parsed.stems.includes(stemToken(tok))) {
        s += 1.2;
      }
      const cList = TOKEN_TO_CONCEPTS.get(tok);
      if (cList) {
        for (const c of cList) {
          if (parsed.concepts.has(c)) {
            s += 0.9;
            break;
          }
        }
      }
    }
    if (s > 0) {
      lineScores.push({ line: lineNum, score: s });
    }
  }

  if (lineScores.length === 0) {
    const firstNonEmpty = lines.findIndex(l => l.trim().length > 0);
    return [{ line: firstNonEmpty >= 0 ? firstNonEmpty + 1 : 1, score: ranked.score }];
  }

  lineScores.sort((a, b) => b.score - a.score || a.line - b.line);
  const picked: { line: number; score: number }[] = [];
  for (const cand of lineScores) {
    if (picked.length >= maxLines) {
      break;
    }
    if (picked.every(p => Math.abs(p.line - cand.line) >= 4)) {
      picked.push(cand);
    }
  }
  return picked;
}

function formatPreview(lineText: string): string {
  const safe = redactSecrets(lineText.replace(/\s+/g, ' ').trim());
  if (safe.length <= MAX_PREVIEW_CHARS) {
    return safe;
  }
  return safe.slice(0, MAX_PREVIEW_CHARS - 3) + '...';
}

function appendBounded(buffer: string, addition: string, limit: number): { text: string; fit: boolean } {
  if (buffer.length + addition.length <= limit) {
    return { text: buffer + addition, fit: true };
  }
  const remaining = limit - buffer.length;
  if (remaining > 16) {
    return { text: buffer + addition.slice(0, remaining - 3) + '...', fit: false };
  }
  return { text: buffer, fit: false };
}

async function searchTruncatedGitFallback(
  index: RepoIndex,
  parsed: ParsedQuery,
  limit: number,
): Promise<ProjectSearchResult[]> {
  if (!index.truncated || index.mode !== 'git' || limit <= 0) {
    return [];
  }
  const needle = parsed.identifiers[0] ?? parsed.tokens.find(t => t.length >= 3);
  if (!needle) {
    return [];
  }
  const stdout = await runGit(index.canonicalRoot, [
    'grep',
    '-n',
    '-I',
    '-F',
    '--no-color',
    '--max-count',
    '2',
    '-e',
    needle,
    '--',
    '.',
  ]);
  if (!stdout) {
    return [];
  }
  const dirCache = new Map<string, boolean>();
  const verifiedFiles = new Map<string, boolean>();
  const out: ProjectSearchResult[] = [];
  for (const rawLine of stdout.split('\n')) {
    if (!rawLine || out.length >= limit) {
      break;
    }
    const firstColon = rawLine.indexOf(':');
    if (firstColon <= 0) {
      continue;
    }
    const secondColon = rawLine.indexOf(':', firstColon + 1);
    if (secondColon <= firstColon + 1) {
      continue;
    }
    const relPath = normalizeRelPath(rawLine.slice(0, firstColon));
    const lineNum = Number.parseInt(rawLine.slice(firstColon + 1, secondColon), 10);
    if (!relPath || !Number.isFinite(lineNum) || lineNum <= 0) {
      continue;
    }
    if (
      index.files.has(relPath) ||
      hasExcludedDirSegment(relPath) ||
      isSecretPath(relPath) ||
      isBinaryOrNoisyPath(relPath)
    ) {
      continue;
    }
    let ok = verifiedFiles.get(relPath);
    if (ok === undefined) {
      const checked = await safeStatRegularFile(index.canonicalRoot, relPath, dirCache);
      ok = checked.kind === 'ok';
      verifiedFiles.set(relPath, ok);
    }
    if (!ok) {
      continue;
    }
    const lineText = redactSecrets(rawLine.slice(secondColon + 1));
    if (PRIVATE_KEY_HEADER_RE.test(lineText)) {
      continue;
    }
    const baseScore = isTestPath(relPath) && !parsed.wantsTests ? 1.8 : 2.6;
    out.push({
      path: relPath,
      line: lineNum,
      preview: formatPreview(lineText),
      score: Number(baseScore.toFixed(4)),
    });
  }
  return out;
}

async function computeQueryNeuralState(
  index: RepoIndex,
  query: string,
  options?: ProjectSearchOptions,
): Promise<{ queryNeuralEmbedding: Float32Array | null; neuralProviderId: string | null }> {
  const provider = options?.embeddingProvider === undefined ? getProjectEmbeddingProvider() : options.embeddingProvider;
  if (!provider) {
    return { queryNeuralEmbedding: null, neuralProviderId: null };
  }
  try {
    await ensureNeuralEmbeddingsForIndex(index, provider);
    const queryNeuralEmbedding = await resolveQueryNeuralEmbedding(query, provider);
    return { queryNeuralEmbedding, neuralProviderId: provider.id };
  } catch {
    return { queryNeuralEmbedding: null, neuralProviderId: null };
  }
}

export async function searchProject(
  root: string,
  query: string,
  options?: ProjectSearchOptions,
): Promise<ProjectSearchResult[]> {
  if (typeof query !== 'string' || query.trim().length === 0) {
    return [];
  }
  const index = await refreshProjectIndex(root);
  if (!index || index.files.size === 0) {
    return [];
  }
  const parsed = parseQuery(query);
  const { queryNeuralEmbedding, neuralProviderId } = await computeQueryNeuralState(index, query, options);
  const ranked = scoreDocuments(index, parsed, queryNeuralEmbedding, neuralProviderId);
  const results: ProjectSearchResult[] = [];

  for (const item of ranked) {
    if (results.length >= MAX_SEARCH_RESULTS) {
      break;
    }
    const lines = await loadFileLinesFallback(index.canonicalRoot, item.doc);
    const maxPerFile = results.length < 10 ? 2 : 1;
    const picked = selectBestLines(item, parsed, lines, maxPerFile);
    for (let i = 0; i < picked.length; i++) {
      if (results.length >= MAX_SEARCH_RESULTS) {
        break;
      }
      const pick = picked[i];
      if (!pick) {
        continue;
      }
      const lineText = lines[pick.line - 1] ?? item.matchedSymbols[0]?.signature ?? item.doc.relPath;
      const lineScore = i === 0 ? item.score : Number((item.score * 0.92).toFixed(4));
      results.push({
        path: item.doc.relPath,
        line: pick.line,
        preview: formatPreview(lineText),
        score: lineScore,
      });
    }
  }

  if (index.truncated && results.length < MAX_SEARCH_RESULTS) {
    const fallbackHits = await searchTruncatedGitFallback(index, parsed, MAX_SEARCH_RESULTS - results.length);
    results.push(...fallbackHits);
  }

  results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  return results;
}

export async function getProjectContext(root: string, query: string, options?: ProjectSearchOptions): Promise<string> {
  const index = await refreshProjectIndex(root);
  if (!index) {
    return 'Project context unavailable: root directory not found.';
  }

  const skippedParts: string[] = [];
  if (index.lastDelta.skippedSecret > 0) {
    skippedParts.push(`secrets=${String(index.lastDelta.skippedSecret)}`);
  }
  if (index.lastDelta.skippedBinary > 0) {
    skippedParts.push(`binary=${String(index.lastDelta.skippedBinary)}`);
  }
  if (index.lastDelta.skippedSymlink > 0) {
    skippedParts.push(`symlinks=${String(index.lastDelta.skippedSymlink)}`);
  }
  if (index.lastDelta.skippedOversize > 0) {
    skippedParts.push(`oversize=${String(index.lastDelta.skippedOversize)}`);
  }
  const skippedSummary = skippedParts.length > 0 ? ` | skipped: ${skippedParts.join(', ')}` : '';
  const truncatedNote = index.truncated ? ' | truncated' : '';
  let out = `Project context (${String(index.files.size)} files, mode=${index.mode}${truncatedNote}${skippedSummary})\n`;

  if (index.files.size === 0) {
    return appendBounded(out, 'No indexable text files found.', MAX_CONTEXT_CHARS).text;
  }

  const trimmedQuery = typeof query === 'string' ? query.trim() : '';
  if (trimmedQuery.length === 0) {
    // Overview mode: central files by reverse dependency count and top exported symbols.
    const files = Array.from(index.files.values()).sort((a, b) => {
      const ra = index.reverseDeps.get(a.relPath)?.length ?? 0;
      const rb = index.reverseDeps.get(b.relPath)?.length ?? 0;
      if (ra !== rb) {
        return rb - ra;
      }
      return a.relPath.localeCompare(b.relPath);
    });
    const overviewHeader = '\nKey files:\n';
    out = appendBounded(out, overviewHeader, MAX_CONTEXT_CHARS).text;
    for (const doc of files.slice(0, 12)) {
      const impCount = index.forwardDeps.get(doc.relPath)?.length ?? 0;
      const refCount = index.reverseDeps.get(doc.relPath)?.length ?? 0;
      const exported = doc.symbols
        .filter(s => s.exported && s.kind !== 'heading')
        .slice(0, 4)
        .map(s => s.name);
      const symText = exported.length > 0 ? ` [${exported.join(', ')}]` : '';
      const line = `- ${doc.relPath} (imports=${String(impCount)}, importedBy=${String(refCount)})${symText}\n`;
      const next = appendBounded(out, line, MAX_CONTEXT_CHARS);
      out = next.text;
      if (!next.fit) {
        return out;
      }
    }
    return out.trimEnd();
  }

  const parsed = parseQuery(trimmedQuery);
  const { queryNeuralEmbedding, neuralProviderId } = await computeQueryNeuralState(index, trimmedQuery, options);
  const ranked = scoreDocuments(index, parsed, queryNeuralEmbedding, neuralProviderId);
  if (ranked.length === 0) {
    return appendBounded(out, 'No strong matches found for query.', MAX_CONTEXT_CHARS).text;
  }

  // 1. Matched symbols & cross-file references
  const topSymbols: SymbolLocation[] = [];
  const seenSym = new Set<string>();
  for (const item of ranked.slice(0, 8)) {
    for (const sym of item.matchedSymbols) {
      const key = `${sym.path}:${String(sym.line)}:${sym.name}`;
      if (!seenSym.has(key)) {
        seenSym.add(key);
        topSymbols.push(sym);
      }
      if (topSymbols.length >= 10) {
        break;
      }
    }
    if (topSymbols.length >= 10) {
      break;
    }
  }

  if (topSymbols.length > 0) {
    let section = '\nSymbols & references:\n';
    for (const sym of topSymbols) {
      const refs = (index.symbolRefs.get(sym.name.toLowerCase()) ?? [])
        .filter(r => r.path !== sym.path)
        .slice(0, 4)
        .map(r => `${r.path}:${String(r.lines[0] ?? 1)}`);
      const refSuffix = refs.length > 0 ? ` | refs: ${refs.join(', ')}` : '';
      section += `- ${sym.name} (${sym.kind}) at ${sym.path}:${String(sym.line)}${refSuffix}\n`;
    }
    const next = appendBounded(out, section, MAX_CONTEXT_CHARS);
    out = next.text;
    if (!next.fit) {
      return out.slice(0, MAX_CONTEXT_CHARS);
    }
  }

  // 2. Compact dependency map for top files
  const depLines: string[] = [];
  for (const item of ranked.slice(0, 6)) {
    const imports = (index.forwardDeps.get(item.doc.relPath) ?? []).slice(0, 5);
    const importedBy = (index.reverseDeps.get(item.doc.relPath) ?? []).slice(0, 5);
    if (imports.length > 0 || importedBy.length > 0) {
      const parts: string[] = [];
      if (imports.length > 0) {
        parts.push(`imports [${imports.join(', ')}]`);
      }
      if (importedBy.length > 0) {
        parts.push(`imported by [${importedBy.join(', ')}]`);
      }
      depLines.push(`- ${item.doc.relPath}: ${parts.join(' | ')}`);
    }
  }
  if (depLines.length > 0) {
    const next = appendBounded(out, `\nDependencies:\n${depLines.join('\n')}\n`, MAX_CONTEXT_CHARS);
    out = next.text;
    if (!next.fit) {
      return out.slice(0, MAX_CONTEXT_CHARS);
    }
  }

  // 3. Relevant code/text excerpts
  const headerNext = appendBounded(out, '\nRelevant excerpts:\n', MAX_CONTEXT_CHARS);
  out = headerNext.text;
  if (!headerNext.fit) {
    return out.slice(0, MAX_CONTEXT_CHARS);
  }

  for (const item of ranked.slice(0, 8)) {
    if (out.length >= MAX_CONTEXT_CHARS - 64) {
      break;
    }
    const lines = await loadFileLinesFallback(index.canonicalRoot, item.doc);
    const picked = selectBestLines(item, parsed, lines, 1);
    const center = picked[0]?.line ?? 1;
    const startLine = Math.max(1, center - 2);
    const endLine = lines.length > 0 ? Math.min(lines.length, center + 4) : center;
    const excerptLines: string[] = [];
    for (let ln = startLine; ln <= endLine; ln++) {
      const text = redactSecrets(lines[ln - 1] ?? '');
      excerptLines.push(`  L${String(ln)}: ${text.length > 180 ? text.slice(0, 177) + '...' : text}`);
    }
    const block = `\n### ${item.doc.relPath}:${String(center)} (score=${item.score.toFixed(2)})\n${excerptLines.join('\n')}\n`;
    const next = appendBounded(out, block, MAX_CONTEXT_CHARS);
    out = next.text;
    if (!next.fit) {
      break;
    }
  }

  return out.length > MAX_CONTEXT_CHARS ? out.slice(0, MAX_CONTEXT_CHARS - 3) + '...' : out.trimEnd();
}

export async function getProjectIndexStats(root: string): Promise<ProjectIndexStats | null> {
  const index = await refreshProjectIndex(root);
  if (!index) {
    return null;
  }
  let symbolCount = 0;
  for (const doc of index.files.values()) {
    symbolCount += doc.symbols.length;
  }
  let edgeCount = 0;
  for (const deps of index.forwardDeps.values()) {
    edgeCount += deps.length;
  }
  return {
    root: index.canonicalRoot,
    mode: index.mode,
    gitHead: index.gitHead,
    fileCount: index.files.size,
    symbolCount,
    storedBytes: index.storedBytes,
    edgeCount,
    truncated: index.truncated,
    lastDelta: { ...index.lastDelta },
  };
}

export async function getProjectDependencies(root: string, relPath: string): Promise<DependencySnapshot | null> {
  const index = await refreshProjectIndex(root);
  if (!index) {
    return null;
  }
  const normalized = normalizeRelPath(relPath);
  if (!normalized || !index.files.has(normalized)) {
    return null;
  }
  return {
    imports: [...(index.forwardDeps.get(normalized) ?? [])],
    importedBy: [...(index.reverseDeps.get(normalized) ?? [])],
  };
}
