// 走查共用的几何检查（在页面里用 page.evaluate(geometry) 跑）：页面与会话正文列不横向滚动、卡片在正文列内、
// 卡片里的文字不被裁掉（带 title 的 truncate 单行可以省略）、图表宽度等于容器。卡片包括交互卡片、确认卡、提问卡、应用工具界面。
// 回复下面的操作行：不出窗口与正文列，按钮不用滑动就整个看得见。
// 回复下面的操作行：不出窗口与正文列，按钮不用滑动就整个看得见。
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
  // 回复下面的操作行（第七轮真实模型走查：420px 宽时「存到资产库」被裁、「重新生成」「评估…」出了窗口）：
  // 行本身在窗口与正文列内；放不下时它自己是横向滚动容器（overflow-x auto / scroll），不把页面撑宽；
  // 按钮不能只靠滑动才够得着（行的滚动条是藏起来的，鼠标用户发现不了）：没滑动时每个按钮都整个在行里、不在淡出的边缘里
  for (const row of col.querySelectorAll('[data-message-actions="true"]')) {
    const rb = row.getBoundingClientRect();
    if (!rb.width) continue;
    const label = `回复操作行（${Math.round(rb.left)}–${Math.round(rb.right)}）`;
    if (rb.left < -1 || rb.right > innerWidth + 1) bad.push(`${label}出了窗口（宽 ${innerWidth}）`);
    if (rb.left < colBox.left - 1 || rb.right > colBox.right + 1) bad.push(`${label}出了正文列（${Math.round(colBox.left)}–${Math.round(colBox.right)}）`);
    const ox = getComputedStyle(row).overflowX;
    const scrolls = row.scrollWidth > row.clientWidth + 1 && (ox === "auto" || ox === "scroll");
    if (row.scrollWidth > row.clientWidth + 1 && !scrolls) bad.push(`${label}内容溢出但不能横向滑动（overflow-x: ${ox}）`);
    for (const b of row.querySelectorAll("button")) {
      const r = b.getBoundingClientRect();
      if (!r.width) continue;
      const inside = r.left >= rb.left - 1 && r.right <= rb.right + 1 && r.left >= -1 && r.right <= innerWidth + 1;
      // scroll-fade-x 在有得滑时右边 28px 淡出：按钮压进淡出区也算看不清
      const faded = scrolls && row.scrollLeft < 1 && r.right > rb.right - 28;
      const name = b.textContent.trim() || b.getAttribute("title") || b.getAttribute("aria-label") || "按钮";
      if (!inside) bad.push(`${label}的按钮「${name}」${scrolls ? "要滑动才够得着" : "被裁掉、也滑不到"}（${Math.round(r.left)}–${Math.round(r.right)}）`);
      else if (faded) bad.push(`${label}的按钮「${name}」在淡出的边缘里（${Math.round(r.left)}–${Math.round(r.right)}）`);
    }
  }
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
