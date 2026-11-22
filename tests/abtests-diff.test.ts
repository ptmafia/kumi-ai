/**
 * A/B 测试的并集编译与块级改动清单（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 21；server/abtests/{union,diff}.ts、shared/abtests/diff.ts）。
 * 假 Cloudflare（脚本 + 自定义主机名 + KV）+ 假 DNS 文件 + 假 Ptengine 后端。线格式用 @ptengine/inline-core 0.3.2 toWireFormat 实际产出的夹具对照
 * （tests/fixtures/inline-core-wire.json）。不调用任何 Ptengine 写接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
delete process.env.PTENGINE_BLOCK_CONFIG_WRITE;
delete process.env.PTENGINE_V5_PUBLISH_SIDS;
delete process.env.PTENGINE_ABTEST_V4;
delete process.env.PTENGINE_ABTEST_WRITE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "kumi-abdiff-"));
const dnsFile = join(tmp, "dns.json");
writeFileSync(dnsFile, "{}");
const CF = { token: "ab-token", accountId: "acc-ab", namespace: "ns-ab", zoneId: "zone-ab", kvNamespace: "kv-ab" };
const TARGET = "domains.kumi-ab.dev";
Object.assign(process.env, {
  CF_ACCOUNT_ID: CF.accountId,
  CF_API_TOKEN: CF.token,
  CF_PUBLISH_NAMESPACE: CF.namespace,
  CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.kumi-ab.dev/",
  CF_SAAS_ZONE_ID: CF.zoneId,
  CF_SAAS_CNAME_TARGET: TARGET,
  CF_EDGE_KV_NAMESPACE_ID: CF.kvNamespace,
  KUMI_FAKE_DNS_FILE: dnsFile,
  PTENGINE_TRACKING_JS_HOST: "https://js.ptengine.example",
});

const { startFakeCloudflare } = await import("./helpers/fake-cloudflare.ts");
const { startFakeBackend } = await import("./helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb, stopInflightRuns } = await import("./helpers/db.ts");
const { startApp } = await import("./helpers/scripted-model.ts");
const fake = await startFakeCloudflare({ ...CF, activateAfterMs: 3_600_000, hostnameMode: "auto" });
process.env.CF_API_BASE = fake.base;
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("abtests-diff");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await fake.close();
  await backend.close();
  await teardownTestDb();
  rmSync(tmp, { recursive: true, force: true });
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Domains, PtengineProfiles, AbTests } = await import("../server/db/entities.ts");
const { redeployLive } = await import("../server/landing-pages/publish.ts");
const { compileFor } = await import("../server/landing-pages/compile.ts");
const { pageScriptName } = await import("../shared/landing-pages/source.ts");
const { unionTrackKeys, exportTail, spliceTail } = await import("../server/abtests/union.ts");
const { diffBlocks, abTestChangeList } = await import("../server/abtests/diff.ts");
const D = await import("../shared/abtests/diff.ts");
const E = await import("../server/integrations/ptengine/engage/index.ts");
const DS = await import("../server/domains/service.ts");
const { registerDomainJobs } = await import("../server/domains/jobs.ts");
const { registerCodeRedeployJob } = await import("../server/landing-pages/code.ts");
const { verifyValue } = await import("../server/domains/token.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const AB = await import("../server/abtests/service.ts");
registerDomainJobs();
await registerCodeRedeployJob();
await (await import("../server/landing-pages/publish.ts")).registerScriptDownJob();
await (await import("../server/landing-pages/edge.ts")).registerAliasSweepJob();

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };
const TZ = "Asia/Tokyo";

const dns: Record<string, unknown> = {};
async function activeDomain(host: string, profileAssetId: string | null = null): Promise<string> {
  const r = await app.request("/domains", "POST", { host, ...(profileAssetId ? { profileAssetId } : {}) });
  assert.equal(r.status, 200, r.text);
  const id = r.body.id as string;
  dns[`_kumi-verify.${host}`] = { txt: [verifyValue(ws, host)] };
  dns[host] = { cname: TARGET };
  writeFileSync(dnsFile, JSON.stringify(dns));
  await DS.runCheck(ws, id);
  fake.setHostname(host, { status: "active", sslStatus: "active" });
  await DS.runCheck(ws, id);
  assert.equal((await repo(Domains).findOneBy({ id }))!.status, "active");
  return id;
}
const covered = (domainId: string) => repo(Domains).update({ id: domainId }, { ptengineReg: "covered" });
let seq = 0;
async function seedProfile(name: string): Promise<{ id: string; sid: string }> {
  const sid = `ab${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  backend.profiles.push({ sid, name, area: "JP", domain: "", primaryDomain: "", timeZone: TZ });
  backend.accounts.find((a) => a.aid === "aid-ops")!.profiles.push(sid);
  const nowSec = Math.floor(Date.now() / 1000);
  const token = backend.sign("aid-ops", nowSec, nowSec + 7 * 86400);
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: TZ,
    domains: "[]", status: "connected", statusReason: null, secret: encrypt(token), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}

type Sec = { id: string; name: string };
const THEME = "@theme { }";
const source = (title: string, secs: Sec[], theme = THEME) =>
  `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="lpx-format" content="4"><title>${title}</title>` +
  `<style type="text/tailwindcss" data-pt-id="theme">${theme}</style></head><body data-pt-id="root">` +
  secs.map((s) => `<section data-pt-id="${s.id}" data-pt-name="${s.name}"><div data-pt-type="container" data-pt-id="${s.id}-c" class="min-h-[120px]"><h2 data-pt-type="text" data-pt-id="${s.id}-t">${s.name}</h2></div></section>`).join("") +
  `</body></html>`;
type As = { cookie: string } | undefined;
async function newPage(name: string, secs: Sec[], as?: As): Promise<string> {
  const r = await app.request("/landing-pages", "POST", { name }, as);
  assert.equal(r.status, 200, r.text);
  const s = await app.request(`/landing-pages/${r.body.id}/draft`, "PUT", { baseRev: r.body.draftRev, source: source(name, secs) }, as);
  assert.equal(s.status, 200, s.text);
  return r.body.id as string;
}
async function publishOk(id: string, body: Record<string, unknown> = {}): Promise<void> {
  const r = await app.request(`/landing-pages/${id}/publish`, "POST", body);
  assert.equal(r.status, 200, r.text);
}
const SECS: Sec[] = [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "cta", name: "行动" }];
/** 能做 A/B 测试的页面：档案 + 已覆盖的域名 + 发布在域名上 */
async function readyPage(host: string, secs: Sec[] = SECS): Promise<{ id: string; prof: { id: string; sid: string }; domainId: string }> {
  const prof = await seedProfile(`${host} 档案`);
  const d = await activeDomain(host, prof.id);
  await covered(d);
  const id = await newPage(host, secs);
  await publishOk(id, { domainId: d, path: "/" });
  return { id, prof, domainId: d };
}
async function createTest(pageId: string): Promise<any> {
  const r = await app.request(`/landing-pages/${pageId}/ab-tests`, "POST", {});
  assert.equal(r.status, 200, r.text);
  return r.body;
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
async function uploadPng(pageId: string): Promise<{ url: string; sha: string }> {
  const r = await fetch(`${app.base}/api/landing-pages/${pageId}/media`, { method: "POST", headers: { "content-type": "image/png", origin: app.base, cookie: app.cookie, "x-workspace-id": ws }, body: new Uint8Array(PNG) });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()) as { url: string; sha: string };
}
const site = (pageId: string) => {
  const s = fake.scripts.get(pageScriptName(pageId));
  assert.ok(s, "页面已部署");
  return { html: fake.fetchApp(pageScriptName(pageId), "/index.html")!.body, assets: Object.fromEntries(Object.entries(s.assets as Record<string, Buffer>).map(([k, v]) => [k, Buffer.from(v).toString("base64")])) };
};
const bodyOf = (html: string) => html.slice(html.indexOf("<body"), html.indexOf("</body>"));
/** 版本 B 换掉首屏：新 class、上传的图片、内置倒计时组件、新的埋点按钮 */
async function editVariant(testId: string, img: string): Promise<void> {
  const v = await app.request(`/ab-tests/${testId}/variant`);
  assert.equal(v.status, 200, v.text);
  const hero =
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px] bg-[#a1b2c3]"><h2 data-pt-type="text" data-pt-id="hero-t">敏感肌也安心</h2>` +
    `<picture data-pt-type="media" data-pt-id="hero-img"><img src="${img}" alt="新品" class="w-full"></picture>` +
    `<div data-pt-component="countdown" data-pt-id="hero-cd"></div>` +
    `<a data-pt-type="button" data-pt-id="hero-btn" data-pt-track="cta_b" href="#order" class="rounded px-4 py-2">立即试用</a></div></section>`;
  const src = (v.body.source as string).replace(/<section data-pt-id="hero"[\s\S]*?<\/section>/, hero);
  const r = await app.request(`/ab-tests/${testId}/variant`, "PUT", { baseRev: v.body.rev, source: src });
  assert.equal(r.status, 200, r.text);
}

