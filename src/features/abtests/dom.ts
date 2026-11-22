// 版本 B 编辑用到的几处 DOM 读取（计划 2026-11-22-ptengine-native Task 20）：外壳（两版共用的部分）、顶层区块、两版都有的按钮。
// 与服务端 server/abtests/variant.ts 的口径一致：版本 B 只存 <body> 里的区块；<head>（主题、字体、SEO、代码标签）与 <html>/<body> 的属性两版共用。

/** 外壳：去掉 <body> 里面的内容剩下的部分。版本 B 里一步编辑改动了它 = 动了两版共用的东西（字体、主题颜色……） */
export function shellOf(html: string): string {
  return html.replace(/(<body\b[^>]*>)[\s\S]*(<\/body>)/i, "$1$2");
}

/** 这个元素所在的顶层区块（<body> 的直接子元素）的 data-pt-id；找不到为 null */
export function topBlockOf(doc: Document | null | undefined, id: string): string | null {
  if (!doc) return null;
  let el = doc.querySelector(`[data-pt-id="${CSS.escape(id)}"]`);
  while (el && el.parentElement && el.parentElement !== doc.body) el = el.parentElement;
  return el && el.parentElement === doc.body ? el.getAttribute("data-pt-id") : null;
}

/**
 * 画布帧里一个元素所在的顶层区块：编辑器的帧里区块外面可能还包着几层，所以按「哪个祖先（含自己）是顶层区块」认；
 * roots：顶层区块的 data-pt-id（图层树的根）。找不到为 null
 */
export function blockIn(doc: Document | null | undefined, id: string, roots: ReadonlySet<string>): string | null {
  let el: Element | null = doc?.querySelector(`[data-pt-id="${CSS.escape(id)}"]`) ?? null;
  while (el) {
    const pid = el.getAttribute("data-pt-id");
    if (pid && roots.has(pid)) return pid;
    el = el.parentElement;
  }
  return null;
}

/** 一个顶层区块的整段 HTML（「还原成原版」「和原版对照」）；没有为 null */
export function blockHtml(source: string, id: string): string | null {
  const doc = new DOMParser().parseFromString(source, "text/html");
  const el = Array.from(doc.body.children).find((c) => c.getAttribute("data-pt-id") === id);
  return el ? el.outerHTML : null;
}

/** 页面里有没有 Kumi 表单（目标可选「Kumi 表单提交」） */
export const hasKumiForm = (html: string) => html.includes('data-pt-component-id="kumi-form"');

/**
 * 能当转化目标的按钮（[data-pt-type="button"]）：名字取图层名，没有就取文字（最多 40 字）。
 * 跳过只在一个版本里有的区块（版本 B 新增 / 删掉的块）里的按钮——目标要两个版本里都有，才比得出达成率。
 */
export function ctaButtons(html: string, skipBlocks: ReadonlySet<string>): { id: string; label: string }[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: { id: string; label: string }[] = [];
  for (const el of Array.from(doc.querySelectorAll('[data-pt-type="button"][data-pt-id]'))) {
    const id = el.getAttribute("data-pt-id")!;
    const top = topBlockOf(doc, id);
    if (top && skipBlocks.has(top)) continue;
    const label = (el.getAttribute("data-pt-name") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (label && !out.some((o) => o.id === id)) out.push({ id, label });
  }
  return out;
}
