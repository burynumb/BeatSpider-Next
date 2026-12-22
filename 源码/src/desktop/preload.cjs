const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("beatspider", {
  invoke: async (method, args) => {
    const result = await ipcRenderer.invoke("engine:invoke", method, args);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  },
  onEvent: (callback) => {
    const listener = (_, event) => callback(event);
    ipcRenderer.on("engine:event", listener);
    return () => ipcRenderer.removeListener("engine:event", listener);
  },
});
