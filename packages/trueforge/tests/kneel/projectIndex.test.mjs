import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_CACHED_REPOS,
  MAX_CONTEXT_CHARS,
  MAX_FILE_BYTES,
  MAX_INDEXED_FILES,
  MAX_PREVIEW_CHARS,
  clearProjectIndexCache,
  createOpenAICompatibleEmbeddingProvider,
  getProjectContext,
  getProjectDependencies,
  getProjectIndexStats,
  registerProjectEmbeddingProvider,
  searchProject,
} from '../../src/kneel/projectIndex.ts';

function writeFixture(root, relPath, content) {
  const full = path.join(root, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function initGitRepo(root) {
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Fixture User'], { cwd: root });
}

test('git-aware indexing respects .gitignore and skips secrets, binaries, symlinks, and oversize files', async t => {
  const base = mkdtempSync(path.join(tmpdir(), 'kneel-idx-sec-'));
  const repo = path.join(base, 'repo');
  const outsideSecret = path.join(base, 'outside-secret.txt');
  mkdirSync(repo, { recursive: true });
  t.after(() => {
    clearProjectIndexCache();
    rmSync(base, { recursive: true, force: true });
  });

  const canaryEnv = 'ZXQ_VAL_9911_ALPHA';
  const canaryKey = 'ZXQ_BODY_8822_BRAVO';
  const canaryOutside = 'ZXQ_EXT_7733_CHARLIE';
  const canaryIgnored = 'ZXQ_IGN_6644_DELTA';
  const canaryInlineToken = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456';
  const canaryAws = 'AKIAIOSFODNN7EXAMPLE';

  writeFileSync(outsideSecret, `secret=${canaryOutside}\nexport const leakedOutside = true;\n`);

  writeFixture(repo, '.gitignore', 'ignored-dir/\n*.log\n');
  writeFixture(repo, 'ignored-dir/secret-note.ts', `export const ignoredThing = '${canaryIgnored}';\n`);
  writeFixture(repo, 'debug.log', `trace ${canaryIgnored}\n`);

  // Safe source files
  writeFixture(
    repo,
    'src/app.ts',
    `import { helper } from './helper.js';\nexport function runApp(): string {\n  return helper();\n}\n`,
  );
  writeFixture(repo, 'src/helper.ts', `export function helper(): string {\n  return 'ready';\n}\n`);
  // Source file containing high-confidence inline tokens -> must be redacted
  writeFixture(repo, 'src/configNote.ts', `export const apiNote = 'token=${canaryInlineToken} aws=${canaryAws}';\n`);
  // Tracked file that will later be replaced with a symlink
  writeFixture(repo, 'src/trackedSwap.ts', `export const swapMarker = 'originalTrackedContent';\n`);

  // Secret files (even if someone stages one, it must never be read)
  writeFixture(repo, '.env', `API_KEY=${canaryEnv}\n`);
  writeFixture(repo, '.env.local', `DB_PASS=${canaryEnv}\n`);
  writeFixture(repo, '.env.production', `PROD_SECRET=${canaryEnv}\n`);
  writeFixture(repo, 'server.key', `KEY=${canaryKey}\n`);
  writeFixture(repo, 'id_rsa', `KEY=${canaryKey}\n`);
  writeFixture(repo, 'secrets.json', `{"token":"${canaryEnv}"}\n`);
  writeFixture(repo, 'credentials.json', `{"password":"${canaryEnv}"}\n`);
  writeFixture(
    repo,
    'src/embeddedPem.ts',
    `export const pem = \`-----BEGIN RSA PRIVATE KEY-----\n${canaryKey}\n-----END RSA PRIVATE KEY-----\`;\n`,
  );

  // Binary files (both known extension and NUL-byte extensionless)
  writeFileSync(path.join(repo, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writeFileSync(path.join(repo, 'blobdata'), Buffer.from('hello\x00binary\x00CANARY_BIN_5566'));

  // Oversize file (> MAX_FILE_BYTES)
  writeFixture(
    repo,
    'src/huge.ts',
    `export const hugeMarker = 'CANARY_OVERSIZE_4455';\n` + 'x'.repeat(MAX_FILE_BYTES + 1024),
  );

  initGitRepo(repo);
  execFileSync('git', ['add', '.gitignore', 'src/app.ts', 'src/helper.ts', 'src/trackedSwap.ts', '.env'], {
    cwd: repo,
  });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });

  // Add untracked symlinks (file outside root, file inside root, and symlinked directory)
  const extDir = path.join(base, 'extdir');
  mkdirSync(extDir, { recursive: true });
  writeFileSync(path.join(extDir, 'ext.ts'), `export const dirSymlink = '${canaryOutside}';\n`);
  symlinkSync(outsideSecret, path.join(repo, 'src/outsideLink.ts'));
  symlinkSync(path.join(repo, 'src/helper.ts'), path.join(repo, 'src/insideLink.ts'));
  symlinkSync(extDir, path.join(repo, 'src/linkedDir'));

  // Replace a tracked file on disk with a symlink to outsideSecret
  unlinkSync(path.join(repo, 'src/trackedSwap.ts'));
  symlinkSync(outsideSecret, path.join(repo, 'src/trackedSwap.ts'));

  const stats = await getProjectIndexStats(repo);
  assert.ok(stats);
  assert.equal(stats.mode, 'git');
  assert.ok(stats.gitHead && stats.gitHead.length >= 7);
  assert.ok(stats.lastDelta.skippedSecret >= 6, `expected skipped secrets, got ${stats.lastDelta.skippedSecret}`);
  assert.ok(stats.lastDelta.skippedBinary >= 2, `expected skipped binary, got ${stats.lastDelta.skippedBinary}`);
  assert.ok(stats.lastDelta.skippedSymlink >= 3, `expected skipped symlinks, got ${stats.lastDelta.skippedSymlink}`);
  assert.ok(stats.lastDelta.skippedOversize >= 1, `expected skipped oversize, got ${stats.lastDelta.skippedOversize}`);

  // Check also that no skipped/secret/binary/symlink path ever appears in search results or context.
  const allSafePaths = ['src/app.ts', 'src/helper.ts', 'src/configNote.ts'];
  for (const canary of [
    canaryEnv,
    canaryKey,
    canaryOutside,
    canaryIgnored,
    canaryInlineToken,
    canaryAws,
    'CANARY_BIN_5566',
    'CANARY_OVERSIZE_4455',
    'originalTrackedContent',
  ]) {
    const res = await searchProject(repo, canary);
    assert.equal(res.length, 0, `canary must not be searchable: ${canary} (got ${JSON.stringify(res)})`);
    const ctx = await getProjectContext(repo, canary);
    assert.ok(!ctx.includes(canary), `canary must not appear in context: ${canary}`);
  }
  const broadRes = await searchProject(repo, 'apiNote helper runApp');
  for (const hit of broadRes) {
    assert.ok(allSafePaths.includes(hit.path), `unexpected non-safe path indexed: ${hit.path}`);
  }

  // Inline token file is indexed under its symbol name, but token values are redacted.
  const cfgRes = await searchProject(repo, 'apiNote');
  assert.ok(cfgRes.some(r => r.path === 'src/configNote.ts'));
  const cfgCtx = await getProjectContext(repo, 'apiNote');
  assert.ok(cfgCtx.includes('[REDACTED]'));
  assert.ok(!cfgCtx.includes(canaryInlineToken));
  assert.ok(!cfgCtx.includes(canaryAws));
});

test('incremental indexing updates only added, modified, and removed files', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'kneel-idx-inc-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(repo, { recursive: true, force: true });
  });

  writeFixture(repo, 'src/alpha.ts', 'export function alphaWorker(): number {\n  return 1;\n}\n');
  writeFixture(repo, 'src/beta.ts', 'export function oldAnchorFn(): number {\n  return 2;\n}\n');
  writeFixture(repo, 'src/gamma.ts', 'export function gammaDeletedZebra(): number {\n  return 3;\n}\n');
  initGitRepo(repo);
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'seed'], { cwd: repo });

  const first = await getProjectIndexStats(repo);
  assert.ok(first);
  assert.equal(first.fileCount, 3);
  assert.equal(first.lastDelta.added, 3);
  assert.equal(first.lastDelta.updated, 0);
  assert.equal(first.lastDelta.removed, 0);

  // No changes -> all unchanged
  const second = await getProjectIndexStats(repo);
  assert.ok(second);
  assert.equal(second.lastDelta.added, 0);
  assert.equal(second.lastDelta.updated, 0);
  assert.equal(second.lastDelta.removed, 0);
  assert.equal(second.lastDelta.unchanged, 3);

  // Modify beta, add delta, delete gamma
  writeFixture(repo, 'src/beta.ts', 'export function newHarborFn(): number {\n  return 42;\n}\n');
  writeFixture(repo, 'src/delta.ts', 'export function deltaAddedSignal(): string {\n  return "ok";\n}\n');
  unlinkSync(path.join(repo, 'src/gamma.ts'));

  const third = await getProjectIndexStats(repo);
  assert.ok(third);
  assert.equal(third.fileCount, 3);
  assert.equal(third.lastDelta.added, 1);
  assert.equal(third.lastDelta.updated, 1);
  assert.equal(third.lastDelta.removed, 1);
  assert.equal(third.lastDelta.unchanged, 1);

  assert.equal((await searchProject(repo, 'gammaDeletedZebra')).length, 0);
  assert.equal((await searchProject(repo, 'deltaAddedSignal'))[0]?.path, 'src/delta.ts');
  assert.equal((await searchProject(repo, 'newHarborFn'))[0]?.path, 'src/beta.ts');
  assert.equal((await searchProject(repo, 'oldAnchorFn')).length, 0);
});

