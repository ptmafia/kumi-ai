/**
 * Agent 添加域名与发到域名的确认卡（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 9）：
 * - domain_add 是写工具：确认卡预填主机名与档案，列出两条 DNS 记录与 Ptengine 登记情况；确认后才添加；主机名不对不出卡、原因交给模型。
 * - domain_status 是读工具（免确认）。
 * - module_publish 带 domainId / path 发到客户域名：确认卡写明发到哪、旧地址怎么处理、装哪个档案的追踪代码；
 *   这类卡在 tc.forced 里，Solo 与免确认名单都不放行。
 * 假 Cloudflare + 假 DNS 文件（不调任何真实接口）+ 脚本化的假模型（startScriptedModel）。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-domains-agent-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "dom-agent-token", accountId: "acc-dom-agent", namespace: "ns-dom-agent", zoneId: "zone-dom-agent", kvNamespace: "kv-dom-agent" };
const TARGET = "domains.kumi-agent.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-agent.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_DOMAINS_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
await setupTestDb("domains-agent");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, LandingPages, PtengineProfiles } = await import("../server/db/entities.ts");
const S = await import("../server/domains/service.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { applyOps } = await import("../server/landing-pages/ops.ts");
const { core } = await import("../server/landing-pages/core.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { kumiAgentId } = await import("../server/engine/kumi.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "dom-agent", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("dom-agent", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

const dns: Record<string, unknown> = {};
function prove(host: string) {
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
}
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
async function seedProfile(name: string, domains: string[]): Promise<{ id: string; sid: string }> {
  const sid = `s${Math.random().toString(36).slice(2, 10)}`;
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domain: domains[0] ?? "" });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "acc", accountUid: "uid", accountEmail: "ops@example.test", timeZone: "Asia/Tokyo",
    domains: JSON.stringify(domains), status: "connected", statusReason: null, secret: encrypt("tok"), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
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

/**
 * Kumi 会话的确认方式不能比「权限与执行」的默认更宽松：Solo 的用例先把默认改成 solo，跑完改回 ask（别的用例按 ask 出卡）
 */
async function withSolo<T>(fn: () => Promise<T>): Promise<T> {
  const set = (approval: string) => app.request("/settings/assistant", "PUT", { permissions: { approval } });
  assert.equal((await set("solo")).status, 200);
  try {
    return await fn();
  } finally {
    assert.equal((await set("ask")).status, 200);
  }
}

/** 落地页搭建会话（绑定这一页）里发一句话；approvalMode 给 solo 时会话按 Solo 运行（要在 withSolo 里） */
async function start(page: { id: string }, input: string, o: { approvalMode?: "solo" | "ask" } = {}) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: page.id, name: "页" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  if (o.approvalMode) await updateRows("sessions", { id: sid }, { approvalMode: o.approvalMode });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid, runId: r.body.runId as string };
}
const waiting = (runId: string) => app.waitRun(runId, (r) => r.status !== "running");
const pending = (run: any) => run.actions.filter((a: any) => a.status === "awaiting_approval");
/** 第一轮调一个工具、之后收下结果写一句话；拿到的工具结果记进 results */
function oneCall(name: string, args: unknown, results: string[] = [], seen: { tools?: string[] } = {}) {
  return (i: ScriptInput) => {
    if (!i.toolResults.length) {
      seen.tools = i.tools;
      return { calls: [{ id: `c_${name}_${Math.random().toString(36).slice(2, 8)}`, name, args }] };
    }
    results.push(i.toolResults.at(-1)!.content);
    return { text: "好了" };
  };
}

