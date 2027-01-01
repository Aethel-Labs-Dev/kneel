import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createProjects, githubRepository } from './projects.mjs';
import { git } from './projectCommands.mjs';
import { installProjectBridge, trustedSender } from './projectBridge.mjs';
import projectMemory from './projectMemory.cjs';

async function setup(t) {
  const data = await realpath(await mkdtemp(path.join(os.tmpdir(), 'kneel-project-')));
  t.after(() => rm(data, { recursive: true, force: true }));
  const root = path.join(data, 'my repo');
  await mkdir(root);
  const prompts = [];
  const options = {
    userData: data,
    pick: async () => root,
    confirm: async (title, detail) => { prompts.push({ title, detail }); return true; },
    index: async () => ({
      getProjectContext: async (cwd, query) => path.basename(cwd) + ': ' + query,
      searchProject: async (_cwd, query) => [{ path: 'main.js', line: 1, preview: query, score: 3 }],
    }),
    memory: projectMemory.createProjectMemory(data),
  };
  return { root, data, options, prompts, projects: await createProjects(options) };
}

test('preload exposes only project methods to the main frame and IPC rejects wrong senders', async t => {
  const { data } = await setup(t);
  const uiUrl = 'http://127.0.0.1:13000';
  const frame = { url: uiUrl + '/sessions' };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame });
  const window = Object.assign(new EventEmitter(), { webContents: contents });
  const event = { sender: contents, senderFrame: frame };
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), removeHandler: name => handlers.delete(name) };
  await installProjectBridge({ window, uiUrl, userData: data, ipcMain });
  const exposed = {};
  const preload = await readFile(fileURLToPath(new URL('./preload.cjs', import.meta.url)), 'utf8');
  const context = {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value; } },
      ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(event, ...args) },
    }),
    process: { isMainFrame: true }, location: { hostname: '127.0.0.1' },
  };
  vm.runInNewContext(preload, context);
  assert.deepEqual(Object.keys(exposed.kneelProjects).sort(), [...handlers.keys()].map(key => key.split(':').at(-1)).sort());
  assert.equal((await exposed.kneelProjects.state()).active, null);
  assert.equal(trustedSender({ ...event, senderFrame: { ...frame } }, contents, uiUrl), false);
  assert.equal(trustedSender({ ...event, sender: {} }, contents, uiUrl), false);
  frame.url = 'http://127.0.0.1:13001';
  assert.throws(() => exposed.kneelProjects.state(), /Untrusted/);
  frame.url = 'https://untrusted.example/';
  assert.equal(trustedSender(event, contents, frame.url), false);
  window.emit('closed');
  assert.equal(handlers.size, 0);
});

test('recent paths persist but sharing permission and access do not', async t => {
  const { root, data, projects, options, prompts } = await setup(t);
  await assert.rejects(projects.switchProject(data), /Use Open/);
  assert.equal((await projects.open()).active.root, root);
  assert.match(prompts[0].detail, /configured AI model/);
  await projects.memorySave(root, { kind: 'decision', text: 'Keep the API stable.' });
  assert.match(await projects.context(root, 'question'), /Keep the API stable\.[\s\S]*my repo: question/);
  assert.equal((await projects.search(root, 'test'))[0].preview, 'test');
  await assert.rejects(projects.list(data), /active project/);
  projects.closeProject();
  await assert.rejects(projects.context(root, 'question'), /active project/);
  const restored = await createProjects({ ...options, confirm: async () => false });
  assert.deepEqual(await restored.state(), { active: null, recent: [root] });
  assert.equal((await restored.switchProject(root)).active, null);
  await assert.rejects(restored.read(root, 'main.js'), /active project/);
});

test('reader filters protected files and links and rejects binary, oversized and escaping paths', async t => {
  const { root, data, projects } = await setup(t);
  await writeFile(path.join(root, '.env.local'), 'sensitive');
  await writeFile(path.join(root, 'binary'), Buffer.from([0]));
  await writeFile(path.join(root, 'large'), Buffer.alloc(1024 * 1024 + 1, 'x'));
  await symlink(data, path.join(root, 'outside'), 'junction');
  await projects.open();
  assert.deepEqual((await projects.list(root)).map(entry => entry.name), ['binary', 'large']);
  for (const file of ['../recent-projects.json', 'outside/recent-projects.json', 'a\\..\\secret',
    '.git/config', 'C:/tmp', '.env.local', 'NUL', 'binary', 'large', 'source:stream']) {
    await assert.rejects(projects.read(root, file));
  }
  await assert.rejects(projects.edit(root, 'outside/file', null, 'new'), /links/);
  await assert.rejects(projects.list(root, '..'));
});

