// Agent 绑定本体（计划 M1-7，设计 §4）：脚本化模型端到端。
// - 绑定「大促复盘」场景的 Agent 回答「双 11 各渠道 ROAS」：resolve_entity → compute_metric → show_card，卡片数字核对通过，来源写口径；
// - 系统提示词里有 <ontology> 一节（只有场景引用的公共类型）；运行中发布新版本，本次运行仍用开始时的版本；
// - 暂不可算 / 集成缺失时，工具结果写明怎么如实告诉用户、下一步；
// - 没绑定、绑定的本体没发布、运行者看不到绑定的本体：没有本体工具，提示词里也没有摘要；
// - 保存 Agent：ontology 字段校验（看不到的不能新绑，"core" 换成公共本体 id）。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-agent-tools");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Assets } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { saveDraft, getOntology, createScenario } = await import("../server/ontology/defs.ts");
const { publish } = await import("../server/ontology/publish.ts");
const { dtcCore } = await import("./helpers/ontology-live.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const ctx = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
const integrations = await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const promoId = await publishPromo(ctx);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000 });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
for (const m of META_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("meta", metaCampaignId(m)));
for (const g of GOOGLE_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("google_ads", googleCampaignId(g)));
const NOV = { from: "2026-11-01", to: "2026-11-11" };

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "onto-model", contextWindow: 32000, maxRetries: 0 }, "k");
const agentOf = (name: string, ontology?: { ids: string[]; actions: string[] }) =>
  created("agent", name, { prompt: "你是投放分析助手", providerId: provider.id, model: "onto-model", memoryEnabled: false, status: "draft", ...(ontology ? { ontology } : {}) });

let script: (i: ScriptInput) => any = () => ({ text: "好的" });
model.setScript("onto-model", (i) => script(i));

async function run(agentId: string, input: string, as?: { cookie: string }) {
  const s = await app.request("/sessions", "POST", { agentId }, as);
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, as);
  assert.equal(r.status, 201, r.text);
  let done: any;
  if (!as) done = await app.waitRun(r.body.runId);
  else
    for (let n = 0; n < 600; n++) {
      done = (await app.request("/runs/" + r.body.runId, "GET", undefined, as)).body;
      if (!["running", "awaiting_approval"].includes(done.status)) break;
      await new Promise((res) => setTimeout(res, 20));
    }
  const detail = await app.request(`/sessions/${s.body.id}`, "GET", undefined, as);
  return { run: done, messages: detail.body.messages as any[] };
}
const resultOf = (messages: any[], callId: string) => messages.find((m) => m.role === "toolResult" && m.data.toolCallId === callId)?.data;
const textOf = (data: any) => (data?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
/** 工具结果里去掉 [step:…] 标记后的 JSON */
const jsonOf = (content: string) => JSON.parse(content.replace(/^\[step:[^\]]+\]\s*/, ""));
const ONTO_TOOLS = ["compute_metric", "describe_ontology", "query_objects", "resolve_entity"];

test("保存 Agent：「core」换成公共本体 id；不存在的本体 404；最多 5 个", async () => {
  const a = await agentOf("公共本体分析", { ids: ["core"], actions: [] });
  assert.deepEqual(a.data.ontology, { ids: [coreId], actions: [] });
  const bad = await app.request("/resources", "POST", { kind: "agent", name: "x", data: { prompt: "x", ontology: { ids: ["ontology_nope"], actions: [] } } });
  assert.equal(bad.status, 404, bad.text);
  const many = await app.request("/resources", "POST", { kind: "agent", name: "y", data: { prompt: "x", ontology: { ids: ["a", "b", "c", "d", "e", "f"], actions: [] } } });
  assert.equal(many.status, 400, many.text);
  // 没写 ontology 的 Agent 存成空绑定
  const plain = await agentOf("没绑定");
  assert.deepEqual(plain.data.ontology, { ids: [], actions: [] });
});

