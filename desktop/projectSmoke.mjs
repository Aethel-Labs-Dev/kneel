// Run with "npx electron desktop/projectSmoke.mjs" (on headless Linux, prefix with xvfb-run -a).
// This exercises a real sandboxed renderer. Native picker and consent responses use fixtures. Pass --built-index to test the app bundle.
import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installProjectBridge } from './projectBridge.mjs';

const built = process.argv.includes('--built-index');
const data = mkdtempSync(path.join(os.tmpdir(), 'kneel-electron-'));
app.setPath('userData', data);
const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html');
  response.end('<!doctype html><title>Kneel project fixture</title>');
});
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  let exitCode = 1;
  try {
    const root = path.join(data, 'fixture');
    await mkdir(root);
    await writeFile(path.join(root, 'hello.txt'), 'hello');
    await writeFile(path.join(root, 'math.ts'), 'export function calculateTotal() { return 42; }');
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const uiUrl = 'http://127.0.0.1:' + server.address().port;
    const window = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      },
    });
    const prompts = [];
    await installProjectBridge({
      window, uiUrl, userData: data, ipcMain,
      dialog: {
        showOpenDialog: async () => ({ canceled: false, filePaths: [root] }),
        showMessageBox: async (_, options) => {
          prompts.push(options.message);
          assert.equal(options.defaultId, 0);
          return { response: 1 };
        },
      },
      index: built ? () => import('../trueforge/packages/trueforge/dist/kneel/projectIndex.js') : async () => ({ getProjectContext: async () => 'fixture context' }),
    });
    await window.loadURL(uiUrl);
    const result = await window.webContents.executeJavaScript(`(async () => {
      const api = window.kneelProjects;
      const { active: { root } } = await api.open();
      const before = await api.read(root, 'hello.txt');
      await api.edit(root, 'hello.txt', before, 'updated');
      const command = await api.run(root, 'echo smoke');
      return [typeof require, await api.read(root, 'hello.txt'), command.output.trim(), await api.context(root, 'hello')];
    })()`);
    assert.deepEqual(result.slice(0, 3), ['undefined', 'updated', 'smoke']);
    if (built) {
      assert.match(result[3], /hello.txt/);
      const evidence = await window.webContents.executeJavaScript(`(async () => {
        const api = window.kneelProjects;
        const { active: { root } } = await api.state();
        await api.memorySave(root, { kind: 'decision', text: 'Use integer cents' });
        return [await api.context(root, 'calculateTotal'), await api.search(root, 'calculateTotal')];
      })()`);
      assert.match(evidence[0], /Use integer cents/);
      assert.match(evidence[0], /math.ts/);
      assert.equal(evidence[1][0].path, 'math.ts');
    } else assert.equal(result[3], 'fixture context');
    assert.deepEqual(prompts, ['Open and share project context', 'Edit file', 'Run command']);
    await window.loadURL(uiUrl + '/reloaded');
    assert.equal(await window.webContents.executeJavaScript('window.kneelProjects.state().then(s => s.active)'), null);
    console.log('PASS: sandboxed Electron preload, context isolation, consent, project read, edit, command, context and navigation reset');
    exitCode = 0;
  } catch (error) {
    console.error(error);
  } finally {
    server.close();
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await rm(data, { recursive: true, force: true });
    app.exit(exitCode);
  }
});
