// 分群（P1 计划 N1，设计 §2.1）：纯属性分群在人工维护类型上编成 SQL；来源类型（假平台）按 ROAS / 花费算出 4 个命中；
// daysInRow 只算已经结束的整天；500 上限与 truncated；用到的指标暂不可算 → 分群暂不可算；发布检查拒绝引用分群、
// 指标维度里没有分群的类型。三库都跑。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId, META_PROMO, GOOGLE_PROMO } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import type { SegmentDef } from "../shared/ontology/types.ts";

await setupTestDb("ontology-segments");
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
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { segmentMembers, findSegment } = await import("../server/ontology/segments.ts");
const { insertObject } = await import("../server/ontology/objects.ts");
const { link } = await import("../server/ontology/links.ts");
const { objectId } = await import("../shared/ontology/ids.ts");
const { saveDraft, getOntology } = await import("../server/ontology/defs.ts");
const { publishCheck } = await import("../server/ontology/publish.ts");
const { ApiError } = await import("../server/store.ts");

const ws = "ws_onto_segments";
const { ctx, userId } = await seedWorkspace({ workspaceId: ws, userId: "u_seg", name: "Segments" });
await addFakeIntegrations(ctx, fake);
const SEGMENTS: SegmentDef[] = [
  { name: "high_potential", title: "高潜活动", synonyms: ["潜力活动"], on: "campaign", where: "metric('platform_roas') >= 2.5 && metric('spend') > 300", window: "last_7_days" },
  { name: "roas_slump", title: "ROAS 连续走低", on: "campaign", where: "daysInRow('platform_roas', '<', 2.5) >= 3" },
  { name: "ungrouped", title: "未归组的活动", on: "campaign", where: "!exists(link.initiative_campaigns)" },
  { name: "big_budget", title: "大预算营销活动", on: "marketing_initiative", where: "budget >= 4000" },
  { name: "empty_initiative", title: "还没有广告活动的营销活动", on: "marketing_initiative", where: "!exists(link.initiative_campaigns)" },
  { name: "attributed_high", title: "归因 ROAS 高的活动", on: "campaign", where: "metric('attributed_roas') > 1" },
  { name: "mid_budget", title: "中等预算营销活动", on: "marketing_initiative", where: "budget >= 7000 && budget < 8500" },
];
const coreId = await publishDtcCore(ctx, (d) => {
  // 带归因的指标暂不可算（P0：需要先同意存储数据），维度里有广告活动
  d.metrics.push({ name: "attributed_roas", title: "归因 ROAS", description: "按归因算的 ROAS", type: "ratio", numerator: "conversion_value", denominator: "spend", dimensions: ["campaign"], grains: ["day"], timezone: "Asia/Shanghai", perspective: "ours", format: "ratio", attribution: { model: "last_click" } });
  d.segments = SEGMENTS;
});
seedDouble11(fake);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: d11 } = await insertObject(ctx, rt, "marketing_initiative", { code: "d11", name: "双 11 大促", start_date: "2026-11-01", end_date: "2026-11-11", budget: 5000 });
const { object: x12 } = await insertObject(ctx, rt, "marketing_initiative", { code: "x12", name: "双 12", start_date: "2026-12-01", budget: 3000 });
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);
for (const m of META_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("meta", metaCampaignId(m)));
for (const g of GOOGLE_PROMO) await link(ctx, rt, "initiative_campaigns", d11._oid, campaignOid("google_ads", googleCampaignId(g)));
const meta = (m: string) => campaignOid("meta", metaCampaignId(m));
const google = (g: string) => campaignOid("google_ads", googleCampaignId(g));
const AT = "2026-11-12";
const members = (name: string, at = AT) => segmentMembers(ctx, rt, name, { userId, at });

test("发布写回分群的 availability；运行时按全名、标题、同义词找得到分群", async () => {
  assert.equal(rt.segments?.size, SEGMENTS.length);
  assert.deepEqual(rt.segments?.get("high_potential")?.def.availability, { live: true });
  const a = rt.segments?.get("attributed_high")?.def.availability;
  assert.equal(a?.live, false);
  assert.equal(a?.params?.metric, "归因 ROAS");
  assert.equal(findSegment(rt, "高潜活动").name, "high_potential");
  assert.equal(findSegment(rt, "潜力活动").name, "high_potential");
  assert.throws(() => findSegment(rt, "不存在"), (e: unknown) => e instanceof ApiError && e.code === "unknown_segment");
});

test("纯属性分群：人工维护类型编成 SQL（按属性、按一跳关系）", async () => {
  const big = await members("big_budget");
  assert.deepEqual(big.oids, [d11._oid]);
  assert.equal(big.count, 1);
  assert.deepEqual(big.sample, [{ oid: d11._oid, title: "双 11 大促" }]);
  const empty = await members("empty_initiative");
  assert.deepEqual(empty.oids, [x12._oid]);
  assert.equal(empty.truncated, false);
});

