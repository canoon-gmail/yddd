#!/usr/bin/env node
/**
 * YDDD MCP server (stdio): AI assistants build in the open YDDD window. YDDD writes its agent port to
 * ~/.config/yddd-agent.json (src/main/agentPort.ts); the commands are src/renderer/agent.ts's. If YDDD isn't running,
 * the first call starts it: $YDDD_LAUNCH (a shell command) if set, else the Rust build (yddd on PATH, or the release build
 * in ../rustocc beside this checkout), else this checkout's built app (electron .).
 *   claude mcp add yddd -- node /path/to/yddd/scripts/yddd-mcp.mjs
 * Also a command line (testing, scripts):
 *   node scripts/yddd-mcp.mjs call <tool> '<json args>' [out.png]   (view / look: the picture saved to out.png)
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const AGENT_FILE = join(homedir(), ".config", "yddd-agent.json");
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The running YDDD's port and token, or null (no file, or its process gone — a crash leaves the file behind). */
function agent() {
  try {
    const a = JSON.parse(readFileSync(AGENT_FILE, "utf8"));
    if (a.pid) process.kill(a.pid, 0);
    return a;
  } catch {
    return null;
  }
}

async function post(a, tool, args) {
  const res = await fetch(`http://127.0.0.1:${a.port}/`, { method: "POST", headers: { authorization: `Bearer ${a.token}`, "content-type": "application/json" }, body: JSON.stringify({ tool, args }) });
  return await res.json();
}

/** The Rust build (rustocc's Tauri app) to start: yddd on PATH, else ../rustocc's release build; null: none. */
function rustBuild() {
  const exe = process.platform === "win32" ? "yddd.exe" : "yddd";
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), join(REPO, "..", "rustocc", "apps", "yddd-tauri", "target", "release")];
  for (const d of dirs) {
    try {
      if (statSync(join(d, exe)).isFile()) return join(d, exe);
    } catch {
      /* (not there) */
    }
  }
  return null;
}

// (one start at a time: calls arriving while it starts wait for the same one)
let starting = null;
function launch() {
  starting ??= (async () => {
    let cmd, argv, opts = { detached: true, stdio: "ignore", env: process.env };
    const rust = process.env.YDDD_LAUNCH ? null : rustBuild();
    if (process.env.YDDD_LAUNCH) [cmd, argv, opts] = ["/bin/sh", ["-c", process.env.YDDD_LAUNCH], opts];
    else if (rust) [cmd, argv, opts] = [rust, [], opts];
    else {
      const electron = join(REPO, "node_modules", ".bin", process.platform === "win32" ? "electron.cmd" : "electron");
      if (!existsSync(join(REPO, "dist", "main", "main.js")) || !existsSync(electron)) throw new Error(`YDDD isn't running: no yddd (Rust build) found and ${REPO} has no built app (npm run build) — open YDDD, or set YDDD_LAUNCH`);
      [cmd, argv, opts] = [electron, ["."], { ...opts, cwd: REPO }];
    }
    spawn(cmd, argv, opts).unref();
    // (up to 90 s: the window, then the kernel loaded)
    for (let t = 0; t < 180; t++) {
      await sleep(500);
      const a = agent();
      if (!a) continue;
      try {
        const r = await post(a, "scene", {});
        if (!/still starting/.test(r.error ?? "")) return;
      } catch {
        /* (the port not open yet) */
      }
    }
    throw new Error("started YDDD, but it didn't answer within 90 s — is a window open?");
  })().finally(() => (starting = null));
  return starting;
}

// (the YDDD answered last: another one taking the agent port — a second window, a restart — is told to the agent; the
// command line keeps it in a file between its one-call runs)
const LAST_FILE = join(homedir(), ".config", "yddd-agent-last.json");
const CLI = process.argv[2] === "call";
let lastPid = null;
if (CLI)
  try {
    lastPid = JSON.parse(readFileSync(LAST_FILE, "utf8")).pid ?? null;
  } catch {
    /* (first run) */
  }

async function call(tool, args) {
  let notice;
  const told = (r) => (notice && r && typeof r === "object" ? { ...r, notice } : r);
  for (let tries = 0; ; tries++) {
    const a = agent();
    if (a) {
      try {
        const r = await post(a, tool, args);
        if (a.pid && lastPid && a.pid !== lastPid)
          notice = `a different YDDD answers now (pid ${lastPid} → ${a.pid}: another window took the agent port, or YDDD restarted) — its model isn't the one you were building in; check scene before going on`;
        if (a.pid && a.pid !== lastPid && CLI)
          try {
            writeFileSync(LAST_FILE, JSON.stringify({ pid: a.pid }));
          } catch {
            /* (no ~/.config) */
          }
        if (a.pid) lastPid = a.pid;
        if (!/still starting/.test(r.error ?? "") || tries > 120) return told(r);
        await sleep(500);
        continue;
      } catch (e) {
        if (tries) return { error: `YDDD didn't answer (${e.message}) — is it still open?` };
      }
    }
    if (tool === "quit") return { error: "YDDD isn't running" };
    try {
      await launch();
    } catch (e) {
      return { error: e.message };
    }
  }
}

