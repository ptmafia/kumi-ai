// 单一主助手批 2：搭建并入 Kumi 后，源码（界面、服务端给用户 / 模型看的文案、字典、内置技能）里不再出现
// 「构建助手」「用 AI 搭建」「绑定 Agent」（注释也一样）。只排除数据库迁移（历史）。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["src", "server", "shared"];
const FILES: string[] = [];
const SKIP = /server\/db\/migrations\//;
const BANNED = /构建助手|用 AI 搭建|绑定 Agent/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (SKIP.test(p)) return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|md)$/.test(n) ? [p] : [];
  });
}

test("源码里没有「构建助手」「用 AI 搭建」「绑定 Agent」", () => {
  const files = [...DIRS.flatMap((d) => walk(join(ROOT, d))), ...FILES.map((f) => join(ROOT, f))];
  const hits = files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .map((line, i) => (BANNED.test(line) ? `${f.slice(ROOT.length)}:${i + 1}: ${line.trim().slice(0, 80)}` : null))
      .filter((x): x is string => !!x),
  );
  assert.deepEqual(hits, []);
});
