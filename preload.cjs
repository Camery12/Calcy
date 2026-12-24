const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('calcy', {
  call: async (method, ...args) => { const r = await ipcRenderer.invoke('calcy:call', method, args); if (r.error) throw Object.assign(new Error(r.error), { code: r.code }); return r.value; },
  on: (fn) => { ipcRenderer.on('calcy:event', (_e, name, data) => fn(name, data)); },
  pathOf: (file) => webUtils.getPathForFile(file),
});
