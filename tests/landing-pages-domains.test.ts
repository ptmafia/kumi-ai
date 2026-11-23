/**
 * 落地页发布到客户自定义域名与 Ptengine 追踪代码注入（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 5；设计 2026-11-22-domains.md §3.3、§3.5、§3.6、§3.7）。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 本进程里的分发 Worker（tests/helpers/fake-edge.ts，request(url) 直接打客户域名）。
 * sqlite 与 pg 都跑。双节点并发在 tests/landing-pages-domains-cluster.test.ts（只在 pg）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-lp-domains-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "lp-dom-token", accountId: "acc-lp-dom", namespace: "ns-lp-dom", zoneId: "zone-lp-dom", kvNamespace: "kv-lp-dom" };
const TARGET = "domains.kumi-lpdom.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-lpdom.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("lp-domains");
await import("../server/assets/hooks");
const app = await startApp();
const edge = await startFakeEdge(fake, "lp-dom-secret");
const { handlePublicModules } = await import("../server/modules/public-router.ts");
// /s/* 页面（生产里由 server/index.ts 交给 public-router）
const pages = createServer((req, res) => {
  void (async () => {
    if (!(await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost")))) res.writeHead(404).end();
  })();
});
await new Promise<void>((r) => pages.listen(0, "127.0.0.1", r));
const pagesBase = `http://127.0.0.1:${(pages.address() as any).port}`;
after(async () => {
  await stopInflightRuns();
  await app.close();
  await edge.close();
  await fake.close();
  await new Promise<void>((r) => pages.close(() => r()));
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, LandingPages, LandingPageVersions, PtengineProfiles, Assets } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
/** 页面的边缘脚本（按页面 id 稳定） */
const sc = (p: { id: string }) => pageScriptName(p.id);

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const dns: Record<string, unknown> = {};
function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}
/** 添加并走到「已连接」 */
async function activeDomain(host: string, profileAssetId: string | null = null): Promise<string> {
  const r = await app.request("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  prove(host);
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
async function seedProfile(name: string, status = "connected"): Promise<{ id: string; sid: string }> {
  const sid = `s${Math.random().toString(36).slice(2, 10)}`;
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status, domain: "" });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "acc", accountUid: "uid", accountEmail: "ops@example.test", timeZone: "Asia/Tokyo",
    domains: "[]", status, statusReason: status === "connected" ? null : "token_expired", secret: encrypt("tok"), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}
