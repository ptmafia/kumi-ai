/**
 * 设计门禁（spec §18.2）。守住新设计系统的几条硬约束：
 *   1. 色值字面量只能出现在 src/styles/tokens.css（旧的 src/style.css 在 M3 删除前豁免）
 *   2. 不能用任意字号 text-[Npx]，只能用字阶里的类
 *   3. 不能再 import @ptengine/design-components
 *   5. <iframe 只能出现在资产预览组件里，必须 sandbox="allow-scripts"，不能出现 allow-same-origin
 * 规则 4（删除类操作必须走 ConfirmDialog）是启发式规则，M3 启用。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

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
const IFRAME_ALLOWED = new Set(["src/components/ArtifactPanel.tsx"]);

test("规则 5：iframe 只能出现在资产组件里，只给 allow-scripts", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (/allow-same-origin/.test(f.s.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "")))
      bad.push(`${f.p}: 出现 allow-same-origin`);
    if (!/<iframe\b/.test(f.s)) continue;
    if (!IFRAME_ALLOWED.has(f.p)) bad.push(`${f.p}: 不允许在这里使用 iframe`);
    else if (!/sandbox="allow-scripts"/.test(f.s)) bad.push(`${f.p}: iframe 必须 sandbox="allow-scripts"`);
  }
  assert.deepEqual(bad, []);
});