// What a new agent should know (initialize's instructions: always seen; the guide tool: the longer one, on request)
const INSTRUCTIONS = "Build 3D-printable models in the user's open YDDD window. Units mm, Z up, print bed at Z = 0. Work in batches (one undo step; a failing step undoes the whole batch) and look with view after every few steps. Call the guide tool before a bigger job (topics: start, mechanical, freeform, from_picture, printing, troubles).";
const GUIDE = {
  start: `YDDD MCP — the basics
- Objects are named; give names when you create (create … name). Faces / edges by name (top, bottom, sides, "+x"…"-z", "facing +y", top_rim, bottom_rim, vertical, holes, sharp, all) or by id (scene with detail).
- Sketch outlines are 2D on a plane: "xy" (u = X, v = Y), "xz" (seen from the front: u = X, v = Z), "yz" (u = Y, v = Z), or { origin, normal, x }. Items: points (lines), { arc: [via, to] }, { curve: [p1, …, to] }, { circle: [cu, cv, r] }; holes: a list of outlines.
- batch: send a whole build as steps; vars make it a recipe ("$w", "=$w/2", "Box \${w}"); saveAs keeps it; recipe runs it again with other values.
- view returns one picture from 4 sides (or views: back, left, bottom too, or { turn, up } from any angle); focus to zoom; check before export.
- Restarting YDDD: save, then quit (quit refuses unsaved work unless discard). If YDDD isn't running, the next call starts it (≤ 90 s).`,
  mechanical: `Parts from a dimensioned drawing (brackets, boxes, mounts)
- Read the numbers; don't trace. Rounded corners: write the corner point as [u, v, r] (R8 → [0, 51.5, 8]); arcs by their radius: { arc: { to, r } } (R200 between two points; cw for the other way, large for the long way round) or by their centre: { arc: { center, to } } — lines tangent to a circle (a lug's R9 end, an arm from an end boss to a hub): { around: { center, r } } instead of working out tangent points — it goes round counter-clockwise: on an outline drawn clockwise (the lug's top point, around, its bottom point) give it cw: true, else the outline crosses itself (refused). Two bosses joined by a concave neck (a figure-8, a gear pump's seat): around, { fillet: r }, around, { fillet: r } — no tangent points worked out. A corner between a line and an arc (or two arcs): { fillet: r } between them ([u, v, r] rounds only between two straight lines).
- Curved adjusting slots: { arcSlot: { center, r, from, to, width } } as an outline (extrude it as a cutter, or a hole in holes); a raised rim round it: the same with the rim's width.
- Parts that stand on another (a rib, a rim, a boss on a plate): let them reach a little into it, not just touch face to face — a union of faces only touching, or of edges running exactly along each other, can come out invalid (refused, naming the part).
- Pockets with even walls (ribs, an I-section arm, a box's inside): create sketch from the solid's face with inset = the wall, extrude − into it (holes in the face grow by the wall too: bosses round them for free).
- Sizes the drawing doesn't give: look at the view (look with crop, then scale + origin from a dimensioned length) and read them off the mm grid; say which sizes were read, not given.
- One sketch per feature on its own plane, extruded (symmetric for a centred rib), then union. Holes: in the sketch (holes with { circle }) or afterwards with edit hole (through, depth, depth "wall" for one wall of a box, tip for a drill point, countersink, counterbore; face "+y" + at anywhere: moved onto the face). Threaded holes ("M18x2.5 ↧20"): thread "M18" — printed thread by default, fit insert / tap / clearance.
- Bolt circles ("4× Ø3 on Ø22"): edit hole at the centre with pattern { circle: { radius: 11, count: 4 } }.
- Compare the views with each other first (the same size measured in two views: a drawing's own mistake shows up, e.g. "54" drawn 65 deep), then lay the drawing over the model: view with reference { file, view, crop, bounds } — give bounds (the part's edges in the crop, px): a dimensioned drawing's dimension lines fill the crop and the outline isn't found by itself.
- Check every size with section (axis, at, levels → the spans across) against the drawing; holes with check holes: true (each Ø, axis, centre, and "4 × Ø3 along Y").
- Macros for common print parts: storage_box (+ lid, dividers), gridfinity_bin / baseplate, bolt / nut / nut_trap, text.
- Fillet / chamfer at the end; if not every edge rounds together it goes one by one and lists the failures.`,
  freeform: `Curved shapes (car bodies, toys, organic forms)
- Prefer Scrape over booleans: start from a box, then edit scrape with a blade path slid along a straight route — the side profile along Y, the cross-section along X, the plan corners along Z. Each scrape keeps the largest piece. Smooth curves through evenly spaced points (uneven spacing wobbles).
- OpenCascade booleans on bodies with many curved faces often fail or come back empty — avoid intersect / subtract of two complex solids. Simple prisms and cylinders cut from them are fine.
- Panels on curved surfaces (windows, logos, grooves): edit emboss — project (straight along a view: its shape matches the picture) or wrap (round the surface at true lengths), raised or cut, join or apart.
- Grooves round a body (a bottle's spirals and rings): emboss wrap cut — a flat strip drawn on plane "xz" (u = the distance round the surface, v = the height), wrapped at true lengths onto the surface at at = [x, y, z] (the strip's middle goes there), cut height deep. One strip per groove, one call each (save between). Reliable even on a body with many grooves.
  - A spiral (a drawing's helix table): unrolled, a helix is a straight line — u from 0 to radius × turns × 2π, v up its height; a lens-shaped strip along it (width 0 at the ends, full in the middle) makes a groove tapering to points, as such drawings show (even depth).
  - A ring all round (a wavy one: v = z0 − a·cos(n·u / r)): 4 strips, each a quarter round plus a little overlap, at 4 points 90° apart — one strip going (almost) all the way round is refused. Start each quarter where the wave repeats, so the same strip fits all four.
  - Draw strip edges as { curve: [...] } through ~25 points, not as long point lists: a 100-point outline made ~100 faces per strip (~450 per ring) and every later cut got heavier until YDDD crashed.
  - Scrape along a helix route (create path helix + a small level circle blade) cuts one or two grooves well (true round section, fading depth) — from about the third on a body OpenCascade's split fails ("not a valid solid", "nothing was cut"): use emboss wrap for more.
- A car / toy vehicle from a side view (~/cargreen.yddd): the side profile (hood, windshield, roof, rear deck — { curve }s) on "xz", extruded symmetric a little wider than the car; scrape along X with the cross-section (straight sides, the cabin leaning in, a rounded roof, rounded bottom edges); scrape along Z with the plan as a closed rounded rectangle (rounded corners); cylinders across subtracted for the wheel arches; wheels (a tire cylinder, its rims filleted, then a hub joined) and axles through the body, so wheels and body print as one; bumpers as filleted boxes reaching into the body; windows: emboss project, side both (both sides at once), raised 0.4 as separate glass panels; door lines: emboss project cut, a thin outline (0.4 wide) — colour each part. Windshield / rear window: emboss project from above (plane "xy", offset above the roof — it lands on the sloping glass). Lights, grille, plates on the front / back faces: plane { origin, normal: [-1, 0, 0], x: [0, -1, 0] } (front at −X; v = normal × x = up) or { normal: [1, 0, 0], x: [0, 1, 0] } at the back. Wheel wells: short cylinders cut in from each side (~12 deep), not one through — the body stays whole between them (~/carold.yddd). The underside riding on the wheels shows as overhang in check — expected (support it).
- Thin shells: thicken a face (faces "facing +y" picks curved ones). offset grows / shrinks a whole solid (a fit's clearance).
- Long builds with many cuts on one curved body: save after every few steps (a crash loses only what wasn't saved); cut a heavy body's light part alone — split it on a plane between the features, cut that half, union the halves again.`,
  from_picture: `Modelling from a picture
- view with reference lays a straight-on picture over the front / right / top view; give scale (mm per px) + anchor { px, at } once measured, or let it fit the model's length.
- A photo taken at an angle (a 3/4 view): view with reference.view { turn, up } — turn the view until the model sits like the photo, then compare the look (heightRatio near 1); sizes still from the straight-on views.
- trace turns the thing's outline into a face or path: mode color for photos (told from the backdrop), mode dark + fill for line drawings (gaps shut, filled in); clean 3–12 px takes thin bits off (antennas, mirrors); tolerance 3–4 for a smoother Scrape blade; output top gives the upper edge as a blade (ends bottom: a front view down to the ground).
- Measure, don't guess: trace … levels gives the picture's widths at heights; section … levels the model's — compare and fix the blade.
- Several views of one drawing usually share a scale: measure one length in px and use the same mm per px for all.
- look blows up a crop with a grid (px, or mm once scale + origin are given) — read positions from it instead of guessing from the whole sheet.
- trace mode color loses parts the colour of the backdrop: white / glassy windows on a white sheet left a car's cabin full of holes and its top edge useless; a blue car on a charcoal backdrop traced only 32 of its 50 mm tall. Then read the outline off a look grid (mm) and draw it — { curve } through the points — instead of tracing.
- Set the anchor from trace's own across / up (the thing's extent in mm), not by eye: a car's ground guessed 20 px off put everything 4 mm too high.
- view with reference needs a solid in the model to lay the picture over (paths alone: "nothing to compare with") — make the first solid, then compare.`,
  printing: `Before export
- check together: the parts as one print — floating parts (not joined to the rest or the bed), size against the bed, overhang past 45°.
- Parts must touch or overlap to print as one; a part buried inside another is flagged too.
- split cuts a model in halves on a plane (print each flat); export .stl / .3mf / .step.
- A hollow vessel (a bottle, a vase): the exact shell on a body with many curved faces (grooves) usually fails — make it a mesh (edit mesh, quality fine) and shell that (open top, thickness): the slicer's way in layers, clean inside, a part thinner than 2 walls (a thread) left solid; with one flat face (or a tube's two) open it runs in rustmesh — the grooved bottle in under a second. Or keep it solid and print in the slicer's vase mode (one outer wall).`,
  troubles: `When something fails
- "nothing is left" from a boolean: the tools covered it all, or they didn't overlap (or OpenCascade missed) — try scrape or split instead.
- Scrape refused: the blade must slide right through the solid; a blade with tiny jogs can twist — trace with a bigger tolerance.
- A sketch with holes must keep the holes inside the outline.
- "the result isn't a valid solid — X breaks it": X only touches the target face to face, or an edge runs exactly along one of the target's; make it overlap 0.1 mm or more (reach into the plate) and send the batch again.
- fillet edges "all" on a solid made of several joined (a tire with its hub unioned on) can come out invalid without an error — only check shows it. Fillet the simple part first, then union; check together before export.
- emboss project over a rounded corner or across a face's edge comes back in pieces ("Taillight", "Taillight 2", "Taillight 3", a sliver each): union the pieces first, then mirror / copy — and give copies names not taken already (a mirror named "Headlights 2" beside emboss's own "Headlights 2" became "Headlights 2 1"); check scene after embossing.
- Undo takes back one step (a whole batch is one step).
- A cut taking minutes, or YDDD's window crashing / restarting: the body has too many faces (check its count in scene) — save often; split it and cut the light half; draw strips with { curve } (see freeform). After a crash: open the saved file and go on.
- "Maximum call stack size exceeded" on union / check of big solids built up through a long session, or after it "operation does not support unaligned accesses": OpenCascade's memory is broken — save, restart YDDD (quit, then any call starts it), open the file and send the step again (the same parts read back from the file join fine).
- A face drawn with a hole (see-through) but check fine: only the screen's quick mesh — the export is whole.`,
};

