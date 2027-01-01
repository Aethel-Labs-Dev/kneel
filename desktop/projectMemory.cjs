'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');

const VALID_KINDS = Object.freeze(['decision', 'convention', 'correction']);
const VALID_KIND_SET = new Set(VALID_KINDS);
const KIND_PRIORITY = Object.freeze({
  correction: 0,
  decision: 1,
  convention: 2,
});

const STORE_VERSION = 1;
const STORE_SUBDIR = 'project-memory';
const MAX_ENTRY_TEXT_CHARS = 1000;
const MAX_ENTRIES_PER_PROJECT = 100;
const DEFAULT_MAX_CONTEXT_CHARS = 1600;
const MIN_CONTEXT_CHARS = 120;
const HARD_MAX_CONTEXT_CHARS = 4000;

const DIRECT_CREDENTIAL_PATTERNS = [
  /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?(?:PRIVATE KEY|CERTIFICATE)-----/i,
  /\bsk-(?:proj-|ant-|or-v1-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
  /\bxai-[A-Za-z0-9_-]{16,}\b/,
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}\b/,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bhf_[A-Za-z0-9]{16,}\b/,
  /\bnpm_[A-Za-z0-9]{16,}\b/,
  /\bpypi-[A-Za-z0-9_-]{16,}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/i,
  /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^\s/]+/,
  /\b[A-Z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_KEY|SECRET_ACCESS_KEY|ACCESS_TOKEN|REFRESH_TOKEN|AUTH_TOKEN|CLIENT_SECRET|PRIVATE_KEY|PASSWORD|PASSWD|DATABASE_URL|SIGNING_SECRET|WEBHOOK_SECRET)\s*=\s*["']?[^\s"']{4,}/i,
];

const COLON_SECRET_ASSIGNMENT_RE =
  /\b(?:api[_-]?key|secret[_-]?key|access[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|private[_-]?key|client[_-]?secret|password|passwd|secret)\s*:\s*([^\n]+)/gi;

function containsCredentialLikeContent(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return false;
  }
  for (const pattern of DIRECT_CREDENTIAL_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  COLON_SECRET_ASSIGNMENT_RE.lastIndex = 0;
  let match;
  while ((match = COLON_SECRET_ASSIGNMENT_RE.exec(text)) !== null) {
    const rest = match[1].trim();
    if (/^["'][^"'\n]{4,}["']/.test(rest)) {
      return true;
    }
    const tokenMatch = /^([^\s,;]+)/.exec(rest);
    if (!tokenMatch) {
      continue;
    }
    const token = tokenMatch[1];
    const trailing = rest.slice(token.length).trim();
    const isTerminal = trailing.length === 0 || /^[;,]/.test(trailing);
    const hasSecretShape = /[0-9_+=/-]|[A-Z].*[a-z]|[a-z].*[A-Z]/.test(token);
    if (token.length >= 6 && (isTerminal || hasSecretShape)) {
      return true;
    }
  }
  return false;
}

async function resolveRealPath(targetPath) {
  if (typeof fsp.realpath.native === 'function') {
    return fsp.realpath.native(targetPath);
  }
  return fsp.realpath(targetPath);
}

/**
 * Canonicalizes a project root path, resolving symlinks even when the leaf
 * directory does not yet exist on disk.
 */
async function canonicalizeProjectRoot(root) {
  if (typeof root !== 'string' || root.trim().length === 0) {
    throw new TypeError('Project root must be a non-empty string path.');
  }
  const resolved = path.resolve(root.trim());
  try {
    return await resolveRealPath(resolved);
  } catch {
    const segments = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return resolved;
      }
      segments.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const realAncestor = await resolveRealPath(cursor);
        return path.join(realAncestor, ...segments);
      } catch {
        // Keep walking up until an existing ancestor is found.
      }
    }
  }
}

