/**
 * Kumi 推荐模型（fix/sp-speed-model；2026-10-27 本体实测：Claude Sonnet 5.5 约 88% 正确，gemini-2.5-flash 约 46%）：
 *   - 推荐的是哪一个来自模型目录（shared/billing/models.ts recommended），不写死在别处；自带 Key 的连接按上游模型名对目录判断够不够；
 *   - 平台托管了推荐模型、套餐含这一档时，新工作空间的 Kumi 默认用它（写进「Kumi 助手 → 默认模型」，看得见、能换）；免费版只有经济档时不改；
 *   - Kumi 的模型低于推荐水平时，改口径 / 分析表格 / 跨层级问数这几个环节各提示一次（run_notice，data.model），够推荐水平时不提示。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedUser, insertRow, findRows } from "./helpers/db.ts";

for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
await setupTestDb("kumi-recommended-model");
await import("../server/assets/hooks");
after(async () => {
  for (const k of Object.keys(process.env)) if (k.startsWith("KUMI_MODEL_KEY_")) delete process.env[k];
  await teardownTestDb();
});
const { meetsRecommended, catalogModelOf, recommendedModel } = await import("../shared/billing/models.ts");
const { createWorkspace } = await import("../server/seed");
const { assistantSettings, updateAssistantSettings } = await import("../server/engine/kumi.ts");
const { resources } = await import("../server/store");
const { noteModelMoment, belowRecommended, isTableUpload, isGroupByRefusal, _resetModelHints } = await import("../server/engine/model-hint.ts");
const { eventsFlushed, now } = await import("../server/runtime.ts").then(async (r) => ({ eventsFlushed: r.eventsFlushed, now: (await import("../server/store")).now }));

test("推荐的是目录里标的那一个；按模型名对目录判断够不够（服务商前缀、点和连字符、-latest 都认）", () => {
  assert.equal(recommendedModel()?.id, "claude-sonnet-5.5");
  for (const m of ["claude-sonnet-5.5", "claude-sonnet-5-5", "anthropic/claude-sonnet-5.5", "claude-opus-5.5", "gpt-5.6-sol"]) assert.equal(meetsRecommended(m), true, m);
  for (const m of ["~deepseek/deepseek-flash-latest", "deepseek-v4-flash", "gpt-5.6-luna", "gemini-3.8-flash", "claude-haiku-4.5"]) assert.equal(meetsRecommended(m), false, m);
  assert.equal(meetsRecommended("gemini-2.5-flash"), null, "目录里没有的认不出");
  assert.equal(catalogModelOf("~deepseek/deepseek-flash-latest")?.id, "deepseek-flash");
});

test("平台托管了推荐模型：新工作空间的 Kumi 默认用它；工作空间默认模型不变", async () => {
  process.env.KUMI_MODEL_KEY_ANTHROPIC = "platform-anthropic-key-0001";
  process.env.KUMI_MODEL_KEY_OPENAI = "platform-openai-key-0001";
  try {
    await seedUser("u_rec_host");
    const ws = await createWorkspace("u_rec_host", "有推荐模型");
    const kumi = (await resources({ workspaceId: ws.id, userId: "u_rec_host", role: "owner" }, "provider")).find((p) => p.data?.protocol === "kumi")!;
    assert.ok(kumi);
    assert.equal(kumi.data.model, "gpt-5.6-luna", "工作空间默认模型照旧是目录的默认");
    const s = await assistantSettings(ws.id);
    assert.equal(s?.providerId, kumi.id);
    assert.equal(s?.model, "claude-sonnet-5.5");
    assert.ok(kumi.data.models.find((m: { id: string; recommended?: boolean }) => m.id === "claude-sonnet-5.5")?.recommended, "选项上标了推荐");
  } finally {
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
    delete process.env.KUMI_MODEL_KEY_OPENAI;
  }
});

test("降到不含高级档的套餐（试用结束、取消）：自动选的推荐模型不再算数，Kumi 跟工作空间默认照常回答；人自己选的照旧", async () => {
  process.env.KUMI_MODEL_KEY_ANTHROPIC = "platform-anthropic-key-0004";
  process.env.KUMI_MODEL_KEY_OPENAI = "platform-openai-key-0004";
  try {
    await seedUser("u_rec_down");
    const ws = await createWorkspace("u_rec_down", "降级");
    assert.equal((await assistantSettings(ws.id))?.model, "claude-sonnet-5.5");
    const { toFree } = await import("../server/billing/lifecycle.ts");
    await toFree(ws.id, { now: Date.now(), reason: "admin" });
    const s = await assistantSettings(ws.id);
    assert.equal(s?.providerId, undefined, "跟工作空间默认");
    assert.equal(s?.model, undefined);
    const { kumiModelChoice } = await import("../server/engine/kumi.ts");
    const kumi = (await resources({ workspaceId: ws.id, userId: "u_rec_down", role: "owner" }, "provider")).find((p) => p.data?.protocol === "kumi")!;
    const choice = await kumiModelChoice(ws.id, s, { providerId: "demo", model: "" });
    assert.equal(choice.providerId, kumi.id);
    assert.equal(choice.model, "gpt-5.6-luna", "经济档的工作空间默认，免费版能用");
    // 人在设置里自己选了高级档：照他选的（套餐不含时开始运行会提示升级，和以前一样）
    await updateAssistantSettings({ workspaceId: ws.id, userId: "u_rec_down", role: "owner" }, { providerId: kumi.id, model: "claude-sonnet-5.5" });
    assert.equal((await assistantSettings(ws.id))?.model, "claude-sonnet-5.5");
  } finally {
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
    delete process.env.KUMI_MODEL_KEY_OPENAI;
  }
});

test("推荐模型没有托管、或套餐不含这一档（免费版只有经济档）：不改，Kumi 跟工作空间默认", async () => {
  process.env.KUMI_MODEL_KEY_OPENAI = "platform-openai-key-0002";
  try {
    await seedUser("u_rec_noanth");
    const ws = await createWorkspace("u_rec_noanth", "只有经济档");
    assert.equal((await assistantSettings(ws.id))?.providerId, undefined);
    process.env.KUMI_MODEL_KEY_ANTHROPIC = "platform-anthropic-key-0002";
    const prev = process.env.KUMI_BILLING_DEFAULT_PLAN;
    process.env.KUMI_BILLING_DEFAULT_PLAN = "free";
    try {
      await seedUser("u_rec_free");
      const free = await createWorkspace("u_rec_free", "免费版");
      assert.equal((await assistantSettings(free.id))?.providerId, undefined, "免费版不含高级档，不替他选");
    } finally {
      if (prev === undefined) delete process.env.KUMI_BILLING_DEFAULT_PLAN;
      else process.env.KUMI_BILLING_DEFAULT_PLAN = prev;
    }
  } finally {
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
    delete process.env.KUMI_MODEL_KEY_OPENAI;
  }
});

test("关键环节提示：模型低于推荐时每个会话每种环节一次、每次运行最多一次；够推荐水平时不提示", async () => {
  process.env.KUMI_MODEL_KEY_ANTHROPIC = "platform-anthropic-key-0003";
  process.env.KUMI_MODEL_KEY_OPENAI = "platform-openai-key-0003";
  try {
    _resetModelHints();
    await seedUser("u_rec_hint");
    const ws = await createWorkspace("u_rec_hint", "提示");
    const ctx = { workspaceId: ws.id, userId: "u_rec_hint", role: "owner" as const };
    const kumi = (await resources(ctx, "provider")).find((p) => p.data?.protocol === "kumi")!;
    const agentId = (await assistantSettings(ws.id))!.agentId;
    const run = async (sid: string, rid: string) => {
      if (!(await findRows("sessions", { id: sid })).length) await insertRow("sessions", { id: sid, workspaceId: ws.id, agentId, name: "s", createdAt: now(), updatedAt: now() });
      await insertRow("runs", { id: rid, workspaceId: ws.id, sessionId: sid, status: "running", mode: "live", snapshot: "{}", createdAt: now() });
    };
    const notices = async (rid: string) => {
      await eventsFlushed(rid);
      return (await findRows("events", { runId: rid, type: "run_notice" })).map((e) => JSON.parse(e.data));
    };
    // 推荐模型：不提示
    const strong = { providerId: kumi.id, model: "claude-sonnet-5.5", system: "kumi" as const };
    assert.equal(await belowRecommended(ctx, strong), null);
    await run("s_hint_1", "r_hint_1");
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_1", sessionId: "s_hint_1", cfg: strong, moment: "table" }), false);
    // 经济档（工作空间默认 GPT-5.6 Luna）：提示，写明现在用的和推荐的
    const weak = { providerId: kumi.id, model: "", system: "kumi" as const };
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_1", sessionId: "s_hint_1", cfg: weak, moment: "table" }), true);
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_1", sessionId: "s_hint_1", cfg: weak, moment: "metric_change" }), false, "同一次运行只提示一次");
    const [n] = await notices("r_hint_1");
    assert.deepEqual(n.model, { moment: "table", current: "GPT-5.6 Luna", recommended: "Claude Sonnet 5.5" });
    await run("s_hint_1", "r_hint_2");
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_2", sessionId: "s_hint_1", cfg: weak, moment: "table" }), false, "同一会话同一种环节不再提示");
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_2", sessionId: "s_hint_1", cfg: weak, moment: "multi_hop" }), true, "换了一种环节照样提示");
    // 专用 Agent、子运行不提示
    await run("s_hint_2", "r_hint_3");
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_3", sessionId: "s_hint_2", cfg: { ...weak, system: undefined }, moment: "table" }), false);
    assert.equal(await noteModelMoment(ctx, { runId: "r_hint_3", sessionId: "s_hint_2", cfg: weak, parentRunId: "r_parent", moment: "table" }), false);
    // Kumi 设置里换成推荐模型以后不再提示
    await updateAssistantSettings(ctx, { providerId: kumi.id, model: "claude-sonnet-5.5" });
    assert.equal(await belowRecommended(ctx, { providerId: kumi.id, model: (await assistantSettings(ws.id))!.model! }), null);
  } finally {
    delete process.env.KUMI_MODEL_KEY_ANTHROPIC;
    delete process.env.KUMI_MODEL_KEY_OPENAI;
  }
});

test("环节的结构信号：表格附件按后缀 / 类型；被退回「不能按 X 分组」按服务端自己的句式", () => {
  assert.equal(isTableUpload({ name: "CRM线索导出_10月.csv", mimeType: "text/csv" }), true);
  assert.equal(isTableUpload({ name: "内容数据.xlsx", mimeType: "application/octet-stream" }), true);
  assert.equal(isTableUpload({ name: "brief.pdf", mimeType: "application/pdf" }), false);
  assert.equal(isGroupByRefusal("<harness>\n[error] 「门店销售额」不能按「region」分组（可以按：date, store）\n</harness>"), true);
  assert.equal(isGroupByRefusal("「花费」现在算不了"), false);
});
