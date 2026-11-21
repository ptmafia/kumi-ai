/**
 * 出图（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §1「生图」、§6）：前后端共用的类型、比例与提示词规则。
 *
 * - 比例：候选只出 1:1 / 4:3 / 3:4 / 16:9 / 9:16（OpenRouter / OpenAI 兼容 images 接口都认），按图位实测的宽高取最近的；
 *   分享图（og）按 16:9 出、再居中裁成 1200×630。
 * - 提示词：商品图保真规则照 mastra `api/image-generation/product-images.ts`（输入图顺序 = [商品图…, 风格参考]，
 *   没有商品图时提示词原样不动）；线框配图（style: "wireframe"）照 mastra `api/lpx/lib/wireframe-illustration.ts`；
 *   人像只做构图与氛围、不合成可辨认的真人脸；有设计规范时附上品牌色。
 */

export const IMAGE_ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16"] as const;
export type ImageAspect = (typeof IMAGE_ASPECTS)[number];
/** 请求里的比例：五种之一，或 og（分享图，按 16:9 出、裁成 1200×630） */
export type ImageAspectInput = ImageAspect | "og";
export const OG_SIZE = { width: 1200, height: 630 } as const;
/** 一次最多出几张（与 mastra MAX_CANDIDATE_COUNT 一致：成本与限流按这个数定的） */
export const MAX_IMAGE_COUNT = 3;
/** 商品图最多几张（mastra MAX_PRODUCT_IMAGES） */
export const MAX_PRODUCT_IMAGES = 3;
export const IMAGE_PROMPT_MAX = 1000;
export const IMAGE_STYLES = ["photo", "wireframe"] as const;
export type ImageStyle = (typeof IMAGE_STYLES)[number];
/** 线框配图的画法：界面示意（ui）或场景示意（draw）。由调用方（企划线框）声明，不按文字猜 */
export type WireframeKind = "ui" | "draw";

/** 参考图 / 商品图的来源：图片资产 id，或 https 外链（编辑器里当前图不是资产库的图时） */
export type ImageRef = { assetId: string } | { url: string };

/** 编辑器里图片的 src → 参考图来源：资产库地址取资产 id，https 外链原样，其余（相对地址、data:、空的占位）不能当参考 */
export function refOfSrc(src: string | null | undefined): ImageRef | null {
  const v = (src ?? "").trim();
  // i18n-ignore：结构 · 图片资产地址 /api/files/<id>/<sha>.<ext>（与语言无关；没命中就不当资产库的图）
  const m = /^(?:https?:\/\/[^/\s]+)?\/api\/files\/([^/]+)\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/.exec(v);
  if (m) return { assetId: decodeURIComponent(m[1]!) };
  return /^https:\/\/\S+$/i.test(v) ? { url: v } : null;
}

/** 按图位实测的宽高取最近的比例（宽高不可用时 1:1） */
export function nearestAspect(width: number, height: number): ImageAspect {
  const ratio = width > 0 && height > 0 ? width / height : 1;
  const value: Record<ImageAspect, number> = { "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4, "16:9": 16 / 9, "9:16": 9 / 16 };
  return IMAGE_ASPECTS.reduce((best, cur) => (Math.abs(value[cur] - ratio) < Math.abs(value[best] - ratio) ? cur : best));
}

/** 请求给模型的比例（og 按 16:9） */
export const providerAspect = (a: ImageAspectInput): ImageAspect => (a === "og" ? "16:9" : a);

/** 不支持 aspect_ratio、只认 size 的 OpenAI 兼容接口（/images/generations 备用路径）：比例 → gpt-image 系列能出的三种尺寸 */
export function sizeForAspect(a: ImageAspect): "1024x1024" | "1536x1024" | "1024x1536" {
  if (a === "4:3" || a === "16:9") return "1536x1024";
  if (a === "3:4" || a === "9:16") return "1024x1536";
  return "1024x1024";
}

// ── 提示词规则 ─────────────────────────────────────────────────────────

/**
 * 商品图保真（照 mastra withProductFidelity）：没有商品图时原样返回；有时说明第 1–N 张是商品本身、要原样放进画面，
 * 有风格参考时说明第 N+1 张只借氛围、光线与构图。
 */
// i18n-ignore：提示词（给模型看，不是界面文案）
export function withProductFidelity(prompt: string, productCount: number, hasStyleReference: boolean): string {
  if (productCount <= 0) return prompt;
  const products = productCount === 1 ? "Input image 1 is" : `Input images 1–${productCount} are`;
  const style = hasStyleReference ? ` Input image ${productCount + 1} is a STYLE reference only: borrow its mood, lighting and composition, never its objects.` : "";
  return `${prompt}

PRODUCT IMAGES — ${products} the merchant's actual product. Place exactly this product in the scene and keep every detail of it unchanged: shape, proportions, colours, materials, surface finish, logo, label text, packaging and printed graphics. Do not redesign, restyle, recolour, simplify or re-letter the product, and do not swap it for a similar-looking one. You may change only the setting around it: background, props, lighting and camera angle.${style}`;
}

/** 输入图的顺序：[商品图…, 风格参考]（商品图在前，提示词按位置称呼它们） */
export function orderInputImages<T>(products: readonly T[], styleReference?: T): T[] {
  return styleReference ? [...products, styleReference] : [...products];
}

/** 人像规则（设计 §6）：只做构图与氛围，不合成可辨认的真人脸 */
// i18n-ignore：提示词（给模型看，不是界面文案）
export const PEOPLE_RULE =
  "If people appear, convey them only through composition and mood (from behind, silhouettes, hands, partial or out-of-focus figures); never render a realistic, identifiable human face.";

/** 落地页 / 分享图上的图：图里不放文字（页面自己的文字会叠在上面，模型写的字多半是错的） */
// i18n-ignore：提示词（给模型看，不是界面文案）
export const NO_TEXT_RULE = "Do not render any words, letters, logos or watermarks in the image.";

/** 设计规范的品牌色（有时附上） */
// i18n-ignore：提示词（给模型看，不是界面文案）
export function paletteLine(colors: { hex: string; name?: string | null }[]): string {
  const list = colors
    .filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex))
    .slice(0, 6)
    .map((c) => (c.name?.trim() ? `${c.hex.toUpperCase()} (${c.name.trim().slice(0, 40)})` : c.hex.toUpperCase()));
  return list.length ? `Brand colour palette — lean on these colours for background, props and light where it looks natural: ${list.join(", ")}.` : "";
}

