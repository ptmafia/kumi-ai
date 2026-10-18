/**
 * 计费 B9 平台管理「订阅」：环境变量指定的平台管理员 → 把任一工作空间改成「内部」（立即生效、不限积分）→ 改内部套餐的权益（价目上架立即生效）
 * → 新建 / 上架 / 下架积分包与套餐版本 → 发放 / 扣回积分、登记线下账单、确认到账、作废、发票 → 恢复被暂停的 Kumi 模型。
 * 非平台管理员（含所有者）全部 403；每个写操作原因必填、写审计。三库同一套断言。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { findRow, findRows, insertRow, seedWorkspace, setupTestDb, teardownTestDb, updateRows } from "./helpers/db.ts";
import type { Context } from "../server/store.ts";

let app: Server;
let base = "";
let clock: typeof import("../server/billing/clock.ts");
let S: typeof import("../server/billing/subscriptions.ts");
let C: typeof import("../server/billing/credits.ts");
let Cat: typeof import("../server/billing/catalog.ts");
let validateCatalogData: typeof import("../shared/billing/catalog.ts").validateCatalogData;
let sha: (s: string) => string;

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 11, 3, 0, 0);
const NOW = T0;
const ADMIN = "u_adm_admin";
const ADMIN_WS = "ws_adm_admin";

before(async () => {
  process.env.PLATFORM_ADMIN_USER_IDS = ADMIN;
  // 邮箱配置：未验证的邮箱不算平台管理员
  process.env.PLATFORM_ADMIN_EMAILS = "unverified@example.com";
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.KUMI_REGION;
  await setupTestDb("billing-admin");
  const { handleApi } = await import("../server/api.ts");
  app = createServer((req, res) => void handleApi(req, res));
  // 与生产一致（server/index.ts 的 KEEP_ALIVE_TIMEOUT_MS 默认 65 秒，同 tests/helpers/scripted-model.ts 的 startApp）：空闲连接由客户端（fetch 约 4 秒）先关。
  // Node 默认 5 秒时，满载下两次请求之间隔了几秒（前一条用例同步渲染设置页）会复用到服务端刚关掉的连接，报 fetch failed / ECONNRESET
  app.keepAliveTimeout = 65_000;
  app.headersTimeout = 66_000;
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + (app.address() as any).port;
  clock = await import("../server/billing/clock.ts");
  S = await import("../server/billing/subscriptions.ts");
  C = await import("../server/billing/credits.ts");
  Cat = await import("../server/billing/catalog.ts");
  validateCatalogData = (await import("../shared/billing/catalog.ts")).validateCatalogData;
  sha = (await import("../server/store.ts")).sha;
  clock._setBillingClock(() => NOW);
  await seedWorkspace({ workspaceId: ADMIN_WS, userId: ADMIN, name: "平台运营" });
  await insertRow("auth_sessions", { token: sha("tok_" + ADMIN), userId: ADMIN, expiresAt: Date.now() + 3600_000 });
});
after(async () => {
  clock._setBillingClock(undefined);
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  delete process.env.PLATFORM_ADMIN_EMAILS;
  app.closeAllConnections();
  app.close();
  await teardownTestDb();
});

let seq = 0;
type W = { ctx: Context; cookie: string; ws: string; userId: string };
/** 一个免费版工作空间（所有者有登录会话） */
async function workspace(o: { name?: string; email?: string; plan?: string } = {}): Promise<W> {
  const n = ++seq;
  const userId = `u_adm_${n}`;
  const { ctx } = await seedWorkspace({ workspaceId: `ws_adm_${n}`, userId, name: o.name ?? `空间${n}` });
  if (o.email) await updateRows("users", { id: userId }, { email: o.email });
  const plan = o.plan ?? "free";
  await insertRow("billing_subscriptions", {
    id: `bsub_adm_${n}`, workspaceId: ctx.workspaceId, plan, planVersion: "2026-10", status: "active", interval: "none", currency: "CNY", region: "global", seats: 1,
    price: null, overrides: null, periodStart: NOW - 5 * DAY, periodEnd: null, trialEndsAt: null, cancelAt: null, scheduled: null, previous: null, channel: "none", customerRef: null,
    subscriptionRef: null, paymentMethod: null, billingDetails: null, pastDueSince: null, freeMailTrial: 0, createdAt: NOW, updatedAt: NOW,
  });
  await insertRow("credit_balances", {
    workspaceId: ctx.workspaceId, periodStart: NOW - 5 * DAY, periodEnd: NOW + 26 * DAY, monthly: 500_000, included: 500_000, purchased: 0, overdraftLimit: 200_000, usedThisPeriod: 0,
    notified: "{}", pausedAt: null, pausedReason: null, version: 0, updatedAt: NOW,
  });
  await insertRow("auth_sessions", { token: sha("tok_" + userId), userId, expiresAt: Date.now() + 3600_000 });
  return { ctx, cookie: `kumi_session=tok_${userId}`, ws: ctx.workspaceId, userId };
}
async function call(cookie: string, ws: string, path: string, method = "GET", body?: unknown) {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": ws }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* */
  }
  return { status: r.status, json, text };
}
const admin = (path: string, method = "GET", body?: unknown) => call(`kumi_session=tok_${ADMIN}`, ADMIN_WS, "/admin/billing" + path, method, body);
const audits = async (ws: string, action: string) => (await findRows("audit", { workspaceId: ws, action })).map((a: any) => ({ ...a, detail: JSON.parse(a.detail) }));