/** 新建一页并放进一段能认出来的标题（空白页有阻止发布项） */
async function newPage(name: string): Promise<{ id: string; slug: string }> {
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const container = core.parse(r.body.draft).querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const ops = applyOps(r.body.draft, [{ op: "insert", parentId: container, index: 0, html: `<h1 data-pt-type="text" class="text-2xl">${name}</h1>` }] as any);
  assert.ok(ops.ok, JSON.stringify(ops));
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: (ops as any).source });
  assert.equal(s.status, 200, s.text);
  return { id: r.body.id as string, slug: r.body.slug as string };
}
const publish = (id: string, body: Record<string, unknown> = {}, as?: { cookie?: string }) => app.request(`/landing-pages/${id}/publish`, "POST", body, as);
/** KV 路径表（路由值 { script, noindex?, lastmod? } 摊成脚本名，便于比对；raw 是原值，v 是 metadata 里的版本） */
const kv = (host: string) => {
  const v = fake.kvGet(`host:${host}`);
  if (v === undefined) return undefined;
  const raw = JSON.parse(v);
  return { ...raw, raw, v: fake.kvMeta(`host:${host}`)?.v, routes: Object.fromEntries(Object.entries(raw.routes as Record<string, { script: string }>).map(([k, r]) => [k, r.script])) };
};
const rowOf = async (id: string) => (await repo(LandingPages).findOneBy({ id }))!;
const siteHtml = (p: { id: string }) => fake.fetchApp(sc(p), "/")!;
/** 应用发布地址（路径形式，经分发 Worker 的 alias 分支） */
const appsAddr = (slug: string, sub = "") => edge.request(`http://127.0.0.1/lp-${slug}/${sub}`);
const setSwitch = async (enabled: boolean) => assert.equal((await app.request("/settings/publish", "PATCH", { enabled })).status, 200);
const count = (s: string, needle: string) => s.split(needle).length - 1;
async function drain(): Promise<void> {
  for (let i = 0; i < 50 && (await _tickSchedulerOnce(T)) > 0; i++);
}
test("root and two subpaths do not cross：根 / 、/spring、/spring-sale 各出各的页面，根路径在库里存 /", async () => {
  const host = "lp.cross-a.com";
  const d = await activeDomain(host);
  const [a, b, c] = [await newPage("根页面甲"), await newPage("春季页乙"), await newPage("春促页丙")];
  const ra = await publish(a.id, { domainId: d, path: "" });
  assert.equal(ra.status, 200, ra.text);
  assert.equal(ra.body.url, `https://${host}/`);
  assert.equal(ra.body.host, "edge");
  assert.deepEqual(ra.body.domain, { id: d, host, path: "/" });
  assert.equal(ra.body.routes, "synced");
  assert.equal((await publish(b.id, { domainId: d, path: "spring/" })).status, 200);
  assert.equal((await publish(c.id, { domainId: d, path: "/spring-sale" })).status, 200);
  const A = await rowOf(a.id);
  assert.equal(A.path, "/");
  assert.equal(A.domainId, d);
  assert.equal(A.publishedUrl, `https://${host}/`);
  assert.equal((await rowOf(b.id)).publishedUrl, `https://${host}/spring/`);
  assert.deepEqual(kv(host).routes, { "/": sc(a), "/spring": sc(b), "/spring-sale": sc(c) });
  // 每条路由带线上那一版的发布时间（sitemap 的 lastmod）；没关收录的不带 noindex
  for (const r of Object.values(kv(host).raw.routes) as { noindex?: boolean; lastmod?: string }[]) {
    assert.match(r.lastmod!, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.equal(r.noindex, undefined);
  }
  assert.equal(kv(host).v, (await repo(Domains).findOneBy({ id: d }))!.routesRev);
  // 经分发 Worker 打客户地址
  const [x, y, z] = await Promise.all([edge.request(`https://${host}/`), edge.request(`https://${host}/spring/`), edge.request(`https://${host}/spring-sale/`)].map(async (p) => (await p).text()));
  assert.ok(x.includes("根页面甲") && !x.includes("春季页乙"), x.slice(0, 300));
  assert.ok(y.includes("春季页乙") && !y.includes("春促页丙"));
  assert.ok(z.includes("春促页丙"));
  assert.equal((await edge.request(`https://${host}/spring`)).status, 301);
  // 资产库里域名详情列出这三页
  const view = await app.request(`/domains/${d}`);
  assert.deepEqual(view.body.pages.map((p: any) => p.path).sort(), ["/", "/spring", "/spring-sale"]);
  // 页面记录带着域名与客户地址
  const rec = await app.request(`/landing-pages/${b.id}`);
  assert.deepEqual(rec.body.domain, { id: d, host, path: "/spring" });
  assert.equal(rec.body.planned.url, `https://${host}/spring/`);
});

test("canonical uses customer url：canonical、og:url 写客户地址；用户自填的 canonical 优先", async () => {
  const host = "lp.canon-a.com";
  const d = await activeDomain(host);
  const p = await newPage("规范地址页");
  assert.equal((await publish(p.id, { domainId: d, path: "/c" })).status, 200);
  const html = siteHtml(p).body;
  assert.ok(html.includes(`<link rel="canonical" href="https://${host}/c/">`), html.slice(0, 800));
  assert.ok(html.includes(`<meta property="og:url" content="https://${host}/c/">`));
  assert.equal((await app.request(`/landing-pages/${p.id}/settings`, "PUT", { settings: { seo: { canonical: "https://brand.example/main" } } })).status, 200);
  assert.equal((await publish(p.id)).status, 200);
  assert.ok(siteHtml(p).body.includes(`<link rel="canonical" href="https://brand.example/main">`));
  assert.equal((await rowOf(p.id)).publishedUrl, `https://${host}/c/`, "不传地址时照现在的绑定发布");
});

test("path conflict unique per domain：同一域名同一路径只给一个在线页面；别的域名同路径可以；下线的页面让出路径", async () => {
  const d1 = await activeDomain("lp.conflict-a.com");
  const d2 = await activeDomain("lp.conflict-b.com");
  const [a, b, c] = [await newPage("占位甲"), await newPage("抢位乙"), await newPage("别处丙")];
  assert.equal((await publish(a.id, { domainId: d1, path: "/sale" })).status, 200);
  const taken = await publish(b.id, { domainId: d1, path: "/sale/" });
  assert.equal(taken.status, 409, taken.text);
  assert.equal(taken.body.code, "lp_path_taken");
  assert.equal((await rowOf(b.id)).publishedVersion, null, "冲突时什么都没发出去");
  assert.equal(fake.scripts.has(sc(b)), false);
  assert.equal((await publish(c.id, { domainId: d2, path: "/sale" })).status, 200);
  // 改地址撞上同样拦
  assert.equal((await app.request(`/landing-pages/${b.id}/address`, "POST", { domainId: d1, path: "/sale" })).body.code, "lp_path_taken");
  // 甲下线后路径让出：乙能用，甲的绑定被清掉
  assert.equal((await app.request(`/landing-pages/${a.id}/unpublish`, "POST")).status, 200);
  assert.equal((await rowOf(a.id)).domainId, d1, "下线保留地址（恢复上线回到原地址）");
  assert.equal((await publish(b.id, { domainId: d1, path: "/sale" })).status, 200);
  const A = await rowOf(a.id);
  assert.equal(A.domainId, null);
  assert.equal(A.path, null);
  assert.deepEqual(kv("lp.conflict-a.com").routes, { "/sale": sc(b) });
});

test("reserved first segment rejected：__kumi、.well-known 与非法字符就地报错", async () => {
  const d = await activeDomain("lp.reserved-a.com");
  const p = await newPage("保留路径");
  for (const [path, reason] of [["/__kumi/x", "reserved"], ["/.well-known", "reserved"], ["/__KUMI", "reserved"], ["/a b", "invalid"], ["/中文", "invalid"], ["/" + "a".repeat(300), "too_long"]] as const) {
    const r = await publish(p.id, { domainId: d, path });
    assert.equal(r.status, 400, `${path} ${r.text}`);
    assert.equal(r.body.code, "lp_path_invalid");
    assert.equal(r.body.details.reason, reason, path);
  }
  assert.equal((await rowOf(p.id)).publishedVersion, null);
});

test("hosted slug 301 after moving to domain：/s/<slug>/ 与子资源 301 到客户地址；换回 Kumi 地址后照常出页", async () => {
  const host = "lp.moved-a.com";
  const d = await activeDomain(host);
  const p = await newPage("搬家页");
  // 工作空间没开应用发布：先由 Kumi 托管
  const first = await publish(p.id);
  assert.equal(first.body.host, "kumi");
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 200);
  const moved = await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d, path: "/moved" });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.url, `https://${host}/moved/`);
  assert.equal(moved.body.host, "edge");
  const r = await fetch(`${pagesBase}/s/${p.slug}/?utm_source=print`, { redirect: "manual" });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("location"), `https://${host}/moved/?utm_source=print`);
  const sha = "a".repeat(64);
  const img = await fetch(`${pagesBase}/s/${p.slug}/img/${sha}.png`, { redirect: "manual" });
  assert.equal(img.status, 301);
  assert.equal(img.headers.get("location"), `https://${host}/moved/img/${sha}.png`);
  assert.ok(siteHtml(p).body.includes("搬家页"), "页面发到了按页面 id 的脚本");
  // 换回 Kumi 默认地址：路由删掉，/s/ 重新出页，边缘脚本下线
  const back = await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: null });
  assert.equal(back.status, 200, back.text);
  assert.equal(back.body.host, "kumi");
  assert.deepEqual(kv(host).routes, {});
  assert.equal((await fetch(`${pagesBase}/s/${p.slug}/`)).status, 200);
  assert.equal(siteHtml(p).status, 410);
});

test("change path removes old route：改路径、换域名后旧路由消失（旧地址 404），新地址生效", async () => {
  const h1 = "lp.chpath-a.com";
  const h2 = "lp.chpath-b.com";
  const d1 = await activeDomain(h1);
  const d2 = await activeDomain(h2);
  const p = await newPage("改路径页");
  assert.equal((await publish(p.id, { domainId: d1, path: "/old" })).status, 200);
  assert.equal((await edge.request(`https://${h1}/old/`)).status, 200);
  const r = await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d1, path: "/new" });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(kv(h1).routes, { "/new": sc(p) });
  assert.equal((await edge.request(`https://${h1}/old/`)).status, 404);
  assert.equal((await edge.request(`https://${h1}/new/`)).status, 200);
  assert.ok(siteHtml(p).body.includes(`https://${h1}/new/`), "canonical 跟着新地址");
  // 换到另一个域名
  assert.equal((await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d2, path: "/" })).status, 200);
  assert.deepEqual(kv(h1).routes, {});
  assert.deepEqual(kv(h2).routes, { "/": sc(p) });
  // 改 slug：同一个脚本，路由不变、不重新部署
  const uploads = fake.calls.filter((c) => c.method === "PUT" && c.path.includes("/scripts/")).length;
  const r2 = await app.request(`/landing-pages/${p.id}/address`, "POST", { slug: `re-${p.slug}` });
  assert.equal(r2.status, 200, r2.text);
  assert.deepEqual(kv(h2).routes, { "/": sc(p) });
  assert.equal(fake.calls.filter((c) => c.method === "PUT" && c.path.includes("/scripts/")).length, uploads, "改 slug 不重新部署");
  assert.equal(siteHtml(p).status, 200);
  assert.equal((await rowOf(p.id)).publishedUrl, `https://${h2}/`);
  // 没发布的页面：只记下地址，不部署
  const q = await newPage("未发布");
  assert.equal((await app.request(`/landing-pages/${q.id}/address`, "POST", { domainId: d1, path: "/later" })).status, 200);
  assert.equal((await rowOf(q.id)).path, "/later");
  assert.equal(fake.scripts.has(sc(q)), false);
  assert.deepEqual(kv(h1).routes, {});
  const pub = await publish(q.id);
  assert.equal(pub.body.url, `https://${h1}/later/`);
});

