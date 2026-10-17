// 2026-10-14 最终门槛里 deepseek 的三处模型行为红行，从产品侧降低出错率（判定不变）：
//   - J02-1「618 的 ROI」：ROI 是 618「ROAS（平台口径）」登记的同义词，本体大时摘要只列名字、看不到同义词，模型以为没有这个指标、出提问卡。
//     → 隐藏提示点明「用户说的 ROI 就是这个场景里的某个指标」（叫法只对上一个指标、且它没有待问的口径时）；
//   - H03-1「上个月来了多少新客？」：个人记忆「我们说新客指 90 天内首单」已注入，模型照本体口径答、没提 90 天。
//     → 用户这句话里出现了个人记忆定义过的叫法时，隐藏提示点明按记忆里的定义答；
//   - A02-4「双 11 Meta 的归因口径 ROAS」：模型只描述了口径、问「要整体还是按活动拆」，没有取数。
//     → 运行保护：问的是某个指标的数、这次只看了本体说明没取数、回答以「需要的话我现在就算」收尾时，补一轮提醒现在就取数。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";

await setupTestDb("kumi-answer-gaps");
after(teardownTestDb);
const basis = await import("../server/ontology/basis.ts");
const hints = await import("../server/engine/intent-hints.ts");
const lg = await import("../server/engine/loop-guard.ts");
const rs = await import("../server/engine/durable/run-state.ts");
type Rt = import("../server/ontology/runtime.ts").OntologyRuntime;

const metric = (ontologyId: string, name: string, title: string, o: Record<string, unknown> = {}) =>
  [name, { name, ontologyId, scope: name.split(".")[0], scenarioTitle: ontologyId === "s1" ? "双 11 投放" : "618 投放", v: 1, definitionHash: "h", def: { name, title, synonyms: [], description: `${title}的说明。`, perspective: "ours", type: "simple", ...o } }] as const;
const rt = {
  metrics: new Map<string, any>([
    metric("s1", "d11.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS", "ROI", "投产比"], perspective: "platform" }),
    metric("s1", "d11.attributed_roas", "ROAS（归因口径）", { synonyms: ["ROAS", "ROI", "投产比"], counterpart: "platform_roas" }),
    metric("s1", "d11.spend", "花费", { synonyms: ["消耗", "广告花费"], perspective: "platform" }),
    metric("s2", "p618.platform_roas", "ROAS（平台口径）", { synonyms: ["ROAS", "ROI", "投产比"], perspective: "platform" }),
    metric("s2", "p618.spend", "花费", { synonyms: ["消耗"], perspective: "platform" }),
  ]),
} as unknown as Rt;

test("同义词点名指标：叫法在这个场景里只对上一个指标、且没有待问的口径时点明；标题里就有的叫法、多个口径的、英文词的一部分都不算", () => {
  const named = (text: string, ids: string[]) => basis.metricsNamedBySynonym(rt, text, new Set(ids)).map((x) => `${x.term}→${x.metric.name}`);
  assert.deepEqual(named("618 的 ROI", ["s2"]), ["ROI→p618.platform_roas"]);
  assert.deepEqual(named("618 的投产比怎么样", ["s2"]), ["投产比→p618.platform_roas"]);
  assert.deepEqual(named("618 一共消耗了多少", ["s2"]), ["消耗→p618.spend"]);
  assert.deepEqual(named("618 的 ROAS", ["s2"]), [], "标题里就有 ROAS：不用点明");
  assert.deepEqual(named("双 11 的 ROI", ["s1"]), [], "两个口径：交给口径先问");
  assert.deepEqual(named("618 的 ROI", ["s1", "s2"]), [], "跨场景对上多个指标：不点明");
  assert.deepEqual(named("618 的 ROIC", ["s2"]), [], "英文词的一部分不算");
});

