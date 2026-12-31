import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('kneelDesktop', {
  platform: process.platform,
});