test("union compile includes variant classes images scripts：挂着测试时原版成品带上版本 B 的 class、组件样式与脚本、图片文件，正文不变；信标收版本 B 的埋点", async () => {
  const p = await readyPage("lp.ab-union.com");
  const before = site(p.id);
  const t = await createTest(p.id);
  const img = await uploadPng(p.id);
  await editVariant(t.id, img.url);
  await redeployLive(ctx, p.id);
  const after = site(p.id);
  assert.ok(!before.html.includes("a1b2c3") && after.html.includes("a1b2c3"), "版本 B 的 class 编进原版的样式表");
  assert.ok(!before.html.includes("ptc-countdown") && after.html.includes("ptc-countdown"), "版本 B 用到的组件样式与脚本也在");
  assert.equal(bodyOf(after.html), bodyOf(before.html), "正文（访客看到的原版）逐字不变");
  assert.ok(after.assets[`/img/${img.sha}.png`], "版本 B 的图片文件随原版一起部署");
  assert.ok(!before.assets[`/img/${img.sha}.png`]);
  assert.deepEqual((await unionTrackKeys(p.id))?.click.includes("cta_b"), true, "信标白名单并上版本 B 的埋点");
  // 改动清单：首屏整块替换，html 是版本 B 的成品（图片改成相对路径、组件展开、选择器 [data-pt-id]）
  const row = (await repo(AbTests).findOneBy({ id: t.id }))!;
  const list = await abTestChangeList(ctx, row);
  assert.deepEqual(list.problems, []);
  assert.equal(list.changes.length, 1);
  const c = list.changes[0] as any;
  assert.equal(c.type, 54);
  assert.equal(c.elementContent.selector.string, '[data-pt-id="hero"]');
  assert.equal(c.elementContent.mode, 0);
  const html = c.elementContent.html.string as string;
  assert.ok(html.includes(`img/${img.sha}.png`) && !html.includes("/api/files/"), "图片与发布产物同一个相对路径");
  assert.ok(html.includes("ptc-countdown"), "组件已展开");
  assert.ok(html.includes('data-pt-block="hero"'), "与原版同一个区块标记（Ptengine 区块配置照样认）");
  assert.deepEqual(D.summaryLines(list.entries, "zh"), ["「首屏」首屏 → 敏感肌也安心"]);
  // 像 SDK 一样在页面加载完之后把版本 B 的首屏换进去：组件脚本补扫，换进来的倒计时照样初始化
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(after.html, { runScripts: "dangerously", url: "https://lp.ab-union.com/" });
  try {
    await new Promise((r) => setTimeout(r, 20));
    const doc = dom.window.document;
    doc.querySelector('[data-pt-id="hero"]')!.outerHTML = html;
    await new Promise((r) => setTimeout(r, 20));
    const cd = doc.querySelector('[data-pt-component="countdown"]') as any;
    assert.ok(cd, "换进来的块里有倒计时");
    assert.equal(cd.__pt_countdown, 1, "组件脚本对换进来的块也初始化了");
  } finally {
    dom.window.close();
  }
});