test("非平台管理员（含工作空间所有者、只配了未验证邮箱的人）调平台管理的每个接口都是 403，价目也一样", async () => {
  const w = await workspace({ email: "unverified@example.com" });
  const routes: [string, string, unknown?][] = [
    ["/workspaces", "GET"],
    [`/workspaces/${w.ws}`, "GET"],
    [`/workspaces/${w.ws}`, "PUT", { plan: "internal", reason: "x" }],
    [`/workspaces/${w.ws}/grant`, "POST", { credits: 10, reason: "x" }],
    [`/workspaces/${w.ws}/clawback`, "POST", { credits: 10, reason: "x" }],
    [`/workspaces/${w.ws}/resume-models`, "POST", { reason: "x" }],
    [`/workspaces/${w.ws}/invoices`, "POST", { currency: "JPY", subtotal: 1000, reason: "x" }],
    ["/invoices/binv_x/paid", "POST", {}],
    ["/invoices/binv_x/void", "POST", { reason: "x" }],
    ["/invoices/binv_x/tax", "PUT", { number: "1", reason: "x" }],
    ["/catalog", "GET"],
    ["/catalog", "POST", { kind: "pack", key: "pack_x", version: "v1", data: {} }],
    ["/catalog/default:pack:pack_10k/status", "PUT", { status: "retired", reason: "x" }],
    ["/stripe/catalog", "POST", {}],
    // 参数不对也先 403，不泄露接口形状
    ["/workspaces/ws_none", "PUT", {}],
  ];
  for (const [path, method, body] of routes) {
    const r = await call(w.cookie, w.ws, "/admin/billing" + path, method, body);
    assert.equal(r.status, 403, `${method} ${path}: ${r.text}`);
    assert.equal(r.json.error, "只有平台管理员可以操作");
  }
  assert.equal((await findRow("billing_subscriptions", { workspaceId: w.ws })).plan, "free");
  // 平台管理员自己：bootstrap 带 isPlatformAdmin
  const me = await call(`kumi_session=tok_${ADMIN}`, ADMIN_WS, "/bootstrap");
  assert.equal(me.json.isPlatformAdmin, true);
});

