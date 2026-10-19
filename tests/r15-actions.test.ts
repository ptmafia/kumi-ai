/**
 * 真实复测 r15（~/Downloads/kumi-research/2026-10-19-r15-修复后复测.md，原文 real-tests/r15/rec/）的修复：
 *   1. P0 pauseact2：「…还在投放的…准备暂停」——排名里是已暂停的 olqlfn… / oa3sbg…，模型按名字重新定位、换成同名在投的 oobm6u… / ow4jpp… 去暂停；
 *      确认卡上同名对象分不出。确认卡：不在刚才名单里、只是同名的标出来（按 _oid 比），同名的带区分说法（状态、预算……）。
 *   2. pause4：卡片说明（note）漏出「{{$ref:s2#/topTotal/value}}」——说明不在外露核对里。
 *   3. pause1 / 3 / 4：状态列显示原值 paused——引用到的单选属性显示选项名（按界面语言）；pause1 的「已暂停」文字格被认成另一行的名字、退回两次。
 * 纯函数部分直接测；确认卡走一遍真实链路（脚本化模型 + 假 Meta）。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";
import { publishDtcCore } from "./helpers/ontology-live.ts";
import { STANDARD_WRITE_ACTIONS } from "../shared/ontology/standard-actions.ts";

const { offListSameName } = await import("../server/ontology/action-listed.ts");
const { cardTexts, textLeaks } = await import("../server/engine/text-guard.ts");
const { rowLabelProblems } = await import("../shared/cards/card-text.ts");
const { selectValueLabels } = await import("../server/engine/cards/select-labels.ts");

// ---------------------------------------------------------------- 纯函数（r15 原文形状）

// pauseact2 的 compute_metric 结果（run_9a160a62…，s2）前 3 行
const PA2_RANK = {
  metric: { name: "platform_roas", title: "ROAS（平台口径）" },
  ranking: { order: "asc", limit: 10, of: 182 },
  rows: [
    { group: { campaign: { id: "olqlfn4yysryhh3aai5g4", title: "【zt】【销量-图文】【fiona】【boots】【商详】（日预算 150）" } }, value: 0.29, rank: 1 },
    { group: { campaign: { id: "oxagm4srzanxmy5lmpvhw", title: "【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】" } }, value: 0.29, rank: 2 },
    { group: { campaign: { id: "oa3sbgdpi3wtwn5lv6vs6", title: "【zt】【大组】（同名 · 第 3 个）" } }, value: 0.42, rank: 3 },
  ],
};

test("r15 P0：要动的对象不在刚才的名单里、只是同名（pauseact2 原文）→ 按 _oid 认出来，指向名单里那一行；在名单里的、不同名的不算", () => {
  const off = offListSameName(
    [PA2_RANK],
    [
      { oid: "oxagm4srzanxmy5lmpvhw", title: "【YJ】【销量-合创】【cecily】【flats】【eri__na_】【多落地页】" },
      { oid: "oobm6uuapjw7nxvdttaud", title: "【zt】【销量-图文】【fiona】【boots】【商详】" },
      { oid: "ow4jppstuasswsisy4mng", title: "【zt】【大组】" },
      { oid: "o5rse4khu4sufgwj3e3ea", title: "【zt】【销量-图文】【lexi】【sneakers】【多落地页】" },
    ],
  );
  assert.deepEqual([...off.keys()], ["oobm6uuapjw7nxvdttaud", "ow4jppstuasswsisy4mng"]);
  assert.deepEqual(off.get("oobm6uuapjw7nxvdttaud"), { oid: "olqlfn4yysryhh3aai5g4", title: "【zt】【销量-图文】【fiona】【boots】【商详】（日预算 150）" });
  assert.equal(off.get("ow4jppstuasswsisy4mng")!.oid, "oa3sbgdpi3wtwn5lv6vs6");
  assert.equal(offListSameName([], [{ oid: "ow4jppstuasswsisy4mng", title: "【zt】【大组】" }]).size, 0, "本会话没给过名单：不标");
});

test("r15 pause4：卡片说明（note）里漏出「{{$ref:s2#/topTotal/value}}」→ 外露核对认出来（以前只看标题、副标题和 data）", () => {
  const spec = {
    type: "table",
    title: "上周 ROAS 最差的 3 个广告活动",
    subtitle: "2026-10-12 至 2026-10-18",
    note: "这 3 个合计 ROAS {{$ref:s2#/topTotal/value}}、花费 US$598.55。排名只比了 107 个活动，另有 44 个广告活动有花费、没有转化价值，75 个这段时间没有花费，都没放进比较。平台状态为查活动时的实时状态。",
    data: { columns: [{ key: "name", label: "广告活动", type: "text" }], rows: [{ name: "【zt】【大组】" }] },
  };
  const leaks = textLeaks(cardTexts(spec), { question: "把上周 ROAS 最差的 3 个广告活动准备暂停，先给我确认", technical: false, answer: true });
  assert.ok(leaks.length > 0, JSON.stringify(leaks));
  assert.deepEqual(textLeaks(cardTexts({ ...spec, note: "这 3 个合计花费 US$598.55。" }), { question: "", technical: false, answer: true }), [], "正常的说明不误拦");
});

test("r15 pause1：状态文字格「已暂停」不当成另一行的名字（那一行的名字带服务端后缀「（已暂停 · 日预算 80）」）→ 不退回", () => {
  const s2 = {
    rows: [
      { group: { campaign: { id: "ouejqoej4srni6lpeq7vb", title: "【xn】【销量-图文】【fiona】【boots】【商详】（已暂停 · 日预算 80）" } }, value: 0, rank: 1 },
      { group: { campaign: { id: "okgwga2uaachkyezqoxrg", title: "【zt】【销量-图文】【lexi】【sneakers】【商详】（同名 · 第 7 个）" } }, value: 0, rank: 2 },
      { group: { campaign: { id: "oskplunrfxtw4zwq5mc4v", title: "【xn】【销量-图文】【silvie】【loafers】【秋冬合集LP】（同名 · 第 1 个）" } }, value: 0, rank: 3 },
    ],
  };
  const lookup = (id: string) => (id === "s2" ? { ok: true, value: s2 } : undefined);
  const row = (i: number) => ({ rank: { $ref: `s2#/rows/${i}/rank` }, name: { $ref: `s2#/rows/${i}/group/campaign/title` }, roas: { $ref: `s2#/rows/${i}/value` }, status: "已暂停" });
  const spec = { type: "table", data: { columns: [], rows: [row(0), row(1), row(2)] } };
  assert.deepEqual(rowLabelProblems(spec, lookup), []);
  // 名字真挂错了照样退回
  const wrong = { type: "table", data: { columns: [], rows: [{ name: "【zt】【销量-图文】【lexi】【sneakers】【商详】", roas: { $ref: "s2#/rows/0/value" } }] } };
  assert.equal(rowLabelProblems(wrong, lookup).length, 1);
});

test("r15 pause3：状态列引用 query_objects 行的 status（原值 paused）→ 显示选项名；英文界面用英文叫法；不是引用来的、不是单选的不动", () => {
  const s3 = { type: "campaign", rows: [{ name: "a", status: "paused", _oid: "o1" }, { name: "b", status: "active", _oid: "o2" }, { name: "c", status: "weird", _oid: "o3" }] };
  const lookup = (id: string) => (id === "s3" ? ({ stepId: id, label: "", ok: true, value: s3, text: "" } as any) : undefined);
  const rt = {
    types: new Map([["campaign", { name: "campaign", ontologyId: "core1", properties: [{ name: "status", type: "single_select", options: [{ value: "active", label: "投放中" }, { value: "paused", label: "已暂停" }] }, { name: "name", type: "text" }] }]]),
    core: { id: "core1", layer: "core", slug: "core", def: { types: [] }, labels: { langs: ["en"], at: 0, src: {}, items: { "option:campaign.status:paused": { en: ["Paused"] } } } },
    scenarios: [],
  } as any;
  const mk = () => ({
    spec: { type: "table", data: { rows: [0, 1, 2].map((i) => ({ status: { $ref: `s3#/rows/${i}/status` }, name: { $ref: `s3#/rows/${i}/name` } })).concat([{ status: "paused", name: "x" } as any]) } },
    card: { type: "table", data: { columns: [{ key: "status" }, { key: "name" }], rows: [{ status: "paused", name: "a" }, { status: "active", name: "b" }, { status: "weird", name: "c" }, { status: "paused", name: "x" }] } } as any,
  });
  let { spec, card } = mk();
  selectValueLabels(spec, card, lookup, rt, "zh");
  assert.deepEqual(card.data.rows.map((r: any) => r.status), ["已暂停", "投放中", "weird", "paused"]);
  ({ spec, card } = mk());
  selectValueLabels(spec, card, lookup, rt, "en");
  assert.deepEqual(card.data.rows.slice(0, 2).map((r: any) => r.status), ["Paused", "投放中"], "有英文叫法的用英文，没有的退回本体里的选项名");
  // 整行 $ref + map
  const card2 = { type: "table", data: { columns: [{ key: "st" }], rows: [{ st: "paused" }, { st: "active" }] } } as any;
  selectValueLabels({ type: "table", data: { rows: { $ref: "s3#/rows", map: { st: "/status" } } } }, card2, lookup, rt, "zh");
  assert.deepEqual(card2.data.rows.map((r: any) => r.st), ["已暂停", "投放中"]);
});

// ---------------------------------------------------------------- 确认卡（真实链路）

await setupTestDb("r15-actions");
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
const { Memberships } = await import("../server/db/entities.ts");
const { addResource } = await import("../server/store.ts");
const { adActions } = await import("../server/ontology/packs/ads.ts");
const { txOf } = await import("../server/ontology/packs/build.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { invalidateLiveCache } = await import("../server/ontology/live-cache.ts");
type Ctx = import("../server/store.ts").Context;

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" });
const owner: Ctx = { workspaceId: ws, userId: ownerRow.userId, role: "owner" };
const defs = fake.integrations();
const writes = STANDARD_WRITE_ACTIONS.filter((a) => a.platform === "meta").map((a) => ({ name: a.name, title: a.name, description: "", method: a.method, path: a.path, input: a.input, effect: "write" }));
await addResource(owner, "integration", defs.meta.name, { ...defs.meta.data, actions: [...(defs.meta.data.actions as unknown[]), ...writes] }, defs.meta.secret);
for (const p of ["shopify", "ga4", "google_ads"] as const) await addResource(owner, "integration", defs[p].name, defs[p].data, defs[p].secret);
await publishDtcCore(owner, (def) => {
  const campaign = def.types.find((x) => x.name === "campaign")!;
  campaign.properties.push({ name: "account_id", title: "所属账户编号", type: "identifier" }, { name: "daily_budget", title: "日预算", type: "currency" });
  // 与线上的广告包一样：状态是单选、选项有显示名（server/ontology/packs/ads.ts statusOptions）
  Object.assign(campaign.properties.find((x) => x.name === "status")!, { type: "single_select", options: [{ value: "active", label: "投放中" }, { value: "paused", label: "已暂停" }, { value: "archived", label: "已归档" }] });
  const [meta] = campaign.sources!;
  meta.input.fields = "id,account_id,name,status,daily_budget";
  Object.assign(meta.map, { account_id: "/account_id", daily_budget: { path: "/daily_budget", scale: 0.01 } });
  def.actions = adActions(txOf("zh"), "meta");
});

// r15 的形状：两个同名「【zt】【大组】」——排名里那个已暂停（ROAS 最差），另一个在投；再加一个不同名的在投活动
const PAUSED_BIG = "120247675896560009";
const ACTIVE_BIG = "120247732754100009";
const OTHER = "120247589420090009";
const acct = FAKE_IDS.metaAccount.slice(4);
fake.meta.campaigns.splice(0, Infinity, { id: PAUSED_BIG, name: "【zt】【大组】", status: "PAUSED", account_id: acct, daily_budget: "8000" }, { id: ACTIVE_BIG, name: "【zt】【大组】", status: "ACTIVE", account_id: acct, daily_budget: "12000" }, { id: OTHER, name: "【YJ】【销量-合创】【cecily】", status: "ACTIVE", account_id: acct, daily_budget: "5000" });
fake.meta.insights.splice(0, Infinity);
for (const d of ["2026-11-02", "2026-11-03"]) {
  fake.meta.insights.push({ campaign_id: PAUSED_BIG, campaign_name: "【zt】【大组】", date_start: d, spend: "100", account_currency: "USD", action_values: [{ action_type: "purchase", value: "30" }] });
  fake.meta.insights.push({ campaign_id: ACTIVE_BIG, campaign_name: "【zt】【大组】", date_start: d, spend: "100", account_currency: "USD", action_values: [{ action_type: "purchase", value: "900" }] });
  fake.meta.insights.push({ campaign_id: OTHER, campaign_name: "【YJ】【销量-合创】【cecily】", date_start: d, spend: "100", account_currency: "USD", action_values: [{ action_type: "purchase", value: "50" }] });
}
const oid = (id: string) => objectId(ws, "campaign", `meta|${id}`);

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-r15", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
const kumiTurn = (i: ScriptInput) => /你是 Kumi/.test(i.system);
const posts = () => fake.callsOf("meta").filter((c) => c.method === "POST");

async function ask(input: string, script: (i: ScriptInput) => any) {
  const seen: ScriptInput[] = [];
  model.setScript("kumi-r15", (i) => {
    if (!kumiTurn(i)) return { text: "标题" };
    seen.push(i);
    return script(i);
  });
  invalidateLiveCache(ws);
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { seen, sid, runId: r.body.runId as string };
}

const RANK = { id: "c_rank", name: "compute_metric", args: { metric: "platform_roas", period: { from: "2026-11-02", to: "2026-11-03" }, groupBy: ["campaign"], order: "asc", limit: 2 } };

test("r15 P0（pauseact2 的链路）：排名后按名字换成同名在投的那个去暂停 → 确认卡标「不在刚才的名单里」、提醒写明名单里的是哪个，两边带区分说法；在名单里的照常；拒绝后平台不改", async () => {
  fake.reset();
  const { seen, runId } = await ask("把上周 ROAS 最差的 2 个还在投放的广告活动准备暂停，先给我确认", (i) => {
    if (i.toolResults.length === 0) return { calls: [RANK] };
    if (i.toolResults.length === 1) return { calls: [{ id: "c_p", name: "onto_pause_campaign", args: { objects: [oid(ACTIVE_BIG), oid(OTHER)] } }] };
    return { text: "没有暂停。" };
  });
  const w = await app.waitRun(runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w.status, "awaiting_approval", JSON.stringify(w).slice(0, 1500));
  // 排名里确实是已暂停的那个和 OTHER
  const rank = JSON.parse(seen[1].toolResults[0].content.slice(seen[1].toolResults[0].content.indexOf("{")));
  assert.deepEqual(rank.rows.map((r: any) => r.group.campaign.id), [oid(PAUSED_BIG), oid(OTHER)], JSON.stringify(rank.rows));
  const oa = w.actions[0].preview.data.ontologyAction;
  const big = oa.batch.objects.find((x: any) => x.oid === oid(ACTIVE_BIG));
  const other = oa.batch.objects.find((x: any) => x.oid === oid(OTHER));
  assert.equal(big.offList, true, JSON.stringify(oa.batch));
  assert.equal(big.distinct, "投放中", "同名的带区分说法（名单里那个是已暂停）");
  assert.equal(other.offList, undefined, "在名单里的不标");
  assert.equal(oa.warnings.length, 1, JSON.stringify(oa.warnings));
  assert.equal(oa.warnings[0].params.title, "【zt】【大组】");
  assert.match(String(oa.warnings[0].params.listed), /^【zt】【大组】/);
  assert.equal(oa.warnings[0].params.tail, "投放中");
  const d = await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false });
  assert.equal(d.status, 200, d.text);
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal(posts().length, 0);
});

test("r15 P0：单个对象（object）也一样——换成同名的另一个时确认卡上有提醒；用的就是名单里的那个时没有", async () => {
  fake.reset();
  const first = await ask("把上周 ROAS 最差的还在投放的那个暂停", (i) => {
    if (i.toolResults.length === 0) return { calls: [RANK] };
    if (i.toolResults.length === 1) return { calls: [{ id: "c_p1", name: "onto_pause_campaign", args: { object: oid(ACTIVE_BIG) } }] };
    return { text: "没有暂停。" };
  });
  const w = await app.waitRun(first.runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w.status, "awaiting_approval", JSON.stringify(w).slice(0, 1500));
  const warns = w.actions[0].preview.data.ontologyAction.warnings;
  assert.ok(warns.some((x: any) => /不是刚才名单里的那个/.test(x.message) && x.params.tail === "投放中"), JSON.stringify(warns));
  await app.request(`/actions/${w.actions[0].id}/decision`, "POST", { approved: false });
  assert.equal((await app.waitRun(first.runId)).status, "completed");

  const second = await ask("把上周 ROAS 第二差的暂停", (i) => {
    if (i.toolResults.length === 0) return { calls: [RANK] };
    if (i.toolResults.length === 1) return { calls: [{ id: "c_p2", name: "onto_pause_campaign", args: { object: oid(OTHER) } }] };
    return { text: "没有暂停。" };
  });
  const w2 = await app.waitRun(second.runId, (r) => r.status === "awaiting_approval" || r.status !== "running");
  assert.equal(w2.status, "awaiting_approval");
  assert.ok(!w2.actions[0].preview.data.ontologyAction.warnings.some((x: any) => /不是刚才名单里的那个/.test(x.message)));
  await app.request(`/actions/${w2.actions[0].id}/decision`, "POST", { approved: false });
  assert.equal((await app.waitRun(second.runId)).status, "completed");
  assert.equal(posts().length, 0);
});

test("r15 pause3（真实链路）：卡片状态列引用 query_objects 的 status → 卡上显示「已暂停」不是 paused", async () => {
  fake.reset();
  const { sid, runId } = await ask("这两个现在什么状态", (i) => {
    if (i.toolResults.length === 0) return { calls: [{ id: "c_q", name: "query_objects", args: { type: "campaign", where: { _oid: { in: [oid(PAUSED_BIG), oid(OTHER)] } }, select: ["name", "status"] } }] };
    if (i.toolResults.length === 1) {
      const step = /\[step:([^\]]+)\]/.exec(i.toolResults[0].content)![1];
      const rows = JSON.parse(i.toolResults[0].content.slice(i.toolResults[0].content.indexOf("{"))).rows as any[];
      return {
        calls: [
          {
            id: "c_card",
            name: "show_card",
            args: { type: "table", title: "两个广告活动的状态", sources: [{ stepId: step }], data: { columns: [{ key: "name", label: "广告活动", type: "text" }, { key: "status", label: "平台状态", type: "text" }], rows: rows.map((_, k) => ({ name: { $ref: `${step}#/rows/${k}/name` }, status: { $ref: `${step}#/rows/${k}/status` } })) } },
          },
        ],
      };
    }
    return { text: "好" };
  });
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const detail = (await app.request(`/sessions/${sid}`)).body;
  const card = detail.messages.find((m: any) => m.role === "toolResult" && m.data?.toolName === "show_card");
  assert.ok(card?.data?.details?.card, JSON.stringify(detail.messages.map((m: any) => m.data?.content)).slice(0, 2000));
  assert.deepEqual(card.data.details.card.data.rows.map((r: any) => r.status).sort(), ["已暂停", "投放中"].sort());
});
