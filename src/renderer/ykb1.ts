/**
 * YKB1 frames: the native kernel's messages (rustocc crates/kernel-host/src/frame.rs) — a JSON header plus binary blobs,
 * the same bytes from here through the app's hub to the kernel process and back. One implementation for the page's
 * kernel client (kernelClient.ts) and the Tauri build's background-job port and display meshes (apps/yddd-tauri
 * web/kernel-port.ts, web/display-mesh.ts).
 *
 *   "YKB1" | u32 header_len | u32 n_blobs | header (UTF-8 JSON) | pad to 4 | n × (u32 len | bytes | pad to 4)
 *
 * In the header a blob stands where its value would: `{"$b": k, "t": "s" | "u8" | "f32" | "u32"}` ("s": UTF-8 text —
 * BREP text isn't escaped into JSON). Little-endian; every blob starts 4-aligned, so a reply's f32 / u32 blobs (and a
 * YMS1 mesh) can be viewed in place.
 */

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();
/** Strings longer than this travel as a blob (BREP text), not inside the JSON. */
const BLOB_TEXT = 1024;

/** `header` as a frame: long strings, typed arrays and ArrayBuffers anywhere in it become blobs. */
export function encode(header: unknown): Uint8Array {
  const blobs: Uint8Array[] = [];
  const blob = (b: Uint8Array, t: string) => (blobs.push(b), { $b: blobs.length - 1, t });
  const json = JSON.stringify(header, (_k, v) => {
    if (typeof v === "string" && v.length > BLOB_TEXT) return blob(utf8.encode(v), "s");
    if (v instanceof Float32Array) return blob(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), "f32");
    if (v instanceof Uint32Array) return blob(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), "u32");
    if (v instanceof Uint8Array) return blob(v, "u8");
    if (v instanceof ArrayBuffer) return blob(new Uint8Array(v), "u8");
    return v;
  });
  const h = utf8.encode(json);
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let size = 12 + h.length + pad(h.length);
  for (const b of blobs) size += 4 + b.length + pad(b.length);
  const out = new Uint8Array(size), dv = new DataView(out.buffer);
  out.set(utf8.encode("YKB1"), 0);
  dv.setUint32(4, h.length, true);
  dv.setUint32(8, blobs.length, true);
  out.set(h, 12);
  let at = 12 + h.length + pad(h.length);
  for (const b of blobs) {
    dv.setUint32(at, b.length, true);
    out.set(b, at + 4);
    at += 4 + b.length + pad(b.length);
  }
  return out;
}

/**
 * A frame's header with its blobs in place. `plain`: f32 / u32 blobs as number[] and u8 blobs copied to their own
 * buffer (what the WASM worker's replies look like — the background-job port); else typed views on `buf`, no copy
 * (the doc kernel's meshes).
 */
export function decode<T = Record<string, unknown>>(buf: ArrayBuffer, plain = false): T {
  const dv = new DataView(buf), bytes = new Uint8Array(buf);
  if (buf.byteLength < 12 || fromUtf8.decode(bytes.subarray(0, 4)) !== "YKB1") throw new Error("the native kernel's reply isn't a YKB1 frame");
  const hl = dv.getUint32(4, true), n = dv.getUint32(8, true);
  const blobs: { at: number; len: number }[] = [];
  let at = (12 + hl + 3) & ~3;
  for (let i = 0; i < n; i++) {
    const len = dv.getUint32(at, true);
    blobs.push({ at: at + 4, len });
    at = (at + 4 + len + 3) & ~3;
  }
  return JSON.parse(fromUtf8.decode(bytes.subarray(12, 12 + hl)), (_k, v) => {
    if (!v || typeof v !== "object" || !("$b" in v)) return v;
    const b = blobs[v.$b as number];
    if (v.t === "s") return fromUtf8.decode(bytes.subarray(b.at, b.at + b.len));
    if (v.t === "f32") return plain ? Array.from(new Float32Array(buf, b.at, b.len / 4)) : new Float32Array(buf, b.at, b.len / 4);
    if (v.t === "u32") return plain ? Array.from(new Uint32Array(buf, b.at, b.len / 4)) : new Uint32Array(buf, b.at, b.len / 4);
    return plain ? bytes.slice(b.at, b.at + b.len) : bytes.subarray(b.at, b.at + b.len);
  }) as T;
}
