// 应用设置里上传的图标（docs/APPS.md「应用设置 → 图标」）：只收 PNG / JPEG / WebP。
// 不信任声明的类型：按文件头识别格式，与声明不一致就拒绝；SVG（能带脚本）、GIF、HTML 等一律拒绝。
// 服务端没有图片解码库，做的是「重新封装」：逐块解析文件结构，只留解码需要的块（去掉 EXIF / XMP / ICC / 注释等元数据与
// 任何附加数据），结构不完整、校验不对、尺寸超范围的直接拒绝。浏览器在上传前已把原图缩放重绘成 256×256（src/features/apps/iconUpload.ts）。
import { crc32 } from "node:zlib";
import { fail } from "../../store";
import { APP_ICON_UPLOAD_MAX_BYTES } from "../../../shared/app-icon-custom.ts";

const MIN_SIDE = 16;
const MAX_SIDE = 1024;

type Sanitized = { mime: "image/png" | "image/jpeg" | "image/webp"; bytes: Buffer; width: number; height: number };

const bad = (): never => fail(400, "图片文件已损坏或不是支持的格式（只支持 PNG、JPEG、WebP）");

function checkSide(w: number, h: number) {
  if (!(w >= MIN_SIDE && h >= MIN_SIDE)) fail(400, "图片太小了，至少要 {min}×{min} 像素", { min: MIN_SIDE });
  if (w > MAX_SIDE || h > MAX_SIDE) fail(400, "图片尺寸太大了，最多 {max}×{max} 像素", { max: MAX_SIDE });
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG 只留解码要用的块：头、调色板、透明度、色彩空间提示（不含 ICC 配置）、图像数据、结束 */
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "gAMA", "sRGB", "IDAT", "IEND"]);

function sanitizePng(b: Buffer): Sanitized {
  let p = 8;
  const out: Buffer[] = [PNG_SIG];
  let width = 0;
  let height = 0;
  let sawEnd = false;
  let first = true;
  while (p + 12 <= b.length) {
    const len = b.readUInt32BE(p);
    const type = b.toString("latin1", p + 4, p + 8);
    if (!/^[A-Za-z]{4}$/.test(type) || p + 12 + len > b.length) bad();
    const body = b.subarray(p + 8, p + 8 + len);
    if (crc32(b.subarray(p + 4, p + 8 + len)) >>> 0 !== b.readUInt32BE(p + 8 + len)) bad();
    if (first && type !== "IHDR") bad();
    first = false;
    // 动画 PNG：不当图标
    if (type === "acTL" || type === "fcTL" || type === "fdAT") fail(400, "不支持动图，请换一张静态图片");
    if (type === "IHDR") {
      if (len !== 13) bad();
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
    }
    // 关键块（首字母大写）不认识就拒绝；辅助块只留名单里的
    if (PNG_KEEP.has(type)) out.push(b.subarray(p, p + 12 + len));
    else if (type[0] === type[0].toUpperCase()) bad();
    p += 12 + len;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd || !width) bad();
  checkSide(width, height);
  return { mime: "image/png", bytes: Buffer.concat(out), width, height };
}

/** JPEG：逐段解析到图像数据开始（SOS），去掉 APP1–APP15（EXIF / XMP / ICC……）与注释，保留 JFIF 头；要以 EOI 结束 */
function sanitizeJpeg(b: Buffer): Sanitized {
  if (b[0] !== 0xff || b[1] !== 0xd8) bad();
  const out: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let p = 2;
  let width = 0;
  let height = 0;
  for (;;) {
    if (p + 4 > b.length || b[p] !== 0xff) bad();
    const marker = b[p + 1];
    if (marker === 0xff) {
      p += 1;
      continue;
    }
    const len = b.readUInt16BE(p + 2);
    if (len < 2 || p + 2 + len > b.length) bad();
    const seg = b.subarray(p, p + 2 + len);
    // SOF0–SOF15（除了 DHT C4、JPG C8、DAC CC）：读尺寸
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (len < 7) bad();
      height = b.readUInt16BE(p + 5);
      width = b.readUInt16BE(p + 7);
    }
    const isApp = marker >= 0xe1 && marker <= 0xef;
    const isComment = marker === 0xfe;
    if (!isApp && !isComment) out.push(seg);
    p += 2 + len;
    if (marker === 0xda) break;
  }
  // 扫描数据到 EOI 为止，之后的附加数据丢掉
  const eoi = b.lastIndexOf(Buffer.from([0xff, 0xd9]));
  if (eoi < p) bad();
  out.push(b.subarray(p, eoi + 2));
  if (!width) bad();
  checkSide(width, height);
  return { mime: "image/jpeg", bytes: Buffer.concat(out), width, height };
}

