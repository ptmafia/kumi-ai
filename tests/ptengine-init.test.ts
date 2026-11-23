/**
 * 导入 Ptengine 档案后一键初始化（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 10；设计 2026-11-22-ptengine-native-design.md §2.6）。
 * 假 Ptengine 后端（登录 / 档案列表 / data-query，CP-5 的 PROFILE_NOT_AUTHORIZED）+ 假 Cloudflare + 假 DNS 文件 + 本进程里的分发 Worker。
 * 定时任务不启动，用 _tickSchedulerOnce 推进（初始化步骤、重新部署都是 scheduled_jobs）。sqlite 与 pg 都跑；双节点接着跑在
 * tests/ptengine-init-cluster.test.ts（只在 pg）。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-pt-init-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "pt-init-token", accountId: "acc-pt-init", namespace: "ns-pt-init", zoneId: "zone-pt-init", kvNamespace: "kv-pt-init" };
const TARGET = "domains.kumi-ptinit.dev";
Object.assign(process.env, {
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1",
  INTEGRATION_TIMEOUT_MS: "5000",
  PTENGINE_LOGIN_PER_10MIN: "1000",
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-ptinit.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeEdge } = await import("./helpers/fake-edge.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend({ today: "2026-11-10" });
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("ptengine-init");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const app = await startApp();
const edge = await startFakeEdge(fake, "pt-init-secret");
after(async () => {
  await stopInflightRuns();
  await app.close();
  await edge.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Domains, PtengineProfiles, ScheduledJobs } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { registerInitJob, INIT_JOB } = await import("../server/integrations/ptengine/init.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { _setSchedulerClock, _tickSchedulerOnce } = await import("../server/engine/scheduler.ts");
const { initCounts, initItems, initBusy } = await import("../shared/ptengine.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await registerInitJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();

let T = Date.now();
_setSchedulerClock(() => T);
const ws = app.workspace;

type As = { cookie?: string; headers?: Record<string, string> };
const dns: Record<string, unknown> = {};
function prove(host: string, wsId = ws) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(wsId, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}
async function addDomain(host: string, as?: As): Promise<string> {
  const r = await app.request("/domains", "POST", { host }, as);
  assert.equal(r.status, 200, r.text);
  return r.body.id as string;
}
/** 添加并走到「已连接」 */
async function activeDomain(host: string): Promise<string> {
  const id = await addDomain(host);
  prove(host);
  await S.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await S.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
let seq = 100;
/** 假后端里加一个档案（登录账号 ops 看得到） */
function addProfile(name: string, domains: string[]): string {
  const sid = `site${++seq}`;
  backend.profiles.push({ sid, name, area: "EN", domain: domains.join(","), primaryDomain: domains[0] ?? "", timeZone: "Europe/London" });
  backend.accounts[0].profiles.push(sid);
  return sid;
}
async function importSids(sids: string[], as?: As) {
  const r = await app.request("/ptengine/login", "POST", { email: "ops@kumi.example", password: "pw-ops-1" }, as);
  assert.equal(r.status, 200, r.text);
  const imp = await app.request("/ptengine/import", "POST", { ticket: r.body.ticket, sids }, as);
  assert.equal(imp.status, 200, imp.text);
  return imp.body as { imported: { assetId: string; sid: string; name: string }[]; pack?: { status: string; changes?: number } };
}
const view = async (id: string, as?: As) => {
  const r = await app.request(`/ptengine/profiles/${id}/init`, "GET", undefined, as);
  assert.equal(r.status, 200, r.text);
  return r.body as import("../shared/ptengine.ts").PtengineInitView;
};
async function drain(): Promise<void> {
  for (let i = 0; i < 50 && (await _tickSchedulerOnce(T)) > 0; i++);
}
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
const ptengineWrites = () => backend.calls.filter((c) => /\bmutation\b/.test(String(c.body?.query ?? "")) && !/newPtengineLogin|googleSecondVerification/.test(String(c.body?.query ?? "")));

test("single profile checklist matches actual results", async () => {
  const writesBefore = ptengineWrites().length;
  const match = await addDomain("try.brand-a.com");
  const other = await addDomain("lp.unrelated-a.com");
  const sid = addProfile("英国站", ["www.brand-a.com", "brand-a.com"]);
  const res = await importSids([sid]);
  assert.equal(res.imported.length, 1);
  const id = res.imported[0].assetId;

  // 导入请求返回时后台步骤还没跑：清单写「进行中」
  const v0 = await view(id);
  assert.equal(v0.assign.state, "pending");
  assert.equal(v0.v5.state, "checking");
  assert.ok(initBusy(v0));

  await drain();
  const v = await view(id);
  assert.equal(v.connection.status, "connected");
  assert.equal(v.v5.state, "enabled");
  assert.ok(v.v5.checkedAt);
  assert.ok(v.v5.enableUrl.includes(sid));
  assert.equal(v.assign.state, "done");
  assert.deepEqual(v.assigned.map((a) => [a.host, a.undone]), [["try.brand-a.com", false]]);
  // 清单与库里的实际结果一致
  assert.equal((await repo(Domains).findOneBy({ id: match }))!.profileAssetId, id, "主域匹配的已有域名归到档案");
  assert.equal((await repo(Domains).findOneBy({ id: other }))!.profileAssetId, null, "主域不匹配的不动");
  const row = (await repo(PtengineProfiles).findOneBy({ id }))!;
  assert.equal(row.v5Status, "enabled");
  // 档案已有域名（自动归属的那个）：不再另推荐、域名行并进自动归属那一行
  assert.equal(v.domain.state, "pending");
  assert.ok(!initItems(v).some((i) => i.key === "domain"));
  assert.equal(v.pages.onProfile, 0);
  assert.ok(v.startedAt && v.finishedAt && v.finishedAt >= v.startedAt);
  const c = initCounts(v);
  assert.equal(c.running, 0);
  assert.equal(c.done + c.todo + c.failed + c.running, c.total);
  assert.equal(v.assigned[0].matched, "brand-a.com", "写明因为哪个主域归过来");
  assert.ok(!initBusy(v));
  // 档案详情的「初始化」卡片读的是同一个接口：再读一次一模一样
  assert.deepEqual(await view(id), v);
  // 不调 Ptengine 的任何写接口
  assert.equal(ptengineWrites().length, writesBefore);

  // 没有已有域名的档案：推荐 lp.<主域>，按采集域名判断 Ptengine 已覆盖
  const sid2 = addProfile("推荐站", ["www.brand-a2.com"]);
  const id2 = (await importSids([sid2])).imported[0].assetId;
  await drain();
  const v2 = await view(id2);
  assert.deepEqual(v2.domain, { state: "suggest", host: "lp.brand-a2.com", unicode: "lp.brand-a2.com", covered: false, regDomain: "brand-a2.com" });
  assert.equal(initItems(v2).find((i) => i.key === "domain")?.tone, "optional", "推荐域名是可选项");
  assert.equal(initCounts(v2).todo, 0, "可选的推荐不算「需要你」");
  // 没有采集域名的档案：先加一个自己的域名
  const sid3 = addProfile("美国站", []);
  const id3 = (await importSids([sid3])).imported[0].assetId;
  await drain();
  assert.deepEqual((await view(id3)).domain, { state: "none" });
});

test("multi profile groups and partial failure isolated", async () => {
  const b1 = addProfile("英国站 B", ["www.brand-b.com"]);
  const b2 = addProfile("日本站 B", ["www.brand-b2.jp"]);
  await addDomain("go.brand-b.com");
  // 第二个档案的探测碰上 Ptengine 暂时出错：只影响它这一项
  backend.dataQueryError = { status: 502, code: "BAD_GATEWAY", times: 1, sid: b2 };
  const res = await importSids([b1, b2]);
  assert.equal(res.imported.length, 2);
  const [id1, id2] = res.imported.map((x) => x.assetId);
  await drain();
  const v1 = await view(id1);
  const v2 = await view(id2);
  assert.equal(v1.v5.state, "enabled");
  assert.equal(v1.assigned.length, 1);
  assert.equal(v2.v5.state, "failed");
  assert.ok(v2.v5.error && v2.v5.error.length > 0, "失败写明原因");
  assert.equal(v2.assign.state, "done", "同一档案的其它步骤不受影响");
  assert.equal(v2.assigned.length, 0, "主域不同的档案不抢别人的域名");
  assert.equal(initItems(v2).find((i) => i.key === "v5")?.tone, "failed");
  // 第二个档案（不是本体数据源）：本体行说清用的是哪个档案
  assert.ok(v2.ontology.state === "other" || v2.ontology.state === "later" || v2.ontology.state === "ready" || v2.ontology.state === "review", JSON.stringify(v2.ontology));

  // 重试只重做这一步
  const r = await app.request(`/ptengine/profiles/${id2}/init/retry`, "POST", { step: "v5" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.v5.state, "checking");
  await drain();
  const v2b = await view(id2);
  assert.equal(v2b.v5.state, "enabled");
  assert.equal(v2b.assign.state, "done");
  assert.deepEqual((await view(id1)).assigned, v1.assigned, "另一个档案不受影响");
});

test("auto-assign matching domain then undo restores", async () => {
  const d = await addDomain("promo.brand-c.com");
  const sid = addProfile("C 站", ["shop.brand-c.com"]);
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, id);
  const v = await view(id);
  assert.ok(v.canUndo);

  const u = await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: d });
  assert.equal(u.status, 200, u.text);
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, null, "撤回：域名回到未归属");
  assert.deepEqual(u.body.assigned.map((a: any) => [a.host, a.undone]), [["promo.brand-c.com", true]]);
  assert.equal(u.body.domain.state, "suggest", "撤回后重新推荐添加域名");
  // 重试归属不会把撤回过的再归回来
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/retry`, "POST", { step: "assign" })).status, 200);
  await drain();
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, null);
  // 撤销撤回
  const redo = await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: d, redo: true });
  assert.equal(redo.status, 200, redo.text);
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, id);
  assert.equal(redo.body.assigned[0].undone, false);
  // 域名被别处换了档案：撤回不动它，说明原因
  const sidX = addProfile("另一个", ["www.other-c.com"]);
  const idX = (await importSids([sidX])).imported[0].assetId;
  await drain();
  await repo(Domains).update({ id: d }, { profileAssetId: idX });
  const u2 = await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: d });
  assert.equal(u2.status, 409, u2.text);
  assert.equal(u2.body.code, "ptengine_init_changed");
  const moved = (await view(id)).assigned.find((x: any) => x.domainId === d);
  assert.equal(moved?.movedElsewhere, true, "被改到别的档案照实写，不给撤销");
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.autoProfileId, id, "人为改档案不清自动归属记录");
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, idX);
  const rowAfter = (await repo(Domains).findOneBy({ id: d }))!;
  assert.equal(rowAfter.profileAssignedVia, "auto_init", "撤回没改成：归属来源不动（记在域名行上）");
  // 不是初始化自动归属的域名：不给撤回
  const plain = await addDomain("plain.unrelated-c.com");
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: plain })).status, 404);
});

test("pages on profile domain redeployed with tracking", async () => {
  const d = await activeDomain("lp.brand-d.com");
  const p = await newPage("春季 D");
  const r = await app.request(`/landing-pages/${p.id}/publish`, "POST", { domainId: d, path: "/spring" });
  assert.equal(r.status, 200, r.text);
  await drain();
  const kumiPage = await newPage("Kumi 地址上的页");
  assert.equal((await app.request(`/landing-pages/${kumiPage.id}/publish`, "POST", {})).status, 200);
  const sid = addProfile("D 站", ["www.brand-d.com"]);
  const before = fake.fetchApp(pageScriptName(p.id), "/")!.body;
  assert.ok(!before.includes(`js.ptengine.example/${sid}.js`), "归属前没有追踪代码");

  const id = (await importSids([sid])).imported[0].assetId;
  // 第一趟：初始化归属域名并排重新部署（同一事务）；之后的几趟跑重新部署
  await drain();
  const job = await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_code_redeploy", key: d });
  assert.ok(job, "复用 lp_code_redeploy（键 = 域名 id）");
  const html = fake.fetchApp(pageScriptName(p.id), "/")!.body;
  assert.ok(html.includes(`js.ptengine.example/${sid}.js`), "重新部署后带上追踪代码");
  const v = await view(id);
  assert.equal(v.assigned.length, 1);
  assert.equal(v.assigned[0].pages, 1);
  assert.equal(v.assigned[0].redeploy?.status, "done");
  assert.equal(v.pages.onProfile, 1);
  assert.ok(v.pages.onKumi >= 1, "Kumi 地址上的页面单独计数（发到域名后才计入）");
  assert.equal(v.domain.state, "connected");
  assert.equal(initItems(v).find((i) => i.key === "pages")?.tone, "info");

  // 撤回：页面重新部署、去掉追踪代码
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: d })).status, 200);
  await drain();
  assert.ok(!fake.fetchApp(pageScriptName(p.id), "/")!.body.includes(`js.ptengine.example/${sid}.js`), "撤回后去掉追踪代码");
});

test("v5 probe marks not enabled on PROFILE_NOT_AUTHORIZED", async () => {
  const writesBefore = ptengineWrites().length;
  const sid = addProfile("E 站", ["www.brand-e.com"]);
  backend.v5Off.add(sid);
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  const v = await view(id);
  assert.equal(v.v5.state, "not_enabled");
  assert.ok(v.v5.enableUrl.startsWith("https://"));
  assert.equal(initItems(v).find((i) => i.key === "v5")?.tone, "warn");
  const row = (await repo(PtengineProfiles).findOneBy({ id }))!;
  assert.equal(row.v5Status, "not_enabled");
  assert.equal(row.status, "connected", "没开通不等于凭证失效");
  // 探测是只读的：一次 data-query，带本档案的 sid
  const probes = backend.calls.filter((c) => c.path === "/api/v1/data-query" && c.body?.profile_id === sid);
  assert.equal(probes.length, 1);
  // 到 Ptengine 开通后「重新检查」
  backend.v5Off.delete(sid);
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/retry`, "POST", { step: "v5" })).status, 200);
  await drain();
  assert.equal((await view(id)).v5.state, "enabled");
  assert.equal(ptengineWrites().length, writesBefore, "不调 Ptengine 的任何写接口");
});