const P2 = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
const VIEW_NAMES = ["iso", "front", "back", "right", "left", "top", "bottom"];
const TURNED = { type: "object", properties: { turn: { type: "number" }, up: { type: "number" } } };
const V3 = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const PLANE = { description: '"xy" (normal +Z; u = X, v = Y), "xz" (normal −Y, seen from the front; u = X, v = Z), "yz" (normal +X; u = Y, v = Z), or { origin, normal, x }' };
const OUTLINE = {
  description: "A start point [u, v], then items: a point [u, v] (a straight line to it) — [u, v, r]: that corner rounded r (between two straight lines; a closed outline's start too), { arc: [via, to] } (an arc through via) or { arc: { center: [cu, cv], to: [u, v] | angle: degrees, cw } } (round a centre from where the outline is, counter-clockwise in u, v unless cw), or { arc: { to: [u, v], r, cw, large } } (a drawing's R200 between two points, no centre worked out: the short way round unless large, counter-clockwise unless cw; an end within 0.02 of the circle counts as on it), or { curve: [p1, …, to] } (a smooth curve through the points), or { around: { center: [cu, cv], r, cw } } (on a tangent onto that circle, round it counter-clockwise unless cw (an outline drawn clockwise: cw: true, else it crosses itself), off on a tangent to the next item — a point or another around: a lug, an arm from an end boss to a hub, no tangent points worked out; { fillet: r } between two items — two arounds (from one onto the next round a circle touching both instead of their tangent: a figure-8's neck), or lines and arcs (the corner where they meet rounded, inside or out — a flat meeting an R35, a 15° edge meeting an arc; last in a closed outline or right after the start: the start corner) — no tangent points worked out; an outline may be only arounds). Closed outlines close themselves with a line. A whole circle: { circle: [cu, cv, r] } (e.g. a hole in holes). A curved slot: { arcSlot: { center: [cu, cv], r, from, to, width } } (round center on radius r from angle from to to — degrees from +u, counter-clockwise — width across, round ends; a whole outline or a hole; its rim: the same with a bigger width).",
};
const SELECT = 'A name — faces: top, bottom, sides, "+x" "-x" "+y" "-y" "+z" "-z" (the outermost flat face facing that way), "facing +y" … (every face, curved too, turned within ~45° of that way — e.g. the outer face of a glass, to thicken); edges: top_rim, bottom_rim, vertical, holes, sharp — or "all", or ids (from scene with detail) — or by place: { along: "x" | "y" | "z" } (the straight edges running that way), { near: [x, y, z] } or { near: [[x, y, z], …] } (for each point the edge — or face — nearest it, within 1 mm; a point along it, not at a corner where two meet), both (the nearest of the edges running that way); a list may mix ids and these. A drawing’s fillets without ids: edges { near: [a point on each edge] }';

