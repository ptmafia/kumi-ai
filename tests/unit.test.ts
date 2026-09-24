import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-studio-unit-"));
const { packMemories } = await import("../server/runtime");

const memory = (name: string, size: number) => ({
  name,
  content: "词".repeat(size),
});

test("packMemories 始终产出可解析的 JSON，即使预算被超出", () => {
  const packed = packMemories(
    [memory("甲", 9000), memory("乙", 9000), memory("丙", 9000)],
    12000,
  );
  const parsed = JSON.parse(packed.json);
  assert.ok(Array.isArray(parsed));
  assert.ok(parsed.length >= 1, "至少保留一条记忆");
  assert.ok(parsed.length < 3, "超预算的记忆应被丢弃");
  assert.equal(packed.omitted, 3 - parsed.length);
});

test("packMemories 在条目边界截断，不切碎单条记忆", () => {
  const packed = packMemories([memory("甲", 100), memory("乙", 100)], 12000);
  const parsed = JSON.parse(packed.json);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].content.length, 100);
  assert.equal(parsed[1].content.length, 100);
  assert.equal(packed.omitted, 0);
});

test("packMemories 对空列表返回空数组而不是空串", () => {
  const packed = packMemories([], 12000);
  assert.deepEqual(JSON.parse(packed.json), []);
  assert.equal(packed.omitted, 0);
});

test("packMemories 单条就超预算时仍保留它，避免记忆段整体消失", () => {
  const packed = packMemories([memory("超大", 50000)], 12000);
  const parsed = JSON.parse(packed.json);
  assert.equal(parsed.length, 1);
  assert.equal(packed.omitted, 0);
});

const { modelFor } = await import("../server/runtime");
const providerResource = (data: any) =>
  ({ id: "prov_1", kind: "provider", name: "p", data }) as any;

test("modelFor 把 provider 配置的单价带进模型定义", () => {
  const m = modelFor(
    providerResource({
      protocol: "openai",
      baseUrl: "https://example.test/v1",
      model: "m",
      contextWindow: 128000,
      inputCost: 3,
      outputCost: 15,
    }),
    "",
    4096,
  );
  assert.equal(m.cost.input, 3);
  assert.equal(m.cost.output, 15);
  assert.equal(m.cost.cacheRead, 0);
  assert.equal(m.cost.cacheWrite, 0);
});

test("modelFor 在未配置单价时回落为 0，不会产生 NaN", () => {
  const m = modelFor(
    providerResource({
      protocol: "anthropic",
      baseUrl: "https://example.test",
      model: "m",
      contextWindow: 200000,
    }),
    "",
    4096,
  );
  assert.equal(m.cost.input, 0);
  assert.equal(m.cost.output, 0);
});

const { checkRateLimit, resetRateLimits, RATE_LIMIT_PER_MINUTE } = await import(
  "../server/auth"
);

test("checkRateLimit 在配额内放行，超出后拒绝", () => {
  resetRateLimits();
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++)
    assert.equal(checkRateLimit("key_a"), true, `第 ${i + 1} 次应放行`);
  assert.equal(checkRateLimit("key_a"), false, "超出配额应拒绝");
});

test("checkRateLimit 的配额按 key 独立计算", () => {
  resetRateLimits();
  for (let i = 0; i < RATE_LIMIT_PER_MINUTE; i++) checkRateLimit("key_a");
  assert.equal(checkRateLimit("key_a"), false);
  assert.equal(checkRateLimit("key_b"), true, "另一个 key 不受影响");
});

const { checkLineage, MAX_AGENT_DEPTH } = await import("../server/runtime");

test("checkLineage 放行首次调用的新 Agent", () => {
  assert.equal(checkLineage(["agent_a"], "agent_b"), "");
});

test("checkLineage 拦截调用链里已出现过的 Agent", () => {
  assert.equal(
    checkLineage(["agent_a", "agent_b"], "agent_a"),
    "检测到 Agent 调用环，已阻止",
  );
});

