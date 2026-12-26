const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scaprinPrinter', {
  printers: () => ipcRenderer.invoke('setup:printers'),
  choose: printer => ipcRenderer.invoke('setup:printer', printer),
  copy: () => ipcRenderer.invoke('setup:copy'),
});