const TOOLS = [
  {
    name: "scene",
    description: "List the objects in the open YDDD window (name, kind, bounding box, volume). With detail = an object's name: its faces and edges with ids, centres, normals. A mesh's coloredFaces: faces the user coloured in YDDD (\"/\" Colour faces) to point them out to you — by colour, each face's id (a mesh face id), centre, normal, area; ask what a colour means if they haven't said.",
    inputSchema: { type: "object", properties: { detail: { type: "string" } } },
  },
  {
    name: "create",
    description: "Make a new object (mm, Z up, print bed at Z = 0; one undo step). type: box (center = bottom centre, size [w, d, h]), cylinder / cone (center = base centre, radius, topRadius, height, axis), sphere (center, radius), sketch (a flat outline on a plane; with extrude: a solid — symmetric: centred on the plane; with revolve: { origin [u, v], dir [u, v], angle }: a solid turned about an axis in the plane; else a flat face; or from a flat face — from: a solid (+ face, default \"top\") or a face object, inset mm (its outline moved in, holes grown; − out; round: round corners), extrude along the face's outward normal (− into the solid: a pocket with even walls)), path (an open or closed line — outline on a plane, or points3d [[x,y,z]…] with smooth, or helix: { center, axis, rows: [[height, diameter, turns], …], start } — exact helix pieces between rows, a cone where the diameter changes (a drawing's \"Helix and Spiral\" table: [[0,85,0],[32.5,80,0.1],[65,80,0.2],[97.5,85,0.3]] — a groove fading out at both ends), turns negative: left-handed, start: degrees from +X — or { center, axis, diameter, pitch, height } for one plain helix — for sweep / loft / scrape); text (text, height = capital letter mm, depth, plane, at [u, v], align, font: \"\" Noto Sans or builtin:NotoSans-Bold, builtin:NotoSansThai-Regular, builtin:Pacifico-Regular, builtin:Lobster-Regular… — Thai works); print-tested macros: gridfinity_bin (width, depth in 42 mm squares, height in 7 mm units, columns, rows, lip, magnets, wall), gridfinity_baseplate (width, depth, or drawerWidth / drawerDepth mm to fill a drawer, magnets), bolt / nut / nut_trap (size M5…M24, length, thread, clearance 0.3), storage_box (size [w, d, h] outside, wall, bottom, radius) — all at center.",
    inputSchema: {
      type: "object",
      required: ["type"],
      properties: {
        type: { enum: ["box", "cylinder", "cone", "sphere", "sketch", "path", "text", "gridfinity_bin", "gridfinity_baseplate", "bolt", "nut", "nut_trap", "storage_box"] },
        name: { type: "string" }, center: V3, size: V3, radius: { type: "number" }, topRadius: { type: "number" }, height: { type: "number" }, axis: V3,
        plane: PLANE, offset: { type: "number", description: "move the plane along its normal" },
        outline: OUTLINE, holes: { type: "array", items: OUTLINE }, extrude: { type: "number" }, symmetric: { type: "boolean" },
        revolve: { type: "object", properties: { origin: P2, dir: P2, angle: { type: "number" } } },
        from: { description: "sketch from a flat face: a solid's name (+ face, default \"top\") or a face object — its outline moved in by inset" }, face: {}, inset: { type: "number", description: "mm in (− out); holes grow by it" }, round: { type: "boolean" },
        closed: { type: "boolean" }, text: { type: "string" }, depth: { type: "number" }, at: P2, align: { enum: ["left", "center", "right"] }, font: { type: "string" }, letterSpacing: { type: "number" },
        width: { type: "number" }, columns: { type: "number" }, rows: { type: "number" }, lip: { type: "boolean" }, magnets: { type: "boolean" }, wall: { type: "number" }, bottom: { type: "number" },
        drawerWidth: { type: "number" }, drawerDepth: { type: "number" }, length: { type: "number" }, thread: { type: "number" }, clearance: { type: "number" }, points3d: { type: "array", items: V3 }, smooth: { type: "boolean" },
        helix: { type: "object", description: "path: { center, axis, rows: [[height, diameter, turns], …], start } or { center, axis, diameter, pitch, height }" },
      },
    },
  },
  {
    name: "edit",
    description: [
      "Change objects (one undo step each). op:",
      "fillet / chamfer {target, edges, radius} (if they can't all be rounded together: one by one, the failed edges listed by their middle point);",
      "pushpull {target, face, distance} (a flat face object: extruded into a solid);",
      "union / subtract / intersect {target, tools[], keepTools} (tools are used up unless keepTools) — with a mesh among them: Manifold, solids meshed first, the result a mesh (pieces apart: one object each);",
      "move {target, by}; rotate {target, angle, axis, center}; scale {target, factor (number or [x,y,z]), center}; mirror {target, point, normal, copy=true, name} — solids, paths and meshes alike (a mesh keeps its faces; scaling a shelled mesh scales its walls too);",
      "copy {target, by, name}; shell {target, open (faces left open), thickness} — a mesh too: open top / +x … or face ids, none = a sealed hollow; made the slicer way, the inside clean in layers (layer mm, at most and by default thickness / 2);",
      "sweep {profile (face object), path, name}; loft {outlines[] (closed paths / face objects in order: a solid — or all open paths: a face through them, the skin from one curve to the next, to thicken or cut with), smooth, name};",
      "scrape {blade (path), route (path), targets?, removeBigger (the biggest piece taken away, the smaller kept)} — the blade slid along the route without turning cuts each solid it passes right through, the larger piece kept (like a clay loop tool: block out, then scrape the curves);",
      "thicken {target, faces, thickness, side: out | in | both, name} — faces of a solid (e.g. a scraped curved face) or a face object made into a new solid shell;",
      "array {target, count (all, the original first), step [x,y,z]}; circular {target, count (all, the original first), center, axis, angle=360 (evenly round; any other angle: the copies spread over it, both ends included — count 9, angle 180: every 22.5°, the last at 180°)};",
      "random {target (or [targets]: each copy one of them at random), on (a face object, or a solid + face, default \"top\"), count 20, smallest 50, biggest 150 (% of each object's size), align: on (standing on the face) | half | sunk, spin (true: each turned at random), overlap (false: kept apart), seed 1 (another seed: another layout), name (the group)} — Macro → Random: copies scattered on a flat face, inside its outline (out of its holes) — trees in a park, rocks, studs; fewer come back (with a note) when the face is full;",
      "hole {target, diameter, at: [x,y,z] or [[x,y,z], …] on the surface — with face: anywhere, moved onto the face, face (drill into a flat face — its middle if no at), direction (default: into the face, else down −Z), depth (default through; \"wall\": through the first wall only, not on across a pocket), tip (a blind hole's drill point: true = 118°), countersink {diameter, angle 90}, counterbore {diameter, depth}, pattern {circle: {radius, count, start}} (count holes evenly round the one at point / face middle — a bolt circle; start degrees from +X, or +Z for a level hole), thread \"M3\"… \"M24\" + fit: printed (a thread cut, M5…M24, clearance 0.3 — default) | tap (tap drill) | insert (heat-set insert's hole, M2…M8, its length + 1 deep unless depth) | clearance (the bolt passes through) — the diameter from the size};",
      "offset {target, distance} — the whole solid grown (+) or shrunk (−) square to its surface: a fit's clearance, or glass grown 0.5 so it stands clear of a body (no flicker);",
      "emboss {target, face (a flat face object: create sketch without extrude, or trace) or plane + outline, mode: project (straight along direction — default: as seen from the side the face faces; it looks exactly like the outline from there: windows off a side view; side: near | both) or wrap (round the surface at true lengths: a logo on a cup; at, faces, rotate), height (0.6 above the surface; project: its back as far into it, wrap: sink 0.2 — so it joins cleanly), cut (a recess instead), join (union into the target; else new objects: glass you can colour), name, keepFace} — a panel on a curved surface, even thickness;",
      "split {target, point, normal} — cut in two by a plane (print in halves), the normal's side a new object; or {target, face (a face object, curved too — e.g. a loft through open paths), name} — cut along the face (it must reach right through), the largest piece stays the target;",
      "lid {target (an open box), over (slips over) or a lip inside, thickness, lipDepth, lipWall, clearance 0.2}; dividers {target (an open box), columns, rows, wall, topGap};",
      "mesh {target or [targets], quality: draft | normal | fine (default)} — solids made mesh solids (as Convert to mesh: faces and edges kept; one way — curves keep that smoothness): for the mesh tools (shell the slicer way, fillet, booleans with Manifold) when the exact ones get stuck;",
      "smooth {target (a mesh), faces: [ids] (mesh face ids — e.g. the user's coloredFaces in scene), blend: [ids] (the faces it runs into, at their slope; default: the mesh's coloured faces not in faces, else the neighbours meeting it gently)} — a row of facets or a wrinkle made one smooth surface: walls (turned over 60°) stay sharp, other neighbours keep their border; each patch comes back one face;",
      "tip {target (a mesh), faces: [ids] meeting at the point (or point [x,y,z]), size (mm: how far round it the rounding reaches)} — a sharp point rounded smooth into the faces round it; shorter: how far the point came in;",
      "grow {target (a mesh), faces: [ids] (the floor of a gap — e.g. under an overhang), direction?} — the faces pushed out (straight up if it works, else the way meeting the solid soonest) until they meet the solid, the gap filled; refused if they face open air;",
      "delete {target or [targets]}; rename {target, name}; color {target or [targets], color: \"#rrggbb\"}.",
      SELECT,
    ].join(" "),
    inputSchema: {
      type: "object",
      required: ["op"],
      properties: {
        op: { enum: ["fillet", "chamfer", "pushpull", "union", "subtract", "intersect", "move", "rotate", "scale", "mirror", "copy", "shell", "sweep", "loft", "scrape", "thicken", "array", "circular", "random", "offset", "hole", "emboss", "split", "lid", "dividers", "mesh", "smooth", "grow", "tip", "delete", "rename", "color"] },
        quality: { enum: ["draft", "normal", "fine"] },
        target: {}, tools: {}, keepTools: { type: "boolean" }, edges: {}, face: {}, faces: {}, open: {}, blend: { type: "array", items: { type: "number" } },
        color: { type: "string" }, radius: { type: "number" }, distance: { type: "number" }, thickness: { type: "number" }, side: { enum: ["out", "in", "both"] },
        by: V3, diameter: { type: "number" }, depth: { description: 'mm, or "wall" (hole: the first wall only)' }, thread: { type: "string" }, fit: { enum: ["printed", "tap", "insert", "clearance"] }, tip: {}, countersink: { type: "object" }, counterbore: { type: "object" }, pattern: { type: "object", properties: { circle: { type: "object", properties: { radius: { type: "number" }, count: { type: "number" }, start: { type: "number" } } } } }, size: { type: "number" }, mode: { enum: ["project", "wrap"] }, height: { type: "number" }, cut: { type: "boolean" }, join: { type: "boolean" }, direction: V3, side: { enum: ["near", "both"] }, at: { description: "[x,y,z] or a list of them" }, rotate: { type: "number" }, keepFace: { type: "boolean" }, sink: { type: "number" }, plane: {}, outline: { type: "array" }, offset: { type: "number" },
        angle: { type: "number" }, axis: V3, center: V3, factor: {}, point: V3, normal: V3, copy: { type: "boolean" }, name: { type: "string" },
        profile: { type: "string" }, path: { type: "string" }, toPath: { type: "boolean" }, round: { type: "boolean" },
        outlines: { type: "array", items: { type: "string" } }, smooth: { type: "boolean" },
        blade: { type: "string" }, route: { type: "string" }, removeBigger: { type: "boolean" }, targets: {}, count: { type: "number" }, step: V3,
        on: { description: "random: the object to scatter on" }, smallest: { type: "number" }, biggest: { type: "number" }, align: { enum: ["on", "half", "sunk"] }, spin: { type: "boolean" }, overlap: { type: "boolean" }, seed: { type: "number" },
        over: { type: "boolean" }, lipDepth: { type: "number" }, lipWall: { type: "number" }, clearance: { type: "number" }, columns: { type: "number" }, rows: { type: "number" }, wall: { type: "number" }, topGap: { type: "number" },
      },
    },
  },
  {
    name: "view",
    description: "See the model: one picture from 4 sides (iso, front, right, top), each zoomed to fit. Look after every few steps and compare with what you want. views: any of iso, front, back, right, left, top, bottom (straight-on ones nearly orthographic: measure there), or { turn, up } degrees — a perspective view from any side (turn round Z from the front, + towards the right: 90 = the right side, 180 = the back; up above the ground, − from below) to match a photo taken at an angle. focus: object name(s) to zoom on. reference: a photo / drawing laid half see-through over one view (added if not in views) — a straight-on view (front = looking +Y: X right, Z up; back: X left; right = looking −X: Y right; left: Y left; top; bottom: Y down) scaled to the model's length and standing on its ground: compare outlines and fix what differs; or { turn, up }: fitted to the model's width on screen, bottom to bottom — compare the look (heightRatio), not sizes. crop [x, y, w, h] px: the part of a sheet of views to use; bounds [x0, y0, x1, y1] px in the crop: the thing's extent (default: found against the background); flip: it faces the other way; scale (mm per px) + anchor { px: [x, y] in the crop, at: [u, v] mm along the view's axes } to place it as measured (straight-on views, while the model isn't whole).",
    inputSchema: { type: "object", properties: { views: { type: "array", items: { anyOf: [{ enum: VIEW_NAMES }, TURNED] } }, focus: {}, size: { type: "number" },
      reference: { type: "object", required: ["file"], properties: { file: { type: "string" }, view: { anyOf: [{ enum: VIEW_NAMES.filter((v) => v !== "iso") }, TURNED] }, crop: { type: "array", items: { type: "number" } }, bounds: { type: "array", items: { type: "number" } }, flip: { type: "boolean" }, opacity: { type: "number" }, scale: { type: "number" }, anchor: { type: "object", properties: { px: P2, at: P2 } } } } } },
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
    name: "look",
    description: "Look closely at part of a picture (a drawing's view): crop blown up (size px, 1000) with a labelled grid — px of the picture, or mm with scale (mm per px) + origin [x, y] px (u right, v up from there; grid: mm between lines). Read positions of what the drawing doesn't dimension (a base's height, a hole's centre) instead of guessing; find a scale first from a dimensioned length.",
    inputSchema: { type: "object", required: ["reference"], properties: {
      reference: { type: "object", required: ["file"], properties: { file: { type: "string" }, crop: { type: "array", items: { type: "number" } } } },
      size: { type: "number" }, scale: { type: "number" }, origin: P2, grid: { type: "number" } } },
  },
  {
    name: "section",
    description: "Measure a cross-section of solids and meshes (Cut by guide's plane cut, nothing changed): the plane square to axis (x / y / z) at a value; returns per solid its area, extent across (u) and up (v) — x: u = Y, v = Z; y: u = X, v = Z; z: u = X, v = Y — and at each of levels (v values) the spans across: e.g. a car's width at several heights, a wall's thickness, whether a part fits.",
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
    description: "Ready to print? Per solid or mesh (a mesh: closed — no gaps — instead of valid; holes: solids only): valid, one piece (else the floating pieces, each with its size and centre — a sliver left between cuts: cut it out or join it), sitting on the bed (lowest Z = 0), fits the bed (bed mm, default 256) — ok when all of these hold; overhang area past 45° comes as a warning (prints with support, ok stays true). together: true — the objects as ONE print (a model in parts): the bed under the lowest, a part floats if nothing joins it to the bed. holes: true — every round hole (diameter, axis, centre, length; a counterbore with its hole: counterbore { diameter, depth }; one Ø on one axis with a gap between — ports facing across a chamber, a pin's bore through both cheeks — each piece listed, onAxis: how many) and a count by size (\"14 × Ø3.5 counterbore Ø6 × 1.5 along Z, 1 × Ø15 along Y (2 pieces on one axis)\") to tick off against a drawing. Check before export.",
    inputSchema: { type: "object", properties: { objects: {}, bed: { type: "number" }, together: { type: "boolean" }, holes: { type: "boolean" } } },
  },
  {
    name: "save",
    description: "Save the open model as a .yddd file (full path; default: where it was last saved — a new model needs file).",
    inputSchema: { type: "object", properties: { file: { type: "string" } } },
  },
  {
    name: "open",
    description: "Open a .yddd model (full path). Refused if the open model has unsaved changes, unless discard is true.",
    inputSchema: { type: "object", required: ["file"], properties: { file: { type: "string" }, discard: { type: "boolean" } } },
  },
  {
    name: "new",
    description: "Start a new, empty model (File → New) before building something else — not in the last one's file: save afterwards needs a file. Refused while the model has unsaved changes — save first, or discard: true.",
    inputSchema: { type: "object", properties: { discard: { type: "boolean" } } },
  },
  {
    name: "quit",
    description: "Close YDDD (no save question). Refused while the model has unsaved changes — save first, or discard: true to throw them away.",
    inputSchema: { type: "object", properties: { discard: { type: "boolean" } } },
  },
  {
    name: "guide",
    description: "How to model well with these tools — read before a bigger job. topic: start, mechanical, freeform, from_picture, printing, troubles (or all).",
    inputSchema: { type: "object", properties: { topic: { enum: ["start", "mechanical", "freeform", "from_picture", "printing", "troubles", "all"] } } },
  },
  { name: "undo", description: "Undo the last change (any, the user's too).", inputSchema: { type: "object", properties: {} } },
];

