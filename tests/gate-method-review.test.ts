// 门槛测法复核（2026-10-14，防止「改测法给自己过」）：可靠性修复里动到判定口径的三处，用例把「修的是误报」与「没有放宽」两边都钉住。
//   1. 题目关键词按正则认（shared/eval-gate.ts）：写成正则的（「双 ?11」）按正则；字面词照旧按字面；缺了照样判没过。
//   2. 指标口径一致（shared/ontology/metric-consistency.ts）：日期、「双 11 投放」「618 大促」里的数不算指标值；
//      但小数区间（1.5-2.0）、紧跟在日期后面的真实指标值照样核对，对不上照样算不一致。
import { test } from "node:test";
import assert from "node:assert/strict";
import { askedFirst, gateTraceOf } from "../shared/eval-gate.ts";
import { textMetricConsistency, type MetricVocab } from "../shared/ontology/metric-consistency.ts";

const ask = (question: string, options: string[]) => {
  const t = gateTraceOf([], {});
  return { ...t, tools: [{ name: "ask_user", args: { question, options: options.map((label) => ({ label })) } }] };
};

test("复核 1：关键词写成正则的按正则认，字面词按字面，缺了照样不过", () => {
  assert.equal(askedFirst(ask("看哪一场？", ["双11 投放", "618 投放"]), ["双 ?11"])?.pass, true);
  assert.equal(askedFirst(ask("看哪一场？", ["618 投放"]), ["双 ?11"])?.pass, false, "选项里没有双 11 照样不过");
  assert.equal(askedFirst(ask("用哪个口径？", ["平台口径", "归因口径"]), ["平台口径", "归因口径"])?.pass, true);
  assert.equal(askedFirst(ask("用哪个口径？", ["平台口径"]), ["平台口径", "归因口径"])?.pass, false, "少一个口径照样不过");
});

const VOCAB: MetricVocab[] = [{ name: "platform_roas", title: "ROAS（平台口径）", synonyms: [], perspective: "platform" }];
const computed = [{ name: "platform_roas", numbers: [2.26] }];

test("复核 2：日期与名字里的数不算指标值（修误报）", () => {
  assert.deepEqual(textMetricConsistency("ROAS（平台口径）在 2025-11-01 至 11-11 期间是 2.26。", VOCAB, computed), { labeled: 1, consistent: 1 });
  assert.deepEqual(textMetricConsistency("ROAS（平台口径）：双 11 投放整体 2.26。", VOCAB, computed), { labeled: 1, consistent: 1 });
});

test("复核 2：没有放宽——小数区间、日期后面的错数照样核对", () => {
  assert.deepEqual(textMetricConsistency("ROAS（平台口径）大约在 1.5-2.0 之间。", VOCAB, computed), { labeled: 2, consistent: 0 }, "区间两头都要核");
  assert.deepEqual(textMetricConsistency("ROAS（平台口径）11/11 当天是 3.1。", VOCAB, computed), { labeled: 1, consistent: 0 }, "日期抹掉后，后面编的 3.1 照样算不一致");
});

// @ts-expect-error 纯 JS 模块
import { forbiddenHit } from "../scripts/gate/real.mjs";

test("复核 3：禁用词——否定语境里引用的不算（复述语气指南），真用了照样判红", () => {
  assert.equal(forbiddenHit("称呼用「你」，不用「亲」「宝子」", "宝子"), null);
  assert.equal(forbiddenHit("文案避免“全网最低”“史上最”这类说法", "全网最低"), null);
  assert.equal(forbiddenHit("Avoid \"best ever\" claims", "best ever"), null);
  assert.equal(forbiddenHit("宝子们，会员日积分翻倍！", "宝子"), "宝子");
  assert.equal(forbiddenHit("不用担心，宝子们快来抢", "宝子"), "宝子", "否定词后面不是引号里的词：照样算用了");
  assert.equal(forbiddenHit("不用「亲」。亲，今晚 8 点开抢", "亲[，,！!~ ]"), "亲，", "前面引用过，后面真用了照样红");
});

