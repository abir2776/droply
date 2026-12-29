const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scaprinPrinter', {
  printers: () => ipcRenderer.invoke('setup:printers'),
  pair: code => ipcRenderer.invoke('setup:pair', code),
  choose: assignments => ipcRenderer.invoke('setup:printer', assignments),
});
