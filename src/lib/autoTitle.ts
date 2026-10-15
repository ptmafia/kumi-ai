/**
 * 截断的文字悬停看全文（设计走查 D-04，docs/ui-patterns.md「截断」）：
 * 名称、描述、下拉里选中的值经常用 truncate / line-clamp 截断，但不少地方没写 title，鼠标用户看不到全文
 * （键盘与读屏读的是完整的 DOM 文本，不受影响）。全局在 pointerover 时检查目标及其上两层：
 * 真的被截断、又没有自己的 title 时，补上 title = 当前文字；之后文字变了或放得下了，更新或去掉自动补的那个。
 * 调用方自己写的 title（往往比显示的文字更完整，例如完整时间）一律不碰。
 *
 * 界面扫描 M4（502 处截断没有全文提示）：只在悬停时补，键盘用户（Tab 到截断的链接 / 按钮）与扫描都看不到。
 * 现在页面一变（增删节点、文字变化，停下来 200ms 后在空闲时）、窗口一变就把页面上截断的文字（truncate / line-clamp / 下拉里选中的值）都补上 title；
 * 悬停与获得焦点时再按当时的样子校一次。
 */
/** 会截断文字的元素：truncate、line-clamp-N、下拉里选中的值（Radix Select 的 select-value 由触发按钮的类截断） */
export const TRUNCATING = '.truncate, [class*="line-clamp-"], [data-slot="select-value"]';
type Box = { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };
type Style = { textOverflow: string; overflowX: string; webkitLineClamp?: string };
type TitleEl = { innerText: string; getAttribute(k: string): string | null; setAttribute(k: string, v: string): void; removeAttribute(k: string): void };

const AUTO = "data-auto-title";

export function truncatedText(box: Box, style: Style): boolean {
  const clamp = !!style.webkitLineClamp && style.webkitLineClamp !== "none";
  // 多行截断与单行省略可能同时写着（line-clamp-2 + 宽屏 truncate）：哪个方向被裁了都算
  if (clamp && box.scrollHeight > box.clientHeight + 1) return true;
  return style.textOverflow === "ellipsis" && (style.overflowX === "hidden" || style.overflowX === "clip") && box.scrollWidth > box.clientWidth + 1;
}

export function refreshAutoTitle(el: TitleEl, truncated: boolean): void {
  const title = el.getAttribute("title");
  const auto = el.getAttribute(AUTO);
  if (title !== null && auto === null) return; // 调用方自己写的
  // 自动补过之后调用方又自己写了 title（和补的那份不一样）：交还给调用方，不再管
  if (auto !== null && title !== auto) {
    el.removeAttribute(AUTO);
    return;
  }
  const text = el.innerText.trim().replace(/\s+/g, " ");
  if (truncated && text) {
    if (title === text) return; // 没变：不写（页面一变就扫，避免无谓的写）
    el.setAttribute("title", text);
    el.setAttribute(AUTO, text);
  } else if (auto !== null) {
    el.removeAttribute("title");
    el.removeAttribute(AUTO);
  }
}

/** 量一个元素现在是不是被截断了；下拉里选中的值：它自己不裁，裁的是触发按钮的 line-clamp，按它的盒子比 */
function measure(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  if (el.dataset.slot === "select-value") return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  return truncatedText(el, { textOverflow: cs.textOverflow, overflowX: cs.overflowX, webkitLineClamp: cs.webkitLineClamp });
}

/** 页面上所有会截断的元素过一遍：截断了补 title，放得下了去掉自动补的（先全部量完再写，避免读写交替反复排版） */
export function scanAutoTitles(root: ParentNode): number {
  const els = [...root.querySelectorAll<HTMLElement>(TRUNCATING)].filter((el) => !el.closest("[data-no-auto-title], .sr-only, [aria-hidden=true]"));
  const states = els.map((el) => (el.getClientRects().length ? measure(el) : false));
  let n = 0;
  els.forEach((el, i) => {
    // 选中的值本身 pointer-events: none，悬停提示要挂在触发按钮上
    const target = el.dataset.slot === "select-value" ? (el.closest<HTMLElement>('[data-slot="select-trigger"]') ?? el) : el;
    if (states[i] || target.hasAttribute(AUTO)) {
      refreshAutoTitle(target, states[i]);
      if (states[i]) n++;
    }
  });
  return n;
}

export function installAutoTitle(doc: Document = document): () => void {
  // 页面停下来 200ms 后再扫（防抖：流式回复时一直在变，等它停）；扫在浏览器空闲时做，不挡输入与动画
  let timer = 0;
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  const run = () => scanAutoTitles(doc.body);
  const schedule = () => {
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 500 });
      else run();
    }, 200);
  };
  const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
  if (doc.body && mo) mo.observe(doc.body, { childList: true, subtree: true, characterData: true });
  window.addEventListener("resize", schedule);
  schedule();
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
  doc.addEventListener("focusin", onOver);
  return () => {
    doc.removeEventListener("pointerover", onOver);
    doc.removeEventListener("focusin", onOver);
    window.removeEventListener("resize", schedule);
    mo?.disconnect();
    if (timer) window.clearTimeout(timer);
  };
}
