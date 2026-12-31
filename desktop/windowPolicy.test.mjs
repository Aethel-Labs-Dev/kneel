import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { shouldReuseMainWindow } from './windowPolicy.mjs';

test('same-origin Kneel URLs reuse the main desktop window', () => {
  assert.equal(shouldReuseMainWindow('http://127.0.0.1:13000/sessions/abc'), true);
  assert.equal(shouldReuseMainWindow('http://localhost:13000/sessions/abc'), true);
  assert.equal(shouldReuseMainWindow('https://openrouter.ai/auth'), false);
  assert.equal(shouldReuseMainWindow('not a url'), false);
});

test('local desktop startup can use the current frontend source', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.equal(existsSync(path.join(root, 'trueforge', 'packages', 'frontend', 'src', 'main.tsx')), true);
});
