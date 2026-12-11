/**
 * The agent port: AI agents (the MCP server, scripts/yddd-mcp.mjs) send commands to the open window over HTTP on
 * 127.0.0.1 — POST { tool, args } with the token as a Bearer header → window.ydddAgent.call (renderer/agent.ts).
 * The port and token are written to ~/.config/yddd-agent.json (only the user can read it) while YDDD runs.
 */
import type { BrowserWindow } from "electron";
import { randomBytes } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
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
        // (files the page can't read, read here: a recipe's text; every reference picture — view's, trace's, a batch
        // step's — handed on as a data URL)
        if (body.tool === "recipe" && body.args && typeof body.args.file === "string") {
          try {
            body.args.data = await readFile(body.args.file, "utf8");
          } catch {
            return reply(200, { error: `recipe: can't read ${body.args.file}` });
          }
        }
        const refs: { file?: string; data?: string }[] = [];
        const find = (o: unknown): void => {
          if (Array.isArray(o)) return o.forEach(find);
          if (!o || typeof o !== "object") return;
          for (const [k, v] of Object.entries(o)) {
            if (k === "reference" && v && typeof v === "object" && typeof (v as { file?: unknown }).file === "string") refs.push(v as { file: string });
            else find(v);
          }
        };
        find(body.args);
        // (a recipe's own steps' pictures too: filled in, the recipe handed on with them)
        let recipe: unknown = null;
        if (typeof body.args?.data === "string" && body.tool === "recipe") {
          try {
            recipe = JSON.parse(body.args.data);
            find(recipe);
          } catch {
            /* (not JSON: the page says so) */
          }
        }
        for (const ref of refs) {
          const ext = path.extname(ref.file!).toLowerCase().slice(1);
          const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "webp" ? "image/webp" : "image/png";
          try {
            ref.data = `data:${mime};base64,${(await readFile(ref.file!)).toString("base64")}`;
          } catch {
            return reply(200, { error: `reference: can't read ${ref.file}` });
          }
        }
        if (recipe && body.args) body.args.data = JSON.stringify(recipe);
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
    // (the newest YDDD takes the port, as before — said out loud when another is still running: agents talking to that
    // one come here from now on; yddd-mcp.mjs tells them too)
    try {
      const before = (JSON.parse(readFileSync(AGENT_FILE, "utf8")) as { pid?: number }).pid;
      if (before && before !== process.pid) {
        process.kill(before, 0);
        console.warn(`agent port: taken over from the YDDD still running as pid ${before} — AI agents talk to this window now`);
      }
    } catch {
      /* (no file, or its YDDD gone) */
    }
    try {
      writeFileSync(AGENT_FILE, JSON.stringify({ port: addr.port, token, pid: process.pid }), { mode: 0o600 });
    } catch {
      /* (no ~/.config: no agent port) */
    }
  });
  // (only if it's still ours: a second YDDD started since writes its own, which this one closing mustn't take away)
  process.on("exit", () => {
    try {
      if ((JSON.parse(readFileSync(AGENT_FILE, "utf8")) as { pid?: number }).pid === process.pid) unlinkSync(AGENT_FILE);
    } catch {
      /* (already gone) */
    }
  });
}
