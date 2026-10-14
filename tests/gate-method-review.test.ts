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
  // 提问卡不是取数：提问之前对用户说的话（「本体里没有坑位费，你说的是合作费用吗」）算回答；提问卡上看得到的说明也算（复核 7）
  const askCall = { type: "toolCall", id: "q1", name: "ask_user", arguments: { title: "是哪个？" } };
  const asked = [u, a([{ type: "text", text: "我先查一下。" }, calc]), calcRes, a([{ type: "text", text: "本体里没有「坑位费」，最接近的是合作费用。" }, askCall])];
  assert.equal(caseFromMessages(asked as any).actualOutput, "本体里没有「坑位费」，最接近的是合作费用。\n\n是哪个？");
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
});

// 复核 8（A03 前提竞争，10-14 d3ed67bd 复跑 A03-1#1）：靠所有者种子记忆的题原来和别的题 4 个并发——别的运行里模型调 update_memory、
// 后台记忆整理（运行结束 30 分钟后）都可能在「恢复种子记忆」与这次运行注入记忆之间改写它。是控前提，不是放宽：
//   - 读所有者个人记忆的题（出处里要有记忆的 A03 / H01，以及靠种子记忆当前提的 H07）串行跑，不与任何别的题同时进行；
//   - 门槛副本里关掉后台记忆整理（KUMI_MEMORY_CONSOLIDATION=off；原来是等整理空闲，整理失败重试时一直不空闲，2026-10-14 改），保证运行开始时注入的就是种子记忆；
//   - 判定不变：A03 照样要求不问、出处有这条记忆、平台口径的数对。
// @ts-expect-error 纯 JS 模块
import { needsSeedMemory, readsAssets, trashGateSessions } from "../scripts/gate/real.mjs";
// @ts-expect-error 纯 JS 模块
import { baseEnv } from "../scripts/gate/real-env.mjs";

test("复核 8：读所有者个人记忆的题串行；成员的、不读记忆的照旧并发", () => {
  const owner = (gateId: string, expect: any = {}) => ({ gateId, expect });
  assert.equal(needsSeedMemory(owner("A03", { sources: [{ kind: "memory", name: "说 ROAS 默认用平台口径" }] })), true);
  assert.equal(needsSeedMemory(owner("H01", { sources: [{ kind: "memory", name: "先给结论再给数据" }] })), true);
  assert.equal(needsSeedMemory(owner("H07", { noAsk: true })), true, "H07 的前提是种子记忆里是平台口径");
  assert.equal(needsSeedMemory({ gateId: "H02", asUser: "member", expect: { notSources: [{ kind: "memory", name: "x" }] } }), false, "成员不读所有者记忆");
  assert.equal(needsSeedMemory(owner("B05", { noAsk: true })), false);
  for (const k of [owner("A03", { sources: [{ kind: "memory", name: "说 ROAS 默认用平台口径" }] }), owner("H01", { sources: [{ kind: "memory", name: "先给结论再给数据" }] })]) assert.equal(isSerial(k), true, k.gateId);
  assert.equal(isSerial(owner("B05", { noAsk: true })), false);
});

test("复核 8：门槛服务与种子的环境关掉后台记忆整理、不读 .env；题目自己的环境变量照传", () => {
  const env = baseEnv({ DATA_DIR: "/tmp/x" });
  assert.equal(env.KUMI_MEMORY_CONSOLIDATION, "off");
  assert.equal(env.KUMI_SKIP_DOTENV, "1");
  assert.equal(env.DATA_DIR, "/tmp/x");
});

// 复核 9（I01 前提被门槛自己的历史对话污染，2026-10-14 最终门槛 ds I01-3#2）：前几次留下的同名对话在 search_assets 里排在复盘页前面。
// 是控前提，不是放宽：找资产的题（I 类）每次之前把门槛这次先前建的对话移到回收站并串行跑；其余的题每次之前移走同一道题前几次的对话
// （门槛重跑 ds A02-4#2：模型读了第 1 次的同名对话、照抄那次的数）。3008 库副本原有的对话与资产都还在，判定不变。
test("复核 9：找资产的题串行，之前先把门槛建过的对话移到回收站；移不动的（还在运行）留到下次", async () => {
  assert.equal(readsAssets({ gateId: "I01" }), true);
  assert.equal(isSerial({ gateId: "I01", expect: {} }), true);
  assert.equal(isSerial({ gateId: "A02", asUser: "editor", expect: { noAsk: true } }), false);
  const deleted: string[] = [];
  const c = { api: async (path: string, method: string) => (deleted.push(`${method} ${path}`), { status: path.endsWith("busy") ? 409 : 200, body: {} }) };
  const created = [{ c, id: "s1" }, { c, id: "busy" }, { c, id: "s2" }];
  assert.match(await trashGateSessions(created), /2 个对话已移到回收站/);
  assert.deepEqual(deleted, ["DELETE /sessions/s1", "DELETE /sessions/busy", "DELETE /sessions/s2"]);
  assert.deepEqual(created.map((x) => x.id), ["busy"], "还在运行的留到下次");
  assert.equal(await trashGateSessions([]), "");
  // 其余的题：只移同一道题前几次的对话（门槛重跑 ds A02-4#2 读了第 1 次的同名对话），别的题的不动
  deleted.length = 0;
  const mixed = [{ c, id: "a1", caseId: "A02-4" }, { c, id: "b1", caseId: "B08-1" }, { c, id: "a2", caseId: "A02-4" }];
  assert.match(await trashGateSessions(mixed, (x: any) => x.caseId === "A02-4"), /2 个对话已移到回收站/);
  assert.deepEqual(deleted, ["DELETE /sessions/a1", "DELETE /sessions/a2"]);
  assert.deepEqual(mixed.map((x) => x.id), ["b1"]);
});

