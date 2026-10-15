/**
 * design-lint 规则 16（点击目标，界面扫描 I7）用的静态检查：找出自己写的 <button>、排成块的 <a>、tabIndex={0} 的元素、
 * role=button / tab / radio / switch / menuitem / option 的元素里，
 * 按类名估出来高或宽 < 32px、又没有 hit-area（src/styles/base.css）的那些。
 *
 * 估法（只看静态类名，条件分支里的类名一起算）：
 *   - 写了 h-N / size-N / h-[Npx] / min-h-N：按写的算；没写高度时按「行高 + 上下内边距」估（text-micro 16、caption 18、其余 20）；
 *   - 宽度只看 size-N / w-N / w-[Npx]（没写宽度的按内容撑开，不判断）；
 *   - w-full / flex-1 的整行按钮（列表行）只看高度。
 * 用了 hit-area 的元素必须是定位元素（类名里有 relative / absolute / fixed / sticky），而且不能再用 before: 画别的东西。
 * 豁免：写 data-hit-exempt="<英文短标识>"（界面文案扫描不收中文属性），原因写在旁边的注释里，例如图片缩略图本来就大。
 */
import ts from "typescript";

const ROLES = new Set(["button", "tab", "radio", "switch", "menuitem", "menuitemradio", "menuitemcheckbox", "option"]);
const LINE: Record<string, number> = { "text-micro": 16, "text-caption": 18 };
const px = (tok: string): number | null => {
  const m = tok.match(/^(?:h|size|min-h|w|min-w)-(?:\[(\d+(?:\.\d+)?)px\]|(\d+(?:\.\d+)?)|(px))$/);
  if (!m) return null;
  if (m[1]) return Number(m[1]);
  if (m[3]) return 1;
  return Number(m[2]) * 4;
};
const pad = (toks: string[], axis: "y" | "x"): number => {
  let v = 0;
  for (const t of toks) {
    const m = t.match(new RegExp(`^(?:p|p${axis})-(\\d+(?:\\.\\d+)?|px)$`));
    if (m) v = Math.max(v, m[1] === "px" ? 1 : Number(m[1]) * 4);
  }
  return v;
};

/**
 * 类名里的全部静态字符串（字符串字面量、模板字符串的各段），条件分支一起算；引用同一文件里的常量（const row = "…"）时展开它。
 * 带变体前缀（hover:、sm: …）的类不参与估算。
 */
function classTokens(init: ts.Node | undefined, consts: Map<string, ts.Node>, seen = new Set<string>()): string[] {
  if (!init) return [];
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && consts.has(n.text) && !seen.has(n.text)) {
      seen.add(n.text);
      out.push(...classTokens(consts.get(n.text), consts, seen));
    } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.push(n.text);
    else if (ts.isTemplateExpression(n)) {
      out.push(n.head.text);
      n.templateSpans.forEach((s) => {
        visit(s.expression);
        out.push(s.literal.text);
      });
    } else ts.forEachChild(n, visit);
  };
  visit(init);
  return out.join(" ").split(/\s+/).filter(Boolean);
}

export type HitViolation = string;

