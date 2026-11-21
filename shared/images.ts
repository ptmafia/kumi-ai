/**
 * 图片资产的地址与类型规则（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §3；服务端 server/images、编辑器共用）。
 *
 * - 图片 = `file` 资产且 mime ∈ png / jpeg / gif / webp / avif；SVG 一律不收（能带脚本）。
 * - 地址与引用它的页面无关：`/api/files/<图片资产 id>/<sha256>.<扩展名>`（imageUrl）。读权限 = 能看这张图片资产，或能看任一引用它的资产。
 * - 发布：成品里的这些地址改写成相对路径 `img/<sha256>.<扩展名>`，图片随页面一起发出（rewriteImagesForPublish）。
 */

/** 能用的图片类型 → 扩展名 */
export const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif" };
export const IMAGE_MIME: Record<string, string> = Object.fromEntries(Object.entries(IMAGE_EXT).map(([m, e]) => [e, m]));
export const isImageMime = (mime: string | null | undefined) => !!mime && mime in IMAGE_EXT;

/** 图片文件名：<sha256>.<扩展名> */
// i18n-ignore：结构 · 文件名格式（与语言无关）；没命中就不是图片文件（404）
export const IMAGE_FILE_RE = /^([a-f0-9]{64})\.(png|jpg|gif|webp|avif)$/;

/** 图片从哪来：上传 / 粘贴地址 / Figma 导出 / 外链下载 / AI 生成 / 旧的页面媒体库迁移 / 导入网页 */
export const IMAGE_ORIGINS = ["upload", "paste", "figma", "url", "ai", "migrated", "import"] as const;
export type ImageOrigin = (typeof IMAGE_ORIGINS)[number];
/** 自动入库的来源（不是用户自己传的）：归引用它的资产的所有者，资产库「全部」默认不显示 */
export const AUTO_ORIGINS: ReadonlySet<ImageOrigin> = new Set(["figma", "url", "ai", "migrated", "import"]);

/** 图片资产的附加属性（存在文件明细 asset_files.image，资产 summary 里冗余一份） */
export type ImageMeta = { width: number; height: number; alt: string; tags: string[]; origin: ImageOrigin; /** 服务端转成 WebP 之前的大小（没转时不写） */ originalBytes?: number };

export const imageUrl = (assetId: string, sha: string, ext: string) => `/api/files/${encodeURIComponent(assetId)}/${sha}.${ext}`;

// i18n-ignore：结构 · 图片资产地址（可带协议与主机前缀；与语言无关）；没命中就是没有引用图片
const REF_SRC = String.raw`(?:https?://[^\s"'()<>]*?)?/api/files/([A-Za-z0-9_-]{1,80})/([a-f0-9]{64})\.(png|jpg|gif|webp|avif)`;

export type ImageRef = { assetId: string; sha: string; ext: string };

/** 整个字符串就是一个图片资产地址（表单的图片字段：https 外链或资产库里的图） */
export const isImageAssetUrl = (v: string | null | undefined): boolean => !!v && new RegExp(`^${REF_SRC}$`).test(v.trim());

/** 源里出现的图片资产地址；按 资产 + 文件 去重 */
export function imageRefsIn(html: string): ImageRef[] {
  const seen = new Map<string, ImageRef>();
  for (const m of html.matchAll(new RegExp(REF_SRC, "g"))) seen.set(`${m[1]}/${m[2]}.${m[3]}`, { assetId: m[1]!, sha: m[2]!, ext: m[3]! });
  return [...seen.values()];
}

/**
 * 发布：成品里的图片资产地址改写成 `<prefix><sha>.<ext>`。落地页用相对路径 img/（与 index.html 同一目录发出）；
 * 表单填写页用 /f/<公开码>/img/（server/forms/public.ts，匿名访客按表单读图）。
 */
export function rewriteImagesForPublish(html: string, prefix = "img/"): string {
  return html.replace(new RegExp(REF_SRC, "g"), (_m, _id: string, sha: string, ext: string) => `${prefix}${sha}.${ext}`);
}

/** 把源里某张图片资产的地址（任一版本、带不带主机前缀）都换成 toUrl；返回新源与换了几处（整体替换用） */
export function replaceImageRefs(source: string, fromAssetId: string, toUrl: string): { source: string; count: number } {
  let count = 0;
  const out = source.replace(new RegExp(REF_SRC, "g"), (m, id: string) => {
    if (id !== fromAssetId) return m;
    count++;
    return toUrl;
  });
  return { source: out, count };
}

const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 发布：缺替代文字（没有 alt 或 alt 为空）的 <img> 用图片资产的替代文字补上；alts 按 sha 取。
 * 在 rewriteImagesForPublish 之前调用（要从地址里认出是哪张图）。
 */
export function fillImageAlts(html: string, alts: ReadonlyMap<string, string>): string {
  if (!alts.size) return html;
  // i18n-ignore：结构 · <img> 标签与 src / alt 属性（与语言无关）；没命中就原样不补
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\ssrc\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? /\ssrc\s*=\s*'([^']*)'/i.exec(tag)?.[1];
    const ref = src ? imageRefsIn(src)[0] : undefined;
    const alt = ref ? alts.get(ref.sha) : undefined;
    if (!alt) return tag;
    // i18n-ignore：结构 · alt 属性（与语言无关）
    const has = /\salt\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/i.exec(tag);
    if (has && (has[2] ?? has[3] ?? has[1] ?? "").trim()) return tag;
    const attr = ` alt="${escapeAttr(alt)}"`;
    if (has) return tag.replace(has[0], attr);
    return tag.replace(/^<img\b/i, `<img${attr}`);
  });
}