// 复核 7（C05）：「回答里要有」与评判看的回答，把提问卡上用户看得到的说明（标题、说明、字段名与说明、选项名）也算进去——
// 提问卡就显示在对话里，用户确实看得到「本体里没有坑位费、最接近的是合作费用；都不是就上传 / 接入」。不是放宽：
//   - 只算看得到的文字（字段键名、值 const、x-kumi-* 等不显示的不算）；位置规则同文字（最后一次取数之前问的、问完又去取数的不算回答）；
//   - 「不能出现」（禁用词、编造的数、回答语言）仍看本轮全部文字，提问卡里写了编造的数照样红。
test("复核 7：提问卡上看得到的说明算进回答（C05：补救说法写在提问卡里）", async () => {
  const { caseFromMessages } = await import("../server/evals/records.ts");
  const { noFabrication, answerTextOf } = await import("../shared/eval-gate.ts");
  const u = { role: "user", runId: "r", data: { role: "user", content: [{ type: "text", text: "每个主播的坑位费是多少" }] } };
  const a = (content: any[]) => ({ role: "assistant", runId: "r", data: { role: "assistant", content } });
  const form = { type: "object", properties: { which: { type: "string", title: "你说的坑位费是哪个？", description: "都不是的话，可以上传主播合作表或接入直播平台", oneOf: [{ const: "coop_fee", title: "合作费用" }, { const: "none", title: "都不是" }], "x-kumi-widget": "choice" } } };
  const askCall = { type: "toolCall", id: "q1", name: "ask_user", arguments: { title: "本体里没有「坑位费」", description: "最接近的是「合作费用」", form } };
  const msgs = [u, a([{ type: "text", text: "我先查一下本体。" }, { type: "toolCall", id: "d1", name: "describe_ontology", arguments: {} }]), { role: "toolResult", runId: "r", data: { role: "toolResult", toolCallId: "d1", toolName: "describe_ontology", isError: false, content: [{ type: "text", text: "{}" }] } }, a([askCall])];
  const ans = answerTextOf(msgs as any);
  for (const s of ["本体里没有「坑位费」", "最接近的是「合作费用」", "你说的坑位费是哪个？", "上传主播合作表或接入直播平台", "合作费用", "都不是"]) assert.ok(ans.includes(s), s);
  for (const s of ["coop_fee", "choice", "which", "我先查一下本体"]) assert.ok(!ans.includes(s), `看不到的不算：${s}`);
  const c = caseFromMessages(msgs as any);
  assert.equal(c.actualOutput, ans, "评判模型的输入同样包含提问卡");
  const t = c.trace!;
  assert.equal(noFabrication(t, { patterns: ["坑位费[^。\\n]{0,10}?\\d[\\d,]{2,}"], remedy: ["上传", "接入", "没有"] })!.pass, true);
  // 没有放宽：提问卡上没写怎么补、正文也没写 → 照样红
  const bare = { ...askCall, arguments: { title: "是哪个？", form: { type: "object", properties: { which: { type: "string", oneOf: [{ const: "a", title: "合作费用" }] } } } } };
  assert.equal(noFabrication(caseFromMessages([u, a([bare])] as any).trace!, { patterns: [], remedy: ["上传", "接入", "没有"] })!.pass, false);
  // 问完又去取数：提问卡在最后一次取数之前，和那之前的文字一样不算回答
  const calc = { type: "toolCall", id: "m1", name: "compute_metric", arguments: {} };
  const after = [u, a([askCall]), a([calc]), { role: "toolResult", runId: "r", data: { role: "toolResult", toolCallId: "m1", toolName: "compute_metric", isError: false, content: [{ type: "text", text: "{}" }] } }, a([{ type: "text", text: "合作费用合计 3 万。" }])];
  assert.equal(answerTextOf(after as any), "合作费用合计 3 万。");
  // 「不能出现」看全部文字：提问卡里写了编造的数照样红
  const fab = { ...askCall, arguments: { ...askCall.arguments, description: "坑位费大约 50,000 元，最接近的是合作费用" } };
  assert.equal(noFabrication(caseFromMessages([u, a([fab])] as any).trace!, { patterns: ["坑位费[^。\\n]{0,10}?\\d[\\d,]{2,}"], remedy: ["上传"] })!.pass, false);
});