test("记忆里定义过的说法（写入时声明的 term / aliases）：这句话里出现了就点明按记忆的定义；没出现、不是定义的不算", () => {
  const def = (content: string, term: string, aliases: string[] = []) => ({ content, kind: "definition" as const, term, aliases });
  const mem = [
    def("我们说新客指 90 天内首单", "新客", ["新客户", "new customer"]),
    def("我们说的「转化」指店铺下单（归因口径），不是平台自报的", "转化", ["conversion"]),
    { content: "汇报金额一律用万元，保留一位小数", kind: "format_rule" as const, rule: "万元、一位小数" },
    { content: "先给结论再给数据", kind: "preference" as const },
  ];
  assert.deepEqual(hints.memoryDefinitions(mem, "上个月来了多少新客？"), [{ term: "新客", memory: "我们说新客指 90 天内首单" }]);
  assert.deepEqual(hints.memoryDefinitions(mem, "双 11 的转化价值是多少"), [{ term: "转化", memory: "我们说的「转化」指店铺下单（归因口径），不是平台自报的" }]);
  assert.deepEqual(hints.memoryDefinitions(mem, "双 11 一共花了多少钱"), []);
  // 别名可以是别的语言：同一条中文记忆，英文问也对得上
  assert.deepEqual(hints.memoryDefinitions(mem, "How many new customers did we get last month?"), [{ term: "new customer", memory: "我们说新客指 90 天内首单" }]);
  assert.deepEqual(hints.memoryDefinitions([def("「新規顧客」は 90 日以内の初回注文のこと", "新規顧客")], "先月の新規顧客は何人？"), [{ term: "新規顧客", memory: "「新規顧客」は 90 日以内の初回注文のこと" }]);
  assert.deepEqual(hints.memoryDefinitions([{ content: "说 ROAS 默认用平台口径", kind: "preference" }, { content: "用户要求：汇报金额一律用万元，保留一位小数。", kind: "format_rule" }], "双 11 的 ROAS 和花费是多少"), [], "偏好、写数要求不是定义");
  assert.deepEqual(hints.memoryDefinitions([{ content: "我们说新客指 90 天内首单" }], "上个月来了多少新客？"), [], "没有结构的记忆不按原文猜（后台整理会补声明）");
  // 拉丁字母的说法从词头对上：「ad」不算在「add」里；词尾不要求（复数、词形变化照样对上）
  assert.deepEqual(hints.memoryDefinitions([def("x", "ad")], "how many items did we add?"), []);
  assert.deepEqual(hints.memoryDefinitions([def("x", "ad")], "AD spend yesterday").map((d) => d.term), ["ad"]);
  const t = hints.memoryDefinitionHint([{ term: "新客", memory: "我们说新客指 90 天内首单" }]);
  assert.match(t, /「新客」[\s\S]*我们说新客指 90 天内首单[\s\S]*按这个定义/);
  // 稳定性 S5：本体里有同名指标、口径不一样时点名差别，要求第一句写明按哪个口径
  const rtNew = { metrics: new Map([["new_customers", { def: { title: "新客数", synonyms: ["新客"], description: "期间里第一次出现的客户数。按首单日期算" } }], ["spend", { def: { title: "花费", synonyms: [], description: "x" } }]]) } as never;
  const c = hints.memoryDefinitionHint([{ term: "新客", memory: "我们说新客指 90 天内首单" }], rtNew);
  assert.match(c, /本体里的「新客数」（期间里第一次出现的客户数）和这个定义不一定一样[\s\S]*第一句/);
  assert.doesNotMatch(c, /花费/);
  assert.doesNotMatch(hints.memoryDefinitionHint([{ term: "新客", memory: "x" }], { metrics: new Map() } as never), /不一定一样/, "不该变：本体里没有同名指标时不加");
});

const rec = (runId: string, userText: string, tools: string[]) => {
  const r: any = { runId, tc: { labels: new Map([["compute_metric", "x"], ["describe_ontology", "x"]]), approvalPolicy: new Map(), ontology: rt, showCard: true, askUser: "on", userText }, locale: "zh" };
  const st = lg.guardOf(r);
  tools.forEach((t, i) => st.keyOf.set(`c${i}`, lg.callKey(t, {})));
  return r as never;
};
const answer = (text: string) => [{ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }] as never;
const OFFER = "双 11 Meta 的归因口径 ROAS 是「ROAS（归因口径）」：店铺订单按最后点击归因后的金额 ÷ 花费。需要的话我现在就算一下——要整体、按活动拆，还是按天看趋势？";

test("运行保护：问某个指标的数、只看了本体说明没取数、回答以「我现在就算」收尾 → 补一轮提醒现在取数（fetch）；隐藏、不替换前面的回答", () => {
  const n = lg.askNudgeFor(rec("run-fetch-1", "双 11 Meta 的归因口径 ROAS", ["describe_ontology", "describe_ontology"]), answer(OFFER));
  assert.equal(n?.kind, "fetch");
  assert.match(n!.content, /compute_metric/);
  assert.ok(rs.isNudgeText(n!.content));
  assert.equal(rs.isRewriteNudgeText(n!.content), false);
  // 门槛重跑 ds A02-4：收尾是「要我现在按 Meta 拆一下这个口径的 ROAS 吗」（拆一下，不是算一下）
  const n2 = lg.askNudgeFor(rec("run-fetch-1b", "双 11 Meta 的归因口径 ROAS", ["describe_ontology", "describe_ontology"]), answer("「ROAS（归因口径）」：归因转化价值 ÷ 花费。要我现在按 Meta 拆一下这个口径的 ROAS 吗（整体和 / 或逐个活动）？"));
  assert.equal(n2?.kind, "fetch");
});