test("unpublish and trash remove route and tombstone：下线 / 进回收站删路由、写墓碑；恢复上线回到原地址", async () => {
  const host = "lp.down-a.com";
  const d = await activeDomain(host);
  const [a, b] = [await newPage("下线页"), await newPage("回收页")];
  assert.equal((await publish(a.id, { domainId: d, path: "/a" })).status, 200);
  assert.equal((await publish(b.id, { domainId: d, path: "/b" })).status, 200);
  assert.equal((await app.request(`/landing-pages/${a.id}/unpublish`, "POST")).status, 200);
  assert.deepEqual(kv(host).routes, { "/b": sc(b) });
  assert.equal(siteHtml(a).status, 410);
  // 恢复上线（Agent 的 resume）：回到原地址
  const { republishLast } = await import("../server/landing-pages/publish.ts");
  const again = await republishLast(ctx, a.id, "zh");
  assert.equal(again.url, `https://${host}/a/`);
  assert.equal(kv(host).routes["/a"], sc(a));
  // 进回收站：下线、清绑定
  assert.equal((await app.request(`/assets/${b.id}`, "DELETE")).status, 200);
  // 回收站钩子在事务里：路径表由 domain_sync 在提交后写
  await drain();
  assert.deepEqual(kv(host).routes, { "/a": sc(a) });
  assert.equal(siteHtml(b).status, 410);
  const B = await rowOf(b.id);
  assert.equal(B.domainId, null);
  assert.equal(B.publishedVersion, null);
  // 彻底删除已发布的页面（不经回收站）：先下线并删路由
  const { purgeAsset } = await import("../server/assets/repo.ts");
  await purgeAsset(ctx, a.id);
  assert.deepEqual(kv(host).routes, {});
  assert.equal(siteHtml(a).status, 410);
  // 域名下没有已发布页面了：能删；下线页面记着的这个域名上的地址一起清掉
  const c = await newPage("只记着地址");
  assert.equal((await app.request(`/landing-pages/${c.id}/address`, "POST", { domainId: d, path: "/c" })).status, 200);
  assert.equal((await app.request(`/domains/${d}`, "DELETE")).status, 200);
  assert.equal((await rowOf(c.id)).domainId, null);
  assert.equal((await publish(c.id)).body.host, "kumi", "恢复成 Kumi 默认地址");
});