test("checklist derived from db after restart", async () => {
  const d = await addDomain("www2.brand-f.com");
  const sid = addProfile("F 站", ["brand-f.com"]);
  const id = (await importSids([sid])).imported[0].assetId;
  // 「重启」：后台还没跑完时，认领它的实例死了（心跳停在过去、步骤停在进行中）——别的实例回收认领后接着跑完
  const job = (await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: INIT_JOB, key: id }))!;
  const p = JSON.parse(job.payload);
  p.steps.assign.state = "running";
  await repo(ScheduledJobs).update({ id: job.id }, { payload: JSON.stringify(p), status: "running", instanceId: "dead-node", heartbeatAt: T - 10 * 60_000, nextRunAt: T - 1000 });
  assert.equal((await view(id)).assign.state, "running", "清单照库里的记录写进行中");
  T += 1000;
  await drain();
  const v = await view(id);
  assert.equal(v.assign.state, "done");
  assert.equal(v.v5.state, "enabled");
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, id);
  const after = (await repo(ScheduledJobs).findOneBy({ id: job.id }))!;
  assert.notEqual(after.instanceId, "dead-node");

  // 清单的每一项都跟着库变：档案行、域名、初始化记录
  await repo(PtengineProfiles).update({ id }, { v5Status: "not_enabled", status: "reconnect" });
  await repo(Domains).update({ id: d }, { status: "active" });
  const v2 = await view(id);
  assert.equal(v2.v5.state, "not_enabled");
  assert.equal(v2.connection.status, "reconnect");
  assert.equal(v2.domain.state, "connected");
  assert.equal(initItems(v2).find((i) => i.key === "connection")?.tone, "failed");
  // 初始化记录过了保留期被删：清单照样按库推导，自动归属记在域名行上，照样列出
  await repo(ScheduledJobs).delete({ id: job.id });
  const v3 = await view(id);
  assert.equal(v3.startedAt, null);
  assert.deepEqual(v3.assigned.map((a: any) => [a.host, a.undone]), [["www2.brand-f.com", false]]);
  assert.equal(v3.v5.state, "not_enabled");
  assert.equal(v3.domain.state, "connected");
  await repo(PtengineProfiles).update({ id }, { status: "connected" });
});