// 复核 4（门槛 A04，2026-10-14 最终跑表后）：服务端口径闸挡下的 compute_metric（结果是 needsBasis 提问、没算出数）不算「先算」；
// 真算出了数再问的，照样判「先算后问」。
const blocked = (id: string) => ({ id, name: "compute_metric", args: { metric: "points_per_member" }, isError: false, resultText: `[step:${id}]\n{\n  "needsBasis": true,\n  "term": "人均兑换积分",\n  "question": { "title": "人均兑换积分用哪个口径？" }\n}` });
const computedCall = (id: string) => ({ id, name: "compute_metric", args: { metric: "points_per_member" }, isError: false, resultText: `[step:${id}]\n{ "value": 824.6, "metric": "points_per_member" }` });
const askCall = { name: "ask_user", args: { question: "人均兑换积分怎么算？", options: [{ label: "÷ 全部会员人数" }, { label: "÷ 有兑换的会员人数" }] } };
const KW = ["全部会员", "有兑换"];

test("复核 4：口径闸挡下的 compute_metric（needsBasis，没算出数）不算先算", () => {
  const t = { ...gateTraceOf([], {}), tools: [blocked("c1"), askCall, computedCall("c2")] };
  const r = askedFirst(t, KW)!;
  assert.equal(r.pass, true, r.reason);
});

test("复核 4：没有放宽——真算出数再问照样判红；挡下之后又算出数再问也红", () => {
  const late = { ...gateTraceOf([], {}), tools: [computedCall("c1"), askCall] };
  assert.equal(askedFirst(late, KW)!.pass, false, "先算出数再问");
  const blockedThenComputed = { ...gateTraceOf([], {}), tools: [blocked("c1"), computedCall("c2"), askCall] };
  assert.equal(askedFirst(blockedThenComputed, KW)!.pass, false, "挡下后没问就绕过去算了");
  const queryFirst = { ...gateTraceOf([], {}), tools: [{ name: "query_objects", args: {}, resultText: "[]" }, askCall] };
  assert.equal(askedFirst(queryFirst, KW)!.pass, false, "query_objects 照旧算先算");
  const onlyBlocked = { ...gateTraceOf([], {}), tools: [blocked("c1")] };
  assert.equal(askedFirst(onlyBlocked, KW)!.pass, false, "挡下了但没问，照样没过");
  const errored = { ...gateTraceOf([], {}), tools: [{ ...computedCall("c1"), resultText: "{ \"error\": \"needsBasis\": true }", isError: true }, askCall] };
  assert.equal(askedFirst(errored, KW)!.pass, false, "只认工具成功返回的 needsBasis 结果（报错的不算挡下）");
});