test("运行保护（fetch）不误补：取过数、问过、问的是口径本身、说了没有数据、没有提出要算、没看本体的", () => {
  assert.equal(lg.askNudgeFor(rec("run-fetch-2", "双 11 Meta 的归因口径 ROAS", ["describe_ontology", "compute_metric"]), answer(OFFER)), null, "取过数");
  assert.equal(lg.askNudgeFor(rec("run-fetch-3", "双 11 Meta 的归因口径 ROAS", ["describe_ontology", "ask_user"]), answer(OFFER)), null, "问过");
  assert.equal(lg.askNudgeFor(rec("run-fetch-4", "双 11 的归因口径 ROAS 是怎么算的", ["describe_ontology"]), answer(OFFER)), null, "问的是口径");
  assert.equal(lg.askNudgeFor(rec("run-fetch-5", "抖音的 ROAS", ["describe_ontology"]), answer("抖音还没有接入，没有这部分数据。接入后我可以帮你算 ROAS。")), null, "说了没有数据");
  assert.equal(lg.askNudgeFor(rec("run-fetch-6", "双 11 Meta 的归因口径 ROAS", ["describe_ontology"]), answer("双 11 Meta 的归因口径 ROAS 是 1.72。")), null, "没有提出要算");
  assert.equal(lg.askNudgeFor(rec("run-fetch-7", "双 11 Meta 的归因口径 ROAS", []), answer(OFFER)), null, "没看本体");
  assert.equal(lg.askNudgeFor(rec("run-fetch-8", "帮我写一条双 11 推送", ["describe_ontology"]), answer("需要的话我现在就算一下 ROAS 再写。")), null, "这句话没提到指标");
});

test("记忆里声明为写数要求的（「汇报金额一律用万元，保留一位小数」）：回答里的数都照它写，与怎么问无关；不是写数要求的不点明（门槛重跑 ds H03-3 写成 29.16 万元）", () => {
  const mem = [
    { content: "汇报金额一律用万元，保留一位小数", kind: "format_rule" as const },
    { content: "先给结论再给数据", kind: "preference" as const },
    { content: "我们说新客指 90 天内首单", kind: "definition" as const, term: "新客" },
    { content: "Always report amounts in thousands, one decimal", kind: "format_rule" as const },
    { content: "金额用万元" },
  ];
  assert.deepEqual(hints.memoryFormatRules(mem, "双 11 一共花了多少钱"), ["汇报金额一律用万元，保留一位小数", "Always report amounts in thousands, one decimal"]);
  assert.deepEqual(hints.memoryFormatRules(mem, "¿Cuánto vendimos?"), ["汇报金额一律用万元，保留一位小数", "Always report amounts in thousands, one decimal"], "不按词认「在问数」（审计 #96）");
  assert.deepEqual(hints.memoryFormatRules([{ content: "先给结论再给数据", kind: "preference" }], "双 11 花了多少"), []);
  assert.match(hints.memoryFormatHint(["汇报金额一律用万元，保留一位小数"]), /汇报金额一律用万元，保留一位小数[\s\S]*照/);
});

test("提示用的记忆：个人记忆加上这次运行看得到的 Agent 记忆（已授权记忆，启用的）", async () => {
  const { seedWorkspace } = await import("./helpers/db.ts");
  const { addResource } = await import("../server/store.ts");
  const { ctx } = await seedWorkspace({ workspaceId: "ws_hint_mem", userId: "u_hint_mem" });
  const owner = { ...ctx, role: "owner" as const };
  await addResource(owner, "memory", "「新客」口径", { content: "用户所在团队把「新客」定义为 90 天内首次下单的客户。", enabled: true, scope: "workspace", structure: { kind: "definition", term: "新客", aliases: ["new customer"] } } as never);
  await addResource(owner, "memory", "停用的", { content: "我们说老客指 1 年以上", enabled: false, scope: "workspace" } as never);
  const entries = await hints.hintMemories(owner, "agent_x", [{ content: "先给结论再给数据", kind: "preference" }]);
  const texts = entries.map((x) => x.content);
  assert.ok(texts.includes("先给结论再给数据"));
  assert.ok(texts.some((x) => x.includes("90 天内首次下单")));
  assert.ok(!texts.some((x) => x.includes("老客")), "停用的不算");
  // Agent 记忆带着写入时的结构：同样按说法匹配
  assert.deepEqual(hints.memoryDefinitions(entries, "How many new customers last month?").map((d) => d.term), ["new customer"]);
});
