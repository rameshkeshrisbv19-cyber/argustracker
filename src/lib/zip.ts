/**
 * Minimal STORE-only ZIP writer — pure browser APIs, zero dependencies.
 *
 * Used to bundle every camera's recording into a SINGLE download ("download
 * the recordings of all cameras at once").
 *
 * Deliberately uses ZIP method 0 (store / no compression): the entries are
 * already-compressed video (VP8/VP9/H.264), so deflating them would burn a lot
 * of main-thread CPU for essentially 0% size gain — and this app's main thread
 * is already the scarce resource.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export type ZipEntry = { name: string; data: Uint8Array };

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value & 0xffff, true);
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Exact-size ArrayBuffer for `new Blob(...)` — avoids buffer-view variance pitfalls. */
function part(view: Uint8Array): ArrayBuffer {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
}

/** MS-DOS packed time/date required by both the local and central ZIP headers. */
function dosStamp(when: Date): { time: number; date: number } {
  return {
    time:
      ((when.getHours() & 0x1f) << 11) |
      ((when.getMinutes() & 0x3f) << 5) |
      (Math.floor(when.getSeconds() / 2) & 0x1f),
    date:
      (((when.getFullYear() - 1980) & 0x7f) << 9) |
      (((when.getMonth() + 1) & 0x0f) << 5) |
      (when.getDate() & 0x1f),
  };
}

/** Make every entry name unique so no file overwrites another inside the archive. */
export function uniqueNames(entries: ZipEntry[]): ZipEntry[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const count = seen.get(entry.name) ?? 0;
    seen.set(entry.name, count + 1);
    if (count === 0) return entry;
    const dot = entry.name.lastIndexOf(".");
    if (dot <= 0) return { ...entry, name: `${entry.name} (${count + 1})` };
    return {
      ...entry,
      name: `${entry.name.slice(0, dot)} (${count + 1})${entry.name.slice(dot)}`,
    };
  });
}

export function makeZip(entries: ZipEntry[]): Blob {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  const { time, date } = dosStamp(new Date());
  let offset = 0;

  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name.slice(0, 200));
    const crc = crc32(entry.data);
    const size = entry.data.length;

    // Local file header (PK\x03\x04) immediately followed by the raw data.
    const local = join([
      u32(0x04034b50),
      u16(20), // version needed
      u16(0), // flags
      u16(0), // method 0 = store
      u16(time),
      u16(date),
      u32(crc),
      u32(size), // compressed size
      u32(size), // uncompressed size
      u16(name.length),
      u16(0), // extra length
      name,
    ]);
    locals.push(local, entry.data);

    // Central directory entry (PK\x01\x02).
    centrals.push(
      join([
        u32(0x02014b50),
        u16(20), // version made by
        u16(20), // version needed
        u16(0), // flags
        u16(0), // method 0 = store
        u16(time),
        u16(date),
        u32(crc),
        u32(size),
        u32(size),
        u16(name.length),
        u16(0), // extra
        u16(0), // comment
        u16(0), // disk number start
        u16(0), // internal attrs
        u32(0), // external attrs
        u32(offset), // relative offset of local header
        name,
      ]),
    );

    offset += local.length + size;
  }

  const central = join(centrals);

  // End of central directory (PK\x05\x06).
  const end = join([
    u32(0x06054b50),
    u16(0), // disk number
    u16(0), // disk with central dir
    u16(entries.length),
    u16(entries.length),
    u32(central.length),
    u32(offset),
    u16(0), // comment length
  ]);

  return new Blob([part(join(locals)), part(central), part(end)], {
    type: "application/zip",
  });
}
