/**
 * 运行限制（2026-10-09 用户裁定：长任务多）：新建 Agent 默认最多 200 轮、6 小时；运行时间上限从 7200 提到 21600 秒；
 * 时间只算 Agent 实际干活的时间（等你不算，runTimeLeftMs）；界面上写成「6 小时」而不是「21600 秒」。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("run-limits");
test.after(async () => teardownTestDb());
const { agentSchema } = await import("../server/store.ts");
const { runTimeLeftMs } = await import("../server/engine/human-wait.ts");
const { defaultAgent } = await import("../shared/types.ts");
const { rangeHelp, readableSeconds } = await import("../src/features/agents/runtime.ts");
const { draftFromConfig, validateAgent, newAgentDraft } = await import("../src/features/agents/model.ts");
const { groupSummary } = await import("../src/features/agents/editor/AdvancedTab.tsx");

test("服务端：默认 200 轮、21600 秒；21600 能存、21601 不行", () => {
  const d = agentSchema.parse({ prompt: "p", providerId: "demo" });
  assert.deepEqual([d.maxTurns, d.timeoutSeconds], [200, 21_600]);
  assert.equal(agentSchema.safeParse({ prompt: "p", providerId: "demo", timeoutSeconds: 21_600 }).success, true);
  assert.equal(agentSchema.safeParse({ prompt: "p", providerId: "demo", timeoutSeconds: 21_601 }).success, false);
  assert.equal(agentSchema.safeParse({ prompt: "p", providerId: "demo", maxTurns: 201 }).success, false);
});

test("编辑器：新建默认取上限；21600 校验通过；没有这两个键的老配置读成新默认值", () => {
  const n = newAgentDraft({ resources: [] });
  assert.deepEqual([n.maxTurns, n.timeoutSeconds], ["200", "21600"]);
  assert.equal(validateAgent({ ...n, name: "x", prompt: "p" }, { resources: [] }).timeoutSeconds, undefined);
  assert.ok(validateAgent({ ...n, name: "x", prompt: "p", timeoutSeconds: "21601" }, { resources: [] }).timeoutSeconds);
  const old = draftFromConfig("A", { prompt: "p" });
  assert.deepEqual([old.maxTurns, old.timeoutSeconds], [String(defaultAgent.maxTurns), String(defaultAgent.timeoutSeconds)]);
});

test("易读的时间：6 小时、2 小时 30 分、3 分钟、1 分 30 秒、45 秒；「模型与运行」组摘要写 6 小时；说明写明按分钟填、等你不算", () => {
  assert.equal(readableSeconds(21_600), "6 小时");
  assert.equal(readableSeconds(9_000), "2 小时 30 分");
  assert.equal(readableSeconds(180), "3 分钟");
  assert.equal(readableSeconds(90), "1 分 30 秒");
  assert.equal(readableSeconds(45), "45 秒");
  const n = newAgentDraft({ resources: [] });
  assert.match(groupSummary("limits", n), /^最多 200 轮 · 6 小时 · /);
  assert.doesNotMatch(groupSummary("limits", n), /21600/);
  assert.match(rangeHelp("timeoutSeconds"), /按分钟填，范围 0.25–360 分钟/);
  assert.match(rangeHelp("timeoutSeconds"), /等你确认或回答的时间不算/);
  assert.doesNotMatch(rangeHelp("timeoutSeconds"), /包含等待工具确认/);
});

test("运行时间只算干活的时间：等了 2 小时，6 小时上限还剩 5 小时 59 分", () => {
  const left = runTimeLeftMs({ startedAt: 0, limitMs: 21_600_000, waitedMs: 7_200_000, now: 7_260_000 });
  assert.equal(left, 21_600_000 - 60_000);
});
