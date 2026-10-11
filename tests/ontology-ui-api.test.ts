/**
 * 本体界面 B 的接口（计划 M1-10）：指标试算 POST /ontology/metrics/:name/try、实时查询 GET /ontology/live/:type（对象页签与关联选择器）、
 * 对象的关系 / 违反、验证规则的违反数 GET /ontology/:id/violations；权限（成员能读能试算、不能写）。三库都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";
import { startFakePlatforms, seedDouble11, metaCampaignId, googleCampaignId } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";

await setupTestDb("ontology-ui-api");
await import("../server/assets/hooks");
const { handleApi } = await import("../server/api.ts");
const app: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (app.address() as any).port;
const fake = await startFakePlatforms();
after(async () => {
  app.closeAllConnections();
  app.close();
  await fake.close();
  await teardownTestDb();
});
const { sha } = await import("../server/store");
const { addMember } = await import("./helpers/apps.ts");
const { objectId } = await import("../shared/ontology/ids.ts");

const ws = "ws_onto_ui_api";
const { ctx } = await seedWorkspace({
  workspaceId: ws,
  userId: "u_ui_owner",
  name: "UI",
});
await addMember(ws, "u_ui_mem", "member");
const cookieOf = async (userId: string) => {
  const token = `tok_${userId}`;
  await insertRow("auth_sessions", {
    token: sha(token),
    userId,
    expiresAt: Date.now() + 3600_000,
  });
  return `kumi_session=${token}`;
};
const OWNER = await cookieOf("u_ui_owner");
const MEM = await cookieOf("u_ui_mem");
const call = async (cookie: string, path: string, method = "GET", body?: unknown) => {
  const r = await fetch(base + "/api" + path, {
    method,
    headers: {
      cookie,
      "x-workspace-id": ws,
      "content-type": "application/json",
      origin: base,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* 非 JSON */
  }
  return { status: r.status, body: parsed };
};
const ok = (r: { status: number; body: any }, status = 200) => {
  assert.equal(r.status, status, JSON.stringify(r.body));
  return r.body;
};

await addFakeIntegrations(ctx, fake);
// 夹具之外加一条提醒级验证规则：预算超过 4000 记违反（不拦写入）
await publishDtcCore(ctx, (d) => {
  d.constraints.push({
    name: "budget_cap",
    on: "marketing_initiative",
    check: "budget == null || budget <= 4000",
    severity: "warn",
    message: "预算超过 4000",
  });
});
const promoId = await publishPromo(ctx);
seedDouble11(fake);
const NOV = { from: "2026-11-01", to: "2026-11-11" };
const campaignOid = (platform: string, id: string) => objectId(ws, "campaign", `${platform}|${id}`);

test("试算：平台口径 ROAS 按渠道分组，带来源标签与出处；成员也能试算", async () => {
  const r = ok(
    await call(OWNER, "/ontology/metrics/platform_roas/try", "POST", {
      period: NOV,
      groupBy: ["platform"],
    }),
  );
  assert.equal(r.mode, "live");
  assert.deepEqual(r.rows.map((x: any) => x.group.platform).sort(), ["google_ads", "meta"]);
  assert.equal(r.sourceLabel, "实时 · 含 Meta、Google Ads");
  assert.equal(r.metric.perspective, "platform");
  assert.equal(r.truncated, false);
  const m = ok(
    await call(MEM, "/ontology/metrics/platform_roas/try", "POST", {
      period: NOV,
    }),
  );
  assert.ok(m.total.value > 0);
});

test("试算：英文界面的来源标签是英文；上一期对比；按日分桶", async () => {
  const r = await fetch(base + "/api/ontology/metrics/spend/try", {
    method: "POST",
    headers: {
      cookie: OWNER,
      "x-workspace-id": ws,
      "content-type": "application/json",
      origin: base,
      "accept-language": "en",
    },
    body: JSON.stringify({
      period: NOV,
      compare: "previous_period",
      grain: "day",
    }),
  });
  const b = await r.json();
  assert.equal(r.status, 200, JSON.stringify(b));
  assert.ok(b.previous, "带上一期");
  assert.equal(b.grain, "day");
  assert.equal(b.rows.length, 11);
  assert.doesNotMatch(b.sourceLabel, /[\u4e00-\u9fff]/);
});

