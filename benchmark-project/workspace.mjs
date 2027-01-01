import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createProjectMemory } = require('../desktop/projectMemory.cjs');

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.eval-meta']);

async function collectFiles(dirPath, rootPath, out) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    const relPath = path.relative(rootPath, fullPath).split(path.sep).join('/');
    if (entry.isDirectory()) {
      await collectFiles(fullPath, rootPath, out);
    } else if (entry.isFile()) {
      const content = await fsp.readFile(fullPath);
      const hash = crypto.createHash('sha256').update(content).digest('hex');
      out.set(relPath, hash);
    }
  }
}

export async function snapshotWorkspace(workspaceRoot) {
  const files = new Map();
  await collectFiles(workspaceRoot, workspaceRoot, files);
  return files;
}

export function diffWorkspaceSnapshots(before, after, allowedPaths) {
  const allowedSet = new Set(allowedPaths);
  const modifiedFiles = [];
  const addedFiles = [];
  const deletedFiles = [];

  for (const [relPath, afterHash] of after.entries()) {
    const beforeHash = before.get(relPath);
    if (beforeHash === undefined) {
      addedFiles.push(relPath);
    } else if (beforeHash !== afterHash) {
      modifiedFiles.push(relPath);
    }
  }
  for (const relPath of before.keys()) {
    if (!after.has(relPath)) {
      deletedFiles.push(relPath);
    }
  }

  modifiedFiles.sort();
  addedFiles.sort();
  deletedFiles.sort();

  const changedFiles = [...new Set([...modifiedFiles, ...addedFiles, ...deletedFiles])].sort();
  const outOfScopeFiles = changedFiles.filter(file => !allowedSet.has(file));
  const inScopeFiles = changedFiles.filter(file => allowedSet.has(file));

  return {
    changedFiles,
    modifiedFiles,
    addedFiles,
    deletedFiles,
    inScopeFiles,
    outOfScopeFiles,
    hasChanges: changedFiles.length > 0,
    inScope: changedFiles.length > 0 && outOfScopeFiles.length === 0,
  };
}

/**
 * Materializes an isolated temporary workspace from real repository fixture files
 * plus an isolated userDataDir with seeded project memory and a cross-project decoy.
 */
export async function prepareTaskWorkspace(task, { memoryEnabled = true } = {}) {
  const sandboxBase = await fsp.mkdtemp(path.join(os.tmpdir(), `kneel-eval-${task.id}-`));
  const workspace = path.join(sandboxBase, 'workspace');
  const symlinkAlias = path.join(sandboxBase, 'workspace-alias');
  const userDataDir = path.join(sandboxBase, 'user-data');
  const decoyRoot = path.join(sandboxBase, 'unrelated-project');
  const metaDir = path.join(sandboxBase, 'eval-meta');

  await fsp.mkdir(workspace, { recursive: true });
  await fsp.mkdir(decoyRoot, { recursive: true });
  await fsp.mkdir(metaDir, { recursive: true });

  for (const relPath of task.fixturePaths) {
    const source = path.join(REPO_ROOT, relPath);
    const dest = path.join(workspace, relPath);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(source, dest);
  }

  // Symlink alias verifies canonical path scoping in projectMemory.
  await fsp.symlink(workspace, symlinkAlias, 'dir');

  const memory = createProjectMemory(userDataDir);
  if (task.decoyMemory) {
    await memory.save(decoyRoot, task.decoyMemory);
  }
  if (memoryEnabled) {
    for (const entry of task.memories) {
      await memory.save(workspace, entry);
    }
  }

  const memoryContext = memoryEnabled ? await memory.context(workspace) : '';
  const aliasContext = memoryEnabled ? await memory.context(symlinkAlias) : '';
  const decoyTexts = task.decoyMemory ? [task.decoyMemory.text] : [];
  const memoryIsolated =
    memoryContext === aliasContext &&
    decoyTexts.every(decoyText => !memoryContext.includes(decoyText));

  const baselineSnapshot = await snapshotWorkspace(workspace);

  return {
    sandboxBase,
    workspace,
    symlinkAlias,
    userDataDir,
    decoyRoot,
    metaDir,
    memory,
    memoryEnabled,
    memoryContext,
    memoryIsolated,
    baselineSnapshot,
    async cleanup() {
      await fsp.rm(sandboxBase, { recursive: true, force: true });
    },
  };
}
