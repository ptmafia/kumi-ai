/**
 * 字体文件的元信息（上传时浏览器端解析、服务端再校验一次；设计 2026-11-19 §7「浏览器端解析家族名、字重、样式、字形数」）。
 * 照 Ptengine frontend-base fonts/fontFileParser.ts 的口径（家族名取 name 表 1 / 4、字重取 OS/2 usWeightClass、没有时按子族名猜、样式看子族名与 macStyle），
 * 但不引 opentype.js：只读 name / OS/2 / maxp / head 四张表，自己解析 sfnt（ttf / otf）与 WOFF 1（zlib 表用 fflate 解开）；
 * WOFF 2 由调用方先解成 sfnt（浏览器与服务端都用 woff2-encoder 的解压，见 decodeFont）。
 */
import { unzlibSync } from "fflate";

export type FontKind = "ttf" | "otf" | "woff" | "woff2";
export type FontMeta = { family: string; subfamily: string; fullName: string; weight: number; style: "normal" | "italic"; glyphs: number; kind: FontKind };

export const FONT_MAX_BYTES = 20 * 1024 * 1024;
export const FONT_MIME: Record<FontKind, string> = { ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" };
export const FONT_KIND_OF_MIME: Record<string, FontKind> = Object.fromEntries(Object.entries(FONT_MIME).map(([k, m]) => [m, k as FontKind]));
export const isFontMime = (mime: string | null | undefined) => !!mime && mime in FONT_KIND_OF_MIME;
export const FONT_ACCEPT = ".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2";

/** 按文件头认格式（不看扩展名）；不是字体 null */
export function sniffFont(b: Uint8Array): FontKind | null {
  if (b.length < 12) return null;
  const tag = String.fromCharCode(b[0]!, b[1]!, b[2]!, b[3]!);
  if (tag === "wOF2") return "woff2";
  if (tag === "wOFF") return "woff";
  if (tag === "OTTO") return "otf";
  if ((b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0) || tag === "true") return "ttf";
  return null;
}

const u16 = (v: DataView, o: number) => v.getUint16(o);
const u32 = (v: DataView, o: number) => v.getUint32(o);

/** 解开后的 sfnt 最大多少（防解压炸弹：WOFF 的表按 zlib 压、WOFF2 整体 brotli 压，小文件能解出几个 GB） */
export const SFNT_MAX_BYTES = 64 * 1024 * 1024;
/** WOFF 头部声明的表数上限（真实字体几十张表） */
const WOFF_TABLES_MAX = 256;

/**
 * WOFF2 解压前的检查（不分配内存，只读表目录）：头部 totalSfntSize ≤ 上限、totalCompressedSize ≤ 文件长度；
 * 再按规范逐项解析表目录（flags 低 6 位是已知表序号、63 时后跟 4 字节 tag；高 2 位是变换版本；origLength 是 UIntBase128；
 * glyf / loca 变换版本 0、其余表变换版本非 0 时后跟 transformLength），各表原始长度之和、解压流长度之和（有 transformLength 取它）
 * 都不能超过上限——头部可以填小，解压器按表目录分配内存，所以必须按表目录算。不合格抛错。
 */
export function checkWoff2(b: Uint8Array): void {
  if (b.length < 48) throw new Error("woff2 header too short");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const num = v.getUint16(12);
  const total = v.getUint32(16);
  const compressed = v.getUint32(20);
  if (!total || total > SFNT_MAX_BYTES) throw new Error("woff2 sfnt too large");
  if (!num || num > WOFF_TABLES_MAX) throw new Error("woff2 table directory out of range");
  if (compressed > b.length) throw new Error("woff2 compressed size out of range");
  let at = 48;
  const base128 = (): number => {
    let n = 0;
    for (let i = 0; i < 5; i++) {
      if (at >= b.length) throw new Error("woff2 table directory out of range");
      const byte = b[at++]!;
      if (i === 0 && byte === 0x80) throw new Error("woff2 bad UIntBase128");
      if (n > 0x1ffffff) throw new Error("woff2 bad UIntBase128");
      n = n * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return n;
    }
    throw new Error("woff2 bad UIntBase128");
  };
  let origSum = 0;
  let streamSum = 0;
  for (let i = 0; i < num; i++) {
    if (at >= b.length) throw new Error("woff2 table directory out of range");
    const flags = b[at++]!;
    const tagIndex = flags & 0x3f;
    const transform = flags >> 6;
    if (tagIndex === 63) {
      if (at + 4 > b.length) throw new Error("woff2 table directory out of range");
      at += 4;
    }
    const orig = base128();
    // 已知表序号：10 = glyf、11 = loca（规范 Table 1）
    const glyfLoca = tagIndex === 10 || tagIndex === 11;
    const hasTransform = glyfLoca ? transform === 0 : transform !== 0;
    const stream = hasTransform ? base128() : orig;
    origSum += orig;
    streamSum += stream;
    if (origSum > SFNT_MAX_BYTES || streamSum > SFNT_MAX_BYTES) throw new Error("woff2 sfnt too large");
  }
}

/** WOFF 1 → sfnt（表按 zlib 解开、重排目录）。先按目录校验：表数、偏移越界、各表解开大小之和 ≤ 头部 totalSfntSize 且 ≤ 64MB；每张表只解到声明的大小 */
export function woffToSfnt(b: Uint8Array): Uint8Array {
  if (b.length < 44) throw new Error("woff header too short");
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const flavor = u32(v, 4);
  const num = u16(v, 12);
  const total = u32(v, 16);
  if (!num || num > WOFF_TABLES_MAX || 44 + num * 20 > b.length) throw new Error("woff table directory out of range");
  if (!total || total > SFNT_MAX_BYTES) throw new Error("woff sfnt too large");
  let sum = 12 + num * 16;
  for (let i = 0; i < num; i++) {
    const o = 44 + i * 20;
    const off = u32(v, o + 4);
    const comp = u32(v, o + 8);
    const orig = u32(v, o + 12);
    if (off < 44 + num * 20 || off + comp > b.length || comp > orig) throw new Error("woff table out of range");
    sum += (orig + 3) & ~3;
    if (sum > total + 4 * num || sum > SFNT_MAX_BYTES) throw new Error("woff sfnt too large");
  }
  const tables: { tag: number; checksum: number; data: Uint8Array }[] = [];
  for (let i = 0; i < num; i++) {
    const o = 44 + i * 20;
    const tag = u32(v, o);
    const off = u32(v, o + 4);
    const comp = u32(v, o + 8);
    const orig = u32(v, o + 12);
    const checksum = u32(v, o + 16);
    const raw = b.subarray(off, off + comp);
    // 只解到声明的大小（多出来的直接截断，不会再分配）
    const data = comp < orig ? unzlibSync(raw, { out: new Uint8Array(orig) }) : raw;
    if (data.length !== orig) throw new Error("woff table size mismatch");
    tables.push({ tag, checksum, data });
  }
  let entrySelector = 0;
  while (1 << (entrySelector + 1) <= num) entrySelector++;
  const searchRange = (1 << entrySelector) * 16;
  let size = 12 + num * 16;
  for (const t of tables) size += (t.data.length + 3) & ~3;
  const out = new Uint8Array(size);
  const w = new DataView(out.buffer);
  w.setUint32(0, flavor);
  w.setUint16(4, num);
  w.setUint16(6, searchRange);
  w.setUint16(8, entrySelector);
  w.setUint16(10, num * 16 - searchRange);
  let off = 12 + num * 16;
  tables.forEach((t, i) => {
    const o = 12 + i * 16;
    w.setUint32(o, t.tag);
    w.setUint32(o + 4, t.checksum);
    w.setUint32(o + 8, off);
    w.setUint32(o + 12, t.data.length);
    out.set(t.data, off);
    off += (t.data.length + 3) & ~3;
  });
  return out;
}

function tableOf(v: DataView, name: string): { off: number; len: number } | null {
  const num = u16(v, 4);
  for (let i = 0; i < num; i++) {
    const o = 12 + i * 16;
    if (o + 16 > v.byteLength) return null;
    const tag = String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (tag === name) {
      const off = u32(v, o + 8);
      const len = u32(v, o + 12);
      return off + len <= v.byteLength ? { off, len } : null;
    }
  }
  return null;
}

function decodeName(bytes: Uint8Array, platform: number): string {
  if (platform === 0 || platform === 3) {
    let s = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    return s;
  }
  let s = "";
  for (const c of bytes) s += String.fromCharCode(c);
  return s;
}

/** name 表里某个 nameID：优先 Windows 英文（0x409）、其次 Windows 任意语言、Unicode、Mac */
function nameOf(v: DataView, t: { off: number; len: number }, id: number): string {
  const count = u16(v, t.off + 2);
  const strings = t.off + u16(v, t.off + 4);
  let best: { rank: number; text: string } | null = null;
  for (let i = 0; i < count; i++) {
    const o = t.off + 6 + i * 12;
    if (o + 12 > v.byteLength) break;
    const platform = u16(v, o);
    const lang = u16(v, o + 4);
    if (u16(v, o + 6) !== id) continue;
    const len = u16(v, o + 8);
    const off = strings + u16(v, o + 10);
    if (off + len > v.byteLength) continue;
    const rank = platform === 3 && lang === 0x409 ? 0 : platform === 3 ? 1 : platform === 0 ? 2 : 3;
    if (best && best.rank <= rank) continue;
    const text = decodeName(new Uint8Array(v.buffer, v.byteOffset + off, len), platform).replace(/\0/g, "").trim();
    if (text) best = { rank, text };
  }
  return best?.text ?? "";
}

function weightFromSubfamily(sub: string): number {
  const s = sub.toLowerCase().replace(/[\s_-]+/g, "");
  if (s.includes("thin") || s.includes("hairline")) return 100;
  if (s.includes("extralight") || s.includes("ultralight")) return 200;
  if (s.includes("light")) return 300;
  if (s.includes("medium")) return 500;
  if (s.includes("semibold") || s.includes("demibold")) return 600;
  if (s.includes("extrabold") || s.includes("ultrabold")) return 800;
  if (s.includes("black") || s.includes("heavy")) return 900;
  if (s.includes("bold")) return 700;
  return 400;
}

/** 解析 sfnt（ttf / otf）的元信息；不是合法字体时抛错 */
export function sfntMeta(sfnt: Uint8Array, kind: FontKind): FontMeta {
  const v = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const name = tableOf(v, "name");
  if (!name) throw new Error("no name table");
  const typo = nameOf(v, name, 16);
  const family = typo || nameOf(v, name, 1) || nameOf(v, name, 4);
  if (!family) throw new Error("no family name");
  const subfamily = nameOf(v, name, 17) || nameOf(v, name, 2);
  const fullName = nameOf(v, name, 4) || family;
  const os2 = tableOf(v, "OS/2");
  const wc = os2 && os2.len >= 6 ? u16(v, os2.off + 4) : 0;
  const weight = wc >= 100 && wc <= 900 ? Math.round(wc / 100) * 100 : weightFromSubfamily(subfamily);
  const head = tableOf(v, "head");
  const macItalic = head && head.len >= 46 ? (u16(v, head.off + 44) & 2) !== 0 : false;
  const fsItalic = os2 && os2.len >= 64 ? (u16(v, os2.off + 62) & 1) !== 0 : false;
  // i18n-ignore：结构 · 字体 name 表里的英文样式名（字体格式约定，与界面语言无关；没命中就按正体）
  const style = macItalic || fsItalic || /italic|oblique/i.test(subfamily) ? "italic" : "normal";
  const maxp = tableOf(v, "maxp");
  const glyphs = maxp && maxp.len >= 6 ? u16(v, maxp.off + 4) : 0;
  return { family, subfamily, fullName, weight, style, glyphs, kind };
}

/** 任意格式 → sfnt（woff2 交给 decompressWoff2） */
export async function toSfnt(bytes: Uint8Array, decompressWoff2: (b: Uint8Array) => Promise<Uint8Array>): Promise<{ kind: FontKind; sfnt: Uint8Array }> {
  const kind = sniffFont(bytes);
  if (!kind) throw new Error("not a font");
  if (kind === "woff") return { kind, sfnt: woffToSfnt(bytes) };
  if (kind === "woff2") {
    checkWoff2(bytes);
    const sfnt = await decompressWoff2(bytes);
    if (sfnt.byteLength > SFNT_MAX_BYTES) throw new Error("woff2 sfnt too large");
    return { kind, sfnt };
  }
  return { kind, sfnt: bytes };
}

/** 字体文件 → 元信息（不是字体、解析不了时抛错） */
export async function fontMeta(bytes: Uint8Array, decompressWoff2: (b: Uint8Array) => Promise<Uint8Array>): Promise<FontMeta> {
  const { kind, sfnt } = await toSfnt(bytes, decompressWoff2);
  return sfntMeta(sfnt, kind);
}

/** 家族名能不能写进字体声明（上游 UNSAFE：不能有引号、反斜杠、尖括号、花括号、分号、换行、注释符） */
// i18n-ignore：结构 · 上游字体声明不允许的字符
export const safeFamilyName = (s: string) => s.replace(/['"\\<>{};\n\r]|\/\*|\*\//g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