// 线框配图（照 mastra wireframe-illustration.ts 的规则一至四与默认画风；规则的来由见那份文件）
// i18n-ignore：提示词（给模型看，不是界面文案）
export const WIREFRAME_STYLE = "清書 (clean-up line art, as in final inked animation drawings) — one uniform semi-bold line weight, smooth bezier curves, no shading and no shadows";
// i18n-ignore：提示词（给模型看，不是界面文案）
const WIREFRAME_MODE: Record<WireframeKind, string> = {
  ui: "Draw it as a wireframe mock-up of an application screen built from simple rectangles; every piece of copy is a short blank horizontal line standing in for text, never a real word. ",
  draw: "Draw it as a concept illustration of the scene. ",
};
// i18n-ignore：提示词（给模型看，不是界面文案）
const WIREFRAME_INK = "Contour lines are solid black ink; any fill is one pale light grey, never black or dark grey; faces and skin stay plain white. White background. Non sketch. Nobody is open-mouthed. ";
// i18n-ignore：提示词（给模型看，不是界面文案）
const WIREFRAME_NO_LABEL = "Nothing is labelled: no sign, form, card or screen says what it is or whose it is, and handwriting is a pale grey line.";

/** 线框配图的提示词：画风 + 画法 + 墨线规则 + 不贴名字，后接图位的描述 */
export function wireframePrompt(subject: string, kind: WireframeKind = "draw"): string {
  return `Style: ${WIREFRAME_STYLE}. ${WIREFRAME_MODE[kind]}${WIREFRAME_INK}${WIREFRAME_NO_LABEL}\n\nSubject: ${subject.trim()}`;
}

/**
 * 发给模型的完整提示词：
 *   photo：用户的描述 + 品牌色 + 人像规则 + 不放文字，再按商品图保真规则追加；
 *   wireframe：线框规则 + 描述（不带品牌色、不带商品图——线框是灰阶示意）。
 */
export function buildImagePrompt(o: { prompt: string; style?: ImageStyle; wireframeKind?: WireframeKind; palette?: string; productCount: number; hasStyleReference: boolean }): string {
  if (o.style === "wireframe") return wireframePrompt(o.prompt, o.wireframeKind);
  const base = [o.prompt.trim(), o.palette ?? "", PEOPLE_RULE, NO_TEXT_RULE].filter(Boolean).join("\n\n");
  return withProductFidelity(base, o.productCount, o.hasStyleReference);
}

// ── 任务（后台出图，scheduled_jobs 一行；前端轮询） ───────────────────

export type GeneratedImage = { assetId: string; url: string; width: number; height: number };
export type ImageGenItem = { status: "pending" } | { status: "done"; image: GeneratedImage } | { status: "failed"; error: string };
export type ImageGenTask = {
  id: string;
  status: "running" | "done" | "failed";
  aspect: ImageAspectInput;
  items: ImageGenItem[];
  /** 整轮失败的原因（按发起人的界面语言）；code 给前端分辨参考图 / 商品图用不了 */
  error?: string;
  code?: string;
  startedAt: number;
  finishedAt?: number;
};
/** 出图能力：工作空间里有没有调用人能用的、能出图的模型连接 */
export type ImageGenCapability = { available: boolean; /** 调用人能去设置里开通（工作空间所有者） */ canConfigure: boolean };
