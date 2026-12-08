import { app, BrowserWindow, dialog, ipcMain, Menu, protocol } from "electron";
import { execFile, spawn } from "node:child_process";
import { appendFileSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { startAgentPort } from "./agentPort";
import { registerKernelHost } from "./kernelHost";
import { registerRustmesh } from "./rustmesh";

const RENDERER_DIR = path.join(__dirname, "..", "renderer");
// Test runs keep their own settings / storage: they can run next to the user's open YDDD and leave its settings alone.
if (process.env.YDDD_TEST) app.setPath("userData", path.join(process.env.YDDD_TEST, "user-data"));
const DEV_URL = process.env.VITE_DEV_SERVER_URL;
// No usable GPU (a VM, missing drivers): let WebGL fall back to Chromium's software renderer (SwiftShader)
// instead of failing. A working GPU is still used. "Unsafe" is about untrusted web pages; YDDD only loads its own code.
app.commandLine.appendSwitch("enable-unsafe-swiftshader");

// A privileged custom scheme lets the renderer fetch() the OpenCascade .wasm
// (file:// does not support fetch / streaming wasm compilation).
protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

/** Headers that make the page cross-origin isolated (SharedArrayBuffer: OpenCascade's threads). */
const ISOLATED = { "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp" };

function registerAppProtocol(): void {
  protocol.handle("app", async (req) => {
    const { pathname } = new URL(req.url);
    const rel = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
    const file = path.normalize(path.join(RENDERER_DIR, rel));
    if (!file.startsWith(RENDERER_DIR)) return new Response("Forbidden", { status: 403 });
    try {
      const data = await readFile(file);
      const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
      // (cross-origin isolated: SharedArrayBuffer, which the threaded OpenCascade build needs)
      return new Response(data, { headers: { "content-type": type, ...ISOLATED } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

let win: BrowserWindow | null = null;

function send(cmd: string): void {
  win?.webContents.send("menu", cmd);
}

// ---------------------------------------------------------------- File → Open Recent

const RECENT_MAX = 10;
/** Recently opened / saved models, newest first (a test run uses its own list, so it never touches the user's). */
let recent: string[] = [];

function recentFile(): string {
  return process.env.YDDD_TEST ? path.join(process.env.YDDD_TEST, "recent.json") : path.join(app.getPath("userData"), "recent.json");
}

function loadRecent(): void {
  try {
    const list = JSON.parse(readFileSync(recentFile(), "utf8")) as unknown;
    recent = Array.isArray(list) ? list.filter((p): p is string => typeof p === "string").slice(0, RECENT_MAX) : [];
  } catch {
    recent = [];
  }
}

function setRecent(list: string[]): void {
  recent = list.slice(0, RECENT_MAX);
  void writeFile(recentFile(), JSON.stringify(recent)).catch(() => {});
  buildMenu();
}

type FontFile = { family: string; style: string; file: string };

/** The system's fonts from fontconfig (Linux). */
function fcFonts(): Promise<FontFile[]> {
  return new Promise((resolve) => {
    execFile("fc-list", ["--format", "%{family[0]}\t%{style[0]}\t%{file}\n"], { maxBuffer: 16 << 20 }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.split("\n").map((l) => l.split("\t")).filter((f) => f.length === 3).map(([family, style, file]) => ({ family, style, file })));
    });
  });
}

/**
 * The system's fonts on Windows: the Fonts registry keys (all users, then this user's own), whose entries read
 * "Arial Bold Italic (TrueType)    REG_SZ    arialbi.ttf" — the style words split off the end of the name.
 */
async function windowsFonts(): Promise<FontFile[]> {
  const dir = path.join(process.env.WINDIR ?? "C:\\Windows", "Fonts");
  const query = (key: string) => new Promise<string>((resolve) => execFile("reg", ["query", key], { maxBuffer: 16 << 20 }, (err, out) => resolve(err ? "" : out)));
  const KEY = "\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts";
  const out = (await query("HKLM" + KEY)) + (await query("HKCU" + KEY));
  const STYLE = /^(Regular|Bold|Italic|Oblique|Light|Semilight|SemiLight|Semibold|SemiBold|Demibold|ExtraBold|Black|Heavy|Thin|ExtraLight|Medium|Condensed|Narrow)$/;
  const fonts: FontFile[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(.+?)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line);
    if (!m || m[1].includes("&")) continue; // (a collection: "Cambria & Cambria Math")
    const words = m[1].replace(/\s*\((TrueType|OpenType)\)$/i, "").split(/\s+/);
    let cut = words.length;
    while (cut > 1 && STYLE.test(words[cut - 1])) cut--;
    const file = path.isAbsolute(m[2]) ? m[2] : path.join(dir, m[2]);
    fonts.push({ family: words.slice(0, cut).join(" "), style: words.slice(cut).join(" ") || "Regular", file });
  }
  return fonts;
}

/** The renderer's shortcuts for the menu to show (command → accelerator, "" = none; see keymap.ts). */
let menuKeys: Record<string, string> = {};

function buildMenu(): void {
  // YDDD draws its own menu bar (menubar.ts): no system menu — the page asks for what only this process can do
  // ("app-action": quit, reload…) and reads the recent files when Open Recent opens.
  Menu.setApplicationMenu(null);
}

interface SaveRequest {
  title: string;
  defaultPath: string;
  filters: Electron.FileFilter[];
  data: string | Uint8Array;
}
interface OpenRequest {
  title: string;
  filters: Electron.FileFilter[];
  binary: boolean;
}

function registerIpc(): void {
  ipcMain.on("menu-keys", (_e, keys: Record<string, string>) => {
    menuKeys = keys;
    buildMenu();
  });

  ipcMain.handle("save-file", async (_e, req: SaveRequest) => {
    if (!win) return null;
    const res = await dialog.showSaveDialog(win, {
      title: req.title,
      defaultPath: req.defaultPath,
      filters: req.filters,
    });
    if (res.canceled || !res.filePath) return null;
    await writeFile(res.filePath, req.data);
    return res.filePath;
  });

  ipcMain.handle("write-file", async (_e, filePath: string, data: string | Uint8Array) => {
    await writeFile(filePath, data);
    return filePath;
  });

  ipcMain.handle("open-file", async (_e, req: OpenRequest) => {
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: req.title,
      filters: req.filters,
      properties: ["openFile"],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const filePath = res.filePaths[0];
    const buf = await readFile(filePath);
    return { path: filePath, data: req.binary ? new Uint8Array(buf) : buf.toString("utf8") };
  });

  // Objects copied with Ctrl+C, for Ctrl+V in any YDDD window: a file of YDDD's own, not the system clipboard (other
  // apps never see the model data; a thread cutter is ~1 MB of it)
  ipcMain.handle("clip-write", async (_e, data: string) => {
    const file = clipFile(), tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, data); // never leave a half-written file
    await rename(tmp, file);
  });
  ipcMain.handle("clip-read", async () => {
    try {
      return await readFile(clipFile(), "utf8");
    } catch {
      return null;
    }
  });
  // The settings (see renderer/settings.ts): a file every YDDD open reads at once — localStorage's database, held by one
  // process, made a second YDDD wait ~4 s and run without them. Only the first YDDD open saves changes to it (see
  // takeSettings); another one's changes last until it closes. Read and written synchronously, a few hundred bytes.
  ipcMain.on("settings-load", (e) => (e.returnValue = readSettings()));
  ipcMain.on("settings-set", (_e, key: string, value: string | null) => {
    if (!settingsOwner) return;
    const all = readSettings() ?? {};
    if (value === null) delete all[key];
    else all[key] = value;
    const file = settingsFile(), tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(all, null, 1)); // never leave a half-written file
      renameSync(tmp, file);
    } catch (err) {
      console.error("settings not saved:", err);
    }
  });
  ipcMain.handle("read-file", async (_e, filePath: string) => {
    try {
      return await readFile(filePath, "utf8");
    } catch {
      return null;
    }
  });

  // Text tool fonts: the system's TrueType / OpenType files (fontconfig), and reading one of them.
  let fontFiles = new Set<string>();
  ipcMain.handle("fonts-list", async () => {
    const fonts = (process.platform === "win32" ? await windowsFonts() : await fcFonts()).filter((f) => /\.(ttf|otf)$/i.test(f.file));
    fontFiles = new Set(fonts.map((f) => f.file));
    return fonts;
  });
  ipcMain.handle("font-read", async (_e, file: string) => {
    if (!fontFiles.has(file)) return null; // (only the listed fonts)
    try {
      return new Uint8Array(await readFile(file));
    } catch {
      return null;
    }
  });

  ipcMain.handle("recent-add", (_e, filePath: string) => setRecent([filePath, ...recent.filter((p) => p !== filePath)]));
  ipcMain.handle("recent-remove", (_e, filePath: string) => setRecent(recent.filter((p) => p !== filePath)));
  ipcMain.handle("recent-list", () => recent);
  ipcMain.handle("recent-clear", () => setRecent([]));
  // The menu bar's system items (menubar.ts)
  ipcMain.on("app-action", (e, act: string) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (act === "quit") app.quit();
    else if (act === "reload") w?.webContents.reload();
    else if (act === "devtools") w?.webContents.toggleDevTools();
    else if (act === "fullscreen") w?.setFullScreen(!w.isFullScreen());
    else if (act === "clear-recoveries") void clearOldRecoveries();
    else if (act === "new-window") newInstance();
  });

  ipcMain.handle("confirm", async (_e, message: string) => {
    if (!win) return false;
    const res = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["Discard changes", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message,
    });
    return res.response === 0;
  });

  ipcMain.handle("ask", async (_e, req: { message: string; detail?: string; buttons: string[] }) => {
    if (!win) return -1;
    if (process.env.YDDD_TEST) return 0; // unattended: take the first (default) answer
    const res = await dialog.showMessageBox(win, { type: "question", message: req.message, detail: req.detail, buttons: req.buttons, defaultId: 0, cancelId: req.buttons.length - 1 });
    return res.response;
  });

  // The operations log (see opLog): a line from the window — "begin" ones waited for, so they're on disk before the work
  ipcMain.on("oplog", (_e, line: string) => opLog(line));
  ipcMain.on("oplog-sync", (e, line: string) => {
    opLog(line);
    e.returnValue = true;
  });
  // (the window starting: what was running when the last one stopped, if it never finished — then marked as started)
  ipcMain.on("oplog-unfinished", (e) => {
    e.returnValue = opLogUnfinished();
    opLog("--- window started");
  });
  // Crash recovery: the renderer autosaves unsaved work here; it's offered on the next start.
  ipcMain.handle("recovery-write", async (_e, rec: { savedAt: number; filePath: string | null; data: string }) => {
    const file = recoveryFile();
    await writeFile(file + ".tmp", JSON.stringify(rec)); // never leave a half-written file
    await rename(file + ".tmp", file);
  });
  // The newest work left by a copy that isn't running any more (or by this window before it restarted), with how many more
  ipcMain.handle("recovery-read", async () => {
    const files = await leftoverRecoveries();
    for (const file of files) {
      try {
        const rec = JSON.parse(await readFile(file, "utf8")) as { savedAt: number; filePath: string | null; data: string };
        return { ...rec, file, more: files.length - 1 };
      } catch {
        await unlink(file).catch(() => {}); // (unreadable: nothing to offer)
      }
    }
    return null;
  });
  // Recovered: the file becomes this copy's own (kept until the work is saved)
  ipcMain.handle("recovery-adopt", async (_e, file: string) => {
    if (file !== recoveryFile() && (await leftoverRecoveries()).includes(file)) await rename(file, recoveryFile()).catch(() => {});
  });
  ipcMain.handle("recovery-clear", (_e, file?: string) => clearRecovery(file));

  ipcMain.on("set-title", (_e, title: string) => win?.setTitle(title));

  // Renderer reports whether the model has unsaved changes.
  ipcMain.on("set-dirty", (_e, value: boolean) => (dirty = value));
  // Renderer finished "Save, then close" (or wants to close unconditionally).
  ipcMain.on("close-now", () => {
    forceClose = true;
    win?.close();
  });
}

