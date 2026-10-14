/**
 * 门槛 M09（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：
 * 动效只动 transform / opacity，尊重减少动态——「样式检查：没有动画 width / height / top / left；减少动态时持续时间 ≤ 1ms」。
 *
 * 静态扫描三处：
 *   1. src/styles/*.css 里的 @keyframes（关键帧里写到的属性）与 transition / transition-property 声明；
 *   2. src 下 .ts / .tsx 的字符串字面量里的 Tailwind 过渡类（transition-all、transition-[…]）；
 *   3. 内联样式对象里的 transition / transitionProperty。
 * 布局属性（会引起重排的）一律不许过渡 / 动画：width、height、min/max-*、top、left、right、bottom、inset、margin、padding、
 * grid-template-rows / columns、flex-basis，以及包含它们的 all。
 * 减少动态：全局 CSS 里要有 prefers-reduced-motion: reduce 下对所有元素生效的 animation-duration / transition-duration ≤ 1ms（!important）；
 * 脚本里的平滑滚动（scrollIntoView / scrollTo 的 behavior: "smooth"）不受 CSS 管，必须按减少动态改成直接跳。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const ROOT = new URL("..", import.meta.url).pathname;
const LAYOUT = /^(all|width|height|min-width|max-width|min-height|max-height|top|left|right|bottom|inset(-[a-z-]+)?|margin(-[a-z-]+)?|padding(-[a-z-]+)?|grid-template-rows|grid-template-columns|flex-basis|block-size|inline-size)$/;
/** 每帧重绘的属性（UX 审查 #26）：关键帧与 CSS transition 里也不许动——循环动效改用伪元素的 transform / opacity */
const PAINT = /^(box-shadow|background-position|background-position-[xy]|background-size|background)$/;

function walk(dir: string, re: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, re, out);
    else if (re.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}
const CSS = walk(join(ROOT, "src"), /\.css$/);
const CODE = walk(join(ROOT, "src"), /\.(ts|tsx)$/);
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
const lineAt = (s: string, i: number) => s.slice(0, i).split("\n").length;

/** 从 start（指向 "{"）起配对花括号，返回块内文字 */
function block(s: string, start: number): string {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return s.slice(start + 1, i);
  }
  return s.slice(start + 1);
}

/** CSS 里的违规：关键帧动到布局属性；transition 声明里有布局属性 */
function cssHits(): string[] {
  const bad: string[] = [];
  for (const f of CSS) {
    const css = stripComments(readFileSync(f, "utf8"));
    const rel = relative(ROOT, f);
    for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      const body = block(css, m.index! + m[0].length - 1);
      const props = new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map((x) => x[1]).filter((p) => !p.startsWith("--")));
      for (const p of props) if (LAYOUT.test(p) || PAINT.test(p)) bad.push(`${rel}:${lineAt(css, m.index!)} @keyframes ${m[1]} 动了 ${p}`);
    }
    for (const m of css.matchAll(/(?:^|[;{\s])transition(-property)?\s*:\s*([^;}]+)/g)) {
      const value = m[2].trim();
      // transition: <prop> <duration> …, <prop> …；transition-property: a, b
      const props = value.split(",").map((part) => part.trim().split(/\s+/)[0]);
      for (const p of props) if (LAYOUT.test(p) || PAINT.test(p)) bad.push(`${rel}:${lineAt(css, m.index!)} transition 含 ${p}`);
    }
  }
  return bad;
}

type Lit = { file: string; line: number; text: string };
function literals(file: string): { lits: Lit[]; styles: Lit[]; smooth: Lit[] } {
  const code = readFileSync(file, "utf8");
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = relative(ROOT, file);
  const out = { lits: [] as Lit[], styles: [] as Lit[], smooth: [] as Lit[] };
  const line = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n))
      out.lits.push({ file: rel, line: line(n), text: n.text });
    if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))) {
      const key = n.name.text;
      const v = n.initializer;
      const text = ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v) ? v.text : v.getText(src);
      if (key === "transition" || key === "transitionProperty") out.styles.push({ file: rel, line: line(n), text });
      if (key === "behavior" && /smooth/.test(text)) out.smooth.push({ file: rel, line: line(n), text: n.parent.getText(src).slice(0, 120) });
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}
const scanned = CODE.map(literals);

/** Tailwind 过渡类：transition-all、transition-[a,b]（含变体前缀 motion-safe: 等） */
function classHits(): string[] {
  const bad: string[] = [];
  for (const { lits } of scanned)
    for (const l of lits)
      for (const m of l.text.matchAll(/(?:^|\s)((?:[\w-]+:)*transition-(all|\[[^\]\s]+\]))(?=\s|$)/g)) {
        const props = m[2] === "all" ? ["all"] : m[2].slice(1, -1).split(",").map((x) => x.replaceAll("_", "-"));
        for (const p of props) if (LAYOUT.test(p)) bad.push(`${l.file}:${l.line} ${m[1]}`);
      }
  return bad;
}

