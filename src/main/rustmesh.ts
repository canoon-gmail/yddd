import { app, ipcMain } from "electron";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/**
 * rustmesh (~/rustmesh, the user's Rust mesh tools): Shell, Tube and exact booleans for mesh solids, on all cores but
 * two — the bottle's Shell in under a second where ours took minutes. Spawned per job: `rustmesh <mode>` (raw-shell,
 * raw-tube, raw-boolean), one binary request on stdin, one answer on stdout — encoded and read in the page
 * (renderer/rustmesh.ts); here only the bytes are passed on.
 */

const MODES = new Set(["raw-shell", "raw-tube", "raw-boolean"]);

/** The binary: $YDDD_RUSTMESH, else packed with the app (resources/rustmesh), else the checkout next to this one. */
export function rustmeshPath(): string | null {
  const exe = process.platform === "win32" ? "rustmesh.exe" : "rustmesh";
  const tries = [
    process.env.YDDD_RUSTMESH,
    app.isPackaged ? path.join(process.resourcesPath, "rustmesh", exe) : null,
    path.join(app.getAppPath(), "..", "rustmesh", "target", "release", exe),
  ];
  return tries.find((p): p is string => !!p && existsSync(p)) ?? null;
}

export function registerRustmesh(): void {
  ipcMain.handle("rustmesh-available", () => rustmeshPath() !== null);
  ipcMain.handle("rustmesh-run", (_e, mode: string, request: Uint8Array) => run(mode, request));
}

function run(mode: string, request: Uint8Array): Promise<Uint8Array> {
  if (!MODES.has(mode)) return Promise.reject(new Error(`rustmesh: no mode "${mode}"`));
  const bin = rustmeshPath();
  if (!bin) return Promise.reject(new Error("rustmesh isn't installed"));
  return new Promise((resolve, reject) => {
    // (all cores but two: the desktop stays usable — flat out on every core it froze)
    const threads = String(Math.max(1, os.cpus().length - 2));
    const child = spawn(bin, [mode], { env: { ...process.env, RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS ?? threads }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [], err: Buffer[] = [];
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      const b = Buffer.concat(out);
      if (b.length >= 12) return resolve(new Uint8Array(b.buffer, b.byteOffset, b.length));
      const tail = Buffer.concat(err).toString("utf8").trim().split("\n").slice(-3).join(" / ");
      reject(new Error(`rustmesh ${mode}: no answer${tail ? ` (${tail})` : ""}${code ? ` — exit ${code}` : ""}`));
    });
    child.stdin.on("error", () => {}); // (it may end early on a bad request: its answer says why)
    child.stdin.end(Buffer.from(request.buffer, request.byteOffset, request.byteLength));
  });
}
