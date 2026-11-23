/**
 * 发布 A/B 测试（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 22；server/abtests/{publish,goals,tools}.ts）：
 * 确认卡（界面与 Agent 同一份、Agent 的卡 Solo 也不自动确认）、可恢复编排（每一步注入失败、两代各跑一遍）、幂等键、回读校验、目标映射与兜底（CP-8）、
 * 放弃发布、「开始发布」与「发布原版新版本」的并发窗口、越权与档案需要重新连接。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端（按 backend engagev4 / engagev5 源码语义建模）+ 脚本化模型。
 * 不调用任何真实 Ptengine 接口。后台任务手动推（_tickSchedulerOnce），每一步失败都停在那一步。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_V4;
process.env.PTENGINE_ABTEST_WRITE = "on";
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const tmp = mkdtempSync(join(tmpdir(), "kumi-abpub-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "abp-token", accountId: "acc-abp", namespace: "ns-abp", zoneId: "zone-abp", kvNamespace: "kv-abp" };
const TARGET = "domains.kumi-abp.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-abp.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

/** 假 Cloudflare 上传脚本时的钩子（测并发窗口：部署进行到一半时测试转入发布） */
let onDeploy: ((script: string) => Promise<void>) | null = null;
const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto", onChange: async (s: string) => onDeploy?.(s) });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("abtests-publish");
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
const { Memberships, Domains, PtengineProfiles, AbTests, LandingPages, Audit, ScheduledJobs } = await import("../server/db/entities.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob, trackingFor } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const AB = await import("../server/abtests/service.ts");
const P = await import("../server/abtests/publish.ts");
const E = await import("../server/integrations/ptengine/engage/index.ts");
const sched = await import("../server/engine/scheduler.ts");
const blobs = await import("../server/blobs/store.ts");
const { kumiAgentId } = await import("../server/engine/kumi.ts");
const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();
await P.registerAbTestPublishJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "abp-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("abp-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

beforeEach(async () => {
  await _resetRateLimitsForTests();
  backend.engageFail = null;
  backend.engageDelay = null;
  backend.engageMangle = null;
  backend.engageFailAfter = null;
  onDeploy = null;
  fake.failNext(0, 500);
});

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
let seq = 0;
const v5Sids: string[] = [];
async function seedProfile(name: string, v: "v5" | "v4"): Promise<{ id: string; sid: string }> {
  const sid = `ap${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t, v5Status: v === "v5" ? "enabled" : "not_enabled", v5CheckedAt: t,
  } as any);
  if (v === "v5") {
    v5Sids.push(sid);
    process.env.PTENGINE_V5_PUBLISH_SIDS = v5Sids.join(",");
  }
  return { id: a.id, sid };
}

/** 页面：首屏、痛点、行动（按钮带埋点 cta_signup，A/B 测试目标可以绑它） */
const PAGE = (title: string, hero = "首屏标题", pain = "痛点") =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">@theme { }</style></head><body data-pt-id="root">` +
  `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="hero-t">${hero}</h2></div></section>` +
  `<section data-pt-id="pain" data-pt-name="痛点"><div data-pt-type="container" data-pt-id="pain-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="pain-t">${pain}</h2></div></section>` +
  `<section data-pt-id="cta" data-pt-name="行动"><div data-pt-type="container" data-pt-id="cta-c" class="min-h-[120px]"><a data-pt-type="button" data-pt-id="cta-btn" data-pt-name="立即领取" data-pt-track="cta_signup" href="#order" class="rounded px-4 py-2">立即领取</a></div></section>` +
  `</body></html>`;

/** 档案里由事件 cta_signup 触发的转化目标（CP-8：页面目标按 ptengine.track 事件对上它） */
const CTA_GOAL = { goal_id: randomUUID(), name: "领取点击", event: "cta_signup" };
const OTHER_GOAL = { goal_id: randomUUID(), name: "下单完成", event: "checkout_completed" };
backend.goals.splice(0, backend.goals.length, CTA_GOAL, OTHER_GOAL);

type Ready = { pageId: string; testId: string; prof: { id: string; sid: string }; url: string; before: string };
const site = (pageId: string) => fake.fetchApp(pageScriptName(pageId), "/index.html")!.body;
const bodyOf = (html: string) => html.slice(html.indexOf("<body"), html.indexOf("</body>"));

/** 两个档案（5.0 名单内 / 4.0）各一个已覆盖的域名，页面按路径分开（每个工作空间最多 20 个域名） */
const sites = new Map<string, { prof: { id: string; sid: string }; domainId: string }>();
async function siteFor(key: string, v: "v5" | "v4") {
  const k = `${key}:${v}`;
  if (!sites.has(k)) {
    const prof = await seedProfile(`${key}-${v} 档案`, v);
    sites.set(k, { prof, domainId: await activeDomain(`lp.${key}-${v}.com`, prof.id) });
  }
  return sites.get(k)!;
}

/** 能发布的测试：档案 + 已覆盖的域名 + 发布在域名上的页面 + 版本 B 改了首屏与痛点 + 目标 = 点「立即领取」。o.site：用单独的档案与域名（会改档案状态的用例） */
async function readyTest(name: string, v: "v5" | "v4", o: { goal?: unknown; site?: string } = {}): Promise<Ready> {
  const { prof, domainId: d } = await siteFor(o.site ?? "abp", v);
  const r = await app.request("/landing-pages", "POST", { name });
  assert.equal(r.status, 200, r.text);
  const pageId = r.body.id as string;
  assert.equal((await app.request(`/landing-pages/${pageId}/draft`, "PUT", { baseRev: r.body.draftRev, source: PAGE(name) })).status, 200);
  const pub = await app.request(`/landing-pages/${pageId}/publish`, "POST", { domainId: d, path: `/${name.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}` });
  assert.equal(pub.status, 200, pub.text);
  const t = await app.request(`/landing-pages/${pageId}/ab-tests`, "POST", {});
  assert.equal(t.status, 200, t.text);
  assert.equal(t.body.engageVersion, v);
  const vs = await app.request(`/ab-tests/${t.body.id}/variant`);
  const src = (vs.body.source as string).replace(">首屏标题<", ">敏感肌也安心<").replace(">痛点<", ">三天见效<");
  assert.equal((await app.request(`/ab-tests/${t.body.id}/variant`, "PUT", { baseRev: vs.body.rev, source: src })).status, 200);
  const g = await app.request(`/ab-tests/${t.body.id}`, "PATCH", { settings: { goal: o.goal ?? { kind: "cta_click", ptId: "cta-btn" }, hypothesis: "具体的承诺更能打动敏感肌用户" } });
  assert.equal(g.status, 200, g.text);
  return { pageId, testId: t.body.id, prof, url: pub.body.url, before: site(pageId) };
}

const plan = async (id: string, as?: { cookie: string }) => app.request(`/ab-tests/${id}/publish-plan`, "GET", undefined, as);
async function publish(id: string): Promise<any> {
  const p = await plan(id);
  assert.equal(p.status, 200, p.text);
  assert.deepEqual(p.body.blocking, [], JSON.stringify(p.body.blocking));
  const r = await app.request(`/ab-tests/${id}/publish`, "POST", { fingerprint: p.body.fingerprint });
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const rowOf = async (id: string) => (await repo(AbTests).findOneBy({ id }))!;
/** 推后台任务直到这个测试停下（测试中 / 停在某一步 / 放弃发布做完）；Ptengine 还在建时把时钟往后拨 */
async function pump(id: string): Promise<any> {
  for (let i = 0; i < 80; i++) {
    await sched._tickSchedulerOnce(Date.now() + 6_000);
    const r = await rowOf(id);
    const job = await P.publishJobOf(ws, id);
    if (!job && (r.status !== "publishing" || r.error)) return (await app.request(`/ab-tests/${id}`)).body;
    if (r.error && !job) return (await app.request(`/ab-tests/${id}`)).body;
    await new Promise((res) => setTimeout(res, 10));
  }
  throw new Error("发布任务没有停下来");
}
/** 这个页面在 Ptengine 里的记录（没删的） */
const engagesOf = (url: string) => [...backend.engages.values()].filter((e) => e.baseURL === url.split("?")[0] && !e.deletedAt);
const creates = (n: number) => backend.calls.slice(n).filter((c) => /createEngageV4\s*\(/.test(String(c.body?.query ?? "")) || (c.method === "POST" && c.path === "/api/v1/experience/assemble_experience")).length;
const publishes = (n: number) => backend.calls.slice(n).filter((c) => /publishEngageV4\s*\(/.test(String(c.body?.query ?? ""))).length;
const variantOf = (e: any) => e.versions.find((x: any) => !x.controlGroup);

// ── 确认卡 ─────────────────────────────────────────

async function withSolo<T>(fn: () => Promise<T>): Promise<T> {
  const set = (approval: string) => app.request("/settings/assistant", "PUT", { permissions: { approval } });
  assert.equal((await set("solo")).status, 200);
  try {
    return await fn();
  } finally {
    assert.equal((await set("ask")).status, 200);
  }
}
async function startRun(pageId: string, input: string, o: { approvalMode?: "solo" } = {}) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: pageId, name: "页" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  if (o.approvalMode) await updateRows("sessions", { id: sid }, { approvalMode: o.approvalMode });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
/** 先加载技能（A/B 测试工具跟着 landing-page-analysis 按需激活），再依次调这些工具；工具结果记进 results */
function calls(steps: { name: string; args: unknown }[], results: string[] = [], seen: string[][] = []) {
  return (i: ScriptInput) => {
    seen.push(i.tools);
    const all = [{ name: "load_skill", args: { name: "landing-page-analysis" } }, ...steps];
    if (i.toolResults.length) results.push(i.toolResults.at(-1)!.content);
    const s = all[i.toolResults.length];
    return s ? { calls: [{ id: `c_${s.name}_${i.toolResults.length}_${Math.random().toString(36).slice(2, 6)}`, name: s.name, args: s.args }] } : { text: "好了" };
  };
}

test("publish requires confirmation and agent card never auto-confirms (solo)：Solo 会话、abtest_publish 在免确认名单里也停在确认卡；卡上写并集重新发布、档案、比例、改了哪几块；确认后后台发布到测试中", async () => {
  const r = await readyTest("solo", "v4");
  const kumi = await kumiAgentId(ctx);
  const add = await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool: "abtest_publish" });
  assert.ok([200, 400].includes(add.status), add.text);
  const n = backend.calls.length;
  const results: string[] = [];
  const seen: string[][] = [];
  script = calls([{ name: "abtest_publish", args: { id: r.pageId } }], results, seen);
  const { runId, w } = await withSolo(async () => {
    const runId = await startRun(r.pageId, "把这个 A/B 测试发布出去", { approvalMode: "solo" });
    return { runId, w: await app.waitRun(runId, (x) => x.status !== "running") };
  });
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(!seen[0]!.includes("abtest_publish"), "首轮不激活（按需跟着技能来）");
  assert.ok(seen[1]!.includes("abtest_publish") && seen[1]!.includes("abtest_status"), "加载技能后有 A/B 测试工具");
  const act = w.actions.find((a: any) => a.status === "awaiting_approval");
  assert.equal(act.preview.component, "abtest_publish");
  const d = act.preview.data;
  assert.equal(d.profile.name, "abp-v4 档案");
  assert.deepEqual(d.traffic, { control: 50, b: 50 });
  assert.equal(d.url, r.url);
  assert.deepEqual(d.summary, ["「首屏」首屏标题 → 敏感肌也安心", "「痛点」痛点 → 三天见效"]);
  assert.equal(d.goal.ptengine.id, CTA_GOAL.goal_id, "页面目标按 ptengine.track 事件对上档案里的目标（CP-8）");
  assert.equal(d.goal.via, "event");
  assert.deepEqual(d.blocking, []);
  assert.equal((await rowOf(r.testId)).status, "draft", "没人确认就不发布");
  assert.equal(creates(n), 0, "没人确认就不写 Ptengine");
  // 人确认：后台发布（推任务），运行收尾时测试已在测试中
  assert.equal((await app.request(`/actions/${act.id}/decision`, "POST", { approved: true })).status, 200);
  for (let i = 0; i < 500 && (await rowOf(r.testId)).status === "draft"; i++) await new Promise((res) => setTimeout(res, 20));
  const done = app.waitRun(runId);
  const v = await pump(r.testId);
  await done;
  assert.equal(v.status, "running", JSON.stringify(v.error));
  assert.equal(engagesOf(r.url).length, 1);
  assert.equal(engagesOf(r.url)[0]!.status, "RUNNING");
  assert.equal(await repo(Audit).count({ where: { target: r.testId, action: "ab_test.publish" } }), 1, "确认一次、发布一次");
  // 界面：确认卡同一份；指纹不对 / 没带都不发布
  const r2 = await readyTest("solo2", "v4");
  assert.equal((await app.request(`/ab-tests/${r2.testId}/publish`, "POST", {})).status, 400);
  const bad = await app.request(`/ab-tests/${r2.testId}/publish`, "POST", { fingerprint: "0123456789abcdef" });
  assert.equal(bad.status, 409);
  assert.equal(bad.body.code, "abtest_plan_changed");
  assert.equal(bad.body.details.plan.testId, r2.testId, "带回新的确认卡");
  // 卡确认之后版本 B 又改了：旧卡的指纹不能发布
  const p0 = (await plan(r2.testId)).body;
  const vs = await app.request(`/ab-tests/${r2.testId}/variant`);
  await app.request(`/ab-tests/${r2.testId}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">敏感肌也安心<", ">更温和<") });
  assert.equal((await app.request(`/ab-tests/${r2.testId}/publish`, "POST", { fingerprint: p0.fingerprint })).body.code, "abtest_plan_changed");
  assert.equal((await rowOf(r2.testId)).status, "draft");
});

// ── 可恢复编排 ───────────────────────────────────────

type Inject = { arm: (r: Ready) => void | Promise<void>; disarm: () => void | Promise<void>; afterStart?: (r: Ready) => Promise<() => Promise<void>> };
/** 在某一步注入一次失败（重试前 disarm） */
function injectAt(stage: string, v: "v5" | "v4"): Inject {
  switch (stage) {
    case "deploy":
      return { arm: () => fake.failNext(20, 400), disarm: () => fake.failNext(0, 500) };
    case "changes": {
      // 存下的版本 B 在确认之后变得没法写成改动（首屏里带了脚本：Ptengine 换进去的块不执行脚本）——部署那一步照常（并集只收样式），「生成改动」那一步停下
      let sha = "";
      return {
        arm: () => undefined,
        afterStart: async (r) => {
          const row = await rowOf(r.testId);
          sha = row.variantDraftSha;
          const text = (await blobs.getBlobText(ws, sha)).replace(">敏感肌也安心<", ">敏感肌也安心<script>window.x=1</script><");
          const ref = await blobs.putBlob(ws, text);
          await repo(AbTests).update({ id: r.testId }, { variantDraftSha: ref.sha });
          return async () => void (await repo(AbTests).update({ id: r.testId }, { variantDraftSha: sha }));
        },
        disarm: () => undefined,
      };
    }
    case "create":
      return { arm: () => void (backend.engageFail = { op: v === "v5" ? "assemble_experience" : "createEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }), disarm: () => void (backend.engageFail = null) };
    case "verify":
      // Ptengine 吞掉了版本 B 的一条改动（两端一样，不算「在 Ptengine 里被改过」）
      return {
        arm: () =>
          void (backend.engageMangle = (op, e) => {
            if (!["createEngageV4", "assemble_experience", "updateEngageV4", "update_experience_creatives"].includes(op)) return;
            for (const t of variantOf(e).terminals) if (t.inline.length > 1) t.inline = t.inline.slice(0, -1);
          }),
        disarm: () => void (backend.engageMangle = null),
      };
    case "goal":
      return {
        arm: () =>
          void (backend.engageMangle = (op, e) => {
            if (["createEngageV4", "assemble_experience", "updateEngageV4", "update_experience"].includes(op)) e.goals = [];
          }),
        disarm: () => void (backend.engageMangle = null),
      };
    default:
      return { arm: () => void (backend.engageFail = { op: "publishEngageV4", status: 502, code: "PTX_SERVICE_ERROR", times: 1 }), disarm: () => void (backend.engageFail = null) };
  }
}

for (const v of ["v5", "v4"] as const)
  test(`publish failure mid-way leaves original live and retry is idempotent（${v}）：每一步各注入一次失败——停在那一步、给原因，页面照常显示原版、没有对访客生效；重试从那一步接着做、Ptengine 里只有一条记录`, async () => {
    for (const stage of ["deploy", "changes", "create", "verify", "goal", "publish"]) {
      const r = await readyTest(`${v}-${stage}`, v);
      const inj = injectAt(stage, v);
      await inj.arm(r);
      const n = backend.calls.length;
      await publish(r.testId);
      const restore = inj.afterStart ? await inj.afterStart(r) : null;
      const failed = await pump(r.testId);
      await inj.disarm();
      await restore?.();
      assert.equal(failed.status, "publishing", `${stage}：${JSON.stringify(failed.publish)}`);
      assert.equal(failed.publish.failed?.stage, stage, `${stage}：停在这一步 ${JSON.stringify(failed.publish)}`);
      assert.ok(failed.publish.failed.message, `${stage}：有原因`);
      assert.equal(failed.publish.running, false);
      assert.deepEqual(failed.publish.done, ["deploy", "changes", "create", "verify", "goal", "publish"].slice(0, ["deploy", "changes", "create", "verify", "goal", "publish"].indexOf(stage)));
      // 不留半成品：访客看到的是原版（正文逐字不变），Ptengine 里没有在投放的
      assert.equal(bodyOf(site(r.pageId)), bodyOf(r.before), `${stage}：页面照常显示原版`);
      assert.ok(engagesOf(r.url).every((e) => e.status !== "RUNNING"), `${stage}：没有对访客生效`);
      assert.ok(engagesOf(r.url).length <= 1);
      assert.equal(publishes(n), stage === "publish" ? 1 : 0, `${stage}：没调发布（publish 那一步只有被 Ptengine 拒的那一次）`);
      // 页面冻结：发布中原版的新版本发不了（对照组不能变；测试中只改没在测试中的块才能发，Task 23）
      const dr = await app.request(`/landing-pages/${r.pageId}`);
      assert.equal((await app.request(`/landing-pages/${r.pageId}/draft`, "PUT", { baseRev: dr.body.draftRev, source: (dr.body.draft as string).replace(">立即领取</a>", ">马上领取</a>") })).status, 200);
      const frozen = await app.request(`/landing-pages/${r.pageId}/publish`, "POST", { note: "x" });
      assert.equal(frozen.body?.code, "abtest_page_live", `${stage}：${frozen.text}`);
      // 重试：从这一步接着做
      const rt = await app.request(`/ab-tests/${r.testId}/publish/retry`, "POST", {});
      assert.equal(rt.status, 200, rt.text);
      assert.equal(rt.body.publish.stage, stage);
      const ok = await pump(r.testId);
      assert.equal(ok.status, "running", `${stage} 重试后：${JSON.stringify(ok.error ?? ok.publish)}`);
      const list = engagesOf(r.url);
      assert.equal(list.length, 1, `${stage}：Ptengine 里只有一条记录`);
      assert.equal(list[0]!.status, "RUNNING");
      assert.equal(variantOf(list[0]).terminals[0].inline.length, 2, `${stage}：版本 B 的两条改动都在`);
      assert.ok(list[0]!.goals.some((g: any) => g.id === CTA_GOAL.goal_id), `${stage}：目标绑上了`);
      assert.equal(creates(n), stage === "create" ? 2 : 1, `${stage}：建草稿只有成功的那一次（create 那一步第一次被 Ptengine 拒了）`);
      assert.equal((await rowOf(r.testId)).engageId, list[0]!.id);
      // 发布后页面仍是原版的正文（版本 B 由 Ptengine 在浏览器里换），并集样式在；追踪代码在 <head> 最前面
      const html = site(r.pageId);
      assert.equal(bodyOf(html), bodyOf(r.before));
      assert.match(html, /<head[^>]*>\n<!-- Ptengine Tag -->/);
    }
  });

for (const v of ["v5", "v4"] as const)
  test(`idempotency key prevents duplicate draft（${v}）：Ptengine 已经建好、Kumi 没来得及记下 id（回包丢了 / 进程中断）——重试按幂等键找回那一条，不再建`, async () => {
    const r = await readyTest(`idem-${v}`, v);
    const inj = injectAt("create", v);
    await inj.arm(r);
    await publish(r.testId);
    await pump(r.testId);
    await inj.disarm();
    // 模拟「上一次其实建成了」：用同一个幂等键在 Ptengine 里建好（行上没有 engageId）
    const row = await rowOf(r.testId);
    assert.equal(row.engageId, null);
    assert.ok(row.idemKey?.startsWith(`${r.testId}.`));
    const plan0 = await P.publishPlan(ctx, r.testId, "zh");
    assert.equal(plan0.resumeFrom, "create");
    const { abTestChangeList } = await import("../server/abtests/diff.ts");
    const list = await abTestChangeList(ctx, row);
    const made = await E.create(ctx, row, { name: "x", baseUrl: r.url, variantName: "版本 B", changes: list.changes, rates: { control: 0.5, variant: 0.5 }, goals: [{ id: CTA_GOAL.goal_id }], antiFlicker: true, idemKey: row.idemKey! });
    const n = backend.calls.length;
    assert.equal((await app.request(`/ab-tests/${r.testId}/publish/retry`, "POST", {})).status, 200);
    const ok = await pump(r.testId);
    assert.equal(ok.status, "running", JSON.stringify(ok.error));
    assert.equal(creates(n), 0, "没有再建");
    assert.equal((await rowOf(r.testId)).engageId, made.engageId, "记下的是找回的那一条");
    assert.equal(engagesOf(r.url).length, 1);
  });

test("readback mismatch stops before publish：Ptengine 里版本 B 的改动条数对不上——先换一次改动，还对不上就停在「核对」这一步，不调发布", async () => {
  const r = await readyTest("readback", "v5");
  const inj = injectAt("verify", "v5");
  await inj.arm(r);
  const n = backend.calls.length;
  await publish(r.testId);
  const v = await pump(r.testId);
  await inj.disarm();
  assert.equal(v.publish.failed.stage, "verify");
  assert.equal(v.publish.failed.code, "abtest_readback_mismatch");
  assert.match(v.publish.failed.message, /只有 1 条.*写的是 2 条/);
  assert.equal(publishes(n), 0);
  assert.ok(backend.calls.slice(n).some((c) => c.path === "/api/v1/experience/update_experience_creatives"), "先换过一次改动");
  // 英文界面读到英文原因
  const en = await app.request(`/ab-tests/${r.testId}`, "GET", undefined, { headers: { "x-locale": "en" } });
  assert.doesNotMatch(en.body.publish.failed.message, /[一-鿿]/, en.body.publish.failed.message);
});

// ── 目标（CP-8） ─────────────────────────────────────

test("goal falls back to existing conversion or blocks：页面目标对不上事件时列出档案已有的目标、选一个就能发；档案里一个目标都没有时阻止发布并说明", async () => {
  // 按钮的埋点名在档案里没有对应的目标 → 阻止，带上可选的目标
  const r = await readyTest("goal", "v4", { goal: { kind: "form_submit" } });
  let p = (await plan(r.testId)).body;
  const b = p.blocking.find((x: any) => x.code === "abtest_goal_unmapped");
  assert.ok(b, JSON.stringify(p.blocking));
  assert.match(b.text, /kumi_form_submit/);
  assert.deepEqual(b.details.goals.map((g: any) => g.id).sort(), [CTA_GOAL.goal_id, OTHER_GOAL.goal_id].sort());
  const blocked = await app.request(`/ab-tests/${r.testId}/publish`, "POST", { fingerprint: p.fingerprint });
  assert.equal(blocked.body.code, "abtest_publish_blocked");
  // 从档案已有的目标里选一个：能发，绑的就是它
  assert.equal((await app.request(`/ab-tests/${r.testId}`, "PATCH", { settings: { goal: { kind: "ptengine_goal", goalId: OTHER_GOAL.goal_id } } })).status, 200);
  p = (await plan(r.testId)).body;
  assert.deepEqual(p.blocking, []);
  assert.equal(p.goal.via, "existing");
  assert.equal(p.goal.label, "下单完成");
  await publish(r.testId);
  assert.equal((await pump(r.testId)).status, "running");
  assert.deepEqual(engagesOf(r.url)[0]!.goals.map((g: any) => g.id), [OTHER_GOAL.goal_id]);
  // 埋点名两版不一样 / 没埋点：说清楚
  const r2 = await readyTest("goal2", "v4");
  const vs = await app.request(`/ab-tests/${r2.testId}/variant`);
  await app.request(`/ab-tests/${r2.testId}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace('data-pt-track="cta_signup"', 'data-pt-track="cta_other"') });
  assert.ok((await plan(r2.testId)).body.blocking.some((x: any) => x.code === "abtest_goal_track_differs"));
  // 档案里一个转化目标都没有
  const saved = backend.goals.splice(0, backend.goals.length);
  try {
    const p3 = (await plan(r.testId === r2.testId ? r.testId : r2.testId)).body;
    assert.ok(p3.blocking.some((x: any) => x.code === "abtest_goal_none" || x.code === "abtest_goal_track_differs"));
    const r3 = await readyTest("goal3", "v5");
    const p4 = (await plan(r3.testId)).body;
    const none = p4.blocking.find((x: any) => x.code === "abtest_goal_none");
    assert.ok(none, JSON.stringify(p4.blocking));
    assert.match(none.text, /cta_signup/, "说清楚建什么样的目标");
  } finally {
    backend.goals.push(...saved);
  }
});

// ── 放弃发布 ───────────────────────────────────────

test("放弃发布：删掉 Ptengine 里的草稿、测试回到草稿、页面恢复单版（与没有测试时逐字节一致）；再发布是新的一次，不会撞上删掉的记录", async () => {
  for (const v of ["v5", "v4"] as const) {
    const r = await readyTest(`discard-${v}`, v);
    const inj = injectAt("publish", v);
    await inj.arm(r);
    await publish(r.testId);
    const failed = await pump(r.testId);
    await inj.disarm();
    assert.equal(failed.publish.failed.stage, "publish");
    const first = (await rowOf(r.testId)).engageId!;
    assert.ok(first);
    // 正在跑的不能放弃；失败的才能
    const d = await app.request(`/ab-tests/${r.testId}/publish/discard`, "POST", {});
    assert.equal(d.status, 200, d.text);
    assert.equal(d.body.publish.action, "discard");
    const after = await pump(r.testId);
    assert.equal(after.status, "draft");
    assert.equal(after.publish, null);
    assert.equal(after.engageId, null);
    assert.ok(backend.engages.get(first)!.deletedAt, `${v}：Ptengine 里的草稿删掉了（软删除）`);
    assert.equal(site(r.pageId), r.before, `${v}：页面恢复单版，逐字节一致`);
    assert.equal((await app.request(`/ab-tests/${r.testId}/publish/discard`, "POST", {})).body.code, "abtest_cannot_discard");
    // 版本 B 没改、再发布：新的幂等键 → 新的一条记录
    await publish(r.testId);
    assert.equal((await pump(r.testId)).status, "running");
    const second = (await rowOf(r.testId)).engageId!;
    assert.notEqual(second, first);
    assert.equal(engagesOf(r.url).length, 1);
  }
});

// ── 并发窗口：开始发布 vs 发布原版新版本 ─────────────────

test("开始发布与发布原版新版本在同一把锁里：原版先发了新版本 → 测试转不进发布（对照组过时）；测试先转入发布 → 原版的发布被拦下、刚部署的内容撤回成测试的原版", async () => {
  // 原版先发新版本：开始发布 409 abtest_base_outdated，测试仍是草稿
  const a = await readyTest("race-a", "v4");
  const pa = (await plan(a.testId)).body;
  const draft = await app.request(`/landing-pages/${a.pageId}`);
  assert.equal((await app.request(`/landing-pages/${a.pageId}/draft`, "PUT", { baseRev: draft.body.draftRev, source: PAGE("x", "新首屏") })).status, 200);
  assert.equal((await app.request(`/landing-pages/${a.pageId}/publish`, "POST", {})).status, 200);
  const go = await app.request(`/ab-tests/${a.testId}/publish`, "POST", { fingerprint: pa.fingerprint });
  assert.equal(go.status, 409);
  assert.ok(["abtest_base_outdated", "abtest_publish_blocked", "abtest_plan_changed"].includes(go.body.code), go.text);
  assert.equal(await AB.transitionAbTest(ws, a.testId, "draft", "publishing"), false, "条件里核对线上版本还是对照组");
  assert.equal((await rowOf(a.testId)).status, "draft");
  // 原版的新版本正在部署时测试转入发布：原版的发布记线上版本时被拦下（409 abtest_page_live），线上撤回成测试的原版（并集）
  const b = await readyTest("race-b", "v4");
  const live = (await repo(LandingPages).findOneBy({ id: b.pageId }))!.publishedVersion;
  const dr = await app.request(`/landing-pages/${b.pageId}`);
  assert.equal((await app.request(`/landing-pages/${b.pageId}/draft`, "PUT", { baseRev: dr.body.draftRev, source: PAGE("y", "抢先的首屏") })).status, 200);
  let moved = false;
  onDeploy = async (s) => {
    if (s !== pageScriptName(b.pageId) || moved) return;
    moved = true;
    assert.equal(await AB.transitionAbTest(ws, b.testId, "draft", "publishing", { stage: "deploy" }), true);
  };
  const res = await app.request(`/landing-pages/${b.pageId}/publish`, "POST", {});
  onDeploy = null;
  assert.ok(moved);
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "abtest_page_live");
  assert.equal((await repo(LandingPages).findOneBy({ id: b.pageId }))!.publishedVersion, live, "线上版本没变");
  // 撤回不在请求里做：排了一个可恢复的按页面重新部署（lp_code_redeploy，键 = 页面 id）
  assert.ok(site(b.pageId).includes("抢先的首屏"), "请求里没有同步撤回");
  const job = await repo(ScheduledJobs).findOneBy({ workspaceId: ws, kind: "lp_code_redeploy", key: b.pageId });
  assert.ok(job, "排了按页面重新部署的任务");
  // 认领它的节点崩了（心跳停在过去）：别的实例接手做完
  await repo(ScheduledJobs).update({ id: job!.id }, { status: "running", instanceId: "inst_dead", heartbeatAt: 0 });
  for (let i = 0; i < 40 && site(b.pageId).includes("抢先的首屏"); i++) {
    await sched._tickSchedulerOnce(Date.now() + 6 * 60_000);
    await new Promise((res) => setTimeout(res, 20));
  }
  const html = site(b.pageId);
  assert.ok(!html.includes("抢先的首屏"), "刚部署出去的新版本撤回了");
  assert.equal(bodyOf(html), bodyOf(b.before), "线上是测试的原版");
});

test("确认卡绑定状态转换：确认之后、转入发布之前版本 B 或设置被改了——不转、409 abtest_plan_changed 带新卡；幂等键用确认时的修订号", async () => {
  const r = await readyTest("bind", "v4");
  const p0 = (await plan(r.testId)).body;
  // 开始发布的请求在读档案目标时慢一下：这期间版本 B 被改
  backend.engageDelay = { op: "getGoalsConfig", ms: 500, times: 1 };
  const go = app.request(`/ab-tests/${r.testId}/publish`, "POST", { fingerprint: p0.fingerprint });
  await new Promise((res) => setTimeout(res, 150));
  const vs = await app.request(`/ab-tests/${r.testId}/variant`);
  assert.equal((await app.request(`/ab-tests/${r.testId}/variant`, "PUT", { baseRev: vs.body.rev, source: (vs.body.source as string).replace(">敏感肌也安心<", ">更温和的配方<") })).status, 200);
  const res = await go;
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, "abtest_plan_changed");
  assert.notEqual(res.body.details.plan.fingerprint, p0.fingerprint, "带回的是新卡");
  assert.ok(res.body.details.plan.summary.some((x: string) => x.includes("更温和的配方")));
  assert.equal((await rowOf(r.testId)).status, "draft");
  // 设置被改同样拦下（直接按旧的确认内容转）
  const row = await rowOf(r.testId);
  assert.equal((await app.request(`/ab-tests/${r.testId}`, "PATCH", { settings: { antiFlicker: false } })).status, 200);
  assert.equal(await AB.transitionAbTest(ws, r.testId, "draft", "publishing", {}, { variantRev: row.variantDraftRev, settings: row.settings, name: "x" }), false);
  // 用新卡发布：幂等键里是确认时的修订号
  const p1 = (await plan(r.testId)).body;
  assert.equal((await app.request(`/ab-tests/${r.testId}/publish`, "POST", { fingerprint: p1.fingerprint })).status, 200);
  const after = await rowOf(r.testId);
  assert.ok(after.idemKey?.startsWith(`${r.testId}.${row.variantDraftRev}.`), after.idemKey ?? "");
  assert.equal((await pump(r.testId)).status, "running");
});

