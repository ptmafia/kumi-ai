/**
 * 短步骤编号（feat/card-speed，OpenUI 调研第 1 项）：
 *   - 工具结果开头是 [step:s1]、[step:s2]…（一个会话内按结果先后分配，唯一、稳定，重启后从会话记录还原）；
 *   - 卡片 $ref / $calc / 整行引用 / sources 写短编号能核对，写真实调用号也照样认；保存的卡片出处是真实调用号（审计、界面不变）；
 *   - 给模型看的退回原因、说明里的真实调用号换成短编号；start_review 认短编号。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { isShortStepId, markerIdOf, shortenIds, stepMarker } from "../shared/step-marker.ts";
import { canonicalRefs } from "../shared/cards/step-refs.ts";
import { _stepIdTables, assignStepId, forgetStepIds, longStepId, shortenStepIds } from "../server/engine/step-ids.ts";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

// ---------------------------------------------------------------- 端到端

await setupTestDb("card-speed-step-ids");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "steps-model", contextWindow: 16000, maxRetries: 0 }, "k");
const metrics = await created("tool", "示例营销指标", { description: "示例指标", type: "builtin", builtin: "metrics_demo", url: "", method: "POST", schema: { type: "object", properties: { period: { type: "string" } } }, headers: {}, approval: false, enabled: true });
const agent = await created("agent", "投放分析", { prompt: "你是投放分析助手", providerId: provider.id, model: "steps-model", toolIds: [metrics.id], memoryEnabled: false, status: "draft" });
const metricsTool = (tools: string[]) => tools.find((t) => t.startsWith("tool_"));
const { shortenHistoryArgs } = await import("../server/engine/durable/extensions.ts");
let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("steps-model", (i) => script(i));

test("短编号的写法、结果里的标记、真实调用号换成短编号", () => {
  assert.ok(isShortStepId("s1") && isShortStepId("s123"));
  assert.ok(!isShortStepId("s0") && !isShortStepId("s") && !isShortStepId("call_01") && !isShortStepId("S3"));
  assert.equal(markerIdOf([{ type: "text", text: "[step:s4]" }, { type: "text", text: "{}" }]), "s4");
  assert.equal(markerIdOf([{ type: "text", text: "{}" }]), undefined);
  const pairs = new Map([["call_01aa", "s1"], ["call_01aab", "s2"]]);
  assert.equal(shortenIds("引用了 call_01aab 与 call_01aa#/rows", pairs), "引用了 s2 与 s1#/rows");
  assert.equal(shortenIds("没有编号", pairs), "没有编号");
});

test("卡片里的短编号换回真实调用号：$ref、$calc 参数、整行引用、sources（含写成引用的）；认不出的原样", () => {
  const canon = (id: string) => ({ s1: "call_m1", s2: "call_m2" })[id] ?? id;
  const spec = {
    type: "table",
    title: "t",
    data: {
      columns: [{ key: "a", label: "A", type: "number" }],
      rows: [{ a: { $ref: "s1#/rows/0/v" } }, { a: { $calc: { op: "sum", args: [{ $ref: "s2#/total" }, { $ref: "call_x#/v" }, 3] } } }],
      nested: { rows: { $ref: "s9#/rows", map: { a: "/v" } } },
    },
    sources: [{ stepId: "s1" }, { stepId: "s2#/rows" }, { stepId: "call_m3", label: "x" }],
  };
  const out = canonicalRefs(spec, canon) as typeof spec;
  assert.deepEqual(out.data.rows[0], { a: { $ref: "call_m1#/rows/0/v" } });
  assert.deepEqual((out.data.rows[1].a as any).$calc.args, [{ $ref: "call_m2#/total" }, { $ref: "call_x#/v" }, 3]);
  assert.deepEqual(out.data.nested.rows, { $ref: "s9#/rows", map: { a: "/v" } });
  assert.deepEqual(out.sources, [{ stepId: "call_m1" }, { stepId: "call_m2#/rows" }, { stepId: "call_m3", label: "x" }]);
  assert.equal(spec.data.rows[0].a.$ref, "s1#/rows/0/v", "不改原对象");
});

test("编号表：按先后分配、同一调用拿回同一个；首次分配前从会话记录还原；memo 首写者胜；被占的编号不重用", async () => {
  const sid = "sess_step_ids_unit";
  forgetStepIds(sid);
  let reads = 0;
  const existing = async () => {
    reads++;
    return [
      { toolCallId: "old_a", content: [{ type: "text", text: "[step:s1]" }, { type: "text", text: "{}" }] },
      { toolCallId: "old_b", content: [{ type: "text", text: "[step:s7]" }] },
      { toolCallId: "old_long", content: [{ type: "text", text: "[step:old_long]" }] },
    ];
  };
  assert.equal(await assignStepId(sid, "c1", existing), "s8");
  assert.equal(await assignStepId(sid, "c2", existing), "s9");
  assert.equal(await assignStepId(sid, "c1", existing), "s8");
  assert.equal(await assignStepId(sid, "old_b", existing), "s7");
  assert.equal(reads, 1, "只还原一次");
  // 并行分配不撞号
  const ids = await Promise.all(["p1", "p2", "p3"].map((c) => assignStepId(sid, c, existing)));
  assert.equal(new Set(ids).size, 3);
  // 重跑：memo 拿回第一次记下的编号
  assert.equal(await assignStepId(sid, "c_replay", existing, async () => "s40"), "s40");
  assert.equal(await assignStepId(sid, "c_next", existing), "s41");
  // memo 记下的编号已经被别的调用占了：换一个新的
  const again = await assignStepId(sid, "c_conflict", existing, async () => "s8");
  assert.notEqual(again, "s8");
  assert.ok(isShortStepId(again));
  assert.equal(longStepId(sid, "s8"), "c1");
  assert.equal(shortenStepIds(sid, "引用 c1#/rows 与 old_a"), "引用 s8#/rows 与 s1");
  forgetStepIds(sid);
  assert.equal(_stepIdTables.has(sid), false);
});

test("历史里的调用参数换成短编号（系统代写的卡片也一样），没有编号的消息原样；每次换法相同", async () => {
  const pairs = new Map([["call_kf123m", "s1"]]);
  const shorten = (t: string) => shortenIds(t, pairs);
  const messages = [
    { role: "user", content: "上周花费" },
    { role: "assistant", content: [{ type: "toolCall", id: "call_kf123m", name: "compute_metric", arguments: { metric: "spend" } }, { type: "toolCall", id: "call_kf123c", name: "show_card", arguments: { type: "kpi", data: { items: [{ value: { $ref: "call_kf123m#/total/value" } }] }, sources: [{ stepId: "call_kf123m" }] } }] },
    { role: "toolResult", content: [{ type: "text", text: "[step:s1]" }] },
  ];
  const out = shortenHistoryArgs(messages, shorten)!;
  const card = (out[1].content as any[])[1];
  assert.equal(card.arguments.data.items[0].value.$ref, "s1#/total/value");
  assert.equal(card.arguments.sources[0].stepId, "s1");
  assert.equal((out[1].content as any[])[0].id, "call_kf123m", "调用号本身不改（与结果配对）");
  assert.equal(out[0], messages[0]);
  assert.equal(out[2], messages[2]);
  assert.equal(shortenHistoryArgs([messages[0]], shorten), null);
  assert.deepEqual(shortenHistoryArgs(messages, shorten), out);
});

// ---------------------------------------------------------------- 端到端（服务）

async function run(input: string, sessionId?: string) {
  const sid = sessionId ?? (await app.request("/sessions", "POST", { agentId: agent.id })).body.id;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${sid}`);
  return { sessionId: sid, run: done, messages: detail.body.messages as any[] };
}
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text);

test("工具结果开头是 [step:s1]；卡片写短编号能核对，出处存真实调用号；卡片自己的编号也是短编号；同一会话的下一次运行接着编", async () => {
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_0123456789abcdef_m1", name: metricsTool(i.tools), args: { period: "7d" } }] };
    if (i.toolResults.length === 1) {
      assert.match(i.toolResults[0].content, /^\[step:s\d+\]/);
      const sid = /^\[step:(s\d+)\]/.exec(i.toolResults[0].content)![1];
      return {
        calls: [
          {
            id: "call_0123456789abcdef_c1",
            name: "show_card",
            args: {
              type: "kpi",
              title: "近 7 天",
              data: {
                items: [
                  { label: "访问", value: { $ref: `${sid}#/current/sessions` } },
                  { label: "转化率", value: { $calc: { op: "ratio", args: [{ $ref: `${sid}#/current/conversions` }, { $ref: "call_0123456789abcdef_m1#/current/sessions" }] } }, unit: "percent" },
                ],
              },
              sources: [{ stepId: sid }],
            },
          },
        ],
      };
    }
    return { text: "好。" };
  };
  const first = await run("上周怎么样");
  assert.equal(first.run.status, "completed", first.run.error);
  const m = resultOf(first.messages, "call_0123456789abcdef_m1");
  assert.equal(textOf(m)[0], "[step:s1]");
  const card = resultOf(first.messages, "call_0123456789abcdef_c1");
  assert.equal(card.isError, false, textOf(card).join(""));
  assert.equal(card.details.verification.status, "verified");
  assert.deepEqual(card.details.card.sources.map((s: any) => s.stepId), ["call_0123456789abcdef_m1"], "出处存真实调用号");
  assert.match(textOf(card).join(""), /^已展示卡片「近 7 天」（kpi）\[step:s2\]；数字核对：\d+ 个全部有出处/);
  assert.doesNotMatch(textOf(card).join(""), /call_0123456789abcdef/, "给模型看的文字里没有真实调用号");

  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_second_m", name: metricsTool(i.tools), args: {} }] };
    return { text: "好。" };
  };
  const second = await run("再看一次", first.sessionId);
  assert.equal(textOf(resultOf(second.messages, "call_second_m"))[0], "[step:s3]", "接着编，不重号");
});

test("长编号照样认；引用写成别的调用（任务标题）时，给模型的结果里只出现短编号", async () => {
  script = (i) => {
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_aaaaaaaaaaaaaaaa_t", name: "set_task_title", args: { title: "看数", doing: "看数中", done: "看完了" } },
          { id: "call_aaaaaaaaaaaaaaaa_m1", name: metricsTool(i.tools), args: { period: "7d" } },
        ],
      };
    if (i.toolResults.length === 2)
      return {
        calls: [
          { id: "call_aaaaaaaaaaaaaaaa_c", name: "show_card", args: { type: "kpi", title: "访问", data: { items: [{ label: "访问", value: { $ref: "call_aaaaaaaaaaaaaaaa_m1#/current/sessions" } }] } } },
          { id: "call_aaaaaaaaaaaaaaaa_d", name: "show_card", args: { type: "kpi", title: "转化", data: { items: [{ label: "转化", value: { $ref: "call_aaaaaaaaaaaaaaaa_t#/current/conversions" } }] } } },
        ],
      };
    return { text: "好。" };
  };
  const { messages } = await run("访问多少");
  const ok = resultOf(messages, "call_aaaaaaaaaaaaaaaa_c");
  assert.equal(ok.details.verification.status, "verified", textOf(ok).join(""));
  const bad = resultOf(messages, "call_aaaaaaaaaaaaaaaa_d");
  const text = textOf(bad).join("");
  assert.doesNotMatch(text, /call_aaaaaaaaaaaaaaaa/, text);
});
