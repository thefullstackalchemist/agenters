import { contextBridge, ipcRenderer } from "electron";
import type { IslandBridge } from "@agenters/shared";

const bridge: IslandBridge = {
  onState: (cb) => void ipcRenderer.on("island:state", (_e, s) => cb(s)),
  onToast: (cb) => void ipcRenderer.on("island:toast", (_e, t) => cb(t)),
  setInteractive: (on) => ipcRenderer.send("island:interactive", on),
  decide: (id, d, scope) => ipcRenderer.send("island:decide", id, d, scope),
  open: (sessionId) => ipcRenderer.send("island:open", sessionId),
};
contextBridge.exposeInMainWorld("island", bridge);
