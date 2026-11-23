/**
 * 站内触达的发布、更新投放、停止（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 29；server/onsite/{publish,sync,trigger,tools,remote-delete}.ts、
 * server/integrations/ptengine/engage/onsite.ts）：确认卡（界面与 Agent 同一份；Agent 的发布 / 更新 / 停止卡 Solo 与免确认名单都不放行）、草稿直接执行、
 * 更新投放只列改动且人群 / 页面高亮、可恢复编排（每一步注入失败、重试幂等、放弃）、回读不一致不发布、4.0 POPUP / STICKY_BAR 正文与开关、
 * 页面事件触发脚本只在投放中注入、停止后移除（无页面事件时产物逐字节不变）、页面换地址后跟着更新、「在 Ptengine 里被改过」与两种处理、排期到期同步、
 * 彻底删除后的可恢复清理、工作空间删除、越权。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端（按 backend engagev4 源码语义建模）+ 脚本化模型。
 * 不调用任何真实 Ptengine 接口。后台任务手动推（_tickSchedulerOnce）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_WRITE;
process.env.PTENGINE_ONSITE_WRITE = "on";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";

const tmp = mkdtempSync(join(tmpdir(), "kumi-ospub-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "osp-token", accountId: "acc-osp", namespace: "ns-osp", zoneId: "zone-osp", kvNamespace: "kv-osp" };
const TARGET = "domains.kumi-osp.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-osp.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("onsite-publish");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, OnsiteMessages, Audit, ScheduledJobs } = await import("../server/db/entities.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset, shareAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const P = await import("../server/onsite/publish.ts");
const SY = await import("../server/onsite/sync.ts");
const RD = await import("../server/onsite/remote-delete.ts");
const sched = await import("../server/engine/scheduler.ts");
const { kumiAgentId } = await import("../server/engine/kumi.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
const { callInternalGraphql } = await import("../server/integrations/ptengine/proxy.ts");
const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
const W = await import("../server/integrations/ptengine/engage/wire.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await P.registerOnsitePublishJob();
await SY.registerOnsiteSyncJob();
await RD.registerOnsiteRemoteDeleteJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "osp-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("osp-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

beforeEach(async () => {
  await _resetRateLimitsForTests();
  backend.engageFail = null;
  backend.engageDelay = null;
  backend.engageMangle = null;
  backend.engageFailAfter = null;
  fake.failNext(0, 500);
  process.env.PTENGINE_ONSITE_WRITE = "on";
});

// ── 准备 ─────────────────────────────────────────────

let seq = 0;
async function seedProfile(name: string, domains: string[]): Promise<{ id: string; sid: string }> {
  const sid = `os${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t, v5Status: "not_enabled", v5CheckedAt: t,
  } as any);
  return { id: a.id, sid };
}
const dns: Record<string, unknown> = {};
async function activeDomain(host: string, profileAssetId: string): Promise<string> {
  const r = await app.request("/domains", "POST", { host, profileAssetId });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await DS.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await DS.runCheck(ws, id);
  await repo(Domains).update({ id }, { ptengineReg: "covered" });
  return id;
}

const site = await seedProfile("英国站", ["shop.kumi-osp.com"]);
const FORM_GOAL = { goal_id: randomUUID(), name: "表单提交", event: "kumi_form_submit" };
backend.goals.splice(0, backend.goals.length, FORM_GOAL);

/** 客户站上的一条（追踪代码人工确认装好）+ 写好的创意（标题换成 headline） */
async function siteOnsite(name: string, form: "popup" | "sticky_bar" = "popup", headline = "试用装只剩 300 份", path = "/cica"): Promise<string> {
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "给回访的人一个试用装", target: { url: `https://shop.kumi-osp.com${path}` }, profileId: site.id, form, name });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  assert.equal((await app.request(`/onsite-messages/${id}/site-check/manual`, "POST", { installed: true })).status, 200);
  await writeCreative(id, headline);
  return id;
}
async function writeCreative(id: string, headline: string): Promise<number> {
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  const src = String(c.source).replace(/写一句标题|写一句话：给谁、什么好处|>[^<>]{1,40}<\/h2>/, (m: string) => (m.startsWith(">") ? `>${headline}</h2>` : headline));
  const s = await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  assert.equal(s.status, 200, s.text);
  return s.body.rev as number;
}
const view = async (id: string, as?: { cookie: string }) => (await app.request(`/onsite-messages/${id}`, "GET", undefined, as)).body;
const rowOf = async (id: string) => (await repo(OnsiteMessages).findOneBy({ id }))!;
const publishPlan = (ids: string[], as?: { cookie: string }) => app.request("/onsite-messages/publish-plan", "POST", { ids }, as);
async function publish(ids: string[]): Promise<void> {
  const p = await publishPlan(ids);
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.blocking, [], JSON.stringify(p.body.blocking));
  const r = await app.request("/onsite-messages/publish", "POST", { ids, fingerprint: p.body.fingerprint });
  assert.equal(r.status, 200, r.text);
}
/** 推后台任务直到这条停下（没有编排任务了，或停在某一步）；顺带把页面的重新部署也推完 */
async function pump(id: string): Promise<any> {
  for (let i = 0; i < 120; i++) {
    await sched._tickSchedulerOnce(Date.now() + 1_000);
    const r = await rowOf(id);
    const job = await P.onsiteJobOf(ws, id);
    const redeploy = await repo(ScheduledJobs).count({ where: { workspaceId: ws, kind: "lp_code_redeploy", status: "running" } });
    if ((!job || r.error) && !redeploy) {
      // 页面重新部署是另一个任务：再推几次让它跑完
      for (let k = 0; k < 5; k++) await sched._tickSchedulerOnce(Date.now() + 1_000);
      return view(id);
    }
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("编排任务没有停下来");
}
const engageOf = (id: string | null) => (id ? backend.engages.get(id) : undefined);
const callsOf = (n: number, field: string) => backend.calls.slice(n).filter((c) => new RegExp(`${field}\\s*\\(`).test(String(c.body?.query ?? "")));
const updateInputOf = (c: { body?: any }) => JSON.parse(gunzipSync(Buffer.from(String(c.body?.variables?.gzipBase64Input ?? ""), "base64")).toString());

async function withSolo<T>(fn: () => Promise<T>): Promise<T> {
  const set = (approval: string) => app.request("/settings/assistant", "PUT", { permissions: { approval } });
  assert.equal((await set("solo")).status, 200);
  try {
    return await fn();
  } finally {
    assert.equal((await set("ask")).status, 200);
  }
}
async function startRun(onsiteId: string, input: string, o: { approvalMode?: "solo" } = {}) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: onsiteId, name: "弹窗" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  if (o.approvalMode) await updateRows("sessions", { id: sid }, { approvalMode: o.approvalMode });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
/** 先加载技能（站内触达工具跟着 onsite-messaging 按需激活），再依次调这些工具；工具结果记进 results */
function calls(steps: { name: string; args: unknown }[], results: string[] = [], seen: string[][] = [], load = true) {
  return (i: ScriptInput) => {
    seen.push(i.tools);
    const all = [...(load ? [{ name: "load_skill", args: { name: "onsite-messaging" } }] : []), ...steps];
    if (i.toolResults.length) results.push(i.toolResults.at(-1)!.content);
    const s = all[i.toolResults.length];
    return s ? { calls: [{ id: `c_${s.name}_${i.toolResults.length}_${Math.random().toString(36).slice(2, 6)}`, name: s.name, args: s.args }] } : { text: "好了" };
  };
}
async function approve(runId: string, component: string) {
  const w = await app.waitRun(runId, (x) => x.status !== "running");
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = w.actions.find((a: any) => a.status === "awaiting_approval");
  assert.equal(act.preview.component, component);
  return { w, act };
}

// ── 确认卡 ─────────────────────────────────────────

test("publish update stop delete cards never auto-confirm (solo)：Solo + 免确认名单下发布 / 更新投放 / 停止都停在确认卡；卡上形式 + 一句文案、人群、页面、时机、频次、排期、档案、配额；确认后后台执行；删除：投放中拦下，停止后删除排可恢复清理", async () => {
  const id = await siteOnsite("Solo 弹窗");
  const kumi = await kumiAgentId(ctx);
  for (const tool of ["onsite_publish", "onsite_update", "onsite_stop"]) {
    const add = await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool });
    assert.ok([200, 400].includes(add.status), add.text);
  }
  const n = backend.calls.length;
  const seen: string[][] = [];
  script = calls([{ name: "onsite_publish", args: { ids: [id] } }], [], seen);
  const { runId, card } = await withSolo(async () => {
    const runId = await startRun(id, "发布这条弹窗", { approvalMode: "solo" });
    return { runId, card: await approve(runId, "onsite_publish") };
  });
  assert.ok(!seen[0]!.includes("onsite_publish"), "首轮不激活（按需跟着技能来）");
  assert.ok(seen[1]!.includes("onsite_publish") && seen[1]!.includes("onsite_draft") && seen[1]!.includes("onsite_stop"), "加载技能后有站内触达工具");
  const d = card.act.preview.data;
  assert.equal(d.action, "publish");
  assert.equal(d.items.length, 1);
  assert.equal(d.items[0].formLabel, "弹窗 · 居中");
  assert.equal(d.items[0].copy, "试用装只剩 300 份");
  assert.equal(d.items[0].audience.label, "全部访客");
  assert.deepEqual(d.items[0].pages, ["地址等于 https://shop.kumi-osp.com/cica"]);
  assert.equal(d.items[0].start, "进入页面 5 秒后");
  assert.equal(d.items[0].frequency, "每次访问最多 1 次");
  assert.equal(d.items[0].schedule, "现在开始，一直投放");
  assert.equal(d.profiles[0].name, "英国站");
  assert.ok(d.quota && "limit" in d.quota, "带月投放人数配额");
  assert.deepEqual(d.blocking, []);
  assert.equal(callsOf(n, "createEngageV4").length + callsOf(n, "updateEngageV4").length, 0, "没人确认就不写 Ptengine");
  assert.equal((await rowOf(id)).status, "draft");
  assert.equal((await app.request(`/actions/${card.act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && (await rowOf(id)).status === "draft"; i++) await new Promise((res) => setTimeout(res, 20));
  const done = app.waitRun(runId);
  const v = await pump(id);
  await done;
  assert.equal(v.status, "live", JSON.stringify(v.progress));
  assert.equal(engageOf(v.engageId)?.status, "RUNNING");
  assert.equal(await repo(Audit).count({ where: { target: id, action: "onsite_message.publish" } }), 1, "确认一次、发布一次");

  // 更新投放（改频次）：同样停在卡上，只列改动
  const rules = { ...v.rules, frequency: "per_visitor" };
  script = calls([{ name: "onsite_update", args: { id, rules } }]);
  const up = await withSolo(async () => {
    const runId2 = await startRun(id, "改成每位访客只看一次", { approvalMode: "solo" });
    return { runId2, card: await approve(runId2, "onsite_update") };
  });
  assert.deepEqual(up.card.act.preview.data.changes.map((c: any) => c.field), ["frequency"]);
  assert.equal(up.card.act.preview.data.changes[0].after, "每位访客只看到 1 次");
  assert.equal((await rowOf(id)).status, "live", "没确认不更新");
  assert.equal((await app.request(`/actions/${up.card.act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && (await rowOf(id)).status === "live" && !(await rowOf(id)).stage; i++) await new Promise((res) => setTimeout(res, 20));
  const done2 = app.waitRun(up.runId2);
  const v2 = await pump(id);
  await done2;
  assert.equal(v2.status, "live");
  assert.equal(v2.rules.frequency, "per_visitor");
  assert.deepEqual(engageOf(v2.engageId)!.trigger.stop, [{ type: "SeenTimes", value: 1, condition: ">" }]);

  // 删除：投放中拦下
  const del = await app.request(`/assets/${id}?purge=1`, "DELETE");
  assert.equal(del.status, 409, del.text);
  // 停止：卡
  script = calls([{ name: "onsite_stop", args: { id } }]);
  const st = await withSolo(async () => {
    const runId3 = await startRun(id, "先停掉", { approvalMode: "solo" });
    return { runId3, card: await approve(runId3, "onsite_stop") };
  });
  assert.equal(st.card.act.preview.data.action, "stop");
  assert.equal((await rowOf(id)).status, "live", "没确认不停");
  assert.equal((await app.request(`/actions/${st.card.act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && !(await rowOf(id)).stage && (await rowOf(id)).status === "live"; i++) await new Promise((res) => setTimeout(res, 20));
  const done3 = app.waitRun(st.runId3);
  const v3 = await pump(id);
  await done3;
  assert.equal(v3.status, "stopped");
  assert.equal(engageOf(v3.engageId)!.status, "PAUSE");
  assert.equal(await repo(ScheduledJobs).count({ where: { workspaceId: ws, kind: "onsite_sync", key: id } }), 0, "停止后不再同步");
  // 界面：确认卡同一份；指纹不对 / 没带都不发布
  const id2 = await siteOnsite("界面卡", "popup", "第二条", "/two");
  assert.equal((await app.request("/onsite-messages/publish", "POST", { ids: [id2] })).status, 400);
  const bad = await app.request("/onsite-messages/publish", "POST", { ids: [id2], fingerprint: "0123456789abcdef" });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "onsite_plan_changed");
  assert.equal(bad.body.details.plan.items[0].id, id2, "带回新的确认卡");
  // 卡确认之后创意又改了：旧卡的指纹不能发布
  const p0 = (await publishPlan([id2])).body;
  await writeCreative(id2, "改过的标题");
  assert.equal((await app.request("/onsite-messages/publish", "POST", { ids: [id2], fingerprint: p0.fingerprint })).body.code, "onsite_plan_changed");
  assert.equal((await rowOf(id2)).status, "draft");
  // 删除已停止的：Kumi 照常删，Ptengine 那条交给后台清理（不阻塞删除）
  const engageId = v3.engageId as string;
  backend.engageFail = { op: "deleteEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  const gone = await app.request(`/assets/${id}?purge=1`, "DELETE");
  assert.ok([200, 204].includes(gone.status), gone.text);
  assert.equal(await repo(OnsiteMessages).count({ where: { id } }), 0, "Kumi 这边删掉了");
  const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: "onsite_remote_delete", key: engageId } });
  assert.ok(job, "排了清理任务");
  await sched._tickSchedulerOnce(Date.now() + 1_000);
  assert.ok(!engageOf(engageId)!.deletedAt, "第一次 Ptengine 502：没删成");
  assert.equal(JSON.parse((await repo(ScheduledJobs).findOneByOrFail({ id: job!.id })).payload).attempts, 1, "退避重排");
  await sched._tickSchedulerOnce(Date.now() + 120_000);
  assert.ok(engageOf(engageId)!.deletedAt, "重试删掉了");
  assert.equal(await repo(Audit).count({ where: { target: id, action: "onsite_message.remote_deleted" } }), 1);
});

test("draft edits need no confirmation：onsite_draft 建草稿、改人群 / 规则 / 名称直接执行（普通确认模式也不出卡），不调 Ptengine；投放中的改动被拒、引导走 onsite_update", async () => {
  const id = await siteOnsite("草稿直接改");
  const n = backend.calls.length;
  const results: string[] = [];
  script = calls(
    [
      { name: "onsite_draft", args: { id, rules: { ...(await view(id)).rules, frequency: "every_view" }, name: "草稿直接改 · 2" } },
      { name: "onsite_draft", args: { start: "sentence", brief: "首次来访的人送免运费", target: { url: "https://shop.kumi-osp.com/new" }, profileId: site.id, form: "sticky_bar" } },
    ],
    results,
  );
  const runId = await startRun(id, "改成每次打开都出现，再建一条悬浮条");
  const w = await app.waitRun(runId);
  assert.equal(w.status, "completed", w.error);
  assert.equal(w.actions.filter((a: any) => a.status === "awaiting_approval").length, 0, "草稿操作不出确认卡");
  const v = await view(id);
  assert.equal(v.rules.frequency, "every_view");
  assert.equal(v.name, "草稿直接改 · 2");
  const created = JSON.parse(results.at(-1)!.slice(results.at(-1)!.indexOf("{")));
  assert.equal(created.ok, true, results.at(-1));
  assert.equal(created.onsite.form, "sticky_bar");
  assert.equal(backend.calls.slice(n).filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length, 0, "不写 Ptengine");
  // 投放中：直接改规则被拒
  await publish([id]);
  assert.equal((await pump(id)).status, "live");
  const r2: string[] = [];
  script = calls([{ name: "onsite_draft", args: { id, rules: { ...(await view(id)).rules, frequency: "per_visit" } } }], r2);
  await app.waitRun(await startRun(id, "改回每次访问一次"));
  assert.match(r2.at(-1)!, /onsite_live_edit/);
  assert.equal((await view(id)).rules.frequency, "every_view");
});

test("audience change highlighted on update card：更新投放卡只列改动——人群 / 页面变了高亮、频次不高亮；没有改动时阻止；确认后写进 Ptengine 并重新发布，生效的内容换成新的", async () => {
  const id = await siteOnsite("改人群");
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "live");
  const audience = { source: "condition", conditions: [{ field: "visitor", is: "returning" }] };
  const rules = { ...v.rules, pages: [{ kind: "url", match: "starts_with", value: "https://shop.kumi-osp.com/cica" }], frequency: "per_visitor" };
  const p = await app.request(`/onsite-messages/${id}/update-plan`, "POST", { audience, rules });
  assert.equal(p.status, 200, p.text);
  const byField = Object.fromEntries(p.body.changes.map((c: any) => [c.field, c]));
  assert.deepEqual(Object.keys(byField).sort(), ["audience", "frequency", "pages"]);
  assert.equal(byField.audience.highlight, true);
  assert.equal(byField.audience.before, "全部访客");
  assert.equal(byField.audience.after, "条件人群：回访");
  assert.equal(byField.pages.highlight, true);
  assert.equal(byField.frequency.highlight, false);
  assert.deepEqual(p.body.blocking, []);
  // 没有改动：阻止
  const same = await app.request(`/onsite-messages/${id}/update-plan`, "POST", {});
  assert.ok(same.body.blocking.some((b: any) => b.code === "onsite_no_changes"));
  // 投放中直接改规则被拒（走更新投放）
  assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules })).body.code, "onsite_live_edit");
  const n = backend.calls.length;
  const r = await app.request(`/onsite-messages/${id}/update`, "POST", { audience, rules, fingerprint: p.body.fingerprint });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.status, "updating");
  const v2 = await pump(id);
  assert.equal(v2.status, "live", JSON.stringify(v2.progress));
  assert.deepEqual(v2.audience, audience);
  const e = engageOf(v2.engageId)!;
  assert.equal(e.usergroups[0].type, "CONDITION");
  assert.equal(e.usergroups[0].value.value[0], "RV");
  assert.deepEqual(e.conditions[0].when[0], { type: "URL", condition: "[(", value: "https://shop.kumi-osp.com/cica" });
  assert.equal(callsOf(n, "publishEngageV4").length, 1, "投放中改了要再发布一次才生效");
  assert.equal(callsOf(n, "createEngageV4").length, 0, "沿用同一条记录");
  // 生效的内容换成新的：再看卡没有改动
  assert.ok((await app.request(`/onsite-messages/${id}/update-plan`, "POST", {})).body.blocking.some((b: any) => b.code === "onsite_no_changes"));
  // 改创意也走更新投放：卡上写文案改动
  await writeCreative(id, "还有 300 份，寄给你试试");
  const c = await app.request(`/onsite-messages/${id}/update-plan`, "POST", {});
  assert.deepEqual(c.body.changes.map((x: any) => x.field), ["creative"]);
  assert.equal(c.body.changes[0].before, "试用装只剩 300 份");
  assert.equal(c.body.changes[0].after, "还有 300 份，寄给你试试");
});

// ── 可恢复编排 ───────────────────────────────────────

test("publish failure each step retry idempotent：compile / record / verify / publish 各注入一次失败——停在那一步、原因、访客看不到；重试从这一步接着做，Ptengine 里只有一条记录、只建一次", async () => {
  // compile：确认之后档案的时区坏了（卡上还是好的，编排编译时翻译不了）
  const injections: Record<string, { arm: (id: string) => Promise<void> | void; afterStart?: () => Promise<void>; disarm: (id: string) => Promise<void> | void }> = {
    compile: { arm: () => undefined, afterStart: async () => void (await repo(PtengineProfiles).update({ id: site.id }, { timeZone: "Mars/Olympus" })), disarm: async () => void (await repo(PtengineProfiles).update({ id: site.id }, { timeZone: TZ })) },
    record: { arm: () => void (backend.engageFail = { op: "createEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }), disarm: () => void (backend.engageFail = null) },
    verify: {
      // Ptengine 吞掉了弹窗内容（每次写完都把 PC 端的弹窗改掉）：补写一次仍不一致 → 停在核对
      arm: () => void (backend.engageMangle = (op, e) => {
        if (op === "updateEngageV4") for (const v of e.versions) for (const t of v.terminals) if (t.type === 2 && t.popup?.[0]) t.popup = [{ ...t.popup[0], popupName: "被改了" }];
      }),
      disarm: () => void (backend.engageMangle = null),
    },
    publish: { arm: () => void (backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }), disarm: () => void (backend.engageFail = null) },
  };
  for (const [stage, inj] of Object.entries(injections)) {
    const id = await siteOnsite(`失败 ${stage}`, "popup", `标题 ${stage}`, `/fail-${stage}`);
    const n = backend.calls.length;
    await inj.arm(id);
    await publish([id]);
    await inj.afterStart?.();
    const v = await pump(id);
    assert.equal(v.status, "publishing", stage);
    assert.equal(v.progress.stage, stage, `${stage}：${JSON.stringify(v.progress)}`);
    assert.ok(v.progress.failed?.message, stage);
    assert.deepEqual(v.progress.done, ["compile", "record", "verify", "publish"].slice(0, ["compile", "record", "verify", "publish"].indexOf(stage)));
    const e = v.engageId ? engageOf(v.engageId) : undefined;
    assert.ok(!e || e.status !== "RUNNING", `${stage}：访客看不到`);
    // 发布 / 更新进行中：创意不能改
    const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
    assert.equal((await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: c.source, envelope: c.envelope })).body.code, "onsite_busy");
    await inj.disarm(id);
    assert.equal((await app.request(`/onsite-messages/${id}/job/retry`, "POST", {})).status, 200);
    const v2 = await pump(id);
    assert.equal(v2.status, "live", `${stage}：${JSON.stringify(v2.progress)}`);
    const mine = [...backend.engages.values()].filter((x) => x.id === v2.engageId && !x.deletedAt);
    assert.equal(mine.length, 1, stage);
    assert.equal(mine[0]!.status, "RUNNING");
    const created = callsOf(n, "createEngageV4").filter((x) => x.body?.variables?.input?.id === v2.engageId);
    assert.ok(created.length <= 2 && [...backend.engages.values()].filter((x) => x.name === `失败 ${stage}`).length === 1, `${stage}：只有一条记录`);
  }
  // 建记录时 Ptengine 其实建好了、回包丢了：重试按幂等键找回，不再建
  const id = await siteOnsite("回包丢了", "popup", "回包丢了", "/lost");
  backend.engageFailAfter = "createEngageV4";
  await publish([id]);
  assert.equal((await pump(id)).progress.stage, "record");
  assert.equal((await rowOf(id)).engageId, null, "Kumi 没记下 id");
  const before = callsOf(0, "createEngageV4").length;
  await app.request(`/onsite-messages/${id}/job/retry`, "POST", {});
  const done = await pump(id);
  assert.equal(done.status, "live");
  assert.equal(callsOf(0, "createEngageV4").length, before, "不再建");
  assert.equal([...backend.engages.values()].filter((x) => x.name === "回包丢了").length, 1);
  // 停在「开始投放」但 Ptengine 其实已经开始了：只给重试（不给放弃），重试直接进入投放中、不再发布
  const id2 = await siteOnsite("已经开始了", "popup", "已经开始了", "/started");
  backend.engageFailAfter = "publishEngageV4";
  await publish([id2]);
  const v = await pump(id2);
  assert.equal(v.progress.stage, "publish");
  assert.equal(v.progress.failed.liveInPtengine, true);
  assert.equal(v.progress.canDiscard, false);
  assert.equal((await app.request(`/onsite-messages/${id2}/job/discard`, "POST", {})).body.code, "onsite_cannot_discard");
  const pubs = callsOf(0, "publishEngageV4").length;
  await app.request(`/onsite-messages/${id2}/job/retry`, "POST", {});
  assert.equal((await pump(id2)).status, "live");
  assert.equal(callsOf(0, "publishEngageV4").length, pubs, "不再发布一次");
  // 放弃发布：回到草稿，Ptengine 里的是草稿（访客看不到），下次发布沿用同一条
  const id3 = await siteOnsite("放弃发布", "popup", "放弃发布", "/discard");
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await publish([id3]);
  const v3 = await pump(id3);
  assert.equal(v3.progress.canDiscard, true);
  assert.equal((await app.request(`/onsite-messages/${id3}/job/discard`, "POST", {})).status, 200);
  const v4 = await view(id3);
  assert.equal(v4.status, "draft");
  assert.equal(v4.progress, null);
  assert.equal(engageOf(v4.engageId)!.status, "DRAFT");
  await publish([id3]);
  const v5 = await pump(id3);
  assert.equal(v5.status, "live");
  assert.equal(v5.engageId, v4.engageId, "沿用同一条记录");
});

test("readback mismatch blocks publish：Ptengine 写进去的人群和 Kumi 写的不一样（补写一次仍不一样）→ 停在核对、不发布；英文界面原因是英文", async () => {
  const id = await siteOnsite("回读不一致");
  backend.engageMangle = (op, e) => {
    if (op === "updateEngageV4") e.usergroups = [{ type: "USER_GROUP", value: ["somebody-else"] }];
  };
  const n = backend.calls.length;
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "publishing");
  assert.equal(v.progress.stage, "verify");
  assert.equal(v.progress.failed.code, "onsite_readback_mismatch");
  assert.deepEqual((JSON.parse((await rowOf(id)).error!) as any).details.fields, ["audience"]);
  assert.equal(callsOf(n, "updateEngageV4").length, 2, "补写了一次");
  assert.equal(callsOf(n, "publishEngageV4").length, 0, "不发布");
  assert.equal(engageOf(v.engageId)!.status, "DRAFT");
  const en = await app.request(`/onsite-messages/${id}`, "GET", undefined, { headers: { "accept-language": "en" } });
  assert.match(en.body.progress.failed.message, /^The Ptengine record/);
});

test("v4 payload popup and sticky bar：createEngageV4 写 POPUP / STICKY_BAR、isABTest false、4.0、一个版本流量 1、两端各一份信封（悬浮条也落在 popup 列表、位置 pos-sticky-*）、记录顶层触发；开关关着零调用、确认卡写明；A/B 的开关放不过站内触达的写", async () => {
  const pop = await siteOnsite("弹窗正文", "popup", "弹窗正文", "/payload-pop");
  await repo(OnsiteMessages).update({ id: pop }, { rules: JSON.stringify({ ...JSON.parse((await rowOf(pop)).rules), device: "pc", goal: { kind: "form", formId: "fm_x" } }) });
  const bar = await siteOnsite("悬浮条正文", "sticky_bar", "首次领取免运费", "/payload-bar");
  const n = backend.calls.length;
  await publish([pop, bar]);
  await pump(pop);
  await pump(bar);
  const created = callsOf(n, "createEngageV4").map((c) => c.body.variables.input);
  const ip = created.find((x) => x.name === "弹窗正文")!;
  const ib = created.find((x) => x.name === "悬浮条正文")!;
  for (const [i, type] of [[ip, "POPUP"], [ib, "STICKY_BAR"]] as const) {
    assert.equal(i.engageType, type);
    assert.equal(i.isABTest, false);
    assert.equal(i.engageVersion, "4.0");
    assert.equal(i.antiFlicker, false);
    assert.equal(i.versions.length, 1);
    assert.equal(i.versions[0].rate, 1);
    assert.equal(i.versions[0].controlGroup, false);
    assert.deepEqual(i.versions[0].terminals.map((t: any) => t.type).sort(), [1, 2]);
    for (const t of i.versions[0].terminals) {
      assert.equal(t.popup.length, 1);
      assert.equal(t.popup[0].widgets[0].widgetNodes.commonStyle, "");
      assert.ok(!("stickybar" in t) && !("inline" in t));
    }
    assert.ok(Array.isArray(i.trigger.start) && i.trigger.frequency.type === "session", "触发写在记录顶层");
  }
  // 只投电脑：手机端关着；悬浮条位置 pos-sticky-top、stickyMode float
  assert.deepEqual(Object.fromEntries(ip.versions[0].terminals.map((t: any) => [t.type, t.status])), { 1: 0, 2: 1 });
  assert.equal(ib.versions[0].terminals[0].popup[0].widgets[0].widgetSettings.position, "pos-sticky-top");
  assert.equal(ib.versions[0].terminals[0].popup[0].widgets[0].widgetSettings.stickyMode, "float");
  assert.deepEqual(ip.usergroups, []);
  assert.deepEqual(ip.conditions, [{ when: [{ type: "CombinedPage", condition: "==", value: "https://shop.kumi-osp.com/payload-pop" }] }]);
  // Kumi 表单提交 → 档案里以 kumi_form_submit 触发的目标（create 不收目标，接着 updateEngageV4 写）
  const upd = callsOf(n, "updateEngageV4").map(updateInputOf).find((x) => x.name === "弹窗正文")!;
  assert.deepEqual(upd.goals, [{ id: FORM_GOAL.goal_id, mode: "impression" }]);
  // 开关关着：确认卡写明、零调用
  const off = await siteOnsite("开关关着", "popup", "开关关着", "/off");
  process.env.PTENGINE_ONSITE_WRITE = "off";
  const card = (await publishPlan([off])).body;
  assert.ok(card.blocking.some((b: any) => b.code === "ptengine_onsite_write_off"));
  const m = backend.calls.length;
  const p = await loadProfile(ctx, site.id, "edit");
  await assert.rejects(callInternalGraphql(ctx, p, { query: W.PUBLISH_MUTATION, variables: { id: randomUUID() } }, { purpose: "onsite" }), (e: any) => e.code === "ptengine_onsite_write_off");
  assert.equal(backend.calls.length, m, "零调用");
  // A/B 的开关开着也放不过站内触达的写：用途 abtest 的正文检查不收 POPUP
  process.env.PTENGINE_ABTEST_WRITE = "on";
  try {
    await assert.rejects(callInternalGraphql(ctx, p, { query: W.V4_CREATE_MUTATION, variables: { input: ip } }), (e: any) => e.status === 403);
    await assert.rejects(callInternalGraphql(ctx, p, { query: W.SCHEDULE_MUTATION, variables: { id: randomUUID() } }), (e: any) => e.status === 403);
  } finally {
    delete process.env.PTENGINE_ABTEST_WRITE;
  }
  assert.equal(backend.calls.length, m);
  process.env.PTENGINE_ONSITE_WRITE = "on";
  // 正文检查：带脚本的信封不往外写
  const bad = structuredClone(ip);
  bad.id = randomUUID();
  bad.versions[0].terminals[0].popup[0].widgets[0].widgetNodes.html += "<script>alert(1)</script>";
  await assert.rejects(callInternalGraphql(ctx, p, { query: W.V4_CREATE_MUTATION, variables: { input: bad } }, { purpose: "onsite" }), (e: any) => e.status === 403);
});

test("page event trigger injected only while live and removed after stop：Kumi 页上「开始填表 N 秒没提交」——投放后重新部署带触发脚本（showPopup 记录 id），停止后再部署去掉、与之前逐字节一致；页面换地址后跟着更新页面规则", async () => {
  const prof = await seedProfile("页面档案", []);
  const domainId = await activeDomain("lp.kumi-osp-event.com", prof.id);
  const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>试用</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="hero-t">试用装</h2></div></section></body></html>`;
  const pg = await app.request("/landing-pages", "POST", { name: "试用页" });
  assert.equal((await app.request(`/landing-pages/${pg.body.id}/draft`, "PUT", { baseRev: pg.body.draftRev, source: PAGE })).status, 200);
  const pub = await app.request(`/landing-pages/${pg.body.id}/publish`, "POST", { domainId, path: "/trial" });
  assert.equal(pub.status, 200, pub.text);
  const pageId = pg.body.id as string;
  const html = () => fake.fetchApp(pageScriptName(pageId), "/index.html")!.body;
  const before = html();
  assert.doesNotMatch(before, /data-kumi-onsite-trigger/);
  // 另一条普通出现时机的站内触达投在这页：页面产物不变
  const plain = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "进入 5 秒弹", target: { pageId } });
  assert.equal(plain.status, 200, plain.text);
  await writeCreative(plain.body.id, "普通弹窗");
  await publish([plain.body.id]);
  assert.equal((await pump(plain.body.id)).status, "live");
  assert.equal(html(), before, "没有页面事件触达时产物逐字节不变");
  // 页面事件
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "填表停下来时提醒", target: { pageId }, form: "popup" });
  const id = r.body.id as string;
  const v0 = await view(id);
  assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v0.rules, placement: "bottom_right", start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } } } })).status, 200);
  await writeCreative(id, "还有疑问？");
  const card = (await publishPlan([id])).body;
  assert.equal(card.items[0].start, "开始填表 20 秒没提交");
  assert.equal(card.items[0].pageEvent, true);
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "live", JSON.stringify(v.progress));
  const e = engageOf(v.engageId)!;
  assert.deepEqual(e.trigger.start, [{ type: "ShownByJs", value: true, condition: "" }], "Ptengine 侧是 JS 触发");
  assert.equal(e.conditions[0].when[0].value, String(pub.body.url).replace(/[?#].*$/, ""));
  const live = html();
  assert.match(live, /data-kumi-onsite-trigger/);
  assert.ok(live.includes(`"i":"${v.engageId}"`) && live.includes('"t":"form_idle"') && live.includes('"s":20'), "脚本按记录 id 调 showPopup");
  assert.ok(live.indexOf("data-kumi-onsite-trigger") < live.lastIndexOf("</body>"), "在 </body> 前");
  assert.equal(live.replace(/<script data-kumi-onsite-trigger>[\s\S]*?<\/script>\n/, ""), before, "只多了这一段脚本");
  // 停止：重新部署去掉脚本，与之前逐字节一致
  const sp = (await app.request(`/onsite-messages/${id}/stop-plan`)).body;
  assert.equal(sp.items[0].pageEvent, true);
  assert.equal((await app.request(`/onsite-messages/${id}/stop`, "POST", { fingerprint: sp.fingerprint })).status, 200);
  const vs = await pump(id);
  assert.equal(vs.status, "stopped");
  assert.equal(html(), before, "停止后再部署时移除，产物与之前逐字节一致");
  // 重新开始 = 再走发布卡，脚本回来
  await publish([id]);
  assert.equal((await pump(id)).status, "live");
  assert.match(html(), /data-kumi-onsite-trigger/);
  // 页面换地址：跟着更新 Ptengine 的页面规则（不出卡），新地址上同样带脚本
  const move = await app.request(`/landing-pages/${pageId}/publish`, "POST", { domainId, path: "/trial-2" });
  assert.equal(move.status, 200, move.text);
  const vm = await pump(id);
  assert.equal(vm.status, "live", JSON.stringify(vm.progress));
  assert.equal(engageOf(v.engageId)!.conditions[0].when[0].value, String(move.body.url).replace(/[?#].*$/, ""));
  const pv = await pump(plain.body.id);
  assert.equal(pv.status, "live");
  assert.equal(engageOf(pv.engageId)!.conditions[0].when[0].value, String(move.body.url).replace(/[?#].*$/, ""), "投在这页的另一条也跟着");
  assert.match(html(), /data-kumi-onsite-trigger/, "新地址上同样带");
});

test("drift detected and both resolutions：同步发现在 Ptengine 里被改过（出现时机、名称）→ 标记；以 Ptengine 为准更新 Kumi；弹窗内容被改过读不回来 → 拒绝并列出；用 Kumi 的设置重新发布（更新投放卡 resync）盖回；排期到期 Ptengine 停止时同步成已停止", async () => {
  const id = await siteOnsite("被改过");
  await publish([id]);
  const v = await pump(id);
  assert.equal(v.status, "live");
  const e = engageOf(v.engageId)!;
  // 在 Ptengine 里改了出现时机与名称
  e.trigger = { ...e.trigger, start: [{ type: "UserStay", value: "30", condition: ">=" }] };
  e.name = "在 Ptengine 里改的名字";
  const s = await SY.runOnsiteSync(ws, id);
  assert.deepEqual([...(s.drift?.fields ?? [])].sort(), ["name", "start"]);
  assert.deepEqual([...(await view(id)).drift.fields].sort(), ["name", "start"]);
  assert.equal(await repo(Audit).count({ where: { target: id, action: "onsite_message.drift" } }), 1);
  // 以 Ptengine 为准
  const a = await app.request(`/onsite-messages/${id}/drift/adopt`, "POST", {});
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.body.rules.start, { kind: "delay", seconds: 30 });
  assert.equal(a.body.name, "在 Ptengine 里改的名字");
  assert.equal(a.body.drift, null);
  assert.equal((await SY.runOnsiteSync(ws, id)).drift, null, "之后不再标「被改过」");
  // 弹窗内容在 Ptengine 里改了：读不回来
  for (const ver of e.versions) for (const t of ver.terminals) if (t.popup?.[0]) t.popup = [{ ...t.popup[0], popupName: "Ptengine 编辑器改过" }];
  assert.deepEqual((await SY.runOnsiteSync(ws, id)).drift!.fields, ["creative"]);
  const no = await app.request(`/onsite-messages/${id}/drift/adopt`, "POST", {});
  assert.equal(no.body.code, "onsite_drift_unadoptable");
  assert.deepEqual(no.body.details.fields, ["creative"]);
  // 用 Kumi 的设置重新发布：更新投放卡（resync）
  const p = await app.request(`/onsite-messages/${id}/update-plan`, "POST", { resync: true });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.resync, true);
  assert.deepEqual(p.body.changes.map((c: any) => c.field), ["ptengine"]);
  assert.deepEqual(p.body.blocking, []);
  assert.equal((await app.request(`/onsite-messages/${id}/update`, "POST", { resync: true, fingerprint: p.body.fingerprint })).status, 200);
  const v2 = await pump(id);
  assert.equal(v2.status, "live");
  assert.equal(v2.drift, null);
  assert.notEqual(engageOf(v2.engageId)!.versions[0]!.terminals[0]!.popup![0].popupName, "Ptengine 编辑器改过", "盖回 Kumi 的内容");
  assert.equal((await SY.runOnsiteSync(ws, id)).drift, null);
  // 排期到期：Ptengine 自动 pause → Kumi 同步成已停止，写明原因
  const row = await rowOf(id);
  const ps = JSON.parse(row.publishedSpec!);
  ps.rules.schedule.end = "2020-01-01T00:00";
  await repo(OnsiteMessages).update({ id }, { publishedSpec: JSON.stringify(ps) });
  engageOf(v2.engageId)!.status = "PAUSE";
  const ended = await SY.runOnsiteSync(ws, id);
  assert.equal(ended.ended, "onsite_schedule_ended");
  const v3 = await view(id);
  assert.equal(v3.status, "stopped");
  assert.equal(v3.error.code, "onsite_schedule_ended");
  assert.equal(v3.error.message, "排期结束，Ptengine 已停止投放");
  // 有人在 Ptengine 里停掉（不是排期）
  const id2 = await siteOnsite("在 Ptengine 里停掉", "popup", "停掉", "/stopped-there");
  await publish([id2]);
  const w = await pump(id2);
  engageOf(w.engageId)!.status = "PAUSE";
  assert.equal((await SY.runOnsiteSync(ws, id2)).ended, "onsite_stopped_in_ptengine");
  // 已排期到了开始时间
  const id3 = await siteOnsite("已排期", "popup", "排期", "/scheduled");
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 16);
  const r3 = await view(id3);
  await app.request(`/onsite-messages/${id3}/targeting`, "PUT", { rules: { ...r3.rules, schedule: { start: later, end: null } } });
  const n = backend.calls.length;
  await publish([id3]);
  const w3 = await pump(id3);
  assert.equal(w3.status, "scheduled");
  assert.equal(callsOf(n, "saveAndScheduleEngageV4").length, 1, "指定了将来的开始时间：排期发布");
  engageOf(w3.engageId)!.status = "RUNNING";
  await SY.runOnsiteSync(ws, id3);
  assert.equal((await view(id3)).status, "live");
});

test("update failure discard reverts：更新投放停在一步时放弃 = Ptengine 原样恢复成上一次生效的内容、Kumi 的人群回到那一份；停止本身失败只给重试", async () => {
  const id = await siteOnsite("放弃更新");
  await publish([id]);
  const v = await pump(id);
  const before = structuredClone(engageOf(v.engageId)!);
  const audience = { source: "condition", conditions: [{ field: "device", values: ["mobile"] }] };
  const p = (await app.request(`/onsite-messages/${id}/update-plan`, "POST", { audience })).body;
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await app.request(`/onsite-messages/${id}/update`, "POST", { audience, fingerprint: p.fingerprint });
  const f = await pump(id);
  assert.equal(f.status, "updating");
  assert.equal(f.progress.action, "update");
  assert.equal(f.progress.stage, "publish");
  assert.equal(f.progress.canDiscard, true);
  assert.equal(engageOf(v.engageId)!.usergroups[0].type, "CONDITION", "Ptengine 里写进了新的（还没生效）");
  assert.equal((await app.request(`/onsite-messages/${id}/job/discard`, "POST", {})).status, 200);
  const r = await pump(id);
  assert.equal(r.status, "live", JSON.stringify(r.progress));
  assert.deepEqual(r.audience, { source: "all" }, "Kumi 的人群回到上一次生效的");
  assert.deepEqual(engageOf(v.engageId)!.usergroups, before.usergroups, "Ptengine 恢复成上一次的内容");
  assert.equal(JSON.stringify(engageOf(v.engageId)!.versions[0]!.terminals), JSON.stringify(before.versions[0]!.terminals));
  assert.equal(engageOf(v.engageId)!.hasSync, true, "恢复的内容重新生效");
  // 停止失败：只给重试
  const sp = (await app.request(`/onsite-messages/${id}/stop-plan`)).body;
  backend.engageFail = { op: "pauseEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await app.request(`/onsite-messages/${id}/stop`, "POST", { fingerprint: sp.fingerprint });
  const s = await pump(id);
  assert.equal(s.status, "live");
  assert.equal(s.progress.action, "stop");
  assert.equal(s.progress.canDiscard, false);
  await app.request(`/onsite-messages/${id}/job/retry`, "POST", {});
  assert.equal((await pump(id)).status, "stopped");
});

test("batch publish from plan lists N items：企划里给几个画像各建一条，一张卡列 N 条，确认后各自发布", async () => {
  const a = await siteOnsite("画像 A", "popup", "换季泛红？先用 7 天再说", "/batch-a");
  const b = await siteOnsite("画像 B", "popup", "CICA 92%，检测报告可查", "/batch-b");
  const p = (await publishPlan([a, b])).body;
  assert.equal(p.items.length, 2);
  assert.deepEqual(p.items.map((x: any) => x.copy), ["换季泛红？先用 7 天再说", "CICA 92%，检测报告可查"]);
  assert.ok(p.quota && "limit" in p.quota, "同一个档案的批量卡也带月投放人数配额（卡上写本月已用 / 上限）");
  assert.equal((await app.request("/onsite-messages/publish", "POST", { ids: [a, b], fingerprint: p.fingerprint })).status, 200);
  assert.equal((await pump(a)).status, "live");
  assert.equal((await pump(b)).status, "live");
  // 有一条在确认后被改了：整批不发（已转进发布中的退回去）
  const c = await siteOnsite("画像 C", "popup", "C", "/batch-c");
  const d = await siteOnsite("画像 D", "popup", "D", "/batch-d");
  const p2 = (await publishPlan([c, d])).body;
  await writeCreative(d, "D 改过");
  assert.equal((await app.request("/onsite-messages/publish", "POST", { ids: [c, d], fingerprint: p2.fingerprint })).body.code, "onsite_plan_changed");
  assert.equal((await rowOf(c)).status, "draft");
  assert.equal((await rowOf(d)).status, "draft");
});

test("non-editor cannot publish：查看者 / 成员 403；编辑者对这条只有查看权限 403；能改这条但对档案没有编辑权限 → 卡上阻止；API Key 不能发布；工作空间删除时投放中的拦下", async () => {
  const id = await siteOnsite("越权");
  const p = (await publishPlan([id])).body;
  for (const role of ["viewer", "member"] as const) {
    const as = await app.addMember(role);
    assert.ok([403, 404].includes((await publishPlan([id], as)).status), role);
    const r = await app.request("/onsite-messages/publish", "POST", { ids: [id], fingerprint: p.fingerprint }, as);
    assert.ok([403, 404].includes(r.status), `${role} ${r.text}`);
  }
  const ed = await app.addMember("editor");
  assert.equal((await publishPlan([id], ed)).status, 403, "默认工作空间成员只能查看");
  await shareAsset(ctx, id, { visibility: "edit" });
  const card = await publishPlan([id], ed);
  assert.equal(card.status, 200, card.text);
  assert.ok(card.body.blocking.some((b: any) => ["onsite_profile_no_edit", "onsite_no_profile"].includes(b.code)), JSON.stringify(card.body.blocking));
  assert.equal((await rowOf(id)).status, "draft");
  // API Key
  const key = await app.request("/api-keys", "POST", { name: "k", role: "editor" });
  if (key.status === 200 || key.status === 201) {
    const r = await fetch(`${app.base}/api/onsite-messages/publish-plan`, { method: "POST", headers: { authorization: `Bearer ${key.body.key ?? key.body.token}`, "content-type": "application/json", "x-workspace-id": ws }, body: JSON.stringify({ ids: [id] }) });
    if (r.status === 200) assert.ok(((await r.json()) as any).blocking.some((b: any) => b.code === "onsite_login_required"));
  }
  // 工作空间删除：投放中的站内触达拦下（删了就没人能停了）
  await publish([id]);
  assert.equal((await pump(id)).status, "live");
  const wsName = (await app.request("/bootstrap")).body.workspace.name;
  const del = await app.request(`/workspaces/${ws}`, "DELETE", { confirmName: wsName });
  assert.equal(del.status, 409, del.text);
  assert.equal(del.body.code, "workspace_onsite_live");
});

test("trigger script runs in the page：开始填表 N 秒没提交 → ptengine.showPopup(记录 id)，提交了就不弹；点了某个按钮 → 弹；每条每次打开页面最多一次；SDK 晚到时等它", async () => {
  const { JSDOM } = await import("jsdom");
  const { triggerScript } = await import("../server/onsite/trigger.ts");
  const A = randomUUID();
  const B = randomUUID();
  const script = triggerScript([
    { id: A, event: { type: "form_idle", seconds: 1 } },
    { id: B, event: { type: "click", elementId: "cta-btn" } },
  ])!;
  const run = (o: { submit?: boolean; lateSdk?: boolean } = {}) => {
    const dom = new JSDOM(`<!DOCTYPE html><body><div class="kumi-form-embed" data-form="f1"><div><input id="name"></div></div><a data-pt-id="cta-btn" href="#x"><span id="inner">领取</span></a>${script}</body>`, { runScripts: "dangerously" });
    const w = dom.window as any;
    const shown: string[] = [];
    const sdk = { showPopup: (id: string) => shown.push(id) };
    if (!o.lateSdk) w.ptengine = sdk;
    else setTimeout(() => (w.ptengine = sdk), 300);
    return { w, shown, dom };
  };
  const wait = (ms: number) => new Promise((res) => setTimeout(res, ms));
  const a = run();
  a.w.document.getElementById("name").dispatchEvent(new a.w.FocusEvent("focusin", { bubbles: true }));
  a.w.document.getElementById("name").dispatchEvent(new a.w.FocusEvent("focusin", { bubbles: true }));
  await wait(1300);
  assert.deepEqual(a.shown, [A], "开始填表 1 秒没提交：弹一次");
  a.w.document.getElementById("inner").click();
  a.w.document.getElementById("inner").click();
  await wait(50);
  assert.deepEqual(a.shown, [A, B], "点了按钮（点到按钮里面的字也算）：弹一次");
  const b = run({ submit: true });
  b.w.document.getElementById("name").dispatchEvent(new b.w.FocusEvent("focusin", { bubbles: true }));
  b.w.dispatchEvent(new b.w.CustomEvent("kumi_form_submit", { detail: {} }));
  await wait(1300);
  assert.deepEqual(b.shown, [], "提交了：不弹");
  const c = run({ lateSdk: true });
  c.w.document.getElementById("inner").click();
  await wait(600);
  assert.deepEqual(c.shown, [B], "SDK 晚到：等它加载好再调");
  // 页面上的 Kumi 表单是跨源 iframe（embed.js）：点进去时宿主页没有 focusin，只有 window blur、activeElement 变成那个 iframe
  const f = new JSDOM(`<!DOCTYPE html><body><div class="kumi-form-embed" data-form="f1"><iframe id="ff"></iframe></div><iframe id="other"></iframe>${script}</body>`, { runScripts: "dangerously" });
  const fw = f.window as any;
  const fshown: string[] = [];
  fw.ptengine = { showPopup: (id: string) => fshown.push(id) };
  fw.document.getElementById("other").focus();
  fw.dispatchEvent(new fw.FocusEvent("blur"));
  await wait(1300);
  assert.deepEqual(fshown, [], "焦点进了别的 iframe：不算开始填表");
  fw.document.getElementById("ff").focus();
  fw.dispatchEvent(new fw.FocusEvent("blur"));
  await wait(1300);
  assert.deepEqual(fshown, [A], "焦点进了表单 iframe（只有 window blur）：1 秒没提交就弹");
  f.window.close();
  for (const x of [a, b, c]) x.dom.window.close();
  assert.equal(triggerScript([]), null, "没有页面事件触达：不注入");
});

// ── 评审修正（Task 29 review）─────────────────────────────────────────────

/** 发布在客户域名上的一个 Kumi 页 */
async function domainPage(domainId: string, path: string, name: string): Promise<{ id: string; url: string }> {
  const PAGE = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${name}</title>` +
    `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="hero-t">${name}</h2></div></section></body></html>`;
  const pg = await app.request("/landing-pages", "POST", { name });
  assert.equal((await app.request(`/landing-pages/${pg.body.id}/draft`, "PUT", { baseRev: pg.body.draftRev, source: PAGE })).status, 200);
  const pub = await app.request(`/landing-pages/${pg.body.id}/publish`, "POST", { domainId, path });
  assert.equal(pub.status, 200, pub.text);
  return { id: pg.body.id as string, url: String(pub.body.url).replace(/[?#].*$/, "") };
}
const pageCond = (e: any) => e.conditions.map((c: any) => c.when[0].value);

test("page address change follows with confirmer and unpublish stops：换地址跟着更新（用上一次确认的人，他不在了用改页面的人并审计）；下线时只投这一页的停止、还投在别的页的只去掉这一页；对话框数据与 module_publish 卡写明", async () => {
  const prof = await seedProfile("下线档案", []);
  const domainId = await activeDomain("lp.kumi-osp-move.com", prof.id);
  const p1 = await domainPage(domainId, "/one", "第一页");
  const p2 = await domainPage(domainId, "/two", "第二页");
  // A 只投第一页；B 投两页
  const a = (await app.request("/onsite-messages", "POST", { start: "sentence", brief: "只投第一页", target: { pageId: p1.id }, name: "只投第一页" })).body.id as string;
  const b = (await app.request("/onsite-messages", "POST", { start: "sentence", brief: "投两页", target: { pageId: p1.id }, name: "投两页" })).body.id as string;
  const vb = await view(b);
  assert.equal((await app.request(`/onsite-messages/${b}/targeting`, "PUT", { rules: { ...vb.rules, pages: [{ kind: "kumi_page", pageId: p1.id }, { kind: "kumi_page", pageId: p2.id }] } })).status, 200);
  for (const id of [a, b]) await writeCreative(id, "看看这一页");
  await publish([a, b]);
  const [la, lb] = [await pump(a), await pump(b)];
  assert.equal(la.status, "live");
  assert.equal(lb.status, "live");
  assert.deepEqual(pageCond(engageOf(lb.engageId)!), [p1.url, p2.url]);
  // 页面数据：投在这一页上的几条（对话框用）
  const rec = (await app.request(`/landing-pages/${p1.id}`)).body;
  assert.deepEqual(rec.onsite.map((o: any) => [o.name, o.onlyThisPage]).sort(), [["只投第一页", true], ["投两页", false]]);
  // module_publish 卡：换地址 / 下线写明
  const { landingPageAdapter } = await import("../server/landing-pages/adapter.ts");
  const mv = await landingPageAdapter.publishPreview!(ctx, p1.id, "publish", { domainId, path: "/one-moved" });
  assert.ok(mv.summary.some((l) => l.startsWith("这一页上有 2 条站内触达会跟着新地址更新")), mv.summary.join(" | "));
  const off = await landingPageAdapter.publishPreview!(ctx, p1.id, "pause");
  assert.ok(off.summary.includes("下线会同时停止投在这一页上的 1 条站内触达：「只投第一页」"), off.summary.join(" | "));
  assert.ok(off.summary.includes("「投两页」还投在别的页面：只从投放页面里去掉这一页"), off.summary.join(" | "));
  // module_publish 换地址一律 forced：Solo 下也停在确认卡，卡上写明站内触达会跟着更新；拒绝 = 不换
  script = calls([{ name: "module_publish", args: { id: p1.id, action: "publish", domainId, path: "/one-moved" } }], [], [], false);
  const mc = await withSolo(async () => {
    const runId = await startRun(a, "把第一页换到 /one-moved", { approvalMode: "solo" });
    return { runId, card: await approve(runId, "module_publish") };
  });
  assert.ok(mc.card.act.preview.data.summary.some((l: string) => l.startsWith("这一页上有 2 条站内触达会跟着新地址更新")), JSON.stringify(mc.card.act.preview.data.summary));
  assert.equal((await app.request(`/actions/${mc.card.act.id}/decision`, "POST", { approved: false })).status, 200);
  await app.waitRun(mc.runId);
  // 换地址：A 的确认人（publishedSpec.by）是 owner；把 B 的确认人改成已经不在的人 → 用改页面的人并审计
  const psB = JSON.parse((await rowOf(b)).publishedSpec!);
  assert.equal(psB.by, owner, "记下确认的人");
  await repo(OnsiteMessages).update({ id: b }, { publishedSpec: JSON.stringify({ ...psB, by: "usr_gone" }) });
  const moved = await app.request(`/landing-pages/${p1.id}/publish`, "POST", { domainId, path: "/one-moved" });
  assert.equal(moved.status, 200, moved.text);
  const url1b = String(moved.body.url).replace(/[?#].*$/, "");
  const [ma, mb] = [await pump(a), await pump(b)];
  assert.equal(ma.status, "live", JSON.stringify(ma.progress));
  assert.equal(mb.status, "live", JSON.stringify(mb.progress));
  assert.deepEqual(pageCond(engageOf(la.engageId)!), [url1b]);
  assert.deepEqual(pageCond(engageOf(lb.engageId)!), [url1b, p2.url]);
  const fa = await repo(Audit).findOne({ where: { target: a, action: "onsite_message.follow" }, order: { seq: "DESC" } as any });
  const fb = await repo(Audit).findOne({ where: { target: b, action: "onsite_message.follow" }, order: { seq: "DESC" } as any });
  assert.equal(JSON.parse(fa!.detail).by, owner);
  assert.equal(JSON.parse(fb!.detail).confirmerGone, true, "确认人不在了：用改页面的人，审计记下");
  assert.equal(JSON.parse((await rowOf(a)).publishedSpec!).pageUrls[p1.id], url1b, "记下新地址");
  // 下线第一页：A 停止、B 只去掉第一页（不排注定失败的跟着更新）
  const un = await app.request(`/landing-pages/${p1.id}/unpublish`, "POST", {});
  assert.equal(un.status, 200, un.text);
  const [sa, sb] = [await pump(a), await pump(b)];
  assert.equal(sa.status, "stopped", JSON.stringify(sa.progress));
  assert.equal(engageOf(la.engageId)!.status, "PAUSE");
  assert.equal(sb.status, "live", JSON.stringify(sb.progress));
  assert.deepEqual(sb.rules.pages, [{ kind: "kumi_page", pageId: p2.id }]);
  assert.deepEqual(pageCond(engageOf(lb.engageId)!), [p2.url]);
  assert.equal(await repo(Audit).count({ where: { target: a, action: "onsite_message.stop" } }), 1);
});

test("page address follow runs after commit and recovers：对齐在写页面行的事务提交之后做——对齐时数据库报错（注入触发器）发布照样成功、地址写进库，排上可恢复任务 onsite_page_follow，之后再对齐跟上新地址", async () => {
  const prof = await seedProfile("对齐出错档案", []);
  const domainId = await activeDomain("lp.kumi-osp-follow.com", prof.id);
  const p = await domainPage(domainId, "/follow", "对齐出错页");
  const id = (await app.request("/onsite-messages", "POST", { start: "sentence", brief: "对齐出错", target: { pageId: p.id }, name: "对齐出错" })).body.id as string;
  await writeCreative(id, "看看这一页");
  await publish([id]);
  const live = await pump(id);
  assert.equal(live.status, "live");
  // 注入：改站内触达行一律报错（reconcilePages 的状态迁移写不进去）
  const { getDataSource } = await import("../server/db/data-source.ts");
  const ds = getDataSource();
  const pgDb = ds.options.type !== "better-sqlite3";
  if (pgDb) {
    await ds.query(`CREATE OR REPLACE FUNCTION kumi_test_onsite_boom() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected onsite failure'; END $$ LANGUAGE plpgsql`);
    await ds.query(`CREATE TRIGGER kumi_test_onsite_boom BEFORE UPDATE ON onsite_messages FOR EACH ROW EXECUTE FUNCTION kumi_test_onsite_boom()`);
  } else await ds.query(`CREATE TRIGGER kumi_test_onsite_boom BEFORE UPDATE ON onsite_messages BEGIN SELECT RAISE(ABORT, 'injected onsite failure'); END`);
  let moved: Awaited<ReturnType<typeof app.request>>;
  try {
    moved = await app.request(`/landing-pages/${p.id}/publish`, "POST", { domainId, path: "/follow-moved" });
  } finally {
    await ds.query(pgDb ? `DROP TRIGGER kumi_test_onsite_boom ON onsite_messages` : `DROP TRIGGER kumi_test_onsite_boom`);
    if (pgDb) await ds.query(`DROP FUNCTION kumi_test_onsite_boom()`);
  }
  assert.equal(moved.status, 200, moved.text);
  const url = String(moved.body.url).replace(/[?#].*$/, "");
  const { LandingPages } = await import("../server/db/entities.ts");
  assert.equal((await repo(LandingPages).findOneBy({ id: p.id }))!.path, "/follow-moved", "页面行已提交");
  assert.equal((await rowOf(id)).status, "live", "当场没对齐上");
  const job = await repo(ScheduledJobs).findOne({ where: { workspaceId: ws, kind: "onsite_page_follow", key: p.id } });
  assert.ok(job && job.nextRunAt > Date.now(), "排上稍后再对齐");
  // 到点：再对齐一次 → 跟着新地址更新
  await sched._tickSchedulerOnce(job!.nextRunAt + 1_000);
  assert.equal(await repo(ScheduledJobs).count({ where: { workspaceId: ws, kind: "onsite_page_follow", key: p.id } }), 0, "对齐上了，任务删掉");
  const f = await pump(id);
  assert.equal(f.status, "live", JSON.stringify(f.progress));
  assert.deepEqual(pageCond(engageOf(live.engageId)!), [url]);
  assert.equal(JSON.parse((await rowOf(id)).publishedSpec!).pageUrls[p.id], url);
});

test("stop from failed update and discard checks Ptengine：更新停在半路可以直接停止；放弃停在「开始投放」的发布时当场读 Ptengine——在投放 / 读不到只给重试；恢复时记录没了或排期已过按已停止收尾；记录没了再发布换下一代幂等键", async () => {
  // 更新停在半路 → 停止卡（forced 同一份）→ 已停止
  const id = await siteOnsite("更新半路停止", "popup", "更新半路", "/update-stop");
  await publish([id]);
  const v = await pump(id);
  const audience = { source: "condition", conditions: [{ field: "device", values: ["mobile"] }] };
  const up = (await app.request(`/onsite-messages/${id}/update-plan`, "POST", { audience })).body;
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await app.request(`/onsite-messages/${id}/update`, "POST", { audience, fingerprint: up.fingerprint });
  const f = await pump(id);
  assert.equal(f.status, "updating");
  assert.equal(f.progress.canStop, true);
  const sp = await app.request(`/onsite-messages/${id}/stop-plan`);
  assert.equal(sp.status, 200, sp.text);
  assert.equal((await app.request(`/onsite-messages/${id}/stop`, "POST", { fingerprint: sp.body.fingerprint })).status, 200);
  const s = await pump(id);
  assert.equal(s.status, "stopped", JSON.stringify(s.progress));
  assert.equal(engageOf(v.engageId)!.status, "PAUSE");

  // 放弃发布：停在「开始投放」，之后 Ptengine 其实在投放 → 拒绝；读不到 → 拒绝；确实没在投放 → 回到草稿
  const id2 = await siteOnsite("放弃要核对", "popup", "放弃要核对", "/discard-check");
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await publish([id2]);
  const v2 = await pump(id2);
  assert.equal(v2.progress.stage, "publish");
  assert.equal(v2.progress.canDiscard, true);
  engageOf(v2.engageId)!.status = "RUNNING";
  assert.equal((await app.request(`/onsite-messages/${id2}/job/discard`, "POST", {})).body.code, "onsite_cannot_discard");
  engageOf(v2.engageId)!.status = "DRAFT";
  backend.engageFail = { op: "getEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  assert.equal((await app.request(`/onsite-messages/${id2}/job/discard`, "POST", {})).body.code, "onsite_discard_unknown");
  backend.engageFail = null;
  assert.equal((await app.request(`/onsite-messages/${id2}/job/discard`, "POST", {})).status, 200);
  assert.equal((await view(id2)).status, "draft");

  // 恢复时记录已经不在：按已停止收尾，engageId 清掉，幂等键进下一代；再发布建一条新的（不撞软删除的旧主键）
  const id3 = await siteOnsite("恢复时没了", "popup", "恢复时没了", "/revert-gone");
  await publish([id3]);
  const v3 = await pump(id3);
  assert.equal((await rowOf(id3)).idemKey, `${id3}.1`);
  const up3 = (await app.request(`/onsite-messages/${id3}/update-plan`, "POST", { audience })).body;
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await app.request(`/onsite-messages/${id3}/update`, "POST", { audience, fingerprint: up3.fingerprint });
  assert.equal((await pump(id3)).status, "updating");
  engageOf(v3.engageId)!.deletedAt = Date.now();
  assert.equal((await app.request(`/onsite-messages/${id3}/job/discard`, "POST", {})).status, 200);
  const g = await pump(id3);
  assert.equal(g.status, "stopped", JSON.stringify(g.progress));
  assert.deepEqual(g.audience, { source: "all" }, "Kumi 的人群回到上一次生效的");
  const r3 = await rowOf(id3);
  assert.equal(r3.engageId, null);
  assert.equal(r3.idemKey, `${id3}.2`);
  await publish([id3]);
  const again = await pump(id3);
  assert.equal(again.status, "live", JSON.stringify(again.progress));
  assert.notEqual(again.engageId, v3.engageId, "新建了一条");

  // 恢复时上一次那一份的排期已经结束：按已停止收尾
  const id4 = await siteOnsite("恢复时到期", "popup", "恢复时到期", "/revert-ended");
  await publish([id4]);
  await pump(id4);
  const up4 = (await app.request(`/onsite-messages/${id4}/update-plan`, "POST", { audience })).body;
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await app.request(`/onsite-messages/${id4}/update`, "POST", { audience, fingerprint: up4.fingerprint });
  assert.equal((await pump(id4)).status, "updating");
  const ps4 = JSON.parse((await rowOf(id4)).publishedSpec!);
  ps4.rules.schedule.end = "2020-01-01T00:00";
  await repo(OnsiteMessages).update({ id: id4 }, { publishedSpec: JSON.stringify(ps4) });
  assert.equal((await app.request(`/onsite-messages/${id4}/job/discard`, "POST", {})).status, 200);
  assert.equal((await pump(id4)).status, "stopped");
});

test("onsite_job and onsite_delete are forced cards：停在某一步后 Agent 用 onsite_job 接着做 / 放弃、onsite_delete 删除草稿——Solo 下也停在确认卡，确认后执行；nextOf 按实际能走的路提示", async () => {
  const id = await siteOnsite("Agent 接着做", "popup", "Agent 接着做", "/agent-job");
  backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 };
  await publish([id]);
  assert.equal((await pump(id)).progress.stage, "publish");
  const results: string[] = [];
  script = calls([{ name: "onsite_draft", args: { id } }, { name: "onsite_job", args: { id, op: "retry" } }], results);
  const { runId, card } = await withSolo(async () => {
    const runId = await startRun(id, "上次没发出去，接着做", { approvalMode: "solo" });
    return { runId, card: await approve(runId, "onsite_job") };
  });
  assert.equal(card.act.preview.data.action, "retry");
  assert.ok(card.act.preview.data.facts.some((f: string) => f.includes("从停下的那一步接着做")), JSON.stringify(card.act.preview.data.facts));
  assert.equal((await rowOf(id)).status, "publishing", "没确认不做");
  assert.equal((await app.request(`/actions/${card.act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && (await rowOf(id)).error; i++) await new Promise((res) => setTimeout(res, 20));
  const done = app.waitRun(runId);
  assert.equal((await pump(id)).status, "live");
  await done;
  assert.match(results.join("\n"), /onsite_job \{ op: retry \}/, "失败时的提示给出实际能走的路");
  // 删除：只草稿 / 已停止；Solo 下也出卡，确认后移到回收站
  const d = await siteOnsite("Agent 删除", "popup", "Agent 删除", "/agent-delete");
  script = calls([{ name: "onsite_delete", args: { id: d } }]);
  const del = await withSolo(async () => {
    const runId2 = await startRun(d, "这条不要了", { approvalMode: "solo" });
    return { runId2, card: await approve(runId2, "onsite_delete") };
  });
  assert.equal(del.card.act.preview.data.action, "delete");
  assert.ok(del.card.act.preview.data.facts[0].includes("移到回收站"));
  assert.equal((await app.request(`/actions/${del.card.act.id}/decision`, "POST", { approved: true })).status, 200);
  await app.waitRun(del.runId2);
  const { Assets } = await import("../server/db/entities.ts");
  assert.ok((await repo(Assets).findOneBy({ id: d }))!.deletedAt, "移到了回收站");
  // 投放中的删不了：不出卡
  const pl = await app.request(`/onsite-messages/${id}`);
  assert.equal(pl.body.status, "live");
  await assert.rejects((await import("../server/onsite/publish.ts")).deletePlan(ctx, id, "zh"), (e: any) => e.code === "onsite_live");
});

test("popup form goal counts Kumi responses：目标是弹窗里嵌的 Kumi 表单时不绑 Ptengine 目标、不拦、卡上写明按 Kumi 答卷计数；答卷的 meta.onsite 核对是同一工作空间、嵌的就是这份表单", async () => {
  const { createBlankForm, createEnding, createQuestion, createStep } = await import("../shared/forms/form.ts");
  const def = createBlankForm("zh-CN", "弹窗表单");
  const s1 = createStep(1);
  s1.items.push(createQuestion("text", "name"));
  def.steps = [s1];
  def.endings = [createEnding()];
  const f = await app.request("/forms", "POST", { name: "弹窗表单", def });
  assert.equal(f.status, 200, f.text);
  assert.equal((await app.request(`/forms/${f.body.id}/publish`, "POST", {})).status, 200);
  const code = (await app.request(`/forms/${f.body.id}`)).body.code as string;
  // 创意里嵌这份表单，目标 = 这份表单
  const id = await siteOnsite("弹窗表单目标", "popup", "留下联系方式", "/form-goal");
  const c = (await app.request(`/onsite-messages/${id}/creative`)).body;
  const src = String(c.source).replace("</h2>", `</h2><div class="kumi-form-embed" data-form="${code}"></div>`);
  assert.equal((await app.request(`/onsite-messages/${id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope })).status, 200);
  const v = await view(id);
  assert.equal((await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...v.rules, goal: { kind: "form", formId: f.body.id } } })).status, 200);
  backend.goals.splice(0, backend.goals.length);
  try {
    const card = (await publishPlan([id])).body;
    assert.deepEqual(card.blocking, [], JSON.stringify(card.blocking));
    assert.ok(card.warnings.includes("目标是弹窗里的 Kumi 表单：按 Kumi 收到的答卷计数，不进 Ptengine 施策报告"), JSON.stringify(card.warnings));
    const n = backend.calls.length;
    await publish([id]);
    assert.equal((await pump(id)).status, "live");
    assert.ok(callsOf(n, "updateEngageV4").map(updateInputOf).every((x) => !x.goals?.length), "不绑 Ptengine 目标");
  } finally {
    backend.goals.splice(0, backend.goals.length, FORM_GOAL);
  }
  // 答卷来源：嵌了这份表单的那条才记 meta.onsite；别的 id 去掉
  const other = await siteOnsite("没嵌表单", "popup", "没嵌", "/no-form");
  const send = (onsite: string) => fetch(`${app.base}/api/public/forms/${code}/responses`, { method: "POST", headers: { "content-type": "application/json", origin: app.base }, body: JSON.stringify({ answers: { name: "王" }, meta: { onsite } }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const { FormResponses } = await import("../server/db/entities.ts");
  const ok1 = await send(id);
  assert.equal(ok1.status, 200, JSON.stringify(ok1.body));
  assert.equal(JSON.parse((await repo(FormResponses).findOneBy({ id: ok1.body.responseId }))!.meta).onsite, id);
  const ok2 = await send(other);
  assert.equal(JSON.parse((await repo(FormResponses).findOneBy({ id: ok2.body.responseId }))!.meta).onsite, undefined, "那条没嵌这份表单：不记");
});

test("workspace delete cancels slow Ptengine delete：删工作空间时删 Ptengine 记录每条最多 5 秒，到点真正取消在途的请求（Ptengine 那边看到连接断开），删不掉的计入剩几条，不拦（这条放最后：删掉的是整个测试工作空间）", async () => {
  const { In } = await import("typeorm");
  const { Runs, Workspaces } = await import("../server/db/entities.ts");
  const id = await siteOnsite("删空间慢删", "popup", "慢删", "/ws-slow");
  await publish([id]);
  assert.equal((await pump(id)).status, "live");
  // 都停下（Ptengine 里也是停止），收掉在跑的运行与后台任务
  for (const r of await repo(OnsiteMessages).find({ where: { workspaceId: ws, status: In(["publishing", "scheduled", "live", "updating"]) } })) {
    await repo(OnsiteMessages).update({ id: r.id }, { status: "stopped", stage: null, error: null });
    if (r.engageId && backend.engages.get(r.engageId)) backend.engages.get(r.engageId)!.status = "PAUSE";
  }
  // 前面用例留下的记录（Kumi 这边是草稿 / 已停止）在 Ptengine 里也都是停止：只有卡住的那一条删不掉
  for (const r of await repo(OnsiteMessages).find({ where: { workspaceId: ws } })) {
    const e = r.engageId ? backend.engages.get(r.engageId) : undefined;
    if (e && !e.deletedAt && e.status !== "DELETED") e.status = "PAUSE";
  }
  await stopInflightRuns();
  await repo(Runs).update({ workspaceId: ws } as any, { status: "failed" } as any);
  await repo(ScheduledJobs).delete({ workspaceId: ws } as any);
  const before = (await repo(OnsiteMessages).find({ where: { workspaceId: ws } })).filter((r) => r.engageId && backend.engages.get(r.engageId) && !backend.engages.get(r.engageId)!.deletedAt);
  assert.ok(before.length >= 1);
  // 第一条删除卡 30 秒（远超 5 秒）
  backend.engageDelay = { op: "deleteEngageV4", ms: 30_000, times: 1 };
  const n = backend.calls.length;
  const name = (await repo(Workspaces).findOneBy({ id: ws }))!.name;
  const t0 = Date.now();
  const r = await app.request(`/workspaces/${ws}`, "DELETE", { confirmName: name });
  const took = Date.now() - t0;
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.ptengineRecordsLeft, 1, "卡住的那一条没删掉");
  assert.ok(took < 5_000 + before.length * 2_000 + 5_000, `没有等卡住的请求（用了 ${took}ms）`);
  const dels = backend.calls.slice(n).filter((c) => /deleteEngageV4/.test(String(c.body?.query ?? "")));
  for (let i = 0; i < 100 && dels[0]?.aborted !== true; i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(dels[0]!.aborted, true, "到点取消了在途的请求");
  backend.engageDelay = null;
});
