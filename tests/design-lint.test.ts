/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（M3 删掉了旧 style.css，不再有豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components，也不能再依赖 next-themes（M0 移除，M3 起连 lockfile 一起守）
 *   4. 带 danger 按钮的文件必须 import ConfirmDialog（启发式，可以逐项豁免）
 *   5. <iframe 只能出现在资产组件里，必须 sandbox="allow-scripts"（AssetFrame 的无脚本模式是 sandbox=""），不能出现 allow-same-origin
 *   6. 整个 src 只用设计 tokens：不用 Tailwind 自带的调色板、字号、阴影，圆角只用刻度里的几档，也不用 M3 删掉的旧别名
 *   7. 旧页面与兼容层已经删除：没有文件再引用 .legacy-page、LegacyPage、legacyNavigate、components/common、style.css
 *   9. 对话框 / 抽屉底栏不自己排版：左侧辅助操作用 DialogFooter / SheetFooter 的 start（Drawer 的 footerStart），
 *      底栏里不写 ml-auto 占位、justify-between / justify-start、w-full 包一层（docs/ui-patterns.md「按钮位置」）
 *  10. 动效时长只用 tokens：duration-fast / base / panel（与 animation-duration-*），不写 duration-150、duration-[250ms] 这类数字
 *  15. 资产类型处只用 assetIcon.ts 的类型图标，不放 Agent 头像或表情（规则 11–14 见各自的注释）
 *  16. 点击目标至少 32×32（触屏 40×40）：基础按钮自带 hit-area，自己写的小按钮 / 链接加 hit-area（界面扫描 I7）
 *  17. 吸底的操作区（sticky / fixed + bottom-*）标 data-sticky-actions，提示（toast）才会避开它（界面扫描 I1）
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import ts from "typescript";
import { smallTargets, unmarkedStickyBottoms } from "./helpers/hit-area.ts";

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

// tokens-dark.css：暗色取值（目前只给 MCP Apps 确认卡），单独放是因为标志与应用模板的生成脚本从 tokens.css 按变量名取色
const COLOR_EXEMPT = new Set(["src/styles/tokens.css", "src/styles/tokens-dark.css"]);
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

/** 规则 3 扫 scripts/ 用：目录下的全部文件（不限扩展名），递归进子目录（修复 F5：以前遇到子目录会 EISDIR）。 */
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));

