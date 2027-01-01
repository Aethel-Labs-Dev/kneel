import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_DIR = path.join(ROOT, 'desktop', 'runtime');
const electronVersion = require('electron/package.json').version;

const archFlagIndex = process.argv.indexOf('--arch');
const targetArch = archFlagIndex >= 0 && process.argv[archFlagIndex + 1] ? process.argv[archFlagIndex + 1] : process.arch;

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
execFileSync(
  npxCmd,
  ['--no-install', 'electron-rebuild', '-v', electronVersion, '-m', RUNTIME_DIR, '-w', 'better-sqlite3', '--arch', targetArch],
  {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  },
);
