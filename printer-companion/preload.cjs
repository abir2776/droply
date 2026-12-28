const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scaprinPrinter', {
  printers: () => ipcRenderer.invoke('setup:printers'),
  choose: assignments => ipcRenderer.invoke('setup:printer', assignments),
});