test('edit checks stale content before and after approval and creates nested paths', async t => {
  const { root, projects, prompts, options } = await setup(t);
  await projects.open();
  await projects.edit(root, 'src/file.js', null, 'old\n');
  assert.equal(await projects.read(root, 'src/file.js'), 'old\n');
  await projects.edit(root, 'src/file.js', 'old\n', 'new\n');
  assert.match(prompts.at(-1).detail, /- old\n\+ new/);
  await assert.rejects(projects.edit(root, 'src/file.js', 'old\n', 'oops'), /File changed/);
  const racing = await createProjects({ ...options, confirm: async title => {
    if (title === 'Edit file') await writeFile(path.join(root, 'src/file.js'), 'external change');
    return true;
  } });
  await racing.open();
  await assert.rejects(racing.edit(root, 'src/file.js', 'new\n', 'oops'), /File changed/);
  assert.equal(await projects.read(root, 'src/file.js'), 'external change');
});

test('native cancellation prevents all edit and command side effects', async t => {
  const { root, options } = await setup(t);
  const projects = await createProjects({ ...options, confirm: async title => title.startsWith('Open') });
  await projects.open();
  await assert.rejects(projects.run(root, 'echo danger > command.txt'), /Cancelled/);
  await assert.rejects(projects.edit(root, 'nested/file', null, 'danger'), /Cancelled/);
  assert.deepEqual(await projects.list(root), []);
});

test('real commands use the project cwd, report errors and can be stopped', async t => {
  const { root, projects, prompts } = await setup(t);
  await projects.open();
  await assert.rejects(projects.run(root, 'echo \u202edanger'), /control characters/);
  const command = 'node -e "console.log(process.cwd()); process.exitCode = 7"';
  const result = await projects.run(root, command);
  assert.equal(result.exitCode, 7);
  assert.equal(result.output.trim(), root);
  assert.ok(prompts.at(-1).detail.endsWith(command));
  const running = projects.run(root, 'node -e "setTimeout(() => {}, 8000)"');
  await delay(150);
  await assert.rejects(projects.run(root, 'echo concurrent'), /pending/);
  await projects.stop(root);
  assert.equal((await running).exitCode, 130);
});

test('GitHub clone inputs reject injected flags, credentials, hosts and traversal', () => {
  for (const raw of ['--bare', 'https://x@github.com/user/repo', 'https://other.example/user/repo',
    'https://github.com/user/..', 'https://github.com/a/b?token=x', 'https://github.com/a/CON.git']) {
    assert.throws(() => githubRepository(raw));
  }
  const url = 'https://github.com/Aethel-Labs-Dev/kneel.git';
  assert.deepEqual(githubRepository(url), { name: 'kneel', url });
});

test('real branch and worktree changes require confirmation and disable configured hooks', async t => {
  const { root, data, options } = await setup(t);
  await git(root, 'init', '-b', 'main');
  await git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial');
  await writeFile(path.join(root, '.git/hooks/post-checkout'), '#!/bin/sh\necho bad > HOOK_RAN\n', { mode: 0o755 });
  const projects = await createProjects({ ...options, pick: async title => title.includes('worktree') ? data : root });
  assert.equal((await projects.open()).active.branch, 'main');
  await assert.rejects(projects.checkout(root, '-b', true));
  assert.equal((await projects.checkout(root, 'feature/test', true)).active.branch, 'feature/test');
  assert.equal((await projects.checkout(root, 'main')).active.branch, 'main');
  const { active } = await projects.worktree(root, 'topic/new');
  assert.equal(active.branch, 'topic/new');
  assert.ok(active.worktrees.includes(root));
  assert.deepEqual(await projects.list(active.root), []);
  assert.equal((await projects.switchProject(root)).active.root, root);
  assert.deepEqual(await projects.list(root), []);
});

test('a repository cannot silently redirect branch changes to another working folder', async t => {
  const { root, data, projects } = await setup(t);
  await git(root, 'init', '-b', 'main');
  await projects.open();
  await git(root, 'config', 'core.worktree', data);
  await assert.rejects(projects.checkout(root, 'other', true), /different working folder/);
});
