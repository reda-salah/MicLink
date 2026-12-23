const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miclinkDesktop', {
  isDesktopApp: true,
  getAppInfo: () => ipcRenderer.invoke('miclink:get-app-info'),
  checkDriverStatus: () => ipcRenderer.invoke('miclink:check-driver-status'),
  openSoundSettings: () => ipcRenderer.invoke('miclink:open-sound-settings'),
});
