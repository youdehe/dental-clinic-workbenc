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
  fetchIntegration: (input) => ipcRenderer.invoke('integration:fetch-network', input),
});
