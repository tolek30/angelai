const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('seraph', {
  status: call('models-status'), search: call('web-search'), code: call('code'), download: call('models-download'), start: call('models-start'), stop: call('models-stop'),
  connect: call('ah-connect'), disconnect: call('ah-disconnect'), api: call('ah-api'),
});