test("把任一工作空间改成「内部」：原因必填；立即生效、不限积分；审计记在那个工作空间", async () => {
  const w = await workspace();
  const noReason = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "internal" });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.json.error, "请填写原因");
  const blank = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "internal", reason: "   " });
  assert.equal(blank.status, 400);

  // 先把积分用光：免费版拦 Kumi 模型
  await updateRows("credit_balances", { workspaceId: w.ws }, { included: 0, usedThisPeriod: 500_000 });
  await assert.rejects(C.canStart(w.ctx, { managed: true, tier: "economy" }), (e: any) => e.status === 402);

  const r = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "internal", reason: "公司内部团队" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.subscription.plan, "internal");
  assert.equal(r.json.subscription.status, "active");
  assert.equal(r.json.subscription.entitlements.monthlyCredits, null);
  const row = await findRow("billing_subscriptions", { workspaceId: w.ws });
  assert.equal(row.plan, "internal");
  assert.equal(row.interval, "none");
  assert.equal(row.channel, "none");
  // 立即生效：权益缓存已清，旗舰档与余额都不拦
  assert.equal((await S.entitlements(w.ws)).apps, null);
  await C.canStart(w.ctx, { managed: true, tier: "flagship" });
  const a = await audits(w.ws, "billing.subscription.admin_update");
  assert.equal(a.length, 1);
  assert.equal(a[0].userId, ADMIN);
  assert.equal(a[0].detail.reason, "公司内部团队");
  assert.equal(a[0].detail.from.plan, "free");
  assert.equal(a[0].detail.to.plan, "internal");
  // 列表里显示「不限」
  const list = await admin(`/workspaces?q=${w.ws}`);
  assert.equal(list.json[0].plan, "internal");
  assert.equal(list.json[0].total, null);
});

test("改成「客户工作空间」带权益覆盖；未知的权益键 400；从「内部」改回来本周期积分按剩余比例", async () => {
  const w = await workspace({ plan: "internal" });
  await updateRows("credit_balances", { workspaceId: w.ws }, { monthly: 0, included: 0, overdraftLimit: 1e15 });
  const bad = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "agency_client", overrides: { nope: 1 }, reason: "合同" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.details.problems[0].message, "没有这项权益：{key}");
  const badValue = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "agency_client", overrides: { apps: -1 }, reason: "合同" });
  assert.equal(badValue.status, 400);

  const r = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "agency_client", interval: "month", seats: 4, periodEnd: NOW + 30 * DAY, overrides: { apps: 12, evals: false }, reason: "代理商合同 A-001" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.subscription.plan, "agency_client");
  assert.equal(r.json.subscription.seats, 4);
  assert.equal(r.json.subscription.periodEnd, NOW + 30 * DAY);
  assert.deepEqual(r.json.subscription.price, { currency: "CNY", base: 69_900, extraSeat: 19_900 });
  assert.deepEqual(r.json.overrides, { apps: 12, evals: false });
  assert.equal(r.json.planEntitlements.apps, 5);
  const ent = await S.entitlements(w.ws);
  assert.equal(ent.apps, 12);
  assert.equal(ent.evals, false);
  assert.equal(ent.monthlyCredits, 8000);
  // 从内部改过来：本周期套餐包含 = 8,000 × 剩余比例（26 / 31 天），不是 0 也不是不限
  const b = await C.balanceView(w.ws);
  assert.equal(b.included, Math.ceil((8000 * 26) / 31));
  // 清空覆盖
  const clear = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "agency_client", overrides: null, reason: "合同改了" });
  assert.deepEqual(clear.json.overrides, {});
  assert.equal(clear.json.subscription.seats, 4, "没传的字段保持原样");
});

test("用银行卡按期自动付款的工作空间：套餐、周期、席位不能在这里改（409），权益覆盖可以", async () => {
  const w = await workspace();
  await updateRows("billing_subscriptions", { workspaceId: w.ws }, { plan: "pro", interval: "month", channel: "stripe", subscriptionRef: "sub_x", status: "active" });
  S.invalidateEntitlements(w.ws);
  const r = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "internal", reason: "x" });
  assert.equal(r.status, 409);
  const ok = await admin(`/workspaces/${w.ws}`, "PUT", { plan: "pro", overrides: { apps: 30 }, reason: "大客户" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await S.entitlements(w.ws)).apps, 30);
});

