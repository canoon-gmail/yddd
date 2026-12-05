/**
 * The agent port: AI agents (the MCP server, scripts/yddd-mcp.mjs) send commands to the open window over HTTP on
 * 127.0.0.1 — POST { tool, args } with the token as a Bearer header → window.ydddAgent.call (renderer/agent.ts).
 * The port and token are written to ~/.config/yddd-agent.json (only the user can read it) while YDDD runs.
 */
import type { BrowserWindow } from "electron";
import { randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import * as os from "node:os";
import * as path from "node:path";

export const AGENT_FILE = path.join(os.homedir(), ".config", "yddd-agent.json");

export function startAgentPort(window: () => BrowserWindow | null): void {
  const token = randomBytes(24).toString("hex");
  const server = createServer((req, res) => {
    const reply = (status: number, body: object) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method !== "POST" || req.headers.authorization !== `Bearer ${token}`) return reply(403, { error: "forbidden" });
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (raw += c));
    req.on("end", async () => {
      const win = window();
      if (!win || win.isDestroyed()) return reply(503, { error: "YDDD has no window open" });
      try {
        const body = JSON.parse(raw) as { tool: string; args?: Record<string, unknown> };
        // (view's reference picture: read here — the page can't read files — and handed on as a data URL)
        const ref = body.args?.reference as { file?: string; data?: string } | undefined;
        if (ref?.file) {
          const ext = path.extname(ref.file).toLowerCase().slice(1);
          const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
          try {
            ref.data = `data:${mime};base64,${(await readFile(ref.file)).toString("base64")}`;
          } catch {
            return reply(200, { error: `reference: can't read ${ref.file}` });
          }
        }
        const js = `window.ydddAgent ? window.ydddAgent.call(${JSON.stringify({ tool: body.tool, args: body.args ?? {} })}) : { error: "YDDD is still starting — try again in a moment" }`;
        reply(200, await win.webContents.executeJavaScript(js, true));
      } catch (e) {
        reply(200, { error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    if (!addr || typeof addr === "string") return;
    try {
      writeFileSync(AGENT_FILE, JSON.stringify({ port: addr.port, token, pid: process.pid }), { mode: 0o600 });
    } catch {
      /* (no ~/.config: no agent port) */
    }
  });
  process.on("exit", () => {
    try {
      unlinkSync(AGENT_FILE);
    } catch {
      /* (already gone) */
    }
  });
}
