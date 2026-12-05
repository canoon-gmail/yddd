#!/usr/bin/env node
/**
 * YDDD MCP server (stdio): AI assistants build in the open YDDD window. YDDD must be running — it writes its agent
 * port to ~/.config/yddd-agent.json (src/main/agentPort.ts); the commands are src/renderer/agent.ts's.
 *   claude mcp add yddd -- node /path/to/yddd/scripts/yddd-mcp.mjs
 * Also a command line (testing, scripts):
 *   node scripts/yddd-mcp.mjs call <tool> '<json args>' [out.png]   (view: the picture saved to out.png)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const AGENT_FILE = join(homedir(), ".config", "yddd-agent.json");

async function call(tool, args) {
  let port, token;
  try {
    ({ port, token } = JSON.parse(readFileSync(AGENT_FILE, "utf8")));
  } catch {
    return { error: "YDDD isn't running (no ~/.config/yddd-agent.json) — open YDDD first" };
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ tool, args }) });
    return await res.json();
  } catch (e) {
    return { error: `YDDD didn't answer (${e.message}) — is it still open?` };
  }
}

const P2 = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
const V3 = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const PLANE = { description: '"xy" (normal +Z; u = X, v = Y), "xz" (normal −Y, seen from the front; u = X, v = Z), "yz" (normal +X; u = Y, v = Z), or { origin, normal, x }' };
const OUTLINE = {
  type: "array",
  description: "A start point [u, v], then items: a point [u, v] (a straight line to it), { arc: [via, to] } (an arc through via), or { curve: [p1, …, to] } (a smooth curve through the points). Closed outlines close themselves with a line.",
};
const SELECT = 'A name — faces: top, bottom, sides, "+x" "-x" "+y" "-y" "+z" "-z" (the outermost flat face facing that way), "facing +y" … (every face, curved too, turned within ~45° of that way — e.g. the outer face of a glass, to thicken); edges: top_rim, bottom_rim, vertical, holes, sharp — or "all", or ids (from scene with detail)';

const TOOLS = [
  {
    name: "scene",
    description: "List the objects in the open YDDD window (name, kind, bounding box, volume). With detail = an object's name: its faces and edges with ids, centres, normals.",
    inputSchema: { type: "object", properties: { detail: { type: "string" } } },
  },
  {
    name: "create",
    description: "Make a new object (mm, Z up, print bed at Z = 0; one undo step). type: box (center = bottom centre, size [w, d, h]), cylinder / cone (center = base centre, radius, topRadius, height, axis), sphere (center, radius), sketch (a flat outline on a plane; with extrude: a solid — symmetric: centred on the plane; with revolve: { origin [u, v], dir [u, v], angle }: a solid turned about an axis in the plane; else a flat face), path (an open or closed line — outline on a plane, or points3d [[x,y,z]…] with smooth — for sweep / loft / scrape); text (text, height = capital letter mm, depth, plane, at [u, v], align, font: \"\" Noto Sans or builtin:NotoSans-Bold, builtin:NotoSansThai-Regular, builtin:Pacifico-Regular, builtin:Lobster-Regular… — Thai works); print-tested macros: gridfinity_bin (width, depth in 42 mm squares, height in 7 mm units, columns, rows, lip, magnets, wall), gridfinity_baseplate (width, depth, or drawerWidth / drawerDepth mm to fill a drawer, magnets), bolt / nut / nut_trap (size M5…M24, length, thread, clearance 0.3), storage_box (size [w, d, h] outside, wall, bottom, radius) — all at center.",
    inputSchema: {
      type: "object",
      required: ["type"],
      properties: {
        type: { enum: ["box", "cylinder", "cone", "sphere", "sketch", "path", "text", "gridfinity_bin", "gridfinity_baseplate", "bolt", "nut", "nut_trap", "storage_box"] },
        name: { type: "string" }, center: V3, size: V3, radius: { type: "number" }, topRadius: { type: "number" }, height: { type: "number" }, axis: V3,
        plane: PLANE, offset: { type: "number", description: "move the plane along its normal" },
        outline: OUTLINE, holes: { type: "array", items: OUTLINE }, extrude: { type: "number" }, symmetric: { type: "boolean" },
        revolve: { type: "object", properties: { origin: P2, dir: P2, angle: { type: "number" } } },
        closed: { type: "boolean" }, text: { type: "string" }, depth: { type: "number" }, at: P2, align: { enum: ["left", "center", "right"] }, font: { type: "string" }, letterSpacing: { type: "number" },
        width: { type: "number" }, columns: { type: "number" }, rows: { type: "number" }, lip: { type: "boolean" }, magnets: { type: "boolean" }, wall: { type: "number" }, bottom: { type: "number" },
        drawerWidth: { type: "number" }, drawerDepth: { type: "number" }, length: { type: "number" }, thread: { type: "number" }, clearance: { type: "number" }, points3d: { type: "array", items: V3 }, smooth: { type: "boolean" },
      },
    },
  },
  {
    name: "edit",
    description: [
      "Change objects (one undo step each). op:",
      "fillet / chamfer {target, edges, radius};",
      "pushpull {target, face, distance} (a flat face object: extruded into a solid);",
      "union / subtract / intersect {target, tools[], keepTools} (tools are used up unless keepTools);",
      "move {target, by}; rotate {target, angle, axis, center}; scale {target, factor (number or [x,y,z]), center}; mirror {target, point, normal, copy=true, name};",
      "copy {target, by, name}; shell {target, open (faces left open), thickness};",
      "sweep {profile (face object), path, name}; loft {outlines[] (closed paths / face objects in order), smooth, name};",
      "scrape {blade (path), route (path), targets?} — the blade slid along the route without turning cuts each solid it passes right through, the larger piece kept (like a clay loop tool: block out, then scrape the curves);",
      "thicken {target, faces, thickness, side: out | in | both, name} — faces of a solid (e.g. a scraped curved face) or a face object made into a new solid shell;",
      "array {target, count (all, the original first), step [x,y,z]}; circular {target, count, center, axis, angle=360};",
      "offset {target, distance} — the whole solid grown (+) or shrunk (−) square to its surface: a fit's clearance, or glass grown 0.5 so it stands clear of a body (no flicker);",
      "emboss {target, face (a flat face object: create sketch without extrude, or trace) or plane + outline, mode: project (straight along direction — default: as seen from the side the face faces; it looks exactly like the outline from there: windows off a side view; side: near | both) or wrap (round the surface at true lengths: a logo on a cup; at, faces, rotate), height (0.6 above the surface; project: its back as far into it, wrap: sink 0.2 — so it joins cleanly), cut (a recess instead), join (union into the target; else new objects: glass you can colour), name, keepFace} — a panel on a curved surface, even thickness;",
      "split {target, point, normal} — cut in two by a plane (print in halves), the normal's side a new object;",
      "lid {target (an open box), over (slips over) or a lip inside, thickness, lipDepth, lipWall, clearance 0.2}; dividers {target (an open box), columns, rows, wall, topGap};",
      "delete {target or [targets]}; rename {target, name}; color {target or [targets], color: \"#rrggbb\"}.",
      SELECT,
    ].join(" "),
    inputSchema: {
      type: "object",
      required: ["op"],
      properties: {
        op: { enum: ["fillet", "chamfer", "pushpull", "union", "subtract", "intersect", "move", "rotate", "scale", "mirror", "copy", "shell", "sweep", "loft", "scrape", "thicken", "array", "circular", "offset", "emboss", "split", "lid", "dividers", "delete", "rename", "color"] },
        target: {}, tools: {}, keepTools: { type: "boolean" }, edges: {}, face: {}, faces: {}, open: {},
        color: { type: "string" }, radius: { type: "number" }, distance: { type: "number" }, thickness: { type: "number" }, side: { enum: ["out", "in", "both"] },
        by: V3, mode: { enum: ["project", "wrap"] }, height: { type: "number" }, cut: { type: "boolean" }, join: { type: "boolean" }, direction: V3, side: { enum: ["near", "both"] }, at: V3, rotate: { type: "number" }, keepFace: { type: "boolean" }, sink: { type: "number" }, plane: {}, outline: { type: "array" }, offset: { type: "number" },
        angle: { type: "number" }, axis: V3, center: V3, factor: {}, point: V3, normal: V3, copy: { type: "boolean" }, name: { type: "string" },
        profile: { type: "string" }, path: { type: "string" }, toPath: { type: "boolean" }, round: { type: "boolean" },
        outlines: { type: "array", items: { type: "string" } }, smooth: { type: "boolean" },
        blade: { type: "string" }, route: { type: "string" }, targets: {}, count: { type: "number" }, step: V3,
        over: { type: "boolean" }, lipDepth: { type: "number" }, lipWall: { type: "number" }, clearance: { type: "number" }, columns: { type: "number" }, rows: { type: "number" }, wall: { type: "number" }, topGap: { type: "number" },
      },
    },
  },
  {
    name: "view",
    description: "See the model: one picture from 4 sides (iso, front, right, top), each zoomed to fit. Look after every few steps and compare with what you want. focus: object name(s) to zoom on. reference: a straight-on photo / drawing laid half see-through over one view (front = looking +Y: X right, Z up; right = looking −X: Y right; top), scaled to the model's length and standing on its ground — compare outlines and fix what differs. crop [x, y, w, h] px: the part of a sheet of views to use; bounds [x0, y0, x1, y1] px in the crop: the thing's extent (default: found against the background); flip: it faces the other way; scale (mm per px) + anchor { px: [x, y] in the crop, at: [u, v] mm in the view } to place it as measured (while the model isn't whole).",
    inputSchema: { type: "object", properties: { views: { type: "array", items: { enum: ["iso", "front", "right", "top"] } }, focus: {}, size: { type: "number" },
      reference: { type: "object", required: ["file"], properties: { file: { type: "string" }, view: { enum: ["front", "right", "top"] }, crop: { type: "array", items: { type: "number" } }, bounds: { type: "array", items: { type: "number" } }, flip: { type: "boolean" }, opacity: { type: "number" }, scale: { type: "number" }, anchor: { type: "object", properties: { px: P2, at: P2 } } } } } },
  },
  {
    name: "export",
    description: "Save solids to a file: full path ending in .stl, .step or .3mf; objects (default: every solid).",
    inputSchema: { type: "object", required: ["file"], properties: { file: { type: "string" }, objects: {} } },
  },
  {
    name: "trace",
    description: "Turn the outline of the thing in a picture into a face or path in the model (Sketch → Scan's own steps) — measure from a photo instead of guessing. reference {file, crop [x, y, w, h], flip}; view: front (X right, Z up, at Y = depth) / right (Y right, Z up) / top; placed by scale (mm per px) + anchor {px: [x, y] in the crop, at: [u, v] mm}, or by length (the thing's size across in mm; its bottom middle at [0, 0]). mode: color (a photo: told from the backdrop by colour) or dark (ink darker than level, 0.5; fill: true for a LINE drawing — its outline filled in as a solid silhouette, gaps up to close px (3) shut). clean (px, default 3): thin bits like an antenna taken off. output: face (with extrude / symmetric: a solid), path (closed), top (just the upper edge, open, carried on extend mm straight out at both ends — ready as a Scrape blade; ends: middle (default: from the leftmost / rightmost points) or bottom (from each side's lowest point — a front view's whole outline down to the ground)). levels: the outline's spans across at these heights — compare with section on the model. Smooth curves (no wobble); tolerance (px, 1.2): more = fewer points, smoother (use 3–4 for a Scrape blade off a drawing).",
    inputSchema: { type: "object", required: ["reference"], properties: {
      reference: { type: "object", required: ["file"], properties: { file: { type: "string" }, crop: { type: "array", items: { type: "number" } }, flip: { type: "boolean" }, scale: { type: "number" }, anchor: { type: "object", properties: { px: P2, at: P2 } } } },
      view: { enum: ["front", "right", "top"] }, scale: { type: "number" }, anchor: { type: "object", properties: { px: P2, at: P2 } }, length: { type: "number" }, flip: { type: "boolean" },
      mode: { enum: ["color", "dark"] }, threshold: { type: "number" }, level: { type: "number" }, fill: { type: "boolean" }, close: { type: "number" }, clean: { type: "number" }, specks: { type: "number" }, tolerance: { type: "number" },
      output: { enum: ["face", "path", "top"] }, ends: { enum: ["middle", "bottom"] }, extend: { type: "number" }, extrude: { type: "number" }, symmetric: { type: "boolean" }, depth: { type: "number" },
      levels: { type: "array", items: { type: "number" } }, name: { type: "string" } } },
  },
  {
    name: "section",
    description: "Measure a cross-section of solids (Cut by guide's plane cut, nothing changed): the plane square to axis (x / y / z) at a value; returns per solid its area, extent across (u) and up (v) — x: u = Y, v = Z; y: u = X, v = Z; z: u = X, v = Y — and at each of levels (v values) the spans across: e.g. a car's width at several heights, a wall's thickness, whether a part fits.",
    inputSchema: { type: "object", required: ["axis", "at"], properties: { target: {}, axis: { enum: ["x", "y", "z"] }, at: { type: "number" }, levels: { type: "array", items: { type: "number" } } } },
  },
  {
    name: "batch",
    description: "Run many steps in one call as ONE undo step — a whole build. steps: [{tool, args}] with tool scene / create / edit / check / trace / section / export. If a step fails, everything is put back as before the batch and the failing step is named (fix it and send the batch again). vars: values the steps use — \"$w\" (the value), \"=$w/2+3\" (worked out), \"Wheel ${i}\" (in text). saveAs: a .json path to keep it as a recipe (steps with their variables) to run again with other values (recipe tool). Results: a line per step.",
    inputSchema: { type: "object", required: ["steps"], properties: { steps: { type: "array", items: { type: "object", required: ["tool"], properties: { tool: { type: "string" }, args: { type: "object" } } } }, vars: { type: "object" }, label: { type: "string" }, saveAs: { type: "string" } } },
  },
  {
    name: "recipe",
    description: "Run a recipe file saved by batch (saveAs): its steps, as one undo step, with its variables — or other values given in vars (e.g. a wider box, another size).",
    inputSchema: { type: "object", required: ["file"], properties: { file: { type: "string" }, vars: { type: "object" } } },
  },
  {
    name: "check",
    description: "Ready to print? Per solid: valid, one piece (else floating parts), sitting on the bed (lowest Z = 0), fits the bed (bed mm, default 256), and overhang area past 45° (needs support). together: true — the objects as ONE print (a model in parts): the bed under the lowest, a part floats if nothing joins it to the bed. Check before export.",
    inputSchema: { type: "object", properties: { objects: {}, bed: { type: "number" }, together: { type: "boolean" } } },
  },
  {
    name: "save",
    description: "Save the open model as a .yddd file (full path; default: where it was last saved).",
    inputSchema: { type: "object", properties: { file: { type: "string" } } },
  },
  {
    name: "open",
    description: "Open a .yddd model (full path). Refused if the open model has unsaved changes, unless discard is true.",
    inputSchema: { type: "object", required: ["file"], properties: { file: { type: "string" }, discard: { type: "boolean" } } },
  },
  {
    name: "quit",
    description: "Close YDDD (no save question). Refused while the model has unsaved changes — save first, or discard: true to throw them away.",
    inputSchema: { type: "object", properties: { discard: { type: "boolean" } } },
  },
  { name: "undo", description: "Undo the last change (any, the user's too).", inputSchema: { type: "object", properties: {} } },
];

async function toolResult(name, args) {
  const r = await call(name, args ?? {});
  if (r.error) return { content: [{ type: "text", text: r.error }], isError: true };
  if (r.png) {
    const { png, ...rest } = r;
    return { content: [{ type: "image", data: png, mimeType: "image/png" }, ...(Object.keys(rest).length ? [{ type: "text", text: JSON.stringify(rest) }] : [])] };
  }
  return { content: [{ type: "text", text: JSON.stringify(r) }] };
}

if (process.argv[2] === "call") {
  const [, , , tool, json, out] = process.argv;
  const r = await call(tool, json ? JSON.parse(json) : {});
  if (r.png) {
    writeFileSync(out ?? "/tmp/yddd-view.png", Buffer.from(r.png, "base64"));
    const { png: _, ...rest } = r;
    console.log(JSON.stringify({ saved: out ?? "/tmp/yddd-view.png", ...rest }));
  } else console.log(JSON.stringify(r, null, 1));
  process.exit(r.error ? 1 : 0);
}

// MCP over stdio: one JSON-RPC message per line
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications
  try {
    if (method === "initialize")
      send({ jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "yddd", version: "0.1.0" },
        instructions: "Build 3D-printable models in the user's open YDDD window. Units mm, Z up, bed at Z = 0. Block out with boxes / sketches, round with fillet, carve curves with scrape (+ thicken for shells). Call view often to check your work." } });
    else if (method === "tools/list") send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    else if (method === "tools/call") send({ jsonrpc: "2.0", id, result: await toolResult(params.name, params.arguments) });
    else if (method === "ping") send({ jsonrpc: "2.0", id, result: {} });
    else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
});