test("domain_add card shows records and registration：卡上预填主机名与档案、两条 DNS 记录、Ptengine 登记情况；确认后才添加，结果带记录", async () => {
  const page = await newPage("加域名页");
  const prof = await seedProfile("日本站", ["shop-a.com"]);
  const host = "lp.shop-a.com";
  const results: string[] = [];
  const seen: { tools?: string[] } = {};
  script = oneCall("domain_add", { host: "LP.Shop-A.com", profileAssetId: prof.id }, results, seen);
  const { runId } = await start(page, "把 lp.shop-a.com 接进来，绑日本站");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  assert.ok(seen.tools!.includes("domain_add") && seen.tools!.includes("domain_status"), seen.tools!.join(","));
  assert.equal(await repo(Domains).countBy({ workspaceId: ws, host }), 0, "确认前不添加");
  const act = pending(w)[0];
  assert.equal(act.preview.component, "domain_add");
  const d = act.preview.data;
  assert.equal(d.host, host);
  assert.equal(d.unicode, host);
  assert.deepEqual(d.profile, { id: prof.id, name: "日本站" });
  assert.deepEqual(
    d.records.map((r: any) => [r.type, r.hostLabel, r.value]),
    [
      ["TXT", "_kumi-verify.lp", verifyValue(ws, host)],
      ["CNAME", "lp", TARGET],
    ],
  );
  assert.deepEqual(d.registration, { state: "covered", domain: "shop-a.com" });
  // 确认 → 添加，结果原地带记录与登记情况
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const row = await repo(Domains).findOneBy({ workspaceId: ws, host });
  assert.ok(row);
  assert.equal(row!.profileAssetId, prof.id);
  const out = JSON.parse(results[0].slice(results[0].indexOf("{")));
  assert.equal(out.ok, true);
  assert.equal(out.id, row!.id);
  assert.equal(out.status, "dns_pending");
  assert.equal(out.records.length, 2);
  assert.equal(out.ptengineReg, "covered");

  // 档案的采集域名没覆盖：卡上写要在 Ptengine 档案里登记的主域
  const other = await seedProfile("英国站", ["brand-uk.com"]);
  script = oneCall("domain_add", { host: "lp.shop-b.co.uk", profileAssetId: other.id });
  const run2 = (await start(page, "再接 lp.shop-b.co.uk，绑英国站")).runId;
  const w2 = await waiting(run2);
  const d2 = pending(w2)[0].preview.data;
  assert.deepEqual(d2.registration, { state: "needs_action", domain: "shop-b.co.uk" });
  assert.deepEqual(d2.records.map((x: any) => x.hostLabel), ["_kumi-verify.lp", "lp"]);
  assert.equal((await app.request(`/actions/${pending(w2)[0].id}/decision`, "POST", { approved: false, reason: "先不用" })).status, 200);
  await app.waitRun(run2);

  // 不绑档案：登记状态 none；根域名标 isApex
  script = oneCall("domain_add", { host: "shop-c.com" });
  const run3 = (await start(page, "接 shop-c.com")).runId;
  const w3 = await waiting(run3);
  const d3 = pending(w3)[0].preview.data;
  assert.equal(d3.profile, null);
  assert.equal(d3.isApex, true);
  assert.deepEqual(d3.registration, { state: "none", domain: null });
  assert.deepEqual(d3.records.map((x: any) => x.hostLabel), ["_kumi-verify", "@"]);
  await app.request(`/actions/${pending(w3)[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(run3);

  // 主机名不对 / 已经添加过：不出卡，原因交给模型
  for (const [args, re] of [
    [{ host: "1.2.3.4" }, /不能用 IP 地址/],
    [{ host }, /已经添加过/],
  ] as const) {
    const res: string[] = [];
    script = oneCall("domain_add", args, res);
    const w4 = await app.waitRun((await start(page, "接这个域名")).runId);
    assert.equal(w4.status, "completed", w4.error);
    assert.equal(pending(w4).length, 0, "不出卡");
    assert.match(res[0], re);
  }

  // domain_status 是读工具：不出卡，列出域名与可绑定的档案
  const st: string[] = [];
  script = oneCall("domain_status", {}, st);
  const w5 = await app.waitRun((await start(page, "我有哪些域名")).runId);
  assert.equal(w5.status, "completed", w5.error);
  assert.equal(w5.actions.length, 0);
  const list = JSON.parse(st[0].slice(st[0].indexOf("{")));
  assert.ok(list.domains.some((x: any) => x.host === host && x.status === "dns_pending"));
  assert.ok(list.profiles.some((x: any) => x.id === prof.id && x.name === "日本站" && x.permission === "manage"), JSON.stringify(list.profiles));
  // 不存在（或看不到）的域名：同一句拒绝
  const none: string[] = [];
  script = oneCall("domain_status", { id: "lp.nobody-a.com" }, none);
  await app.waitRun((await start(page, "lp.nobody-a.com 连上了吗")).runId);
  assert.match(none[0], /没有你能看到的 lp\.nobody-a\.com/);
  const one: string[] = [];
  script = oneCall("domain_status", { id: host }, one);
  await app.waitRun((await start(page, "lp.shop-a.com 连上了吗")).runId);
  const detail = JSON.parse(one[0].slice(one[0].indexOf("{")));
  assert.equal(detail.domain.id, row!.id);
  assert.equal(detail.domain.records.length, 2);
});

test("publish to domain card lists old address handling：module_publish 带 domainId / path，卡上写发到哪、Kumi 地址 301、装哪个档案的追踪代码；确认后发到客户域名", async () => {
  const prof = await seedProfile("追踪档案", ["brand-p.com"]);
  const host = "lp.brand-p.com";
  const domainId = await activeDomain(host, prof.id);
  const page = await newPage("春季页");
  // 先发到 Kumi 默认地址
  const first = await app.request(`/landing-pages/${page.id}/publish`, "POST", {});
  assert.equal(first.status, 200, first.text);
  const results: string[] = [];
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId, path: "/spring" }, results);
  const { runId } = await start(page, `把这页发到 ${host}/spring`);
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = pending(w)[0];
  assert.equal(act.preview.component, "module_publish");
  const d = act.preview.data;
  assert.equal(d.url, `https://${host}/spring/`);
  assert.ok(d.summary.includes(`发布到客户域名 ${host}`), d.summary.join(" | "));
  assert.ok(d.summary.includes("原来的 Kumi 地址会 301 跳转到新地址，印出去的链接不会失效"), d.summary.join(" | "));
  assert.ok(d.summary.includes("页面会装上 Ptengine 档案「追踪档案」的追踪代码"), d.summary.join(" | "));
  assert.deepEqual(d.blocking, []);
  assert.equal((await repo(LandingPages).findOneBy({ id: page.id }))!.domainId, null, "确认前不动");
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const row = (await repo(LandingPages).findOneBy({ id: page.id }))!;
  assert.equal(row.domainId, domainId);
  assert.equal(row.path, "/spring");
  const out = JSON.parse(results[0].slice(results[0].indexOf("{")));
  assert.equal(out.url, `https://${host}/spring/`);

  // 再发到同一域名的另一个路径：原来的客户地址会下线
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId, path: "/summer" });
  const runS = (await start(page, "改发到 /summer")).runId;
  const w2 = await waiting(runS);
  const d2 = pending(w2)[0].preview.data;
  assert.ok(d2.summary.includes(`原来的地址 https://${host}/spring/ 会下线`), d2.summary.join(" | "));
  await app.request(`/actions/${pending(w2)[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(runS);

  // 不带目标：照页面记着的地址（与原来一样，不写旧地址处理）
  script = oneCall("module_publish", { id: page.id, action: "publish" });
  const runN = (await start(page, "发个新版本")).runId;
  const w3 = await waiting(runN);
  const d3 = pending(w3)[0].preview.data;
  assert.equal(d3.url, `https://${host}/spring/`);
  assert.ok(!d3.summary.some((s: string) => /会下线|301/.test(s)), d3.summary.join(" | "));
  await app.request(`/actions/${pending(w3)[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(runN);

  // 路径不合法 / 域名还没连上 / 目标用错地方：不出卡，原因交给模型
  const formId = (await app.request("/forms", "POST", { name: "报名表" })).body.id as string;
  const pendingId = (await app.request("/domains", "POST", { host: "lp.notyet-p.com" })).body.id as string;
  for (const [args, re] of [
    [{ id: page.id, action: "publish", domainId, path: "/__kumi/x" }, /保留/],
    [{ id: page.id, action: "publish", domainId: pendingId }, /还没有连上/],
    [{ id: page.id, action: "pause", domainId }, /domainId/],
    [{ id: page.id, action: "resume", domainId }, /invalid_target/],
    [{ id: page.id, action: "publish", path: "/x" }, /path 要和 domainId 一起写/],
    [{ id: formId, action: "publish", domainId }, /invalid_target/],
  ] as const) {
    const res: string[] = [];
    script = oneCall("module_publish", args, res);
    const w4 = await app.waitRun((await start(page, "发布")).runId);
    assert.equal(pending(w4).length, 0, "不出卡");
    assert.match(res[0], re);
  }
});

test("publish back to kumi address（A18）：module_publish 的 domainId 写 null 发回 Kumi 默认地址，卡上写旧客户地址下线（404）与追踪代码不再自动装；确认后离开客户域名", async () => {
  const prof = await seedProfile("回退档案", ["brand-k.com"]);
  const host = "lp.brand-k.com";
  const domainId = await activeDomain(host, prof.id);
  const page = await newPage("回退页");
  const first = await app.request(`/landing-pages/${page.id}/publish`, "POST", { domainId, path: "/back" });
  assert.equal(first.status, 200, first.text);
  const results: string[] = [];
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId: null }, results);
  const { runId } = await start(page, "不用自己的域名了，发回 Kumi 地址");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = pending(w)[0];
  const d = act.preview.data;
  assert.ok(d.url && !d.url.includes(host), d.url);
  assert.equal(d.domain, undefined, "卡上没有目标域名");
  assert.ok(d.summary.includes(`离开客户域名 ${host}：原来的地址 https://${host}/back/ 会下线，访客打开会看到 404；印出去的链接和广告要换成新地址`), d.summary.join(" | "));
  assert.ok(d.summary.includes("Ptengine 追踪代码跟着域名所属的档案：回到 Kumi 地址后不再自动装，需要时在代码标签里加"), d.summary.join(" | "));
  assert.ok(!d.summary.some((x: string) => x.startsWith("发布到客户域名")), d.summary.join(" | "));
  assert.deepEqual(d.blocking, []);
  assert.equal((await repo(LandingPages).findOneBy({ id: page.id }))!.domainId, domainId, "确认前不动");
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const row = (await repo(LandingPages).findOneBy({ id: page.id }))!;
  assert.equal(row.domainId, null);
  assert.equal(row.path, null);
  assert.equal(row.publishedUrl, d.url);
  // 已经在 Kumi 地址上再写 null：没有旧地址要处理的行
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId: null });
  const runK = (await start(page, "再发一版")).runId;
  const wk = await waiting(runK);
  const dk = pending(wk)[0].preview.data;
  assert.ok(!dk.summary.some((x: string) => /404|追踪代码/.test(x)), dk.summary.join(" | "));
  await app.request(`/actions/${pending(wk)[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
  await app.waitRun(runK);
  // null 不带 path
  const res: string[] = [];
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId: null, path: "/x" }, res);
  const wp = await app.waitRun((await start(page, "发布")).runId);
  assert.equal(pending(wp).length, 0, "不出卡");
  assert.match(res[0], /不带 path/);
});

test("agent publish-like cards never auto-confirm (solo)：Solo 会话、module_publish 在免确认名单里，发到域名照样出确认卡", async () => {
  const host = "lp.solo-p.com";
  const domainId = await activeDomain(host);
  const page = await newPage("Solo 页");
  const kumi = await kumiAgentId(ctx);
  const add = await app.request(`/agents/${kumi}/auto-approve`, "POST", { tool: "module_publish" });
  // 名单可能直接拒收强制确认的工具；收下了也不放行
  assert.ok([200, 400].includes(add.status), add.text);
  await withSolo(async () => {
    // Solo 真的生效（同样设置下 domain_add 直接执行，见下面的用例），module_publish 照样停在确认卡
    script = oneCall("module_publish", { id: page.id, action: "publish", domainId, path: "/" });
    const { runId } = await start(page, `发到 ${host}`, { approvalMode: "solo" });
    const w = await waiting(runId);
    assert.equal(w.status, "awaiting_approval", w.error);
    assert.equal(pending(w)[0].preview.component, "module_publish");
    assert.equal((await repo(LandingPages).findOneBy({ id: page.id }))!.publishedVersion, null, "没人确认就不发布");
    await app.request(`/actions/${pending(w)[0].id}/decision`, "POST", { approved: false, reason: "先不用" });
    await app.waitRun(runId);
  });
});

test("domain_add 确认卡正文：主机名、档案、两条记录（可复制）、登记情况、根域名提示；不写底层服务商名；标题与按钮", async () => {
  (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {} };
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { DomainAddPreview } = await import("../src/features/modules/DomainAddPreview.tsx");
  const { summarizeApproval } = await import("../src/features/conversation/approvalSummary.ts");
  const data = {
    host: "xn--fsq.brand.com",
    unicode: "例.brand.com",
    isApex: false,
    profile: { id: "ptengine_profile_x", name: "日本站" },
    records: [
      { type: "TXT" as const, name: "_kumi-verify.xn--fsq.brand.com", hostLabel: "_kumi-verify.xn--fsq", value: "kumi-verify=abc", purpose: "verify" as const },
      { type: "CNAME" as const, name: "xn--fsq.brand.com", hostLabel: "xn--fsq", value: TARGET, purpose: "cname" as const },
    ],
    registration: { state: "needs_action" as const, domain: "brand.com" },
  };
  const html = renderToStaticMarkup(createElement(DomainAddPreview, { data }));
  assert.match(html, /data-domain-add-preview/);
  for (const s of ["例.brand.com", "(xn--fsq.brand.com)", "日本站", "_kumi-verify.xn--fsq", "kumi-verify=abc", TARGET, "还要在 Ptengine 档案设置里加上 brand.com", "7 天内没连上"]) assert.ok(html.includes(s), s);
  assert.equal((html.match(/data-record=/g) ?? []).length, 2);
  for (const name of ["复制 TXT 主机记录", "复制 TXT 记录值", "复制 CNAME 主机记录", "复制 CNAME 记录值"]) assert.ok(html.includes(name), `复制按钮的名称带记录类型：${name}`);
  assert.doesNotMatch(html, /cloudflare|CNAME 拉平/i, "不是根域名不提示拉平；不写底层服务商名");
  const apex = renderToStaticMarkup(createElement(DomainAddPreview, { data: { ...data, isApex: true, profile: null, registration: { state: "none" as const, domain: null } } }));
  assert.match(apex, /CNAME 拉平/);
  assert.match(apex, /不绑定：发布到这个域名的页面不装追踪代码/);
  assert.doesNotMatch(apex, /data-registration/);
  const s = summarizeApproval("domain_add", { host: "x" }, [], { component: "domain_add", data, impact: [], editable: [], schema: {}, fields: {}, warnings: [] } as never);
  assert.equal(s?.title, "添加域名 例.brand.com");
  assert.equal(s?.confirm, "添加");
});

test("确认后域名换了档案：不按旧卡发布，结果 domain_profile_changed 让模型重新出卡", async () => {
  const a = await seedProfile("档案甲", ["brand-q.com"]);
  const b = await seedProfile("档案乙", ["brand-q.com"]);
  const host = "lp.brand-q.com";
  const domainId = await activeDomain(host, a.id);
  const page = await newPage("换档案页");
  const results: string[] = [];
  script = oneCall("module_publish", { id: page.id, action: "publish", domainId, path: "/" }, results);
  const { runId } = await start(page, `发到 ${host}`);
  const w = await waiting(runId);
  const act = pending(w)[0];
  assert.deepEqual(act.preview.data.domain, { id: domainId, profileAssetId: a.id });
  // 卡还开着时有人把域名换到档案乙
  const ch = await app.request(`/domains/${domainId}`, "PATCH", { profileAssetId: b.id, confirm: true });
  assert.equal(ch.status, 200, ch.text);
  assert.equal((await app.request(`/actions/${act.id}/decision`, "POST", { approved: true })).status, 200);
  await app.waitRun(runId);
  assert.match(results[0], /domain_profile_changed/);
  assert.equal((await repo(LandingPages).findOneBy({ id: page.id }))!.publishedVersion, null, "没有按旧卡发布");
});

test("domain_add 在 Solo 下直接执行（添加本身不对外生效，不在 forced 里；固定当前取舍）", async () => {
  const page = await newPage("Solo 加域名页");
  const results: string[] = [];
  script = oneCall("domain_add", { host: "lp.solo-add.com" }, results);
  const done = await withSolo(async () => app.waitRun((await start(page, "接 lp.solo-add.com", { approvalMode: "solo" })).runId));
  assert.equal(done.status, "completed", done.error);
  assert.equal(pending(done).length, 0, "不出确认卡");
  assert.ok(await repo(Domains).findOneBy({ workspaceId: ws, host: "lp.solo-add.com" }));
  assert.match(results[0], /"ok": true/);
});

test("domain_add 卡上换一个档案（Task 8）：只有档案可改，确认后按新档案添加；改主机名被拒；结果卡能从结果里认出新域名", async () => {
  const page = await newPage("换档案加域名页");
  const a = await seedProfile("档案甲", ["swap-a.com"]);
  const b = await seedProfile("档案乙", ["swap-b.com"]);
  const host = "lp.swap-a.com";
  const results: string[] = [];
  script = oneCall("domain_add", { host, profileAssetId: a.id }, results);
  const { runId } = await start(page, "把 lp.swap-a.com 接进来");
  const w = await waiting(runId);
  assert.equal(w.status, "awaiting_approval", w.error);
  const act = pending(w)[0];
  assert.deepEqual(act.preview.editable, ["/profileAssetId"]);
  // 改主机名不行（只能改预览里标出的）
  const bad = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { host: "lp.other-x.com", profileAssetId: b.id } });
  assert.equal(bad.status, 400, bad.text);
  // 换成档案乙 → 按档案乙添加
  const r = await app.request(`/actions/${act.id}/decision`, "POST", { approved: true, args: { host, profileAssetId: b.id } });
  assert.equal(r.status, 200, r.text);
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const row = await repo(Domains).findOneBy({ workspaceId: ws, host });
  assert.equal(row!.profileAssetId, b.id);
  assert.equal(row!.ptengineReg, "needs_action", "档案乙的采集域名不覆盖 swap-a.com");
  // 会话里的结果卡（src/features/domains/DomainAddedCard.tsx）从工具结果认出新域名
  const { parseAddedDomain } = await import("../src/features/domains/DomainAddedCard.tsx");
  assert.deepEqual(parseAddedDomain(results[0]), { id: row!.id, host, unicode: host });
  assert.equal(parseAddedDomain(JSON.stringify({ ok: false, message: "x" })), undefined);
});
