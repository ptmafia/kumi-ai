import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = new URL("../src/", import.meta.url).pathname;
function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}
const files = walk(SRC).map((p) => ({ p, s: readFileSync(p, "utf8") }));

// 覆盖三种写法：
//   1. variant="outline"                      属性字面量
//   2. variant={cond ? "outline" : "default"} 表达式容器内的字符串（限同一对 {} 内，不跨嵌套大括号）
//   3. variant: "outline"                     对象属性
// 单双引号和反引号都算。要求 "outline" 紧贴 variant（同一属性/表达式内），
// 不会碰到注释里提到的 outline 这个词，也不会碰到 CSS 的 outline 属性（那没有 variant 关键字在附近）。
const OUTLINE_RE =
  /variant\s*=\s*(["'`])outline\1|variant\s*:\s*(["'`])outline\2|variant\s*=\s*\{[^{}]*(["'`])outline\3[^{}]*\}/;

test("不得使用本库没有的 shadcn 官方 variant 词汇", () => {
  // 本库把官方 outline 叫 secondary、官方 secondary 叫 tertiary。
  // 写 variant="outline" 不会报错，只会静默落回 default 样式。
  // 注意 secondary 在本库是合法词汇（= 官方 outline），不在禁止之列。
  const bad = files.filter((f) => OUTLINE_RE.test(f.s));
  assert.deepEqual(
    bad.map((f) => f.p.replace(SRC, "")),
    [],
    "官方 outline 在本库叫 secondary",
  );
});

test("业务代码不得硬编码十六进制色值", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (f.p.includes("/components/ui/")) continue;
    for (const [i, line] of f.s.split("\n").entries()) {
      if (/#[0-9a-fA-F]{3,8}\b/.test(line))
        bad.push(`${f.p.replace(SRC, "")}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], "改用设计系统的语义类名");
});

test("业务代码不得占用库的私有命名空间", () => {
  const bad = files.filter(
    (f) => /--ptx-(?!host-)/.test(f.s) || /className="[^"]*\bptx-/.test(f.s),
  );
  assert.deepEqual(
    bad.map((f) => f.p.replace(SRC, "")),
    [],
    "--ptx-* 与 ptx- 前缀是库私有，只有 --ptx-host-* 可写",
  );
});

// 库的明文规约：「className 只做布局（宽度/间距/对齐），不改观感」——宿主能覆盖的只有
// 6 个 --ptx-host-* 变量，字号/行高/圆角/颜色/阴影/动画其余一切覆盖无效。给库组件传这些
// className 不报错、不生效，是隐形死代码（已用真实浏览器 getComputedStyle 反复实测证实，
// 见 task-7-report：AlertDialogAction 传 bg-destructive 渲染成完全透明的按钮）。
//
// 库组件名单从 src/components/ui/*.tsx 的具名再导出里动态推导，覆盖库更新新增的组件，
// 不需要手动维护清单。
const UI_DIR = new URL("../src/components/ui/", import.meta.url).pathname;
const LIB_COMPONENTS = new Set<string>();
for (const name of readdirSync(UI_DIR).filter((f) => f.endsWith(".tsx"))) {
  const s = readFileSync(join(UI_DIR, name), "utf8");
  for (const m of s.matchAll(/export\s*\{([^}]+)\}/gs)) {
    for (let part of m[1].split(",")) {
      part = part.trim();
      if (!part) continue;
      const asMatch = part.match(/^[A-Za-z0-9_]+\s+as\s+([A-Za-z0-9_]+)$/);
      const exported = asMatch ? asMatch[1] : part;
      // 只要组件（大写开头），排除 buttonVariants/badgeVariants/toast 等辅助函数
      // 和 type-only 导出。
      if (/^[A-Z][A-Za-z0-9]*$/.test(exported)) LIB_COMPONENTS.add(exported);
    }
  }
}