test("试算：暂不可算 400 metric_unavailable（带原因与对照指标）；未知指标、坏期间、坏分组 400", async () => {
  const u = await call(OWNER, "/ontology/metrics/roas/try", "POST", {
    period: NOV,
  });
  assert.equal(u.status, 400);
  assert.equal(u.body.code, "metric_unavailable");
  assert.equal(u.body.details.counterpart.name, "platform_roas");
  assert.equal((await call(OWNER, "/ontology/metrics/nope/try", "POST", { period: NOV })).body.code, "unknown_metric");
  assert.equal(
    (
      await call(OWNER, "/ontology/metrics/spend/try", "POST", {
        period: "forever",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(OWNER, "/ontology/metrics/spend/try", "POST", {
        period: NOV,
        groupBy: ["shoe_size"],
      })
    ).body.code,
    "bad_group_by",
  );
});

test("试算：场景复用的公共指标按场景试算；没缺集成时整次失败给出下一步", async () => {
  const r = ok(
    await call(OWNER, "/ontology/metrics/spend/try", "POST", {
      ontology: promoId,
      period: NOV,
      groupBy: ["platform"],
    }),
  );
  assert.equal(r.rows.length, 2);
  // 订单类指标来自 Shopify：把 Shopify 集成删掉后 409 integration_missing，details.next 指向集成构建
  const { resources } = await import("../server/store.ts");
  const { trashAsset } = await import("../server/assets/repo.ts");
  const shop = (await resources(ctx, "integration")).find((x: any) => x.data?.slug === "shopify");
  assert.ok(shop);
  await trashAsset(ctx, shop!.id);
  const miss = await call(OWNER, "/ontology/metrics/orders/try", "POST", {
    period: NOV,
  });
  assert.equal(miss.status, 409, JSON.stringify(miss.body));
  assert.equal(miss.body.code, "integration_missing");
  assert.equal(miss.body.details.next.kind, "build_integration");
  assert.equal(miss.body.details.next.integration, "shopify");
});

test("试算：本体设置里缺来源参数时整次失败（502 live_failed）也带 details.next = settings，界面据此给「去填写」", async () => {
  const before = ok(await call(OWNER, "/ontology/core")).data.settings;
  ok(await call(OWNER, "/ontology/core", "PATCH", { settings: { values: {} } }));
  try {
    const r = await call(OWNER, "/ontology/metrics/platform_roas/try", "POST", { period: NOV });
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.equal(r.body.code, "live_failed");
    assert.deepEqual(r.body.details.next, { kind: "settings", setting: "meta_account_id" });
    assert.ok(r.body.details.sources.every((x: any) => x.error?.next?.kind === "settings"));
  } finally {
    ok(await call(OWNER, "/ontology/core", "PATCH", { settings: { values: before.values } }));
  }
});

test("实时查询：广告活动按名称搜索（选择器），带出处与 _oid；团队维护类型 400 not_live；成员能查", async () => {
  const r = ok(await call(MEM, "/ontology/live/campaign?q=" + encodeURIComponent("双11") + "&limit=50"));
  assert.equal(r.rows.length, 14);
  assert.ok(r.rows.every((x: any) => /^o/.test(x._oid) && x._origin === "source"));
  assert.deepEqual([...r.platforms].sort(), ["Google Ads", "Meta"]);
  assert.equal(r.truncated, false);
  const all = ok(await call(OWNER, "/ontology/live/campaign"));
  assert.equal(all.rows.length, 15);
  const bad = await call(OWNER, "/ontology/live/marketing_initiative");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "not_live");
  assert.equal((await call(OWNER, "/ontology/live/nope")).body.code, "unknown_type");
  // 按日期范围查每日花费
  const spend = ok(await call(OWNER, "/ontology/live/ad_spend_daily?from=2026-11-01&to=2026-11-01&limit=1000"));
  assert.ok(spend.rows.length > 0);
  assert.deepEqual(spend.range, { from: "2026-11-01", to: "2026-11-01" });
});

test("对象的关系：营销活动关联广告活动后，按关系分组并带上实时取到的标题；成员不能建关系", async () => {
  const created = ok(
    await call(OWNER, "/ontology/objects/marketing_initiative", "POST", {
      value: {
        code: "d11",
        name: "双 11",
        start_date: "2026-11-01",
        end_date: "2026-11-11",
        budget: 3000,
      },
    }),
    201,
  );
  const d11 = created.object._oid;
  const m1 = campaignOid("meta", metaCampaignId("m1"));
  const g1 = campaignOid("google_ads", googleCampaignId("g1"));
  ok(
    await call(OWNER, "/ontology/links", "POST", {
      link: "initiative_campaigns",
      fromId: d11,
      toId: m1,
    }),
    201,
  );
  ok(
    await call(OWNER, "/ontology/links", "POST", {
      link: "initiative_campaigns",
      fromId: d11,
      toId: g1,
    }),
    201,
  );
  assert.equal(
    (
      await call(MEM, "/ontology/links", "POST", {
        link: "initiative_campaigns",
        fromId: d11,
        toId: g1,
      })
    ).status,
    403,
  );
  const rel = ok(await call(MEM, `/ontology/objects/marketing_initiative/${d11}/related`));
  assert.equal(rel.groups.length, 1);
  const g = rel.groups[0];
  assert.equal(g.link, "initiative_campaigns");
  assert.equal(g.dir, "out");
  assert.equal(g.manual, true);
  assert.equal(g.peerType, "campaign");
  assert.deepEqual(g.items.map((x: any) => x.title).sort(), ["双11 Google g1", "双11 Meta m1"]);
  assert.ok(g.items.every((x: any) => x.found && x.linkId));
  // 反方向：从广告活动看，是「属于」营销活动
  const back = ok(await call(OWNER, `/ontology/objects/campaign/${m1}/related`));
  assert.equal(back.groups[0].dir, "in");
  assert.equal(back.groups[0].items[0].title, "双 11");
});

test("违反：提醒级验证规则违反的对象记进违反清单；验证规则页签的违反数与对象列表；对象自己的违反", async () => {
  const big = ok(
    await call(OWNER, "/ontology/objects/marketing_initiative", "POST", {
      value: {
        code: "x12",
        name: "双 12",
        start_date: "2026-12-01",
        budget: 5000,
      },
    }),
    201,
  );
  assert.equal(big.warnings.length, 1);
  const v = ok(await call(MEM, "/ontology/core/violations"));
  const cap = v.constraints.find((c: any) => c.name === "budget_cap");
  assert.equal(cap.count, 1);
  assert.deepEqual(cap.items, [{ oid: big.object._oid, title: "双 12" }]);
  const dates = v.constraints.find((c: any) => c.name === "dates_ordered");
  assert.equal(dates.count, 0);
  const own = ok(await call(OWNER, `/ontology/objects/marketing_initiative/${big.object._oid}/violations`));
  assert.equal(own.violations.length, 1);
  assert.equal(own.violations[0].constraint, "budget_cap");
  assert.equal(own.violations[0].severity, "warn");
  assert.equal(own.violations[0].message, "预算超过 4000");
  // 改正后违反关掉，违反数回到 0
  ok(await call(OWNER, `/ontology/objects/marketing_initiative/${big.object._oid}`, "PATCH", { value: { budget: 3000 } }));
  assert.equal((await call(OWNER, `/ontology/objects/marketing_initiative/${big.object._oid}/violations`)).body.violations.length, 0);
  assert.equal((await call(OWNER, "/ontology/core/violations")).body.constraints.find((c: any) => c.name === "budget_cap").count, 0);
  // 场景没有验证规则：空列表
  assert.deepEqual(ok(await call(OWNER, `/ontology/${promoId}/violations`)).constraints, []);
});
