import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDesktopPaths } from './runtimePaths.mjs';
import { shouldReuseMainWindow } from './windowPolicy.mjs';

test('same-origin Kneel URLs reuse the main desktop window', () => {
  assert.equal(shouldReuseMainWindow('http://127.0.0.1:13000/sessions/abc'), true);
  assert.equal(shouldReuseMainWindow('http://localhost:13000/sessions/abc'), true);
  assert.equal(shouldReuseMainWindow('https://openrouter.ai/auth'), false);
  assert.equal(shouldReuseMainWindow('not a url'), false);
});

test('local desktop startup can use the current frontend source', t => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const app = path.join(root, 'trueforge');
  if (!existsSync(app)) {
    t.skip('The launcher-only checkout does not include the keel app under trueforge/');
    return;
  }
  assert.equal(existsSync(path.join(app, 'packages', 'frontend', 'src', 'main.tsx')), true);
});

test('packaged desktop paths resolve runtime, userData sqlite, and file URL projectIndex', () => {
  const resourcesPath = path.join('/Applications', 'Kneel.app', 'Contents', 'Resources');
  const userData = path.join('/Users', 'alice', 'Library', 'Application Support', 'Kneel');
  const resolved = resolveDesktopPaths({
    isPackaged: true,
    desktopDir: path.join(resourcesPath, 'app.asar', 'desktop'),
    resourcesPath,
    userData,
    env: {},
  });
  const expectedRuntime = path.join(resourcesPath, 'runtime');
  assert.equal(resolved.runtimeDir, expectedRuntime);
  assert.equal(resolved.packagedServerMain, path.join(expectedRuntime, 'dist', 'main.js'));
  assert.equal(resolved.sqlitePath, path.join(userData, 'db.sqlite'));
  assert.equal(resolved.logPath, path.join(userData, 'desktop.log'));
  assert.equal(resolved.usePackagedServer, true);
  assert.equal(
    resolved.projectIndexUrl,
    pathToFileURL(path.join(expectedRuntime, 'dist', 'kneel', 'projectIndex.js')).href,
  );
});