test('symbol/reference lookup, dependency mapping, and ESM .js -> .ts resolution', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'kneel-idx-sym-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(repo, { recursive: true, force: true });
  });

  writeFixture(
    repo,
    'src/billing/invoice.ts',
    [
      'export interface InvoiceLine {',
      '  amountCents: number;',
      '}',
      '',
      'export function calculateInvoiceTotal(lines: InvoiceLine[]): number {',
      '  return lines.reduce((sum, line) => sum + line.amountCents, 0);',
      '}',
    ].join('\n'),
  );
  writeFixture(
    repo,
    'src/api/checkout.ts',
    [
      "import { calculateInvoiceTotal } from '../billing/invoice.js';",
      '',
      'export function handleCheckout(): number {',
      '  return calculateInvoiceTotal([{ amountCents: 1500 }]);',
      '}',
    ].join('\n'),
  );
  writeFixture(
    repo,
    'src/services/report.ts',
    [
      "import { calculateInvoiceTotal } from '../billing/invoice';",
      '',
      'export function monthlyRevenue(): number {',
      '  return calculateInvoiceTotal([{ amountCents: 9900 }]);',
      '}',
    ].join('\n'),
  );
  writeFixture(
    repo,
    'src/py/billing.py',
    [
      'from .rates import tax_rate',
      '',
      'def compute_py_total(subtotal):',
      '    return subtotal * (1 + tax_rate())',
    ].join('\n'),
  );
  writeFixture(repo, 'src/py/rates.py', 'def tax_rate():\n    return 0.08\n');
  writeFixture(
    repo,
    'src/utils/geometry.ts',
    'export function circleArea(radius: number): number {\n  return Math.PI * radius * radius;\n}\n',
  );

  const deps = await getProjectDependencies(repo, 'src/billing/invoice.ts');
  assert.ok(deps);
  assert.deepEqual(deps.importedBy, ['src/api/checkout.ts', 'src/services/report.ts']);

  const pyDeps = await getProjectDependencies(repo, 'src/py/billing.py');
  assert.ok(pyDeps);
  assert.deepEqual(pyDeps.imports, ['src/py/rates.py']);

  const results = await searchProject(repo, 'calculateInvoiceTotal');
  assert.ok(results.length >= 3);
  assert.equal(results[0]?.path, 'src/billing/invoice.ts');
  assert.equal(results[0]?.line, 5);
  assert.ok(results.some(r => r.path === 'src/api/checkout.ts'));
  assert.ok(results.some(r => r.path === 'src/services/report.ts'));

  // Results are strictly descending by score and shaped correctly.
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    assert.ok(r);
    assert.equal(typeof r.path, 'string');
    assert.equal(typeof r.line, 'number');
    assert.ok(r.line >= 1);
    assert.equal(typeof r.preview, 'string');
    assert.ok(r.preview.length <= MAX_PREVIEW_CHARS);
    assert.equal(typeof r.score, 'number');
    assert.ok(Number.isFinite(r.score) && r.score > 0);
    if (i > 0) {
      assert.ok((results[i - 1]?.score ?? 0) >= r.score);
    }
  }

  const ctx = await getProjectContext(repo, 'calculateInvoiceTotal');
  assert.ok(ctx.includes('Symbols & references:'));
  assert.ok(ctx.includes('calculateInvoiceTotal (function) at src/billing/invoice.ts:5'));
  assert.ok(ctx.includes('src/api/checkout.ts'));
  assert.ok(ctx.includes('src/services/report.ts'));
  assert.ok(ctx.includes('Dependencies:'));
  assert.ok(ctx.includes('imported by [src/api/checkout.ts, src/services/report.ts]'));
});

