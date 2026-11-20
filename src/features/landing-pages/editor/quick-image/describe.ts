/**
 * 快捷出图要知道的「选中的这张图」（照 frontend-base describeImageSelection）：是不是占位 / 能不能当参考图 / 预填的描述；
 * 以及画布预览片段（只换 src、去掉 srcset / sizes）与换上时要顺带清掉的占位标记。都读源文档（handle.getHtml()），不读帧投影。
 */
import { refOfSrc, type ImageRef } from "../../../../../shared/images-gen.ts";

export type ImageTarget = {
  /** 选中的元素 */
  ptId: string;
  /** 要换的那张 <img> 的 data-pt-id（选中的就是 img 时等于 ptId；选中的是包着 img 的壳时取里面的 img）；没有能换的 img 时 null */
  imageId: string | null;
  /** 占位图（data-pt-placeholder，或 src 为空）：不能当参考图 */
  placeholder: boolean;
  /** 当前图能当参考：资产库的图或 https 外链 */
  reference: ImageRef | null;
  /** 预填的描述：AI 写在图位上的 data-pt-image-prompt，其次替代文字；都没有就空（不替用户编一句） */
  defaultPrompt: string;
};

const parse = (source: string) => new DOMParser().parseFromString(source, "text/html");
const byId = (doc: Document, ptId: string): Element | null => doc.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
/** 选中的可能是 <img> 自己，也可能是包着它的壳 */
const imageOf = (el: Element | null): HTMLImageElement | null => (!el ? null : el.tagName.toLowerCase() === "img" ? (el as HTMLImageElement) : el.querySelector("img"));

export function describeImageTarget(source: string, ptId: string): ImageTarget {
  const el = byId(parse(source), ptId);
  const img = imageOf(el);
  const imageId = img?.getAttribute("data-pt-id") || null;
  const src = img?.getAttribute("src")?.trim() ?? "";
  const placeholder = !img || !src || img.hasAttribute("data-pt-placeholder");
  const prompt = (img?.getAttribute("data-pt-image-prompt") || img?.getAttribute("alt") || "").replace(/\s+/g, " ").trim();
  return { ptId, imageId, placeholder, reference: placeholder ? null : refOfSrc(src), defaultPrompt: prompt.slice(0, 1000) };
}

/**
 * 画布预览片段：那张 <img>（imageId）的 outerHTML，只换 src、去掉 srcset / sizes（否则浏览器照旧挑 srcset 里的原图）；
 * 占位的虚线提示由 CSS 按 data-pt-placeholder + 空 src 画，换了 src 自然不显示。
 * 包不收带 style / on* 的片段（PREVIEW_FRAGMENT_INVALID）：这种元素返回 null，候选只在缩略图里看。
 */
export function previewFragment(source: string, imageId: string, url: string): string | null {
  const img = byId(parse(source), imageId);
  if (!img || img.tagName.toLowerCase() !== "img") return null;
  if (img.hasAttribute("style") || Array.from(img.attributes).some((a) => /^on/i.test(a.name))) return null;
  img.setAttribute("src", url);
  img.removeAttribute("srcset");
  img.removeAttribute("sizes");
  return img.outerHTML;
}

/** 去掉断点前缀（md: / max-md:）后的类名（与包的 slotOf / withSlot 同口径） */
// i18n-ignore：结构 · Tailwind 断点前缀（与语言无关；没命中就按没有前缀处理）
const bareClass = (cls: string) => cls.replace(/^(max-md:|md:)/, "");

/**
 * 换上一张图（资产库的同源地址，包的 replaceImage 只收 https）时写到那张 <img>（imageId）上的属性：src、去 srcset / sizes；
 * 是占位图时照包的 resolvePlaceholder：去掉占位标记与图位描述（不然发布检查仍把它当占位拦下），没有替代文字时用图位描述补上；
 * 有虚线框（去掉断点前缀后是 border-dashed）时一并去掉边框与底色类（border*、bg-*），圆角等其余类保留。
 */
export function replaceAttrs(source: string, imageId: string, url: string): Record<string, string | null> {
  const el = byId(parse(source), imageId);
  const attrs: Record<string, string | null> = { src: url, srcset: null, sizes: null };
  if (!el?.hasAttribute("data-pt-placeholder")) return attrs;
  attrs["data-pt-placeholder"] = null;
  const prompt = el.getAttribute("data-pt-image-prompt")?.trim() ?? "";
  if (el.hasAttribute("data-pt-image-prompt")) attrs["data-pt-image-prompt"] = null;
  if (prompt && !el.getAttribute("alt")?.trim()) attrs.alt = prompt;
  const classes = (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  if (classes.some((c) => bareClass(c) === "border-dashed")) {
    // i18n-ignore：结构 · 边框与底色的 Tailwind 类前缀（与语言无关；没命中就留着这个类）
    const kept = classes.filter((c) => !/^(border|bg-)/.test(bareClass(c)));
    if (kept.length !== classes.length) attrs.class = kept.join(" ");
  }
  return attrs;
}
