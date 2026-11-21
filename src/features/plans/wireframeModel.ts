/**
 * 线框（第 3 幕）画布的纯函数（设计 §5.3「线框」；照 Ptengine wiz/wireframe/{WireframeSectionCard,wireframeSrcDoc}.tsx 的行为）：
 *   - 每块线框是一段 v4 HTML（恰好一个顶层 <section>），画布逐块放进沙箱帧（AssetFrame）渲染；
 *   - 帧里注入一小段脚本（bridgeScript）：点到的元素按 data-pt-type 归成 文字 / 图片 / 区块，连同「从块根往下的子元素序号路径」、
 *     位置与文字告诉 Kumi（postMessage 到顶层窗口），并随内容高度报告帧高（自动量高）；帧里不改任何东西；
 *   - 工具条的改动（改字、换图 / 生成配图、删除）都在这里按路径改 HTML，交给 PUT /plans/:id/draft（服务端用 lp-editor-core 再校验一遍）。
 * 路径用子元素序号而不是 data-pt-id：线框不存 id（编辑器打开时才分配），同一份 HTML 解析出来的结构是确定的。
 * DOM 相关的函数用传入的 DOMParser（浏览器 / jsdom），tests/plans-ui-model.test.ts 覆盖。
 */
import { IMAGE_ASPECTS, type ImageAspect } from "../../../shared/images-gen.ts";

export type WfKind = "text" | "image" | "block";
export type WfPick = {
  path: number[];
  kind: WfKind;
  /** 文字（<br> 记成换行；改字框里显示的就是它） */
  text: string;
  /** 改字会去掉行内的强调格式（加粗、<span> 之类带字的子元素）：改字框里明示 */
  lossy: boolean;
  prompt: string;
  alt: string;
  src: string;
  aspect: ImageAspect | null;
  placeholder: boolean;
};

const TEXT_TYPES = new Set(["text", "button", "link", "heading"]);
const IMAGE_TYPES = new Set(["media", "image"]);

type Parser = { parseFromString(s: string, type: "text/html"): Document };
const parser = (p?: Parser): Parser => p ?? new DOMParser();

/** 解析一块：返回块根（<section>）；不是恰好一个元素时返回 null */
function rootOf(html: string, p?: Parser): { doc: Document; root: Element } | null {
  const doc = parser(p).parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
  const root = doc.body.firstElementChild;
  return root ? { doc, root } : null;
}

export function nodeAt(root: Element, path: readonly number[]): Element | null {
  let cur: Element | null = root;
  for (const i of path) {
    cur = cur?.children[i] ?? null;
    if (!cur) return null;
  }
  return cur;
}

/** 元素的类别：图片 / 文字（含按钮、链接）/ 区块（容器） */
export function kindOf(el: Element): WfKind {
  const type = el.getAttribute("data-pt-type") ?? "";
  if (el.tagName.toLowerCase() === "img" || IMAGE_TYPES.has(type)) return "image";
  if (TEXT_TYPES.has(type)) return "text";
  return "block";
}

/** 图位的比例：取 class 里的 aspect-*（4/3、video、square…）最接近的出图比例；没写时 null */
export function aspectOfClass(className: string): ImageAspect | null {
  const m = /(?:^|\s)aspect-(\d+)\/(\d+)(?=\s|$)/.exec(className) ?? null;
  let ratio: number | null = m ? Number(m[1]) / Number(m[2]) : null;
  if (ratio === null && /(?:^|\s)aspect-video(?=\s|$)/.test(className)) ratio = 16 / 9;
  if (ratio === null && /(?:^|\s)aspect-square(?=\s|$)/.test(className)) ratio = 1;
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) return null;
  const value = (a: ImageAspect) => {
    const [w, h] = a.split(":").map(Number) as [number, number];
    return w / h;
  };
  return IMAGE_ASPECTS.reduce((best, cur) => (Math.abs(value(cur) - ratio!) < Math.abs(value(best) - ratio!) ? cur : best));
}

/** 点到的那个元素是什么（工具条按它决定给哪些操作） */
export function inspect(html: string, path: readonly number[], p?: Parser): WfPick | null {
  const r = rootOf(html, p);
  const el = r && nodeAt(r.root, path);
  if (!el) return null;
  const kind = path.length === 0 ? "block" : kindOf(el);
  return {
    path: [...path],
    kind,
    text: kind === "text" ? textOf(el) : (el.textContent ?? "").replace(/\s+/g, " ").trim(),
    lossy: kind === "text" && Array.from(el.children).some((c) => c.tagName.toLowerCase() !== "br" && !!(c.textContent ?? "").trim()),
    prompt: el.getAttribute("data-pt-image-prompt") ?? "",
    alt: el.getAttribute("alt") ?? "",
    src: el.getAttribute("src") ?? "",
    aspect: aspectOfClass(el.getAttribute("class") ?? ""),
    placeholder: el.hasAttribute("data-pt-placeholder") || !el.getAttribute("src"),
  };
}

