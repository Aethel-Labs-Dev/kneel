// Electron's sandboxed preload supports CommonJS, without access to Node's filesystem.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kneelDesktop', { platform: process.platform });
if (process.isMainFrame && ['localhost', '127.0.0.1'].includes(location.hostname)) {
  const methods = [
    'state', 'open', 'clone', 'switchProject', 'closeProject', 'checkout', 'worktree',
    'list', 'read', 'run', 'stop', 'edit', 'context', 'search', 'memoryList', 'memorySave', 'memoryRemove',
  ];
  contextBridge.exposeInMainWorld('kneelProjects', Object.fromEntries(
    methods.map(name => [name, (...args) => ipcRenderer.invoke('kneel:projects:' + name, ...args)]),
  ));
}
