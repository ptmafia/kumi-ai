/**
 * 截断的文字悬停看全文（设计走查 D-04，docs/ui-patterns.md「截断」）：
 * 名称、描述、下拉里选中的值经常用 truncate / line-clamp 截断，但不少地方没写 title，鼠标用户看不到全文
 * （键盘与读屏读的是完整的 DOM 文本，不受影响）。全局在 pointerover 时检查目标及其上两层：
 * 真的被截断、又没有自己的 title 时，补上 title = 当前文字；之后文字变了或放得下了，更新或去掉自动补的那个。
 * 调用方自己写的 title（往往比显示的文字更完整，例如完整时间）一律不碰。
 */
type Box = { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };
type Style = { textOverflow: string; overflowX: string; webkitLineClamp?: string };
type TitleEl = { innerText: string; getAttribute(k: string): string | null; setAttribute(k: string, v: string): void; removeAttribute(k: string): void };

const AUTO = "data-auto-title";

export function truncatedText(box: Box, style: Style): boolean {
  const clamp = !!style.webkitLineClamp && style.webkitLineClamp !== "none";
  if (clamp) return box.scrollHeight > box.clientHeight + 1;
  return style.textOverflow === "ellipsis" && (style.overflowX === "hidden" || style.overflowX === "clip") && box.scrollWidth > box.clientWidth + 1;
}

export function refreshAutoTitle(el: TitleEl, truncated: boolean): void {
  const own = el.getAttribute("title") !== null && el.getAttribute(AUTO) === null;
  if (own) return;
  const text = el.innerText.trim().replace(/\s+/g, " ");
  if (truncated && text) {
    el.setAttribute("title", text);
    el.setAttribute(AUTO, "");
  } else if (el.getAttribute(AUTO) !== null) {
    el.removeAttribute("title");
    el.removeAttribute(AUTO);
  }
}

export function installAutoTitle(doc: Document = document): () => void {
  const onOver = (e: Event) => {
    let el = e.target instanceof HTMLElement ? e.target : null;
    for (let i = 0; el && i < 3; i++, el = el.parentElement) {
      const cs = getComputedStyle(el);
      const truncated = truncatedText(el, { textOverflow: cs.textOverflow, overflowX: cs.overflowX, webkitLineClamp: cs.webkitLineClamp });
      if (truncated || el.hasAttribute(AUTO)) {
        refreshAutoTitle(el, truncated);
        if (truncated) return;
      }
    }
  };
  doc.addEventListener("pointerover", onOver, { passive: true });
  return () => doc.removeEventListener("pointerover", onOver);
}
