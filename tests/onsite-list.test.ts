/**
 * 站内触达的列表与各处入口要的接口（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 30；server/onsite/list.ts、sitecheck.ts precheckSite）：
 * 资产库专用列 / 发布页小节 / 本体人群 / 档案详情共用的列表与筛选（只给看得到的）、档案状态与能不能新建、复制为新草稿、
 * 新建对话框里先检测客户站（不写库）、新建后第一次生成把名字换成标题。假 Ptengine 后端 + 本机假客户站；不调 Ptengine 写接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ONSITE_V5;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("onsite-list");
await import("../server/assets/hooks");
const app = await startApp();

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages, Assets } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const NET = await import("../server/network.ts");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

// 客户站：brand-uk.com 是公网地址，请求改到本机假站点
const { lookup } = await import("node:dns/promises");
NET._setDnsLookupForTests(async (host) => (/brand-(uk|jp)\.com$/.test(host) ? [{ address: "93.184.216.34", family: 4 }] : lookup(host, { all: true })));
const pages: Record<string, string> = {};
const site = http.createServer((req, res) => {
  const body = pages[req.url ?? "/"];
  if (body === undefined) return void res.writeHead(404).end("nope");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
});
await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
const port = (site.address() as { port: number }).port;
NET._setUrlRewriteForTests((u) => u.replace(/^https:\/\/shop\.brand-(uk|jp)\.com/, `http://127.0.0.1:${port}`));
after(async () => {
  NET._setUrlRewriteForTests(undefined);
  NET._setDnsLookupForTests(undefined);
  _setCompleteOnceForTests(null);
  await new Promise<void>((r) => site.close(() => r()));
  await stopInflightRuns();
  await app.close();
  await backend.close();
  await teardownTestDb();
});

let seq = 0;
async function seedProfile(name: string, domains: string[]): Promise<{ id: string; sid: string }> {
  const sid = `ol${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: "Europe/London" });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}
const uk = await seedProfile("英国站", ["brand-uk.com"]);
const jp = await seedProfile("日本站", ["brand-jp.com"]);
const create = async (body: Record<string, unknown>) => {
  const r = await app.request("/onsite-messages", "POST", body);
  assert.equal(r.status, 200, r.text);
  return r.body as { id: string; name: string };
};
const list = async (q = "", as?: { cookie: string }) => {
  const r = await app.request(`/onsite-messages${q}`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body.items as any[];
};

test("list filters and visibility：看得到的全部、按更新时间倒序；档案 / 状态 / 页面 / 人群筛选；私有的别人看不到；名字、页面、建的人一起给", async () => {
  assert.deepEqual(await list(), []);
  const a = await create({ start: "sentence", brief: "给第一次来的人免运费", target: { url: "https://shop.brand-uk.com/a" }, form: "sticky_bar" });
  const b = await create({ start: "sentence", brief: "春季干燥", target: { url: "https://shop.brand-jp.com/b" } });
  const c = await create({ start: "sentence", brief: "回访提醒", target: { url: "https://shop.brand-uk.com/c" } });
  const all = await list();
  assert.deepEqual(all.map((i) => i.id), [c.id, b.id, a.id]);
  const first = all.find((i) => i.id === a.id)!;
  assert.equal(first.form, "sticky_bar");
  assert.equal(first.profile.name, "英国站");
  assert.equal(first.createdBy.id, owner);
  assert.equal(first.rules.pages[0].value, "https://shop.brand-uk.com/a");
  assert.deepEqual(first.audience, { source: "all" });
  assert.equal((await list(`?profileId=${jp.id}`)).length, 1);
  await repo(OnsiteMessages).update({ id: c.id }, { status: "stopped" });
  assert.deepEqual((await list("?status=stopped")).map((i) => i.id), [c.id]);
  assert.equal((await list("?status=draft")).length, 2);
  assert.equal((await app.request("/onsite-messages?status=bogus", "GET")).status, 400);
  // 人群筛选：本体人群或画像关联到这个对象的
  await repo(OnsiteMessages).update({ id: b.id }, { audience: JSON.stringify({ source: "persona", persona: { planId: "p1", name: "春季干燥" }, segment: { ontologyId: "o1", oid: "seg-x" } }) });
  assert.deepEqual((await list("?segment=seg-x")).map((i) => i.id), [b.id]);
  assert.equal((await list("?segment=seg-x"))[0].segmentName, null, "对象不在：不写名字");
  // 页面筛选：只认规则里的 Kumi 页
  await repo(OnsiteMessages).update({ id: a.id }, { pageRefs: JSON.stringify(["lp-1"]) });
  assert.deepEqual((await list("?pageId=lp-1")).map((i) => i.id), [a.id]);
  // 可见范围：默认工作空间成员可查看；改成私有后别人看不到
  const member = await app.addMember("member");
  assert.equal((await list("", member)).length, 3);
  await repo(Assets).update({ id: a.id }, { visibility: "private" });
  assert.deepEqual((await list("", member)).map((i) => i.id).sort(), [b.id, c.id].sort());
  await repo(Assets).update({ id: a.id }, { visibility: "view" });
});

test("profiles and duplicate：档案连接与套餐、能不能新建；复制为新草稿带上人群规则与创意", async () => {
  const p = await app.request("/onsite-messages/profiles", "GET");
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.canCreate, true);
  assert.deepEqual(p.body.items.map((x: any) => [x.name, x.status, x.plan]).sort(), [["日本站", "ok", "ok"], ["英国站", "ok", "ok"]]);
  await repo(PtengineProfiles).update({ id: jp.id }, { status: "reconnect" });
  const viewer = await app.addMember("viewer");
  const pv = await app.request("/onsite-messages/profiles", "GET", undefined, viewer);
  assert.equal(pv.body.canCreate, false);
  assert.equal(pv.body.items.find((x: any) => x.id === jp.id).status, "reconnect");
  await repo(PtengineProfiles).update({ id: jp.id }, { status: "connected" });

  const d = await create({ start: "sentence", brief: "离开时提醒", target: { url: "https://shop.brand-uk.com/d" } });
  // 创意写一笔、规则改一处，再复制
  const cv = await app.request(`/onsite-messages/${d.id}/creative`, "GET");
  assert.equal(cv.status, 200, cv.text);
  const w = await app.request(`/onsite-messages/${d.id}/creative`, "PUT", { baseRev: 0, source: cv.body.source, envelope: cv.body.envelope });
  assert.equal(w.status, 200, w.text);
  const view = (await app.request(`/onsite-messages/${d.id}`, "GET")).body;
  const t = await app.request(`/onsite-messages/${d.id}/targeting`, "PUT", { baseUpdatedAt: view.updatedAt, rules: { ...view.rules, frequency: "per_visitor" }, audience: { source: "condition", conditions: [{ field: "visitor", is: "new" }] } });
  assert.equal(t.status, 200, t.text);
  const dup = await app.request(`/onsite-messages/${d.id}/duplicate`, "POST", {});
  assert.equal(dup.status, 200, dup.text);
  assert.notEqual(dup.body.id, d.id);
  assert.equal(dup.body.status, "draft");
  assert.match(dup.body.name, /（副本）$/);
  assert.equal(dup.body.rules.frequency, "per_visitor");
  assert.deepEqual(dup.body.audience, { source: "condition", conditions: [{ field: "visitor", is: "new" }] });
  assert.equal(dup.body.creativeRev, 1, "创意一起带过去（一笔修订）");
  assert.equal((await app.request(`/onsite-messages/${d.id}/duplicate`, "POST", {}, viewer)).status, 403);
});

test("site precheck before create：网址落到哪个档案、找没找到它的追踪代码；不在采集范围给候选；选的档案不在候选里拒绝；不写库", async () => {
  _resetRateLimitsForTests();
  pages["/found"] = `<html><head><script src="https://js.ptengine.jp/${uk.sid}.js"></script></head><body>hi</body></html>`;
  pages["/missing"] = `<html><head><script async src="https://www.googletagmanager.com/gtm.js?id=GTM-ABC123"></script></head></html>`;
  const rows = await repo(OnsiteMessages).count({ where: { workspaceId: ws } });
  const f = await app.request("/onsite-messages/site-check", "POST", { url: "https://shop.brand-uk.com/found" });
  assert.equal(f.status, 200, f.text);
  assert.equal(f.body.profile.id, uk.id);
  assert.equal(f.body.via, "covered");
  assert.equal(f.body.outcome, "found");
  const m = await app.request("/onsite-messages/site-check", "POST", { url: "https://shop.brand-uk.com/missing" });
  assert.deepEqual([m.body.outcome, m.body.tagManager], ["missing", true]);
  // 谁都不覆盖：不抓页面，给候选让人选；选了候选里的再检测
  const n = await app.request("/onsite-messages/site-check", "POST", { url: "https://www.other-shop.example/" });
  assert.equal(n.status, 200, n.text);
  assert.deepEqual([n.body.profile, n.body.via, n.body.outcome, n.body.candidates.length], [null, null, null, 2]);
  assert.equal((await app.request("/onsite-messages/site-check", "POST", { url: "https://www.other-shop.example/", profileId: "nope" })).status, 400);
  assert.equal((await app.request("/onsite-messages/site-check", "POST", { url: "ftp://x" })).status, 400);
  assert.equal(await repo(OnsiteMessages).count({ where: { workspaceId: ws } }), rows, "不写库");
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request("/onsite-messages/site-check", "POST", { url: "https://shop.brand-uk.com/found" }, viewer)).status, 403);
});

test("first generation renames to the headline：新建后第一次生成，名字换成 AI 写的标题；再生成不改名", async () => {
  const d = await create({ start: "sentence", brief: "对第一次来的人说免运费", target: { url: "https://shop.brand-uk.com/g" } });
  const reply = (headline: string) =>
    JSON.stringify({ headline, body: "首单免运费", cta: "去逛逛", dismiss: "先不用", rules: { start: { kind: "delay", seconds: 3 }, frequency: "per_visit", device: "all", placement: "center" }, basis: "第一次来的人最在意运费", evidence: [] });
  let n = 0;
  _setCompleteOnceForTests(async () => reply(n++ === 0 ? "首单免运费" : "运费我们出"));
  const g = await app.request(`/onsite-messages/${d.id}/generate`, "POST", { baseRev: 0 });
  assert.equal(g.status, 200, g.text);
  assert.equal((await repo(Assets).findOneBy({ id: d.id }))!.name, "首单免运费");
  const g2 = await app.request(`/onsite-messages/${d.id}/generate`, "POST", { baseRev: g.body.rev });
  assert.equal(g2.status, 200, g2.text);
  assert.equal((await repo(Assets).findOneBy({ id: d.id }))!.name, "首单免运费", "再生成不改名");
});

test("sentence start restates audience before generating：一句话起点先复述（人群 / 形式 / 位置）；本体人群按编号、条件过 schema、没说对谁写明全部访客；不合格让模型重来一次", async () => {
  const { parseInterpretation } = await import("../server/onsite/interpret.ts");
  const items = [{ ref: { ontologyId: "o1", oid: "seg-meta" }, name: "Meta 广告新访客", rule: null, segmentId: "ug-meta" }];
  const seg = parseInterpretation('{"segment":"seg-meta","conditions":null,"form":"sticky_bar","placement":"top","reason":"首次来的 Meta 广告访客"}', items);
  assert.ok(seg.ok && seg.value.audience.source === "segment" && seg.value.segmentName === "Meta 广告新访客" && seg.value.form === "sticky_bar");
  const cond = parseInterpretation('{"segment":null,"conditions":[{"field":"visitor","is":"new"},{"field":"source","op":"is","values":["ad"]}],"form":"popup","placement":"center","reason":"新访客"}', items);
  assert.ok(cond.ok && cond.value.audience.source === "condition");
  const all = parseInterpretation('{"segment":null,"conditions":null,"form":"popup","placement":"bottom_right","reason":"没说对谁"}', items);
  assert.ok(all.ok && all.value.audience.source === "all");
  assert.equal(parseInterpretation('{"segment":"nope","form":"popup","placement":"center","reason":"x"}', items).ok, false);
  assert.equal(parseInterpretation('{"segment":null,"form":"popup","placement":"top","reason":"x"}', items).ok, false, "位置与形式对不上");
  assert.equal(parseInterpretation('{"conditions":[{"field":"utm_source","op":"is","values":[]}],"form":"popup","placement":"center","reason":"x"}', items).ok, false);
  // 接口：第一次不合格、第二次合格；只读不写库
  let n = 0;
  _setCompleteOnceForTests(async () => (n++ === 0 ? '{"segment":"bogus","form":"popup","placement":"center","reason":"x"}' : '{"segment":null,"conditions":[{"field":"visitor","is":"new"}],"form":"sticky_bar","placement":"top","reason":"第一次来的人"}'));
  const rows = await repo(OnsiteMessages).count({ where: { workspaceId: ws } });
  const r = await app.request("/onsite-messages/interpret", "POST", { brief: "给第一次来的人一个免运费的顶部条", profileId: uk.id });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.audience.source, r.body.form, r.body.placement, n], ["condition", "sticky_bar", "top", 2]);
  assert.equal(await repo(OnsiteMessages).count({ where: { workspaceId: ws } }), rows);
  _setCompleteOnceForTests(null);
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request("/onsite-messages/interpret", "POST", { brief: "x" }, viewer)).status, 403);
});