let dirty = false;
let forceClose = false;
/** The window's renderer died (crash / killed): its recovery file must survive. */
let crashed = false;

/** The folder recovery files go in (a test run uses its own, so it never touches the user's). */
/** The objects copied with Ctrl+C (see "clip-write"), shared by every YDDD window of this user. */
function clipFile(): string {
  return path.join(recoveryDir(), "clipboard.yddd");
}

/** The settings file (see "settings-load"); a test run's in its own folder. */
function settingsFile(): string {
  return path.join(recoveryDir(), "settings.json");
}

/** This YDDD saves the settings: the first one open (see takeSettings). */
let settingsOwner = false;

/**
 * The settings are this YDDD's to save if no other YDDD open has them: settings.owner holds the process id of the one
 * that has (left behind by one that crashed: taken over). Given up when it quits — a YDDD started after that has them.
 */
function takeSettings(): void {
  const file = path.join(recoveryDir(), "settings.owner");
  for (let tries = 0; tries < 2 && !settingsOwner; tries++) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx" }); // (made only if it isn't there: two starting at once can't both have it)
      settingsOwner = true;
    } catch {
      const pid = Number(readFileSync(file, "utf8"));
      if (pid > 0 && running(pid)) return;
      try {
        unlinkSync(file);
      } catch {
        return;
      }
    }
  }
  if (settingsOwner) {
    app.on("will-quit", () => {
      try {
        if (Number(readFileSync(file, "utf8")) === process.pid) unlinkSync(file);
      } catch {
        // (gone already)
      }
    });
  }
}