test("双 11 各渠道 ROAS：resolve_entity → compute_metric → show_card，数字核对通过，来源写口径；提示词有 <ontology>；运行中发布新版本不影响本次", async () => {
  const agent = await agentOf("大促复盘助手", { ids: [promoId], actions: [] });
  let seenTools: string[] = [];
  let system = "";
  let republished: Promise<unknown> | null = null;
  let d11Oid = "";
  script = (i) => {
    if (!i.toolResults.length) {
      seenTools = i.tools;
      system = i.system;
      return { calls: [{ id: "call_r", name: "resolve_entity", args: { text: "双 11", type: "marketing_initiative" } }] };
    }
    if (i.toolResults.length === 1) {
      const r = jsonOf(i.toolResults[0].content);
      d11Oid = r.candidates[0]._oid;
      // 运行中改公共本体并发布 v2：这次运行仍用 v1
      republished ??= (async () => {
        const def = dtcCore();
        def.metrics = def.metrics.map((m: any) => (m.name === "platform_roas" ? { ...m, description: "改过的口径说明" } : m));
        const cur = await getOntology(ctx, "core");
        await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
        await publish(ctx, "core");
      })();
      return { calls: [{ id: "call_m", name: "compute_metric", args: { metric: "platform_roas", groupBy: ["platform"], filters: { marketing_initiative: d11Oid }, periodKind: "calendar", period: NOV } }], delayMs: 300 };
    }
    if (i.toolResults.length === 2)
      return {
        calls: [
          {
            id: "call_c",
            name: "show_card",
            args: {
              type: "kpi",
              title: "双 11 各渠道 ROAS（平台口径）",
              data: {
                items: [
                  { label: "Google Ads ROAS", value: { $ref: "call_m#/rows/0/value" } },
                  { label: "Meta ROAS", value: { $ref: "call_m#/rows/1/value" } },
                  { label: "合计 ROAS", value: { $ref: "call_m#/total/value" } },
                ],
              },
            },
          },
        ],
      };
    return { text: "Meta 的平台口径 ROAS 是 3，Google Ads 是 2（平台口径 v1）。" };
  };
  const { run: done, messages } = await run(agent.id, "双 11 各渠道 ROAS");
  assert.equal(done.status, "completed", done.error);
  await republished;
  for (const n of ONTO_TOOLS) assert.ok(seenTools.includes(n), `有 ${n}`);
  assert.ok(!seenTools.some((n) => n.startsWith("onto_")), "没选动作就没有动作工具");
  // 摘要：场景与它引用的公共类型；放在运行约束之后、技能目录之前
  assert.match(system, /<ontology core="v1" scenarios="promo@1">/);
  assert.ok(system.indexOf("## 运行约束") < system.indexOf("<ontology"));
  assert.match(system, /`marketing_initiative`/);
  assert.doesNotMatch(system, /`session_daily`/);

  const resolved = jsonOf(textOf(resultOf(messages, "call_r")));
  assert.equal(resolved.candidates.length, 1);
  assert.equal(resolved.candidates[0]._oid, d11._oid);
  assert.equal(resolved.coverage, "full");
  assert.match(resolved.note, /is the one: use its _oid directly/);

  const m = jsonOf(textOf(resultOf(messages, "call_m")));
  assert.deepEqual(m.ontology, { id: coreId, v: 1 }, "运行开始时固定的版本");
  assert.equal(m.metric.version, 1);
  assert.equal(m.metric.summary, "平台自报的转化价值 ÷ 花费；同一平台同一条记录里的两个数相除，多个平台的记录合并后再算");
  assert.equal(m.source, "ROAS（平台口径） · 实时 · 含 Meta、Google Ads");
  assert.deepEqual(m.rows.map((r: any) => [r.group.platform, r.value]), [["google_ads", 2], ["meta", 3]]);
  // 口径、来源在卡片上，不再要求正文复述（乔布斯评审 P0-3）
  assert.ok(!m.answerNotes.some((x: string) => /回答里写明口径/.test(x)), JSON.stringify(m.answerNotes));
  assert.equal((await getOntology(ctx, "core")).data.v, 2, "公共本体已经是 v2");

  const card = resultOf(messages, "call_c");
  assert.equal(card.isError, false, textOf(card));
  assert.equal(card.details.verification.status, "verified");
  assert.deepEqual(card.details.card.data.items.map((x: any) => x.value), [2, 3, m.total.value]);
  assert.deepEqual(card.details.card.sources.map((x: any) => ({ stepId: x.stepId, label: x.label })), [{ stepId: "call_m", label: "ROAS（平台口径） · 实时 · 含 Meta、Google Ads" }]);
  assert.equal(card.details.card.sources[0].metric.name, "platform_roas", "出处带结构化口径（M1-8）");
});