test("来源类型的纯属性分群：实时取对象，在内存里按关系求值（只有 m9 没归组）", async () => {
  const r = await members("ungrouped");
  assert.deepEqual(r.oids, [meta("m9")]);
  assert.equal(r.sample[0].title, "日常拉新");
});

test("基于指标的分群：最近 7 天 ROAS ≥ 2.5 且花费 > 300 → Meta m5–m8 共 4 个，按花费从高到低；值可以核对", async () => {
  const r = await members("high_potential");
  assert.equal(r.count, 4);
  assert.deepEqual(r.oids, ["m8", "m7", "m6", "m5"].map(meta));
  assert.equal(r.truncated, false);
  // m8：每天花费 80、价值 240 → 7 天花费 560、ROAS 3
  assert.deepEqual(r.values[meta("m8")], { "metric:platform_roas@last_7_days": 3, "metric:spend@last_7_days": 560 });
  assert.equal(r.sample[0].title, "双11 Meta m8");
});

test("daysInRow：只算已经结束的整天（今天不算）", async () => {
  // 11-12：昨天 11-11 往回 11 天 ROAS 都是 2（Google）或 0（m9）
  const r = await members("roas_slump");
  assert.deepEqual(new Set(r.oids), new Set([...GOOGLE_PROMO.map(google), meta("m9")]));
  assert.equal(r.values[google("g1")]["daysInRow:platform_roas<2.5"], 11);
  // 11-03：只有 11-01、11-02 两个整天 → 不够 3 天；11-03 当天的数据不算
  const early = await members("roas_slump", "2026-11-03");
  assert.equal(early.count, 0);
  const four = await members("roas_slump", "2026-11-05");
  assert.equal(four.values[google("g1")]["daysInRow:platform_roas<2.5"], 4);
});

test("用到的指标暂不可算 → 分群暂不可算（400 segment_unavailable，原因沿用指标的）", async () => {
  await assert.rejects(members("attributed_high"), (e: unknown) => e instanceof ApiError && e.code === "segment_unavailable" && String(e.params?.metric) === "归因 ROAS");
});

test("发布检查：分群引用别的分群、用到的指标不能按分群的类型分组 → 拒绝", async () => {
  const cur = await getOntology(ctx, "core");
  const draft = structuredClone(cur.data.published ?? cur.data.draft);
  draft.segments = [
    ...SEGMENTS,
    { name: "chained", title: "套娃", on: "campaign", where: "metric('high_potential') > 1" },
    { name: "by_date", title: "按日期的指标", on: "campaign", where: "metric('orders') > 1" },
  ];
  await saveDraft(ctx, "core", { definition: draft, expectedDraftHash: cur.data.draftHash });
  const check = await publishCheck(ctx, "core");
  assert.equal(check.ok, false);
  const codes = check.problems.map((p) => `${p.code}@${p.path}`);
  assert.ok(codes.includes("segment_ref@segments.chained.where"), codes.join("\n"));
  assert.ok(codes.includes("segment_metric_dimension@segments.by_date.where"), codes.join("\n"));
  const plan = check.plan.changes.filter((c) => c.kind === "segment");
  assert.deepEqual(plan.map((c) => `${c.op}:${c.name}:${c.class}`).sort(), ["add:by_date:auto", "add:chained:auto"]);
});

test("接口：POST /ontology/:id/segments/:name/count「现在 N 个」；实例列表与实时查询带 ?segment= 只列分群里的对象", async () => {
  const { sha } = await import("../server/store.ts");
  await insertRow("auth_sessions", { token: sha("tok_seg"), userId, expiresAt: Date.now() + 3600_000 });
  const call = async (path: string, method = "GET") => {
    const r = await fetch(base + "/api" + path, { method, headers: { cookie: "kumi_session=tok_seg", "x-workspace-id": ws, "content-type": "application/json", origin: base }, ...(method === "POST" ? { body: "{}" } : {}) });
    return { status: r.status, body: JSON.parse((await r.text()) || "null") };
  };
  const c = await call(`/ontology/${coreId}/segments/big_budget/count`, "POST");
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.count, 1);
  assert.deepEqual(c.body.sample, [{ oid: d11._oid, title: "双 11 大促" }]);
  const byTitle = await call(`/ontology/core/segments/${encodeURIComponent("大预算营销活动")}/count`, "POST");
  assert.equal(byTitle.body.count, 1);
  const list = await call(`/ontology/objects/marketing_initiative?segment=empty_initiative`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.rows.map((r: any) => r._oid), [x12._oid]);
  const live = await call(`/ontology/live/campaign?segment=ungrouped`);
  assert.equal(live.status, 200, JSON.stringify(live.body));
  assert.deepEqual(live.body.rows.map((r: any) => r.name), ["日常拉新"]);
  const nope = await call(`/ontology/${coreId}/segments/nope/count`, "POST");
  assert.equal(nope.status, 400);
});

