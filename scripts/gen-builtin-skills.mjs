#!/usr/bin/env node
// 把 server/studio/builtin-skills/<name>/ 下的文件内嵌成 TS 模块（服务端由 esbuild 打包，运行时不读仓库路径）。
// 改了内置技能的任何文件后运行：npm run gen:skills（tests/studio-skill-creator.test.ts 会检查是否同步）。
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../server/studio/builtin-skills/", import.meta.url).pathname;
const out = new URL("../server/studio/builtin-skills.generated.ts", import.meta.url).pathname;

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
  if (current !== render(skills)) {
    console.error("builtin-skills.generated.ts 与源文件不一致，请运行 npm run gen:skills");
    process.exit(1);
  }
} else {
  writeFileSync(out, render(skills));
  console.log(`已生成 ${relative(process.cwd(), out)}（${Object.keys(skills).join(", ")}）`);
}