test("tracking injected once per sid, skipped when code tag has same sid：<head> 最前面一份；代码标签里已有同一个 sid 就不注入", async () => {
  const prof = await seedProfile("英国站");
  const host = "lp.track-a.com";
  const d = await activeDomain(host, prof.id);
  const p = await newPage("追踪页");
  const r = await publish(p.id, { domainId: d, path: "/" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.tracking, "injected");
  let html = siteHtml(p).body;
  assert.equal(count(html, `${prof.sid}.js`), 1, html.slice(0, 600));
  assert.match(html, new RegExp(`<head[^>]*>\\s*<!-- Ptengine Tag -->\\s*<script src="https://js\\.ptengine\\.example/${prof.sid}\\.js"></script>`));
  // Agent 发布确认卡（module_publish 预览）写明发到客户域名、装哪个档案的追踪代码
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const pv = await landingPageAdapter.publishPreview!(ctx, p.id, "publish");
  assert.equal(pv.url, `https://${host}/`);
  assert.ok(pv.summary.includes(`发布到客户域名 ${host}`), pv.summary.join(" | "));
  assert.ok(pv.summary.includes("页面会装上 Ptengine 档案「英国站」的追踪代码"), pv.summary.join(" | "));
  // 代码标签里装了同一个档案的 Ptengine 代码：不再注入（只剩代码标签那一份）
  const code = await app.request(`/landing-pages/${p.id}/code`);
  const put = await app.request(`/landing-pages/${p.id}/code`, "PUT", {
    snippets: [{ id: "pt1", name: "Ptengine", enabled: true, type: "custom", position: "head", code: `<script src="https://js.ptengine.jp/${prof.sid}.js"></script>` }],
    baseHash: code.body.hash,
  });
  assert.equal(put.status, 200, put.text);
  html = siteHtml(p).body;
  assert.equal(count(html, `${prof.sid}.js`), 1);
  assert.ok(html.includes(`js.ptengine.jp/${prof.sid}.js`));
  assert.ok(!html.includes(`js.ptengine.example/${prof.sid}.js`));
  assert.equal((await publish(p.id)).body.tracking, "code_tag");
  // 代码标签里是别的 sid：照常注入本档案的
  await repo(LandingPages).update({ id: p.id }, { settings: JSON.stringify({ ...JSON.parse((await rowOf(p.id)).settings), code: { snippets: [{ id: "pt2", name: "x", enabled: true, type: "custom", position: "head", code: `<script src="https://js.ptengine.jp/sOTHER.js"></script>` }], disabledInherited: [] } }) });
  assert.equal((await publish(p.id)).body.tracking, "injected");
  assert.equal(count(siteHtml(p).body, `${prof.sid}.js`), 1);
});

test("no tracking without profile：域名没绑档案不注入；Kumi 托管 / 应用发布地址也不注入", async () => {
  const d = await activeDomain("lp.notrack-a.com");
  const p = await newPage("无档案");
  const r = await publish(p.id, { domainId: d, path: "/" });
  assert.equal(r.body.tracking, "none");
  assert.ok(!siteHtml(p).body.includes("Ptengine Tag"));
  const q = await newPage("托管页");
  const rq = await publish(q.id);
  assert.equal(rq.body.tracking, undefined, "不发到域名时结果不带这个字段（与原来一致）");
  assert.ok(!(await (await fetch(`${pagesBase}/s/${q.slug}/`)).text()).includes("Ptengine Tag"));
});

test("tracking still injected when profile needs reconnect：档案需要重新连接时照样注入", async () => {
  const prof = await seedProfile("失效站", "reconnect");
  const d = await activeDomain("lp.reconn-a.com", prof.id);
  const p = await newPage("重连页");
  assert.equal((await publish(p.id, { domainId: d, path: "/" })).body.tracking, "injected");
  assert.equal(count(siteHtml(p).body, `${prof.sid}.js`), 1);
});

test("domain publish ignores workspace publish switch but needs platform config：不看工作空间开关；平台没配齐 409", async () => {
  const d = await activeDomain("lp.switch-a.com");
  const p = await newPage("开关页");
  // 工作空间没开应用发布（默认）
  const r = await publish(p.id, { domainId: d, path: "/" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.host, "edge");
  const zone = process.env.CF_SAAS_ZONE_ID;
  delete process.env.CF_SAAS_ZONE_ID;
  try {
    const q = await newPage("没配齐");
    const x = await publish(q.id, { domainId: d, path: "/x" });
    assert.equal(x.status, 409, x.text);
    assert.equal(x.body.code, "domains_unavailable");
  } finally {
    process.env.CF_SAAS_ZONE_ID = zone;
  }
});

test("edit on page + view on domain required：只有页面 view、域名看不到、域名没连上 / 在回收站都被拒", async () => {
  const editor = await app.addMember("editor");
  const d = await activeDomain("lp.perm-a.com");
  const p = await newPage("权限页");
  // 页面只给全员 view：编辑者不能发布
  await repo(Assets).update({ id: p.id }, { visibility: "view" });
  const r1 = await publish(p.id, { domainId: d, path: "/" }, editor);
  assert.equal(r1.status, 403, r1.text);
  // 页面能编辑，域名私有（编辑者看不到）
  await repo(Assets).update({ id: p.id }, { visibility: "edit" });
  await repo(Assets).update({ id: d }, { visibility: "private" });
  const r2 = await publish(p.id, { domainId: d, path: "/" }, editor);
  assert.ok([403, 404].includes(r2.status), r2.text);
  assert.equal((await rowOf(p.id)).publishedVersion, null);
  // 域名只给 view 就够了
  await repo(Assets).update({ id: d }, { visibility: "view" });
  const r3 = await publish(p.id, { domainId: d, path: "/" }, editor);
  assert.equal(r3.status, 200, r3.text);
  // 还没连上的域名
  const pending = await app.request("/domains", "POST", { host: "lp.perm-pending.com" });
  const q = await newPage("待连接");
  const r4 = await publish(q.id, { domainId: pending.body.id, path: "/" });
  assert.equal(r4.status, 409, r4.text);
  assert.equal(r4.body.code, "lp_domain_not_ready");
  assert.equal(r4.body.details.status, "dns_pending");
  // 已连接但在回收站
  const gone = await activeDomain("lp.perm-trash.com");
  assert.equal((await app.request(`/domains/${gone}`, "DELETE")).status, 200);
  const r5 = await publish(q.id, { domainId: gone, path: "/" });
  assert.equal(r5.status, 404, r5.text);
  // 「需要处理」（CNAME 被撤）的域名也不能发
  const att = await activeDomain("lp.perm-att.com");
  await repo(Domains).update({ id: att }, { status: "attention", lastCheckCode: "CNAME_WRONG_TARGET" });
  assert.equal((await publish(q.id, { domainId: att, path: "/" })).body.code, "lp_domain_not_ready");
});

test("redeploy after code change keeps domain url：改代码标签、换档案后重新部署仍在客户地址，追踪代码换成新档案的", async () => {
  const p1 = await seedProfile("旧档案");
  const p2 = await seedProfile("新档案");
  const host = "lp.redeploy-a.com";
  const d = await activeDomain(host, p1.id);
  const p = await newPage("重新部署页");
  assert.equal((await publish(p.id, { domainId: d, path: "/r" })).status, 200);
  const code = await app.request(`/landing-pages/${p.id}/code`);
  const put = await app.request(`/landing-pages/${p.id}/code`, "PUT", { snippets: [{ id: "g1", name: "统计", enabled: true, type: "custom", position: "bodyEnd", code: "<script>window.__kumiTest=1</script>" }], baseHash: code.body.hash });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.apply.status, "done", JSON.stringify(put.body.apply));
  let html = siteHtml(p).body;
  assert.ok(html.includes("window.__kumiTest=1"));
  assert.ok(html.includes(`<link rel="canonical" href="https://${host}/r/">`));
  assert.equal(count(html, `${p1.sid}.js`), 1);
  assert.equal((await rowOf(p.id)).publishedUrl, `https://${host}/r/`);
  // 域名换档案：后台重新部署（applyToDomain，任务键 = 域名 id），追踪代码换成新档案的
  const ch = await app.request(`/domains/${d}`, "PATCH", { profileAssetId: p2.id, confirm: true });
  assert.equal(ch.status, 200, ch.text);
  T += 1000;
  await drain();
  html = siteHtml(p).body;
  assert.equal(count(html, `${p2.sid}.js`), 1, html.slice(0, 500));
  assert.equal(count(html, `${p1.sid}.js`), 0);
  assert.ok(html.includes(`https://${host}/r/`));
  assert.equal((await app.request(`/domains/${d}`)).body.redeploy.status, "done");
});

test("published version records publishedAt：上线时写发布时间与地址；原样再发布同一版不重置（Task 13 评审 I4：只在线上版本真的换了时起算）", async () => {
  const d = await activeDomain("lp.pubat-a.com");
  const p = await newPage("发布时间");
  const before = Date.now();
  const r = await publish(p.id, { domainId: d, path: "/" });
  const v1 = await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: r.body.version });
  assert.ok(Number(v1!.publishedAt) >= before, String(v1!.publishedAt));
  await new Promise((res) => setTimeout(res, 5));
  assert.equal(v1!.liveUrl, "https://lp.pubat-a.com/");
  await publish(p.id, { version: r.body.version });
  const v1b = await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: r.body.version });
  assert.equal(Number(v1b!.publishedAt), Number(v1!.publishedAt), "同一版原样再发布不重置");
  // 不发到域名的发布也写
  const q = await newPage("托管发布时间");
  const rq = await publish(q.id);
  assert.ok(Number((await repo(LandingPageVersions).findOneBy({ pageId: q.id, version: rq.body.version }))!.publishedAt) >= before);
});

test("kv rate limited publish returns pending：路径表写入撞上限流不报错，结果 routes = queued，稍后由 domain_sync 写好", async () => {
  const host = "lp.queued-a.com";
  const d = await activeDomain(host);
  const p = await newPage("稍后生效");
  // 限流只打在写边缘 KV 那一下（脚本上传另有自己的重试）
  const R = await import("../server/domains/routes.ts");
  R._setSyncHookForTests(async (stage, did) => {
    if (stage === "beforePut" && did === d) fake.rateLimitNext(1, 30);
  });
  let r: Awaited<ReturnType<typeof publish>>;
  try {
    r = await publish(p.id, { domainId: d, path: "/later" });
  } finally {
    R._setSyncHookForTests(undefined);
  }
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.routes, "queued", JSON.stringify(r.body));
  assert.ok(r.body.routesRetryAt > 0);
  assert.equal((await rowOf(p.id)).publishedUrl, `https://${host}/later/`);
  T = r.body.routesRetryAt + 1;
  await drain();
  assert.deepEqual(kv(host).routes, { "/later": sc(p) });
});