/** WebP：RIFF 容器逐块解析，只留 VP8 / VP8L / ALPH（与 VP8X 头）；动图拒绝；VP8X 里 ICC / EXIF / XMP 的标志位清掉 */
function sanitizeWebp(b: Buffer): Sanitized {
  if (b.length < 20 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WEBP") bad();
  const riffLen = b.readUInt32LE(4);
  if (riffLen + 8 > b.length || riffLen < 12) bad();
  const end = riffLen + 8;
  let p = 12;
  const chunks: Buffer[] = [];
  let width = 0;
  let height = 0;
  let hasImage = false;
  while (p + 8 <= end) {
    const type = b.toString("latin1", p, p + 4);
    const len = b.readUInt32LE(p + 4);
    const padded = len + (len & 1);
    if (p + 8 + len > end) bad();
    const body = b.subarray(p + 8, p + 8 + len);
    if (type === "ANIM" || type === "ANMF") fail(400, "不支持动图，请换一张静态图片");
    if (type === "VP8X") {
      if (len < 10) bad();
      if (body[0] & 0x02) fail(400, "不支持动图，请换一张静态图片");
      const vp8x = Buffer.from(b.subarray(p, p + 8 + padded));
      // 只留 alpha 标志（0x10）
      vp8x[8] = body[0] & 0x10;
      width = 1 + body.readUIntLE(4, 3);
      height = 1 + body.readUIntLE(7, 3);
      chunks.push(vp8x);
    } else if (type === "VP8 ") {
      if (len < 10 || body[3] !== 0x9d || body[4] !== 0x01 || body[5] !== 0x2a) bad();
      if (!width) {
        width = body.readUInt16LE(6) & 0x3fff;
        height = body.readUInt16LE(8) & 0x3fff;
      }
      hasImage = true;
      chunks.push(b.subarray(p, p + 8 + padded));
    } else if (type === "VP8L") {
      if (len < 5 || body[0] !== 0x2f) bad();
      if (!width) {
        const bits = body.readUInt32LE(1);
        width = (bits & 0x3fff) + 1;
        height = ((bits >> 14) & 0x3fff) + 1;
      }
      hasImage = true;
      chunks.push(b.subarray(p, p + 8 + padded));
    } else if (type === "ALPH") chunks.push(b.subarray(p, p + 8 + padded));
    p += 8 + padded;
  }
  if (!hasImage) bad();
  checkSide(width, height);
  const body = Buffer.concat([Buffer.from("WEBP", "latin1"), ...chunks]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(body.length, 4);
  return { mime: "image/webp", bytes: Buffer.concat([head, body]), width, height };
}

/** 上传的图标（data URL）→ 清洗后的 data URL。声明的类型与文件头不一致、格式不支持、太大、结构不对都拒绝 */
export function sanitizeIconImage(dataUrl: string): string {
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!m) fail(400, "图片要以 data URL（base64）上传");
  const declared = m![1].toLowerCase();
  if (declared.includes("svg")) fail(400, "不支持 SVG 图片（它可以带脚本），请换成 PNG、JPEG 或 WebP");
  const bytes = Buffer.from(m![2], "base64");
  if (bytes.byteLength > APP_ICON_UPLOAD_MAX_BYTES) fail(400, "图片太大了：缩放后要小于 {kb} KB", { kb: Math.floor(APP_ICON_UPLOAD_MAX_BYTES / 1000) });
  let r: Sanitized;
  if (bytes.subarray(0, 8).equals(PNG_SIG)) r = sanitizePng(bytes);
  else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) r = sanitizeJpeg(bytes);
  else if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") r = sanitizeWebp(bytes);
  else {
    const head = bytes.toString("latin1", 0, 256).trimStart().toLowerCase();
    if (head.startsWith("<svg") || head.startsWith("<?xml")) fail(400, "不支持 SVG 图片（它可以带脚本），请换成 PNG、JPEG 或 WebP");
    fail(400, "只支持 PNG、JPEG、WebP 图片");
  }
  if (r!.mime !== (declared === "image/jpg" ? "image/jpeg" : declared)) fail(400, "图片的实际格式与声明的类型不一致");
  return `data:${r!.mime};base64,${r!.bytes.toString("base64")}`;
}
