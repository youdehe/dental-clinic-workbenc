'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clinicDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  sync: () => ipcRenderer.invoke('desktop:sync'),
  reload: () => ipcRenderer.invoke('desktop:reload'),
  fetchOfficialPolicy: (url) => ipcRenderer.invoke('policy:fetch-official', url),
  pickLocalDirectory: () => ipcRenderer.invoke('integration:pick-directory'),
  listLocalFiles: (root, recursive) => ipcRenderer.invoke('integration:list-local', root, recursive),
  readLocalFile: (root, relativePath, maxBytes) => ipcRenderer.invoke('integration:read-local', root, relativePath, maxBytes),
  imageThumbnail: (root, relativePath) => ipcRenderer.invoke('integration:image-thumbnail', root, relativePath),
  supportsWebview: true,
  onWechatDownloaded: (callback) => ipcRenderer.on('wechat:downloaded', (_event, payload) => callback(payload)),
  offWechatDownloaded: () => ipcRenderer.removeAllListeners('wechat:downloaded'),
  revealWechatFile: (filePath) => ipcRenderer.invoke('wechat:reveal', filePath),
  readWechatFile: (filePath) => ipcRenderer.invoke('wechat:read-file', filePath),
  fetchIntegration: (input) => ipcRenderer.invoke('integration:fetch-network', input),
});