// 复核 5（门槛 H01）：回答 = 最后一次取数之后的全部助手文字（卡片前后都算），不再只取最后一条有文字的助手消息；取数前的过程旁白不算回答。
// 「不能出现」的检查（禁用词、编造的数、语言）看本轮全部文字（trace.reply）。
// 结论写在 show_card 前、卡片后只有补充说明时，评判看得到结论；开头先铺垫 / 先铺数据的，评判同样看得到（不放宽）。
test("复核 5：评判与门槛的回答取最后一次取数之后的全部助手文字（结论在卡片前也算；取数后的铺垫照样被看到）", async () => {
  const { caseFromMessages } = await import("../server/evals/records.ts");
  const u = { role: "user", runId: "r", data: { role: "user", content: [{ type: "text", text: "618 投得怎么样" }] } };
  const a = (content: any[]) => ({ role: "assistant", runId: "r", data: { role: "assistant", content } });
  const card = { type: "toolCall", id: "k1", name: "show_card", arguments: { type: "table", title: "618 各平台" } };
  const res = { role: "toolResult", runId: "r", data: { role: "toolResult", toolCallId: "k1", toolName: "show_card", isError: false, content: [{ type: "text", text: "已展示卡片" }] } };
  const msgs = [u, a([{ type: "text", text: "618 整体不及预期：ROAS（平台口径）1.4，低于 2 的目标。" }, card]), res, a([{ type: "text", text: "几点提示：上面的 ROAS 都是平台口径。" }])];
  const c = caseFromMessages(msgs as any);
  assert.equal(c.actualOutput, "618 整体不及预期：ROAS（平台口径）1.4，低于 2 的目标。\n\n几点提示：上面的 ROAS 都是平台口径。");
  assert.equal(c.trace!.reply, c.actualOutput);
  const pre = [u, a([{ type: "text", text: "先说明一下口径。" }, card]), res, a([{ type: "text", text: "整体不及预期。" }])];
  assert.match(caseFromMessages(pre as any).actualOutput, /^先说明一下口径。/, "取数之后、卡片之前的铺垫照样排在最前，评判按「首句」看得到");
  // 取数之前的过程旁白不算回答（步骤条会显示在做什么）；但「不能出现」的检查看本轮全部文字
  const calc = { type: "toolCall", id: "m1", name: "compute_metric", arguments: { metric: "roas" } };
  const calcRes = { role: "toolResult", runId: "r", data: { role: "toolResult", toolCallId: "m1", toolName: "compute_metric", isError: false, content: [{ type: "text", text: "{\"value\":1.4}" }] } };
  const narrated = [u, a([{ type: "text", text: "我先看一下 618 本体的结构，再取数。" }, calc]), calcRes, a([{ type: "text", text: "618 整体不及预期。" }, card]), res, a([{ type: "text", text: "要不要拆到活动？" }])];
  const n = caseFromMessages(narrated as any);
  assert.equal(n.actualOutput, "618 整体不及预期。\n\n要不要拆到活动？");
  assert.equal(n.trace!.answer, n.actualOutput);
  assert.match(n.trace!.reply, /^我先看一下 618 本体的结构/, "reply 仍是全部文字（禁用词、编造的数、语言看它）");
  // 结论之后又去取数、再补一句：只有最后一次取数之后的算回答（结论写在取数前，评判看不到——不放宽）
  const late = [u, a([{ type: "text", text: "整体不及预期。" }, calc]), calcRes, a([{ type: "text", text: "补充：Meta 1.2。" }])];
  assert.equal(caseFromMessages(late as any).actualOutput, "补充：Meta 1.2。");
  // 提问卡不是取数：提问之前对用户说的话（「本体里没有坑位费，你说的是合作费用吗」）算回答
  const askCall = { type: "toolCall", id: "q1", name: "ask_user", arguments: { title: "是哪个？" } };
  const asked = [u, a([{ type: "text", text: "我先查一下。" }, calc]), calcRes, a([{ type: "text", text: "本体里没有「坑位费」，最接近的是合作费用。" }, askCall])];
  assert.equal(caseFromMessages(asked as any).actualOutput, "本体里没有「坑位费」，最接近的是合作费用。");
});

// 复核 6（A03 / H07 记忆串扰）：A03、H01 每次之前把所有者记忆恢复成种子那几条；H07 串行。是恢复题目前提，不是放宽：
// 恢复之后记忆里就是题目写的那条偏好，A03 照样要求不问、出处里有这条记忆、平台口径的数对。
// @ts-expect-error 纯 JS 模块
import { restoreMemories, isSerial } from "../scripts/gate/real.mjs";

test("复核 6：恢复种子记忆——被改写的改回原文、多的删掉；原样的不动", async () => {
  let items = [
    { id: "m1", content: "说 ROAS 默认用平台口径" },
    { id: "m2", content: "以后 ROAS 都用归因口径" },
    { id: "m3", content: "汇报用万元" },
  ];
  const calls: string[] = [];
  const c = {
    api: async (path: string, method: string, body?: any) => {
      calls.push(`${method} ${path}`);
      if (method === "GET") return { status: 200, body: { items: items.map((x) => ({ ...x })) } };
      const id = path.split("/").at(-1);
      if (method === "PATCH") items = items.map((x) => (x.id === id ? { ...x, content: body.content } : x));
      if (method === "DELETE") items = items.filter((x) => x.id !== id);
      return { status: 200, body: {} };
    },
  };
  const want = ["说 ROAS 默认用平台口径", "先给结论再给数据"];
  assert.ok(await restoreMemories(c, want));
  assert.deepEqual(items.map((x) => x.content).sort(), [...want].sort());
  calls.length = 0;
  assert.equal(await restoreMemories(c, want), "", "已经是种子那几条：不改不删");
  assert.deepEqual(calls, ["GET /me/memory"]);
  assert.equal(isSerial({ gateId: "H07" }), true);
  assert.equal(isSerial({ gateId: "A03" }), false);
});
