import { contextBridge, ipcRenderer } from "electron";

type FileFilter = { name: string; extensions: string[] };

contextBridge.exposeInMainWorld("yddd", {
  saveFile: (req: { title: string; defaultPath: string; filters: FileFilter[]; data: string | Uint8Array }) =>
    ipcRenderer.invoke("save-file", req) as Promise<string | null>,
  writeFile: (filePath: string, data: string | Uint8Array) =>
    ipcRenderer.invoke("write-file", filePath, data) as Promise<string>,
  openFile: (req: { title: string; filters: FileFilter[]; binary: boolean }) =>
    ipcRenderer.invoke("open-file", req) as Promise<{ path: string; data: string | Uint8Array } | null>,
  readFile: (filePath: string) => ipcRenderer.invoke("read-file", filePath) as Promise<string | null>,
  clipWrite: (data: string) => ipcRenderer.invoke("clip-write", data) as Promise<void>,
  clipRead: () => ipcRenderer.invoke("clip-read") as Promise<string | null>,
  settings: {
    load: () => ipcRenderer.sendSync("settings-load") as Record<string, string> | null,
    set: (key: string, value: string | null) => ipcRenderer.send("settings-set", key, value),
  },
  listFonts: () => ipcRenderer.invoke("fonts-list") as Promise<{ family: string; style: string; file: string }[]>,
  readFont: (file: string) => ipcRenderer.invoke("font-read", file) as Promise<Uint8Array | null>,
  addRecent: (filePath: string) => ipcRenderer.invoke("recent-add", filePath) as Promise<void>,
  removeRecent: (filePath: string) => ipcRenderer.invoke("recent-remove", filePath) as Promise<void>,
  recentFiles: () => ipcRenderer.invoke("recent-list") as Promise<string[]>,
  clearRecent: () => ipcRenderer.invoke("recent-clear") as Promise<void>,
  appAction: (act: string) => ipcRenderer.send("app-action", act),
  confirm: (message: string) => ipcRenderer.invoke("confirm", message) as Promise<boolean>,
  ask: (req: { message: string; detail?: string; buttons: string[] }) => ipcRenderer.invoke("ask", req) as Promise<number>,
  /** The operations log (main.ts opLog): `wait` — on disk before this returns (an operation's begin). */
  /** File → New: another copy of YDDD in a window of its own. */
  newWindow: () => ipcRenderer.send("app-action", "new-window"),
  opLog: (line: string, wait = false) => (wait ? ipcRenderer.sendSync("oplog-sync", line) : ipcRenderer.send("oplog", line)) as unknown as void,
  /** What was running when the window last stopped, never finished (once: then marked as started). */
  opLogUnfinished: () => ipcRenderer.sendSync("oplog-unfinished") as string | null,
  writeRecovery: (rec: { savedAt: number; filePath: string | null; data: string }) => ipcRenderer.invoke("recovery-write", rec) as Promise<void>,
  readRecovery: () => ipcRenderer.invoke("recovery-read") as Promise<{ savedAt: number; filePath: string | null; data: string; file: string; more: number } | null>,
  adoptRecovery: (file: string) => ipcRenderer.invoke("recovery-adopt", file) as Promise<void>,
  clearRecovery: (file?: string) => ipcRenderer.invoke("recovery-clear", file) as Promise<void>,
  setTitle: (title: string) => ipcRenderer.send("set-title", title),
  setDirty: (dirty: boolean) => ipcRenderer.send("set-dirty", dirty),
  closeNow: () => ipcRenderer.send("close-now"),
  setMenuKeys: (keys: Record<string, string>) => ipcRenderer.send("menu-keys", keys),
  /**
   * A (fresh) background kernel process in `slot` (0: the background kernel; more: an extra one for a while): its channel
   * comes as a "yddd-kernel-port" window message ("yddd-kernel-port:1" for slot 1… — see kernelWorker.ts).
   */
  kernelStart: (slot = 0) => ipcRenderer.send("kernel-start", slot),
  /** rustmesh (see main/rustmesh.ts): whether its binary is there; one job — a raw-* mode, its request bytes → the answer's. */
  rustmeshAvailable: () => ipcRenderer.invoke("rustmesh-available") as Promise<boolean>,
  rustmeshRun: (mode: string, request: Uint8Array) => ipcRenderer.invoke("rustmesh-run", mode, request) as Promise<Uint8Array>,
  /** An extra kernel process ended (its job done). */
  kernelEnd: (slot: number) => ipcRenderer.send("kernel-end", slot),
  /** A background kernel process died on its own (not ended on purpose). */
  onKernelGone: (cb: (reason: string, slot: number) => void) => {
    ipcRenderer.on("kernel-gone", (_e, reason: string, slot?: number) => cb(reason, slot ?? 0));
  },
  onMenu: (cb: (cmd: string) => void) => {
    ipcRenderer.on("menu", (_e, cmd: string) => cb(cmd));
  },
});

// The background kernel's channel (kernelHost.ts), handed on to the page — a MessagePort can't cross contextBridge,
// a window message can carry it (the app window's end, or the hidden kernel window's)
// (the app window's end of an extra kernel's channel: with its slot)
ipcRenderer.on("kernel-port", (e, slot?: number) => window.postMessage(slot ? `yddd-kernel-port:${slot}` : "yddd-kernel-port", "*", e.ports));
