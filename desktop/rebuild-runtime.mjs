import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

const RUNTIME_DIR = path.resolve(ROOT, getArg('--runtime-dir') ?? path.join('desktop', 'runtime'));
const targetArch = getArg('--arch') ?? process.arch;
const verifyOnly = process.argv.includes('--verify-only');
const verifyModules = (getArg('--verify-modules') ?? 'better-sqlite3,hono,@truefoundry/trueforge-core')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

function resolveElectronBin() {
  const explicit = getArg('--electron-bin');
  return explicit ? path.resolve(ROOT, explicit) : require('electron');
}

function verifyPackagedAssetsAndLinks(runtimeRoot) {
  for (const requiredAsset of ['dist/main.js', 'dist/_frontend/index.html']) {
    const full = path.join(runtimeRoot, requiredAsset);
    if (!existsSync(full)) {
      throw new Error(`Missing packaged runtime asset: ${full}`);
    }
  }

  function scanLinks(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(full);
        const resolved = path.resolve(path.dirname(full), target);
        if (path.isAbsolute(target) || (resolved !== runtimeRoot && !resolved.startsWith(`${runtimeRoot}${path.sep}`))) {
          throw new Error(`Packaged runtime contains escaping or absolute symlink: ${full} -> ${target}`);
        }
      } else if (entry.isDirectory()) {
        scanLinks(full);
      }
    }
  }

  scanLinks(runtimeRoot);
}

function runElectronCheck(modules) {
  const electronBin = resolveElectronBin();
  const checkScript = `
    const { createRequire } = require('node:module');
    const path = require('node:path');
    const runtimeDir = process.argv[1];
    const modules = JSON.parse(process.argv[2]);
    const req = createRequire(path.join(runtimeDir, 'package.json'));
    for (const mod of modules) {
      if (mod === 'better-sqlite3') {
        const Database = req('better-sqlite3');
        const db = new Database(':memory:');
        const row = db.prepare('SELECT 1 + 1 AS ok').get();
        db.close();
        if (!row || row.ok !== 2) {
          throw new Error('Unexpected SQLite query result in Electron runtime');
        }
      } else {
        req.resolve(mod);
      }
    }
    console.log('Verified Electron runtime modules:', modules.join(', '));
  `;

  execFileSync(
    electronBin,
    ['-e', checkScript, RUNTIME_DIR, JSON.stringify(modules)],
    {
      cwd: ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'inherit',
    },
  );
}

const sqlitePrebuild = path.join(
  RUNTIME_DIR,
  'node_modules',
  'better-sqlite3',
  'prebuilds',
  `${process.platform}-${targetArch}.node`,
);

if (verifyOnly) {
  verifyPackagedAssetsAndLinks(RUNTIME_DIR);
  runElectronCheck(verifyModules);
  process.exit(0);
}

let sqliteReady = false;
if (targetArch === process.arch) {
  try {
    runElectronCheck(['better-sqlite3']);
    sqliteReady = true;
  } catch (err) {
    console.warn(
      `Electron SQLite prebuild verification failed (${err.message}); falling back to @electron/rebuild.`,
    );
  }
} else if (existsSync(sqlitePrebuild)) {
  console.log(`Found N-API prebuild for better-sqlite3 at ${sqlitePrebuild}`);
  sqliteReady = true;
}

if (!sqliteReady) {
  const electronVersion = require('electron/package.json').version;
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
}

const extraModules = verifyModules.filter((mod) => !sqliteReady || mod !== 'better-sqlite3');
if (extraModules.length > 0 && targetArch === process.arch) {
  runElectronCheck(extraModules);
}