test("ontology count same as ontology page", async () => {
  const w = await app.request("/workspaces", "POST", { name: "本体计数" });
  const wsId = (w.body.id ?? w.body.workspace?.id) as string;
  assert.ok(wsId, w.text);
  const as = { headers: { "x-workspace-id": wsId } };
  const { getOntology, saveDraft } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const boot = (await app.request("/bootstrap")).body;
  const ctx2 = { workspaceId: wsId, userId: boot.user.id, role: "owner" as const };
  await app.request("/ontology/answer-first", "GET", undefined, as);
  const store = {
    name: "store", title: "门店", description: "线下门店。", kind: "entity", origin: "native", storage: "stored", primaryKey: ["store_id"], titleProperty: "name",
    properties: [
      { name: "store_id", title: "门店编号", description: "门店编号。", type: "identifier", required: true },
      { name: "name", title: "名称", description: "门店名称。", type: "text", required: true },
    ],
  };
  await saveDraft(ctx2, "core", { changes: [{ op: "add", kind: "type", name: "store", value: store }] as never });
  await publish(ctx2, "core");

  const sid = addProfile("G 站", ["www.brand-g.com"]);
  const res = await importSids([sid], as);
  assert.equal(res.pack?.status, "review", JSON.stringify(res.pack));
  const id = res.imported[0].assetId;
  await drain();
  const v = await view(id, as);
  assert.equal(v.ontology.state, "review");
  const n = (v.ontology as { changes: number }).changes;
  assert.equal(n, res.pack!.changes, "与导入结果同一个数");
  // 与本体页（src/features/ontology/model.ts changeSummary）同一个数法：摘要里的数加起来
  const { diffDefs } = await import("../shared/ontology/diff.ts");
  const { changeSummary } = await import("../src/features/ontology/model.ts");
  const d = (await getOntology(ctx2, "core")).data as any;
  const summary = changeSummary(diffDefs(d.published, d.draft));
  const total = (summary.match(/\d+/g) ?? []).map(Number).reduce((s, x) => s + x, 0);
  assert.equal(n, total, summary);
  assert.equal(initItems(v).find((i) => i.key === "ontology")?.tone, "todo");

  // 本体数据包没放进去（被人从草稿里删掉）：清单按库写失败，重试补回来
  const { updateDraft } = await import("../server/ontology/auto-apply.ts");
  const coreId = (await getOntology(ctx2, "core")).id;
  await updateDraft(ctx2, coreId, (_cur, data) => data.published as never);
  const vf = await view(id, as);
  assert.equal(vf.ontology.state, "failed");
  assert.equal(initItems(vf).find((i) => i.key === "ontology")?.tone, "failed");
  const rt = await app.request(`/ptengine/profiles/${id}/init/retry`, "POST", { step: "ontology" }, as);
  assert.equal(rt.status, 200, rt.text);
  assert.equal(rt.body.ontology.state, "running");
  await drain();
  assert.equal((await view(id, as)).ontology.state, "review");
});

