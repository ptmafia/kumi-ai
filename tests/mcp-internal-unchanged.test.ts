/**
 * Kumi 作为 MCP 服务端不改 Kumi 内部助手的行为（设计 §1.1 第 6 条、§10.3、§11.1「内部不变」）：
 * - 生成 Kumi 模型看到的内容（系统提示词、内部工具的定义与描述、本体 / 背景 / 自动化 / 规则工具）的源文件与 main 逐字一致；
 *   内部结果文字由 tests/trust-model-visible.test.ts、tests/live-progress-model-visible.test.ts 的基准锁住（不改基准照常通过）；
 * - 改到内部的几处只在「外部来源」时生效：无人值守判断只多认 source = mcp 的会话（普通会话、自动规则会话照旧）；
 *   挂起确认按种类分派时自动规则的行照旧交给自动规则（result 里是 rule）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("mcp-internal-unchanged");
after(async () => {
  await teardownTestDb();
});

/** 决定模型看到什么的文件：提示词、工具编译与描述、本体 / 背景 / 自动化 / 规则 / 动作工具、卡片与提问工具、运行保护的提醒 */
const MODEL_VISIBLE = [
  "server/engine/kumi.ts",
  "server/engine/tools.ts",
  "server/engine/wiring.ts",
  "server/engine/run-config.ts",
  "server/engine/durable/kumi-run.ts",
  "server/engine/interactive.ts",
  "server/engine/language-reminder.ts",
  "server/engine/loop-guard.ts",
  "server/engine/cards/ask-user.ts",
  "server/ontology/tools.ts",
  "server/ontology/summary.ts",
  "server/ontology/basis.ts",
  "server/ontology/kumi-scope.ts",
  "server/ontology/action-tools.ts",
  "server/ontology/rule-tools.ts",
  "server/ontology/context/tools.ts",
  "server/ontology/live-progress.ts",
  "server/automations/tools.ts",
  "shared/run-guard.ts",
];

// 只在 MCP 相关分支上检查（证明「MCP 服务端不改 Kumi 内部」）。合进 main 之后，别的分支正常改这些文件
// （按稳定性规则跑对照）不该被它拦下——模型可见内容的回归由 trust-model-visible 等基准与稳定性对照负责。
test("生成 Kumi 模型可见内容的源文件与 main 逐字一致（只在 MCP 分支上）", (t) => {
  const root = new URL("..", import.meta.url).pathname;
  let branch = "";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {}
  // 只认 MCP 服务端的分支（feat/mcp-server 一类）：fix/mcp-notice-on-use 这种改外部 MCP 连接提醒的分支名里也有 mcp，
  // 但它不是「Kumi 作为 MCP 服务端」，按稳定性规则正常改这些文件（给模型的文字不变由各自的测试锁住）
  if (!/mcp-server/i.test(branch)) return t.skip(`当前分支 ${branch || "未知"} 不是 MCP 服务端分支`);
  let base = "";
  try {
    base = execFileSync("git", ["merge-base", "HEAD", "main"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return; // 没有 git 历史的环境（打包后的源码）不检查
  }
  const changed = execFileSync("git", ["diff", "--name-only", base, "--", ...MODEL_VISIBLE.filter((f) => { try { execFileSync("git", ["cat-file", "-e", `${base}:${f}`], { cwd: root }); return true; } catch { return false; } })], { cwd: root, encoding: "utf8" }).trim();
  assert.equal(changed, "", `这些文件改了（会改 Kumi 模型看到的内容，要跑稳定性对照）：\n${changed}`);
});

test("无人值守只多认 source = mcp：普通会话照旧，自动规则会话照旧", async () => {
  const { runIsAutomation } = await import("../server/engine/approval-mode.ts");
  const { workspaceId } = await seedWorkspace({ workspaceId: "ws_iu", userId: "u_iu" });
  const t = Date.now();
  const mk = async (id: string, extra: Record<string, unknown>) => {
    await insertRow("sessions", { id, workspaceId, agentId: "a", name: id, archived: false, activeRun: null, createdAt: t, updatedAt: t, storagePath: null, activeBranch: null, lastPreview: null, needsResume: false, appRef: null, appUserId: null, kind: "conversation", createdBy: "u_iu", approvalMode: null, ...extra });
    await insertRow("runs", { id: `run_${id}`, workspaceId, sessionId: id, status: "completed", mode: "live", snapshot: "{}", inputTokens: 0, outputTokens: 0, turns: 0, toolCalls: 0, error: null, createdAt: t, finishedAt: t, lane: null, parentRunId: null, parentToolCallId: null, cost: 0, instanceId: null, heartbeatAt: null, agentId: "a", reasoningMs: 0, waitedMs: 0, guard: null });
  };
  await mk("s_plain", {});
  await mk("s_auto", { kind: "automation" });
  await mk("s_mcp", { source: "mcp" });
  assert.equal(await runIsAutomation(workspaceId, "run_s_plain"), false);
  assert.equal(await runIsAutomation(workspaceId, "run_s_auto"), true);
  assert.equal(await runIsAutomation(workspaceId, "run_s_mcp"), true);
});

test("挂起确认按种类分派：自动规则的行照旧交给自动规则", async () => {
  const { preparedKindOf } = await import("../server/engine/approval.ts");
  assert.equal(preparedKindOf({ result: JSON.stringify({ rule: { ruleId: "r", runId: "x", action: "a", ids: [], title: "", actionTitle: "" } }) }), "rule");
  assert.equal(preparedKindOf({ result: null }), "rule");
  assert.equal(preparedKindOf({ result: JSON.stringify({ mcp: { grantId: "g" } }) }), "mcp");
});
