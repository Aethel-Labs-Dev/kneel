import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createProjectMemory,
  DEFAULT_MAX_CONTEXT_CHARS,
  MAX_ENTRIES_PER_PROJECT,
} from './projectMemory.cjs';

const require = createRequire(import.meta.url);

async function withTempDirs(fn) {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'kneel-pmem-'));
  const userDataDir = path.join(base, 'user-data');
  const projectA = path.join(base, 'project-a');
  const projectB = path.join(base, 'project-b');
  await fsp.mkdir(projectA, { recursive: true });
  await fsp.mkdir(projectB, { recursive: true });
  try {
    await fn({ base, userDataDir, projectA, projectB });
  } finally {
    await fsp.rm(base, { recursive: true, force: true });
  }
}

test('createProjectMemory works via both ESM import and CJS require', async () => {
  const cjsMod = require('./projectMemory.cjs');
  assert.equal(typeof cjsMod.createProjectMemory, 'function');
  assert.equal(cjsMod.createProjectMemory, createProjectMemory);
});

test('CRUD lifecycle returns {id, kind, text} arrays and deduplicates exact entries', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    const memory = createProjectMemory(userDataDir);

    assert.deepEqual(await memory.list(projectA), []);
    assert.equal(await memory.context(projectA), '');

    const afterSave1 = await memory.save(projectA, {
      kind: 'decision',
      text: '  Use SQLite WAL mode for local persistence.  ',
    });
    assert.equal(afterSave1.length, 1);
    assert.deepEqual(Object.keys(afterSave1[0]).sort(), ['id', 'kind', 'text']);
    assert.equal(afterSave1[0].kind, 'decision');
    assert.equal(afterSave1[0].text, 'Use SQLite WAL mode for local persistence.');

    // Duplicate save returns unchanged list without creating a second entry.
    const afterDup = await memory.save(projectA, {
      kind: 'decision',
      text: 'Use SQLite WAL mode for local persistence.',
    });
    assert.deepEqual(afterDup, afterSave1);

    const afterSave2 = await memory.save(projectA, {
      kind: 'convention',
      text: 'Run focused node --test suites before any full build.',
    });
    const afterSave3 = await memory.save(projectA, {
      kind: 'correction',
      text: 'Do not import node:path inside browser-only frontend helpers.',
    });
    assert.equal(afterSave3.length, 3);
    assert.deepEqual(await memory.list(projectA), afterSave3);

    // Removing unknown ID is a no-op.
    const afterUnknownRemove = await memory.remove(projectA, 'non-existent-id');
    assert.deepEqual(afterUnknownRemove, afterSave3);

    // Removing known ID deletes only that entry.
    const removedId = afterSave2[1].id;
    const afterRemove = await memory.remove(projectA, removedId);
    assert.equal(afterRemove.length, 2);
    assert.equal(afterRemove.some(item => item.id === removedId), false);
    assert.deepEqual(await memory.list(projectA), afterRemove);
  });
});

test('scopes memory strictly to canonical project root (symlinks, relative segments, isolation)', async () => {
  await withTempDirs(async ({ base, userDataDir, projectA, projectB }) => {
    const memory = createProjectMemory(userDataDir);
    const symlinkA = path.join(base, 'project-a-link');
    await fsp.symlink(projectA, symlinkA, 'dir');

    const saved = await memory.save(`${projectA}${path.sep}`, {
      kind: 'convention',
      text: 'Keep windowPolicy.mjs pure ESM.',
    });

    // Accessing via symlink or dot-segment resolves to the same canonical root.
    const viaSymlink = await memory.list(symlinkA);
    const viaDot = await memory.list(path.join(symlinkA, '..', path.basename(symlinkA), '.'));
    assert.deepEqual(viaSymlink, saved);
    assert.deepEqual(viaDot, saved);

    // Non-existent nested path under symlink resolves consistently with real path.
    const virtualReal = path.join(projectA, 'packages', 'sub');
    const virtualLink = path.join(symlinkA, 'packages', 'sub');
    await memory.save(virtualLink, { kind: 'decision', text: 'Nested scope test.' });
    const virtualListed = await memory.list(virtualReal);
    assert.equal(virtualListed.length, 1);
    assert.equal(virtualListed[0].text, 'Nested scope test.');

    // Unrelated project B remains completely isolated.
    assert.deepEqual(await memory.list(projectB), []);
    assert.equal(await memory.context(projectB), '');
    await memory.remove(projectB, saved[0].id);
    assert.equal((await memory.list(projectA)).length, 1);
  });
});

test('user-curated read operations never create files or mutate disk state', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    const memory = createProjectMemory(userDataDir);
    assert.deepEqual(await memory.list(projectA), []);
    assert.equal(await memory.context(projectA), '');
    await assert.rejects(() => fsp.access(userDataDir), { code: 'ENOENT' });
  });
});

