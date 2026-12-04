/**
 * The background kernel's own process: a hidden window (kernel-host.html) that runs the background kernel
 * (kernel.worker.ts) for one app window. Its own process, so OpenCascade locking up there (a Shell on a loft's sides
 * once froze the whole app with it) can't freeze the app window: that window asks for a fresh one instead (Stop, Esc,
 * its watchdog), and this ends the old one whatever state it's in. The two talk over a MessageChannel of their own —
 * the jobs' shapes and files don't pass through here.
 */
import { BrowserWindow, ipcMain, MessageChannelMain, type WebContents } from "electron";
import * as path from "node:path";

/**
 * The hidden kernel windows of each app window: by its webContents id and slot (0: its background kernel; more: extra
 * kernels a job runs side by side for a while — Nut and bolt's parts).
 */
const hosts = new Map<string, BrowserWindow>();
const keyOf = (ownerId: number, slot: number) => `${ownerId}:${slot}`;
/** App windows whose closing ends their kernel process (hooked once each). */
const hooked = new Set<number>();

/** End the app window's kernel process in `slot`, if it has one. */
function endHost(ownerId: number, slot: number): void {
  const host = hosts.get(keyOf(ownerId, slot));
  hosts.delete(keyOf(ownerId, slot));
  if (host && !host.isDestroyed()) host.destroy();
}

/** A fresh kernel process for `owner` in `slot` (the old one ended): its end of the channel is sent when the page has loaded. */
function startHost(owner: WebContents, url: string, threads: string | undefined, slot: number): void {
  endHost(owner.id, slot);
  const host = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // (hidden: its timers and messages mustn't be slowed down)
      backgroundThrottling: false,
    },
  });
  const ownerId = owner.id, key = keyOf(ownerId, slot);
  hosts.set(key, host);
  host.webContents.once("did-finish-load", () => {
    if (hosts.get(key) !== host || owner.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    host.webContents.postMessage("kernel-port", null, [port1]);
    // (the app window's end with its slot: which of its kernels it is)
    owner.postMessage("kernel-port", slot, [port2]);
  });
  // (gone for any other reason than being ended here: the app window starts another — see kernelWorker.ts)
  host.webContents.on("render-process-gone", (_e, details) => {
    if (hosts.get(key) !== host || owner.isDestroyed()) return;
    hosts.delete(key);
    owner.send("kernel-gone", details.reason, slot);
    if (!host.isDestroyed()) host.destroy();
  });
  const q = threads ? `?threads=${encodeURIComponent(threads)}` : "";
  void host.loadURL(url + q);
  if (!hooked.has(ownerId)) {
    hooked.add(ownerId);
    owner.once("destroyed", () => {
      hooked.delete(ownerId);
      for (const k of [...hosts.keys()]) if (k.startsWith(`${ownerId}:`)) endHost(ownerId, +k.split(":")[1]);
    });
  }
}

/**
 * `kernel-start` from an app window: a (fresh) kernel process for it in a slot (0: its background kernel); `kernel-end`:
 * an extra one's ended. `baseUrl`: where the app's pages are served.
 */
export function registerKernelHost(baseUrl: string): void {
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  ipcMain.on("kernel-start", (e, slot?: number) => startHost(e.sender, base + "kernel-host.html", process.env.YDDD_THREADS, slot ?? 0));
  ipcMain.on("kernel-end", (e, slot: number) => endHost(e.sender.id, slot));
}