test("non-manager sees checklist but cannot undo", async () => {
  const d = await addDomain("hi.brand-h.com");
  const sid = addProfile("H 站", ["brand-h.com"]);
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  const editor = await app.addMember("editor");
  const v = await view(id, editor);
  assert.equal(v.assigned.length, 1, "看得到同一份清单");
  assert.equal(v.canUndo, false);
  assert.equal(v.canEdit, false, "对档案只有查看权限");
  const u = await app.request(`/ptengine/profiles/${id}/init/undo`, "POST", { domainId: d }, editor);
  assert.equal(u.status, 403, u.text);
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, id, "越权撤回没有生效");
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/retry`, "POST", { step: "v5" }, editor)).status, 403);
  const viewer = await app.addMember("viewer");
  assert.equal((await view(id, viewer)).canUndo, false);
  // 看不到档案的人：404
  const { Assets } = await import("../server/db/entities.ts");
  await repo(Assets).update({ id }, { visibility: "private" });
  assert.equal((await app.request(`/ptengine/profiles/${id}/init`, "GET", undefined, editor)).status, 404);
  await repo(Assets).update({ id }, { visibility: "view" });
});

test("manually unbound domain is not re-assigned and shows as reverted", async () => {
  const d = await addDomain("x.brand-j.com");
  const sid = addProfile("J 站", ["brand-j.com"]);
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, id);
  // 在域名详情里把档案解绑（不是经初始化撤回）
  const r = await app.request(`/domains/${d}`, "PATCH", { profileAssetId: null, confirm: true });
  assert.equal(r.status, 200, r.text);
  const v = await view(id);
  assert.deepEqual(v.assigned.map((a) => [a.host, a.undone]), [["x.brand-j.com", true]], "照实写已改回");
  assert.equal((await app.request(`/ptengine/profiles/${id}/init/retry`, "POST", { step: "assign" })).status, 200);
  await drain();
  assert.equal((await repo(Domains).findOneBy({ id: d }))!.profileAssetId, null, "重试归属不把人解绑的再归回来");
});

test("v5 probe: only 2xx counts as enabled, other errors are retryable failures", async () => {
  const sid = addProfile("K 站", ["www.brand-k.com"]);
  backend.dataQueryError = { status: 400, code: "INVALID_PARAMS", times: 1, sid };
  const id = (await importSids([sid])).imported[0].assetId;
  await drain();
  const v = await view(id);
  assert.equal(v.v5.state, "failed");
  assert.equal((await repo(PtengineProfiles).findOneBy({ id }))!.v5Status ?? null, null, "判不出就不写开通情况");
});

test("batch init view and cross-workspace access", async () => {
  const sid1 = addProfile("L1 站", ["www.brand-l1.com"]);
  const sid2 = addProfile("L2 站", ["www.brand-l2.com"]);
  const ids = (await importSids([sid1, sid2])).imported.map((x) => x.assetId);
  await drain();
  const many = await app.request(`/ptengine/init?ids=${ids.join(",")}`);
  assert.equal(many.status, 200, many.text);
  assert.deepEqual(many.body.items.map((x: any) => x.profileId), ids);
  assert.ok(many.body.items.every((x: any) => x.v5 && !x.error));
  // 别的工作空间：看不到、改不了
  const w = await app.request("/workspaces", "POST", { name: "别的空间" });
  const as = { headers: { "x-workspace-id": (w.body.id ?? w.body.workspace?.id) as string } };
  assert.equal((await app.request(`/ptengine/profiles/${ids[0]}/init`, "GET", undefined, as)).status, 404);
  assert.equal((await app.request(`/ptengine/profiles/${ids[0]}/init/retry`, "POST", { step: "v5" }, as)).status, 404);
  assert.equal((await app.request(`/ptengine/profiles/${ids[0]}/init/undo`, "POST", { domainId: "domain_aaaaaaaaaaaa" }, as)).status, 404);
  const other = await app.request(`/ptengine/init?ids=${ids.join(",")}`, "GET", undefined, as);
  assert.equal(other.status, 200);
  assert.ok(other.body.items.every((x: any) => x.error && !x.v5), "别的空间批量读只拿到错误");
});