for (const v of ["v5", "v4"] as const)
  test(`放弃发布时找回超时建好的草稿（${v}）：建草稿那一步超时但 Ptengine 其实建好了、行上没记 id——放弃发布先按幂等键找回再删，Ptengine 里不留草稿`, async () => {
    const r = await readyTest(`discard-orphan-${v}`, v);
    const inj = injectAt("create", v);
    await inj.arm(r);
    await publish(r.testId);
    await pump(r.testId);
    await inj.disarm();
    const row = await rowOf(r.testId);
    assert.equal(row.engageId, null);
    const { abTestChangeList } = await import("../server/abtests/diff.ts");
    const list = await abTestChangeList(ctx, row);
    const made = await E.create(ctx, row, { name: "x", baseUrl: r.url, variantName: "版本 B", changes: list.changes, rates: { control: 0.5, variant: 0.5 }, goals: [{ id: CTA_GOAL.goal_id }], antiFlicker: true, idemKey: row.idemKey! });
    assert.equal(engagesOf(r.url).length, 1);
    assert.equal((await app.request(`/ab-tests/${r.testId}/publish/discard`, "POST", {})).status, 200);
    const v1 = await pump(r.testId);
    assert.equal(v1.status, "draft");
    assert.equal(v1.publish, null);
    assert.deepEqual(engagesOf(r.url), [], "Ptengine 里没有留下草稿");
    assert.ok(backend.engages.get(made.engageId)!.deletedAt);
  });

