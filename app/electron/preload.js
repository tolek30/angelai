const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);
contextBridge.exposeInMainWorld('seraph', {
  status: call('models-status'), search: call('web-search'), fetchPage: call('web-fetch'), code: call('code'), connectors: call('connectors'), download: call('models-download'), start: call('models-start'), stop: call('models-stop'), remove: call('models-remove'),
  update: call('update-install'), ready: call('update-ready'),
  connect: call('ah-connect'), disconnect: call('ah-disconnect'), api: call('ah-api'),
});