test("checkLineage 在超过最大深度时拦截", () => {
  const deep = Array.from({ length: MAX_AGENT_DEPTH }, (_, i) => "agent_" + i);
  assert.equal(
    checkLineage(deep, "agent_new"),
    `Agent 调用深度已达上限 ${MAX_AGENT_DEPTH}`,
  );
});

const { streamOptionsFor } = await import("../server/runtime");

test("streamOptionsFor 默认开启短期 prompt cache 并允许重试", () => {
  const o = streamOptionsFor(
    providerResource({
      protocol: "openai",
      cacheRetention: "short",
      maxRetries: 2,
    }),
    { reasoningLevel: "off" } as any,
  );
  assert.equal(o.cacheRetention, "short");
  assert.equal(o.maxRetries, 2);
  assert.equal("reasoning" in o, false, "关闭推理时不应传 reasoning");
});

test("streamOptionsFor 在 provider 支持时透传 Agent 的推理档位", () => {
  const o = streamOptionsFor(
    providerResource({ protocol: "anthropic", supportsReasoning: true }),
    { reasoningLevel: "high" } as any,
  );
  assert.equal(o.reasoning, "high");
});

test("streamOptionsFor 在 provider 不支持推理时忽略档位", () => {
  const o = streamOptionsFor(
    providerResource({ protocol: "openai", supportsReasoning: false }),
    { reasoningLevel: "high" } as any,
  );
  assert.equal("reasoning" in o, false);
});

test("streamOptionsFor 给 OpenRouter 附上归属请求头", () => {
  const o = streamOptionsFor(providerResource({ protocol: "openrouter" }), {
    reasoningLevel: "off",
  } as any);
  assert.equal(o.headers?.["X-Title"], "Pi Agent Studio");
});

test("streamOptionsFor 对缺省配置给出安全默认值", () => {
  const o = streamOptionsFor(
    providerResource({ protocol: "openai" }),
    {} as any,
  );
  assert.equal(o.cacheRetention, "short");
  assert.equal(o.maxRetries, 2);
});

const { findCompactionCut, compactionSettingsFor } = await import(
  "../server/runtime"
);
const msg = (role: string, text: string) =>
  ({ role, content: text, timestamp: Date.now() }) as any;

test("findCompactionCut 保留最近的消息，并在用户回合边界切开", () => {
  const messages = [
    msg("user", "第一问".repeat(400)),
    msg("assistant", "第一答".repeat(400)),
    msg("user", "第二问".repeat(400)),
    msg("assistant", "第二答".repeat(400)),
    msg("user", "第三问"),
    msg("assistant", "第三答"),
  ];
  const cut = findCompactionCut(messages, 200);
  assert.ok(cut > 0, "应该切掉一部分历史");
  assert.ok(cut < messages.length, "不能把所有消息都切掉");
  assert.equal(messages[cut].role, "user", "切点必须落在用户回合的开头");
});

test("findCompactionCut 在预算充足时不切", () => {
  const messages = [msg("user", "短问"), msg("assistant", "短答")];
  assert.equal(findCompactionCut(messages, 100000), 0);
});

test("findCompactionCut 永远保留至少一个完整回合", () => {
  const messages = [msg("user", "唯一一问".repeat(5000))];
  assert.equal(findCompactionCut(messages, 10), 0);
});

test("compactionSettingsFor 依据模型输出预算调整保留窗口", () => {
  const small = compactionSettingsFor(8000, 2000);
  const large = compactionSettingsFor(200000, 4096);
  assert.ok(small.keepRecentTokens < large.keepRecentTokens);
  assert.ok(small.reserveTokens >= 2000, "预留必须覆盖输出预算");
  assert.equal(small.enabled, true);
});

const { searchMemories } = await import("../server/runtime");
const mem = (name: string, content: string) => ({ name, data: { content } });
const LPO = mem(
  "用户分析偏好：聚焦LPO",
  "用户要求：以后进行营销/落地页分析时，主要关注 LPO（Landing Page Optimization，落地页优化）方向。后续分析应优先从落地页转化、页面体验、渠道流量质量等LPO角度切入。",
);
const BUDGET = mem("季度预算上限", "华东区 2026 Q3 投放预算上限为 80 万元。");

