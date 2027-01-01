import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell } from 'electron';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installProjectBridge } from './projectBridge.mjs';
import { resolveDesktopPaths } from './runtimePaths.mjs';
import { shouldReuseMainWindow } from './windowPolicy.mjs';

const DESKTOP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PATHS = resolveDesktopPaths({
  isPackaged: app.isPackaged,
  desktopDir: DESKTOP_DIR,
  resourcesPath: process.resourcesPath ?? path.resolve(DESKTOP_DIR, '..'),
  userData: app.getPath('userData'),
});
const ROOT = PATHS.root;
const TRUEFORGE = PATHS.trueforgeDir;
const UI_URL = process.env.KNEEL_UI_URL ?? 'http://127.0.0.1:13000';
const API_URL = process.env.KNEEL_API_URL ?? 'http://127.0.0.1:18790';
const SQLITE_PATH = PATHS.sqlitePath;
const ICON_PATH = PATHS.iconPath;
const started = [];
const LOG_PATH = PATHS.logPath;

function log(message) {
  mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  appendFileSync(LOG_PATH, `${new Date().toISOString()} ${message}\n`);
}

function pnpmCommand() {
  return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

async function reachable(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function waitFor(url, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await reachable(url)) {
      return;
    }
    await new Promise(resolve => {
      setTimeout(resolve, 400);
    });
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startProcess(args, extraEnv) {
  const child = spawn(pnpmCommand(), args, {
    cwd: TRUEFORGE,
    env: {
      ...process.env,
      npm_config_manage_package_manager_versions: 'false',
      pnpm_config_pm_on_fail: 'ignore',
      ...extraEnv,
    },
    stdio: 'ignore',
    windowsHide: true,
    shell: process.platform === 'win32',
  });
  started.push(child);
  return child;
}

async function serverServesUi() {
  try {
    const response = await fetch(API_URL, { signal: AbortSignal.timeout(1500) });
    const html = await response.text();
    return response.ok && html.includes('id="root"');
  } catch {
    return false;
  }
}

function startPackagedServer() {
  const child = spawn(process.execPath, [PATHS.packagedServerMain], {
    cwd: PATHS.runtimeDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      STANDALONE: 'true',
      HOST: '127.0.0.1',
      PORT: '18790',
      NODE_ENV: 'production',
      SQLITE_PATH,
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  started.push(child);
  return child;
}

async function ensureRuntime() {
  if (!app.isPackaged && (await reachable(UI_URL))) {
    return UI_URL;
  }
  if (!(await reachable(`${API_URL}/healthz`))) {
    mkdirSync(path.dirname(SQLITE_PATH), { recursive: true });
    if (PATHS.usePackagedServer) {
      startPackagedServer();
      await waitFor(`${API_URL}/healthz`, 90_000);
    } else {
      startProcess(['--filter', '@truefoundry/trueforge', 'dev:serve:no-watch'], {
        STANDALONE: 'true',
        HOST: '127.0.0.1',
        PORT: '18790',
        NODE_ENV: 'development',
        SQLITE_PATH,
      });
      await waitFor(`${API_URL}/healthz`, 90_000);
    }
  }
  if (!PATHS.usePackagedServer) {
    const frontendSource = path.join(TRUEFORGE, 'packages', 'frontend', 'src', 'main.tsx');
    if (existsSync(frontendSource)) {
      startProcess(
        ['--filter', 'frontend', 'exec', 'vite', '--host', '127.0.0.1', '--port', '13000', '--strictPort'],
        {
          FRONTEND_PORT: '13000',
          VITE_SERVER_URL: API_URL,
        },
      );
      await waitFor(UI_URL, 240_000);
      return UI_URL;
    }
  }
  if (await serverServesUi()) {
    return API_URL;
  }
  throw new Error('Kneel UI is not available.');
}

function isAppUrl(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === 'openrouter.ai' ||
      parsed.hostname.endsWith('.openrouter.ai')
    );
  } catch {
    return false;
  }
}

async function createWindow(uiUrl) {
  const icon = existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined;
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'Kneel',
    backgroundColor: '#0f0f11',
    autoHideMenuBar: true,
    show: false,
    icon,
    webPreferences: {
      preload: PATHS.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) {
      if (shouldReuseMainWindow(url)) {
        void window.loadURL(url);
        if (window.isMinimized()) {
          window.restore();
        }
        window.focus();
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          width: 960,
          height: 720,
        },
      };
    }
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });

  window.once('ready-to-show', () => {
    window.show();
  });

  await installProjectBridge({
    window,
    uiUrl,
    userData: app.getPath('userData'),
    ipcMain,
    dialog,
    index: () => import(PATHS.projectIndexUrl),
  });
  void window.loadURL(uiUrl);
  return window;
}

function stopStartedProcesses() {
  for (const child of started) {
    if (child.pid != null && !child.killed) {
      child.kill();
    }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window != null) {
      if (window.isMinimized()) {
        window.restore();
      }
      window.focus();
    }
  });

  app.whenReady().then(async () => {
    log('desktop ready');
    const loading = new BrowserWindow({
      width: 420,
      height: 220,
      resizable: false,
      title: 'Kneel',
      backgroundColor: '#0f0f11',
      autoHideMenuBar: true,
      icon: existsSync(ICON_PATH) ? nativeImage.createFromPath(ICON_PATH) : undefined,
    });
    await loading.loadURL(
      'data:text/html;charset=utf-8,' +
        encodeURIComponent(
          '<html><body style="margin:0;background:#0f0f11;color:#f4f4f5;font:16px Segoe UI,sans-serif;display:grid;place-items:center;height:100vh">Starting Kneel…</body></html>',
        ),
    );
    try {
      const uiUrl = await ensureRuntime();
      log(`loading ${uiUrl}`);
      await createWindow(uiUrl);
      loading.close();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Kneel failed to start.';
      log(message);
      await loading.loadURL(
        'data:text/html;charset=utf-8,' +
          encodeURIComponent(
            `<html><body style="margin:0;background:#0f0f11;color:#f4f4f5;font:16px Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;padding:24px;text-align:center">${message}</body></html>`,
          ),
      );
    }
  });

  app.on('window-all-closed', () => {
    stopStartedProcesses();
    app.quit();
  });

  app.on('before-quit', () => {
    stopStartedProcesses();
  });
}
