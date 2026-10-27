#!/usr/bin/env node
// 把 server/engine/builtin-skills/<name>/ 下的文件内嵌成 TS 模块（服务端由 esbuild 打包，运行时不读仓库路径）。
// 同时从 Kumi 的设计 tokens 生成 app-creator 模板的 kumi-theme.css。
// 改了内置技能的任何文件（或 src/styles/tokens.css、tokens-dark.css、scripts/app-theme/）后运行：npm run gen:skills（tests/engine-skill-creator.test.ts 会检查是否同步）。
// 另外把 server/mcp-server/skills/<name>/ 内嵌成 server/mcp-server/skills.generated.ts（Kumi 作为 MCP 服务端对外提供的技能，带每个文件的 sha256 与字节数）。
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../server/engine/builtin-skills/", import.meta.url).pathname;
const out = new URL("../server/engine/builtin-skills.generated.ts", import.meta.url).pathname;
const tokensCss = new URL("../src/styles/tokens.css", import.meta.url).pathname;
const componentsCss = new URL("./app-theme/components.css", import.meta.url).pathname;
const themeOut = join(root, "app-creator/templates/vite-ts/src/kumi-theme.css");

/**
 * app-creator 模板的 kumi-theme.css：应用嵌在 Kumi 里，外观要和主界面一模一样。
 * 变量直接取自 Kumi 的 src/styles/tokens.css（:root 与 @theme 里的颜色、字体、圆角、阴影、字阶，跳过 Tailwind 的 --color-* 别名与只给标志用的 --logo-*），
 * 再接上 scripts/app-theme/components.css（与 Kumi 组件同尺寸同配色的按钮、输入框、卡片……）。Kumi 改了 tokens 后重新生成即可同步。
 */
export function renderTheme(tokens, components, dark = "") {
  const pick = (css) => [...css.matchAll(/^\s*(--(?!color-|logo-)[\w-]+):\s*([^;]+);/gm)].map(([, n, v]) => `  ${n}: ${v.trim()};`);
  // 暗色块（src/styles/tokens-dark.css）：应用在 <html data-kumi-theme="follow"> 时由 kumi-sdk.js 按 Kumi 的外观写 data-theme（docs/superpowers/specs/2026-10-26-dk-design.md §五）
  const darkDecls = dark ? pick(dark) : [];
  return (
    "/* 由 Kumi 生成，不要手改：与 Kumi 主界面同一套设计变量与组件样式。应用只用这里的变量和类，不要另起配色。 */\n" +
    `:root {\n${pick(tokens).join("\n")}\n}\n\n` +
    (darkDecls.length
      ? `:root[data-theme="dark"] {\n  color-scheme: dark;\n${darkDecls.join("\n")}\n}\n\n` +
        // 跟随的应用握手前还不知道 Kumi 的外观：先按系统猜，系统深色时不闪白
        `@media (prefers-color-scheme: dark) {\n  :root[data-kumi-theme="follow"]:not([data-theme]) {\n    color-scheme: dark;\n${darkDecls.map((d) => "  " + d).join("\n")}\n  }\n}\n\n`
      : "") +
    components
  );
}
const tokensDarkCss = new URL("../src/styles/tokens-dark.css", import.meta.url).pathname;
const theme = renderTheme(readFileSync(tokensCss, "utf8"), readFileSync(componentsCss, "utf8"), readFileSync(tokensDarkCss, "utf8"));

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
  return `// 由 scripts/gen-builtin-skills.mjs 生成，不要手改。源文件在 server/engine/builtin-skills/。\nexport const BUILTIN_SKILL_FILES: Record<string, Record<string, string>> = ${JSON.stringify(s, null, 2)};\n`;
}

// MCP 服务端对外的技能（Skills over MCP，设计 docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md §6）
const mcpRoot = new URL("../server/mcp-server/skills/", import.meta.url).pathname;
const mcpOut = new URL("../server/mcp-server/skills.generated.ts", import.meta.url).pathname;
const mcpSkills = {};
for (const name of readdirSync(mcpRoot).sort()) {
  const dir = join(mcpRoot, name);
  if (!statSync(dir).isDirectory()) continue;
  mcpSkills[name] = {};
  for (const f of walk(dir)) {
    const bytes = readFileSync(f);
    mcpSkills[name][relative(dir, f)] = { text: bytes.toString("utf8"), sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  }
}
export function renderMcp(s) {
  return `// 由 scripts/gen-builtin-skills.mjs 生成，不要手改。源文件在 server/mcp-server/skills/。\nexport const MCP_SKILL_FILES: Record<string, Record<string, { text: string; sha256: string; size: number }>> = ${JSON.stringify(s, null, 2)};\n`;
}

if (process.argv.includes("--check")) {
  const current = readFileSync(out, "utf8");
  let mcpCurrent = "";
  try {
    mcpCurrent = readFileSync(mcpOut, "utf8");
  } catch {
    mcpCurrent = "";
  }
  if (mcpCurrent !== renderMcp(mcpSkills)) {
    console.error("server/mcp-server/skills.generated.ts 与源文件不一致，请运行 npm run gen:skills");
    process.exit(1);
  }
  if (current !== render(skills) || readFileSync(themeOut, "utf8") !== theme) {
    console.error("builtin-skills.generated.ts 与源文件不一致，请运行 npm run gen:skills");
    process.exit(1);
  }
} else {
  writeFileSync(out, render(skills));
  console.log(`已生成 ${relative(process.cwd(), out)}（${Object.keys(skills).join(", ")}）`);
  writeFileSync(mcpOut, renderMcp(mcpSkills));
  console.log(`已生成 ${relative(process.cwd(), mcpOut)}（${Object.keys(mcpSkills).join(", ")}）`);
}
