// 走查共用的几何检查（在页面里用 page.evaluate(geometry) 跑）：页面与会话正文列不横向滚动、卡片在正文列内、
// 卡片里的文字不被裁掉（带 title 的 truncate 单行可以省略）、图表宽度等于容器。卡片包括交互卡片、确认卡、提问卡、应用工具界面。
export function geometry() {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  const col = document.querySelector("[data-transcript]");
  if (!col) return ["找不到会话正文列"];
  const colBox0 = col.getBoundingClientRect();
  /** 超出正文列右边的元素（最深的几个），方便定位 */
  const offenders = () =>
    [...col.querySelectorAll("*")]
      .map((el) => ({ el, right: el.getBoundingClientRect().right }))
      .filter((x) => x.right > colBox0.right + 1)
      .sort((a, b) => b.right - a.right)
      .slice(0, 4)
      .map(({ el, right }) => `${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "").split(" ").slice(0, 4).join(".")}「${(el.textContent || "").trim().slice(0, 24)}」→${Math.round(right)}`)
      .join(" ; ");
  if (col.scrollWidth > col.clientWidth + 1) bad.push(`正文列横向溢出 ${col.scrollWidth}>${col.clientWidth}：${offenders()}`);
  let scroller = col.parentElement;
  while (scroller && getComputedStyle(scroller).overflowY === "visible") scroller = scroller.parentElement;
  if (scroller && scroller.scrollWidth > scroller.clientWidth + 1) bad.push(`会话滚动区横向溢出 ${scroller.scrollWidth}>${scroller.clientWidth}`);
  const colBox = col.getBoundingClientRect();
  for (const card of col.querySelectorAll("[data-card],[data-approval],[data-question],[data-app-view],[data-review-result]")) {
    const name = card.getAttribute("aria-label") || card.getAttribute("data-card") || "卡片";
    const box = card.getBoundingClientRect();
    if (box.left < colBox.left - 1 || box.right > colBox.right + 1) bad.push(`「${name}」超出正文列（${Math.round(box.left)}–${Math.round(box.right)} vs ${Math.round(colBox.left)}–${Math.round(colBox.right)}）`);
    for (const el of card.querySelectorAll("*")) {
      if (el.closest("svg") || el.tagName === "IFRAME") continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || el.closest(".sr-only")) continue;
      const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasText) continue;
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      const allowed = el.classList.contains("truncate") && el.getAttribute("title");
      if (!allowed && cs.display !== "inline" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push(`「${name}」里的文字被裁掉：${el.tagName.toLowerCase()} 「${el.textContent.trim().slice(0, 30)}」 ${el.scrollWidth}>${el.clientWidth}`);
      if (r.right > box.right + 1) bad.push(`「${name}」里的文字超出卡片：「${el.textContent.trim().slice(0, 30)}」`);
      if (allowed === null && el.classList.contains("truncate") && el.scrollWidth > el.clientWidth + 1) bad.push(`「${name}」里省略的文字没有完整的 title：「${el.textContent.trim().slice(0, 30)}」`);
    }
    for (const svg of card.querySelectorAll('svg[role="img"]')) {
      const host = svg.parentElement.getBoundingClientRect();
      const w = svg.getBoundingClientRect().width;
      if (Math.abs(w - host.width) > 2) bad.push(`「${name}」图表宽 ${Math.round(w)} ≠ 容器 ${Math.round(host.width)}`);
    }
    for (const legend of card.querySelectorAll('[aria-label="图例"],[aria-label="Legend"],[aria-label="凡例"]')) {
      const l = legend.getBoundingClientRect();
      if (l.right > box.right + 1) bad.push(`「${name}」图例溢出`);
    }
  }
  return bad;
}