test("发放 / 扣回积分：原因必填；余额与流水；默认 12 个月有效；审计", async () => {
  const w = await workspace();
  assert.equal((await admin(`/workspaces/${w.ws}/grant`, "POST", { credits: 1000 })).status, 400);
  assert.equal((await admin(`/workspaces/${w.ws}/grant`, "POST", { credits: -5, reason: "x" })).status, 400);
  const g = await admin(`/workspaces/${w.ws}/grant`, "POST", { credits: 1000, reason: "活动补偿" });
  assert.equal(g.status, 200, g.text);
  assert.equal(g.json.purchased, 1000);
  assert.equal(g.json.available, 1500);
  const grant = (await findRows("credit_grants", { workspaceId: w.ws, kind: "grant" }))[0];
  assert.equal(Number(grant.expiresAt), NOW + 365 * DAY);
  assert.equal(grant.by, ADMIN);
  const c = await admin(`/workspaces/${w.ws}/clawback`, "POST", { credits: 300, reason: "发多了" });
  assert.equal(c.status, 200, c.text);
  assert.equal(c.json.available, 1200);
  const ledger = await findRows("credit_ledger", { workspaceId: w.ws });
  assert.ok(ledger.some((l: any) => l.reason === "grant" && Number(l.delta) === 1_000_000 && l.note === "活动补偿"));
  assert.ok(ledger.some((l: any) => l.reason === "clawback" && Number(l.delta) === -300_000));
  assert.equal((await audits(w.ws, "billing.credits.grant"))[0].detail.reason, "活动补偿");
  assert.equal((await audits(w.ws, "billing.credits.clawback"))[0].detail.credits, 300);
  // 详情：本周期发放、最近的积分变动
  const d = await admin(`/workspaces/${w.ws}`);
  assert.equal(d.json.balance.available, 1200);
  assert.ok(d.json.grantedThisPeriod >= 1000);
  const reasons = d.json.ledger.map((l: any) => l.reason);
  assert.ok(reasons.includes("grant") && reasons.includes("clawback") && !reasons.includes("usage"), reasons.join());
});

test("登记线下账单 → 确认到账 → 订阅生效、积分到账（复用 B5 的 markInvoicePaid）；作废与发票号码", async () => {
  const w = await workspace();
  const inv = await admin(`/workspaces/${w.ws}/invoices`, "POST", { currency: "JPY", subtotal: 24_800, tax: 2_480, externalNumber: "INV-0001", applies: { type: "subscription", plan: "starter", interval: "month" }, reason: "請求書" });
  assert.equal(inv.status, 201, inv.text);
  // 「待确认到账」筛选能找到
  const awaiting = await admin("/workspaces?filter=awaiting");
  assert.ok(awaiting.json.some((r: any) => r.id === w.ws && r.awaiting));
  const paid = await admin(`/invoices/${inv.json.id}/paid`, "POST", { channelRef: "振込 0001" });
  assert.equal(paid.status, 200, paid.text);
  const row = await findRow("billing_subscriptions", { workspaceId: w.ws });
  assert.equal(row.plan, "starter");
  assert.equal(row.status, "active");
  S.invalidateEntitlements(w.ws);
  assert.ok((await C.balanceView(w.ws)).available >= 10_000);
  assert.equal((await admin(`/invoices/${inv.json.id}/paid`, "POST", {})).status, 409);
  // 发票号码
  const tax = await admin(`/invoices/${inv.json.id}/tax`, "PUT", { number: "T-2026-0001", reason: "已开具" });
  assert.equal(tax.status, 200, tax.text);
  assert.equal(tax.json.taxInvoice.number, "T-2026-0001");
  assert.equal((await audits(w.ws, "billing.invoice.tax")).length, 1);
  // 作废：只能作废未付的；原因必填
  const inv2 = await admin(`/workspaces/${w.ws}/invoices`, "POST", { currency: "JPY", subtotal: 1000, reason: "追加" });
  assert.equal((await admin(`/invoices/${inv2.json.id}/void`, "POST", {})).status, 400);
  const v = await admin(`/invoices/${inv2.json.id}/void`, "POST", { reason: "开错了" });
  assert.equal(v.status, 200, v.text);
  assert.equal(v.json.status, "void");
  assert.equal((await admin(`/invoices/${inv.json.id}/void`, "POST", { reason: "x" })).status, 409);
  assert.equal((await audits(w.ws, "billing.invoice.void"))[0].detail.reason, "开错了");
});

