import { lstat, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, startCommand, validateCommand } from './projectCommands.mjs';
import { editFile, listFiles, readFileText } from './projectFiles.mjs';

export function githubRepository(input) {
  const match = typeof input === 'string' && /^https:\/\/github\.com\/([a-z\d-]+)\/([a-z\d_.-]+?)(?:\.git)?\/?$/i.exec(input);
  if (!match || /[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(match[2])) {
    throw new Error('Use a GitHub HTTPS URL without credentials or query parameters.');
  }
  return { url: 'https://github.com/' + match[1] + '/' + match[2] + '.git', name: match[2] };
}

async function checkWorktree(root) {
  const top = await git(root, 'rev-parse', '--show-toplevel');
  if (await realpath(top) !== root) throw new Error('Git targets a different working folder.');
}

async function describe(root) {
  const project = { root, name: path.basename(root), branch: '', branches: [], worktrees: [] };
  const metadata = await lstat(path.join(root, '.git')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!metadata || metadata.isSymbolicLink()) return project;
  await checkWorktree(root);
  const [branch, branches, worktrees] = await Promise.all([
    git(root, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => git(root, 'rev-parse', '--short', 'HEAD')),
    git(root, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'),
    git(root, 'worktree', 'list', '--porcelain', '-z'),
  ]);
  project.branch = branch;
  project.branches = branches.split('\n').filter(Boolean);
  project.worktrees = worktrees.split('\0').filter(v => v.startsWith('worktree ')).map(v => path.normalize(v.slice(9)));
  return project;
}

async function checkBranch(root, branch) {
  if (typeof branch !== 'string' || !branch || branch.startsWith('-') || branch.includes('@{') ||
      branch.length > 240 || /[\u202a-\u202e\u2066-\u2069]/u.test(branch)) throw new Error('Invalid branch name.');
  await git(root, 'check-ref-format', '--branch', branch);
}

export async function createProjects({ userData, pick, confirm, index, memory }) {
  const recentFile = path.join(userData, 'recent-projects.json');
  let recent = [];
  try {
    const saved = JSON.parse(await readFile(recentFile, 'utf8'));
    if (Array.isArray(saved)) recent = saved.filter(v => typeof v === 'string' && path.isAbsolute(v)).slice(0, 12);
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  // Folder history is informational. A new process never inherits read or model-sharing consent.
  let active = null;
  let running = null;
  let generation = 0;
  let busy = false;
  const snapshot = () => ({ active, recent: [...recent] });
  const requireActive = async (root, expected = generation) => {
    if (!active || active.root !== root || await realpath(root) !== root || expected !== generation) {
      throw new Error('Select the active project again.');
    }
  };
  async function exclusive(operation) {
    if (busy) throw new Error('Another project operation is pending.');
    busy = true;
    try { return await operation(); } finally { busy = false; }
  }
  async function guarded(root, callback) {
    const expected = generation;
    await requireActive(root, expected);
    const value = await callback();
    await requireActive(root, expected);
    return value;
  }
  function closeProject() {
    generation++;
    running?.stop();
    active = null;
    return snapshot();
  }
  async function select(folder, expected) {
    if (!folder) return snapshot();
    const root = await realpath(folder);
    if (!(await lstat(root)).isDirectory() || path.parse(root).root === root ||
        /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(root)) throw new Error('Choose a project folder.');
    if (!await confirm('Open and share project context', root +
        '\n\nOnly open projects you trust. Kneel can read and index this folder and send relevant source excerpts, file paths and saved project notes to the configured AI model in your conversations. Commands and edits require separate confirmation. Close the project to stop sharing new context.')) return snapshot();
    const project = await describe(root);
    if (expected !== generation) throw new Error('The project selection changed.');
    recent = [root, ...recent.filter(item => item !== root)].slice(0, 12);
    await writeFile(recentFile, JSON.stringify(recent), { mode: 0o600 });
    if (expected !== generation) throw new Error('The project selection changed.');
    closeProject();
    active = project;
    return snapshot();
  }
  async function approve(root, title, detail) {
    const expected = generation;
    if (!await confirm(title, root + '\n\n' + detail)) throw new Error('Cancelled by user.');
    await requireActive(root, expected);
  }
  async function state() {
    const current = active;
    if (current) {
      await requireActive(current.root);
      const updated = await describe(current.root);
      if (current === active) active = updated;
    }
    return snapshot();
  }
  const change = callback => exclusive(async () => {
    if (running) throw new Error('Stop the current command before changing projects or files.');
    return callback(generation);
  });
  return {
    state,
    closeProject,
    open: () => change(async id => select(await pick('Open project folder'), id)),
    clone: input => change(async id => {
      const { url, name } = githubRepository(input);
      const folder = await pick('Choose a parent folder for ' + name);
      if (!folder) return snapshot();
      const destination = path.join(await realpath(folder), name);
      if (!await confirm('Clone repository', url + '\n\nInto ' + destination)) return snapshot();
      if (id !== generation) throw new Error('The project selection changed.');
      await git(folder, 'clone', '--', url, destination);
      return select(destination, id);
    }),
    switchProject: root => change(id => {
      if (!recent.includes(root) && !active?.worktrees.includes(root)) throw new Error('Use Open to choose this folder.');
      return select(root, id);
    }),
    checkout: (root, branch, create = false) => change(async () => {
      await requireActive(root);
      if (!active.branch) throw new Error('Open a Git repository first.');
      await checkBranch(root, branch);
      await approve(root, create ? 'Create and switch branch' : 'Switch branch', branch + '\nThis updates the working folder.');
      await checkWorktree(root);
      await git(root, 'switch', ...(create ? ['-c'] : ['--no-guess']), branch);
      return state();
    }),
    worktree: (root, branch) => change(async id => {
      await requireActive(root);
      if (!active.branch) throw new Error('Open a Git repository first.');
      await checkBranch(root, branch);
      const folder = await pick('Choose a parent folder for the new worktree');
      if (!folder) return snapshot();
      const target = path.join(await realpath(folder), path.basename(root) + '-' + branch.replaceAll('/', '-'));
      await approve(root, 'Create worktree', 'New branch ' + branch + '\nFolder ' + target);
      await checkWorktree(root);
      await git(root, 'worktree', 'add', '-b', branch, '--', target, 'HEAD');
      await state();
      return select(target, id);
    }),
    list: (root, dir) => guarded(root, () => listFiles(root, dir)),
    read: (root, file) => guarded(root, () => readFileText(root, file)),
    context: (root, query) => guarded(root, async () => {
      const { getProjectContext } = await index();
      return [await memory.context(root), await getProjectContext(root, query)].filter(Boolean).join('\n\n');
    }),
    search: (root, query) => guarded(root, async () => (await index()).searchProject(root, query)),
    memoryList: root => guarded(root, () => memory.list(root)),
    memorySave: (root, note) => guarded(root, () => memory.save(root, note)),
    memoryRemove: (root, id) => guarded(root, () => memory.remove(root, id)),
    edit: (root, file, before, after) => change(() => guarded(root, () =>
      editFile(root, file, before, after, (title, detail) => approve(root, title, detail)))),
    run: (root, command) => change(async () => {
      await requireActive(root);
      validateCommand(command);
      await approve(root, 'Run command', 'Runs with your user permissions, outside the sandbox. It may access files outside this folder or use the network.\n\n' + command);
      running = startCommand(root, command);
      try { return await running.result; } finally { running = null; }
    }),
    stop: async root => {
      if (active?.root !== root) throw new Error('Select the active project again.');
      running?.stop();
    },
  };
}
