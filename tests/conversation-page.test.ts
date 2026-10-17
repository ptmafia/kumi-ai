import test from "node:test";
import assert from "node:assert/strict";
import { agentModelLabel, agentCapabilities, isDemoAgent } from "../src/app/agentInfo.ts";
import { sessionStats, sessionTitle } from "../src/features/conversation/stats.ts";
import { resyncOutcome } from "../src/features/conversation/resync.ts";

const provider = { id: "p1", kind: "provider", name: "团队默认模型", data: { model: "gpt-5" } } as any;
const agent = (data: any) => ({ id: "a", kind: "agent", name: "A", data }) as any;

test("agentModelLabel：写模型连接的名称，不写服务商给的模型名（乔布斯评审 P0-2）；Kumi 不写（它用哪个由设置现算）", () => {
  assert.equal(agentModelLabel(agent({ providerId: "demo" }), [provider]), "演示模型");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "gpt-5-mini" }), [provider]), "团队默认模型");
  assert.equal(agentModelLabel(agent({ providerId: "p1", model: "" }), [provider]), "团队默认模型");
  assert.equal(agentModelLabel(agent({ providerId: "gone", model: "" }), [provider]), "模型未配置");
  assert.equal(agentModelLabel(agent({ providerId: "demo", system: "kumi" }), [provider]), "");
});

test("agentCapabilities 与 isDemoAgent（老数据缺字段按 0 处理）", () => {
  assert.deepEqual(agentCapabilities(agent({ skillIds: ["s"], toolIds: ["t1", "t2"] })), { skills: 1, tools: 2, mcps: 0, integrations: 0, ontologies: 0 });
  assert.deepEqual(agentCapabilities(agent({ integrationIds: ["i1"] })).integrations, 1);
  assert.equal(isDemoAgent(agent({ providerId: "demo" })), true);
});

const userTurn = (id: string) => ({ id, user: { id, text: "问", createdAt: 0 }, items: [], running: false }) as any;

test("sessionStats：轮数 = 用户提问次数（一问一答算一轮），累计工具调用；只有存在真实模型运行时才统计 token", () => {
  const runs = [
    { turns: 3, toolCalls: 2, inputTokens: 0, outputTokens: 0, mode: "demo" },
    { turns: 1, toolCalls: 0, inputTokens: 100, outputTokens: 20, mode: "live" },
  ] as any;
  const turns = [userTurn("u1"), userTurn("u2")];
  assert.deepEqual(sessionStats(runs, turns), { turns: 2, toolCalls: 2, tokens: 120, cost: 0 });
  assert.deepEqual(sessionStats([runs[0]], [turns[0]]), { turns: 1, toolCalls: 2, tokens: null, cost: null });
});

test("sessionStats（回归）：只有一条用户消息、模型调了 3 次（run.turns=3）的会话显示 1 轮，不是 3 轮", () => {
  const runs = [{ turns: 3, toolCalls: 2, inputTokens: 50, outputTokens: 10, mode: "live", cost: 0 }] as any;
  // 不以用户消息开头的一段（历史数据以回复开头）不算一轮
  const turns = [{ id: "t0", user: null, items: [], running: false }, userTurn("u1")] as any;
  assert.equal(sessionStats(runs, turns).turns, 1);
});

test("sessionTitle：以 bootstrap 里的会话为准（侧栏改名、自动命名后会话页跟着变）", () => {
  assert.equal(sessionTitle({ name: "新名字" } as any, { name: "旧名字" } as any), "新名字");
  assert.equal(sessionTitle(undefined, { name: "旧名字" } as any), "旧名字");
  assert.equal(sessionTitle(undefined, undefined), "会话");
});

test("sessionTitle（M4）：页头就地改名成功后、bootstrap 刷新回来之前，先显示本地的新名字，不闪回旧名", () => {
  // staleBootName：改名那一刻 bootstrap 里的旧名；bootstrap 还是它，说明还没刷新
  assert.equal(sessionTitle({ name: "旧名字" } as any, { name: "新名字" } as any, "旧名字"), "新名字");
  // bootstrap 刷新回来了（或者别处又改了名）：回到以 bootstrap 为准
  assert.equal(sessionTitle({ name: "新名字" } as any, { name: "新名字" } as any, "旧名字"), "新名字");
  assert.equal(sessionTitle({ name: "侧栏又改的" } as any, { name: "新名字" } as any, "旧名字"), "侧栏又改的");
  // 会话不在 bootstrap 的 300 条里：一直用本地加载的那份（改名后已经就地更新）
  assert.equal(sessionTitle(undefined, { name: "新名字" } as any, null), "新名字");
});

// 发送失败后重新同步（修复第 1 轮 F1）：按服务端的真实状态决定草稿怎么处理
const detail = (activeRun: string | null, userTexts: string[]) =>
  ({
    session: { id: "s", activeRun },
    messages: userTexts.map((t, i) => ({ id: `u${i}`, role: "user", content: t, data: {}, runId: "r", createdAt: i })),
    runs: [],
  }) as any;

test("resyncOutcome：这段输入已经落库 → clear（比较前两边 trim）", () => {
  assert.equal(resyncOutcome(detail(null, ["早先的", " 诊断一下 "]), "诊断一下", undefined), "clear");
  assert.equal(resyncOutcome(detail("r2", ["诊断一下"]), "诊断一下", 409), "clear");
});

test("resyncOutcome：网络错误、但服务端已经有在途运行 → clear（请求其实发到了）", () => {
  assert.equal(resyncOutcome(detail("r1", []), "诊断一下", undefined), "clear");
});

test("resyncOutcome：409 且有在途运行（别的运行）→ keep，草稿留着", () => {
  assert.equal(resyncOutcome(detail("r1", ["别的输入"]), "诊断一下", 409), "keep");
});

test("resyncOutcome：网络错误、没有在途运行、也没落库 → restore", () => {
  assert.equal(resyncOutcome(detail(null, ["别的输入"]), "诊断一下", undefined), "restore");
  assert.equal(resyncOutcome(detail(null, []), "诊断一下", 409), "restore");
});

test("sessionStats：成本按顶层运行累加；只有演示运行时为 null", () => {
  const runs = [
    { turns: 1, toolCalls: 0, inputTokens: 10, outputTokens: 2, mode: "live", cost: 0.0012 },
    { turns: 1, toolCalls: 0, inputTokens: 10, outputTokens: 2, mode: "live", cost: 0.0008 },
  ] as any;
  assert.ok(Math.abs(sessionStats(runs, []).cost! - 0.002) < 1e-12);
  assert.equal(sessionStats([{ turns: 1, toolCalls: 0, inputTokens: 0, outputTokens: 0, mode: "demo", cost: 0 }] as any, []).cost, null);
});

test("sessionStats：同一行统计口径一致——工具调用、tokens、费用是整个会话的合计，轮数也加上其他分支的提问", () => {
  const runs = [
    { turns: 1, toolCalls: 1, inputTokens: 10, outputTokens: 5, mode: "live" },
    { turns: 1, toolCalls: 2, inputTokens: 10, outputTokens: 5, mode: "live" },
  ] as any;
  const shown = [{ user: { id: "u1" } }] as any;
  assert.equal(sessionStats(runs, shown).turns, 1, "没有其他分支时只数当前显示的");
  assert.deepEqual(sessionStats(runs, shown, 1), { turns: 2, toolCalls: 3, tokens: 30, cost: 0 });
});