test("搜索按名称 / id / 所有者邮箱；筛选「逾期」「已暂停」；恢复 Kumi 模型（原因必填、写审计）", async () => {
  const a = await workspace({ name: "Acme 品牌旗舰店", email: "Owner.Acme@Brand.co.jp" });
  const b = await workspace({ name: "别的空间" });
  const names = async (q: string, filter = "all") => (await admin(`/workspaces?q=${encodeURIComponent(q)}&filter=${filter}`)).json.map((r: any) => r.id);
  assert.deepEqual(await names("acme 品牌"), [a.ws]);
  assert.deepEqual(await names(a.ws), [a.ws]);
  assert.deepEqual(await names("owner.acme@brand"), [a.ws]);
  const row = (await admin(`/workspaces?q=${encodeURIComponent("owner.acme")}`)).json[0];
  assert.equal(row.ownerEmail, "Owner.Acme@Brand.co.jp");
  assert.equal(row.plan, "free");
  assert.equal(row.total, 500);

  await updateRows("billing_subscriptions", { workspaceId: b.ws }, { status: "past_due", pastDueSince: NOW - DAY });
  assert.ok((await names("", "past_due")).includes(b.ws));
  assert.ok(!(await names("", "past_due")).includes(a.ws));

  await updateRows("credit_balances", { workspaceId: a.ws }, { pausedAt: NOW - 3600_000, pausedReason: "velocity" });
  assert.deepEqual(await names("", "paused"), [a.ws]);
  await assert.rejects(C.canStart(a.ctx, { managed: true, tier: "economy" }), (e: any) => e.code === "models_paused");
  assert.equal((await admin(`/workspaces/${a.ws}/resume-models`, "POST", {})).status, 400);
  const r = await admin(`/workspaces/${a.ws}/resume-models`, "POST", { reason: "核实是正常的批量分析" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.paused, null);
  await C.canStart(a.ctx, { managed: true, tier: "economy" });
  assert.equal((await audits(a.ws, "billing.models.resume"))[0].detail.pausedReason, "velocity");
  assert.equal((await admin(`/workspaces/${a.ws}/resume-models`, "POST", { reason: "again" })).status, 409);
  assert.deepEqual(await names("", "paused"), []);
});

test("validateCatalogData 拒绝负价格、缺币种、未知权益键；版本号与重复版本", async () => {
  assert.ok(validateCatalogData("plan", "pro", { prices: { CNY: { month: { currency: "CNY", base: -1, extraSeat: null } } } }).length);
  assert.ok(validateCatalogData("plan", "pro", { entitlements: { nope: 1 } }).length);
  assert.ok(validateCatalogData("pack", "pack_x", { credits: 100, prices: {}, validDays: 30 }).length);
  assert.ok(validateCatalogData("pack", "pack_x", { credits: 100, prices: { EUR: 100 }, validDays: 30 }).length);
  const neg = await admin("/catalog", "POST", { kind: "pack", key: "pack_x", version: "v1", data: { credits: 100, prices: { CNY: -5 }, validDays: 30 } });
  assert.equal(neg.status, 400);
  assert.ok(neg.json.details.problems.length >= 1);
  assert.equal((await admin("/catalog", "POST", { kind: "pack", key: "pack_x", version: "bad version!", data: { credits: 1, prices: { CNY: 1 }, validDays: 1 } })).status, 400);
  assert.equal((await admin("/catalog", "POST", { kind: "plan", key: "pro", version: "2026-10", data: {} })).status, 409, "默认版本号不能再用");
  assert.equal((await admin("/catalog", "POST", { kind: "pack", key: "pack_v", version: "v1", data: { credits: 1, prices: { CNY: 100 }, validDays: 1 } })).status, 201);
  assert.equal((await admin("/catalog", "POST", { kind: "pack", key: "pack_v", version: "v1", data: { credits: 1, prices: { CNY: 100 }, validDays: 1 } })).status, 409);
});

test("价目：新建积分包 → 上架（原因必填）后能买；下架默认积分包；同一键只有一个上架版本（并发两个上架也只留一个）；审计记在操作人的工作空间", async () => {
  const created = await admin("/catalog", "POST", { kind: "pack", key: "pack_50k", version: "2026-12", data: { credits: 50_000, prices: { CNY: 210_000, JPY: 45_000, USD: 29_000 }, validDays: 365 }, note: "年末活动" });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.status, "draft");
  assert.ok(!(await Cat.creditPacks("CNY")).some((p) => p.id === "pack_50k"), "草稿不卖");
  assert.equal((await admin(`/catalog/${created.json.id}/status`, "PUT", { status: "active" })).status, 400);
  const on = await admin(`/catalog/${created.json.id}/status`, "PUT", { status: "active", reason: "年末活动开始" });
  assert.equal(on.status, 200, on.text);
  assert.ok((await Cat.creditPacks("CNY")).some((p) => p.id === "pack_50k" && p.credits === 50_000));

  // 下架代码默认的 10 万积分包：用合成 id
  const off = await admin("/catalog/default:pack:pack_100k/status", "PUT", { status: "retired", reason: "不再销售" });
  assert.equal(off.status, 200, off.text);
  assert.ok(!(await Cat.creditPacks("CNY")).some((p) => p.id === "pack_100k"));
  const listing = await admin("/catalog");
  const g = listing.json.packs.find((p: any) => p.key === "pack_100k");
  assert.equal(g.current, null);
  // 再上架
  assert.equal((await admin("/catalog/default:pack:pack_100k/status", "PUT", { status: "active", reason: "恢复销售" })).status, 200);
  assert.ok((await Cat.creditPacks("CNY")).some((p) => p.id === "pack_100k"));

  // 同一个积分包的两个新版本并发上架：最后只有一个上架
  const v1 = await admin("/catalog", "POST", { kind: "pack", key: "pack_50k", version: "2027-01", data: { credits: 50_000, prices: { CNY: 200_000 }, validDays: 365 } });
  const v2 = await admin("/catalog", "POST", { kind: "pack", key: "pack_50k", version: "2027-02", data: { credits: 50_000, prices: { CNY: 190_000 }, validDays: 365 } });
  const [r1, r2] = await Promise.all([
    admin(`/catalog/${v1.json.id}/status`, "PUT", { status: "active", reason: "调价" }),
    admin(`/catalog/${v2.json.id}/status`, "PUT", { status: "active", reason: "调价" }),
  ]);
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r2.status, 200, r2.text);
  const rows = await findRows("billing_catalog", { kind: "pack", key: "pack_50k", status: "active" });
  assert.equal(rows.length, 1);
  // 同一个草稿并发上架两次：只成功一次
  const v3 = await admin("/catalog", "POST", { kind: "pack", key: "pack_50k", version: "2027-03", data: { credits: 50_000, prices: { CNY: 180_000 }, validDays: 365 } });
  const both = await Promise.all([1, 2].map(() => admin(`/catalog/${v3.json.id}/status`, "PUT", { status: "active", reason: "调价" })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await findRows("billing_catalog", { kind: "pack", key: "pack_50k", status: "active" })).length, 1);
  // 下架：只能下架上架中的
  assert.equal((await admin(`/catalog/${v1.json.id}/status`, "PUT", { status: "retired", reason: "x" })).status, 409);
  const saves = await audits(ADMIN_WS, "billing.catalog.save");
  assert.ok(saves.some((a) => a.detail.key === "pack_50k" && a.detail.version === "2026-12"));
  const statuses = await audits(ADMIN_WS, "billing.catalog.status");
  assert.ok(statuses.some((a) => a.detail.key === "pack_100k" && a.detail.status === "retired" && a.detail.reason === "不再销售"));
});