test("暂不可算：自有口径 ROAS 返回原因与可改用的平台口径；describe_ontology 给完整口径", async () => {
  const agent = await agentOf("公共本体助手", { ids: [coreId], actions: [] });
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_u", name: "compute_metric", args: { metric: "roas", periodKind: "calendar", period: NOV } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "call_d", name: "describe_ontology", args: { metric: "roas" } }] };
    if (i.toolResults.length === 2) return { calls: [{ id: "call_t", name: "describe_ontology", args: { type: "campaign" } }] };
    return { text: "自有口径 ROAS 现在算不了。" };
  };
  const { messages } = await run(agent.id, "双 11 ROAS 多少");
  const u = resultOf(messages, "call_u");
  assert.equal(u.isError, true);
  // 订单上没有活动参数：同步也归不了因（S 按需同步），如实说原因，可以改用对照口径
  assert.match(textOf(u), /「ROAS」暂不可算：找不到把订单归到广告活动的办法（订单上要有活动参数，花费要能对到广告活动）。如实告诉用户这个指标现在算不了和原因，不要用别的数字冒充它；可以改用「ROAS（平台口径）」（platform_roas）算/);
  const d = jsonOf(textOf(resultOf(messages, "call_d")));
  assert.equal(d.metric.name, "roas");
  assert.equal(d.metric.available, false);
  assert.equal(d.metric.perspectiveLabel, "自有口径");
  // 工具结果带标题（走查 8：Agent 回答里出现 publish_date）：度量作用于的类型、属性、按哪个时间归属都有标题
  const spend = d.measures.find((m: any) => m.name === "spend");
  assert.equal(spend.onTitle, "每日广告花费");
  assert.ok(spend.propertyTitle && spend.propertyTitle !== "spend", JSON.stringify(spend));
  assert.ok(spend.timeTitle && spend.timeTitle !== "date" , JSON.stringify(spend));
  assert.deepEqual(d.metric.dimensionTitles, { date: "日期" });
  const t = jsonOf(textOf(resultOf(messages, "call_t")));
  assert.equal(t.type.name, "campaign");
  assert.equal(t.type.mode, "live");
  assert.ok(t.links.some((l: any) => l.name === "initiative_campaigns"));
  assert.deepEqual(t.type.sources, ["Meta", "Google Ads"]);
});

test("query_objects：团队维护的类型带出相连的广告活动；实时类型查来源；select 只留需要的属性", async () => {
  const agent = await agentOf("查询助手", { ids: [coreId], actions: [] });
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_q1", name: "query_objects", args: { type: "marketing_initiative", include: [{ link: "initiative_campaigns", limit: 3 }] } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "call_q2", name: "query_objects", args: { type: "campaign", where: { platform: "google_ads" }, select: ["name"] } }] };
    return { text: "好" };
  };
  const { messages } = await run(agent.id, "列一下营销活动");
  const q1 = jsonOf(textOf(resultOf(messages, "call_q1")));
  assert.equal(q1.mode, "stored");
  assert.equal(q1.total, 1);
  assert.equal(q1.rows[0].name, "双 11 大促");
  assert.equal(q1.rows[0].initiative_campaigns.length, 3);
  assert.ok(q1.rows[0].initiative_campaigns.every((c: any) => c._oid && c.name));
  const q2 = jsonOf(textOf(resultOf(messages, "call_q2")));
  assert.equal(q2.mode, "live");
  assert.deepEqual(q2.sources, ["Google Ads"]);
  assert.equal(q2.rows.length, GOOGLE_PROMO.length);
  assert.deepEqual(Object.keys(q2.rows[0]).sort(), ["_oid", "name"]);
});

