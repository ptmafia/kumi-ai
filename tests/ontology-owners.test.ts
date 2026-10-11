// 负责人（P1 计划 N2，设计 §2.2）：取值顺序五档（手动指定 → 属性 → 沿关系继承 → 规则 → 没有）；继承只走一跳；
// 规则按顺序取第一个；手动指定覆盖一切；类型从实时改成落盘后 _oid 不变照样对得上；改负责人的权限（成员只能改自己负责的、
// 认领没人负责的）；owner == me() 在 SQL（人工维护）与内存（实时）里结果一致；where { owner: "me" }；scopeFilter 被每个读入口调用；
// 离开的成员显示「（已离开）」；负责人规则的预览与确认（写名字也行，只追加 = 确认即生效）。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, seedUser, insertRow } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { OntologyDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-owners");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
after(async () => {
  app.closeAllConnections();
  app.close();
  await fake.close();
  await teardownTestDb();
});
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, OntoOwners, Audit } = await import("../server/db/entities.ts");
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { loadInstanceRuntime } = await import("../server/ontology/catalog.ts");
const { insertObject, queryObjects, countObjects, aggregateObjects } = await import("../server/ontology/objects.ts");
const { fetchLive } = await import("../server/ontology/live.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { ownerOf, ownersWithSource, setOwner, previewOwnerRule, confirmOwnerRule, memberNames, onMemberRemoved, registerMemberRemoved } = await import("../server/ontology/owners.ts");
const { scopeHook } = await import("../server/ontology/scope.ts");
const { segmentMembers } = await import("../server/ontology/segments.ts");
const { computeMetric } = await import("../server/ontology/metrics.ts");
const { queryObjectsTool } = await import("../server/ontology/tools.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { ApiError, sha } = await import("../server/store.ts");

const ws = "ws_onto_owners";
const { ctx, userId: OWN } = await seedWorkspace({ workspaceId: ws, userId: "u_own", name: "Owners" });
for (const [id, role] of [["u_yuki", "editor"], ["u_mem", "member"], ["u_mem2", "member"], ["u_view", "viewer"], ["u_gone", "member"]] as const) {
  await seedUser(id);
  await repo(Memberships).insert({ workspaceId: ws, userId: id, role });
}
const as = (userId: string, role: "owner" | "editor" | "member" | "viewer") => ({ workspaceId: ws, userId, role });
await addFakeIntegrations(ctx, fake);
const withOwners = (d: OntologyDef) => {
  const ini = d.types.find((t) => t.name === "marketing_initiative")!;
  ini.properties.push({ name: "owner", title: "负责人", type: "user", description: "谁负责这次营销活动" });
  ini.owner = { property: "owner" };
  // 广告活动：跟着所属营销活动；没归组的按名称规则（两条都命中「日常拉新」时取第一条）
  d.types.find((t) => t.name === "campaign")!.owner = {
    from: "link.initiative_campaigns.owner",
    rules: [
      { match: { property: "name", prefix: "日常" }, user: "u_mem" },
      { match: { property: "name", prefix: "日常拉" }, user: "u_view" },
    ],
  };
  // 每日花费：跟着广告活动（只走一跳：广告活动自己的继承不再往下传）
  d.types.find((t) => t.name === "ad_spend_daily")!.owner = { from: "link.spend_campaign.owner" };
  d.segments = [
    { name: "my_initiatives", title: "我负责的营销活动", on: "marketing_initiative", where: "owner == me()" },
    { name: "my_campaigns", title: "我负责的广告活动", on: "campaign", where: "owner == me()" },
    { name: "orphan_initiatives", title: "没人负责的营销活动", on: "marketing_initiative", where: "owner == null" },
  ];
};
const coreId = await publishDtcCore(ctx, withOwners);
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", budget: 5000 });
const { object: x12 } = await insertObject(ctx, rt, "marketing_initiative", { code: "x12", name: "双 12", start_date: "2026-12-01", owner: "u_mem" });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
const meta = (m: string) => campaignOid("meta", metaCampaignId(m));
const google = (g: string) => campaignOid("google_ads", googleCampaignId(g));
for (const m of META_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, meta(m));
for (const g of GOOGLE_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, google(g));
const NOV = { from: "2026-11-01", to: "2026-11-11" };
const campaigns = async (c = ctx) => (await fetchLive(c, rt, "campaign", { limit: 1000 })).rows;

test("建营销活动时负责人默认是建它的人；给了就用给的", () => {
  assert.equal(d11.owner, OWN);
  assert.equal(x12.owner, "u_mem");
});

test("取值顺序：手动指定 → 属性 → 跟着所属营销活动 → 规则（第一条命中的）→ 没有", async () => {
  const rows = await campaigns();
  const info = await ownersWithSource(ctx, rt, "campaign", rows);
  assert.deepEqual(info.get(meta("m1")), { userId: OWN, via: "from" });
  assert.deepEqual(info.get(google("g3")), { userId: OWN, via: "from" });
  // 「日常拉新」没归组：两条规则都命中，取第一条
  assert.deepEqual(info.get(meta("m9")), { userId: "u_mem", via: "rule", rule: 0 });
  const ini = await ownerOf(ctx, rt, "marketing_initiative", [d11, x12, { _oid: "o_none" }]);
  assert.deepEqual([...ini.values()], [OWN, "u_mem", null]);
  // 手动指定覆盖一切（继承、规则都让位）
  await setOwner(ctx, { type: "campaign", objectId: meta("m1"), userId: "u_yuki" });
  await setOwner(ctx, { type: "campaign", objectId: meta("m9"), userId: "u_yuki" });
  const again = await ownersWithSource(ctx, rt, "campaign", await campaigns());
  assert.deepEqual(again.get(meta("m1")), { userId: "u_yuki", via: "manual" });
  assert.deepEqual(again.get(meta("m9")), { userId: "u_yuki", via: "manual" });
  // 去掉手动指定：回到按继承 / 规则算
  await setOwner(ctx, { type: "campaign", objectId: meta("m9"), userId: null });
  assert.equal((await ownerOf(ctx, rt, "campaign", await campaigns())).get(meta("m9")), "u_mem");
});

test("继承只走一跳：每日花费跟着广告活动自己的负责人（手动指定、规则），不再跟到营销活动", async () => {
  const spend = (await fetchLive(ctx, rt, "ad_spend_daily", { range: NOV, limit: 1000 })).rows;
  const owners = await ownerOf(ctx, rt, "ad_spend_daily", spend);
  const of = (cid: string) => [...new Set(spend.filter((r) => r.campaign_id === cid).map((r) => owners.get(r._oid)))];
  assert.deepEqual(of(metaCampaignId("m1")), ["u_yuki"], "m1 手动指定给了 Yuki");
  assert.deepEqual(of(metaCampaignId("m9")), ["u_mem"], "m9 按规则");
  assert.deepEqual(of(metaCampaignId("m2")), [null], "m2 的负责人是继承来的，不再往下传");
});

test("类型从实时改成落盘后 _oid 不变：手动指定按 _oid 存，照样对得上", async () => {
  const row = await repo(OntoOwners).findOneBy({ workspaceId: ws, objectId: meta("m1") });
  assert.equal(row?.userId, "u_yuki");
  // 落盘后的记录只有 _oid 与属性：按同一个确定性 id 读到同一个手动指定
  const stored = { _oid: objectId(ws, "campaign", `meta|${metaCampaignId("m1")}`), platform: "meta", external_id: metaCampaignId("m1"), name: "双11 Meta m1" };
  assert.equal(stored._oid, meta("m1"));
  assert.equal((await ownerOf(ctx, rt, "campaign", [stored])).get(stored._oid), "u_yuki");
});

test("权限：编辑者随便改；成员只能改自己负责的、认领没人负责的；只能查看的不能改；只能给成员", async () => {
  // 成员 u_mem 负责 m9（规则）：可以改给别人
  await setOwner(as("u_mem", "member"), { type: "campaign", objectId: meta("m9"), userId: "u_mem2" });
  assert.equal((await ownerOf(ctx, rt, "campaign", await campaigns())).get(meta("m9")), "u_mem2");
  // u_mem 不负责 m2（继承自 Own）：不能改
  await assert.rejects(setOwner(as("u_mem", "member"), { type: "campaign", objectId: meta("m2"), userId: "u_mem" }), (e: unknown) => e instanceof ApiError && e.status === 403);
  // 没人负责的营销活动：成员只能认领给自己
  const { object: z } = await insertObject(as("u_mem", "member"), rt, "marketing_initiative", { code: "z1", name: "无主活动" });
  await setOwner(ctx, { type: "marketing_initiative", objectId: z._oid, userId: null });
  await assert.rejects(setOwner(as("u_mem", "member"), { type: "marketing_initiative", objectId: z._oid, userId: "u_mem2" }), (e: unknown) => e instanceof ApiError && e.status === 403);
  const claimed = await setOwner(as("u_mem", "member"), { type: "marketing_initiative", objectId: z._oid, userId: "u_mem" });
  assert.deepEqual([claimed.userId, claimed.via], ["u_mem", "property"]);
  // 人工维护的类型看属性：改的是属性本身，不另存手动指定
  assert.equal(await repo(OntoOwners).countBy({ workspaceId: ws, objectId: z._oid }), 0);
  assert.equal((await queryObjects(ctx, rt, "marketing_initiative", { where: { code: "z1" } })).rows[0].owner, "u_mem");
  await assert.rejects(setOwner(as("u_view", "viewer"), { type: "campaign", objectId: meta("m2"), userId: "u_view" }), (e: unknown) => e instanceof ApiError && e.status === 403);
  await assert.rejects(setOwner(ctx, { type: "campaign", objectId: meta("m2"), userId: "u_stranger" }), (e: unknown) => e instanceof ApiError && e.code === "not_member");
  await assert.rejects(setOwner(ctx, { type: "order", objectId: "o1", userId: OWN }), (e: unknown) => e instanceof ApiError && e.code === "no_owner");
  const audits = await repo(Audit).find({ where: { workspaceId: ws, action: "ontology.owner.set" } });
  assert.ok(audits.length >= 5);
});

test("owner == me()：人工维护的编成 SQL、实时的在内存里算，结果与逐个算负责人一致；where { owner: \"me\" } 同样", async () => {
  for (const who of [OWN, "u_mem", "u_yuki"]) {
    const c = as(who, who === OWN ? "owner" : who === "u_yuki" ? "editor" : "member");
    const inis = (await queryObjects(ctx, rt, "marketing_initiative", { limit: 100 })).rows;
    const expectIni = [...(await ownerOf(ctx, rt, "marketing_initiative", inis))].filter(([, u]) => u === who).map(([k]) => k).sort();
    const seg = await segmentMembers(c, rt, "my_initiatives", { userId: who });
    assert.deepEqual([...seg.oids].sort(), expectIni, `SQL 分群 ${who}`);
    const viaWhere = (await queryObjects(c, rt, "marketing_initiative", { where: { owner: "me" }, limit: 100 })).rows.map((r) => r._oid).sort();
    assert.deepEqual(viaWhere, expectIni, `where owner me ${who}`);
    assert.equal(await countObjects(c, rt, "marketing_initiative", { owner: "me" }), expectIni.length);
    const all = await campaigns();
    const expectCamp = [...(await ownerOf(ctx, rt, "campaign", all))].filter(([, u]) => u === who).map(([k]) => k).sort();
    const segC = await segmentMembers(c, rt, "my_campaigns", { userId: who });
    assert.deepEqual([...segC.oids].sort(), expectCamp, `内存分群 ${who}`);
    const live = (await fetchLive(c, rt, "campaign", { where: { owner: "me" }, limit: 1000 })).rows.map((r) => r._oid).sort();
    assert.deepEqual(live, expectCamp, `实时 where owner me ${who}`);
  }
  // 手动指定也编进 SQL：把 x12 手动交给 Yuki 之外的写法（人工维护看属性时改属性），另存一条手动指定模拟旧数据
  await insertRow("onto_owners", { id: "oown_t", workspaceId: ws, ontologyId: coreId, objectId: x12._oid, userId: "u_yuki", by: OWN, at: Date.now() });
  const seg = await segmentMembers(as("u_yuki", "editor"), rt, "my_initiatives", { userId: "u_yuki" });
  assert.ok(seg.oids.includes(x12._oid));
  const none = await segmentMembers(ctx, rt, "orphan_initiatives", { userId: OWN });
  assert.equal(none.count, 0);
});

test("scopeFilter：查询、计数、聚合、导出、实时、指标都经过它（打桩计数）", async () => {
  scopeHook.calls = [];
  try {
    await queryObjects(ctx, rt, "marketing_initiative", {});
    await countObjects(ctx, rt, "marketing_initiative");
    await aggregateObjects(ctx, rt, "marketing_initiative", { metrics: [{ op: "count" }] });
    await fetchLive(ctx, rt, "campaign", { limit: 10 });
    await computeMetric(ctx, rt, { metric: "spend", period: NOV });
    await call("/ontology/objects/marketing_initiative/export.csv");
    const vias = new Set(scopeHook.calls.map((c) => c.via));
    for (const v of ["query", "count", "aggregate", "live", "export"]) assert.ok(vias.has(v), `${v}：${[...vias].join(",")}`);
    assert.ok(scopeHook.calls.some((c) => c.type === "ad_spend_daily"), "指标取数也经过");
    // 返回条件时真的生效（P2 会这样用）
    scopeHook.impl = (_c, type) => (type === "marketing_initiative" ? { code: "d11" } : null);
    assert.deepEqual((await queryObjects(ctx, rt, "marketing_initiative", {})).rows.map((r) => r.code), ["d11"]);
  } finally {
    scopeHook.calls = null;
    scopeHook.impl = () => null;
  }
});

await insertRow("auth_sessions", { token: sha("tok_own"), userId: OWN, expiresAt: Date.now() + 3600_000 });
await insertRow("auth_sessions", { token: sha("tok_mem"), userId: "u_mem", expiresAt: Date.now() + 3600_000 });
async function call(path: string, method = "GET", body?: unknown, tok = "tok_own") {
  const r = await fetch(base + "/api" + path, { method, headers: { cookie: `kumi_session=${tok}`, "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
}

test("接口：列表与单个实例带 owner 和出处；?where={owner:\"me\"}；实时查询同样；PUT /objects/:oid/owner", async () => {
  const list = await call(`/ontology/objects/marketing_initiative?where=${encodeURIComponent(JSON.stringify({ owner: "me" }))}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.ok(list.body.rows.every((r: any) => r.owner === OWN && r._ownerVia));
  const one = await call(`/ontology/objects/marketing_initiative/${d11._oid}`);
  assert.equal(one.body.owner, OWN);
  assert.equal(one.body._ownerVia, "property");
  const live = await call(`/ontology/live/campaign?limit=1000`);
  assert.equal(live.status, 200, JSON.stringify(live.body));
  const m2 = live.body.rows.find((r: any) => r._oid === meta("m2"));
  assert.deepEqual([m2.owner, m2._ownerVia], [OWN, "from"]);
  const mine = await call(`/ontology/live/campaign?limit=1000&where=${encodeURIComponent(JSON.stringify({ owner: "me" }))}`, "GET", undefined, "tok_mem");
  assert.ok(mine.body.rows.length >= 0 && mine.body.rows.every((r: any) => r.owner === "u_mem"));
  const put = await call(`/ontology/objects/${meta("m3")}/owner`, "PUT", { type: "campaign", userId: "u_yuki" });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual([put.body.userId, put.body.via, put.body.name], ["u_yuki", "manual", "u_yuki"]);
  const denied = await call(`/ontology/objects/${meta("m4")}/owner`, "PUT", { type: "campaign", userId: "u_mem" }, "tok_mem");
  assert.equal(denied.status, 403);
});

test("Agent 的 query_objects：每行带 owner 和 ownerName；where 里可以写 me 或成员名字", async () => {
  const r: any = await queryObjectsTool(ctx, rt, { type: "campaign", where: { owner: "u_yuki" }, limit: 50 });
  assert.ok(r.rows.length >= 2);
  assert.ok(r.rows.every((x: any) => x.owner === "u_yuki" && x.ownerName === "u_yuki" && !("_ownerVia" in x)));
  const byName: any = await queryObjectsTool(ctx, rt, { type: "marketing_initiative", where: { owner: "u_own@example.com" } });
  assert.deepEqual(byName.rows.map((x: any) => x.code), ["d11"]);
  await assert.rejects(queryObjectsTool(ctx, rt, { type: "campaign", where: { owner: "没这个人" } }), (e: unknown) => e instanceof ApiError && e.code === "not_member");
});

test("成员离开：负责人保留原值，名字标「（已离开）」；登记的钩子会被调用", async () => {
  await setOwner(ctx, { type: "campaign", objectId: meta("m5"), userId: "u_gone" });
  const seen: string[] = [];
  registerMemberRemoved(async (_c, u) => void seen.push(u));
  await repo(Memberships).delete({ workspaceId: ws, userId: "u_gone" });
  await onMemberRemoved(ctx, "u_gone");
  assert.deepEqual(seen, ["u_gone"]);
  assert.equal((await ownerOf(ctx, rt, "campaign", await campaigns())).get(meta("m5")), "u_gone");
  assert.deepEqual((await memberNames(ctx, ["u_gone", OWN])).get("u_gone"), { name: "u_gone", left: true });
  const r: any = await queryObjectsTool(ctx, rt, { type: "campaign", where: { owner: "u_gone" } });
  assert.equal(r.rows[0].ownerName, "u_gone（已离开）");
});

test("负责人规则：预览会归给谁（已有更靠前负责人的不变）；确认写成 owner 变更，只追加 → 自动应用；成员可以写名字", async () => {
  const p = await previewOwnerRule(ctx, { type: "campaign", match: { property: "name", prefix: "双11 Google" }, user: "u_yuki" });
  // Google 的 6 个都跟着营销活动（继承在规则前面）：命中但不变
  assert.equal(p.rules[0].count, 0);
  assert.equal(p.kept, 6);
  const q = await previewOwnerRule(ctx, { type: "campaign", match: { property: "name", prefix: "日常" }, user: "u_yuki" });
  assert.equal(q.rules[0].count, 0, "已经被第一条规则拿走");
  const saved = await confirmOwnerRule(ctx, { type: "campaign", match: { property: "name", prefix: "双11 Meta m" }, user: "u_mem2" });
  const item = saved.data.groups.flatMap((g) => g.items).find((i) => i.kind === "owner");
  assert.equal(item?.classification, "auto");
  assert.ok(saved.autoApplied, JSON.stringify(saved));
  const a = await getOntology(ctx, "core");
  const camp = a.data.published!.types.find((t: { name: string }) => t.name === "campaign")!;
  assert.deepEqual(camp.owner?.rules?.at(-1), { match: { property: "name", prefix: "双11 Meta m" }, user: "u_mem2" });
  // 名字对不上：拒绝并列出成员
  const { planChangeSet } = await import("../server/ontology/change-set.ts");
  const bad = await planChangeSet(ctx, { changes: [{ op: "update", kind: "owner", type: "campaign", name: "campaign", value: { ...camp.owner, rules: [...(camp.owner?.rules ?? []), { match: { property: "name", prefix: "JP_" }, user: "Nobody" }] } }] });
  assert.equal(bad.ok, false);
  assert.match((bad as { refusal: string }).refusal, /Nobody/);
  void loadInstanceRuntime;
});

test("确认卡：负责人规则写成句子带数量与前几个；已有负责人的不变单独写；名字对上成员", async () => {
  const { changesPreview } = await import("../server/ontology/change-tools.ts");
  const a = await getOntology(ctx, "core");
  const camp = a.data.draft.types.find((t: { name: string }) => t.name === "campaign")!;
  const view: any = await changesPreview({ ctx, runId: "run_none" } as any, {
    changes: [{ op: "update", kind: "owner", type: "campaign", name: "campaign", value: { ...camp.owner, rules: [...(camp.owner?.rules ?? []), { match: { property: "name", prefix: "双11" }, user: "u_yuki" }] } }],
  });
  const p = view.data.owners[0];
  assert.equal(p.typeTitle, "广告活动");
  // Meta m1–m8 被前一条规则（双11 Meta m → u_mem2）先拿走了；Google 的跟着营销活动：都不变
  // 句子是结构（N9a-2）：中文按源文案，英文里框架文字跟着界面语言
  const { msgSay } = await import("../shared/ontology/readable.ts");
  assert.equal(msgSay(p.rules[0].sentence, "zh"), "名称以「双11」开头的 0 个广告活动 → 负责人 u_yuki");
  assert.equal(msgSay(p.rules[0].sentence, "en"), "0 广告活动 whose 名称 starts with “双11” → owner u_yuki");
  assert.ok(p.lines.length > 0 && p.lines.every((l: any) => typeof l === "object" && typeof l.message === "string"));
  assert.ok(p.changedSample.every((l: any) => typeof l === "object"));
  assert.ok(p.kept >= 14, String(p.kept));
  const items = view.data.groups.flatMap((g: any) => g.items);
  assert.equal(items.find((i: any) => i.kind === "owner").autoApply, true);
});