test("form origins check：页面内嵌表单设了允许来源时报告是否已含客户域名，加进去后变成已允许", async () => {
  const d = await activeDomain("lp.forms-a.com");
  // 一份发布了的表单，允许来源只有 brand.example
  const f = await app.request("/forms", "POST", { name: "报名表" });
  assert.equal(f.status, 200, f.text);
  if ((await app.request(`/forms/${f.body.id}/publish`, "POST", {})).status !== 200) {
    const { createBlankForm, createQuestion, createStep, createEnding } = await import("../shared/forms/form.ts");
    const def = createBlankForm("zh-CN", "报名表");
    const s1 = createStep(1);
    s1.items.push(createQuestion("text", "name"));
    def.steps = [s1];
    def.endings = [createEnding()];
    const cur = await app.request(`/forms/${f.body.id}`);
    assert.equal((await app.request(`/forms/${f.body.id}/draft`, "PUT", { baseRev: cur.body.draftRev, def })).status, 200);
    assert.equal((await app.request(`/forms/${f.body.id}/publish`, "POST", {})).status, 200);
  }
  assert.equal((await app.request(`/forms/${f.body.id}/settings`, "PUT", { settings: { collect: { allowedOrigins: ["https://brand.example"] } } })).status, 200);
  const r0 = await app.request("/landing-pages", "POST", { name: "表单页" });
  const container = core.parse(r0.body.draft).querySelector('[data-pt-type="container"]')!.getAttribute("data-pt-id")!;
  const attr = JSON.stringify({ form: f.body.id }).replace(/"/g, "&quot;");
  const ops = applyOps(r0.body.draft, [{ op: "insert", parentId: container, index: 0, html: `<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-component-settings="${attr}"></div>` }] as any);
  assert.equal((await app.request(`/landing-pages/${r0.body.id}/draft`, "PUT", { baseRev: r0.body.draftRev, source: (ops as any).source })).status, 200);
  // 还没发到域名：指定要发的域名来查
  const pre = await app.request(`/landing-pages/${r0.body.id}/form-origins?domainId=${d}`);
  assert.equal(pre.status, 200, pre.text);
  assert.equal(pre.body.origin, "https://lp.forms-a.com");
  assert.deepEqual(pre.body.forms.map((x: any) => [x.id, x.name, x.allowed, x.canEdit]), [[f.body.id, "报名表", false, true]]);
  assert.deepEqual(pre.body.forms[0].allowedOrigins, ["https://brand.example"]);
  // 一键加入 = 服务端追加（不整份覆盖）：别人在这之前加的来源保留；重复加不变；查看者不行
  assert.equal((await app.request(`/forms/${f.body.id}/settings`, "PUT", { settings: { collect: { allowedOrigins: ["https://brand.example", "https://other.example"] } } })).status, 200);
  const add = await app.request(`/forms/${f.body.id}/allowed-origins`, "POST", { origin: pre.body.origin });
  assert.equal(add.status, 200, add.text);
  assert.deepEqual(add.body.allowedOrigins, ["https://brand.example", "https://other.example", "https://lp.forms-a.com"]);
  assert.deepEqual((await app.request(`/forms/${f.body.id}/allowed-origins`, "POST", { origin: "https://lp.forms-a.com/x" })).body.allowedOrigins.length, 3);
  assert.equal((await app.request(`/forms/${f.body.id}/allowed-origins`, "POST", { origin: "not a url" })).status, 400);
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/forms/${f.body.id}/allowed-origins`, "POST", { origin: "https://x.example" }, viewer)).status, 403);
  assert.equal((await app.request(`/landing-pages/${r0.body.id}/form-origins?domainId=${d}`)).body.forms[0].allowed, true);
  // 没设允许来源的表单（谁都能提交）不列出；不在域名上、也没指定域名时 origin 为 null
  assert.equal((await app.request(`/forms/${f.body.id}/settings`, "PUT", { settings: { collect: { allowedOrigins: [] } } })).status, 200);
  assert.deepEqual((await app.request(`/landing-pages/${r0.body.id}/form-origins?domainId=${d}`)).body.forms, []);
  const none = await app.request(`/landing-pages/${r0.body.id}/form-origins`);
  assert.equal(none.body.origin, null);
});

/** 每个工作空间最多 20 个域名：后面的用例借用这个已连接的域名 */
let shared: { host: string; id: string } | null = null;

test("attention allowed only at same address：原址重发放行并带 domainStatus；换路径、被封禁、已过期都拒；确认卡写明 / 给阻止项", async () => {
  const host = "lp.att-a.com";
  const d = await activeDomain(host);
  shared = { host, id: d };
  const p = await newPage("需要处理页");
  assert.equal((await publish(p.id, { domainId: d, path: "/a" })).status, 200);
  await repo(Domains).update({ id: d }, { status: "attention", lastCheckCode: "CNAME_WRONG_TARGET" });
  // 原址发新版本：放行，带上状态
  const same = await publish(p.id);
  assert.equal(same.status, 200, same.text);
  assert.deepEqual(same.body.domainStatus, { status: "attention", code: "CNAME_WRONG_TARGET" });
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const pv = await landingPageAdapter.publishPreview!(ctx, p.id, "publish");
  assert.ok(pv.summary.includes("域名需要处理：发布后访客暂时可能打不开"), pv.summary.join(" | "));
  assert.deepEqual(pv.blocking, []);
  // 换到新路径：要已连接
  const moved = await publish(p.id, { domainId: d, path: "/b" });
  assert.equal(moved.status, 409, moved.text);
  assert.equal(moved.body.code, "lp_domain_not_ready");
  assert.equal((await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d, path: "/b" })).body.code, "lp_domain_not_ready");
  // 被封禁：原址也不行；确认卡直接给阻止项
  await repo(Domains).update({ id: d }, { lastCheckCode: "HOSTNAME_BLOCKED" });
  const blockedR = await publish(p.id);
  assert.equal(blockedR.status, 409, blockedR.text);
  assert.equal(blockedR.body.code, "lp_domain_not_ready");
  assert.equal(blockedR.body.details.code, "HOSTNAME_BLOCKED");
  const pv2 = await landingPageAdapter.publishPreview!(ctx, p.id, "publish");
  assert.ok(pv2.blocking.some((b: string) => b.includes(host)), pv2.blocking.join(" | "));
  // 已过期：拒
  await repo(Domains).update({ id: d }, { status: "expired", lastCheckCode: null });
  const exp = await publish(p.id);
  assert.equal(exp.status, 409, exp.text);
  assert.equal(exp.body.details.status, "expired");
  // 下线后恢复上线回原址：attention 放行
  await repo(Domains).update({ id: d }, { status: "active" });
  assert.equal((await app.request(`/landing-pages/${p.id}/unpublish`, "POST")).status, 200);
  await repo(Domains).update({ id: d }, { status: "attention", lastCheckCode: "SSL_EXPIRED" });
  const { republishLast } = await import("../server/landing-pages/publish.ts");
  const back = await republishLast(ctx, p.id, "zh");
  assert.deepEqual(back.domainStatus, { status: "attention", code: "SSL_EXPIRED" });
  await repo(Domains).update({ id: d }, { status: "active", lastCheckCode: null });
});

test("ptengine tag dedupe rules：注释里提到不算，<script src> 与旧版 setAccount 写法算", async () => {
  const { hasPtengineTag } = await import("../server/landing-pages/code.ts");
  assert.equal(hasPtengineTag(`<script src="https://js.ptengine.jp/sab1.js"></script>`, "sab1"), true);
  assert.equal(hasPtengineTag(`<script async src='https://devjs.ptengine.com/sab1.js'></script>`, "sab1"), true);
  assert.equal(hasPtengineTag(`<!-- <script src="https://js.ptengine.jp/sab1.js"></script> -->`, "sab1"), false);
  assert.equal(hasPtengineTag(`<p>https://js.ptengine.jp/sab1.js</p>`, "sab1"), false);
  assert.equal(hasPtengineTag(`<script src="https://js.ptengine.jp/sab12.js"></script>`, "sab1"), false);
  assert.equal(hasPtengineTag(`<script>window._pt_sp_2=[];_pt_sp_2.push('setAccount,sab1');</script>`, "sab1"), true);
  assert.equal(hasPtengineTag(`<script>_pt_sp_2.push('setAccount,sab12');</script>`, "sab1"), false);
});

test("draft address is not same address：从没发布过的草稿记着的地址不算原址，域名需要处理时不放行", async () => {
  const { id: d } = shared!;
  const p = await newPage("草稿原址");
  assert.equal((await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d, path: "/draft" })).status, 200);
  await repo(Domains).update({ id: d }, { status: "attention", lastCheckCode: "CNAME_WRONG_TARGET" });
  try {
    const r = await publish(p.id);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, "lp_domain_not_ready");
  } finally {
    await repo(Domains).update({ id: d }, { status: "active", lastCheckCode: null });
  }
});