test("改内部套餐的权益：新建版本 → 上架后「内部」工作空间立即生效；再上架默认版本回到原值", async () => {
  const w = await workspace({ plan: "internal" });
  assert.equal((await S.entitlements(w.ws)).apps, null);
  const v = await admin("/catalog", "POST", { kind: "plan", key: "internal", version: "2026-10-b", data: { entitlements: { apps: 3 } } });
  assert.equal(v.status, 201, v.text);
  assert.equal((await S.entitlements(w.ws)).apps, null, "草稿不生效");
  assert.equal((await admin(`/catalog/${v.json.id}/status`, "PUT", { status: "active", reason: "限制内部空间的应用数" })).status, 200);
  assert.equal((await S.entitlements(w.ws)).apps, 3);
  const listing = await admin("/catalog");
  const g = listing.json.plans.find((p: any) => p.key === "internal");
  assert.equal(g.current, "2026-10-b");
  assert.equal(g.versions[0].version, "2026-10-b");
  assert.equal(g.versions[0].resolved.entitlements.apps, 3);
  assert.ok(g.versions.some((x: any) => x.isDefault && x.status === "retired"));
  // 回到默认版本
  assert.equal((await admin("/catalog/default:plan:internal/status", "PUT", { status: "active", reason: "恢复" })).status, 200);
  assert.equal((await S.entitlements(w.ws)).apps, null);
  // 付费套餐的新版本只影响新购买：已订阅的按订阅上的版本
  const p = await workspace({ plan: "pro" });
  await updateRows("billing_subscriptions", { workspaceId: p.ws }, { interval: "month" });
  const pv = await admin("/catalog", "POST", { kind: "plan", key: "pro", version: "2027-01", data: { entitlements: { apps: 99 } } });
  await admin(`/catalog/${pv.json.id}/status`, "PUT", { status: "active", reason: "新版本" });
  S.invalidateEntitlements(p.ws);
  assert.equal((await S.entitlements(p.ws)).apps, 20);
  assert.equal((await Cat.planAt("pro")).entitlements.apps, 99);
});

