/**
 * 背景信息的演示走查缺陷（fix/ctx-demo-1016，2026-10-15）：脚本化模型，Kumi 默认会话。
 * - 对话里改写、删除已有条目（edit_context）：确认卡写清改前 / 改后与要删的条目；
 * - 同一类、同一时间段的中日两版：录入时退回「已有类似条目，要替换吗」；用户说都留才记；find_context 提示可能重复、条目带 id；
 * - 出卡前按类型定义校验：「方向」写「越高越好」不出卡、退回写明可选值；写显示名「不低于」照样认（存成 at_least）；
 * - 优先用内置模板：自己写 strategy / 「毛利率」退回改用模板；「竞品价格」和「竞品动态」接近，要写明 custom 才建；
 * - 回答说「下面这张确认卡」这一轮却没出卡：运行保护补一轮提醒重写。
 * sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("ctx-demo-1016");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoObjects } = await import("../server/db/entities.ts");
const { saveDraft, getOntology, ensureCore, ontologyData } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };
await ensureCore(ctx);
{
  const def = {
    types: [{ name: "note", title: "备注", description: "随手记", kind: "entity", origin: "native", storage: "stored", primaryKey: ["code"], titleProperty: "code", properties: [{ name: "code", title: "编号", type: "identifier", required: true, description: "编号" }] }],
    links: [],
    constraints: [],
    guidance: [],
    measures: [],
    metrics: [],
    actions: [],
  };
  await saveDraft(ctx, "core", { definition: def as never, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core", { kind: "auto_apply" } as never);
}

const pr = await app.request("/resources", "POST", { kind: "provider", name: "Scripted", data: { protocol: "openai", baseUrl: model.base, model: "ctx-demo", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let steps: ((i: ScriptInput) => any)[] = [];
model.setScript("ctx-demo", (i) => {
  if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
  const f = steps[i.toolResults.length];
  return f ? f(i) : { text: "好了。" };
});
const messagesOf = async (sessionId: string) => (await app.request(`/sessions/${sessionId}`)).body.messages as any[];
const resultText = (messages: any[], callId: string) => ((messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data?.content ?? []) as any[]).filter((b) => b.type === "text").map((b) => b.text).join("\n");
const jsonOf = (s: string) => JSON.parse(s.replace(/^\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
const call = (id: string, name: string, args: unknown) => () => ({ calls: [{ id, name, args }] });

async function kumi(input: string, s: ((i: ScriptInput) => any)[], o: { approve?: boolean; sessionId?: string } = {}) {
  steps = s;
  const sessionId = o.sessionId ?? (await app.request("/sessions", "POST", {})).body.id;
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  const previews: any[] = [];
  const seen = new Set<string>();
  for (let n = 0; n < 10; n++) {
    const w = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status));
    if (w.status !== "awaiting_approval") {
      assert.equal(w.status, "completed", w.error);
      break;
    }
    for (const act of w.actions) {
      if (seen.has(act.id) || (act.status && act.status !== "awaiting_approval")) continue;
      seen.add(act.id);
      previews.push(act);
      const d = await app.request(`/actions/${act.id}/decision`, "POST", { approved: o.approve !== false });
      assert.equal(d.status, 200, d.text);
    }
  }
  return { sessionId, previews, messages: await messagesOf(sessionId) };
}
const live = async (type: string) => (await repo(OntoObjects).find({ where: { workspaceId: ws, type } })).filter((x) => !x.deletedAt).map((x) => ({ id: x.id, ...JSON.parse(x.value) }));

// ---------------------------------------------------------------- 优先用内置模板

test("自己写 strategy / 「毛利率」：不出卡，退回改用内置模板；「竞品价格」接近「竞品动态」：先退回，写明 custom 才建", async () => {
  const fields = [{ name: "rule", title: "原则", type: "text", description: "一句话" }];
  const r = await kumi("把策略原则和毛利率也记进来", [
    call("d1", "define_context_type", { name: "strategy", title: "策略原则", description: "策略", usage: "给建议前看", fields, kind: "strategy" }),
    call("d2", "define_context_type", { name: "margin", title: "毛利率", description: "毛利", usage: "算利润时看", fields: [{ name: "rate", title: "毛利率", type: "percentage", description: "毛利率" }] }),
    call("d3", "define_context_type", { name: "competitor_price", title: "竞品价格", description: "竞品售价", usage: "解释转化变化时看", fields: [{ name: "brand", title: "竞品", type: "text", description: "哪个品牌" }] }),
    call("d4", "define_context_type", { name: "competitor_price", title: "竞品价格", description: "竞品售价", usage: "解释转化变化时看", fields: [{ name: "brand", title: "竞品", type: "text", description: "哪个品牌" }], custom: true }),
    call("d5", "define_context_type", { template: "strategy" }),
  ]);
  assert.match(resultText(r.messages, "d1"), /没出确认卡：「策略原则」就是内置模板「策略与原则」：改用 template: "strategy"/);
  assert.match(resultText(r.messages, "d2"), /内置模板「利润与成本」：改用 template: "unit_economics".*defaultMargin/);
  assert.match(resultText(r.messages, "d3"), /和内置模板「竞品动态」（competitor）很接近.*custom: true/);
  assert.equal(r.previews.length, 2, "只有 custom 的竞品价格和模板策略出了卡");
  const pub = ontologyData(await getOntology(ctx, "core")).published!;
  assert.ok(pub.types.some((t) => t.name === "competitor_price"));
  assert.equal(pub.types.find((t) => t.name === "strategy")?.context?.template, "strategy");
  // define 的结果写出字段、必填与可选值
  const out = jsonOf(resultText(r.messages, "d5"));
  assert.equal(out.type.fields.find((f: any) => f.name === "area").options, "brand（品牌定位） / audience（目标人群） / channel（渠道策略） / budget（预算分配） / other（其他）");
  // 工具说明里写了模板的显示名与常见叫法
  const { templateFor } = await import("../server/ontology/context/tools.ts");
  assert.equal(templateFor({ title: "利润与成本" })?.tpl.id, "unit_economics");
  assert.equal(templateFor({ title: "目标" })?.strong, true);
  assert.equal(templateFor({ title: "KOL 合作" }), null);
});

// ---------------------------------------------------------------- 出卡前校验

test("「方向」写「越高越好」：不出确认卡，退回写明可选值；写显示名「不低于」照样认，卡上显示「不低于」、存成 at_least", async () => {
  const r = await kumi("10 月 ROAS 目标不低于 3", [
    call("d", "define_context_type", { template: "goal" }),
    call("bad", "record_context", { type: "目标与 KPI", entries: [{ name: "10 月 ROAS", metric: "ROAS", target_value: "三", direction: "越高越好", start_date: "2026-10-01", end_date: "2026-10-31" }] }),
    call("ok", "record_context", { type: "目标与 KPI", entries: [{ name: "10 月 ROAS", metric: "ROAS", target_value: 3, direction: "不低于", start_date: "2026-10-01", end_date: "2026-10-31" }] }),
  ]);
  const bad = resultText(r.messages, "bad");
  assert.match(bad, /没出确认卡/);
  assert.match(bad, /「方向」：「越高越好」不是可选的值（可选：at_least（不低于） \/ at_most（不高于））/);
  assert.match(bad, /目标值/);
  assert.equal(r.previews.length, 2, "定义一张 + 合法的录入一张；不合法的那次没出卡");
  const rows = r.previews[1].preview.data.rows.map((x: any) => [x.label, x.after]);
  assert.deepEqual(rows.find((x: any) => x[0] === "方向"), ["方向", "不低于"]);
  assert.equal(jsonOf(resultText(r.messages, "ok")).recorded, 1);
  assert.equal((await live("goal"))[0].direction, "at_least");
});

// ---------------------------------------------------------------- 可能重复、改写、删除

test("本月主推：中文版记了以后再记日文版（同一时间段）→ 退回「已有类似条目，要替换吗」；用户说都留才记；find_context 提示可能重复、条目带 id、类型带可选值", async () => {
  const r = await kumi("这个月主推亚麻衬衫", [
    call("d", "define_context_type", { template: "monthly_featured" }),
    call("zh", "record_context", { type: "本月主推", entries: [{ product: "亚麻衬衫", reason: "新品首发", start_date: "2026-10-01", end_date: "2026-10-31" }] }),
    call("ja", "record_context", { type: "本月主推", entries: [{ product: "リネンシャツ", reason: "新作の発売", start_date: "2026-10-01", end_date: "2026-10-31" }] }),
  ]);
  const zhOut = jsonOf(resultText(r.messages, "zh"));
  assert.equal(zhOut.entries[0].title, "亚麻衬衫");
  assert.ok(zhOut.entries[0].id, "结果带 id，之后能改、能删");
  const ja = resultText(r.messages, "ja");
  assert.match(ja, /没出确认卡：已有类似条目——第 1 条和已有的「亚麻衬衫」（id [^；]+；同一时间段，多半是同一条的中文版和日文版）/);
  assert.match(ja, /已有类似条目，要替换吗.*edit_context.*keepBoth: true/);
  assert.equal(r.previews.length, 2);
  // 用户说两条都留（演示里的状态）：find_context 提示可能重复
  const r2 = await kumi(
    "两条都留着",
    [
      call("ja2", "record_context", { type: "本月主推", entries: [{ product: "リネンシャツ", reason: "新作の発売", start_date: "2026-10-01", end_date: "2026-10-31" }], keepBoth: true }),
      call("f", "find_context", { period: { from: "2026-10-01", to: "2026-10-14" }, types: ["本月主推", "目标与 KPI"] }),
    ],
    { sessionId: r.sessionId },
  );
  assert.equal(r2.previews.length, 1);
  const found = jsonOf(resultText(r2.messages, "f"));
  assert.ok(found.entries.every((e: any) => typeof e.id === "string" && e.id), JSON.stringify(found.entries));
  assert.equal(found.possibleDuplicates.length, 1, JSON.stringify(found.possibleDuplicates));
  assert.deepEqual(found.possibleDuplicates[0].entries.map((e: any) => e.title).sort(), ["リネンシャツ", "亚麻衬衫"].sort());
  assert.ok(found.answerNotes.some((n: string) => /可能重复.*只引一条.*edit_context/.test(n)));
  assert.ok(found.answerNotes.some((n: string) => /只引用这里的条目、工具结果和用户在对话里说过的话/.test(n)));
  assert.deepEqual(found.types.find((t: any) => t.type === "目标与 KPI").options, { 方向: "at_least（不低于） / at_most（不高于）" });
});

test("edit_context：改一条（确认卡写改前 / 改后）、删一条（确认卡列出要删的条目）；值不合法、id 不对、没变化都不出卡", async () => {
  const rows = await live("monthly_featured");
  const zh = rows.find((x) => x.product === "亚麻衬衫")!;
  const ja = rows.find((x) => x.product === "リネンシャツ")!;
  const goal = (await live("goal"))[0];
  const r = await kumi("日文那条删掉，中文那条理由改成「库存充足、毛利高」，到 11/5 结束", [
    call("e0", "edit_context", { changes: [{ id: goal.id, title: "10 月 ROAS", set: { direction: "越高越好" } }, { id: "nope", title: "x", delete: true }, { id: zh.id, title: "亚麻衬衫", set: { product: "亚麻衬衫" } }] }),
    call("e1", "edit_context", { changes: [{ id: zh.id, title: "亚麻衬衫", set: { 理由: "库存充足、毛利高", end_date: "2026-11-05" } }, { id: ja.id, title: "リネンシャツ", delete: true }] }),
  ]);
  const e0 = resultText(r.messages, "e0");
  assert.match(e0, /没出确认卡/);
  assert.match(e0, /「越高越好」不是可选的值（可选：at_least（不低于） \/ at_most（不高于））/);
  assert.match(e0, /找不到背景信息条目「nope」/);
  assert.match(e0, /「亚麻衬衫」和现在一样，没有要改的/);
  assert.equal(r.previews.length, 1);
  const p = r.previews[0].preview;
  assert.equal(p.component, "diff");
  assert.equal(p.data.ontologyAction.name, "edit_context");
  const shown = p.data.rows.map((x: any) => [x.label, x.before, x.after]);
  assert.deepEqual(shown, [
    ["#1 · 「亚麻衬衫」 · 理由", "新品首发", "库存充足、毛利高"],
    ["#1 · 「亚麻衬衫」 · 结束日期", "2026-10-31", "2026-11-05"],
    ["#2 · 「リネンシャツ」（日文） · 删除", "商品：リネンシャツ；理由：新作の発売；开始日期：2026-10-01；结束日期：2026-10-31", null],
  ]);
  assert.match(JSON.stringify(p.data.ontologyAction.warnings), /会删除 \{n\} 条/);
  const out = jsonOf(resultText(r.messages, "e1"));
  assert.deepEqual([out.updated, out.deleted], [["亚麻衬衫"], ["リネンシャツ"]]);
  const after = await live("monthly_featured");
  assert.deepEqual(after.map((x) => [x.product, x.reason, x.end_date, x.source]), [["亚麻衬衫", "库存充足、毛利高", "2026-11-05", "对话录入"]]);
  // 工具登记：步骤名、内置工具名单
  const { BUILTIN_TOOL_NAMES } = await import("../shared/tool-names.ts");
  assert.ok(BUILTIN_TOOL_NAMES.has("edit_context"));
});

test("按时间查：没填日期的条目当长期有效照样给（why standing）；每类的条数和实际返回的一致，没返回的写清原因（不在这个时间段的列出标题和档期）；条目带语言提示", async () => {
  const r = await kumi("记季节主题和代言人", [
    call("d1", "define_context_type", { template: "season_theme" }),
    call("d2", "define_context_type", { template: "spokesperson" }),
    call("s1", "record_context", { type: "季节主题", entries: [{ theme: "城市通勤的轻松感", season: "2026 秋冬", start_date: "2026-10-01", end_date: "2026-12-31" }] }),
    // 日文旧版没填起止日期
    call("s2", "record_context", { type: "季节主题", entries: [{ theme: "都会の通勤をもっと軽やかに", season: "2026 秋冬" }], keepBoth: true }),
    call("p1", "record_context", { type: "代言人", entries: [{ name: "林夏", products: "亚麻衬衫", start_date: "2026-10-20", end_date: "2026-11-30" }] }),
    call("f", "find_context", { period: { from: "2026-10-01", to: "2026-10-15" }, types: ["季节主题", "代言人"] }),
  ]);
  const found = jsonOf(resultText(r.messages, "f"));
  const themes = found.entries.filter((e: any) => e.type === "季节主题");
  assert.deepEqual(themes.map((e: any) => e.title).sort(), ["城市通勤的轻松感", "都会の通勤をもっと軽やかに"].sort(), JSON.stringify(found.entries));
  const ja = themes.find((e: any) => e.title === "都会の通勤をもっと軽やかに");
  assert.equal(ja.lang, "ja");
  assert.ok(ja.why.includes("standing"), "没填日期 = 长期有效");
  assert.equal(themes.find((e: any) => e.title === "城市通勤的轻松感").lang, "zh");
  const tt = found.types.find((t: any) => t.type === "季节主题");
  assert.equal(tt.entries, 2);
  assert.equal(tt.returned, 2);
  const sp = found.types.find((t: any) => t.type === "代言人");
  assert.equal(sp.entries, 1);
  assert.equal(sp.returned, 0);
  assert.match(sp.notReturned, /1 条不在这个时间段：「林夏」（10\/20–11\/30）/);
  assert.ok(found.answerNotes.some((n: string) => /returned.*notReturned.*不等于没有/.test(n)), JSON.stringify(found.answerNotes));
});

test("edit_context 要写条目标题核对：id 和标题对不上（把中文版的 id 当成日文版）不出卡，退回写明这个 id 实际是哪一条；对上了卡上标出语言", async () => {
  const rows = await live("season_theme");
  const zh = rows.find((x) => x.theme === "城市通勤的轻松感")!;
  const ja = rows.find((x) => x.theme === "都会の通勤をもっと軽やかに")!;
  const r = await kumi("把日文旧版删掉", [
    call("e0", "edit_context", { changes: [{ id: zh.id, title: "都会の通勤をもっと軽やかに", delete: true }] }),
    call("e1", "edit_context", { changes: [{ id: ja.id, title: "都会の通勤をもっと軽やかに", delete: true }] }),
  ], { approve: false });
  const e0 = resultText(r.messages, "e0");
  assert.match(e0, /没出确认卡：第 1 条的 id 是「城市通勤的轻松感」（中文），不是「都会の通勤をもっと軽やかに」/);
  assert.equal(r.previews.length, 1);
  assert.deepEqual(r.previews[0].preview.data.rows.map((x: any) => x.label), ["「都会の通勤をもっと軽やかに」（日文） · 删除"]);
});

test("条目的语言提示：中文版标题里夹着片假名商品名也是 zh（不能「有假名就是日文」）；日文版写 ja；分不出来的标 mixed", async () => {
  const { textLang } = await import("../shared/ontology/context.ts");
  assert.equal(textLang("[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ（黑色，链接名 boots-reginapro-black）"), "zh");
  assert.equal(textLang("[Regina Pro] スクエアトゥ 撥水加工 ショートブーツ（ブラック、リンク名 boots-reginapro-black）"), "ja");
  assert.equal(textLang("佐藤 美咲（架空の人物）"), "ja");
  assert.equal(textLang("城市通勤的轻松感"), "zh");
  assert.equal(textLang("撥水加工 スクエアトゥ"), "mixed", "片假名 + 汉字、各占一半、没有简体 / 日本新字体：分不出来");
  assert.equal(textLang("Linen shirt"), "en");
});

test("可能重复的判定：中日两版、同名、数值都一样算；不同渠道的同额目标、同一天同一商品上的两件竞品动态、期间不同都不算", async () => {
  const { similarReason } = await import("../server/ontology/context/similar.ts");
  const { contextTypeFromTemplate, contextTemplateOf } = await import("../server/ontology/context/templates.ts");
  const T = (id: string) => contextTypeFromTemplate(contextTemplateOf(id)!, { has: () => true });
  const featured = T("monthly_featured");
  const oct = { start_date: "2026-10-01", end_date: "2026-10-31" };
  assert.equal(similarReason(featured, { product: "亚麻衬衫", ...oct }, { product: "リネンシャツ", ...oct }), "language");
  assert.equal(similarReason(featured, { product: "亚麻衬衫", ...oct }, { product: "亚麻衬衫、风衣", ...oct }), "relates");
  assert.equal(similarReason(featured, { product: "亚麻衬衫", ...oct }, { product: "风衣", ...oct }), null);
  assert.equal(similarReason(featured, { product: "亚麻衬衫", ...oct }, { product: "亚麻衬衫", start_date: "2026-11-01", end_date: "2026-11-30" }), null, "期间不同");
  const goal = T("goal");
  const g = { metric: "ROAS", target_value: 3, direction: "at_least", ...oct };
  assert.equal(similarReason(goal, { name: "10 月 Meta ROAS", channel: "Meta", ...g }, { name: "Meta ROAS 10 月", channel: "Meta", ...g }), "values");
  assert.equal(similarReason(goal, { name: "10 月 Meta ROAS", channel: "Meta", ...g }, { name: "10 月 Google ROAS", channel: "Google", ...g }), null, "不同渠道的同额目标");
  const comp = T("competitor");
  assert.equal(similarReason(comp, { event: "B 品牌风衣降价", product: "风衣", event_date: "2026-11-08" }, { event: "C 品牌风衣上新", product: "风衣", event_date: "2026-11-08" }), null, "同一天同一商品上的两件事");
  const strat = T("strategy");
  assert.equal(similarReason(strat, { principle: "Meta 占比不超过 60%", area: "budget" }, { principle: "拉新优先", area: "budget" }), null, "同一方面的两条原则");
});

// ---------------------------------------------------------------- 假的确认卡

test("回答说「下面这张确认卡」这一轮却没出卡：运行保护补一轮提醒（调工具出卡，或删掉这个说法重写）；说的是已经确认过的卡不算", async () => {
  const lg = await import("../server/engine/loop-guard.ts");
  assert.ok(lg.claimsConfirmCard("好的，下面这张确认卡里列出来要删的旧条目，你点允许就行。"));
  assert.ok(lg.claimsConfirmCard("要删的两条都在这张确认卡里列出来了"));
  assert.ok(lg.claimsConfirmCard("Please review the confirmation card below."));
  assert.ok(lg.claimsConfirmCard("下の確認カードで許可してください。"));
  assert.ok(!lg.claimsConfirmCard("你刚才已经在确认卡上允许了，两条都删好了。"));
  assert.ok(!lg.claimsConfirmCard("需要的话我可以把它删掉，删之前会出确认卡。"));
  const rec = { runId: "r-phantom", tc: { labels: new Map([["edit_context", "x"]]), approvalPolicy: new Map([["edit_context", () => true]]), showCard: true, askUser: "on" }, locale: "zh" } as never;
  const n = lg.askNudgeFor(rec, [{ role: "user", content: "把日文那条删掉" }, { role: "assistant", content: [{ type: "text", text: "好的，下面这张确认卡里列出来要删的旧条目，你确认就行。" }], stopReason: "stop" }] as never);
  assert.equal(n?.kind, "phantomCard");
  assert.match(n!.content, /this turn made no call that needs confirmation/, "中性英文的提醒（fix/reply-language）");
  const { isRewriteNudgeText } = await import("../server/engine/durable/run-state.ts");
  assert.ok(isRewriteNudgeText(n!.content), "重写后替换掉说了假卡片的那段回答");
  const { guardNotices, NOTICE_REWRITE } = await import("../shared/run-guard.ts");
  assert.deepEqual(guardNotices({ toolNudged: "phantomCard" }), [NOTICE_REWRITE]);
});