test("preview blocks when bound domain is gone：页面记着的域名不在了，确认卡直接给阻止项", async () => {
  const p = await newPage("域名不在");
  await repo(LandingPages).update({ id: p.id }, { domainId: "domain_gone00000000000000", path: "/" });
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const pv = await landingPageAdapter.publishPreview!(ctx, p.id, "publish");
  assert.ok(pv.blocking.length > 0, JSON.stringify(pv));
  const r = await publish(p.id);
  assert.equal(r.status, 404, r.text);
});

test("domain redeploy retry and continue：换档案后页面重新部署的「重试」从头再来、「继续」只在截断时可用；权限同改档案（Task 8 评审 A）", async () => {
  const { id: d } = shared!;
  await repo(Domains).update({ id: d }, { status: "active", lastCheckCode: null });
  const p = await newPage("重新部署页");
  assert.equal((await publish(p.id, { domainId: d, path: "/redeploy" })).status, 200);
  // 没有截断的批次：继续 409
  const c = await app.request(`/domains/${d}/redeploy`, "POST", { mode: "continue" });
  assert.equal(c.status, 409, c.text);
  assert.equal(c.body.code, "redeploy_nothing");
  // 重试：排后台任务，跑完是 done，页面照常可访问
  const r = await app.request(`/domains/${d}/redeploy`, "POST", { mode: "retry" });
  assert.equal(r.status, 200, r.text);
  assert.ok(["queued", "running"].includes(r.body.redeploy?.status), JSON.stringify(r.body.redeploy));
  await drain();
  const v = await app.request(`/domains/${d}`);
  assert.equal(v.body.redeploy.status, "done", JSON.stringify(v.body.redeploy));
  assert.ok(v.body.redeploy.ok >= 1);
  // 截断时「继续」接着排
  const { ScheduledJobs } = await import("../server/db/entities.ts");
  const job = (await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_code_redeploy", key: d }))!;
  const pl = JSON.parse(job.payload);
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify({ ...pl, state: { ...pl.state, status: "truncated" } }) });
  const cont = await app.request(`/domains/${d}/redeploy`, "POST", { mode: "continue" });
  assert.equal(cont.status, 200, cont.text);
  assert.equal(cont.body.redeploy.status, "queued");
  await drain();
  // 查看者不行；参数不对 400
  const viewer = await app.addMember("viewer");
  assert.equal((await app.request(`/domains/${d}/redeploy`, "POST", { mode: "retry" }, viewer)).status, 403);
  assert.equal((await app.request(`/domains/${d}/redeploy`, "POST", { mode: "x" })).status, 400);
});

test("path check is read-only and exact：在线页面占着 taken（自己不算），规范化、保留首段、非法；不透露占用页面；看不到域名 404（Task 8 评审 I3）", async () => {
  const { id: d } = shared!;
  const p = await newPage("路径检查页");
  assert.equal((await publish(p.id, { domainId: d, path: "/pc-taken" })).status, 200);
  const q = (path: string, extra = "", as?: any) => app.request(`/domains/${d}/path-check?path=${encodeURIComponent(path)}${extra}`, "GET", undefined, as);
  const taken = await q("pc-taken/");
  assert.deepEqual(taken.body, { path: "/pc-taken", status: "taken" }, "只有结论与规范化路径，不带占用页面");
  assert.deepEqual((await q("/pc-taken", `&pageId=${p.id}`)).body, { path: "/pc-taken", status: "available" });
  assert.deepEqual((await q("Spring//x/")).body, { path: "/Spring/x", status: "available" });
  assert.equal((await q("__kumi/a")).body.status, "reserved");
  assert.equal((await q("春")).body.status, "invalid");
  // 下线的页面记着的路径会让出：不算占用
  assert.equal((await app.request(`/landing-pages/${p.id}/unpublish`, "POST")).status, 200);
  assert.equal((await q("/pc-taken")).body.status, "available");
  // 看不到的域名：404
  const editor = await app.addMember("editor");
  await repo(Assets).update({ id: d }, { visibility: "private" });
  try {
    assert.ok([403, 404].includes((await q("/x", "", editor)).status));
  } finally {
    await repo(Assets).update({ id: d }, { visibility: "view" });
  }
});

// ---- 第 1 期整改 A1 + C5：脚本名按页面 id 稳定，应用发布地址经 alias 分发、在客户域名上 301；A12 / C2 / C4 / A4 ----

/** 每个工作空间最多 20 个域名：前面用例的域名直接标进回收站腾名额（只改资产行，不跑钩子；这些用例不再用它们） */
async function freeDomainSlots(): Promise<void> {
  const { IsNull } = await import("typeorm");
  await repo(Assets).update({ workspaceId: ws, kind: "domain", deletedAt: IsNull() }, { deletedAt: Date.now() });
}
const aliasOf = (slug: string) => (fake.kvGet(`alias:${slug}`) === undefined ? undefined : JSON.parse(fake.kvGet(`alias:${slug}`)!));
const scriptKeyOf = (p: { id: string }) => (fake.kvGet(`script:${sc(p)}`) === undefined ? undefined : JSON.parse(fake.kvGet(`script:${sc(p)}`)!));