test("界面契约：平台管理分区多了「订阅」（#/subscriptions）；权益表格列出 Entitlements 的全部键且都有中文名", async () => {
  const { settingsSections } = await import("../src/features/settings/nav.ts");
  const { parseHash, toHash } = await import("../src/app/routes.ts");
  assert.deepEqual(settingsSections("owner", true)[1].items, ["store", "subscriptions", "quality"]);
  assert.equal(settingsSections("owner", false).length, 1);
  assert.deepEqual(parseHash("#/subscriptions"), { name: "subscriptions" });
  assert.equal(toHash({ name: "subscriptions" }), "#/subscriptions");
  const { ENTITLEMENT_FIELDS } = await import("../shared/billing/entitlements.ts");
  const { PLANS, PLAN_VERSION } = await import("../shared/billing/plans.ts");
  assert.deepEqual(ENTITLEMENT_FIELDS.map((f) => f.key).sort(), Object.keys(PLANS[`internal@${PLAN_VERSION}`].entitlements).sort());
  assert.ok(ENTITLEMENT_FIELDS.every((f) => /[一-鿿]/.test(f.label) || f.label === "API Key"));
});

test("设置页的「订阅」：平台管理员看到列表与第二块「价目」（不另开分区）；不是平台管理员看到说明", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement: h } = await import("react");
  const { SettingsPage } = await import("../src/features/settings/SettingsPage.tsx");
  const data = (admin: boolean) => ({ workspace: { id: "w", name: "W", role: "owner" }, user: { id: "u" }, resources: [], isPlatformAdmin: admin }) as any;
  const html = renderToStaticMarkup(h(SettingsPage, { tab: "subscriptions", data: data(true), refresh: async () => {} }));
  assert.match(html, /aria-current="page"[^>]*>订阅</);
  assert.match(html, /data-admin-section="workspaces"/);
  assert.match(html, /data-admin-section="catalog"/);
  assert.match(html, /新版本只影响新购买，已订阅的按原价到续约/);
  assert.doesNotMatch(html, /internal|webhook|毫积分/i);
  const no = renderToStaticMarkup(h(SettingsPage, { tab: "subscriptions", data: data(false), refresh: async () => {} }));
  assert.match(no, /只有平台管理员可以管理订阅/);
});

test("风控：抽屉显示因拒付列入黑名单的卡；平台管理员收到的计费通知点开去「订阅」并打开那个工作空间", async () => {
  const w = await workspace();
  await insertRow("trial_claims", { key: "card:fp_adm_1", workspaceId: w.ws, userId: w.userId, at: NOW });
  await insertRow("trial_claims", { key: "card_block:fp_adm_1", workspaceId: w.ws, userId: "stripe", at: NOW });
  const d = await admin(`/workspaces/${w.ws}`);
  assert.deepEqual(d.json.cards, { bound: 1, blocked: 1 });
  const { notificationTarget } = await import("../src/app/notifications.ts");
  const { toHash, parseHash } = await import("../src/app/routes.ts");
  const target = notificationTarget({ kind: "billing", assetId: null, assetAvailable: false, data: { event: "models_paused", admin: true, workspaceId: w.ws, wsName: "x" } } as any);
  assert.deepEqual(target, { name: "subscriptions", ws: w.ws });
  assert.deepEqual(parseHash(toHash(target!)), target);
  assert.deepEqual(notificationTarget({ kind: "billing", assetId: null, assetAvailable: false, data: { event: "models_paused" } } as any), { name: "settings", tab: "billing" });
});