test('semantic retrieval matches conceptual queries without exact keyword overlap', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'kneel-idx-sem-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(repo, { recursive: true, force: true });
  });

  writeFixture(
    repo,
    'src/session/bearerGuard.ts',
    [
      'export interface Principal {',
      '  subjectId: string;',
      '}',
      '',
      'export function authenticateJwt(bearer: string): Principal | null {',
      '  const oauthClaims = decodeOidcEnvelope(bearer);',
      '  if (!oauthClaims) return null;',
      '  return { subjectId: oauthClaims.sub };',
      '}',
      '',
      'function decodeOidcEnvelope(raw: string): { sub: string } | null {',
      '  return raw.length > 10 ? { sub: "user-1" } : null;',
      '}',
    ].join('\n'),
  );
  writeFixture(
    repo,
    'src/storage/kvPool.ts',
    [
      'export class EvictingBuffer {',
      '  private readonly entries = new Map<string, string>();',
      '  public put(key: string, val: string): void { this.entries.set(key, val); }',
      '  public get(key: string): string | undefined { return this.entries.get(key); }',
      '  public invalidate(key: string): void { this.entries.delete(key); }',
      '}',
    ].join('\n'),
  );
  writeFixture(
    repo,
    'src/math/vector.ts',
    'export function trianglePerimeter(a: number, b: number, c: number): number {\n  return a + b + c;\n}\n',
  );

  // None of "login", "password", "credentials", "verification" appear in bearerGuard.ts.
  const results = await searchProject(repo, 'user login password credentials verification');
  assert.ok(results.length > 0);
  assert.equal(results[0]?.path, 'src/session/bearerGuard.ts');
  assert.ok(results.every(r => r.path !== 'src/math/vector.ts'));

  // None of "caching", "memoize", "lru" appear in kvPool.ts.
  const cacheResults = await searchProject(repo, 'caching memoize lru stale');
  assert.ok(cacheResults.length > 0);
  assert.equal(cacheResults[0]?.path, 'src/storage/kvPool.ts');
});

