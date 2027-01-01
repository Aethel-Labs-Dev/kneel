import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const MAX_BYTES = 1024 * 1024;
const hidden = /^(?:\.git|\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.env(?:\..*)?|node_modules|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials(?:\..*)?|secrets?(?:\..*)?|.*\.(?:pem|key|p12|pfx|jks))$/i;
const unsafe = /[\x00-\x1f\x7f\\:<>|"*?\u202a-\u202e\u2066-\u2069]|[. ]$/u;

function allowed(name) {
  return name && !hidden.test(name) && !unsafe.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name);
}

async function resolveEntry(root, relative, createParents = false) {
  if (typeof relative !== 'string' || relative.length > 4096 || !relative.split('/').every(allowed)) {
    throw new Error('Invalid or protected project path.');
  }
  const parts = relative.split('/');
  let current = root;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    if (createParents && i < parts.length - 1) {
      await mkdir(current).catch(error => { if (error.code !== 'EEXIST') throw error; });
    }
    const info = await lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info?.isSymbolicLink() || (i < parts.length - 1 && info && !info.isDirectory())) {
      throw new Error('Project paths must not cross links or non-directories.');
    }
  }
  return current;
}

export async function listFiles(root, dir = '') {
  const target = dir === '' ? root : await resolveEntry(root, dir);
  const entries = await readdir(target, { withFileTypes: true });
  return entries.filter(item => allowed(item.name) && (item.isDirectory() || item.isFile()))
    .map(item => ({ name: item.name, directory: item.isDirectory(), path: dir ? dir + '/' + item.name : item.name }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

async function readText(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.nlink !== 1 || info.size > MAX_BYTES) {
    throw new Error('Only regular, unlinked text files up to 1 MiB can be opened.');
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytesRead !== info.size || bytes.includes(0)) throw new Error('Binary or changing file.');
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    await handle.close();
  }
}

export async function readFileText(root, relative) {
  return readText(await resolveEntry(root, relative));
}

function preview(before, after) {
  const oldLines = before?.split('\n') ?? [];
  const newLines = after.split('\n');
  let first = 0;
  while (first < oldLines.length && oldLines[first] === newLines[first]) first++;
  let end = 0;
  while (end < Math.min(oldLines.length, newLines.length) - first &&
    oldLines.at(-end - 1) === newLines.at(-end - 1)) end++;
  const lines = [
    ...oldLines.slice(first, oldLines.length - end).map(line => '- ' + line),
    ...newLines.slice(first, newLines.length - end).map(line => '+ ' + line),
  ];
  const text = lines.slice(0, 22).join('\n');
  return 'Starting at line ' + (first + 1) + '\n' + text.slice(0, 1600) +
    (lines.length > 22 || text.length > 1600 ? '\n[Preview clipped. Review the complete edit in Kneel.]' : '');
}

export async function editFile(root, relative, before, after, confirm) {
  if ((before !== null && typeof before !== 'string') || typeof after !== 'string' ||
      Buffer.byteLength(after) > MAX_BYTES || after.includes('\0')) throw new Error('Invalid text edit.');
  async function verify() {
    const file = await resolveEntry(root, relative);
    const current = await readText(file).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (current !== before) throw new Error('File changed. Refresh the project and review again.');
    return file;
  }
  await verify();
  if (before === after) return;
  await confirm(before === null ? 'Create file' : 'Edit file', relative + '\n\n' + preview(before, after));
  await verify();
  const file = await resolveEntry(root, relative, true);
  if (before === null) {
    const handle = await open(file, 'wx', 0o600);
    try { await handle.writeFile(after); } finally { await handle.close(); }
    return;
  }
  const temp = path.join(path.dirname(file), '.kneel-' + randomUUID());
  const original = await lstat(file);
  const handle = await open(temp, 'wx', original.mode & 0o777);
  try {
    try { await handle.writeFile(after); } finally { await handle.close(); }
    await verify();
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}
