/**
 * The operations log (main.ts opLog: oplog.txt beside the recovery files, size-limited): each command, panel preview /
 * Apply, background job and AI call, begun — written and waited for, so it's on disk before the work — and ended (ok
 * with its time, or its error). When YDDD stops or freezes, the last one begun and never ended is the cause; the next
 * start says which (see lastUnfinished).
 */

let seq = 0;
/** The operations begun and not ended yet, by id: their names (see openOps). */
const open = new Map<number, string>();

/** A value written short: numbers rounded, long text / lists cut. */
function short(v: unknown): string {
  try {
    const s = JSON.stringify(v, (_k, x) => (typeof x === "number" ? Math.round(x * 1000) / 1000 : typeof x === "string" && x.length > 200 ? `${x.slice(0, 200)}…` : x));
    return s.length > 800 ? `${s.slice(0, 800)}…` : s;
  } catch {
    return String(v);
  }
}

const log = (line: string, wait = false) => {
  try {
    window.yddd?.opLog?.(line, wait);
  } catch {
    /* (no log: never stops the work) */
  }
};

/** An operation begun (`what`: its name; `values`, `on`: its numbers and what it works on); its end goes to opEnd. */
export function opBegin(what: string, values?: unknown, on?: string): { id: number; t0: number } {
  const id = ++seq;
  open.set(id, what);
  log(`begin #${id} ${what}${values !== undefined && !(typeof values === "object" && values && !Object.keys(values).length) ? ` ${short(values)}` : ""}${on ? ` on ${on}` : ""}`, true);
  return { id, t0: performance.now() };
}

/** The operation's end: ok, or the error it threw / the result it gave instead. */
export function opEnd(b: { id: number; t0: number }, error?: unknown): void {
  const ms = Math.round(performance.now() - b.t0);
  open.delete(b.id);
  log(`end #${b.id} ${error === undefined ? "ok" : `error: ${error instanceof Error ? error.message : short(error)}`.slice(0, 300)} ${ms} ms`);
}

/** The operations under way now (begun, not ended), oldest first — what a note (opNote) happened during. */
export const openOps = (): string[] => [...open.values()];

/** A line of its own in the log (not an operation: something that happened — e.g. the WASM kernel used, main.ts). */
export function opNote(line: string): void {
  log(line);
}

/** Run `work` logged as an operation (a thrown error logged, then thrown on). */
export function logged<T>(what: string, values: unknown, on: string | undefined, work: () => T): T {
  const b = opBegin(what, values, on);
  try {
    const r = work();
    if (r instanceof Promise) {
      return r.then(
        (x) => (opEnd(b), x),
        (e) => {
          opEnd(b, e);
          throw e;
        },
      ) as T;
    }
    opEnd(b);
    return r;
  } catch (e) {
    opEnd(b, e);
    throw e;
  }
}

/** What was running when YDDD last stopped and never finished — once (asked at start), or null. */
export function lastUnfinished(): string | null {
  try {
    return window.yddd?.opLogUnfinished?.() ?? null;
  } catch {
    return null;
  }
}