test("no ab test compiles byte-identical：测试删掉后重新部署，产物与从没建过测试时逐字节一致；样式段换回自己是恒等", async () => {
  const p = await readyPage("lp.ab-same.com");
  const before = site(p.id);
  await redeployLive(ctx, p.id);
  assert.deepEqual(site(p.id), before, "没有测试：重新部署逐字节一致");
  const t = await createTest(p.id);
  await editVariant(t.id, (await uploadPng(p.id)).url);
  await redeployLive(ctx, p.id);
  assert.notEqual(site(p.id).html, before.html);
  assert.equal((await app.request(`/assets/${t.id}`, "DELETE")).status, 200);
  await redeployLive(ctx, p.id);
  assert.deepEqual(site(p.id), before, "测试进了回收站：恢复单版编译，产物逐字节一致");
  assert.equal(await unionTrackKeys(p.id), null);
  // 样式段的定位：把成品自己的样式段换回自己 = 原样
  const doc = (await compileFor(ctx, source("x", SECS))).document;
  assert.ok(exportTail(doc));
  assert.equal(spliceTail(doc, doc), doc);
});

const COMPILE_SECS: Sec[] = [{ id: "hero", name: "首屏" }, { id: "pain", name: "痛点" }, { id: "cta", name: "行动" }, { id: "faq", name: "问答" }];
const compiled = async (src: string) => (await compileFor(ctx, src)).document;
const renamed = (src: string, id: string, title: string) => src.replace(new RegExp(`(<h2 data-pt-type="text" data-pt-id="${id}-t">)[^<]*`), `$1${title}`);