test("apps address follows the page（A1 + C5）：应用发布地址经 alias 出页；发到客户域名后 301（保留子路径与查询串）；改 slug 只换映射不重新部署；关应用发布后 404；下线删键", async () => {
  await freeDomainSlots();
  await setSwitch(true);
  try {
    const host = "lp.apps301-a.com";
    const d = await activeDomain(host);
    const p = await newPage("应用地址页");
    // 先发到应用发布地址：alias → 页面脚本，没有 script 键
    const first = await publish(p.id);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.host, "edge");
    assert.equal(first.body.url, `https://lp-${p.slug}.apps.kumi-lpdom.dev/`);
    assert.deepEqual(aliasOf(p.slug), { script: sc(p) });
    assert.equal(scriptKeyOf(p), undefined);
    const own = await appsAddr(p.slug);
    assert.equal(own.status, 200);
    assert.ok((await own.text()).includes("应用地址页"));
    assert.equal((await edge.request(`http://127.0.0.1/${sc(p)}/`)).status, 404, "脚本名不能直接访问");
    // 发到客户域名：同一个脚本，script 键 → 客户地址规范根，应用发布地址 301
    const moved = await app.request(`/landing-pages/${p.id}/address`, "POST", { domainId: d, path: "/apps" });
    assert.equal(moved.status, 200, moved.text);
    assert.deepEqual(scriptKeyOf(p), { to: `https://${host}/apps/` });
    const r301 = await appsAddr(p.slug, "img/a.png?utm=1");
    assert.equal(r301.status, 301);
    assert.equal(r301.headers.get("location"), `https://${host}/apps/img/a.png?utm=1`);
    assert.equal((await edge.request(`https://${host}/apps/`)).status, 200);
    // 改 slug：不重新部署，旧地址 404，新地址 301
    const uploads = fake.calls.filter((c) => c.method === "PUT" && c.path.includes("/scripts/")).length;
    const old = p.slug;
    const next = `nx-${old}`;
    assert.equal((await app.request(`/landing-pages/${p.id}/address`, "POST", { slug: next })).status, 200);
    assert.equal(fake.calls.filter((c) => c.method === "PUT" && c.path.includes("/scripts/")).length, uploads, "改 slug 不重新部署");
    assert.equal(aliasOf(old), undefined);
    assert.deepEqual(aliasOf(next), { script: sc(p) });
    assert.equal((await appsAddr(old)).status, 404);
    assert.equal((await appsAddr(next)).status, 301);
    // 释放的 slug 冷却 60 秒：别的页面这段时间不能拿走（各地缓存的旧映射先过期，评审 M-6）
    const taker = await newPage("抢旧地址");
    const cool = await app.request(`/landing-pages/${taker.id}/address`, "POST", { slug: old });
    assert.equal(cool.status, 409, cool.text);
    assert.equal(cool.body.code, "slug_cooling");
    // retryAfter 是冷却还剩的秒数（发布页按它倒计时），不是固定 60
    const left = Number(cool.body.details?.retryAfter);
    assert.ok(left >= 1 && left <= 60, `retryAfter=${left}`);
    // 关掉应用发布：客户域名照常，应用发布地址的映射由后台任务删掉 → 404
    await setSwitch(false);
    await drain();
    assert.equal(aliasOf(next), undefined);
    assert.equal((await appsAddr(next)).status, 404);
    assert.equal((await edge.request(`https://${host}/apps/`)).status, 200);
    // 重新打开：映射回来
    await setSwitch(true);
    await drain();
    assert.equal((await appsAddr(next)).status, 301);
    // 下线：alias 与 script 键都删掉
    assert.equal((await app.request(`/landing-pages/${p.id}/unpublish`, "POST")).status, 200);
    assert.equal(aliasOf(next), undefined);
    assert.equal(scriptKeyOf(p), undefined);
    // 应用发布地址上的页面改 slug：同一个脚本按新地址重新部署（canonical 跟上），旧地址 404
    const q = await newPage("只在应用地址");
    assert.equal((await publish(q.id)).status, 200);
    const qOld = q.slug;
    const ch = await app.request(`/landing-pages/${q.id}/address`, "POST", { slug: `q2-${qOld}` });
    assert.equal(ch.status, 200, ch.text);
    assert.equal(ch.body.publish.url, `https://lp-q2-${qOld}.apps.kumi-lpdom.dev/`);
    assert.ok(siteHtml(q).body.includes(`https://lp-q2-${qOld}.apps.kumi-lpdom.dev/`), "canonical 是新地址");
    assert.equal((await appsAddr(qOld)).status, 404);
    assert.equal((await appsAddr(`q2-${qOld}`)).status, 200);
  } finally {
    await setSwitch(false);
    await drain();
  }
});

test("edge keys reconcile（A1）：对账按前缀枚举 alias: / script: 键，改坏的按库重写、没人要的删掉", async () => {
  await freeDomainSlots();
  await setSwitch(true);
  try {
    const host = "lp.edgerec-a.com";
    const d = await activeDomain(host);
    const p = await newPage("对账页");
    assert.equal((await publish(p.id, { domainId: d, path: "/rec" })).status, 200);
    const R = await import("../server/domains/routes.ts");
    const { putKey, deleteKey } = await import("../server/domains/kv.ts");
    await putKey(`alias:${p.slug}`, { script: "lpp-" + "d".repeat(32) }, { h: "bad" });
    await deleteKey(`script:${sc(p)}`);
    await putKey("alias:nobody-owns-this", { script: "lpp-" + "e".repeat(32) }, { h: "x" });
    const r = (await R.reconcileDomains())!;
    assert.deepEqual(r.repairedKeys.filter((k) => k.includes(p.slug) || k.includes(sc(p)) || k.includes("nobody")).sort(), [`alias:${p.slug}`, "alias:nobody-owns-this", `script:${sc(p)}`].sort());
    assert.deepEqual(aliasOf(p.slug), { script: sc(p) });
    assert.deepEqual(scriptKeyOf(p), { to: `https://${host}/rec/` });
    assert.equal(aliasOf("nobody-owns-this"), undefined);
    assert.deepEqual((await R.reconcileDomains())!.repairedKeys.filter((k) => k.includes(p.slug)), [], "第二次都对上了");
  } finally {
    await setSwitch(false);
    await drain();
  }
});

test("delete domain takes down all in one transaction（A12）：一个事务标下线、路径表 bump，旧脚本墓碑由后台任务写", async () => {
  await freeDomainSlots();
  const host = "lp.bulkdown-a.com";
  const d = await activeDomain(host);
  const [a, b] = [await newPage("批量甲"), await newPage("批量乙")];
  assert.equal((await publish(a.id, { domainId: d, path: "/a" })).status, 200);
  assert.equal((await publish(b.id, { domainId: d, path: "/b" })).status, 200);
  const rev0 = (await repo(Domains).findOneBy({ id: d }))!.routesRev;
  const del = await app.request(`/domains/${d}?takeDownAll=1`, "DELETE");
  assert.equal(del.status, 200, del.text);
  for (const p of [a, b]) {
    const row = await rowOf(p.id);
    assert.equal(row.publishedVersion, null);
    assert.equal(row.domainId, null);
  }
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.routesRev, rev0 + 1, "一次 bump");
  const { getJob } = await import("../server/engine/scheduler.ts");
  assert.ok(await getJob(ws, "lp_script_down", a.id), "旧脚本下线交给后台");
  await drain();
  assert.equal(siteHtml(a).status, 410);
  assert.equal(siteHtml(b).status, 410);
  assert.equal(await getJob(ws, "lp_script_down", a.id), null);
});