test("确认卡（本体变更清单）：新增分群写「现在命中谁」、能改的阈值与期间；新增分群会自动应用（主按钮「保存并生效」）", async () => {
  const { changesPreview } = await import("../server/ontology/change-tools.ts");
  const tc = { ctx, runId: "run_none", sessionId: "s_none" } as never;
  const p = await changesPreview(tc, {
    changes: [
      { op: "add", kind: "segment", name: "lonely", value: { name: "lonely", title: "孤儿活动", on: "campaign", where: "!exists(link.initiative_campaigns)" } },
      { op: "add", kind: "segment", name: "hot", value: { name: "hot", title: "热门活动", on: "campaign", where: "metric('platform_roas') > 3 && metric('spend') > 10000" } },
    ],
  });
  const segs = (p.data as any).segments;
  assert.equal(segs.length, 2);
  const lonely = segs.find((x: any) => x.name === "lonely");
  assert.equal(lonely.count, 1);
  assert.deepEqual(lonely.sample, ["日常拉新"]);
  // 句子、阈值标签是结构（{message, params}），按界面语言显示（N9a-2）：切到英文时框架文字跟着变，用户写的名字原样
  const { msgSay } = await import("../shared/ontology/readable.ts");
  assert.equal(typeof lonely.sentence, "object");
  assert.equal(msgSay(lonely.sentence, "zh"), "还没归到任何营销活动的广告活动");
  assert.equal(msgSay(lonely.sentence, "en"), "广告活动 where not yet in any 营销活动");
  assert.equal(lonely.knobs, undefined);
  const hot = segs.find((x: any) => x.name === "hot");
  assert.deepEqual(hot.knobs.map((k: any) => [msgSay(k.label, "zh"), k.value]), [["ROAS（平台口径）", 3], ["花费", 10000]]);
  assert.match(msgSay(hot.sentence, "en"), / over last 7 days is above 3, and /);
  assert.equal(hot.window, "last_7_days");
  assert.ok(p.editable.includes(`/changes/${hot.arg}/value/where`) && p.editable.includes(`/changes/${hot.arg}/value/window`));
  const items = (p.data as any).groups.flatMap((g: any) => g.items);
  assert.ok(items.every((i: any) => i.kind === "segment" && i.classification === "auto" && i.autoApply && !i.mustReview), JSON.stringify(items));
});

test("人工维护类型的分群命中超过 100 个（查询引擎 in 上限）：实例列表、导出、query_objects、计数都能用", async () => {
  const many = await loadRuntime(ctx, { ids: [coreId] });
  for (let i = 0; i < 150; i++) await insertObject(ctx, many, "marketing_initiative", { code: `mid${i}`, name: `中批 ${i}`, budget: 8000 });
  const r = await members("mid_budget");
  assert.equal(r.count, 150);
  assert.equal(r.oids.length, 150);
  const { sha } = await import("../server/store.ts");
  await insertRow("auth_sessions", { token: sha("tok_seg150"), userId, expiresAt: Date.now() + 3600_000 });
  const call = async (path: string) => {
    const res = await fetch(base + "/api" + path, { headers: { cookie: "kumi_session=tok_seg150", "x-workspace-id": ws, origin: base } });
    return { status: res.status, text: await res.text() };
  };
  const list = await call(`/ontology/objects/marketing_initiative?segment=mid_budget&limit=200`);
  assert.equal(list.status, 200, list.text);
  assert.equal(JSON.parse(list.text).rows.length, 150);
  // 分群和别的条件一起用
  const narrowed = await call(`/ontology/objects/marketing_initiative?segment=mid_budget&limit=200&where=${encodeURIComponent(JSON.stringify({ code: { ne: "mid0" } }))}`);
  assert.equal(narrowed.status, 200, narrowed.text);
  assert.equal(JSON.parse(narrowed.text).rows.length, 149);
  const csv = await call(`/ontology/objects/marketing_initiative/export.csv?segment=mid_budget`);
  assert.equal(csv.status, 200, csv.text);
  assert.equal(csv.text.trim().split("\n").length, 151);
  const { queryObjectsTool } = await import("../server/ontology/tools.ts");
  const out: any = await queryObjectsTool(ctx, many, { type: "marketing_initiative", segment: "mid_budget", select: ["code"], limit: 200 } as never);
  assert.equal(out.total, 150, JSON.stringify(out).slice(0, 400));
  assert.equal(out.rows.length, 150);
});

test("500 上限：命中超过 500 个时只返回 500 个，truncated", async () => {
  const many = await loadRuntime(ctx, { ids: [coreId] });
  for (let i = 0; i < 501; i++) await insertObject(ctx, many, "marketing_initiative", { code: `bulk${i}`, name: `批量 ${i}`, budget: 9000 });
  const r = await members("big_budget");
  assert.equal(r.count, 652);
  assert.equal(r.oids.length, 500);
  assert.equal(r.truncated, true);
});