test("没绑定、绑定的场景没发布：没有本体工具，提示词里也没有摘要", async () => {
  const plain = await agentOf("普通助手");
  const draft = await createScenario(ctx, { name: "还没发布", slug: "unpub", uses: ["campaign"] });
  const unpub = await agentOf("草稿场景助手", { ids: [draft.id], actions: [] });
  for (const a of [plain, unpub]) {
    let tools: string[] = [];
    let system = "";
    script = (i) => {
      tools = i.tools;
      system = i.system;
      return { text: "好" };
    };
    const { run: done } = await run(a.id, "看看");
    assert.equal(done.status, "completed", done.error);
    assert.ok(!tools.some((n) => ONTO_TOOLS.includes(n)), `${a.name}：${tools.join(",")}`);
    assert.doesNotMatch(system, /<ontology/);
  }
});

test("运行者看不到绑定的场景：不编进工具、不写进摘要（运行内部的 trusted 不能绕过）", async () => {
  const agent = await agentOf("私有场景助手", { ids: [promoId], actions: [] });
  const pub = await app.request(`/agents/${agent.id}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const member = await app.addMember("member");
  // 场景改成只有所有者能看
  await repo(Assets).update({ id: promoId }, { visibility: "private" });
  try {
    let tools: string[] = [];
    let system = "";
    script = (i) => {
      tools = i.tools;
      system = i.system;
      return { text: "好" };
    };
    const { run: done } = await run(agent.id, "双 11 ROAS", member);
    assert.equal(done.status, "completed", done.error);
    assert.ok(!tools.some((n) => ONTO_TOOLS.includes(n)), tools.join(","));
    assert.doesNotMatch(system, /<ontology/);
    // 所有者照常有
    script = (i) => {
      tools = i.tools;
      return { text: "好" };
    };
    await run(agent.id, "双 11 ROAS");
    assert.ok(tools.includes("compute_metric"));
  } finally {
    await repo(Assets).update({ id: promoId }, { visibility: "workspace" });
  }
});

test("相关提醒（P1 E3）：compute_metric / query_objects 结果按用到的指标、类型与触发词带 notes；没有就不带", async () => {
  const def = dtcCore();
  def.guidance = [
    ...def.guidance,
    { name: "refund_note", metric: "platform_roas", text: "平台 ROAS 不扣退款，问到退款时说明", triggers: ["退款", "refund"] },
    { name: "jp_note", on: "campaign", text: "日本账户的花费是 JPY", triggers: ["日本"] },
  ];
  def.constraints = [...def.constraints, { name: "meta_naming", on: "campaign", check: "name != null", severity: "warn", message: "Meta 的广告活动名带日期前缀", description: "按名字分组前先去掉前缀", triggers: ["Meta"] }];
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  const agent = await agentOf("提醒助手", { ids: [coreId], actions: [] });
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_m", name: "compute_metric", args: { metric: "platform_roas", periodKind: "calendar", period: NOV } }] };
    if (i.toolResults.length === 1) return { calls: [{ id: "call_q", name: "query_objects", args: { type: "campaign", where: { platform: "meta" }, select: ["name"] } }] };
    if (i.toolResults.length === 2) return { calls: [{ id: "call_i", name: "query_objects", args: { type: "marketing_initiative" } }] };
    return { text: "好" };
  };
  const { messages, run: done } = await run(agent.id, "双 11 的 ROAS 扣了退款吗");
  assert.equal(done.status, "completed", done.error);
  const m = jsonOf(textOf(resultOf(messages, "call_m")));
  assert.deepEqual(m.notes, [
    { name: "refund_note", text: "平台 ROAS 不扣退款，问到退款时说明" },
    { name: "platform_roas_note", text: "平台口径的 ROAS 是各平台自报的转化价值除以花费，不同平台的归因窗口不同，只做参考。" },
  ]);
  // 筛选值「meta」命中验证规则的触发词；用户没提「日本」，jp_note 不给
  const q = jsonOf(textOf(resultOf(messages, "call_q")));
  assert.deepEqual(q.notes, [{ name: "meta_naming", text: "Meta 的广告活动名带日期前缀（按名字分组前先去掉前缀）" }]);
  const qi = jsonOf(textOf(resultOf(messages, "call_i")));
  assert.equal(qi.notes, undefined, "没有相关提醒时不带 notes");
});

test("分群（P1 N1）：resolve_entity 命中分群 → query_objects { segment } 只列分群里的对象 → compute_metric { filters: { segment } } 出处带分群版本；提示词里有「分群」一节", async () => {
  const def = dtcCore();
  def.segments = [{ name: "ungrouped", title: "未归组的活动", synonyms: ["散兵活动"], on: "campaign", where: "!exists(link.initiative_campaigns)" }];
  const cur = await getOntology(ctx, "core");
  await saveDraft(ctx, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(ctx, "core");
  const v = (await getOntology(ctx, "core")).data.v;
  const agent = await agentOf("分群助手", { ids: [coreId], actions: [] });
  let system = "";
  script = (i) => {
    if (!i.toolResults.length) {
      system = i.system;
      return { calls: [{ id: "call_r", name: "resolve_entity", args: { text: "未归组的活动" } }] };
    }
    if (i.toolResults.length === 1) return { calls: [{ id: "call_q", name: "query_objects", args: { type: "campaign", segment: "ungrouped", select: ["name"] } }] };
    if (i.toolResults.length === 2) return { calls: [{ id: "call_m", name: "compute_metric", args: { metric: "spend", periodKind: "calendar", period: NOV, filters: { segment: "ungrouped" } } }] };
    return { text: "好" };
  };
  const { messages, run: done } = await run(agent.id, "未归组的活动花了多少");
  assert.equal(done.status, "completed", done.error);
  assert.match(system, /## 分群\n- 未归组的活动 `ungrouped`：还没归到任何营销活动的广告活动/);
  const r = jsonOf(textOf(resultOf(messages, "call_r")));
  assert.equal(r.candidates[0]._oid, "segment:ungrouped");
  assert.equal(r.candidates[0].matchedBy, "segment");
  const q = jsonOf(textOf(resultOf(messages, "call_q")));
  assert.deepEqual(q.rows.map((x: any) => x.name), ["日常拉新"]);
  assert.deepEqual(q.segment, { name: "ungrouped", title: "未归组的活动", v, count: 1, truncated: false });
  const m = jsonOf(textOf(resultOf(messages, "call_m")));
  assert.equal(m.total.value, 11000, "m9 每天 1000、11 天");
  assert.deepEqual(m.provenance.segment, { name: "ungrouped", title: "未归组的活动", v });
  // 来源行写分群名，版本在 provenance 里（乔布斯评审 P2-3）
  assert.match(m.source, /分群：未归组的活动 · /);
});


test("集成缺失：结果写明如实告诉用户，下一步用集成构建接入", async () => {
  const agent = await agentOf("订单助手", { ids: [coreId], actions: [] });
  // 删掉 Shopify 集成（彻底删除），订单类型的来源就没了
  await repo(Assets).delete({ id: integrations.shopify });
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_o", name: "query_objects", args: { type: "order", period: NOV } }] };
    return { text: "Shopify 还没接入。" };
  };
  const { messages } = await run(agent.id, "双 11 的订单");
  const o = resultOf(messages, "call_o");
  assert.equal(o.isError, true);
  assert.match(textOf(o), /告诉用户这份数据的来源还没有接入，现在查不了。下一步：请用户让 Kumi 接入「Shopify」/);
  // 界面读结构化的下一步（不匹配句子）：失败结果末尾一行 [next] [...]
  const { nextsInResult } = await import("../shared/ontology/step-next.ts");
  assert.deepEqual(nextsInResult(textOf(o)), [{ kind: "build_integration", integration: "shopify", platform: "shopify" }]);
});

test("resolve_entity：说的是场景本体自己的名字（「双 11」之于「双 11 投放」）不当成找不到的对象，不叫模型去问用户（门槛 A03）", async () => {
  const { resolveResult } = await import("../server/ontology/tools.ts");
  const prt = await loadRuntime(ctx, { ids: [promoId] });
  const hit = (await resolveResult(ctx, prt, { text: "大促复盘" })).out as any;
  assert.equal(hit.coverage, "none");
  assert.equal(hit.scenario?.title, "大促复盘", JSON.stringify(hit));
  assert.match(hit.note, /scenario ontology "大促复盘" itself[\s\S]*no need to look for an object or ask the user/);
  assert.doesNotMatch(hit.note, /ask_user/);
  // 真没找到的叫法照旧
  const miss = (await resolveResult(ctx, prt, { text: "光棍节" })).out as any;
  assert.equal(miss.scenario, undefined);
  assert.match(miss.note, /没有找到/);
});
