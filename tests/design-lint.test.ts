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

test("不得使用本库没有的 shadcn 官方 variant 词汇", () => {
  // 本库把官方 outline 叫 secondary、官方 secondary 叫 tertiary。
  // 写 variant="outline" 不会报错，只会静默落回 default 样式。
  // 注意 secondary 在本库是合法词汇（= 官方 outline），不在禁止之列。
  const bad = files.filter((f) => f.s.includes('variant="outline"'));
  assert.deepEqual(
    bad.map((f) => f.p.replace(SRC, "")),
    [],
    "官方 outline 在本库叫 secondary",
  );
});

test("业务代码不得硬编码十六进制色值", () => {
  const bad: string[] = [];
  for (const f of files) {
    if (f.p.endsWith("/components/ui/")) continue;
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