/** The saved settings, null if there's no settings file yet (or it can't be read). */
function readSettings(): Record<string, string> | null {
  try {
    const all = JSON.parse(readFileSync(settingsFile(), "utf8")) as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, string>) : null;
  } catch {
    return null;
  }
}

/**
 * File → New: another copy of YDDD, empty, in a window of its own (this one keeps its model) — the same program with the
 * same switches (in development: Electron with the app), not the file this one was opened with.
 */
function newInstance(): void {
  try {
    const args = process.argv.slice(1).filter((a) => !/\.(yddd|y3d|stl|step|stp)$/i.test(a));
    // (an AppImage: the AppImage itself — its program lives in a mount that goes when this copy quits)
    spawn(process.env.APPIMAGE ?? process.execPath, process.env.APPIMAGE ? [] : args, { detached: true, stdio: "ignore", env: process.env }).unref();
  } catch (e) {
    void dialog.showMessageBox({ type: "error", message: "A new YDDD window couldn't be started", detail: String(e) });
  }
}

function recoveryDir(): string {
  return process.env.YDDD_TEST ?? app.getPath("userData");
}

/**
 * The operations log: each command, panel preview / Apply, background job and AI call, begun and ended (with its
 * values and what it worked on) — so when YDDD stops or freezes, the last one begun and never ended is the cause.
 * oplog.txt beside the recovery files, kept under OPLOG_MAX (then moved to oplog.1.txt — the one before kept).
 */