test("停在「发布」这一步但 Ptengine 其实已经发布了：只给重试（跳过发布进入测试中），不能放弃；服务端只删草稿", async () => {
  const r = await readyTest("live-after", "v4");
  backend.engageFailAfter = "publishEngageV4";
  const n = backend.calls.length;
  await publish(r.testId);
  const v = await pump(r.testId);
  assert.equal(v.publish.failed.stage, "publish");
  assert.equal(v.publish.failed.liveInPtengine, true);
  const d = await app.request(`/ab-tests/${r.testId}/publish/discard`, "POST", {});
  assert.equal(d.body.code, "abtest_cannot_discard");
  // 服务端兜底：在投放的记录不删
  await assert.rejects(E.remove(ctx, await rowOf(r.testId)), (e: any) => e.code === "abtest_engage_not_draft");
  assert.equal((await app.request(`/ab-tests/${r.testId}/publish/retry`, "POST", {})).status, 200);
  assert.equal((await pump(r.testId)).status, "running");
  assert.equal(publishes(n), 1, "没有再发布一次");
});

test("abtest_discard 是 forced 确认卡：Solo 会话也停在卡上", async () => {
  const r = await readyTest("discard-solo", "v4");
  const inj = injectAt("publish", "v4");
  await inj.arm(r);
  await publish(r.testId);
  await pump(r.testId);
  await inj.disarm();
  script = calls([{ name: "abtest_discard", args: { id: r.pageId } }]);
  const w = await withSolo(async () => app.waitRun(await startRun(r.pageId, "算了，放弃这次发布", { approvalMode: "solo" }), (x) => x.status !== "running"));
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.equal((await rowOf(r.testId)).status, "publishing", "没人确认就不删");
  const act = w.actions.find((a: any) => a.status === "awaiting_approval");
  await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "先不用" });
});

