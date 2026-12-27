const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scaprinStation', {
  key: () => ipcRenderer.invoke('station:key'),
  print: output => ipcRenderer.invoke('station:print', output),
});
