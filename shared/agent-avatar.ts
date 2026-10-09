// Agent 头像（docs/superpowers/specs/2026-10-09-agent-create-design.md §5）：前后端共用的类型、名单与校验。
// 头像以 data URL 内联在 AgentConfig 里（跟着版本历史与回滚走）；图片在浏览器里裁剪压缩，服务端只核对类型、大小与尺寸，
// 不加图片库，不收 SVG（能带脚本）。

/** 图标头像可用的图标（lucide 名；前端 src/components/AgentAvatar.tsx 按这份名单取组件） */
export const AGENT_ICON_NAMES = [
  "bot",
  "megaphone",
  "chart-column",
  "pen-line",
  "layout-template",
  "file-text",
  "eye",
  "target",
  "trending-up",
  "shopping-cart",
  "lightbulb",
  "calendar",
  "search",
  "handshake",
  "compass",
  "mail",
  "users",
  "sparkles",
  "image",
  "message-circle",
] as const;
export type AgentIconName = (typeof AGENT_ICON_NAMES)[number];

export type AgentAvatar =
  /** data：256px 的全图（编辑页、大尺寸）；thumb：64px 缩略图（列表、侧栏、选择器、消息） */
  | { type: "image"; data: string; thumb: string }
  /** 摘要里的图片头像：bootstrap / 列表不带 256px 的 data（server/resource-summary.ts） */
  | { type: "image"; data?: undefined; thumb: string }
  | { type: "emoji"; value: string }
  | { type: "icon"; value: AgentIconName };

/** 上传前的原图上限（浏览器里检查）与类型 */
export const AVATAR_UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** 存下来的两份：边长与大小上限（服务端校验） */
export const AVATAR_SIZE = 256;
export const AVATAR_THUMB_SIZE = 64;
export const AVATAR_DATA_MAX_BYTES = 200 * 1024;
export const AVATAR_THUMB_MAX_BYTES = 24 * 1024;
const AVATAR_MAX_EDGE = 512;
const THUMB_MAX_EDGE = 128;

const DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** 按文件头认出图片类型与宽高；认不出（不是 PNG / JPEG / WebP，或文件头不完整）返回 null */
export function sniffImage(bytes: Uint8Array): { type: "png" | "jpeg" | "webp"; width: number; height: number } | null {
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === "PNG" && ascii(bytes, 12, 4) === "IHDR")
    return { type: "png", width: u32be(bytes, 16), height: u32be(bytes, 20) };
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    // 逐段找 SOF（C0–CF，除去 C4 DHT、C8、CC DAC）：段里是 精度(1) 高(2) 宽(2)
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      const len = u16be(bytes, i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { type: "jpeg", height: u16be(bytes, i + 5), width: u16be(bytes, i + 7) };
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  }
  if (bytes.length >= 30 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    const chunk = ascii(bytes, 12, 4);
    if (chunk === "VP8 ") return { type: "webp", ...vp8Size(bytes) };
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
      return { type: "webp", width: 1 + (((b1 & 0x3f) << 8) | b0), height: 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)) };
    }
    if (chunk === "VP8X") return { type: "webp", width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  }
  return null;
}
/** VP8（有损）：帧头里是小端 14 位宽高 */
function vp8Size(b: Uint8Array): { width: number; height: number } {
  return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
}

export type AvatarImageCheck = { ok: true; type: "png" | "jpeg" | "webp"; width: number; height: number; bytes: number } | { ok: false; reason: "format" | "mismatch" | "size" | "dimensions" };

/** 校验一份头像图片的 data URL：只收 png / jpeg / webp，内容的文件头要与声明的类型一致，大小与边长不超限 */
export function checkAvatarImage(dataUrl: unknown, limits: { maxBytes: number; maxEdge: number }): AvatarImageCheck {
  if (typeof dataUrl !== "string") return { ok: false, reason: "format" };
  const m = DATA_URL.exec(dataUrl);
  if (!m) return { ok: false, reason: "format" };
  // base64 长度先挡一道，免得为超大的串解码
  if (Math.floor((m[2].length * 3) / 4) > limits.maxBytes + 3) return { ok: false, reason: "size" };
  const bytes = decodeBase64(m[2]);
  if (!bytes) return { ok: false, reason: "format" };
  if (bytes.length > limits.maxBytes) return { ok: false, reason: "size" };
  const sniffed = sniffImage(bytes);
  if (!sniffed || sniffed.type !== m[1]) return { ok: false, reason: "mismatch" };
  if (!sniffed.width || !sniffed.height || sniffed.width > limits.maxEdge || sniffed.height > limits.maxEdge) return { ok: false, reason: "dimensions" };
  return { ok: true, type: sniffed.type, width: sniffed.width, height: sniffed.height, bytes: bytes.length };
}
export const AVATAR_DATA_LIMITS = { maxBytes: AVATAR_DATA_MAX_BYTES, maxEdge: AVATAR_MAX_EDGE };
export const AVATAR_THUMB_LIMITS = { maxBytes: AVATAR_THUMB_MAX_BYTES, maxEdge: THUMB_MAX_EDGE };

const EMOJI_CHARS = /^[\p{Extended_Pictographic}\p{Regional_Indicator}‍️⃣\u{1F3FB}-\u{1F3FF}#*0-9]+$/u;
const graphemes = (s: string): string[] => {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: "grapheme" }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  return Seg ? Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment) : Array.from(s);
};
/** 是不是恰好一个表情（含肤色、组合、旗帜）。「#」「1」这类单独的键帽字符不算 */
export function isSingleEmoji(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const v = s.trim();
  if (!v || v.length > 16 || !EMOJI_CHARS.test(v)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|⃣/u.test(v)) return false;
  return graphemes(v).length === 1;
}

export const isAgentIconName = (s: unknown): s is AgentIconName => typeof s === "string" && (AGENT_ICON_NAMES as readonly string[]).includes(s);

/** 默认头像上的字：名称的第一个字（拉丁字母大写）；没有名称返回空串（前端画机器人图标） */
export function avatarInitial(name: string | null | undefined): string {
  const first = graphemes(String(name ?? "").trim())[0] ?? "";
  return first.toLocaleUpperCase();
}

/** 摘要用：图片头像去掉 256px 的全图，只留缩略图 */
export function summarizeAvatar(a: unknown): unknown {
  if (!a || typeof a !== "object") return a;
  const v = a as { type?: unknown; data?: unknown; thumb?: unknown };
  if (v.type !== "image") return a;
  return { type: "image", thumb: v.thumb };
}