// 六类观感 className：text-*（排除 text-align/whitespace 关键字，那些是布局，不是观感）、
// font-*、bg-*、rounded(-*)?、shadow(-*)?、border-<颜色>（排除 border 本身、边框宽度数字
// 和 solid/dashed 等边框样式关键字——那些是结构/布局，不是"颜色不能单独承载含义"里的颜色）。
// 允许的布局类（w-* h-* flex* gap-* p-* m-* justify-* items-* space-*）天然不在这六类范围内。
const FORBIDDEN_CATEGORIES: { label: string; re: RegExp }[] = [
  {
    label: "text-*（字号/颜色）",
    re: /\btext-(?!left\b|right\b|center\b|justify\b|start\b|end\b|nowrap\b|wrap\b|balance\b|pretty\b|ellipsis\b|clip\b)[a-zA-Z0-9[]/,
  },
  { label: "font-*", re: /\bfont-[a-zA-Z]/ },
  { label: "bg-*", re: /\bbg-[a-zA-Z0-9[]/ },
  {
    label: "rounded(-*)?",
    re: /\brounded(?:-[a-zA-Z0-9[][a-zA-Z0-9[\]/.%-]*)?\b/,
  },
  {
    label: "shadow(-*)?",
    re: /\bshadow(?:-[a-zA-Z0-9[][a-zA-Z0-9[\]/.%-]*)?\b/,
  },
  {
    label: "border-<颜色>",
    re: /\bborder-(?!solid\b|dashed\b|dotted\b|double\b|none\b|hidden\b|separate\b|collapse\b|spacing\b|[0-9])[a-zA-Z]/,
  },
];

// 已知例外基线（本条规则新增时就已存在，且都不在本任务的可改文件范围内，逐条用真实浏览器
// getComputedStyle 验证过，不是"猜它可能没事"）：
//   - Conversations.tsx CardHeader/CardTitle 的 bg-muted/text-sm：CardHeader/CardTitle
//     库源码里完全没有自己的 ptx-bg-*/ptx-text-*（字号）类，没有竞争对象，className 干净
//     生效（实测 CardTitle text-sm：fontSize 16px→14px）。
//   - Conversations.tsx CollapsibleTrigger 的 hover:bg-muted：CollapsibleTrigger 是
//     CollapsiblePrimitive.CollapsibleTrigger 的直接透传，库完全没有包装、没有自己的
//     className，不存在"覆盖无效"这回事。
//   - Conversations.tsx DropdownMenuItem 的 text-destructive：静息态库没有设置文字颜色类，
//     没有竞争对象。
//   - common.tsx SelectTrigger 的 bg-white、AlertDialogAction 的 bg-destructive：这两处
//     库组件内部确实有同类竞争 class（ptx-bg-transparent / ptx-bg-primary），实测证实
//     className 覆盖不生效（AlertDialogAction 那处渲染成完全透明、不可见的按钮，见
//     task-7-report 的复现记录）——是真违规，但改动这两个文件不在本任务范围内，作为已知
//     债务留给触碰这些文件的后续任务修，不在此拦。
// 新代码不得再往这份名单里加——新增一行前，先按上面的方法真实验证，不能靠猜测。
const KNOWN_EXCEPTIONS = new Set([
  "Conversations.tsx:CardHeader",
  "Conversations.tsx:CardTitle",
  "Conversations.tsx:CollapsibleTrigger",
  "Conversations.tsx:DropdownMenuItem",
  "common.tsx:SelectTrigger",
  "common.tsx:AlertDialogAction",
]);

function scanLibComponentClassName(file: { p: string; s: string }) {
  const hits: { component: string; line: number; category: string }[] = [];
  const relPath = file.p.replace(SRC, "");
  if (!/^components\/[^/]+\.tsx$/.test(relPath)) return hits; // 只看 components/ 直属文件，不含 ui/
  const tagRe = /<([A-Z][A-Za-z0-9]*)\b/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(file.s))) {
    const component = m[1];
    if (!LIB_COMPONENTS.has(component)) continue;
    if (KNOWN_EXCEPTIONS.has(`${relPath.split("/").pop()}:${component}`))
      continue;
    const start = m.index;
    let end = file.s.indexOf("<", start + 1);
    if (end === -1) end = file.s.length;
    const tagChunk = file.s.slice(start, end); // 下一个 "<" 之前必然还在同一个开标签内，
    // 绕开箭头函数 "=>" 里 ">" 字符导致的误截断
    const clsMatch = tagChunk.match(/className\s*=\s*(["'`])([\s\S]*?)\1/);
    if (!clsMatch) continue;
    const value = clsMatch[2];
    for (const cat of FORBIDDEN_CATEGORIES) {
      if (cat.re.test(value)) {
        const line = file.s.slice(0, start).split("\n").length;
        hits.push({ component, line, category: cat.label });
        break;
      }
    }
  }
  return hits;
}

test("不得给库组件传观感 className（字号/颜色/圆角/阴影等覆盖不生效）", () => {
  const bad: string[] = [];
  for (const f of files) {
    for (const h of scanLibComponentClassName(f)) {
      bad.push(
        `${f.p.replace(SRC, "")}:${h.line} <${h.component}> 传了 ${h.category}`,
      );
    }
  }
  assert.deepEqual(
    bad,
    [],
    "库组件的观感只能通过库自带的 variant/size 等 prop 改；需要不同观感时换库组件，" +
      "不要用 className 硬改颜色/字号/圆角/阴影（class-variance-authority 生成的少数组件，" +
      "如 AlertDialogAction，可以用库导出的 buttonVariants({variant:...}) 计算出 className，" +
      "那是函数调用不是字面量字符串，不会被这条规则误伤）",
  );
});