test("规则 3 的文件枚举：scripts/ 下有子目录时不崩，子目录里的文件也扫到", () => {
  const dir = mkdtempSync(join(tmpdir(), "design-lint-"));
  try {
    writeFileSync(join(dir, "a.mjs"), "");
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "b.mjs"), 'import "next-themes";');
    assert.deepEqual(filesUnder(dir).map((p) => relative(dir, p)).sort(), ["a.mjs", join("sub", "b.mjs")]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("规则 3：不能再引用 @ptengine/design-components 或 next-themes（源码、测试、脚本、依赖、lockfile）", () => {
  const all = [...files, ...walk(join(ROOT, "tests")).map(read), ...filesUnder(join(ROOT, "scripts")).map(read)];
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
// variant="danger"、variant={"danger"}、variant={busy ? "secondary" : "danger"}（修复 F4）、cva 的 variant: "danger"
const DANGER_BUTTON = /\bvariant(?:=\{[^}]*|=|:\s*)["'](?:danger|danger-soft)["']/;
/**
 * 文件路径 → 不需要 ConfirmDialog 的原因。只放确实命中 DANGER_BUTTON 的文件（下面的用例会检查）。
 * button.tsx 以前在这里，但 cva 的定义写的是 `danger: DANGER`，本来就不命中，豁免不起作用（修复 F3）。
 */
const CONFIRM_EXEMPT: Record<string, string> = {
  // 删除工作空间要输入工作空间名才能确认：输入框不能放进确认框的描述（读屏会把它当描述读），回车要能提交、服务端拒绝的原因要留在弹窗里，
  // 所以用表单对话框；按钮位置、danger 样式、删除中不能关与 ConfirmDialog 一致（tests/workspace-delete-ui.test.ts）
  "src/features/settings/DeleteWorkspace.tsx": "输入名称确认的删除，用表单对话框代替确认框",
};

test("规则 4 的匹配器：认得出 JSX、三元表达式与 cva 几种写法，不误伤 destructive 菜单项", () => {
  for (const s of [
    '<Button variant="danger">',
    "<Button variant='danger-soft'>",
    '<Button variant={"danger"}>',
    'buttonVariants({ variant: "danger" })',
    '<Button variant={busy ? "secondary" : "danger"}>',
    "<Button variant={armed ? 'danger-soft' : 'ghost'}>",
  ])
    assert.ok(DANGER_BUTTON.test(s), s);
  for (const s of [
    '<DropdownMenuItem variant="destructive">',
    '<Button variant="dangerous">',
    'tone="danger"',
    '<Button variant="secondary">',
    '<Button variant={busy ? "secondary" : "ghost"} data-tone="danger">',
  ])
    assert.ok(!DANGER_BUTTON.test(s), s);
});

test("规则 4：带 danger 按钮的文件必须 import ConfirmDialog", () => {
  const bad = code
    .filter((f) => !(f.p in CONFIRM_EXEMPT) && DANGER_BUTTON.test(f.s) && !/import\s*\{[^}]*\bConfirmDialog\b[^}]*\}\s*from\s*["']@\/components\/ConfirmDialog["']/.test(f.s))
    .map((f) => f.p);
  assert.deepEqual(bad, [], "删除类操作改走 ConfirmDialog；确实不需要确认的，把文件加进 CONFIRM_EXEMPT 并写明原因");
  // 豁免清单不能悄悄失效：文件删了、或者早就不再命中 DANGER_BUTTON 的，都要从清单里拿掉
  for (const p of Object.keys(CONFIRM_EXEMPT)) {
    assert.ok(existsSync(join(ROOT, p)), `豁免清单里的文件已经不存在：${p}`);
    assert.ok(DANGER_BUTTON.test(readFileSync(join(ROOT, p), "utf8")), `豁免清单里的文件没有 danger 按钮，豁免不起作用：${p}`);
  }
});

// 资产只能经 AssetFrame 渲染：会话里的分栏、新窗口、资产详情、资产库缩略图都用它（M3 删掉了旧 ArtifactPanel）
const IFRAME_ALLOWED = new Set(["src/components/AssetFrame.tsx"]);
/**
 * 应用的运行窗口（spec 2026-10-06 §3）：应用在 Cloudflare 的另一个域名上，必须保留它自己的源——宿主桥按 event.origin
 * 认应用；不同源下 allow-same-origin 碰不到 Kumi。只允许这一个文件、只允许这一串 sandbox。
 */
const APP_FRAME = "src/components/AppFrame.tsx";
const APP_FRAME_SANDBOX = 'sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"';
/** 生成"嵌入代码"文本（不渲染）的文件 */
const EMBED_SNIPPET_ALLOWED = new Set(["src/features/assets/model.ts"]);

/**
 * 去掉注释、其余原样保留（换成等长空白，行号不变）。不能用正则：`//.*$` 会把 "https://…" 后面同一行的代码
 * 当成注释吃掉（修复 F1），字符串、JSX 文本、正则字面量里的 // 与 /* 也会误判。
 * .ts/.tsx 用 TS 的语法树：注释只会出现在 token 之间的 trivia 里，所以只保留每个 token 自身的文本
 * （getStart 到 end，不含前导 trivia）就等于去掉了全部注释；JsxText 本身不含 trivia，getStart 只跳过空白。
 * JSDoc 节点挂在语法树上，但它们就是注释，整棵跳过。CSS 只有块注释。
 */
function withoutComments(path: string, source: string): string {
  if (path.endsWith(".css")) return source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const keep = new Uint8Array(source.length);
  const visit = (node: ts.Node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sf);
    if (children.length === 0) keep.fill(1, node.getStart(sf), node.end);
    else children.forEach(visit);
  };
  visit(sf);
  return source.replace(/[^\n]/g, (c, i: number) => (keep[i] ? c : " "));
}

function rule5Violations(path: string, source: string): string[] {
  const bad: string[] = [];
  const stripped = withoutComments(path, source);
  if (path === APP_FRAME) {
    const frames = (stripped.match(/<iframe\b/g) ?? []).length;
    const exact = stripped.split(APP_FRAME_SANDBOX).length - 1;
    if (frames !== 1 || exact !== 1) bad.push(`${path}: 要恰好一个 <iframe，且 sandbox 必须是 ${APP_FRAME_SANDBOX}`);
    return bad;
  }
  if (/allow-same-origin/.test(stripped)) bad.push(`${path}: 出现 allow-same-origin`);
  if (!/<iframe\b/.test(stripped)) return bad;
  // 例外：已发布应用的"嵌入代码"是给用户贴到他们自己站点的文本（模板字符串），本站不渲染它；
  // 这个文件里只允许以字符串形式出现，出现 JSX 的 <iframe 元素照样违规。
  if (EMBED_SNIPPET_ALLOWED.has(path)) {
    if (/return\s*\(?\s*<iframe\b|=>\s*\(?\s*<iframe\b/.test(stripped)) bad.push(`${path}: 只允许以文本形式生成嵌入代码，不能渲染 iframe`);
    return bad;
  }
  if (!IFRAME_ALLOWED.has(path)) {
    bad.push(`${path}: 不允许在这里使用 iframe`);
    return bad;
  }
  // 逐个匹配而不是整份文件"有没有出现过"：文件里有多个 <iframe 时，少写一次
  // sandbox="allow-scripts" 也会被前一种写法放过。
  const iframeCount = (stripped.match(/<iframe\b/g) ?? []).length;
  // AssetFrame 的无脚本模式（交互卡片里的邮件 HTML）用空的 sandbox：比 allow-scripts 更严，只在这一个文件里允许
  const sandboxCount =
    (stripped.match(/sandbox="allow-scripts"/g) ?? []).length + (path === "src/components/AssetFrame.tsx" ? (stripped.match(/sandbox=""/g) ?? []).length : 0);
  if (iframeCount !== sandboxCount) bad.push(`${path}: ${iframeCount} 个 <iframe，只有 ${sandboxCount} 个带 sandbox="allow-scripts"`);
  return bad;
}

test("规则 5：AppFrame 只能有一个 iframe，sandbox 固定；别处出现 allow-same-origin 照样违规", () => {
  const ok = `export const F = () => <iframe src={u} ${APP_FRAME_SANDBOX} />;`;
  assert.deepEqual(rule5Violations(APP_FRAME, ok), []);
  assert.equal(rule5Violations(APP_FRAME, 'export const F = () => <iframe src={u} sandbox="allow-scripts allow-same-origin allow-top-navigation" />;').length, 1);
  assert.equal(rule5Violations(APP_FRAME, ok + ok).length, 1);
  assert.deepEqual(rule5Violations("src/features/x/Y.tsx", `export const F = () => <iframe ${APP_FRAME_SANDBOX} />;`), [
    "src/features/x/Y.tsx: 出现 allow-same-origin",
    "src/features/x/Y.tsx: 不允许在这里使用 iframe",
  ]);
});

test("规则 5 的匹配器：URL 里的 // 不算注释，注释里提到的不算，字符串与 JSX 文本里的都算", () => {
  const X = "src/components/X.tsx";
  const FRAME = "src/components/AssetFrame.tsx";
  // 同一行前面有 URL：去注释不能从 https:// 处把后面的代码当成注释吃掉
  assert.deepEqual(rule5Violations(X, 'export const A = () => <a href="https://example.com"><iframe sandbox="allow-scripts allow-same-origin" /></a>;'), [
    `${X}: 出现 allow-same-origin`,
    `${X}: 不允许在这里使用 iframe`,
  ]);
  assert.deepEqual(rule5Violations(FRAME, 'export const A = () => <a href="https://example.com"><iframe src="x" /></a>;'), [
    `${FRAME}: 1 个 <iframe，只有 0 个带 sandbox="allow-scripts"`,
  ]);
  // JSX 文本、模板字符串里的 //
  assert.deepEqual(rule5Violations(X, 'export const A = () => <p>见 https://example.com <iframe sandbox="allow-scripts" /></p>;'), [`${X}: 不允许在这里使用 iframe`]);
  assert.deepEqual(rule5Violations(FRAME, 'export const html = `<a href="https://example.com"></a><iframe srcdoc=""></iframe>`;'), [
    `${FRAME}: 1 个 <iframe，只有 0 个带 sandbox="allow-scripts"`,
  ]);
  // .ts 的字符串里出现 allow-same-origin
  assert.deepEqual(rule5Violations("src/lib/x.ts", 'export const SANDBOX = "allow-scripts allow-same-origin";'), ["src/lib/x.ts: 出现 allow-same-origin"]);
  // 注释里提到的不算（src/lib/artifact.ts 的 JSDoc 就是这种写法）
  for (const s of [
    '/**\n * 配合 iframe 元素上的 `sandbox="allow-scripts"`（**不给 allow-same-origin**）\n */\nexport const x = 1;',
    "// 不给 allow-same-origin，也不写 <iframe\nexport const x = 1;",
    'export const A = () => <div>{/* <iframe> 不给 allow-same-origin */}</div>;',
    'export const url = "https://example.com"; // allow-same-origin 只在注释里',
  ])
    assert.deepEqual(rule5Violations(X, s), [], s);
  // CSS 只有块注释；url(https://…) 里的 // 不是注释
  assert.deepEqual(rule5Violations("src/styles/x.css", "/* allow-same-origin */ a { color: inherit; }"), []);
  assert.deepEqual(rule5Violations("src/styles/x.css", 'a { background: url(https://example.com/a.png); } b::after { content: "allow-same-origin"; }'), [
    "src/styles/x.css: 出现 allow-same-origin",
  ]);
});

test("规则 5：AssetFrame 的无脚本模式可以是空 sandbox，别的文件不行", () => {
  assert.deepEqual(rule5Violations("src/components/AssetFrame.tsx", 'export const A = () => <iframe sandbox="" srcDoc={x} />;'), []);
  assert.equal(rule5Violations("src/components/AssetFrame.tsx", 'export const A = () => <iframe sandbox="allow-forms" srcDoc={x} />;').length, 1);
});

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  assert.deepEqual(files.flatMap((f) => rule5Violations(f.p, f.s)), []);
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
  // 规则 2 只按行扫 .tsx；.ts 里的类名常量（cva、controlClass）靠这一条（修复 F2）
  [/^text-\[(?:length:)?\d/, "任意字号，改用字阶类 text-micro/caption/ui/body/heading/title-sm/title/display"],
  [/^shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^(?:shadow|inset-shadow|drop-shadow)-\[/, "任意值阴影，只有 shadow-composer 与 shadow-pop 两处"],
  [/^inset-shadow(?:-(?:2xs|xs|sm))?$|^drop-shadow(?:-(?:xs|sm|md|lg|xl|2xl))?$/, "Tailwind 阴影，只有 shadow-composer 与 shadow-pop 两处"],
];
// 圆角是白名单：rounded-xs/md/lg/xl/full（以及 none）和它们的方向变体（rounded-l-none、rounded-t-md）；
// 裸 rounded、rounded-2xl 以上和 rounded-[…] 任意值都不行
const RADIUS = /^rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee)(?=-|$))?(?:-(.+))?$/;
// sm（8px）与 md（9px）只差 1px，合并成 md = 8px（用户决定 2026-10-09）：不再有 rounded-sm
const RADIUS_OK = new Set(["xs", "md", "lg", "xl", "full", "none"]);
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
  if (r && !RADIUS_OK.has(r[1] ?? "")) return "圆角不在刻度内，只用 rounded-xs/md/lg/xl/full";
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
    .concat(["text-[13px]", "md:text-[1.1rem]", "text-[length:12px]"])
    .concat(["rounded-2xl", "rounded-[6px]", "rounded-t-[4px]", "rounded", "rounded-t", "rounded-3xl", "!rounded-4xl", "rounded-sm", "hover:rounded-l-sm"])
    .concat(["bg-accent", "text-accent", "border-border", "text-muted-foreground", "bg-primary", "text-destructive", "bg-sidebar-accent", "focus-visible:ring-ring"]);
  for (const t of bad) assert.ok(flagged(t), `应该拦住 ${t}`);
  const ok = ["bg-neutral-bg", "text-neutral-fg", "bg-surface", "text-ink-3", "text-ui", "text-title-sm", "text-accent-ink", "bg-accent-soft"]
    .concat(["shadow-focus", "shadow-focus-err", "shadow-pop", "shadow-composer", "shadow-none", "focus-visible:shadow-focus", "drop-shadow-none"])
    .concat(["rounded-xs", "rounded-md", "rounded-lg", "rounded-xl", "rounded-full", "rounded-l-none", "rounded-t-md"])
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

test("规则 5 补充：<object> 只能出现在 PreviewFrame（执行环境里的预览）与 FileAsset（PDF 的 blob 预览）里", () => {
  const OBJECT_ALLOWED = new Set(["src/components/PreviewFrame.tsx", "src/features/assets/FileAsset.tsx"]);
  const bad = files.filter((f) => /<object\b/.test(f.s) && !OBJECT_ALLOWED.has(f.p)).map((f) => f.p);
  assert.deepEqual(bad, []);
});

test("规则 8：按语言调整断行的元素选择器规则放在 @layer base 里，不盖过 truncate / whitespace-nowrap 等工具类", () => {
  // 不分层的规则优先级高于所有分层规则：曾经 `:lang(zh) p { text-wrap: pretty }` 不分层，把 truncate 的不换行冲掉，窄屏列表名称一字一行
  const css = readFileSync(join(SRC, "styles/base.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const bad: string[] = [];
  const stack: string[] = [];
  let head = "";
  for (const ch of css) {
    if (ch === "{") {
      const sel = head.trim();
      if (!stack.some((s) => s.startsWith("@layer")) && /:lang\(/.test(sel) && /text-wrap|word-break|overflow-wrap|white-space/.test(css.slice(css.indexOf(sel)).split("}")[0])) bad.push(sel);
      stack.push(sel);
      head = "";
    } else if (ch === "}") {
      stack.pop();
      head = "";
    } else if (ch === ";") head = "";
    else head += ch;
  }
  assert.deepEqual(bad, []);
});

/** 规则 9：<DialogFooter> 元素与 <Drawer footer= / footerStart=> 属性里的 JSX 源码片段 */
function footerSources(path: string, source: string): { text: string; line: number }[] {
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: { text: string; line: number }[] = [];
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && /^(DialogFooter|SheetFooter)$/.test(node.openingElement.tagName.getText(sf))) out.push({ text: node.getText(sf), line: line(node) });
    if (ts.isJsxAttribute(node) && /^(footer|footerStart)$/.test(node.name.getText(sf)) && node.initializer) out.push({ text: node.initializer.getText(sf), line: line(node) });
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}
const FOOTER_LAYOUT = /\b(ml-auto|mr-auto|justify-between|justify-start|w-full)\b/;

test("规则 9 的匹配器：认得出 DialogFooter 里的占位与 Drawer footer 属性里的 w-full 包层", () => {
  const bad = footerSources("x.tsx", `const a = <DialogFooter><span className="ml-auto" /><Button>保存</Button></DialogFooter>;
const b = <Drawer footer={<div className="flex w-full items-center gap-2"><Button>保存</Button></div>} />;`);
  assert.equal(bad.filter((f) => FOOTER_LAYOUT.test(f.text)).length, 2);
  const ok = footerSources("y.tsx", `const c = <DialogFooter start={<a href="#">了解更多</a>}><Button>保存</Button></DialogFooter>;`);
  assert.equal(ok.filter((f) => FOOTER_LAYOUT.test(f.text)).length, 0);
});

test("规则 9：对话框 / 抽屉底栏的左右分区只用 start / footerStart，不自己写 ml-auto、justify-between、w-full", () => {
  const bad: string[] = [];
  for (const f of code.filter((x) => x.p.endsWith(".tsx") && !x.p.startsWith("src/components/ui/"))) {
    for (const part of footerSources(f.p, f.s)) if (FOOTER_LAYOUT.test(part.text)) bad.push(`${f.p}:${part.line}`);
  }
  assert.deepEqual(bad, []);
});

const RAW_DURATION = /^(?:duration|animation-duration|delay)-(?:\d|\[)/;
test("规则 10 的匹配器：拦住数字时长，放过 tokens", () => {
  for (const t of ["duration-150", "hover:duration-200", "motion-safe:duration-[250ms]", "animation-duration-300"]) assert.ok(RAW_DURATION.test(utilityOf(t)), t);
  for (const t of ["duration-fast", "motion-safe:duration-panel", "duration-base"]) assert.ok(!RAW_DURATION.test(utilityOf(t)), t);
});

test("规则 10：动效时长只用 duration-fast / base / panel（docs/ui-patterns.md「动效」）", () => {
  const bad: string[] = [];
  for (const f of code)
    for (const { text, line } of stringLiterals(f.p, f.s)) for (const token of text.split(/\s+/).filter(Boolean)) if (RAW_DURATION.test(utilityOf(token))) bad.push(`${f.p}:${line}: ${token}`);
  assert.deepEqual(bad, []);
});

/**
 * 规则 11：对话框宽度只用 DialogContent 的 size（sm 420 / md 520 / lg 640 / xl 760，设计走查 D-02）。
 * 以前 DialogContent 自带 w-[min(520px,…)]，调用方写的 max-w-xl / max-w-2xl 根本不起作用（宽度被钉死在 520），
 * 另外还有 400、420、448、512、560 这些零散宽度。
 */
const DIALOG_WIDTH_EXEMPT: Record<string, string> = {
  "src/app/SearchDialog.tsx": "⌘K 搜索框贴在上方 18vh、外边距更小，是单独的版式",
  "src/features/conversation/Messages.tsx": "图片预览随图片大小（w-auto）",
};
function dialogWidthViolations(path: string, source: string): string[] {
  const bad: string[] = [];
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === "DialogContent") {
      for (const a of node.attributes.properties)
        if (ts.isJsxAttribute(a) && a.name.getText(sf) === "className" && a.initializer && /(^|[\s"'`])(max-w-|min-w-|w-)\S*/.test(a.initializer.getText(sf)))
          bad.push(`${path}:${sf.getLineAndCharacterOfPosition(a.getStart(sf)).line + 1}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return bad;
}
test("规则 11 的匹配器：className 里改宽度的拦住，size 放过", () => {
  assert.equal(dialogWidthViolations("x.tsx", '<DialogContent className="max-w-xl">x</DialogContent>').length, 1);
  assert.equal(dialogWidthViolations("x.tsx", '<DialogContent className="w-[min(560px,calc(100vw-32px))]">x</DialogContent>').length, 1);
  assert.equal(dialogWidthViolations("x.tsx", '<DialogContent size="lg" className="gap-2">x</DialogContent>').length, 0);
});
test("规则 11：对话框宽度只用 DialogContent 的 size，不在 className 里写 max-w / w", () => {
  const bad = code.filter((f) => f.p.endsWith(".tsx") && !f.p.startsWith("src/components/ui/") && !(f.p in DIALOG_WIDTH_EXEMPT)).flatMap((f) => dialogWidthViolations(f.p, f.s));
  assert.deepEqual(bad, [], "改用 <DialogContent size=\"sm|md|lg|xl\">");
});

/**
 * 规则 12：写了过渡就写时长与缓动（设计走查 T-05）。只写 transition-colors 会悄悄用 Tailwind 默认的 150ms 与 ease，
 * 和 tokens 的三档时长对不上。同一个字符串字面量里出现 transition / transition-* 时，必须同时有 duration-fast|base|panel。
 */
const TRANSITION = /(^|\s)(?:[\w-]+:)*transition(?:-(?:colors|opacity|transform|shadow|all|\[[^\]]+\]))?(?=\s|$)/;
const TOKEN_DURATION = /(^|\s)(?:[\w-]+:)*duration-(?:fast|base|panel)(?=\s|$)/;
test("规则 12 的匹配器", () => {
  assert.ok(TRANSITION.test("rounded transition-colors hover:bg-hover"));
  assert.ok(TRANSITION.test("motion-safe:transition-[width]"));
  assert.ok(!TRANSITION.test("transition-none"));
  assert.ok(TOKEN_DURATION.test("transition-colors duration-fast"));
  assert.ok(TOKEN_DURATION.test("motion-safe:duration-panel"));
});
test("规则 12：写了 transition 的类名同时写 duration-fast / base / panel", () => {
  const bad: string[] = [];
  for (const f of code)
    for (const { text, line } of stringLiterals(f.p, f.s)) if (TRANSITION.test(text) && !TOKEN_DURATION.test(text)) bad.push(`${f.p}:${line}: ${text.slice(0, 80)}`);
  assert.deepEqual(bad, []);
});

/**
 * 规则 13：主按钮、主要操作一律墨色（用户决定 2026-10-09）。墨靛（accent-ink）只做焦点环与小点缀：
 * 按钮没有 accent 这一档；实心的墨靛底只允许出现在下面这几处小面积点缀里。
 */
const ACCENT_FILL_ALLOWED: Record<string, string> = {
  "src/app/Sidebar.tsx": "当前导航细条、侧栏计数徽标",
  "src/app/WorkspaceMenu.tsx": "「工作空间」行的当前导航细条",
  "src/app/NotificationsPopover.tsx": "未读圆点",
  "src/app/SessionBadges.tsx": "会话行「有新结果」的未读点",
  "src/app/SidebarRail.tsx": "收起的图标栏上「新结果」按钮的未读点",
  "src/features/connections/integrations/IntegrationOAuthSetup.tsx": "当前步骤的序号圆点",
  "src/features/landing-pages/analytics/PtengineSection.tsx": "「先接上 Ptengine」三步里当前步骤的序号圆点",
  "src/features/conversation/Composer.tsx": "上传进度条",
  "src/features/billing/UsagePage.tsx": "「用量」本周期积分进度条",
  "src/features/hatch/HatchProgress.tsx": "侧栏顶部孵化的四段进度条",
  "src/features/ontology/SyncDrawer.tsx": "「同步到 Kumi 的数据」回填进度条",
  "src/features/forms/editor/LanguagesPanel.tsx": "表单「语言」页每门语言的翻译进度条",
  "src/features/images/UploadProgress.tsx": "图片上传（压缩、上传）的总进度条",
};
test("规则 13：按钮没有 accent（墨靛）一档，主按钮都是墨色", () => {
  const button = readFileSync(join(SRC, "components/ui/button.tsx"), "utf8");
  assert.doesNotMatch(button, /\baccent\s*:/, "buttonVariants 里不要有 accent");
  const bad = code.filter((f) => /variant=\{?["']accent["']/.test(f.s)).map((f) => f.p);
  assert.deepEqual(bad, []);
});
test("规则 13：实心品牌蓝底（bg-accent-ink）只出现在导航细条、计数徽标、未读点、步骤点、进度条", () => {
  const bad: string[] = [];
  for (const f of code) {
    if (f.p in ACCENT_FILL_ALLOWED || f.p.startsWith("src/components/ui/")) continue;
    for (const { text, line } of stringLiterals(f.p, f.s)) if (text.split(/\s+/).some((tok) => utilityOf(tok) === "bg-accent-ink")) bad.push(`${f.p}:${line}`);
  }
  assert.deepEqual(bad, []);
  for (const p of Object.keys(ACCENT_FILL_ALLOWED)) assert.ok(existsSync(join(ROOT, p)), p);
});

test("圆角刻度：sm 与 md 合并成 md = 8px，tokens 与应用模板主题里都没有 --radius-sm（用户决定 2026-10-09）", () => {
  const tokens = readFileSync(join(SRC, "styles/tokens.css"), "utf8");
  assert.doesNotMatch(tokens, /--radius-sm/);
  assert.match(tokens, /--radius-md:\s*8px/);
  for (const p of ["scripts/app-theme/components.css", "server/engine/builtin-skills/app-creator/templates/vite-ts/src/kumi-theme.css", "server/engine/builtin-skills/app-creator/SKILL.md"])
    assert.doesNotMatch(readFileSync(join(ROOT, p), "utf8"), /radius-sm/, p);
});

/**
 * 规则 14：页面级标题（<h1>）必须走吸顶页头（docs/ui-patterns.md「页头与表头吸顶」）。新页面不能自己写一个随内容滚走的 <h1> 页头、
 * 让搜索和主操作滚出视野。<h1> 只能出现在：
 *   - PageHeader（列表页与长页面：大标题滚走、工具条吸顶）；
 *   - StickyPageBar 里（详情页的一行页头，吸顶）；
 *   - data-slot="page-bar" 的固定页头里（编辑页 / 详情页：页头在滚动容器外面，本来就不滚）；
 *   - 下面这些不在应用框架里的整屏页面（登录、邀请、离线、出错、公开链接、首页的欢迎语、应用授权确认、外部应用的同意页与确认页）——它们没有要吸顶的工具条。
 */
const H1_FULLSCREEN = new Set([
  "src/app/PublicLinkPage.tsx",
  "src/app/StatusScreens.tsx",
  "src/components/Boundary.tsx",
  "src/features/auth/AuthPage.tsx",
  "src/features/auth/InvitePage.tsx",
  "src/features/home/HomePage.tsx",
  "src/features/home/SharedHome.tsx",
  "src/features/apps/AppConsentView.tsx",
  // 外部 AI 客户端连接 Kumi 的同意页、「在 Kumi 里确认」页：外壳外面的整页（MCP 服务端设计 §4.6、§7.4）
  "src/features/oauth/ConsentPage.tsx",
  "src/features/mcp-confirm/ConfirmPage.tsx",
]);
function h1Violations(f: { p: string; s: string }): boolean {
  if (!/<h1[\s>]/.test(f.s) || f.p === "src/components/PageHeader.tsx" || H1_FULLSCREEN.has(f.p)) return false;
  return !/<StickyPageBar[\s>]/.test(f.s) && !/data-slot="page-bar"/.test(f.s);
}

test("规则 14 的匹配器：自己写的 <h1> 拦住，PageHeader / StickyPageBar / page-bar 放过", () => {
  assert.equal(h1Violations({ p: "src/features/x/X.tsx", s: '<div><h1 className="text-title">X</h1></div>' }), true);
  assert.equal(h1Violations({ p: "src/features/x/X.tsx", s: "<StickyPageBar><h1>X</h1></StickyPageBar>" }), false);
  assert.equal(h1Violations({ p: "src/features/x/X.tsx", s: '<header data-slot="page-bar"><h1>X</h1></header>' }), false);
  assert.equal(h1Violations({ p: "src/features/x/X.tsx", s: '<PageHeader title="X" />' }), false);
});

test("规则 14：页面级标题（<h1>）只通过 PageHeader / StickyPageBar / 固定页头（page-bar）出现", () => {
  assert.deepEqual(code.filter(h1Violations).map((f) => f.p), [], "页面标题改用 PageHeader（列表页、长页面）或 StickyPageBar；编辑 / 详情页的固定页头加 data-slot=\"page-bar\"");
});

/**
 * 规则 15：资产类型处只用类型图标（fix/asset-type-icons，docs/design-system.md「图标」、docs/ui-lists.md「每一项写什么」）。
 * 资产库列表、@ 选择里的资产行、引用芯片、共享给我的、文件缩略卡、产出卡片——这些地方的图标说的是「这是什么类型」，
 * 一律从 src/features/assets/assetIcon.ts 取 lucide 线性图标（size-4、描边 2、aria-hidden），不放 Agent 头像（表情、图片、首字）。
 * Agent 自己的头像只用在识别 Agent 本身的地方（侧栏、页头、署名、Agent 列表、点名 / 选择 Agent）。
 *   - 下面这些资产类型处的文件不 import AgentAvatar，源码里没有表情字符；
 *   - @ 选择（ReferencePicker）里 AgentAvatar 只出现在「点名 Agent」那一行（1 处），资产行用 ReferenceIcon；
 *   - 类型 → 图标的对照表只在 assetIcon.ts 里定义：别处不能再写 Record<AssetKind, 图标>。
 */
const ASSET_TYPE_CONTEXTS = [
  "src/features/assets/assetIcon.ts",
  "src/features/assets/AssetsPage.tsx",
  "src/features/assets/FileAsset.tsx",
  "src/features/assets/library.ts",
  "src/features/conversation/ReferenceIcon.tsx",
  "src/features/conversation/ReferenceScope.tsx",
  "src/features/conversation/AttachmentIcon.tsx",
  "src/features/conversation/ArtifactCard.tsx",
  "src/features/home/SharedHome.tsx",
];
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;
function assetTypeViolations(f: { p: string; s: string }): string[] {
  const out: string[] = [];
  if (/\bAgentAvatar\b|libraryAgentAvatar/.test(f.s)) out.push(`${f.p}: 用了 Agent 头像`);
  f.s.split("\n").forEach((line, i) => EMOJI.test(line) && out.push(`${f.p}:${i + 1}: 有表情字符`));
  return out;
}

test("规则 15 的匹配器：Agent 头像与表情拦住，lucide 图标放过", () => {
  assert.equal(assetTypeViolations({ p: "x.tsx", s: '<AgentAvatar name="a" />' }).length, 1);
  assert.equal(assetTypeViolations({ p: "x.tsx", s: 'const av = libraryAgentAvatar(item)' }).length, 1);
  assert.equal(assetTypeViolations({ p: "x.tsx", s: 'const icon = "🎯";' }).length, 1);
  assert.deepEqual(assetTypeViolations({ p: "x.tsx", s: "<AssetTypeIcon item={item} />" }), []);
});

test("规则 15：资产类型处只用 assetIcon.ts 的类型图标，不放 Agent 头像或表情", () => {
  const byPath = new Map(code.map((f) => [f.p, f]));
  const bad = ASSET_TYPE_CONTEXTS.flatMap((p) => {
    const f = byPath.get(p);
    assert.ok(f, `${p} 不存在：改名后同步更新 ASSET_TYPE_CONTEXTS`);
    return assetTypeViolations(f);
  });
  assert.deepEqual(bad, [], "资产类型处改用 AssetTypeIcon / assetIcon()（src/features/assets/assetIcon.ts）");
  const picker = byPath.get("src/features/conversation/ReferencePicker.tsx")!.s;
  assert.equal(picker.match(/<AgentAvatar\b/g)?.length ?? 0, 1, "@ 选择里 Agent 头像只用在点名 Agent 那一行");
  assert.match(picker, /icon=\{<ReferenceIcon\b/, "@ 选择里的资产行用 ReferenceIcon");
  assert.match(byPath.get("src/features/assets/AssetsPage.tsx")!.s, /<AssetTypeIcon\b/);
  const maps = code.filter((f) => f.p !== "src/features/assets/assetIcon.ts" && /Record<(?:AssetKind|ReferenceKind),\s*(?:LucideIcon|typeof \w+|ComponentType)/.test(f.s)).map((f) => f.p);
  assert.deepEqual(maps, [], "类型 → 图标的对照只在 src/features/assets/assetIcon.ts 里定义");
});

/**
 * 规则 16：点击目标（界面扫描 I7，docs/ui-patterns.md「点击目标」）。视觉尺寸可以小，命中区不能小：
 *   - 基础按钮（Button 的全部尺寸）、分段控件、开关自带 relative hit-area（src/styles/base.css：::before 撑到 32×32，pointer: coarse 下 40×40）；
 *   - 自己写的 <button>、排成块的 <a>、tabIndex={0} 与 role=button / tab / radio / option … 的元素，按类名估出来小于 32px 的要加 hit-area，
 *     用了 hit-area 的要是定位元素、不能再用 before:、不能自己裁内容（truncate / overflow-* 会把伪元素一起裁掉，裁切放到里面的 span 上）；
 *   - 确实不需要的写 data-hit-exempt="<英文短标识>" 并在旁边注释原因。
 */
test("规则 16 的匹配器：小按钮拦住，加了 hit-area / 够大 / 写了豁免的放过，hit-area 用错的拦住", () => {
  const v = (jsx: string) => smallTargets("x.tsx", `export const X = () => (${jsx});`);
  assert.equal(v('<button className="size-6 rounded-md">x</button>').length, 1);
  assert.equal(v('<button className="rounded-xs px-1 text-caption">x</button>').length, 1, "没写高度：按行高估 18px");
  assert.equal(v('<div role="radio" className="h-7 px-2">x</div>').length, 1);
  assert.equal(v('<a href="#" className="flex text-ui">x</a>').length, 1);
  assert.equal(v('<span tabIndex={0} className="rounded-md">x</span>').length, 1);
  assert.equal(v('<button className={cn(row, "text-ink-3")}>x</button>'.replace("row", "ROW")).length, 1);
  assert.deepEqual(smallTargets("x.tsx", 'const ROW = "flex h-8 w-full"; export const X = () => <button className={cn(ROW, "text-ink-3")}>x</button>;'), [], "常量里的 h-8 认得出");
  assert.deepEqual(v('<button className="relative hit-area size-6">x</button>'), []);
  assert.deepEqual(v('<button className="flex h-8 w-full px-2">x</button>'), []);
  assert.deepEqual(v('<button className="px-3 py-1.5 text-ui">x</button>'), [], "20 + 2×6 = 32");
  assert.deepEqual(v('<button data-hit-exempt="thumbnail" className="overflow-hidden">x</button>'), []);
  assert.deepEqual(v('<a href="#" className="text-accent-ink underline">x</a>'), [], "句子里的行内链接不算");
  assert.deepEqual(v("<Button size=\"icon-sm\">x</Button>"), [], "组件在自己的文件里管");
  assert.equal(v('<button className="hit-area size-6">x</button>').length, 1, "不是定位元素");
  assert.equal(v('<button className="relative hit-area truncate">x</button>').length, 1, "自己裁内容");
  assert.equal(v('<button className="relative hit-area size-6 before:absolute">x</button>').length, 1, "又用 before:");
});

test("规则 16：基础按钮、分段控件、开关自带命中区；自己写的小点击目标都加了 hit-area", () => {
  const css = readFileSync(join(SRC, "styles/base.css"), "utf8");
  assert.match(css, /@utility hit-area \{[\s\S]*?--hit-min: 32px;[\s\S]*?&::before \{[\s\S]*?width: max\(100%, var\(--hit-min\)\);[\s\S]*?height: max\(100%, var\(--hit-min\)\);[\s\S]*?@media \(pointer: coarse\) \{\s*--hit-min: 40px;/);
  for (const [p, re] of [
    ["src/components/ui/button.tsx", /buttonVariants = cva\(\s*"relative hit-area /],
    ["src/components/ui/segmented.tsx", /"relative hit-area rounded-xs/],
    ["src/components/ui/switch.tsx", /"peer relative hit-area /],
  ] as const)
    assert.match(readFileSync(join(ROOT, p), "utf8"), re, p);
  const bad = code.filter((f) => f.p.endsWith(".tsx")).flatMap((f) => smallTargets(f.p, f.s));
  assert.deepEqual(bad, [], "加 relative hit-area（docs/ui-patterns.md「点击目标」），确实不需要的写 data-hit-exempt=\"<英文短标识>\" 并注释原因");
});

test("规则 17：吸底的操作区（sticky / fixed + bottom-*）都标了 data-sticky-actions，提示会避开它（界面扫描 I1）", () => {
  const v = (jsx: string) => unmarkedStickyBottoms("x.tsx", `export const X = () => (${jsx});`);
  assert.equal(v('<div className="sticky bottom-0 flex">x</div>').length, 1);
  assert.equal(v('<div className={cn("flex", s && "fixed bottom-4")}>x</div>').length, 1);
  assert.deepEqual(v('<div data-sticky-actions className="sticky bottom-0">x</div>'), []);
  assert.deepEqual(v('<div className="sticky top-0">x</div>'), []);
  assert.deepEqual(v('<div className="fixed inset-0 motion-safe:slide-in-from-bottom-4">x</div>'), []);
  const bad = code.filter((f) => f.p.endsWith(".tsx")).flatMap((f) => unmarkedStickyBottoms(f.p, f.s));
  assert.deepEqual(bad, [], "吸底的操作区标 data-sticky-actions（src/components/ui/sonner.tsx 的 BARS 认它）");
});

/**
 * 规则 18（暗色主题，docs/superpowers/specs/2026-10-26-dk-design.md §六）：颜色要能跟着外观换。
 *   18.1 tokens.css 的 @theme 块里不写色值（阴影等引用 :root 变量，暗色才换得掉）；
 *   18.2 tokens.css :root 的每个颜色变量，tokens-dark.css 都有暗色值，tokens-dark.css 也没有 tokens.css 里不存在的变量（拼错）；
 *   18.4 src 里不写 CSS 颜色关键字（fill="white"、color: "black"、canvas 的 fillStyle）——规则 1 只认十六进制与 rgb/hsl。
 * （18.3 服务端页面见下面「规则 18.3」）
 */
const TOKENS_CSS = readFileSync(join(SRC, "styles/tokens.css"), "utf8");
const DARK_CSS = readFileSync(join(SRC, "styles/tokens-dark.css"), "utf8");
const cssBlock = (css: string, selector: string) => {
  const i = css.indexOf(selector + " {");
  return i < 0 ? "" : css.slice(css.indexOf("{", i) + 1, css.indexOf("\n}", i));
};
const declsOf = (body: string) => Object.fromEntries([...withoutComments("x.css", body).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, n, v]) => [n, v.trim()]));
const isColorValue = (v: string, all: Record<string, string>): boolean =>
  HEX.test(" " + v) || FUNC.test(v) || (/^var\(--[\w-]+\)$/.test(v) && isColorValue(all[v.slice(4, -1)] ?? "", all));
/** 两种外观里一样的颜色（不需要暗色值）：应用图标自带深蓝底，底上的白色标志在哪种外观里都一样 */
const SAME_IN_BOTH: Record<string, string> = {
  ...Object.fromEntries(
    Object.keys(declsOf(cssBlock(TOKENS_CSS, ":root")))
      .filter((n) => /^--logo-(?:white-|tile-)/.test(n))
      .map((n) => [n, "应用图标的深蓝底与底上的白色标志，两种外观一样"]),
  ),
  "--paper": "HTML 资产与邮件预览的 iframe 底：文档按作者的颜色显示，两种外观都是白底",
  "--on-media": "叠在图片上的文字与轮播点：在图片上，与外观无关",
};

test("规则 18.1：tokens.css 的 @theme 块里不写色值（引用 :root 变量）", () => {
  const bad: string[] = [];
  for (const m of TOKENS_CSS.matchAll(/@theme[^{]*\{([\s\S]*?)\n\}/g))
    for (const [n, v] of Object.entries(declsOf(m[1]))) if (HEX.test(" " + v) || FUNC.test(v)) bad.push(`${n}: ${v}`);
  assert.deepEqual(bad, [], "阴影这类值在 :root 里定义变量，@theme 里引用它，tokens-dark.css 才能覆盖");
});

test("规则 18.2：每个颜色变量都有暗色值；暗色里没有拼错的变量名", () => {
  const light = declsOf(cssBlock(TOKENS_CSS, ":root"));
  const dark = declsOf(cssBlock(DARK_CSS, ':root[data-theme="dark"]'));
  const colors = Object.keys(light).filter((n) => isColorValue(light[n], light));
  assert.ok(colors.length >= 60, `颜色变量数异常：${colors.length}`);
  const missing = colors.filter((n) => !(n in dark) && !(n in SAME_IN_BOTH));
  assert.deepEqual(missing, [], "在 tokens-dark.css 里给这些变量写暗色值（两种外观一样的写进 SAME_IN_BOTH 并说明原因）");
  const unknown = Object.keys(dark).filter((n) => !(n in light));
  assert.deepEqual(unknown, [], "tokens-dark.css 里的变量在 tokens.css 里不存在（拼错了？）");
  for (const n of Object.keys(SAME_IN_BOTH)) assert.ok(!(n in dark), `${n} 列为两种外观一样，暗色里就不要再写`);
});

const NAMED_COLOR = /^(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|purple|pink|navy|teal|maroon|olive|lime|aqua|fuchsia|brown|gold)$/i;
const COLOR_ATTRS = new Set(["fill", "stroke", "color", "stopColor", "floodColor", "lightingColor", "background", "backgroundColor", "borderColor", "outlineColor", "fillStyle", "strokeStyle", "shadowColor"]);
/** 文件 → 原因 */
const NAMED_COLOR_EXEMPT: Record<string, string> = {
  // 头像导出成 JPEG（没有透明通道），画布先铺白底；这是图片内容，不是界面颜色
  "src/features/agents/avatar/encode.ts": "导出图片的底色",
};
function namedColorViolations(path: string, source: string): string[] {
  const bad: string[] = [];
  if (path.endsWith(".css")) {
    withoutComments(path, source)
      .split("\n")
      .forEach((line, i) => {
        const m = /^\s*([\w-]+)\s*:\s*([^;]*)/.exec(line);
        if (m && !/^(?:mask|-webkit-mask|content)/.test(m[1]) && m[2].split(/[\s,()]+/).some((w) => NAMED_COLOR.test(w))) bad.push(`${path}:${i + 1}: ${line.trim()}`);
      });
    return bad;
  }
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const inStyleAttr = (n: ts.Node) => {
    for (let p = n.parent; p; p = p.parent) if (ts.isJsxAttribute(p)) return p.name.getText(sf) === "style";
    return false;
  };
  const lit = (n: ts.Node | undefined) => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && NAMED_COLOR.test(n.text) ? n.text : null);
  const visit = (node: ts.Node) => {
    let hit: string | null = null;
    if (ts.isJsxAttribute(node) && COLOR_ATTRS.has(node.name.getText(sf)) && node.initializer) hit = lit(ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer);
    // 对象字面量只看 JSX 的 style={{…}} 里的：别处的 { color: "blue" } 多半是数据（Agent 标识色的枚举值）
    else if (ts.isPropertyAssignment(node) && COLOR_ATTRS.has(node.name.getText(sf).replace(/["']/g, "")) && inStyleAttr(node)) hit = lit(node.initializer);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && COLOR_ATTRS.has(node.left.name.text)) hit = lit(node.right);
    if (hit) bad.push(`${path}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}: ${hit}`);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return bad;
}

test("规则 18.4 的匹配器：拦住 SVG / 样式 / 画布里的颜色关键字，放过枚举值与 currentColor", () => {
  assert.equal(namedColorViolations("a.tsx", '<path fill="white" />').length, 1);
  assert.equal(namedColorViolations("a.tsx", "<path stroke={'black'} />").length, 1);
  assert.equal(namedColorViolations("a.tsx", '<div style={{ color: "white" }} />').length, 1);
  assert.equal(namedColorViolations("a.css", ".x {\n  border-color: red;\n}").length, 1);
  // Agent 标识色的枚举值（AgentConfig.color = "blue" | "violet" | "teal"）不是 CSS 颜色（代码复核 Minor 6）
  assert.equal(namedColorViolations("a.ts", 'const agent = { name: "x", color: "blue" }; const t = { color: "teal" };').length, 0);
  assert.equal(namedColorViolations("a.css", '.x::after {\n  content: "black";\n}').length, 0);
  assert.equal(namedColorViolations("a.ts", 'ctx.fillStyle = "black";').length, 1);
  assert.equal(namedColorViolations("a.css", ".x {\n  color: white;\n}").length, 1);
  assert.equal(namedColorViolations("a.tsx", '<path fill="currentColor" stroke="none" />').length, 0);
  assert.equal(namedColorViolations("a.ts", 'const c = { value: "blue", label: "蓝色" }; const color = x ?? "blue";').length, 0);
  assert.equal(namedColorViolations("a.css", ".x {\n  mask-image: linear-gradient(to right, transparent, black 8px);\n}").length, 0);
});

test("规则 18.4：src 里不写 CSS 颜色关键字", () => {
  const bad = files.filter((f) => !(f.p in NAMED_COLOR_EXEMPT) && !COLOR_EXEMPT.has(f.p)).flatMap((f) => namedColorViolations(f.p, f.s));
  assert.deepEqual(bad, [], "改用 tokens 里的语义变量");
  for (const p of Object.keys(NAMED_COLOR_EXEMPT)) assert.ok(namedColorViolations(p, readFileSync(join(ROOT, p), "utf8")).length > 0, `豁免不起作用：${p}`);
});

/**
 * 规则 18.3：服务端渲染的页面也要跟着外观换——server/ 下的 .ts 不写色值，页面色值只在 server/page-tokens.ts
 * （tests/oauth-page.test.ts 逐个核对与 tokens.css / tokens-dark.css 一致）。豁免写明原因。
 */
const SERVER_COLOR_EXEMPT: Record<string, string> = {
  "server/page-tokens.ts": "服务端页面的色值（浅色 + 暗色），测试核对与 tokens 一致",
  "server/mail.ts": "邮件：邮件客户端里固定浅色",
  "server/evals/report.ts": "评估报告：内部导出的静态 HTML，不在产品界面里",
  "server/billing/payment-routes.ts": "支付回跳页属于计费流，不在暗色主题这一流改",
  "server/engine/builtin-skills.generated.ts": "生成文件：内嵌的应用模板主题（kumi-theme.css）",
  "server/mcp-server/confirm-app.generated.ts": "生成文件：MCP Apps 确认卡（自带暗色）",
  "server/forms/runtime/src/index.ts": "表单填写端：外观由表单自己的主题决定（自带暗色），放在别人的网站上，与 Kumi 外观无关",
  "server/forms/runtime/src/style.ts": "表单填写端的样式（同上）",
  "server/forms/runtime/src/standalone.ts": "表单填写页的底色（同上）",
  "server/forms/runtime/src/embed.ts": "嵌在别人网站上的弹窗遮罩与卡片（同上）",
  "server/forms/runtime/src/editor.ts": "编辑器预览里题目的选中描边（画在填写端的 shadow root 里，跟随填写端外观）",
  "server/forms/runtime.generated.ts": "生成文件：表单填写端 runtime 的打包产物（同上）",
  "server/landing-pages/import-core.ts": "导入网页的转换：原页面自己的颜色写进落地页主题（页面内容的颜色，与 Kumi 外观无关）",
};
test("规则 18.3：server/ 下不写色值（页面色值只在 server/page-tokens.ts）", () => {
  const all = filesUnder(join(ROOT, "server")).filter((p) => p.endsWith(".ts"));
  const bad: string[] = [];
  for (const p of all) {
    const rel = relative(ROOT, p);
    if (rel in SERVER_COLOR_EXEMPT || /\/builtin-skills\//.test(rel)) continue;
    withoutComments(rel, readFileSync(p, "utf8"))
      .split("\n")
      .forEach((line, i) => {
        // 只认 6 / 8 位十六进制：文案里的「订单号 #1001」不算颜色
        if (/(^|[^&\w])#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/.test(line) || /\brgba?\(\s*\d/.test(line)) bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 80)}`);
      });
  }
  assert.deepEqual(bad, [], "服务端页面的颜色放进 server/page-tokens.ts（浅色 + 暗色两套）");
  for (const p of Object.keys(SERVER_COLOR_EXEMPT)) assert.ok(existsSync(join(ROOT, p)), `豁免清单里的文件已经不存在：${p}`);
});