test("目标匹配：4.0 的触发类型大小写不一也认；按名字兜底只认事件型", async () => {
  const G = await import("../server/abtests/goals.ts");
  const t = (type: string, event: string[] = []) => ({ type, event, condition: null, filtered: false });
  const goals = [{ id: "g1", name: "cta_x", source: "ptx" as const, trigger: t("url") }, { id: "g2", name: "其它", source: "ptx" as const, trigger: t("event", ["cta_y"]) }];
  assert.equal(G.goalForEvent(goals, "cta_x"), null, "名字叫事件名的网址目标不算");
  assert.equal(G.goalForEvent([{ ...goals[0]!, trigger: t("unknown") }], "cta_x")?.id, "g1");
  assert.equal(G.goalForEvent(goals, "cta_y")?.id, "g2");
  // 4.0 读 getGoalsConfig：content.type 写成大写 EVENT 的老目标照样按事件对上
  const upper = { goal_id: randomUUID(), name: "大写类型", event: "cta_upper", contentType: "EVENT" };
  backend.goals.push(upper);
  try {
    const { prof } = await siteFor("abp", "v4");
    const { loadProfile } = await import("../server/integrations/ptengine/profiles.ts");
    const list = await G.catalogGoals(ctx, await loadProfile(ctx, prof.id, "edit"), "v4");
    assert.equal(list.find((g) => g.id === upper.goal_id)?.trigger.type, "event");
    assert.equal(G.goalForEvent(list, "cta_upper")?.id, upper.goal_id);
  } finally {
    backend.goals.splice(backend.goals.indexOf(upper), 1);
  }
});