function normalizeEntryInput(entry) {
  if (entry == null || typeof entry !== 'object') {
    throw new TypeError('Memory entry must be an object with { kind, text }.');
  }
  const { kind, text } = entry;
  if (typeof kind !== 'string' || !VALID_KIND_SET.has(kind)) {
    throw new Error(`Invalid memory kind "${String(kind)}". Expected one of: ${VALID_KINDS.join(', ')}.`);
  }
  if (typeof text !== 'string') {
    throw new TypeError('Memory text must be a string.');
  }
  if (text.includes('\0')) {
    throw new Error('Memory text must not contain null bytes.');
  }
  const normalizedText = text.replace(/\r\n?/g, '\n').trim();
  if (normalizedText.length === 0) {
    throw new Error('Memory text must not be empty.');
  }
  if (normalizedText.length > MAX_ENTRY_TEXT_CHARS) {
    throw new Error(`Memory text exceeds maximum length of ${MAX_ENTRY_TEXT_CHARS} characters.`);
  }
  if (containsCredentialLikeContent(normalizedText)) {
    throw new Error('Refusing to save credential-like content to project memory.');
  }
  return { kind, text: normalizedText };
}

function clonePublicEntries(entries) {
  return entries.map(({ id, kind, text }) => ({ id, kind, text }));
}

function storeFilePath(storeDir, canonicalRoot) {
  const hash = crypto.createHash('sha256').update(canonicalRoot, 'utf8').digest('hex');
  return path.join(storeDir, `${hash}.json`);
}

async function readProjectStore(filePath, canonicalRoot) {
  let raw;
  try {
    raw = await fsp.readFile(filePath, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return { version: STORE_VERSION, root: canonicalRoot, entries: [] };
    }
    throw new Error(`Failed to read project memory store: ${error.message}`, { cause: error });
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error('Project memory store contains invalid JSON.', { cause: error });
  }

  if (parsed == null || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
    throw new Error('Project memory store has an unexpected format.');
  }
  if (typeof parsed.root === 'string' && parsed.root !== canonicalRoot) {
    throw new Error('Project memory store root mismatch.');
  }

  const entries = [];
  for (const item of parsed.entries) {
    if (
      item &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      item.id.length > 0 &&
      VALID_KIND_SET.has(item.kind) &&
      typeof item.text === 'string' &&
      item.text.length > 0
    ) {
      entries.push({
        id: item.id,
        kind: item.kind,
        text: item.text,
      });
    }
  }
  return { version: STORE_VERSION, root: canonicalRoot, entries };
}