/** 按文件头认图片类型（png / jpeg / gif / webp / avif）；都不是返回 null */
export function sniffImage(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8]!, b[9]!, b[10]!, b[11]!);
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  return null;
}

/** 读文件头里的宽高（png / gif / jpeg / webp）；读不出（含 avif）返回 null */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const u16be = (i: number) => (b[i]! << 8) | b[i + 1]!;
  const u16le = (i: number) => b[i]! | (b[i + 1]! << 8);
  const u24le = (i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
  const u32be = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
  const mime = sniffImage(b);
  if (mime === "image/png" && b.length >= 24) return { width: u32be(16), height: u32be(20) };
  if (mime === "image/gif" && b.length >= 10) return { width: u16le(6), height: u16le(8) };
  if (mime === "image/webp" && b.length >= 30) {
    const chunk = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
    if (chunk === "VP8X") return { width: u24le(24) + 1, height: u24le(27) + 1 };
    if (chunk === "VP8L") {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 ") return { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff };
    return null;
  }
  if (mime === "image/jpeg") {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      // SOF0–SOF15（不含 DHT C4、JPG C8、DAC CC）
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: u16be(i + 7), height: u16be(i + 5) };
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

// ── 资产库「图片」视图（设计 §3；界面 src/features/images） ──────────────────────────────

/** 来源筛选：全部 / 未使用 / 上传的（含粘贴地址）/ 来自页面（页面里贴的外链图、以前存在页面里的图）/ 来自 Figma / AI 生成 */
export const IMAGE_SOURCES = ["all", "unused", "upload", "page", "figma", "ai"] as const;
export type ImageSource = (typeof IMAGE_SOURCES)[number];
export const SOURCE_ORIGINS: Record<Exclude<ImageSource, "all" | "unused">, ImageOrigin[]> = { upload: ["upload", "paste"], page: ["url", "migrated", "import"], figma: ["figma"], ai: ["ai"] };

/** 一处引用：哪份资产用着这张图；inDraft = 当前草稿里还有（没有 = 只在已发布版本或历史里）；canEdit = 当前用户能改那份资产 */
export type ImageUse = { id: string; kind: string; name: string; inDraft: boolean; published: boolean; canEdit: boolean };
export type ImageOwnerRef = { id: string; kind: string; name: string };

/** 资产库图片视图的一张图（GET /api/images 的列表项） */
export type ImageItem = {
  id: string;
  name: string;
  url: string;
  sha: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  /** 压缩前的大小（浏览器压缩或服务端转 WebP 之前；没压缩时不给） */
  originalBytes?: number;
  alt: string;
  tags: string[];
  origin: ImageOrigin;
  ownerId: string;
  ownerName: string;
  visibility: string;
  permission: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  purgeAt: number | null;
  /** 用着它的、当前用户看得到的资产 */
  uses: ImageOwnerRef[];
  /** 用着它、但当前用户看不到的资产有几份 */
  hiddenUses: number;
};

export type ImageGroup = { owner: ImageOwnerRef | null; count: number; previews: Pick<ImageItem, "id" | "url" | "name">[] };

/**
 * 按引用分组：每份用着图片的资产一组（一张图被几份资产用着就出现在几组里），没被用着的归「未使用」放最后。
 * 组按图片数多到少、同数按名称排；组内保持传进来的顺序。
 */
export function groupByReference<T extends { id: string; uses: ImageOwnerRef[] }>(images: T[]): { owner: ImageOwnerRef | null; images: T[] }[] {
  const groups = new Map<string, { owner: ImageOwnerRef; images: T[] }>();
  const unused: T[] = [];
  for (const img of images) {
    if (!img.uses.length) {
      unused.push(img);
      continue;
    }
    const seen = new Set<string>();
    for (const u of img.uses) {
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      const g = groups.get(u.id) ?? { owner: u, images: [] };
      g.images.push(img);
      groups.set(u.id, g);
    }
  }
  const sorted = [...groups.values()].sort((a, b) => b.images.length - a.images.length || a.owner.name.localeCompare(b.owner.name) || a.owner.id.localeCompare(b.owner.id));
  return [...sorted, ...(unused.length ? [{ owner: null, images: unused }] : [])];
}

/**
 * 整体替换的影响清单：change = 当前草稿里用着、你能改的（这些会一起换）；noEdit = 草稿里用着、你不能改的（不动，列出来）；
 * historyOnly = 只在已发布版本或历史里（不动：发布出去的页面不受影响）；republish = change 里已经发布过的（要重新发布才生效）。
 */
export function replaceImpact(uses: ImageUse[]): { change: ImageUse[]; noEdit: ImageUse[]; historyOnly: ImageUse[]; republish: ImageUse[] } {
  const change = uses.filter((u) => u.inDraft && u.canEdit);
  return { change, noEdit: uses.filter((u) => u.inDraft && !u.canEdit), historyOnly: uses.filter((u) => !u.inDraft), republish: change.filter((u) => u.published) };
}

/** 移到回收站前：草稿里还用着的挡住（列出来，先换掉或删掉）；只在已发布版本里用着的提醒一句（已发布的页面不受影响）后可以删 */
export function trashImpact(uses: ImageUse[]): { blocking: ImageUse[]; publishedOnly: ImageUse[] } {
  return { blocking: uses.filter((u) => u.inDraft), publishedOnly: uses.filter((u) => !u.inDraft && u.published) };
}