// ── 前提与权限 ───────────────────────────────────────

test("profile reconnect blocks publish：档案需要重新连接时确认卡写原因、发布被拦下、不写 Ptengine", async () => {
  const r = await readyTest("reconn", "v5", { site: "reconn" });
  await repo(PtengineProfiles).update({ id: r.prof.id }, { status: "reconnect", statusReason: "expired" });
  const n = backend.calls.length;
  const p = (await plan(r.testId)).body;
  assert.ok(p.blocking.some((b: any) => b.code === "abtest_profile_reconnect"), JSON.stringify(p.blocking));
  const res = await app.request(`/ab-tests/${r.testId}/publish`, "POST", { fingerprint: p.fingerprint });
  assert.equal(res.body.code, "abtest_publish_blocked");
  assert.equal((await rowOf(r.testId)).status, "draft");
  assert.equal(creates(n), 0);
  await repo(PtengineProfiles).update({ id: r.prof.id }, { status: "connected", statusReason: null });
});

test("non-editor cannot publish：查看者、成员看不到确认卡也发不了；没有页面编辑权限的编辑者 404；开关关着确认卡写明", async () => {
  const r = await readyTest("acl", "v4");
  const p = (await plan(r.testId)).body;
  for (const role of ["viewer", "member"] as const) {
    const as = await app.addMember(role);
    assert.ok([403, 404].includes((await plan(r.testId, as)).status), role);
    const res = await app.request(`/ab-tests/${r.testId}/publish`, "POST", { fingerprint: p.fingerprint }, as);
    assert.ok([403, 404].includes(res.status), `${role} ${res.text}`);
    assert.ok([403, 404].includes((await app.request(`/ab-tests/${r.testId}/publish/discard`, "POST", {}, as)).status));
  }
  // 编辑者：页面是私有的（看不到）→ 404
  const ed = await app.addMember("editor");
  assert.equal((await plan(r.testId, ed)).status, 404);
  assert.equal((await rowOf(r.testId)).status, "draft");
  // 开关关着：确认卡写明发不了
  delete process.env.PTENGINE_ABTEST_WRITE;
  try {
    const off = (await plan(r.testId)).body;
    assert.ok(off.blocking.some((b: any) => b.code === "ptengine_abtest_write_off"));
  } finally {
    process.env.PTENGINE_ABTEST_WRITE = "on";
  }
});