/** 内联样式对象里的 transition / transitionProperty */
function styleHits(): string[] {
  const bad: string[] = [];
  for (const { styles } of scanned)
    for (const s of styles) {
      const props = s.text.split(",").map((part) => part.trim().replace(/^["'`]/, "").split(/\s+/)[0]);
      for (const p of props) if (LAYOUT.test(p.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`))) bad.push(`${s.file}:${s.line} transition: ${s.text}`);
    }
  return bad;
}

test("M09：扫描本身——关键帧、transition 声明、Tailwind 过渡类、内联样式都能认出布局属性", () => {
  assert.ok(CSS.some((f) => f.endsWith("base.css")) && CODE.length > 100, "扫到全局样式与前端代码");
  const css = stripComments("@keyframes grow { from { width: 0 } to { width: 10px; opacity: 1 } }");
  const body = block(css, css.indexOf("{", css.indexOf("grow")));
  assert.ok([...body.matchAll(/([a-z-]+)\s*:/g)].some((x) => LAYOUT.test(x[1])));
  for (const p of ["width", "height", "top", "left", "margin-top", "grid-template-rows", "all"]) assert.ok(LAYOUT.test(p), p);
  for (const p of ["transform", "opacity", "translate", "scale", "colors", "box-shadow", "border-color"]) assert.ok(!LAYOUT.test(p), p);
  // 扩到每帧重绘的属性（UX 审查 #26）：关键帧里的 box-shadow、background-position 也算违规
  for (const p of ["box-shadow", "background-position", "background-size"]) assert.ok(PAINT.test(p), p);
  for (const p of ["transform", "opacity", "--fade-start"]) assert.ok(!PAINT.test(p), p);
});

test("M09：样式与 keyframes 不过渡 / 动画 width、height、top、left 等布局属性（只动 transform / opacity）", () => {
  assert.deepEqual([...cssHits(), ...classHits(), ...styleHits()], []);
});

test("M09：减少动态（prefers-reduced-motion: reduce）时全局把动画与过渡持续时间压到 ≤ 1ms", () => {
  const rules: { file: string; body: string }[] = [];
  for (const f of CSS) {
    const css = stripComments(readFileSync(f, "utf8"));
    for (const m of css.matchAll(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*\{/g)) rules.push({ file: relative(ROOT, f), body: block(css, m.index! + m[0].length - 1) });
  }
  assert.ok(rules.length, "全局样式里要有 prefers-reduced-motion: reduce 规则");
  const universal = rules.flatMap((r) => [...r.body.matchAll(/(^|\})\s*([^{}]*)\{([^{}]*)\}/g)].filter((m) => m[2].split(",").map((s) => s.trim()).includes("*")).map((m) => m[3]));
  assert.ok(universal.length, "要有对所有元素（*）生效的规则");
  const ms = (v: string) => (/ms$/.test(v) ? parseFloat(v) : /s$/.test(v) ? parseFloat(v) * 1000 : NaN);
  for (const prop of ["animation-duration", "transition-duration"]) {
    const decl = universal.map((b) => b.match(new RegExp(`${prop}\\s*:\\s*([^;!]+)\\s*(!important)?`))).find(Boolean);
    assert.ok(decl, `减少动态时要设 ${prop}`);
    assert.ok(ms(decl![1].trim()) <= 1, `${prop} = ${decl![1].trim()} 应 ≤ 1ms`);
    assert.ok(decl![2], `${prop} 要 !important（盖过内联样式与工具类）`);
  }
  // 别处再用 !important 把时长改回来，会盖过上面的全局规则。只有滚动驱动的动画（animation-timeline: scroll(...)，跟着滚动位置走、
  // 没有时间上的动效）可以写 animation-duration: auto；其余一律不许。
  const bad: string[] = [];
  for (const f of CSS) {
    const css = stripComments(readFileSync(f, "utf8"));
    for (const m of css.matchAll(/(animation|transition)-duration\s*:\s*([^;!}]+)!important/g)) {
      const v = m[2].trim();
      if (ms(v) <= 1) continue;
      const around = css.slice(Math.max(0, m.index! - 300), m.index! + 200);
      if (m[1] === "animation" && v === "auto" && /animation-timeline\s*:\s*scroll\(/.test(around)) continue;
      bad.push(`${relative(ROOT, f)}:${lineAt(css, m.index!)} ${m[0]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("M09：减少动态时脚本里的平滑滚动也改成直接跳（behavior: \"smooth\" 不能写死）", () => {
  // 写死的 "smooth" 不受 CSS 的 scroll-behavior 管；要按 matchMedia("(prefers-reduced-motion: reduce)") 选 auto / smooth
  const bad = scanned.flatMap((x) => x.smooth).filter((s) => !/reduce|motion/i.test(s.text)).map((s) => `${s.file}:${s.line} ${s.text}`);
  assert.deepEqual(bad, []);
});
