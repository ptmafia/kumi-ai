/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（旧的 src/style.css 在 M3 删除前豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components
 *   5. <iframe 只能出现在资产预览组件里，必须 sandbox="allow-scripts"，不能出现 allow-same-origin
 *   6. 新代码只用设计 tokens：不用 Tailwind 自带的调色板、字号、阴影，圆角只用刻度里的几档
 * 规则 4（删除类操作必须走 ConfirmDialog）是启发式规则，M3 启用。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = new URL("../", import.meta.url).pathname;
const SRC = join(ROOT, "src");
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}
const files = walk(SRC).map((p) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") }));

const COLOR_EXEMPT = new Set(["src/styles/tokens.css", "src/style.css"]);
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

test("规则 3：不能再引用 @ptengine/design-components", () => {
  const all = [...files, ...walk(join(ROOT, "tests")).map((p) => ({ p: relative(ROOT, p), s: readFileSync(p, "utf8") }))];
  const bad = all
    .filter((f) => f.p !== "tests/design-lint.test.ts" && f.s.includes("@ptengine/design-components"))
    .map((f) => f.p);
  assert.deepEqual(bad, []);
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["@ptengine/design-components"], undefined);
});

// M1 新增资产预览与缩略图组件时，把它们的路径加进这个集合
const IFRAME_ALLOWED = new Set(["src/components/ArtifactPanel.tsx", "src/components/AssetFrame.tsx"]);

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  const bad: string[] = [];
  for (const f of files) {
    const code = f.s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    if (/allow-same-origin/.test(code)) bad.push(`${f.p}: 出现 allow-same-origin`);
    if (!/<iframe\b/.test(code)) continue;
    if (!IFRAME_ALLOWED.has(f.p)) {
      bad.push(`${f.p}: 不允许在这里使用 iframe`);
      continue;
    }
    // 逐个匹配而不是整份文件"有没有出现过"：文件里有多个 <iframe 时，少写一次
    // sandbox="allow-scripts" 也会被前一种写法放过。
    const iframeCount = (code.match(/<iframe\b/g) ?? []).length;
    const sandboxCount = (code.match(/sandbox="allow-scripts"/g) ?? []).length;
    if (iframeCount !== sandboxCount)
      bad.push(`${f.p}: ${iframeCount} 个 <iframe，只有 ${sandboxCount} 个带 sandbox="allow-scripts"`);
  }
  assert.deepEqual(bad, []);
});

/**
 * 规则 6 的扫描范围。M1–M3 新增页面放进 src/features/** 后自动纳入；
 * 旧页面删除后，改为扫描整个 src。
 */
const NEW_CODE = {
  dirs: ["src/app/", "src/features/", "src/components/ui/"],
  files: new Set(
    ["StatusPill", "PageHeader", "EmptyState", "ConfirmDialog", "Drawer", "SearchInput", "CopyButton", "JsonView", "AgentAvatar", "AssetFrame"].map(
      (n) => `src/components/${n}.tsx`,
    ),
  ),
};
const isNewCode = (p: string) => /\.tsx?$/.test(p) && (NEW_CODE.files.has(p) || NEW_CODE.dirs.some((d) => p.startsWith(d)));

const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR_UTIL = "bg|text|border(?:-[xytrblse])?|ring|outline|fill|stroke|from|via|to|divide|placeholder|caret|decoration|shadow";
const RULE6: [RegExp, string][] = [
  // neutral-bg / neutral-fg 是我们自己的 token：只拦后面跟数字的调色板写法
  [new RegExp(`^(?:${COLOR_UTIL})-(?:${PALETTE})-\\d{2,3}(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [new RegExp(`^(?:${COLOR_UTIL})-(?:white|black)(?:/\\d+)?$`), "Tailwind 调色板，改用 tokens 里的语义色"],
  [/^text-(?:xs|sm|base|lg|xl|[2-9]xl)(?:\/.+)?$/, "Tailwind 字号，改用字阶类 text-micro/caption/ui/body/heading/title-sm/title/display"],
  [/^shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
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
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    )
      out.push({ text: node.text, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

test("规则 6 的匹配器：拦住 Tailwind 自带的调色板、字号、阴影和刻度外圆角，放过我们的 tokens", () => {
  const flagged = (t: string) => rule6Violation(t) !== null;
  const bad = ["bg-blue-500", "text-gray-700/50", "hover:border-red-200", "border-t-slate-100", "ring-white", "bg-black/40"]
    .concat(["text-sm", "md:text-2xl", "text-base/7", "shadow", "shadow-md", "hover:shadow-lg", "shadow-inner"])
    .concat(["rounded-2xl", "rounded-[6px]", "rounded-t-[4px]", "rounded", "rounded-t", "rounded-3xl", "!rounded-4xl"]);
  for (const t of bad) assert.ok(flagged(t), `应该拦住 ${t}`);
  const ok = ["bg-neutral-bg", "text-neutral-fg", "bg-surface", "text-ink-3", "text-ui", "text-title-sm", "text-accent-ink"]
    .concat(["shadow-focus", "shadow-focus-err", "shadow-pop", "shadow-composer", "shadow-none", "focus-visible:shadow-focus"])
    .concat(["rounded-xs", "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full", "rounded-l-none", "rounded-t-md"])
    .concat(["before:rounded-r-full", "rounded-tl-lg", "[&>*:not(:first-child)]:rounded-l-none"])
    .concat(["transition-[border-color,box-shadow]", "[&_svg:not([class*='size-'])]:size-4", "border-border-strong", "drop-shadow-none"]);
  for (const t of ok) assert.ok(!flagged(t), `不应拦住 ${t}`);
});

test("规则 6：新代码只用设计 tokens（调色板、字号、阴影、圆角）", () => {
  const scanned = files.filter((f) => isNewCode(f.p));
  assert.ok(scanned.length >= 40, `扫描范围异常：只找到 ${scanned.length} 个文件`);
  const bad: string[] = [];
  for (const f of scanned)
    for (const { text, line } of stringLiterals(f.p, f.s))
      for (const token of text.split(/\s+/).filter(Boolean)) {
        const why = rule6Violation(token);
        if (why) bad.push(`${f.p}:${line}: ${token}（${why}）`);
      }
  assert.deepEqual(bad, []);
});
