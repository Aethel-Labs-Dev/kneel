import { createProjects } from './projects.mjs';
import projectMemory from './projectMemory.cjs';

export function trustedSender(event, contents, uiUrl) {
  const frame = event.senderFrame;
  if (!frame || event.sender !== contents || frame !== contents.mainFrame) return false;
  const origin = new URL(uiUrl);
  return ['http:', 'https:'].includes(origin.protocol) &&
    ['localhost', '127.0.0.1'].includes(origin.hostname) && new URL(frame.url).origin === origin.origin;
}

export async function installProjectBridge({ window, uiUrl, userData, ipcMain, dialog, index }) {
  const contents = window.webContents;
  const projects = await createProjects({
    userData, index, memory: projectMemory.createProjectMemory(userData),
    async pick(title) {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title, properties: ['openDirectory', 'createDirectory'],
      });
      return canceled ? undefined : filePaths[0];
    },
    async confirm(message, detail) {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', title: 'Kneel project permission', message, detail,
        buttons: ['Cancel', message], defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 1;
    },
  });
  const prefix = 'kneel:projects:';
  for (const [method, invoke] of Object.entries(projects)) {
    ipcMain.handle(prefix + method, (event, ...args) => {
      if (!trustedSender(event, contents, uiUrl)) throw new Error('Untrusted project request.');
      return invoke(...args);
    });
  }
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) projects.closeProject();
  });
  window.once('closed', () => {
    projects.closeProject();
    for (const method of Object.keys(projects)) ipcMain.removeHandler(prefix + method);
  });
}
