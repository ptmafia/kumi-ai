#!/usr/bin/env node
// 把 server/studio/builtin-skills/<name>/ 下的文件内嵌成 TS 模块（服务端由 esbuild 打包，运行时不读仓库路径）。
// 同时从 Studio 的设计 tokens 生成 app-creator 模板的 studio-theme.css。
// 改了内置技能的任何文件（或 src/styles/tokens.css、scripts/app-theme/）后运行：npm run gen:skills（tests/studio-skill-creator.test.ts 会检查是否同步）。
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../server/studio/builtin-skills/", import.meta.url).pathname;
const out = new URL("../server/studio/builtin-skills.generated.ts", import.meta.url).pathname;
const tokensCss = new URL("../src/styles/tokens.css", import.meta.url).pathname;
const componentsCss = new URL("./app-theme/components.css", import.meta.url).pathname;
const themeOut = join(root, "app-creator/templates/vite-ts/src/studio-theme.css");

/**
 * app-creator 模板的 studio-theme.css：应用嵌在 Studio 里，外观要和主界面一模一样。
 * 变量直接取自 Studio 的 src/styles/tokens.css（:root 与 @theme 里的颜色、字体、圆角、阴影、字阶，跳过 Tailwind 的 --color-* 别名），
 * 再接上 scripts/app-theme/components.css（与 Studio 组件同尺寸同配色的按钮、输入框、卡片……）。Studio 改了 tokens 后重新生成即可同步。
 */
export function renderTheme(tokens, components) {
  const decls = [...tokens.matchAll(/^\s*(--(?!color-)[\w-]+):\s*([^;]+);/gm)].map(([, n, v]) => `  ${n}: ${v.trim()};`);
  return (
    "/* 由 Pi Studio 生成，不要手改：与 Studio 主界面同一套设计变量与组件样式。应用只用这里的变量和类，不要另起配色。 */\n" +
    `:root {\n${decls.join("\n")}\n}\n\n` +
    components
  );
}
const theme = renderTheme(readFileSync(tokensCss, "utf8"), readFileSync(componentsCss, "utf8"));

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith(".") || name === "__pycache__") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files.push(...walk(p));
    else files.push(p);
  }
  return files;
}

if (!process.argv.includes("--check")) writeFileSync(themeOut, theme);

const skills = {};
for (const name of readdirSync(root).sort()) {
  const dir = join(root, name);
  if (!statSync(dir).isDirectory()) continue;
  skills[name] = {};
  for (const f of walk(dir)) skills[name][relative(dir, f)] = readFileSync(f, "utf8");
}

export function render(s) {
  return `// 由 scripts/gen-builtin-skills.mjs 生成，不要手改。源文件在 server/studio/builtin-skills/。\nexport const BUILTIN_SKILL_FILES: Record<string, Record<string, string>> = ${JSON.stringify(s, null, 2)};\n`;
}

if (process.argv.includes("--check")) {
  const current = readFileSync(out, "utf8");
  if (current !== render(skills) || readFileSync(themeOut, "utf8") !== theme) {
    console.error("builtin-skills.generated.ts 与源文件不一致，请运行 npm run gen:skills");
    process.exit(1);
  }
} else {
  writeFileSync(out, render(skills));
  console.log(`已生成 ${relative(process.cwd(), out)}（${Object.keys(skills).join(", ")}）`);
}
