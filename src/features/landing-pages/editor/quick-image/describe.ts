/**
 * 快捷出图要知道的「选中的这张图」（照 frontend-base describeImageSelection）：是不是占位 / 能不能当参考图 / 预填的描述；
 * 以及画布预览片段（只换 src、去掉 srcset / sizes）与换上时要顺带清掉的占位标记。都读源文档（handle.getHtml()），不读帧投影。
 */
import { refOfSrc, type ImageRef } from "../../../../../shared/images-gen.ts";

export type ImageTarget = {
  ptId: string;
  /** 占位图（data-pt-placeholder，或 src 为空）：不能当参考图 */
  placeholder: boolean;
  /** 当前图能当参考：资产库的图或 https 外链 */
  reference: ImageRef | null;
  /** 预填的描述：AI 写在图位上的 data-pt-image-prompt，其次替代文字；都没有就空（不替用户编一句） */
  defaultPrompt: string;
};

const elementOf = (source: string, ptId: string): Element | null => {
  const doc = new DOMParser().parseFromString(source, "text/html");
  return doc.querySelector(`[data-pt-id="${CSS.escape(ptId)}"]`);
};
/** 选中的可能是 <img> 自己，也可能是包着它的壳 */
const imageOf = (el: Element | null): HTMLImageElement | null => (!el ? null : el.tagName.toLowerCase() === "img" ? (el as HTMLImageElement) : el.querySelector("img"));

export function describeImageTarget(source: string, ptId: string): ImageTarget {
  const el = elementOf(source, ptId);
  const img = imageOf(el);
  const src = img?.getAttribute("src")?.trim() ?? "";
  const placeholder = !img || !src || !!img.closest("[data-pt-placeholder]") || img.hasAttribute("data-pt-placeholder");
  const prompt = (img?.getAttribute("data-pt-image-prompt") || el?.getAttribute("data-pt-image-prompt") || img?.getAttribute("alt") || "").replace(/\s+/g, " ").trim();
  return { ptId, placeholder, reference: placeholder ? null : refOfSrc(src), defaultPrompt: prompt.slice(0, 1000) };
}

/**
 * 画布预览片段：目标元素的 outerHTML，只换 src、去掉 srcset / sizes（否则浏览器照旧挑 srcset 里的原图）；
 * 占位的虚线提示由 CSS 按 data-pt-placeholder + 空 src 画，换了 src 自然不显示。
 * 包不收带 style / on* / script 的片段（PREVIEW_FRAGMENT_INVALID）：这种元素返回 null，候选只在缩略图里看。
 */
export function previewFragment(source: string, ptId: string, url: string): string | null {
  const el = elementOf(source, ptId);
  const img = imageOf(el);
  if (!el || !img) return null;
  const all = [el, ...Array.from(el.querySelectorAll("*"))];
  if (all.some((n) => n.tagName.toLowerCase() === "script" || n.hasAttribute("style") || Array.from(n.attributes).some((a) => /^on/i.test(a.name)))) return null;
  img.setAttribute("src", url);
  img.removeAttribute("srcset");
  img.removeAttribute("sizes");
  return el.outerHTML;
}

/**
 * 换上一张图（资产库的同源地址，包的 replaceImage 只收 https）时一起写的属性：src、去 srcset / sizes；
 * 是占位图时照包的 resolvePlaceholder 去掉占位标记与图位描述（不然发布检查仍把它当占位拦下），没有替代文字时用图位描述补上。
 */
export function replaceAttrs(source: string, ptId: string, url: string): Record<string, string | null> {
  const el = elementOf(source, ptId);
  const attrs: Record<string, string | null> = { src: url, srcset: null, sizes: null };
  if (el?.hasAttribute("data-pt-placeholder")) {
    attrs["data-pt-placeholder"] = null;
    const prompt = el.getAttribute("data-pt-image-prompt")?.trim() ?? "";
    if (el.hasAttribute("data-pt-image-prompt")) attrs["data-pt-image-prompt"] = null;
    if (prompt && !el.getAttribute("alt")?.trim()) attrs.alt = prompt;
  }
  return attrs;
}
