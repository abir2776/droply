const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scaprinStation', {
  key: () => ipcRenderer.invoke('station:key'),
  papers: () => ipcRenderer.invoke('station:papers'),
  print: output => ipcRenderer.invoke('station:print', output),
  save: (name, bytes) => ipcRenderer.invoke('station:save', name, bytes),
});
