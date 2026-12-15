/**
 * File → Open's own window (the Tauri build — window.yddd.listDir…; without it the system's file dialog): a folder's
 * models — .yddd, STEP, STL — each with its picture. A .yddd's is saved in it (main.ts modelText, near the start: only
 * the file's first bytes are read); else one kept in the preview cache (src/commands.rs preview_*), made when a STEP /
 * STL is picked here or a .yddd without one is opened (main.ts keepPreviewOf). A click shows the file's picture large,
 * a double click / Enter opens it (a folder: goes in).
 */

export type OpenKind = "yddd" | "step" | "stl";
export interface OpenChoice {
  path: string;
  kind: OpenKind;
}
export interface OpenDialogDeps {
  /** The folder it starts in (null: the last one opened from, else the home folder). */
  startDir: string | null;
  /** A STEP / STL file's picture made (a JPEG data URL; null: it can't be). */
  makePicture(kind: "step" | "stl", data: Uint8Array): Promise<string | null>;
}

type Entry = { name: string; dir: boolean; size: number; mtime: number };

/** The type of model a file is, by its name (null: not one). */
export function kindOf(name: string): OpenKind | null {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return ext === "yddd" || ext === "y3d" ? "yddd" : ext === "step" || ext === "stp" ? "step" : ext === "stl" ? "stl" : null;
}

/** Whether this build has what the Open window needs (else File → Open asks the system's dialog). */
export const openDialogAvailable = (): boolean => !!(window.yddd?.listDir && window.yddd.readFileHead && window.yddd.readFileBytes);