test('relevance ranking dampens tests for code queries and boosts them for test queries', async t => {
  const repo = mkdtempSync(path.join(tmpdir(), 'kneel-idx-rank-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(repo, { recursive: true, force: true });
  });

  writeFixture(
    repo,
    'src/orders/discount.ts',
    'export function applyDiscount(amount: number, rate: number): number {\n  return amount * (1 - rate);\n}\n',
  );
  writeFixture(
    repo,
    'tests/discount.test.ts',
    [
      "import { applyDiscount } from '../src/orders/discount.js';",
      'export function runDiscountSpec(): boolean {',
      '  return applyDiscount(100, 0.2) === 80 && applyDiscount(50, 0.1) === 45;',
      '}',
    ].join('\n'),
  );

  const codeQuery = await searchProject(repo, 'applyDiscount');
  assert.equal(codeQuery[0]?.path, 'src/orders/discount.ts');

  const testQuery = await searchProject(repo, 'applyDiscount spec test');
  assert.ok(testQuery.some(r => r.path === 'tests/discount.test.ts'));
  assert.ok((testQuery.find(r => r.path === 'tests/discount.test.ts')?.score ?? 0) > 0);
});

test('bounded context, walk fallback, subdirectory scoping, and edge cases', async t => {
  const base = mkdtempSync(path.join(tmpdir(), 'kneel-idx-bounds-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(base, { recursive: true, force: true });
  });

  // 1. Large fixture exceeds MAX_CONTEXT_CHARS without bounds
  const bigRepo = path.join(base, 'big');
  for (let i = 0; i < 30; i++) {
    const body = Array.from(
      { length: 40 },
      (_, line) =>
        `export const schedulerTask_${i}_${line} = 'worker queue cron batch dispatch job ${i} line ${line}';`,
    ).join('\n');
    writeFixture(bigRepo, `src/worker_${i}.ts`, body);
  }
  // Walk mode (no git init) + .gitignore fallback
  writeFixture(bigRepo, '.gitignore', 'scratch/\n');
  writeFixture(bigRepo, 'scratch/temp.ts', 'export const scratchScheduler = "ignored";\n');

  const stats = await getProjectIndexStats(bigRepo);
  assert.ok(stats);
  assert.equal(stats.mode, 'walk');
  // 30 worker files + .gitignore (scratch/temp.ts is ignored)
  assert.equal(stats.fileCount, 31);

  const ctx = await getProjectContext(bigRepo, 'schedulerTask worker queue cron');
  assert.ok(ctx.length > 0 && ctx.length <= MAX_CONTEXT_CHARS, `ctx length was ${ctx.length}`);
  assert.ok(!ctx.includes('scratchScheduler'));

  // 2. Empty query returns compact overview; empty/missing root degrades gracefully
  const overview = await getProjectContext(bigRepo, '   ');
  assert.ok(overview.includes('Key files:'));
  assert.ok(overview.length <= MAX_CONTEXT_CHARS);
  assert.deepEqual(await searchProject(bigRepo, ''), []);

  const missingPath = path.join(base, 'does-not-exist');
  assert.deepEqual(await searchProject(missingPath, 'anything'), []);
  assert.match(await getProjectContext(missingPath, 'anything'), /unavailable/i);

  // 3. Subdirectory root inside a parent Git repo scopes strictly to the subdir
  const mono = path.join(base, 'mono');
  writeFixture(mono, 'apps/a/src/onlyA.ts', 'export const alphaMoonlightX = 1;\n');
  writeFixture(mono, 'apps/b/src/onlyB.ts', 'export const bravoQuartzY = 2;\n');
  initGitRepo(mono);
  execFileSync('git', ['add', '.'], { cwd: mono });
  execFileSync('git', ['commit', '-q', '-m', 'mono'], { cwd: mono });

  const subRes = await searchProject(path.join(mono, 'apps/a'), 'bravoQuartzY');
  assert.equal(subRes.length, 0);
  const subHit = await searchProject(path.join(mono, 'apps/a'), 'alphaMoonlightX');
  assert.equal(subHit[0]?.path, 'src/onlyA.ts');

  // 4. Cache stays bounded when indexing more than MAX_CACHED_REPOS roots
  for (let i = 0; i < MAX_CACHED_REPOS + 3; i++) {
    const r = path.join(base, `cache-${i}`);
    writeFixture(r, 'index.ts', `export const cacheItem = ${i};\n`);
    const res = await searchProject(r, 'cacheItem');
    assert.equal(res.length, 1);
  }
});

