// 单一主助手批 2 S2-5：搭建并入 Kumi 后，界面源码里不再出现「构建助手」「用 AI 搭建」「绑定 Agent」（注释也一样）。
// 先覆盖入口所在的目录；会话页、会话列表、src/app/builderAgents.tsx 由各自的任务清理后再加进来。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const DIRS = ["src/features/ontology", "src/features/connections", "src/features/apps", "src/features/home", "src/features/agents", "src/features/settings", "src/features/assets", "src/features/evals", "src/lib"];
const FILES = ["src/app/routes.ts", "src/app/AskKumiCreateRedirect.tsx", "src/app/NewConversationButton.tsx"];
const BANNED = /构建助手|用 AI 搭建|绑定 Agent/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("入口相关的界面源码里没有「构建助手」「用 AI 搭建」「绑定 Agent」", () => {
  const files = [...DIRS.flatMap((d) => walk(join(ROOT, d))), ...FILES.map((f) => join(ROOT, f))];
  const hits = files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .map((line, i) => (BANNED.test(line) ? `${f.slice(ROOT.length)}:${i + 1}: ${line.trim().slice(0, 80)}` : null))
      .filter((x): x is string => !!x),
  );
  assert.deepEqual(hits, []);
});
