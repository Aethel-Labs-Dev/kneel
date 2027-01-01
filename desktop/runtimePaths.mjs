import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Resolve runtime, database, log, and preload paths for both packaged
 * Electron builds (app.isPackaged) and local developer checkouts.
 */
export function resolveDesktopPaths({
  isPackaged,
  desktopDir,
  resourcesPath,
  userData,
  env = process.env,
}) {
  const root = path.resolve(desktopDir, '..');
  const trueforgeDir = path.join(root, 'trueforge');
  const runtimeDir = isPackaged
    ? path.join(resourcesPath, 'runtime')
    : path.join(trueforgeDir, 'packages', 'trueforge');
  const packagedServerMain = path.join(runtimeDir, 'dist', 'main.js');
  const packagedFrontendEntry = path.join(runtimeDir, 'dist', '_frontend', 'index.html');
  const devFrontendSource = path.join(trueforgeDir, 'packages', 'frontend', 'src', 'main.tsx');
  const sqlitePath =
    env.SQLITE_PATH ??
    (isPackaged ? path.join(userData, 'db.sqlite') : path.join(root, '.keel-local', 'db.sqlite'));
  const logPath = isPackaged
    ? path.join(userData, 'desktop.log')
    : path.join(root, '.keel-local', 'desktop.log');

  return {
    root,
    desktopDir,
    trueforgeDir,
    runtimeDir,
    packagedServerMain,
    packagedFrontendEntry,
    usePackagedServer:
      isPackaged || (existsSync(packagedServerMain) && existsSync(packagedFrontendEntry) && !existsSync(devFrontendSource)),
    preloadPath: path.join(desktopDir, 'preload.cjs'),
    iconPath: path.join(desktopDir, 'icon.png'),
    sqlitePath,
    logPath,
    projectIndexUrl: pathToFileURL(path.join(runtimeDir, 'dist', 'kneel', 'projectIndex.js')).href,
  };
}