test("searchMemories 对模型常用的多关键词查询能命中（回归：整串子串匹配永远落空）", () => {
  const hits = searchMemories([LPO, BUDGET], "用户偏好 历史对话 分析");
  assert.equal(hits.length >= 1, true, "多关键词查询必须能命中");
  assert.equal(hits[0].name, "用户分析偏好：聚焦LPO");
});

test("searchMemories 命中词更多的排在前面", () => {
  const hits = searchMemories([BUDGET, LPO], "落地页 转化 预算");
  assert.equal(hits[0].name, "用户分析偏好：聚焦LPO", "LPO 命中两个词应排第一");
  assert.equal(hits.length, 2, "预算也命中一个词，应一并返回");
});

test("searchMemories 单关键词仍按子串工作", () => {
  assert.equal(searchMemories([LPO, BUDGET], "预算")[0].name, "季度预算上限");
  assert.equal(
    searchMemories([LPO, BUDGET], "LPO")[0].name,
    "用户分析偏好：聚焦LPO",
  );
});

test("searchMemories 完全无关的查询返回空", () => {
  assert.deepEqual(searchMemories([LPO, BUDGET], "服务器宕机 磁盘扩容"), []);
});

test("searchMemories 空查询返回全部，方便模型先看有什么", () => {
  assert.equal(searchMemories([LPO, BUDGET], "   ").length, 2);
});

test("searchMemories 忽略大小写并裁剪到上限", () => {
  const many = Array.from({ length: 20 }, (_, i) =>
    mem("预算" + i, "第 " + i + " 条预算记录"),
  );
  assert.equal(searchMemories(many, "PREDICT 预算", 12).length, 12);
});

const { rememberPendingAuth, takePendingAuth, pendingAuthCount } = await import(
  "../server/oauth"
);
// store 不再在 import 时建连接（ORM 迁移 Task 6-8）：OAuth state 落库前先 initDb
await (await import("../server/db/data-source.ts")).initDb();

test("OAuth state 落库，进程重启后回调仍能兑换", async () => {
  const state = "state-" + Math.random().toString(36).slice(2);
  (await rememberPendingAuth(state, {
    workspaceId: "ws_1",
    resourceId: "mcp_1",
    userId: "usr_1",
  }));
  // 直接查库：不依赖任何进程内缓存，这正是重启后能活下来的前提。
  const { legacyDb: db } = await import("./helpers/db.ts");
  const row = (await db
    .prepare("SELECT workspaceId,resourceId FROM oauth_states WHERE state=?")
    .get(state)) as any;
  assert.equal(row?.workspaceId, "ws_1");
  assert.equal(row?.resourceId, "mcp_1");
});

test("takePendingAuth 一次性消费，重放被拒", async () => {
  const state = "state-once-" + Math.random().toString(36).slice(2);
  (await rememberPendingAuth(state, {
    workspaceId: "ws_2",
    resourceId: "mcp_2",
    userId: "usr_2",
  }));
  assert.equal((await takePendingAuth(state))?.resourceId, "mcp_2");
  assert.equal((await takePendingAuth(state)), null, "同一个 state 不能用第二次");
});

test("takePendingAuth 拒绝未知与过期的 state", async () => {
  assert.equal((await takePendingAuth("never-issued")), null);
  const state = "state-old-" + Math.random().toString(36).slice(2);
  (await rememberPendingAuth(
    state,
    { workspaceId: "ws_3", resourceId: "mcp_3", userId: "usr_3" },
    -1000,
  ));
  assert.equal((await takePendingAuth(state)), null, "过期的 state 必须被拒");
});

test("pendingAuthCount 清理过期项", async () => {
  const fresh = "state-fresh-" + Math.random().toString(36).slice(2);
  (await rememberPendingAuth(fresh, {
    workspaceId: "ws_4",
    resourceId: "mcp_4",
    userId: "usr_4",
  }));
  const before = await pendingAuthCount();
  assert.ok(before >= 1);
  assert.ok((await takePendingAuth(fresh)));
  assert.equal((await pendingAuthCount()), before - 1);
});
