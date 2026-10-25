// 参考表格单元格里的行内 Markdown → HTML（只认 `code`、**粗体**、[文字](地址)、<br> 与锚点 <span id>；其余一律转义）。
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function inlineMd(src: string): string {
  const keep: string[] = [];
  const hold = (html: string) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = src
    .replace(/<span id="([A-Za-z0-9_.:-]+)"><\/span>/g, (_m, id: string) => hold(`<span id="${esc(id)}"></span>`))
    .replace(/<br\s*\/?>/g, () => hold("<br>"))
    .replace(/\\\|/g, "|");
  s = s.replace(/`([^`]+)`/g, (_m, c: string) => hold(`<code>${esc(c)}</code>`));
  s = esc(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, text: string, href: string) => `<a href="${href.replace(/"/g, "%22")}">${text}</a>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => keep[Number(i)]);
}

/** 多段文字：空行分段，段内行内 Markdown */
export const blockMd = (src: string): string =>
  src
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${inlineMd(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