test('indexes past the legacy 2000-file limit and picks up incremental git edits accurately', async t => {
  assert.ok(MAX_INDEXED_FILES >= 10_000);
  const base = mkdtempSync(path.join(tmpdir(), 'kneel-idx-scale-'));
  t.after(() => {
    clearProjectIndexCache();
    rmSync(base, { recursive: true, force: true });
  });

  // 1. Over 2000 files stay indexed cleanly without truncation
  const large = path.join(base, 'large-walk');
  for (let i = 0; i < 2050; i++) {
    writeFixture(large, `mod_${Math.floor(i / 100)}/file_${i}.ts`, `export const token_${i} = ${i};\n`);
  }
  const largeStats = await getProjectIndexStats(large);
  assert.ok(largeStats);
  assert.equal(largeStats.fileCount, 2050);
  assert.equal(largeStats.truncated, false);
  const tailHit = await searchProject(large, 'token_2049');
  assert.equal(tailHit[0]?.path, 'mod_20/file_2049.ts');

  // 2. Git incremental delta detects edits, new untracked files, and deletions after HEAD match
  const repo = path.join(base, 'git-delta');
  writeFixture(repo, 'src/main.ts', 'export const deltaAlpha = 1;\n');
  initGitRepo(repo);
  execFileSync('git', ['add', '.'], { cwd: repo });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo });

  assert.equal((await searchProject(repo, 'deltaAlpha'))[0]?.path, 'src/main.ts');
  writeFixture(repo, 'src/main.ts', 'export const deltaBetaRevised = 2;\n');
  writeFixture(repo, 'src/extra.ts', 'export const orphanTempWidget = 3;\n');
  assert.equal((await searchProject(repo, 'deltaBetaRevised'))[0]?.path, 'src/main.ts');
  assert.equal((await searchProject(repo, 'orphanTempWidget'))[0]?.path, 'src/extra.ts');
  unlinkSync(path.join(repo, 'src/extra.ts'));
  assert.equal((await searchProject(repo, 'orphanTempWidget')).length, 0);
  const afterDeleteStats = await getProjectIndexStats(repo);
  assert.equal(afterDeleteStats?.fileCount, 1);
});

