'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('clinicDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  sync: () => ipcRenderer.invoke('desktop:sync'),
  reload: () => ipcRenderer.invoke('desktop:reload'),
  fetchOfficialPolicy: (url) => ipcRenderer.invoke('policy:fetch-official', url),
});