/** 一段文字的内容：<br> 记成换行，其余按显示的字连起来（空白收成一个） */
function textOf(el: Element): string {
  let out = "";
  const walk = (n: Node) => {
    if (n.nodeType === 3) out += (n.nodeValue ?? "").replace(/\s+/g, " ");
    else if (n.nodeType === 1) {
      if ((n as Element).tagName.toLowerCase() === "br") out += "\n";
      else n.childNodes.forEach(walk);
    }
  };
  el.childNodes.forEach(walk);
  return out
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .trim();
}

/**
 * 改一段文字：新文字的换行写成 <br>。不带字的子元素（图标 svg、img 等）原样留在原来的位置；
 * 带字的行内元素（加粗、<span> 等）连同旧文字一起换成新文字——这时格式会去掉（inspect 的 lossy，改字框里明示）。
 * 返回新的整块 HTML；路径不对或不是文字元素时 null。
 */
export function setText(html: string, path: readonly number[], text: string, p?: Parser): string | null {
  const r = rootOf(html, p);
  const el = r && nodeAt(r.root, path);
  if (!r || !el || path.length === 0 || kindOf(el) !== "text") return null;
  // 文字所在的位置：第一个文字节点 / 带字的子元素 / <br>；图标之类不带字的子元素留着
  const isText = (n: ChildNode) => n.nodeType === 3 || (n.nodeType === 1 && ((n as Element).tagName.toLowerCase() === "br" || !!(n.textContent ?? "").trim()));
  const nodes = Array.from(el.childNodes);
  const first = nodes.find((n) => isText(n) && (n.nodeType !== 3 || (n.nodeValue ?? "").trim())) ?? null;
  const anchor = first ? r.doc.createTextNode("") : null;
  if (first && anchor) el.insertBefore(anchor, first);
  for (const n of nodes) if (isText(n)) n.remove();
  const frag = r.doc.createDocumentFragment();
  text.split("\n").forEach((line, i) => {
    if (i) frag.appendChild(r.doc.createElement("br"));
    frag.appendChild(r.doc.createTextNode(line));
  });
  if (anchor) el.replaceChild(frag, anchor);
  else el.appendChild(frag);
  return r.root.outerHTML;
}

/** 换图 / 用上生成的配图：写 src 与替代文字，去掉占位标记与 srcset（图位提示词留着，以后还能重新生成） */
export function setImage(html: string, path: readonly number[], img: { url: string; alt?: string }, p?: Parser): string | null {
  const r = rootOf(html, p);
  const el = r && nodeAt(r.root, path);
  if (!r || !el || kindOf(el) !== "image" || el.tagName.toLowerCase() !== "img") return null;
  el.setAttribute("src", img.url);
  el.removeAttribute("data-pt-placeholder");
  el.removeAttribute("srcset");
  el.removeAttribute("sizes");
  if (img.alt !== undefined && img.alt.trim()) el.setAttribute("alt", img.alt.trim());
  return r.root.outerHTML;
}

/** 删掉一个元素（块根不能删：区块的增删在构成里做，线框与构成逐块对应） */
export function removeAt(html: string, path: readonly number[], p?: Parser): string | null {
  if (!path.length) return null;
  const r = rootOf(html, p);
  const el = r && nodeAt(r.root, path);
  if (!r || !el) return null;
  el.remove();
  return r.root.outerHTML;
}

/**
 * 帧里的桥接脚本（随每块渲染注入；帧是沙箱、不透明源，碰不到 Kumi 的任何东西，只能 postMessage）：
 *   - 点击：阻止链接 / 按钮的默认行为，找最近的 data-pt-type 元素，报 { type:"pick", path, rect }；点到块的空白处报块本身；
 *   - 键盘：块根和每个可选元素可 Tab 聚焦（只在帧里，不回写），Enter / 空格选中（kbd: true，Kumi 把焦点交给工具条）；
 *   - Esc：报 { type:"escape" }；⌘Z / ⌘⇧Z：报 undo / redo（焦点在帧里时 Kumi 收不到按键）；
 *   - 内容高度变化：报 { type:"height", h }（量块根本身——documentElement 的 scrollHeight 不会小于帧高，变宽后量不回来），选中的元素位置变了再报一次 rect；
 *   - 空 src 的占位图位换成透明图（只在帧里显示用，不回写）：否则浏览器会画「图片坏了」的图标。
 * 消息都带 frame（这块的标识），Kumi 按它认是哪一帧。
 */