test("diff replace insert delete move to 53-56 only：改 → replace、新块 → 插到邻居后、删 → display:none、挪 → elementMove；线格式与 inline-core 一致", async () => {
  const base = source("页", COMPILE_SECS);
  // 版本 B：问答挪到最前、首屏改标题、痛点后面加一块、去掉行动
  const variant = renamed(source("页", [COMPILE_SECS[3]!, COMPILE_SECS[0]!, COMPILE_SECS[1]!, { id: "new1", name: "口碑" }]), "hero", "敏感肌也安心");
  const out = diffBlocks(base, variant, await compiled(base), await compiled(variant));
  assert.deepEqual(out.problems, []);
  const view = out.changes.map((c: any) => {
    const k = Object.keys(c).find((x) => x !== "type")!;
    return [c.type, c[k].selector.string, c[k].mode ?? c[k].property?.string, c[k].targetSelector?.string ?? null];
  });
  assert.deepEqual(view, [
    [56, '[data-pt-id="faq"]', 2, '[data-pt-id="hero"]'],
    [54, '[data-pt-id="hero"]', 0, null],
    [54, '[data-pt-id="pain"]', 4, null],
    [53, '[data-pt-id="cta"]', "display", null],
  ]);
  assert.ok(out.changes.every((c) => D.AB_WIRE_TYPES.includes(c.type as 53)), "只有 53–56");
  assert.equal(D.wireChangesProblem(out.changes), null);
  assert.ok((out.changes[2] as any).elementContent.html.string.includes('data-pt-id="new1"'));
  assert.deepEqual((out.changes[3] as any).elementStyle.important, { type: 8, boolean: true });
  // 与 @ptengine/inline-core 0.3.2 toWireFormat 的实际产出逐键（含键顺序）一致
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/inline-core-wire.json", import.meta.url), "utf8")) as { cases: { plain: any; wire: unknown }[] };
  for (const { plain, wire } of fixture.cases) {
    const mine = D.toWire({ ...plain, identifier: undefined, continueUndo: undefined, path: undefined, targetIdentifier: undefined } as any);
    assert.equal(JSON.stringify(mine), JSON.stringify(wire), `${plain.type} ${plain.mode}`);
  }
  // 没有改动 / 定位不到 → 不能发布
  assert.deepEqual(diffBlocks(base, base, await compiled(base), await compiled(base)).problems, [{ kind: "no_changes" }]);
});

