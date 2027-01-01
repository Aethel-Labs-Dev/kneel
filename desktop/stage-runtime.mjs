import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRUEFORGE_DIR = path.join(ROOT, 'trueforge');
const TRUEFORGE_PKG_DIR = path.join(TRUEFORGE_DIR, 'packages', 'trueforge');
const SERVER_MAIN = path.join(TRUEFORGE_PKG_DIR, 'dist', 'main.js');
const FRONTEND_INDEX = path.join(TRUEFORGE_PKG_DIR, 'dist', '_frontend', 'index.html');
const RUNTIME_DIR = path.join(ROOT, 'desktop', 'runtime');
const STAGE_TMP_DIR = path.join(ROOT, 'desktop', '.runtime-stage-tmp');

if (!existsSync(SERVER_MAIN) || !existsSync(FRONTEND_INDEX)) {
  throw new Error(
    `Expected built Kneel server and frontend assets at ${TRUEFORGE_PKG_DIR}/dist before staging desktop runtime.`,
  );
}

rmSync(STAGE_TMP_DIR, { recursive: true, force: true });
rmSync(RUNTIME_DIR, { recursive: true, force: true });
mkdirSync(STAGE_TMP_DIR, { recursive: true });
mkdirSync(RUNTIME_DIR, { recursive: true });

try {
  const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
  execFileSync(
    pnpmCmd,
    ['--dir', TRUEFORGE_DIR, '--filter', '@truefoundry/trueforge', '--prod', '--legacy', 'deploy', STAGE_TMP_DIR],
    {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );

  for (const entry of readdirSync(STAGE_TMP_DIR, { withFileTypes: true })) {
    if (entry.name === 'node_modules') {
      continue;
    }
    cpSync(path.join(STAGE_TMP_DIR, entry.name), path.join(RUNTIME_DIR, entry.name), {
      recursive: true,
      dereference: true,
    });
  }

  materializeNodeModules(path.join(STAGE_TMP_DIR, 'node_modules'), path.join(RUNTIME_DIR, 'node_modules'));

  const runtimeDist = path.join(RUNTIME_DIR, 'dist');
  if (existsSync(runtimeDist)) {
    pruneSourceMaps(runtimeDist);
  }

  verifyStagedRuntime(RUNTIME_DIR);
  console.log(`Staged self-contained desktop runtime at ${RUNTIME_DIR}`);
} finally {
  rmSync(STAGE_TMP_DIR, { recursive: true, force: true });
}

function verifyStagedRuntime(runtimeRoot) {
  for (const requiredAsset of ['dist/main.js', 'dist/_frontend/index.html']) {
    const full = path.join(runtimeRoot, requiredAsset);
    if (!existsSync(full)) {
      throw new Error(`Missing staged runtime asset: ${full}`);
    }
  }
  function scanLinks(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw new Error(`Staged runtime unexpectedly contains symlink: ${full}`);
      }
      if (entry.isDirectory()) {
        scanLinks(full);
      }
    }
  }
  scanLinks(runtimeRoot);
}

function listPackages(nmDir) {
  const packages = [];
  if (!existsSync(nmDir)) {
    return packages;
  }
  for (const entry of readdirSync(nmDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(nmDir, entry.name);
    if (entry.name.startsWith('@')) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }
      for (const scoped of readdirSync(full, { withFileTypes: true })) {
        if (scoped.name.startsWith('.')) {
          continue;
        }
        packages.push({
          name: `${entry.name}/${scoped.name}`,
          full: path.join(full, scoped.name),
        });
      }
    } else {
      packages.push({ name: entry.name, full });
    }
  }
  return packages;
}

function getPeerStoreNodeModules(realPkgDir) {
  const parent = path.dirname(realPkgDir);
  return path.basename(parent).startsWith('@') ? path.dirname(parent) : parent;
}

function copyPackageFiles(srcDir, destDir) {
  mkdirSync(path.dirname(destDir), { recursive: true });
  cpSync(srcDir, destDir, {
    recursive: true,
    dereference: true,
    filter: (sourcePath) => {
      if (sourcePath === srcDir) {
        return true;
      }
      // Keep physical bundled node_modules directories if any exist,
      // while skipping symlinked workspace node_modules entries.
      if (lstatSync(sourcePath).isSymbolicLink()) {
        return false;
      }
      return true;
    },
  });
}

function materializeNodeModules(sourceNmDir, destNmDir) {
  mkdirSync(destNmDir, { recursive: true });

  const rootHoisted = new Map();
  const bfs = [];
  for (const { name, full } of listPackages(sourceNmDir)) {
    const real = realpathSync(full);
    rootHoisted.set(name, real);
    bfs.push(real);
  }

  const seenBfs = new Set();
  while (bfs.length > 0) {
    const real = bfs.shift();
    if (seenBfs.has(real)) {
      continue;
    }
    seenBfs.add(real);
    for (const { name, full } of listPackages(getPeerStoreNodeModules(real))) {
      const depReal = realpathSync(full);
      if (depReal === real) {
        continue;
      }
      if (!rootHoisted.has(name)) {
        rootHoisted.set(name, depReal);
      }
      bfs.push(depReal);
    }
  }

  const work = [];
  for (const [name, real] of rootHoisted.entries()) {
    const dest = path.join(destNmDir, ...name.split('/'));
    copyPackageFiles(real, dest);
    work.push({ destDir: dest, realSrc: real, visible: rootHoisted });
  }

  while (work.length > 0) {
    const { destDir, realSrc, visible } = work.shift();
    for (const { name, full } of listPackages(getPeerStoreNodeModules(realSrc))) {
      const depReal = realpathSync(full);
      if (depReal === realSrc || visible.get(name) === depReal) {
        continue;
      }
      const nestedDest = path.join(destDir, 'node_modules', ...name.split('/'));
      copyPackageFiles(depReal, nestedDest);
      const nextVisible = new Map(visible);
      nextVisible.set(name, depReal);
      work.push({ destDir: nestedDest, realSrc: depReal, visible: nextVisible });
    }
  }
}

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
