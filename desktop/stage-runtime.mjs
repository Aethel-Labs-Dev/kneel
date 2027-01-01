import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRUEFORGE_DIR = path.join(ROOT, 'trueforge');
const TRUEFORGE_PKG_DIR = path.join(TRUEFORGE_DIR, 'packages', 'trueforge');
const SERVER_MAIN = path.join(TRUEFORGE_PKG_DIR, 'dist', 'main.js');
const FRONTEND_INDEX = path.join(TRUEFORGE_PKG_DIR, 'dist', '_frontend', 'index.html');
const RUNTIME_DIR = path.join(ROOT, 'desktop', 'runtime');

if (!existsSync(SERVER_MAIN) || !existsSync(FRONTEND_INDEX)) {
  throw new Error(
    `Expected built Kneel server and frontend assets at ${TRUEFORGE_PKG_DIR}/dist before staging desktop runtime.`,
  );
}

rmSync(RUNTIME_DIR, { recursive: true, force: true });
mkdirSync(RUNTIME_DIR, { recursive: true });

const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
execFileSync(
  pnpmCmd,
  ['--dir', TRUEFORGE_DIR, '--filter', '@truefoundry/trueforge', '--prod', '--legacy', 'deploy', RUNTIME_DIR],
  {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  },
);

function pruneSourceMaps(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pruneSourceMaps(full);
    } else if (entry.name.endsWith('.map') || entry.name.endsWith('.d.ts')) {
      rmSync(full, { force: true });
    }
  }
}

const runtimeDist = path.join(RUNTIME_DIR, 'dist');
if (existsSync(runtimeDist)) {
  pruneSourceMaps(runtimeDist);
}

console.log(`Staged Kneel desktop runtime at ${RUNTIME_DIR}`);