test("oversize block blocks publish：单块超过 64KB、整份超过 512KB 记为不能发布；适配器也拒绝写进 Ptengine（一个请求都不发）", async () => {
  const base = source("页", COMPILE_SECS);
  const big = renamed(base, "hero", "长".repeat(30_000));
  const one = diffBlocks(base, big, await compiled(base), await compiled(big));
  assert.deepEqual(one.problems.map((x) => [x.kind, (x as any).id]), [["block_too_large", "hero"]]);
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, name: `块${i}` }));
  const manyBase = source("页", many);
  let manyVar = manyBase;
  for (const s of many) manyVar = renamed(manyVar, s.id, "字".repeat(19_000));
  const total = diffBlocks(manyBase, manyVar, await compiled(manyBase), await compiled(manyVar));
  assert.ok(total.problems.some((x) => x.kind === "changes_too_large"), JSON.stringify(total.problems.map((x) => x.kind)));
  assert.ok(!total.problems.some((x) => x.kind === "block_too_large"), "每块都没超");
  assert.equal(D.wireChangesProblem(one.changes), "block_size");
  assert.equal(D.wireChangesProblem(total.changes), "total_size");
  // 适配器：开关开着也不发
  process.env.PTENGINE_ABTEST_WRITE = "on";
  try {
    const p = await readyPage("lp.ab-big.com");
    const t = (await repo(AbTests).findOneBy({ id: (await createTest(p.id)).id }))!;
    const n = backend.calls.length;
    for (const changes of [one.changes, total.changes]) {
      await assert.rejects(
        E.create(ctx, t, { name: "大", baseUrl: "https://lp.ab-big.com/", variantName: "B", changes, rates: { control: 0.5, variant: 0.5 }, goals: [], antiFlicker: true, idemKey: `${t.id}-1` }),
        (e: any) => e.code === "abtest_changes_too_large",
      );
    }
    assert.equal(backend.calls.length, n);
  } finally {
    delete process.env.PTENGINE_ABTEST_WRITE;
  }
});

test("human summary per changed block：每个改了的块一行人话（改了的那段文字 旧 → 新、新增在谁后面、去掉、挪到哪），三种语言", async () => {
  const base = source("页", COMPILE_SECS);
  const variant = renamed(source("页", [COMPILE_SECS[3]!, COMPILE_SECS[0]!, COMPILE_SECS[1]!, { id: "new1", name: "口碑" }]), "hero", "敏感肌也安心");
  const out = diffBlocks(base, variant, await compiled(base), await compiled(variant));
  assert.deepEqual(D.summaryLines(out.entries, "zh"), ["「问答」挪到「首屏」前面", "「首屏」首屏 → 敏感肌也安心", "新增「口碑」（在「痛点」后面）", "去掉「行动」"]);
  const en = D.summaryLines(out.entries, "en");
  assert.equal(en.length, 4);
  assert.ok(en.every((l) => !/[挪新增去掉前面后面]/.test(l)), en.join(" | "));
  assert.ok(D.summaryLines(out.entries, "ja").every((l) => !/挪到|新增|去掉/.test(l)));
  // 只改了样式（文字一样）：不编造旧 → 新
  const styled = base.replace('data-pt-id="pain-c" class="min-h-[120px]"', 'data-pt-id="pain-c" class="min-h-[120px] bg-[#fafafa]"');
  const s = diffBlocks(base, styled, await compiled(base), await compiled(styled));
  assert.deepEqual(D.summaryLines(s.entries, "zh"), ["「痛点」有改动"]);
});
