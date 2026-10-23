/**
 * THIRD_PARTY_NOTICES.txt 由 scripts/gen-third-party-notices.mjs 生成：每个直接依赖（package.json，仓库自己的 file: 包除外）
 * 都按当前安装的版本列在里面；不再有已经移除的旧运行时包。依赖升级后没重新生成就会失败——跑 npm run gen:notices。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const notices = readFileSync(join(root, "THIRD_PARTY_NOTICES.txt"), "utf8");
const headers = new Set(notices.split("\n").filter((_, i, all) => all[i - 1] === "=".repeat(70)));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("每个直接依赖都按已安装版本列出（file: 依赖除外）", () => {
  const missing: string[] = [];
  for (const [name, spec] of Object.entries<string>({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (/^(file|link|workspace):/.test(spec)) continue;
    const dir = realpathSync(join(root, "node_modules", name));
    const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
    if (!headers.has(`${name} ${version}`)) missing.push(`${name} ${version}`);
  }
  assert.deepEqual(missing, [], "重新生成：npm run gen:notices");
});

test("运行时包是 pi 1.4.0（pi-durable、pi-mcp 在内），已移除的旧 Core 包不在里面；手写的声明保留", () => {
  for (const n of ["@earendil-works/pi-durable 1.4.0", "@earendil-works/pi-mcp 1.4.0", "@earendil-works/pi-ai 1.4.0", "@earendil-works/chord 1.4.0"]) assert.ok(headers.has(n), n);
  assert.ok(![...headers].some((h) => h.startsWith("@earendil-works/pi-agent-core")));
  assert.ok(![...headers].some((h) => h.startsWith("@sentry/node")), "仓库自己的空实现不列");
  for (const s of ["shadcn/ui components (src/components/ui)", "AWS SigV4 signing test suite (tests/fixtures/aws-sigv4)", "Newsreader 1.003"]) assert.ok(notices.includes(s), s);
});