async function writeProjectStoreAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomUUID()}`);
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;

  let handle;
  try {
    handle = await fsp.open(tmpPath, 'wx', 0o600);
    await handle.writeFile(serialized, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fsp.rename(tmpPath, filePath);
  } catch (error) {
    if (handle) {
      await handle.close().catch(() => {});
    }
    await fsp.unlink(tmpPath).catch(() => {});
    throw new Error(`Failed to persist project memory atomically: ${error.message}`, { cause: error });
  }
}

function sanitizeLineText(text) {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function clampMaxChars(rawMaxChars) {
  if (rawMaxChars === undefined) {
    return DEFAULT_MAX_CONTEXT_CHARS;
  }
  if (typeof rawMaxChars !== 'number' || !Number.isFinite(rawMaxChars)) {
    throw new TypeError('options.maxChars must be a finite number.');
  }
  const rounded = Math.floor(rawMaxChars);
  return Math.max(MIN_CONTEXT_CHARS, Math.min(HARD_MAX_CONTEXT_CHARS, rounded));
}

function formatBoundedContext(canonicalRoot, entries, maxChars) {
  if (entries.length === 0) {
    return '';
  }

  // Prioritize corrections, then decisions, then conventions; newest first within each kind.
  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const kindDiff = KIND_PRIORITY[a.entry.kind] - KIND_PRIORITY[b.entry.kind];
      if (kindDiff !== 0) {
        return kindDiff;
      }
      return b.index - a.index;
    })
    .map(({ entry }) => entry);

  const projectLabel = path.basename(canonicalRoot) || canonicalRoot;
  const header = `Project memory (user-curated, scoped to ${projectLabel}):`;
  const lines = [header];
  let usedChars = header.length;
  let omitted = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const item = ordered[i];
    const line = `- [${item.kind}] ${sanitizeLineText(item.text)}`;
    const remainingCount = ordered.length - i - 1;
    const suffixReserve = remainingCount > 0 ? `\n[... ${remainingCount} more entries omitted]` : '';

    if (usedChars + 1 + line.length + suffixReserve.length <= maxChars) {
      lines.push(line);
      usedChars += 1 + line.length;
    } else {
      omitted = ordered.length - i;
      break;
    }
  }

  if (lines.length === 1 && ordered.length > 0) {
    // Ensure at least a truncated single highest-priority entry fits within maxChars.
    const first = ordered[0];
    const prefix = `- [${first.kind}] `;
    const note = ordered.length > 1 ? `\n[... ${ordered.length - 1} more entries omitted]` : '';
    const available = maxChars - header.length - 1 - prefix.length - note.length;
    if (available > 10) {
      const clipped = `${sanitizeLineText(first.text).slice(0, available - 3)}...`;
      const clippedLine = `${prefix}${clipped}`;
      lines.push(clippedLine);
      usedChars += 1 + clippedLine.length;
      omitted = ordered.length - 1;
    }
  }

  if (omitted > 0) {
    const suffix = `[... ${omitted} more ${omitted === 1 ? 'entry' : 'entries'} omitted]`;
    if (usedChars + 1 + suffix.length <= maxChars) {
      lines.push(suffix);
    }
  }

  const output = lines.join('\n');
  return output.length <= maxChars ? output : output.slice(0, maxChars);
}

/**
 * Creates a user-curated, path-scoped local project memory store rooted inside userDataDir.
 */
function createProjectMemory(userDataDir) {
  if (typeof userDataDir !== 'string' || userDataDir.trim().length === 0) {
    throw new TypeError('userDataDir must be a non-empty string path.');
  }
  const storeDir = path.join(path.resolve(userDataDir.trim()), STORE_SUBDIR);
  const queues = new Map();

  function enqueue(filePath, task) {
    const previous = queues.get(filePath) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => {
        if (queues.get(filePath) === tail) {
          queues.delete(filePath);
        }
      },
      () => {
        if (queues.get(filePath) === tail) {
          queues.delete(filePath);
        }
      },
    );
    queues.set(filePath, tail);
    return run;
  }

  async function list(root) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const filePath = storeFilePath(storeDir, canonicalRoot);
    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      return clonePublicEntries(store.entries);
    });
  }

  async function save(root, entry) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const { kind, text } = normalizeEntryInput(entry);
    const filePath = storeFilePath(storeDir, canonicalRoot);

    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      const existing = store.entries.find(item => item.kind === kind && item.text === text);
      if (existing) {
        return clonePublicEntries(store.entries);
      }
      if (store.entries.length >= MAX_ENTRIES_PER_PROJECT) {
        throw new Error(
          `Project memory limit (${MAX_ENTRIES_PER_PROJECT}) reached for this project; remove an entry before saving more.`,
        );
      }
      store.entries.push({
        id: crypto.randomUUID(),
        kind,
        text,
      });
      await writeProjectStoreAtomic(filePath, store);
      return clonePublicEntries(store.entries);
    });
  }

  async function remove(root, id) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new TypeError('Memory entry id must be a non-empty string.');
    }
    const targetId = id.trim();
    const filePath = storeFilePath(storeDir, canonicalRoot);

    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      const nextEntries = store.entries.filter(item => item.id !== targetId);
      if (nextEntries.length !== store.entries.length) {
        store.entries = nextEntries;
        await writeProjectStoreAtomic(filePath, store);
      }
      return clonePublicEntries(store.entries);
    });
  }

  async function context(root, options = {}) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const maxChars = clampMaxChars(options?.maxChars);
    const filePath = storeFilePath(storeDir, canonicalRoot);

    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      return formatBoundedContext(canonicalRoot, store.entries, maxChars);
    });
  }

  return {
    list,
    save,
    remove,
    context,
  };
}

module.exports = {
  createProjectMemory,
  canonicalizeProjectRoot,
  containsCredentialLikeContent,
  VALID_KINDS,
  DEFAULT_MAX_CONTEXT_CHARS,
  HARD_MAX_CONTEXT_CHARS,
  MAX_ENTRIES_PER_PROJECT,
  MAX_ENTRY_TEXT_CHARS,
};