test("挂着测试的页面 head 最前面放追踪代码：代码标签里已有同一个档案的追踪代码时，平常不重复注入；进入发布后照样放在 <head> 最前面（防闪烁要它先加载）", async () => {
  const r = await readyTest("tag", "v4");
  const tag = `<script src="https://js.ptengine.example/${r.prof.sid}.js"></script>`;
  const code = { head: tag, bodyStart: "", bodyEnd: "" };
  const plain = await trackingFor(ws, r.prof.id, code);
  assert.equal(plain.state, "code_tag");
  assert.equal(plain.snippet, null);
  const forced = await trackingFor(ws, r.prof.id, code, { force: true });
  assert.ok(forced.snippet?.includes(`${r.prof.sid}.js`));
  // 页面的代码标签里放了追踪代码：重新部署不在 head 最前面重复放
  const put = await app.request(`/landing-pages/${r.pageId}/code`, "PUT", { snippets: [{ id: "pt", name: "Ptengine", enabled: true, type: "custom", position: "head", code: tag }] });
  assert.equal(put.status, 200, put.text);
  const { redeployLive } = await import("../server/landing-pages/publish.ts");
  await redeployLive(ctx, r.pageId);
  assert.doesNotMatch(site(r.pageId), /<head[^>]*>\n<!-- Ptengine Tag -->/);
  // 发布测试：并集部署时追踪代码在 <head> 最前面
  await publish(r.testId);
  assert.equal((await pump(r.testId)).status, "running");
  assert.match(site(r.pageId), /<head[^>]*>\n<!-- Ptengine Tag -->/);
});
