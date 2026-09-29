/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（M3 删掉了旧 style.css，不再有豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components，也不能再依赖 next-themes（M0 移除，M3 起连 lockfile 一起守）
 *   4. 带 danger 按钮的文件必须 import ConfirmDialog（启发式，可以逐项豁免）
 *   5. <iframe 只能出现在资产组件里，必须 sandbox="allow-scripts"，不能出现 allow-same-origin
 *   6. 整个 src 只用设计 tokens：不用 Tailwind 自带的调色板、字号、阴影，圆角只用刻度里的几档，也不用 M3 删掉的旧别名
 *   7. 旧页面与兼容层已经删除：没有文件再引用 .legacy-page、LegacyPage、legacyNavigate、components/common、style.css
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = new URL("../", import.meta.url).pathname;
const SRC = join(ROOT, "src");
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
const read = (p: string) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") });
const files = walk(SRC).map(read);
const code = files.filter((f) => /\.tsx?$/.test(f.p));

const COLOR_EXEMPT = new Set(["src/styles/tokens.css"]);
// # 后跟 3/4/6/8 位十六进制，并且前面不是 & 或字母数字（避免误伤 HTML 实体 &#123; 与 URL 片段）
const HEX = /(^|[^&\w])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/;
const FUNC = /\b(?:rgba?|hsla?)\(/;

test("规则 1：色值字面量只能出现在 tokens.css", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (COLOR_EXEMPT.has(f.p)) continue;
    f.s.split("\n").forEach((line, i) => {
      if (HEX.test(line) || FUNC.test(line)) bad.push(`${f.p}:${i + 1}: ${line.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(bad, [], "改用 tokens.css 里的语义变量或 Tailwind 语义类");
});

test("规则 2：不能用任意字号 text-[Npx]", () => {
  const bad: string[] = [];
  for (const f of files.filter((x) => x.p.endsWith(".tsx"))) {
    f.s.split("\n").forEach((line, i) => {
      if (/\btext-\[\d+(?:\.\d+)?(?:px|rem)\]/.test(line)) bad.push(`${f.p}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], "只用字阶类：text-micro/caption/ui/body/heading/title-sm/title/display");
});

test("规则 3：不能再引用 @ptengine/design-components 或 next-themes（源码、测试、脚本、依赖、lockfile）", () => {
  const all = [...files, ...walk(join(ROOT, "tests")).map(read), ...readdirSync(join(ROOT, "scripts")).map((n) => read(join(ROOT, "scripts", n)))];
  const bad = all.filter((f) => f.p !== "tests/design-lint.test.ts" && /@ptengine\/design-components|next-themes/.test(f.s)).map((f) => f.p);
  assert.deepEqual(bad, []);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  for (const dep of ["@ptengine/design-components", "next-themes"]) {
    assert.equal(pkg.dependencies?.[dep], undefined, dep);
    assert.equal(pkg.devDependencies?.[dep], undefined, dep);
  }
  assert.doesNotMatch(readFileSync(join(ROOT, "pnpm-lock.yaml"), "utf8"), /@ptengine\/design-components|next-themes/);
});

/**
 * 规则 4（spec §18.2 第 4 条）：删除类操作必须经过 ConfirmDialog。启发式：文件里有 danger / danger-soft 的按钮，
 * 就必须 import ConfirmDialog。豁免要写明原因。菜单里的"删除"项（DropdownMenuItem variant="destructive"）不在这条规则里：
 * 确认框常常由同一个 hook 在别的文件里渲染（agentActions、sessionActions），按文件检查会误报（裁定 M3-16）。
 */
const DANGER_BUTTON = /\bvariant(?:=\{?\s*|:\s*)["'](?:danger|danger-soft)["']/;
const CONFIRM_EXEMPT: Record<string, string> = {
  "src/components/ui/button.tsx": "danger variant 的定义本身",
};

test("规则 4 的匹配器：认得出 JSX 与 cva 两种写法，不误伤 destructive 菜单项", () => {
  for (const s of ['<Button variant="danger">', "<Button variant='danger-soft'>", '<Button variant={"danger"}>', 'buttonVariants({ variant: "danger" })'])
    assert.ok(DANGER_BUTTON.test(s), s);
  for (const s of ['<DropdownMenuItem variant="destructive">', '<Button variant="dangerous">', 'tone="danger"', '<Button variant="secondary">'])
    assert.ok(!DANGER_BUTTON.test(s), s);
});

test("规则 4：带 danger 按钮的文件必须 import ConfirmDialog", () => {
  const bad = code
    .filter((f) => !(f.p in CONFIRM_EXEMPT) && DANGER_BUTTON.test(f.s) && !/import\s*\{[^}]*\bConfirmDialog\b[^}]*\}\s*from\s*["']@\/components\/ConfirmDialog["']/.test(f.s))
    .map((f) => f.p);
  assert.deepEqual(bad, [], "删除类操作改走 ConfirmDialog；确实不需要确认的，把文件加进 CONFIRM_EXEMPT 并写明原因");
  for (const p of Object.keys(CONFIRM_EXEMPT)) assert.ok(existsSync(join(ROOT, p)), `豁免清单里的文件已经不存在：${p}`);
});

// 资产只能经 AssetFrame 渲染：会话里的分栏、新窗口、资产详情、资产库缩略图都用它（M3 删掉了旧 ArtifactPanel）
const IFRAME_ALLOWED = new Set(["src/components/AssetFrame.tsx"]);

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  const bad: string[] = [];
  for (const f of files) {
    const stripped = f.s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    if (/allow-same-origin/.test(stripped)) bad.push(`${f.p}: 出现 allow-same-origin`);
    if (!/<iframe\b/.test(stripped)) continue;
    if (!IFRAME_ALLOWED.has(f.p)) {
      bad.push(`${f.p}: 不允许在这里使用 iframe`);
      continue;
    }
    // 逐个匹配而不是整份文件"有没有出现过"：文件里有多个 <iframe 时，少写一次
    // sandbox="allow-scripts" 也会被前一种写法放过。
    const iframeCount = (stripped.match(/<iframe\b/g) ?? []).length;
    const sandboxCount = (stripped.match(/sandbox="allow-scripts"/g) ?? []).length;
    if (iframeCount !== sandboxCount) bad.push(`${f.p}: ${iframeCount} 个 <iframe，只有 ${sandboxCount} 个带 sandbox="allow-scripts"`);
  }
  assert.deepEqual(bad, []);
});

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR_UTIL = "bg|text|border(?:-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|divide|placeholder|caret|decoration|shadow|inset-shadow|drop-shadow";
/** M3 从 tokens.css 删掉的 shadcn 旧别名（M0 为旧页面保留的）。border-border-strong、text-accent-ink 这类新 token 不受影响。 */
const ALIAS =
  "background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|subtle-foreground|accent|accent-foreground|destructive|border|input|ring|sidebar(?:-[a-z-]+)?|chart-\\d";
const RULE6: [RegExp, string][] = [
  // neutral-bg / neutral-fg 是我们自己的 token：只拦后面跟数字的调色板写法
  [new RegExp(`^(?:${COLOR_UTIL})-(?:${PALETTE})-\\d{2,3}(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [new RegExp(`^(?:${COLOR_UTIL})-(?:white|black)(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [new RegExp(`^(?:${COLOR_UTIL})-(?:${ALIAS})(?:/\\d+)?$`), "M3 已删除的旧别名，改用 tokens 里的语义色（如 border-border-soft、text-ink-2）"],
  [/^text-(?:xs|sm|base|lg|xl|[2-9]xl)(?:\/.+)?$/, "Tailwind 字号，改用字阶类 text-micro/caption/ui/body/heading/title-sm/title/display"],
  [/^shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^(?:shadow|inset-shadow|drop-shadow)-\[/, "任意值阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^inset-shadow(?:-(?:2xs|xs|sm))?$|^drop-shadow(?:-(?:xs|sm|md|lg|xl|2xl))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
];
// 圆角是白名单：rounded-xs/sm/md/lg/xl/full（以及 none）和它们的方向变体（rounded-l-none、rounded-t-md）；
// 裸 rounded、rounded-2xl 以上和 rounded-[…] 任意值都不行
const RADIUS = /^rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee)(?=-|$))?(?:-(.+))?$/;
const RADIUS_OK = new Set(["xs", "sm", "md", "lg", "xl", "full", "none"]);
/** 去掉变体前缀（hover:、data-[state=open]:、[&_svg:not(...)]: …）和 ! 修饰，得到工具类本身。 */
function utilityOf(token: string): string {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[" || c === "(") depth++;
    else if (c === "]" || c === ")") depth--;
    else if (c === ":" && depth === 0) cut = i + 1;
  }
  return token.slice(cut).replace(/^!|!$/g, "");
}
function rule6Violation(token: string): string | null {
  const u = utilityOf(token);
  for (const [re, why] of RULE6) if (re.test(u)) return why;
  const r = RADIUS.exec(u);
  if (r && !RADIUS_OK.has(r[1] ?? "")) return "圆角不在刻度内，只用 rounded-xs/sm/md/lg/xl/full";
  return null;
}
/** 文件里所有字符串字面量（含 JSX 属性值与模板字符串的各段）：className、cva、cn 和 controlClass 这类常量都在其中。 */
function stringLiterals(path: string, source: string): { text: string; line: number }[] {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const out: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      out.push({ text: node.text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

test("规则 6 的匹配器：拦住 Tailwind 自带的调色板、字号、阴影、刻度外圆角和旧别名，放过我们的 tokens", () => {
  const flagged = (t: string) => rule6Violation(t) !== null;
  const bad = ["bg-blue-500", "text-gray-700/50", "hover:border-red-200", "border-t-slate-100", "ring-white", "bg-black/40", "ring-offset-white"]
    .concat(["text-sm", "md:text-2xl", "text-base/7", "shadow", "shadow-md", "hover:shadow-lg", "shadow-inner", "shadow-[0_1px_2px_black]", "drop-shadow-md", "inset-shadow-sm"])
    .concat(["rounded-2xl", "rounded-[6px]", "rounded-t-[4px]", "rounded", "rounded-t", "rounded-3xl", "!rounded-4xl"])
    .concat(["bg-accent", "text-accent", "border-border", "text-muted-foreground", "bg-primary", "text-destructive", "bg-sidebar-accent", "focus-visible:ring-ring"]);
  for (const t of bad) assert.ok(flagged(t), `应该拦住 ${t}`);
  const ok = ["bg-neutral-bg", "text-neutral-fg", "bg-surface", "text-ink-3", "text-ui", "text-title-sm", "text-accent-ink", "bg-accent-soft"]
    .concat(["shadow-focus", "shadow-focus-err", "shadow-pop", "shadow-composer", "shadow-none", "focus-visible:shadow-focus", "drop-shadow-none"])
    .concat(["rounded-xs", "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full", "rounded-l-none", "rounded-t-md"])
    .concat(["before:rounded-r-full", "rounded-tl-lg", "[&>*:not(:first-child)]:rounded-l-none"])
    .concat(["transition-[border-color,box-shadow]", "[&_svg:not([class*='size-'])]:size-4", "border-border-strong", "border-border-soft", "bg-selected"]);
  for (const t of ok) assert.ok(!flagged(t), `不应拦住 ${t}`);
});

test("规则 6：整个 src 只用设计 tokens（调色板、字号、阴影、圆角、旧别名）", () => {
  assert.ok(code.length >= 120, `扫描范围异常：只找到 ${code.length} 个 .ts/.tsx 文件`);
  const bad: string[] = [];
  for (const f of code)
    for (const { text, line } of stringLiterals(f.p, f.s))
      for (const token of text.split(/\s+/).filter(Boolean)) {
        const why = rule6Violation(token);
        if (why) bad.push(`${f.p}:${line}: ${token}（${why}）`);
      }
  assert.deepEqual(bad, []);
});

test("规则 7：旧页面与兼容层已经删除，没有残留引用（spec §19 M3）", () => {
  for (const p of ["src/style.css", "src/components/common.tsx", "src/components/Resources.tsx", "src/components/Settings.tsx", "src/components/Auth.tsx", "src/components/ArtifactPanel.tsx", "scripts/ui-audit-legacy.mjs"])
    assert.ok(!existsSync(join(ROOT, p)), `应该已经删除：${p}`);
  const bad = files.filter((f) => /legacy-page|LegacyPage|legacyNavigate|components\/common|style\.css/.test(f.s)).map((f) => f.p);
  assert.deepEqual(bad, []);
});
