const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fizainDesktop', {
  isDesktop: true,
  startGoogleLogin: () => ipcRenderer.invoke('desktop-google-login'),
  retryConnection: () => ipcRenderer.invoke('retry-load'),
});
