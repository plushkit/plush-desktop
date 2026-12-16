const { contextBridge } = require('electron');

/** A deliberately small surface: the studio does not need Node access. */
contextBridge.exposeInMainWorld('plushDesktop', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
});
