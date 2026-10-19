/**
 * 卡片流式骨架端到端（feat/card-speed）：假模型把 show_card 的参数分几十段慢慢流出来，经 pi-ai 的部分解析、pi-durable 的进度提交、
 * 事件映射，events 表里先有 card_partial（只带标题、列名、行名，不带任何数字），再有卡片结果；kumi.run.speed 记 firstCardVisibleMs，
 * 不晚于首张完整卡片。被退回的卡片同样先有骨架、骨架里同样没有数字。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { waitUntil } from "./helpers/load.ts";

await setupTestDb("card-speed-stream");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Events, Spans } = await import("../server/db/entities.ts");

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "stream-model", contextWindow: 16000, maxRetries: 0 }, "k");
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "stream-model", toolIds: [metrics.id], memoryEnabled: false, status: "draft" });
const metricsTool = (tools: string[]) => tools.find((t) => t.startsWith("tool_"));
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("stream-model", (i) => script(i));

const table = (sid: string, extra: Record<string, unknown> = {}) => ({
  type: "table",
  title: "设备对比",
  subtitle: "近 7 天",
  data: {
    columns: [{ key: "device", label: "设备", type: "text" }, { key: "prev", label: "上期转化率", type: "percent" }, { key: "cur", label: "本期转化率", type: "percent" }],
    rows: [
      { device: "手机", prev: { $ref: `${sid}#/devices/0/previousRate` }, cur: { $ref: `${sid}#/devices/0/currentRate` } },
      { device: "电脑", prev: { $ref: `${sid}#/devices/1/previousRate` }, cur: { $ref: `${sid}#/devices/1/currentRate` } },
    ],
    ...extra,
  },
  sources: [{ stepId: sid }],
});

/** 这次运行目前写进 events 表的事件 */
const eventsOf = async (runId: string) => (await repo(Events).find({ where: { workspaceId: app.workspace, runId }, order: { id: "ASC" } })).map((e) => ({ type: e.type, data: JSON.parse(e.data) }));

async function run(input: string, during?: (runId: string) => Promise<void>) {
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  if (during) await during(r.body.runId);
  const done = await app.waitRun(r.body.runId);
  const events = await repo(Events).find({ where: { workspaceId: app.workspace, runId: r.body.runId }, order: { id: "ASC" } });
  return { runId: r.body.runId, run: done, events: events.map((e) => ({ type: e.type, data: JSON.parse(e.data) })) };
}

test("参数流式生成时先发骨架（标题、列名、行名，不带数字），再有卡片；firstCardVisibleMs 不晚于 firstCardMs", async () => {
  // 参数流到一半停下，等界面已经收到骨架（events 表里有 card_partial）再接着流：「卡片出来之前先看到骨架、骨架随参数长出来」按事件放行，
  // 不靠负载下不稳的墙钟间隔（main 全量 pg 下偶发只合成一次骨架）
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_m", name: metricsTool(i.tools), args: { period: "7d" } }] };
    if (i.toolResults.length === 1) {
      const sid = /^\[step:(s\d+)\]/.exec(i.toolResults[0].content)![1];
      return { text: "按设备看：", calls: [{ id: "call_card", name: "show_card", args: table(sid), argsChunks: 40, argsDelayMs: 10, pause: { after: 14, until: gate } }] };
    }
    return { text: "手机的转化率掉得多。" };
  };
  let early: any[] = [];
  const { runId, run: done, events } = await run("按设备看转化率", async (id) => {
    try {
      early = await waitUntil(async () => {
        const evs = await eventsOf(id);
        return evs.some((e) => e.type === "card_partial") ? evs : undefined;
      }, "参数流到一半时的骨架事件");
    } finally {
      release();
    }
  });
  // 停着的时候：骨架已经发出、卡片还没有（参数没写完），骨架里只有标题这些、没有数字
  assert.ok(!early.some((e) => e.type === "message_saved" && e.data.role === "toolResult" && e.data.data?.toolName === "show_card"), "参数没写完时没有卡片");
  const half = early.filter((e) => e.type === "card_partial").at(-1)!;
  assert.equal(half.data.card.title, "设备对比");
  assert.ok((half.data.card.rows?.length ?? 0) < 2, `参数流到一半时行还没齐：${JSON.stringify(half.data.card.rows)}`);
  assert.equal(done.status, "completed", done.error);
  const partials = events.filter((e) => e.type === "card_partial");
  assert.ok(partials.length >= 2, `骨架事件：${partials.length}`);
  assert.ok(partials.every((p) => p.data.callId === "call_card"));
  assert.deepEqual(partials.at(-1)!.data.card.rows, [{ device: "手机" }, { device: "电脑" }]);
  assert.deepEqual(partials.at(-1)!.data.card.columns.map((c: any) => c.label), ["设备", "上期转化率", "本期转化率"]);
  assert.doesNotMatch(JSON.stringify(partials), /\$ref|0\.028|0\.02\b|0\.04|0\.039/, "骨架里没有数字与引用");
  const firstPartial = events.findIndex((e) => e.type === "card_partial");
  const card = events.findIndex((e) => e.type === "message_saved" && e.data.role === "toolResult" && e.data.data?.toolName === "show_card");
  assert.ok(firstPartial >= 0 && firstPartial < card, "骨架在卡片之前");
  const text = events.findIndex((e) => e.type === "text_delta" && /按设备看/.test(e.data.delta));
  assert.ok(text >= 0 && text < firstPartial, "前面那句话先出来");
  const span = await waitUntil(() => repo(Spans).findOne({ where: { workspaceId: app.workspace, runId, name: "kumi.run.speed" } }).then((x) => x ?? undefined), "kumi.run.speed span");
  const attrs = JSON.parse(span!.attributes);
  assert.ok(typeof attrs.firstCardVisibleMs === "number" && attrs.firstCardVisibleMs <= attrs.firstCardMs, JSON.stringify(attrs));
});

test("被退回的卡片：骨架里同样没有数字（直接写的数字也不带），退回后改好的卡片照常出来", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_m2", name: metricsTool(i.tools), args: { period: "7d" } }] };
    if (i.toolResults.length === 1)
      return { calls: [{ id: "call_bad", name: "show_card", args: { type: "kpi", title: "转化率", data: { items: [{ label: "访问", value: 98765, unit: "人" }] }, highlights: "nope" }, argsChunks: 10, argsDelayMs: 30 }] };
    if (i.toolResults.length === 2) {
      const sid = /^\[step:(s\d+)\]/.exec(i.toolResults[0].content)![1];
      return { calls: [{ id: "call_good", name: "show_card", args: { type: "kpi", title: "转化率", data: { items: [{ label: "访问", value: { $ref: `${sid}#/current/sessions` } }] } }, argsChunks: 10, argsDelayMs: 30 }] };
    }
    return { text: "好。" };
  };
  const { run: done, events } = await run("访问多少");
  assert.equal(done.status, "completed", done.error);
  const bad = events.filter((e) => e.type === "card_partial" && e.data.callId === "call_bad");
  assert.ok(bad.length >= 1);
  assert.doesNotMatch(JSON.stringify(bad), /98765/);
  const results = events.filter((e) => e.type === "message_saved" && e.data.role === "toolResult" && e.data.data?.toolName === "show_card");
  assert.equal(results.find((e) => e.data.data.toolCallId === "call_bad")?.data.data.isError, true);
  assert.equal(results.find((e) => e.data.data.toolCallId === "call_good")?.data.data.isError, false);
});