async function toolResult(name, args) {
  // (the guide is the server's own text: no YDDD needed)
  if (name === "guide") {
    const t = args?.topic ?? "start";
    return { content: [{ type: "text", text: t === "all" ? Object.values(GUIDE).join("\n\n") : GUIDE[t] ?? `topics: ${Object.keys(GUIDE).join(", ")}, all` }] };
  }
  const r = await call(name, args ?? {});
  if (r.error) return { content: [{ type: "text", text: r.notice ? `${r.error}\n(${r.notice})` : r.error }], isError: true };
  if (r.png) {
    const { png, ...rest } = r;
    return { content: [{ type: "image", data: png, mimeType: "image/png" }, ...(Object.keys(rest).length ? [{ type: "text", text: JSON.stringify(rest) }] : [])] };
  }
  return { content: [{ type: "text", text: JSON.stringify(r) }] };
}

if (process.argv[2] === "call") {
  const [, , , tool, json, out] = process.argv;
  if (tool === "guide") {
    console.log((await toolResult("guide", json ? JSON.parse(json) : {})).content[0].text);
    process.exit(0);
  }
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
        instructions: INSTRUCTIONS } });
    else if (method === "tools/list") send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    else if (method === "tools/call") send({ jsonrpc: "2.0", id, result: await toolResult(params.name, params.arguments) });
    else if (method === "ping") send({ jsonrpc: "2.0", id, result: {} });
    else send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
});