export function smallTargets(path: string, source: string): HitViolation[] {
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: HitViolation[] = [];
  // 文件里的常量（顶层与函数里的 const X = 字符串 / 模板 / cn(…)）：类名常写成 const row = "…"
  const consts = new Map<string, ts.Node>();
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && !ts.isArrowFunction(n.initializer) && !ts.isFunctionExpression(n.initializer)) consts.set(n.name.text, n.initializer);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sf);
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const attr = (name: string) => attrs.find((a) => a.name.getText(sf) === name);
      const role = attr("role")?.initializer;
      const roleText = role && ts.isStringLiteral(role) ? role.text : null;
      // 只看自己写的原生元素（小写标签）：组件（Button、DropdownMenuItem…）在各自的文件里管；SVG 里的 <g>、可聚焦的表格行 <tr> 不在这条规则里
      const intrinsic = /^[a-z]/.test(tag) && tag !== "g" && tag !== "tr";
      const tabbable = attr("tabIndex")?.initializer?.getText(sf) === "{0}";
      // 链接只看排成块的（flex / block / truncate…）：句子里的行内文字链接不在这条规则里（WCAG 2.5.8 的例外）
      const blockLink = tag === "a" && /\b(flex|inline-flex|block|inline-block|grid|truncate)\b/.test(attr("className")?.initializer?.getText(sf) ?? "");
      const interactive = intrinsic && (tag === "button" || blockLink || tabbable || (roleText !== null && ROLES.has(roleText)));
      if (interactive && !attr("data-hit-exempt")) {
        const all = classTokens(attr("className")?.initializer, consts);
        const base = all.filter((t) => !t.includes(":"));
        const line = `${path}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
        const hit = all.includes("hit-area");
        if (hit) {
          if (!base.some((t) => /^(relative|absolute|fixed|sticky)$/.test(t))) out.push(`${line} 用了 hit-area 但不是定位元素（加 relative）`);
          if (all.some((t) => /(^|:)before:/.test(t))) out.push(`${line} 用了 hit-area 又用 before: 画别的东西`);
          // 自己裁内容的元素会把伪元素一起裁掉，命中区不起作用：把 truncate / overflow-hidden 放到里面的 span 上
          if (base.some((t) => /^(truncate|overflow-hidden|overflow-clip|overflow-auto|overflow-x-auto|overflow-y-auto|line-clamp-\d+)$/.test(t))) out.push(`${line} 用了 hit-area 又裁内容（truncate / overflow-*），伪元素被裁掉：把裁切放到里面的 span 上`);
        } else if (!base.includes("hidden") || all.some((t) => /:(flex|inline-flex|block|inline-block|grid)$/.test(t))) {
          // 高：显式高度优先，其次估「行高 + 上下内边距」
          const heights = base.filter((t) => /^(h|size|min-h)-/.test(t)).map(px).filter((v): v is number => v !== null);
          const textTok = base.find((t) => t in LINE);
          const lineH = textTok ? LINE[textTok] : 20;
          const h = heights.length ? Math.max(...heights) : lineH + 2 * pad(base, "y");
          const widths = base.filter((t) => /^(size|w|min-w)-/.test(t)).map(px).filter((v): v is number => v !== null && v > 0);
          const w = widths.length ? Math.max(...widths) : Infinity;
          if (h < 32 || w < 32) out.push(`${line} <${tag}${roleText ? ` role="${roleText}"` : ""}> 约 ${w === Infinity ? "auto" : w}×${h}px，加 hit-area（或写 data-hit-exempt="<英文短标识>" 并在旁边注释原因）`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/**
 * design-lint 规则 17（界面扫描 I1）：吸底的元素（sticky / fixed + bottom-*）里放的是操作（保存栏、按钮行），提示（toast）要避开它们——
 * 提示的量法只认 data-sticky-actions（src/components/ui/sonner.tsx 的 BARS），所以这样的元素都要标上；确实没有操作的写 data-sticky-actions-exempt="原因"。
 */
export function unmarkedStickyBottoms(path: string, source: string): string[] {
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const consts = new Map<string, ts.Node>();
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute);
      const has = (name: string) => attrs.some((a) => a.name.getText(sf) === name);
      const base = classTokens(attrs.find((a) => a.name.getText(sf) === "className")?.initializer, consts).filter((t) => !t.includes(":"));
      const pinned = base.some((t) => t === "sticky" || t === "fixed") && base.some((t) => /^bottom-/.test(t));
      if (pinned && !has("data-sticky-actions") && !has("data-sticky-actions-exempt") && !has("data-composer-root"))
        out.push(`${path}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1} 吸底元素没标 data-sticky-actions`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