/** A data URL's bytes. */
export function dataUrlBytes(url: string): Uint8Array {
  const b = atob(url.slice(url.indexOf(",") + 1)), out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

const LAST_DIR = "yddd.openDir";
/** How much of a .yddd is read for its picture (a 256 px JPEG is ~15–30 KB as base64). */
const HEAD_BYTES = 128 * 1024;
/** Past these sizes a STEP / STL gets no picture made (reading it would take long). */
const PICTURE_MAX = { step: 150e6, stl: 400e6 };
const FILTERS: { label: string; kinds: OpenKind[] }[] = [
  { label: "All models (.yddd .step .stp .stl)", kinds: ["yddd", "step", "stl"] },
  { label: "YDDD models (.yddd)", kinds: ["yddd"] },
  { label: "STEP (.step .stp)", kinds: ["step"] },
  { label: "STL (.stl)", kinds: ["stl"] },
];

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const sizeText = (n: number) => (n < 1e3 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(0)} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
const dateText = (ms: number) => new Date(ms).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const join = (dir: string, name: string) => (dir.endsWith("/") || dir.endsWith("\\") ? dir + name : `${dir}${dir.includes("\\") && !dir.includes("/") ? "\\" : "/"}${name}`);

/** Pictures found this session: path + time → URL (null: none). */
const pictures = new Map<string, string | null>();

/** A file's picture as it is: saved in it (a .yddd) or kept in the cache. */
async function pictureOf(path: string, kind: OpenKind, mtime: number): Promise<string | null> {
  const key = `${path}\0${mtime}`;
  if (pictures.has(key)) return pictures.get(key)!;
  let url: string | null = null;
  if (kind === "yddd") {
    const head = await window.yddd.readFileHead!(path, HEAD_BYTES);
    const text = head ? new TextDecoder().decode(head) : "";
    const at = text.slice(0, 400).indexOf('"preview":"data:image/');
    const end = at < 0 ? -1 : text.indexOf('"', at + 11);
    if (end > 0) url = text.slice(at + 11, end);
  }
  if (!url) {
    const kept = await window.yddd.previewGet?.(path);
    if (kept?.length) url = URL.createObjectURL(new Blob([kept as Uint8Array<ArrayBuffer>], { type: "image/jpeg" }));
  }
  pictures.set(key, url);
  return url;
}

/** The Open window: resolves to the file picked (null: cancelled). */
export function openDialog(deps: OpenDialogDeps): Promise<OpenChoice | null> {
  return new Promise((done) => {
    const overlay = document.createElement("div");
    overlay.id = "open-dlg";
    overlay.innerHTML = `
      <div class="od-box" role="dialog" aria-label="Open">
        <div class="od-top">
          <button type="button" class="btn" data-act="up" title="Up a folder (Backspace)">↑</button>
          <button type="button" class="btn" data-act="home" title="Home folder">⌂</button>
          <input class="od-path" spellcheck="false" title="Folder — type one and press Enter">
          <select class="od-sort" title="Order"><option value="name">Name</option><option value="date">Newest first</option></select>
        </div>
        <div class="od-main">
          <div class="od-list" tabindex="0"></div>
          <div class="od-side">
            <div class="od-pic"></div>
            <div class="od-info"></div>
          </div>
        </div>
        <div class="od-bottom">
          <select class="od-filter">${FILTERS.map((f, i) => `<option value="${i}">${esc(f.label)}</option>`).join("")}</select>
          <span class="od-gap"></span>
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          <button type="button" class="btn primary" data-act="open" disabled>Open</button>
        </div>
      </div>`;
    const q = <T extends HTMLElement>(s: string) => overlay.querySelector<T>(s)!;
    const list = q<HTMLDivElement>(".od-list"), pathInput = q<HTMLInputElement>(".od-path"), pic = q<HTMLDivElement>(".od-pic"), info = q<HTMLDivElement>(".od-info");
    const filterSel = q<HTMLSelectElement>(".od-filter"), sortSel = q<HTMLSelectElement>(".od-sort"), openBtn = q<HTMLButtonElement>("[data-act=open]");
    sortSel.value = localStorage.getItem("yddd.openSort") === "date" ? "date" : "name";

    let dir = "", parent: string | null = null, home: string | null = null, entries: Entry[] = [], shown: Entry[] = [], sel = -1, closed = false;
    const rows: HTMLElement[] = [];

    const close = (choice: OpenChoice | null) => {
      if (closed) return;
      closed = true;
      observer.disconnect();
      overlay.remove();
      if (choice) localStorage.setItem(LAST_DIR, dir);
      done(choice);
    };

    // Thumbnails: read as their rows scroll into view, one at a time.
    const waiting: { row: HTMLElement; e: Entry }[] = [];
    let reading = false;
    const readThumbs = async () => {
      if (reading) return;
      reading = true;
      while (waiting.length && !closed) {
        const { row, e } = waiting.shift()!;
        if (!row.isConnected) continue;
        const url = await pictureOf(join(dir, e.name), kindOf(e.name)!, e.mtime).catch(() => null);
        if (url) setThumb(row, url);
      }
      reading = false;
    };
    const setThumb = (row: HTMLElement, url: string) => {
      const t = row.querySelector<HTMLElement>(".od-thumb")!;
      t.textContent = "";
      t.style.backgroundImage = `url("${url}")`;
    };
    const observer = new IntersectionObserver((seen) => {
      for (const s of seen) {
        if (!s.isIntersecting) continue;
        observer.unobserve(s.target);
        const i = rows.indexOf(s.target as HTMLElement);
        if (i >= 0 && !shown[i].dir) waiting.push({ row: rows[i], e: shown[i] });
      }
      void readThumbs();
    }, { root: list });

    const show = () => {
      const kinds = FILTERS[+filterSel.value].kinds;
      const byDate = sortSel.value === "date";
      shown = entries
        .filter((e) => e.dir || (kindOf(e.name) && kinds.includes(kindOf(e.name)!)))
        .sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : byDate && !a.dir ? b.mtime - a.mtime : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })));
      observer.disconnect();
      waiting.length = 0;
      list.textContent = "";
      rows.length = 0;
      for (const e of shown) {
        const row = document.createElement("div");
        row.className = "od-row" + (e.dir ? " dir" : "");
        const kind = e.dir ? null : kindOf(e.name);
        row.innerHTML = `<span class="od-thumb">${e.dir ? "📁" : kind!.toUpperCase()}</span><span class="od-name">${esc(e.name)}</span><span class="od-meta">${e.dir ? "" : `${sizeText(e.size)} · ${dateText(e.mtime)}`}</span>`;
        list.appendChild(row);
        rows.push(row);
        if (!e.dir) observer.observe(row);
      }
      if (!shown.length) list.innerHTML = `<div class="od-empty">No folders or models here</div>`;
      select(-1);
    };

    const go = async (to: string): Promise<boolean> => {
      const r = await window.yddd.listDir!(to);
      if (closed) return true;
      if (!r) {
        pathInput.value = dir;
        info.textContent = `Can't open the folder ${to}`;
        return false;
      }
      ({ dir, parent, home } = r);
      entries = r.entries;
      pathInput.value = dir;
      show();
      list.focus();
      return true;
    };

    // The picked file's picture, large — made if it has none (a STEP / STL: once, then kept); one made at a time.
    let making: Promise<void> | null = null, wantMake: Entry | null = null;
    const select = (i: number) => {
      if (sel >= 0) rows[sel]?.classList.remove("sel");
      sel = i;
      const e = shown[i];
      openBtn.disabled = !e || e.dir;
      pic.style.backgroundImage = "";
      pic.textContent = "";
      if (!e) return void (info.textContent = "");
      rows[i].classList.add("sel");
      rows[i].scrollIntoView({ block: "nearest" });
      if (e.dir) return void (info.innerHTML = `<b>${esc(e.name)}</b><br>Folder`);
      const kind = kindOf(e.name)!;
      info.innerHTML = `<b>${esc(e.name)}</b><br>${kind === "yddd" ? "YDDD model" : kind.toUpperCase()} · ${sizeText(e.size)}<br>${dateText(e.mtime)}`;
      pic.textContent = "…";
      void pictureOf(join(dir, e.name), kind, e.mtime).then((url) => {
        if (closed || shown[sel] !== e) return;
        if (url) {
          pic.textContent = "";
          pic.style.backgroundImage = `url("${url}")`;
          setThumb(rows[sel], url);
        } else if (kind === "yddd") pic.textContent = "No preview — saved before previews (opening it once keeps one)";
        else if (e.size > PICTURE_MAX[kind]) pic.textContent = "No preview — too big to read quickly";
        else {
          pic.textContent = "Making a preview…";
          wantMake = e;
          void makeNext();
        }
      });
    };
    const makeNext = async () => {
      if (making) return;
      while (wantMake && !closed) {
        const e = wantMake, kind = kindOf(e.name) as "step" | "stl", path = join(dir, e.name);
        wantMake = null;
        making = (async () => {
          let url: string | null = null;
          try {
            const data = await window.yddd.readFileBytes!(path);
            url = data ? await deps.makePicture(kind, data) : null;
          } catch {
            url = null;
          }
          if (url) void window.yddd.previewPut?.(path, dataUrlBytes(url));
          pictures.set(`${path}\0${e.mtime}`, url);
          if (closed) return;
          const i = shown.indexOf(e);
          if (url && i >= 0) setThumb(rows[i], url);
          if (shown[sel] === e) {
            pic.textContent = url ? "" : "No preview — the file couldn't be read";
            pic.style.backgroundImage = url ? `url("${url}")` : "";
          }
        })();
        await making;
        making = null;
      }
    };

    const activate = () => {
      const e = shown[sel];
      if (!e) return;
      if (e.dir) return void go(join(dir, e.name));
      close({ path: join(dir, e.name), kind: kindOf(e.name)! });
    };

    list.addEventListener("click", (ev) => {
      const i = rows.indexOf((ev.target as HTMLElement).closest(".od-row") as HTMLElement);
      if (i >= 0) select(i);
    });
    list.addEventListener("dblclick", (ev) => {
      const i = rows.indexOf((ev.target as HTMLElement).closest(".od-row") as HTMLElement);
      if (i >= 0) {
        select(i);
        activate();
      }
    });
    overlay.addEventListener("keydown", (ev) => {
      ev.stopPropagation(); // (not the app's keys)
      if (ev.key === "Escape") return close(null);
      if (ev.target === pathInput || ev.target instanceof HTMLSelectElement) {
        if (ev.key === "Enter" && ev.target === pathInput) void go(pathInput.value.trim());
        return;
      }
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        if (shown.length) select(Math.max(0, Math.min(shown.length - 1, sel + (ev.key === "ArrowDown" ? 1 : -1))));
      } else if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault();
        if (shown.length) select(ev.key === "Home" ? 0 : shown.length - 1);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        activate();
      } else if (ev.key === "Backspace") {
        ev.preventDefault();
        if (parent) void go(parent);
      } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        // (a letter: the next entry starting with it)
        const k = ev.key.toLowerCase(), n = shown.length;
        for (let d = 1; d <= n; d++) {
          const i = (sel + d + n) % n;
          if (shown[i].name.toLowerCase().startsWith(k)) return select(i);
        }
      }
    });
    overlay.addEventListener("mousedown", (ev) => ev.target === overlay && close(null));
    q("[data-act=up]").addEventListener("click", () => parent && void go(parent));
    q("[data-act=home]").addEventListener("click", () => void go(home ?? ""));
    q("[data-act=cancel]").addEventListener("click", () => close(null));
    openBtn.addEventListener("click", activate);
    filterSel.addEventListener("change", show);
    sortSel.addEventListener("change", () => {
      localStorage.setItem("yddd.openSort", sortSel.value);
      show();
    });

    document.body.appendChild(overlay);
    const start = deps.startDir ?? localStorage.getItem(LAST_DIR) ?? "";
    // (a folder gone since: the home folder)
    void go(start).then((ok) => ok || go(""));
  });
}