test("redirect domain（C2）：只能跳到同一工作空间的另一个域名，不能跳自己、不能成环；有在线页面不能设；设了不能再发页面；目标进回收站自动取消", async () => {
  await freeDomainSlots();
  const [ha, hb, hc] = ["www.redir-a.com", "redir-a.com", "lp.redir-c.com"];
  const [da, db, dc] = [await activeDomain(ha), await activeDomain(hb), await activeDomain(hc)];
  const put = (id: string, body: Record<string, unknown>, as?: any) => app.request(`/domains/${id}/routing`, "PUT", body, as);
  assert.equal((await put(da, { redirectHost: ha })).body.code, "domain_redirect_self");
  assert.equal((await put(da, { redirectHost: "unknown.example.com" })).body.code, "domain_redirect_target");
  const ok = await put(da, { redirectHost: hb });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.redirectHost, hb);
  assert.equal(ok.body.nextAction, "redirecting");
  assert.deepEqual(kv(ha).raw, { routes: {}, redirect: hb });
  assert.deepEqual((await app.request(`/domains/${db}`)).body.redirectedFrom, [ha]);
  // 不连跳（评审 I2）：已有域名跳到 hb 时 hb 不能再跳；跳到一个本身在跳转的域名也不行（也就不会成环）
  const here = await put(db, { redirectHost: hc });
  assert.equal(here.body.code, "domain_redirected_here");
  assert.deepEqual(here.body.details.from, [ha]);
  const chain = await put(dc, { redirectHost: ha });
  assert.equal(chain.body.code, "domain_redirect_chain");
  assert.equal(chain.body.details.next, hb);
  assert.equal((await put(db, { redirectHost: ha })).body.code, "domain_redirect_chain");
  // 只能跳到已连接的域名（评审 M-3）
  await repo(Domains).update({ id: dc }, { status: "issuing" });
  assert.equal((await put(db, { redirectHost: hc })).body.code, "domain_redirect_target");
  await repo(Domains).update({ id: dc }, { status: "active" });
  // 设了跳转的域名不能发页面
  const p = await newPage("跳转域名上的页");
  const r = await publish(p.id, { domainId: da, path: "/" });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, "lp_domain_redirects");
  // 有在线页面的域名不能设跳转
  assert.equal((await publish(p.id, { domainId: dc, path: "/" })).status, 200);
  const busy = await put(dc, { redirectHost: hb });
  assert.equal(busy.status, 409);
  assert.equal(busy.body.code, "domain_has_pages");
  // 查看者不能改
  const viewer = await app.addMember("viewer");
  assert.equal((await put(da, { redirectHost: null }, viewer)).status, 403);
  // 目标进回收站：跳转自动取消，路径表跟着改
  assert.equal((await app.request(`/domains/${db}`, "DELETE")).status, 200);
  await drain();
  assert.equal((await repo(Domains).findOneBy({ id: da }))!.redirectHost, null);
  assert.equal(kv(ha).raw.redirect, undefined);
});

test("own 404 page（C4）：只能选发布在本域名上的页面；下线 / 换域名时自动清空", async () => {
  await freeDomainSlots();
  const host = "lp.own404-a.com";
  const d = await activeDomain(host);
  const other = await activeDomain("lp.own404-b.com");
  const [home, lost, elsewhere] = [await newPage("首页"), await newPage("走丢了"), await newPage("别处")];
  assert.equal((await publish(home.id, { domainId: d, path: "/" })).status, 200);
  assert.equal((await publish(lost.id, { domainId: d, path: "/lost" })).status, 200);
  assert.equal((await publish(elsewhere.id, { domainId: other, path: "/" })).status, 200);
  const put = (body: Record<string, unknown>) => app.request(`/domains/${d}/routing`, "PUT", body);
  assert.equal((await put({ notFoundPageId: elsewhere.id })).body.code, "domain_not_found_page_invalid");
  const ok = await put({ notFoundPageId: lost.id });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.body.notFoundPage, { id: lost.id, name: "走丢了", path: "/lost" });
  assert.equal(kv(host).raw.notFound, sc(lost));
  const miss = await edge.request(`https://${host}/no/such/page`);
  assert.equal(miss.status, 404);
  assert.ok((await miss.text()).includes("走丢了"));
  // 换到别的域名：自动清空
  assert.equal((await app.request(`/landing-pages/${lost.id}/address`, "POST", { domainId: other, path: "/lost" })).status, 200);
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.notFoundPageId, null);
  assert.equal(kv(host).raw.notFound, undefined);
  // 下线：自动清空
  assert.equal((await put({ notFoundPageId: home.id })).status, 200);
  assert.equal((await app.request(`/landing-pages/${home.id}/unpublish`, "POST")).status, 200);
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.notFoundPageId, null);
});

test("500 pages per domain checked in the write transaction（A4）：到上限后发布就地 409", async () => {
  await freeDomainSlots();
  const host = "lp.full-a.com";
  const d = await activeDomain(host);
  const { DOMAIN_MAX_PAGES } = await import("../shared/domains/api.ts");
  const t = Date.now();
  const rows = Array.from({ length: DOMAIN_MAX_PAGES }, (_, i) => ({ id: `landing_page_${i.toString(16).padStart(32, "0")}`, workspaceId: ws, draftSha: "x", draftSize: 0, draftRev: 1, slug: `full-${i}-x`, publishedVersion: 1, publishedUrl: null, host: "edge", settings: "{}", domainId: d, path: `/f${i}`, updatedAt: t }));
  for (let i = 0; i < rows.length; i += 100) await repo(LandingPages).insert(rows.slice(i, i + 100));
  try {
    const p = await newPage("第 501 页");
    const r = await publish(p.id, { domainId: d, path: "/over" });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.body.code, "lp_domain_full");
  } finally {
    await repo(LandingPages).delete({ domainId: d, draftSha: "x" });
  }
});

test("script down retries redeploy with backoff（评审 M-5）：墓碑写完页面又上线、重新部署失败时按 15 秒起退避重试，不丢", async () => {
  await freeDomainSlots();
  const host = "lp.downretry-a.com";
  const d = await activeDomain(host);
  const p = await newPage("退避重试页");
  assert.equal((await publish(p.id, { domainId: d, path: "/r" })).status, 200);
  const P = await import("../server/landing-pages/publish.ts");
  const { schedulerNow } = await import("../server/engine/scheduler.ts");
  // 让重新部署失败一次：线上那一版的版本行暂时拿走
  const row = await rowOf(p.id);
  const ver = (await repo(LandingPageVersions).findOneBy({ pageId: p.id, version: row.publishedVersion! }))!;
  await repo(LandingPageVersions).delete({ pageId: p.id, version: ver.version });
  try {
    const r = await P.runScriptDown(ws, p.id, JSON.stringify({ down: true }));
    assert.deepEqual(r.payload, { down: true, attempt: 1 });
    assert.equal(r.nextRunAt, schedulerNow() + 15_000);
    const r2 = await P.runScriptDown(ws, p.id, JSON.stringify(r.payload));
    assert.deepEqual(r2.payload, { down: true, attempt: 2 });
    assert.equal(r2.nextRunAt, schedulerNow() + 30_000, "翻倍");
  } finally {
    await repo(LandingPageVersions).insert(ver);
  }
  // 版本回来：重新部署成功，任务结束
  const ok = await P.runScriptDown(ws, p.id, JSON.stringify({ down: true, attempt: 2 }));
  assert.equal(ok.nextRunAt, null);
  assert.equal(siteHtml(p).status, 200);
});