test('rejects credential-like content while allowing safe security conventions', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    const memory = createProjectMemory(userDataDir);

    const credentials = [
      'sk-proj-1234567890abcdefghijklmnop',
      'sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234',
      'ghp_1234567890abcdef1234567890abcdef1234',
      'AKIAIOSFODNN7EXAMPLE',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.abc123def456',
      'postgres://admin:supersecret99@db.internal:5432/kneel',
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=',
      'OPENAI_API_KEY=sk-test1234567890abcdef',
      'password=mysecret123',
      'api_key: "secret-token-value"',
      'secret: prod_token_9912',
    ];

    for (const secretText of credentials) {
      await assert.rejects(
        () => memory.save(projectA, { kind: 'convention', text: secretText }),
        /credential-like/i,
        `Expected credential-like text to be rejected: ${secretText}`,
      );
    }
    assert.deepEqual(await memory.list(projectA), []);

    // Safe notes mentioning security concepts without secret values must be accepted.
    const safeNotes = [
      'Never commit .env files, API keys, or passwords to the repository.',
      'Never log password: always redact auth headers in error reports.',
      'Read OPENAI_API_KEY from server config instead of process.env.',
    ];
    for (const safeText of safeNotes) {
      await memory.save(projectA, { kind: 'convention', text: safeText });
    }
    assert.equal((await memory.list(projectA)).length, safeNotes.length);
  });
});

test('context(root) prioritizes corrections/decisions and enforces strict bounds', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    const memory = createProjectMemory(userDataDir);

    await memory.save(projectA, { kind: 'convention', text: 'Use 2-space indentation.\nAnd trailing commas.' });
    await memory.save(projectA, { kind: 'decision', text: 'Keep IPC channels versioned.' });
    await memory.save(projectA, { kind: 'correction', text: 'Always check canonical path before reading store.' });

    const full = await memory.context(projectA);
    assert.ok(full.length <= DEFAULT_MAX_CONTEXT_CHARS);
    assert.ok(full.includes('[correction] Always check canonical path before reading store.'));
    assert.ok(full.includes('[decision] Keep IPC channels versioned.'));
    assert.ok(full.includes('[convention] Use 2-space indentation. And trailing commas.'));
    // Correction should appear before convention.
    assert.ok(full.indexOf('[correction]') < full.indexOf('[convention]'));

    // Add many long entries to force truncation under small maxChars.
    for (let i = 0; i < 12; i += 1) {
      await memory.save(projectA, {
        kind: 'convention',
        text: `Convention #${i}: ${'detail '.repeat(25).trim()}`,
      });
    }
    const boundedDefault = await memory.context(projectA);
    assert.ok(boundedDefault.length <= DEFAULT_MAX_CONTEXT_CHARS);
    assert.ok(boundedDefault.includes('omitted]'));

    const tight = await memory.context(projectA, { maxChars: 120 });
    assert.ok(tight.length <= 120);
    assert.ok(tight.length > 0);
  });
});

test('concurrent saves persist atomically without lost writes or leftover temp files', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    const memory = createProjectMemory(userDataDir);

    await Promise.all(
      Array.from({ length: 15 }, (_, idx) =>
        memory.save(projectA, {
          kind: idx % 3 === 0 ? 'correction' : idx % 3 === 1 ? 'decision' : 'convention',
          text: `Concurrent memory entry #${idx}`,
        }),
      ),
    );

    const listed = await memory.list(projectA);
    assert.equal(listed.length, 15);

    // Reload via fresh instance to verify on-disk durability.
    const reloaded = await createProjectMemory(userDataDir).list(projectA);
    assert.deepEqual(reloaded, listed);

    const storeFiles = await fsp.readdir(path.join(userDataDir, 'project-memory'));
    assert.equal(storeFiles.length, 1);
    assert.ok(storeFiles[0].endsWith('.json'));
  });
});

test('validates inputs, rejects corrupted JSON without overwriting, and enforces entry cap', async () => {
  await withTempDirs(async ({ userDataDir, projectA }) => {
    assert.throws(() => createProjectMemory(''), TypeError);

    const memory = createProjectMemory(userDataDir);
    await assert.rejects(() => memory.list(''), TypeError);
    await assert.rejects(() => memory.save(projectA, { kind: 'other', text: 'nope' }), /Invalid memory kind/);
    await assert.rejects(() => memory.save(projectA, { kind: 'decision', text: '   ' }), /empty/i);
    await assert.rejects(() => memory.save(projectA, { kind: 'decision', text: 'a\0b' }), /null/i);
    await assert.rejects(() => memory.save(projectA, { kind: 'decision', text: 'x'.repeat(1001) }), /maximum length/i);
    await assert.rejects(() => memory.remove(projectA, ''), TypeError);

    // Entry cap enforcement.
    for (let i = 0; i < MAX_ENTRIES_PER_PROJECT; i += 1) {
      await memory.save(projectA, { kind: 'convention', text: `Rule ${i}` });
    }
    await assert.rejects(
      () => memory.save(projectA, { kind: 'convention', text: 'Rule overflow' }),
      /limit/i,
    );

    // Corrupted JSON store throws without silently wiping data.
    const storeDir = path.join(userDataDir, 'project-memory');
    const [fileName] = await fsp.readdir(storeDir);
    const filePath = path.join(storeDir, fileName);
    await fsp.writeFile(filePath, '{corrupt json', 'utf8');
    await assert.rejects(() => memory.list(projectA), /invalid JSON/i);
    assert.equal(await fsp.readFile(filePath, 'utf8'), '{corrupt json');
  });
});