const OPLOG_MAX = 256 * 1024;
const opLogFile = () => path.join(recoveryDir(), "oplog.txt");
function opLog(line: string): void {
  try {
    const file = opLogFile();
    try {
      if (statSync(file).size > OPLOG_MAX) renameSync(file, path.join(recoveryDir(), "oplog.1.txt"));
    } catch {
      /* (none yet) */
    }
    const d = new Date(), at = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, "0")}`;
    appendFileSync(file, `${at} [${process.pid}] ${line.replace(/\n/g, " ").slice(0, 2000)}\n`);
  } catch {
    /* (a log that can't be written mustn't stop the app) */
  }
}
/** Since the last window start (of this copy of YDDD, or one that's gone): the operation begun and never ended, if any. */
function opLogUnfinished(): string | null {
  let text: string;
  try {
    text = readFileSync(opLogFile(), "utf8");
  } catch {
    return null;
  }
  const lines = text.trimEnd().split("\n");
  const from = lines.map((l) => l.includes("--- window started")).lastIndexOf(true) + 1;
  const open = new Map<string, string>();
  let gone = "";
  for (const l of lines.slice(from)) {
    const m = / (begin|end) (#\d+)/.exec(l);
    if (m?.[1] === "begin") open.set(m[2], l);
    else if (m) open.delete(m[2]);
    else if (l.includes("window stopped") || l.includes("window not responding")) gone = l;
  }
  const last = [...open.values()].pop();
  if (!last) return gone ? gone.replace(/^.*?\] /, "") : null;
  return last.replace(/^.*? begin #\d+ /, "") + (gone ? ` (${gone.replace(/^.*?\] /, "")})` : "");
}

/**
 * Where this copy of YDDD autosaves its unsaved work: a file of its own (recovery-<process id>.yddd), so two or three
 * copies running at once don't overwrite each other's — after a crash each one's work is still there.
 */
function recoveryFile(): string {
  return path.join(recoveryDir(), `recovery-${process.pid}.yddd`);
}

/** Whether the copy of YDDD with this process id is still running (its recovery file is in use, not left over). */
function running(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM"; // (alive, someone else's)
  }
}

/**
 * Recovery files left by copies that are no longer running (crashed, killed), newest first — and the one-file
 * recovery.yddd of YDDD before 0.2.2. This copy's own file (its window restarted after a crash) comes first.
 */
async function leftoverRecoveries(): Promise<string[]> {
  const dir = recoveryDir();
  const names = await readdir(dir).catch(() => [] as string[]);
  const found: { file: string; at: number }[] = [];
  for (const n of names) {
    // (a write cut off by a crash: its half-written .tmp — never offered, just removed)
    const t = /^recovery(?:-(\d+))?\.yddd\.tmp$/.exec(n);
    if (t && !(t[1] && running(Number(t[1])))) await unlink(path.join(dir, n)).catch(() => {});
    const m = /^recovery(?:-(\d+))?\.yddd$/.exec(n);
    if (!m || (m[1] && Number(m[1]) !== process.pid && running(Number(m[1])))) continue;
    const file = path.join(dir, n);
    const at = file === recoveryFile() ? Infinity : (await stat(file).catch(() => null))?.mtimeMs;
    if (at !== undefined) found.push({ file, at });
  }
  return found.sort((a, b) => b.at - a.at).map((f) => f.file);
}

/**
 * Help → Clear Old Recovery Files…: the unsaved work left by copies of YDDD that crashed and was never recovered or
 * discarded — listed (model, when, size) and, if the user agrees, deleted. This window's own file (its unsaved work now)
 * and other running copies' are never touched.
 */
async function clearOldRecoveries(): Promise<void> {
  const files = (await leftoverRecoveries()).filter((f) => f !== recoveryFile());
  const parent = win ?? undefined;
  // (a test run: unattended — the first answer)
  const show = (o: Electron.MessageBoxOptions) => (process.env.YDDD_TEST ? Promise.resolve({ response: 0, checkboxChecked: false }) : parent ? dialog.showMessageBox(parent, o) : dialog.showMessageBox(o));
  if (!files.length) {
    await show({ type: "info", message: "No old recovery files", detail: "Nothing left over from a crash — the windows open now keep their own.", buttons: ["OK"] });
    return;
  }
  const rows: string[] = [];
  let bytes = 0;
  for (const f of files) {
    const size = (await stat(f).catch(() => null))?.size ?? 0;
    bytes += size;
    let what = path.basename(f);
    try {
      const rec = JSON.parse(await readFile(f, "utf8")) as { savedAt: number; filePath: string | null };
      what = `${rec.filePath ? path.basename(rec.filePath) : "an unsaved model"} — autosaved ${new Date(rec.savedAt).toLocaleString()}`;
    } catch {
      // (unreadable: by its file name)
    }
    rows.push(`• ${what} (${(size / 1048576).toFixed(1)} MB)`);
  }
  const res = await show({
    type: "question",
    message: `Delete ${files.length} old recovery file${files.length === 1 ? "" : "s"} (${(bytes / 1048576).toFixed(1)} MB)?`,
    detail: `Unsaved work left by YDDD windows that closed unexpectedly:\n${rows.slice(0, 12).join("\n")}${rows.length > 12 ? `\n… and ${rows.length - 12} more` : ""}\n\nThis can't be undone. (The work in the windows open now isn't touched.)`,
    buttons: ["Delete", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  });
  if (res.response !== 0) return;
  for (const f of files) await unlink(f).catch(() => {});
}

/** Delete this copy's recovery file — or `file`, a leftover the user discarded. */
async function clearRecovery(file?: string): Promise<void> {
  await unlink(file && (await leftoverRecoveries()).includes(file) ? file : recoveryFile()).catch(() => {});
}

/** Ask before closing a window with unsaved changes. */
async function onWindowClose(e: Electron.Event): Promise<void> {
  if (forceClose || !dirty || !win) return;
  e.preventDefault();
  const res = await dialog.showMessageBox(win, {
    type: "warning",
    buttons: ["Save", "Don't Save", "Cancel"],
    defaultId: 0,
    cancelId: 2,
    message: "Do you want to save changes before closing?",
    detail: "Your changes will be lost if you don't save them.",
  });
  if (res.response === 0) send("file.saveAndClose");
  else if (res.response === 1) {
    forceClose = true;
    win?.close();
  }
}

async function createWindow(): Promise<void> {
  forceClose = false;
  dirty = false;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#1e1f22",
    title: "YDDD",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // YDDD_STARTUP=1: the start-up timing (see boot() in the renderer) printed here, then quit once the background kernel is ready
  if (process.env.YDDD_STARTUP) {
    // (YDDD_STARTUP=$(date +%s%3N): from when the command was typed, Electron's own loading counted)
    const t0 = Number(process.env.YDDD_STARTUP);
    const started = t0 > 1e12 ? t0 : Date.now() - process.uptime() * 1000;
    const log = (what: string, at = Date.now()) => console.log(`[startup] ${what}: ${Math.round(at - started)} ms`);
    log("window created");
    win.webContents.once("did-start-loading", () => log("page asked for"));
    win.once("ready-to-show", () => log("first paint"));
    win.webContents.on("console-message", (details) => {
      const m = /^\[startup\] (.*) @(\d+)$/.exec((details as unknown as { message: string }).message);
      if (!m) return;
      log(m[1], Number(m[2]));
      if (m[1] === "background kernel ready") setTimeout(() => app.quit(), 500);
    });
  }
  win.on("close", (e) => void onWindowClose(e));
  win.on("closed", () => {
    win = null;
    // Closed on purpose (saved, or "Don't Save"): nothing to recover next time.
    if (!crashed) void clearRecovery();
  });
  // The drawing window died (e.g. the geometry kernel crashed): say so and restart it — the
  // restarted window offers the last autosave.
  // (frozen — a long cut — and back: logged, so a freeze shows in the operations log too)
  win.on("unresponsive", () => opLog("window not responding"));
  win.on("responsive", () => opLog("window responding again"));
  win.webContents.on("render-process-gone", (_e, details) => {
    if (details.reason === "clean-exit" || !win) return;
    opLog(`window stopped: ${details.reason}, exit code ${details.exitCode}`);
    crashed = true;
    // Reload after the "gone" event, not inside it: while the dead renderer is still being torn
    // down a reload can be dropped, leaving a dark window. If the page still isn't back, load it again.
    const restart = () => {
      crashed = false;
      dirty = false;
      setTimeout(() => {
        if (!win) return;
        let back = false;
        win.webContents.once("did-finish-load", () => (back = true));
        win.reload();
        setTimeout(() => {
          if (win && !back && !win.webContents.isLoading()) void (DEV_URL ? win.loadURL(DEV_URL) : win.loadURL("app://y3d/index.html"));
        }, 3000);
      }, 100);
    };
    if (process.env.YDDD_TEST) return restart(); // unattended
    void dialog
      .showMessageBox(win, {
        type: "error",
        message: "YDDD stopped working and will restart.",
        detail: `Reason: ${details.reason}. Your unsaved work up to the last autosave (a few seconds before) will be offered when it restarts.`,
        buttons: ["Restart"],
      })
      .then(restart);
  });
  // YDDD_STRESS=N: renderer populates the scene with N test solids on startup.
  // (the background kernel's thread count, for development — see kernel.ts initKernel)
  const params = new URLSearchParams();
  if (process.env.YDDD_STRESS) params.set("stress", process.env.YDDD_STRESS);
  if (process.env.YDDD_THREADS) params.set("threads", process.env.YDDD_THREADS);
  // YDDD_TIMING=1: each Apply's time, step by step, in a toast (development)
  if (process.env.YDDD_TIMING) params.set("timing", "1");
  // YDDD_MESH_FALLBACK=1: a failed exact Shell made as a mesh (off until the solid ops are trusted)
  if (process.env.YDDD_MESH_FALLBACK) params.set("meshFallback", "1");
  const q = params.size ? `?${params}` : "";
  if (DEV_URL) await win.loadURL(DEV_URL + q);
  // The page stays at app://y3d (the app's old name): its origin keys the saved settings (localStorage).
  else await win.loadURL("app://y3d/index.html" + q);
  if (process.env.YDDD_TEST) {
    // (local only, not in the repo: a variable path so the build doesn't need the file)
    const tests = "./test.js";
    const { runTests } = await import(tests);
    await runTests(win, process.env.YDDD_TEST);
  } else if (process.env.YDDD_BENCH) {
    const { runBench } = await import("./bench.js");
    await runBench(win);
  }
}

app.whenReady().then(async () => {
  // A test run starts clean (a leftover recovery file would stop it with the Recover question).
  if (process.env.YDDD_TEST) for (const f of await leftoverRecoveries()) await unlink(f).catch(() => {});
  registerAppProtocol();
  takeSettings();
  // (the background kernel's own process, one per window: see kernelHost.ts)
  registerKernelHost(DEV_URL ?? "app://y3d/");
  registerRustmesh();
  registerIpc();
  loadRecent();
  buildMenu();
  // (AI agents: the MCP server's way in — not in test / bench runs)
  if (!process.env.YDDD_TEST && !process.env.YDDD_BENCH) startAgentPort(() => win);
  await createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