export function bridgeScript(frame: string): string {
  const id = JSON.stringify(frame).replace(/</g, "\\u003c");
  return `<script>(function(){var F=${id};var sel=null;var root=document.body.firstElementChild;
function post(m){m.kumiWf=F;try{window.top.postMessage(m,"*")}catch(e){}}
function pathOf(el){var p=[];while(el&&el!==root){var par=el.parentElement;if(!par)return null;p.unshift(Array.prototype.indexOf.call(par.children,el));el=par}return el===root?p:null}
function rect(el){var r=el.getBoundingClientRect();return{x:r.left,y:r.top,w:r.width,h:r.height}}
function report(){if(sel&&sel.isConnected)post({type:"rect",rect:rect(sel)})}
function pick(el,kbd){var p=pathOf(el);if(!p)return;sel=el;post({type:"pick",path:p,rect:rect(el),kbd:!!kbd})}
document.addEventListener("click",function(e){e.preventDefault();var t=e.target;if(!(t instanceof Element))return;var el=t.closest("[data-pt-type]");if(!el||!root||!root.contains(el))el=root;if(el)pick(el,false)},true);
if(root){root.setAttribute("tabindex","0");Array.prototype.forEach.call(root.querySelectorAll("[data-pt-type]"),function(x){x.setAttribute("tabindex","0")});
root.addEventListener("keydown",function(e){var t=e.target;if((e.key==="Enter"||e.key===" ")&&t instanceof Element&&t.hasAttribute("tabindex")){e.preventDefault();pick(t,true)}})}
Array.prototype.forEach.call(document.querySelectorAll("img"),function(i){if(!i.getAttribute("src")){i.setAttribute("data-kumi-empty","");i.setAttribute("src","data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==")}});
document.addEventListener("submit",function(e){e.preventDefault()},true);
document.addEventListener("keydown",function(e){if(e.key==="Escape")post({type:"escape"});else if((e.metaKey||e.ctrlKey)&&String(e.key).toLowerCase()==="z"){e.preventDefault();post({type:e.shiftKey?"redo":"undo"})}});
var last=0;function h(){var v=Math.ceil(root?root.getBoundingClientRect().bottom+window.scrollY+(parseFloat(getComputedStyle(root).marginBottom)||0):document.body.scrollHeight);if(v!==last){last=v;post({type:"height",h:v})}report()}
if(window.ResizeObserver)new ResizeObserver(h).observe(root||document.body);window.addEventListener("load",h);h();})();</script>`;
}

/**
 * 放进 <style> 的文字：「</style」写成「<\/style」（与 lp-editor-core exportDocument 一致）。
 * 编译样式里有 class 的任意值（content-['…'] 等），不转义的话能提前结束样式、在帧里插脚本。
 */
export const styleText = (css: string): string => css.replace(/<\/style/gi, "<\\/style");
const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** 一块的帧文档：编译好的样式 + 画布附加样式 + 这一块 + 桥接脚本 */
export function frameDocument(o: { html: string; css: string; canvasCss: string; frame: string; lang: string; bodyClass: string }): string {
  return `<!doctype html><html lang="${attr(o.lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styleText(o.css)}</style><style>${styleText(o.canvasCss)}</style></head><body class="${attr(o.bodyClass)}">${o.html}${bridgeScript(o.frame)}</body></html>`;
}

export type FrameMessage = { kumiWf: string } & ({ type: "pick"; path: number[]; rect: Rect; kbd?: boolean } | { type: "rect"; rect: Rect } | { type: "height"; h: number } | { type: "escape" } | { type: "undo" } | { type: "redo" });
export type Rect = { x: number; y: number; w: number; h: number };

/** 帧发来的消息：形状不对的一律不认（帧里只有线框内容，脚本被服务端校验拦掉，这里再防一层） */
export function frameMessage(data: unknown): FrameMessage | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (typeof m.kumiWf !== "string") return null;
  const isRect = (r: unknown): r is Rect => !!r && typeof r === "object" && ["x", "y", "w", "h"].every((k) => Number.isFinite((r as Record<string, unknown>)[k]));
  if (m.type === "pick" && Array.isArray(m.path) && m.path.every((n) => Number.isInteger(n) && n >= 0) && isRect(m.rect)) return m as FrameMessage;
  if (m.type === "rect" && isRect(m.rect)) return m as FrameMessage;
  if (m.type === "height" && Number.isFinite(m.h) && (m.h as number) >= 0) return m as FrameMessage;
  if (m.type === "escape" || m.type === "undo" || m.type === "redo") return m as FrameMessage;
  return null;
}