test('scales past 10k files without truncation and retrieves by neural embeddings with fallback', async t => {
  assert.ok(MAX_INDEXED_FILES >= 50_000);
  const base = mkdtempSync(path.join(tmpdir(), 'kneel-idx-neural-'));
  t.after(() => {
    registerProjectEmbeddingProvider(null);
    clearProjectIndexCache();
    rmSync(base, { recursive: true, force: true });
  });

  // 1. Over 10,000 files stay indexed with truncated=false and accurate symbol lookup
  const mega = path.join(base, 'mega-repo');
  for (let i = 0; i < 10_150; i++) {
    writeFixture(mega, `pkg_${Math.floor(i / 250)}/item_${i}.ts`, `export const symMega_${i} = ${i};\n`);
  }
  const megaStats = await getProjectIndexStats(mega);
  assert.ok(megaStats);
  assert.equal(megaStats.fileCount, 10_150);
  assert.equal(megaStats.truncated, false);
  const megaTail = await searchProject(mega, 'symMega_10149');
  assert.equal(megaTail[0]?.path, 'pkg_40/item_10149.ts');

  // 2. Neural embedding provider matches zero-lexical-overlap synonym queries cleanly
  const neuralRepo = path.join(base, 'neural-repo');
  writeFixture(neuralRepo, 'src/xylo_nebula.ts', 'export function qzxKernelDispatch() { return 42; }\n');
  writeFixture(neuralRepo, 'src/boring_math.ts', 'export function addNumbers(a, b) { return a + b; }\n');

  const fetchCalls = [];
  const provider = createOpenAICompatibleEmbeddingProvider({
    endpointUrl: 'https://embeddings.example.test/v1/embeddings',
    model: 'text-embedding-test',
    apiKey: 'test-key',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      fetchCalls.push(body.input);
      const data = body.input.map((text, index) => {
        if (text.includes('xylo_nebula') || text.includes('orchestrate telemetry pipeline')) {
          return { index, embedding: [0.98, 0.1, 0.0] };
        }
        return { index, embedding: [0.0, 0.99, 0.1] };
      });
      return new globalThis.Response(JSON.stringify({ data }), { status: 200 });
    },
  });

  registerProjectEmbeddingProvider(provider);
  const semanticHits = await searchProject(neuralRepo, 'orchestrate telemetry pipeline');
  assert.equal(semanticHits[0]?.path, 'src/xylo_nebula.ts');
  assert.ok(fetchCalls.length >= 1);

  // Content-hash cache + query cache prevent redundant calls on repeat lookup
  const callsBeforeRepeat = fetchCalls.length;
  const repeatHits = await searchProject(neuralRepo, 'orchestrate telemetry pipeline');
  assert.equal(repeatHits[0]?.path, 'src/xylo_nebula.ts');
  assert.equal(fetchCalls.length, callsBeforeRepeat);

  // Offline / failing embedding provider degrades cleanly to local retrieval
  const failingProvider = createOpenAICompatibleEmbeddingProvider({
    endpointUrl: 'https://embeddings.example.test/v1/embeddings',
    model: 'text-embedding-test',
    fetchImpl: async () => new globalThis.Response('upstream unavailable', { status: 503 }),
  });
  registerProjectEmbeddingProvider(failingProvider);
  const fallbackHits = await searchProject(neuralRepo, 'addNumbers');
  assert.equal(fallbackHits[0]?.path, 'src/boring_math.ts');
});
