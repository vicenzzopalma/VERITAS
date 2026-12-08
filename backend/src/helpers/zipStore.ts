import zlib from "zlib";
import { Writable } from "stream";

// ZIP mínimo sem compressão (STORE), escrito em sequência num stream.
// Mídias do WhatsApp já vêm comprimidas; o HTML é pequeno. Sem dependência
// nova no backend. Limite do formato clássico: 4 GB no total e 65535 arquivos
// (quem chama corta antes, ver SHARED_LINK_ZIP_MAX_BYTES).

let CRC_TABLE: Uint32Array | null = null;
const crcTable = (): Uint32Array => {
  if (CRC_TABLE) return CRC_TABLE;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  CRC_TABLE = t;
  return t;
};

export const crc32 = (buf: Buffer): number => {
  const native = (zlib as any).crc32;
  if (typeof native === "function") return native(buf) >>> 0;
  const t = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const dosDateTime = (d: Date): { time: number; date: number } => {
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  };
};

interface Entry {
  name: Buffer;
  crc: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

const write = (out: Writable, chunk: Buffer): Promise<void> =>
  new Promise((resolve, reject) => {
    if (out.destroyed) {
      reject(new Error("ZIP_STREAM_CLOSED"));
      return;
    }
    const ok = out.write(chunk, err => (err ? reject(err) : undefined));
    if (ok) resolve();
    else out.once("drain", () => resolve());
  });

export class ZipStoreWriter {
  private entries: Entry[] = [];

  private offset = 0;

  constructor(private out: Writable) {}

  get bytesWritten(): number {
    return this.offset;
  }

  async addFile(name: string, data: Buffer, mtime = new Date()): Promise<void> {
    const nameBuf = Buffer.from(name.replace(/\\/g, "/"), "utf8");
    const crc = crc32(data);
    const { time, date } = dosDateTime(mtime);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4); // versão
    h.writeUInt16LE(0x0800, 6); // nome em UTF-8
    h.writeUInt16LE(0, 8); // STORE
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(data.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26);
    h.writeUInt16LE(0, 28);
    this.entries.push({ name: nameBuf, crc, size: data.length, offset: this.offset, time, date });
    await write(this.out, h);
    await write(this.out, nameBuf);
    if (data.length) await write(this.out, data);
    this.offset += h.length + nameBuf.length + data.length;
  }

  async finish(): Promise<void> {
    const start = this.offset;
    let size = 0;
    for (const e of this.entries) {
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      c.writeUInt16LE(20, 6);
      c.writeUInt16LE(0x0800, 8);
      c.writeUInt16LE(0, 10);
      c.writeUInt16LE(e.time, 12);
      c.writeUInt16LE(e.date, 14);
      c.writeUInt32LE(e.crc, 16);
      c.writeUInt32LE(e.size, 20);
      c.writeUInt32LE(e.size, 24);
      c.writeUInt16LE(e.name.length, 28);
      c.writeUInt32LE(e.offset, 42);
      await write(this.out, c);
      await write(this.out, e.name);
      size += c.length + e.name.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(start, 16);
    await write(this.out, end);
    this.offset += size + end.length;
  }
}
