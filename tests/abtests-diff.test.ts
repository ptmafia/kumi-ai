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
    `<section data-pt-id="hero" data-pt-name="首屏"><div data-pt-type="container" data-pt-id="hero-c" class="min-h-[120px] bg-[#a1b2c3]"><h2 data-pt-type="text" data-pt-id="hero-t" data-pt-anim="fade">敏感肌也安心</h2>` +
    `<picture data-pt-type="media" data-pt-id="hero-img"><img src="${img}" alt="新品" class="w-full"></picture>` +
    `<div data-pt-component="countdown" data-pt-id="hero-cd"></div>` +
    `<a data-pt-type="button" data-pt-id="hero-btn" data-pt-track="cta_b" href="#order" class="rounded px-4 py-2">立即试用</a></div></section>`;
  const src = (v.body.source as string).replace(/<section data-pt-id="hero"[\s\S]*?<\/section>/, hero);
  const r = await app.request(`/ab-tests/${testId}/variant`, "PUT", { baseRev: v.body.rev, source: src });
  assert.equal(r.status, 200, r.text);
}

/** 进入发布（Task 22 的编排会这样转，这里直接转） */
const goLive = async (testId: string) => assert.equal(await AB.transitionAbTest(ws, testId, "draft", "publishing"), true);

test("union compile includes variant classes images scripts：挂着进入发布的测试时原版成品带上版本 B 的 class、组件样式与脚本、动效、图片文件，正文不变；信标收版本 B 的埋点", async () => {
  const p = await readyPage("lp.ab-union.com");
  const before = site(p.id);
  const t = await createTest(p.id);
  const img = await uploadPng(p.id);
  await editVariant(t.id, img.url);
  // 改动清单在进入发布之前算（Task 22 编排的顺序）
  const row = (await repo(AbTests).findOneBy({ id: t.id }))!;
  const list = await abTestChangeList(ctx, row);
  await goLive(t.id);
  await redeployLive(ctx, p.id);
  const after = site(p.id);
  assert.ok(!before.html.includes("a1b2c3") && after.html.includes("a1b2c3"), "版本 B 的 class 编进原版的样式表");
  assert.ok(!before.html.includes("ptc-countdown") && after.html.includes("ptc-countdown"), "版本 B 用到的组件样式与脚本也在");
  assert.equal(bodyOf(after.html), bodyOf(before.html), "正文（访客看到的原版）逐字不变");
  assert.ok(after.assets[`/img/${img.sha}.png`], "版本 B 的图片文件随原版一起部署");
  assert.ok(!before.assets[`/img/${img.sha}.png`]);
  assert.deepEqual((await unionTrackKeys(p.id))?.click.includes("cta_b"), true, "信标白名单并上版本 B 的埋点");
  // 原版没有动效、版本 B 有：动效样式与运行时照样注入（运行时补看后插进来的元素）
  assert.ok(!before.html.includes("pt-anim-ready") && after.html.includes("pt-anim-ready") && after.html.includes("pt-anim-in"), "动效样式与运行时随版本 B 注入");
  // 改动清单：首屏整块替换，html 是版本 B 的成品（图片改成相对路径、组件展开、选择器 [data-pt-id]）
  assert.deepEqual(list.problems, []);
  assert.deepEqual(list.issues, []);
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
    assert.ok(doc.querySelector('[data-pt-id="hero-t"]')!.classList.contains("pt-anim-in"), "换进来的动效元素也触发了入场");
  } finally {
    dom.window.close();
  }
});

test("no ab test compiles byte-identical：没有测试 / 草稿测试 / 发布失败退回草稿 / 测试进回收站，重新部署的产物都与从没建过测试时逐字节一致；样式段换回自己是恒等", async () => {
  const p = await readyPage("lp.ab-same.com");
  const before = site(p.id);
  await redeployLive(ctx, p.id);
  assert.deepEqual(site(p.id), before, "没有测试：重新部署逐字节一致");
  const t = await createTest(p.id);
  await editVariant(t.id, (await uploadPng(p.id)).url);
  await redeployLive(ctx, p.id);
  assert.deepEqual(site(p.id), before, "草稿阶段不并集");
  assert.equal(await unionTrackKeys(p.id), null);
  await goLive(t.id);
  await redeployLive(ctx, p.id);
  assert.notEqual(site(p.id).html, before.html);
  assert.equal(await AB.transitionAbTest(ws, t.id, "publishing", "draft"), true);
  await redeployLive(ctx, p.id);
  assert.deepEqual(site(p.id), before, "发布失败退回草稿：恢复单版");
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

/** 改原版草稿再发布到域名（草稿阶段允许） */
async function publishOriginal(p: { id: string; domainId: string }, mutate: (src: string) => string): Promise<number> {
  const g = await app.request(`/landing-pages/${p.id}`);
  assert.equal(g.status, 200, g.text);
  const s = await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: g.body.draftRev, source: mutate(g.body.draft) });
  assert.equal(s.status, 200, s.text);
  await publishOk(p.id, { domainId: p.domainId, path: "/" });
  return (await app.request(`/landing-pages/${p.id}`)).body.publishedVersion as number;
}
const retitle = (id: string) => (src: string, title: string) => {
  const out = src.replace(new RegExp(`(<h2[^>]*data-pt-id="${id}-t"[^>]*>)[^<]*`), `$1${title}`);
  assert.notEqual(out, src, `改到了 ${id} 的标题`);
  return out;
};
const heroTitle = retitle("hero");
const painTitle = retitle("pain");
async function setVariant(testId: string, mutate: (src: string) => string): Promise<number> {
  const v = await app.request(`/ab-tests/${testId}/variant`);
  const r = await app.request(`/ab-tests/${testId}/variant`, "PUT", { baseRev: v.body.rev, source: mutate(v.body.source) });
  assert.equal(r.status, 200, r.text);
  return r.body.rev as number;
}

test("variant problems block only after publishing：草稿阶段版本 B 的问题不挡原版发布、在测试侧提示；进入发布后以 abtest_variant_blocked 说明是版本 B 的问题", async () => {
  const p = await readyPage("lp.ab-issue.com");
  const t = await createTest(p.id);
  // 版本 B 引用了一张找不到的图片
  const missing = `/api/files/file_missing01/${"ab".repeat(32)}.png`;
  await setVariant(t.id, (s) => {
    const out = s.replace(/(<h2[^>]*data-pt-id="hero-t"[^>]*>)/, `<picture data-pt-type="media" data-pt-id="hero-miss"><img src="${missing}" alt="x"></picture>$1`);
    assert.notEqual(out, s);
    return out;
  });
  const ch = await app.request(`/ab-tests/${t.id}/changes`);
  assert.equal(ch.status, 200, ch.text);
  assert.deepEqual(ch.body.issues.map((i: any) => i.rule), ["MEDIA_MISSING"], "测试侧看得到版本 B 的问题");
  assert.equal(ch.body.baseOutdated, false);
  // 原版照常发布、重新部署
  await publishOriginal(p, (s) => painTitle(s, "新的痛点"));
  await redeployLive(ctx, p.id);
  // 进入发布：版本 B 的问题挡住部署，说明是版本 B
  const { alignAbTest } = await import("../server/abtests/align.ts");
  assert.equal((await alignAbTest(ctx, t.id, {}, "zh")).aligned, true);
  await goLive(t.id);
  await assert.rejects(redeployLive(ctx, p.id), (e: any) => e.code === "abtest_variant_blocked" && e.details.blocking.some((b: any) => b.rule === "MEDIA_MISSING"));
});

test("live test freezes the page：进入发布后不能发布新版本 / 换地址 / 下线（abtest_page_live），同一版同一地址的重新部署照常", async () => {
  const p = await readyPage("lp.ab-live.com");
  const t = await createTest(p.id);
  await setVariant(t.id, (s) => heroTitle(s, "B 标题"));
  await goLive(t.id);
  const pv = (await app.request(`/landing-pages/${p.id}`)).body.publishedVersion as number;
  const g = await app.request(`/landing-pages/${p.id}`);
  await app.request(`/landing-pages/${p.id}/draft`, "PUT", { baseRev: g.body.draftRev, source: painTitle(g.body.draft, "想发的新版") });
  const r = await app.request(`/landing-pages/${p.id}/publish`, "POST", { domainId: p.domainId, path: "/" });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.body.code, "abtest_page_live");
  const moved = await app.request(`/landing-pages/${p.id}/publish`, "POST", { version: pv, domainId: p.domainId, path: "/other" });
  assert.equal(moved.body.code, "abtest_page_live");
  const down = await app.request(`/landing-pages/${p.id}/unpublish`, "POST", {});
  assert.equal(down.body.code, "abtest_page_live", down.text);
  const same = await app.request(`/landing-pages/${p.id}/publish`, "POST", { version: pv, domainId: p.domainId, path: "/" });
  assert.equal(same.status, 200, same.text);
  assert.equal((await app.request(`/landing-pages/${p.id}`)).body.publishedVersion, pv);
});

test("align to new live version：草稿阶段原版发布了新版时改动清单与建记录都拦下；对齐把 B 的改动重放到新线上版本、冲突列出让人决定、可撤回", async () => {
  process.env.PTENGINE_ABTEST_WRITE = "on";
  try {
    const p = await readyPage("lp.ab-align.com");
    const t = await createTest(p.id);
    await setVariant(t.id, (s) => heroTitle(s, "B 的首屏"));
    const base0 = (await app.request(`/ab-tests/${t.id}`)).body.baseVersion as number;
    const v1 = await publishOriginal(p, (s) => painTitle(s, "线上改了痛点"));
    const view = (await app.request(`/ab-tests/${t.id}`)).body;
    assert.deepEqual([view.baseOutdated, view.publishedVersion, view.baseVersion], [true, v1, base0]);
    const row = (await repo(AbTests).findOneBy({ id: t.id }))!;
    await assert.rejects(abTestChangeList(ctx, row), (e: any) => e.code === "abtest_base_outdated" && e.details.publishedVersion === v1);
    const n = backend.calls.length;
    await assert.rejects(E.create(ctx, row, { name: "x", baseUrl: "https://lp.ab-align.com/", variantName: "B", changes: [D.toWire({ type: "elementStyle", selector: D.ptSelector("hero"), property: "display", value: "none" })], rates: { control: 0.5, variant: 0.5 }, goals: [], antiFlicker: true, idemKey: `${t.id}-1` }), (e: any) => e.code === "abtest_base_outdated");
    assert.equal(backend.calls.length, n, "没有调 Ptengine");
    // 没有冲突：B 的首屏 + 线上新的痛点
    const a1 = await app.request(`/ab-tests/${t.id}/align`, "POST", {});
    assert.equal(a1.status, 200, a1.text);
    assert.deepEqual([a1.body.aligned, a1.body.baseVersion, a1.body.conflicts], [true, v1, []]);
    let src = (await app.request(`/ab-tests/${t.id}/variant`)).body.source as string;
    assert.ok(src.includes("B 的首屏") && src.includes("线上改了痛点"));
    assert.deepEqual((await app.request(`/ab-tests/${t.id}/changes`)).body.blocks.map((b: any) => [b.id, b.change]), [["hero", "modified"]]);
    // 两边都改了首屏：列出冲突、什么都不写；决定用 B 的之后对齐
    const v2 = await publishOriginal(p, (s) => heroTitle(s, "线上也改了首屏"));
    const a2 = await app.request(`/ab-tests/${t.id}/align`, "POST", {});
    assert.deepEqual([a2.body.aligned, a2.body.baseVersion, a2.body.conflicts.map((c: any) => [c.id, c.kind])], [false, v1, [["hero", "both_changed"]]]);
    const a3 = await app.request(`/ab-tests/${t.id}/align`, "POST", { resolutions: { hero: "keep_b" } });
    assert.deepEqual([a3.body.aligned, a3.body.baseVersion], [true, v2]);
    src = (await app.request(`/ab-tests/${t.id}/variant`)).body.source as string;
    assert.ok(src.includes("B 的首屏") && !src.includes("线上也改了首屏"));
    // 撤回这一笔对齐：版本 B 与对照组一起回去
    const u = await app.request(`/ab-tests/${t.id}/variant/revisions/${a3.body.rev}/undo`, "POST", {});
    assert.equal(u.status, 200, u.text);
    assert.equal((await app.request(`/ab-tests/${t.id}`)).body.baseVersion, v1);
    // take_live：用线上的首屏
    const a4 = await app.request(`/ab-tests/${t.id}/align`, "POST", { resolutions: { hero: "take_live" } });
    assert.equal(a4.body.aligned, true);
    assert.ok(((await app.request(`/ab-tests/${t.id}/variant`)).body.source as string).includes("线上也改了首屏"));
  } finally {
    delete process.env.PTENGINE_ABTEST_WRITE;
  }
});

test("diff anchors follow real DOM and scripts are flagged：新块的前一个元素没有 data-pt-id 时插到后一个块前面；两边都锚不上记 no_anchor；改 / 新增的块里有 <script> 记 block_has_script", async () => {
  const sec = (id: string, inner = id) => `<section data-pt-id="${id}" data-pt-name="${id}"><div data-pt-type="container" data-pt-id="${id}-c"><h2 data-pt-type="text" data-pt-id="${id}-t">${inner}</h2></div></section>`;
  const doc = (body: string) => `<!DOCTYPE html><html><head><title>x</title></head><body data-pt-id="root">${body}</body></html>`;
  const base = doc(sec("hero") + `<div class="plain">无编号</div>` + sec("pain"));
  const variant = doc(sec("hero") + `<div class="plain">无编号</div>` + sec("new1") + sec("pain"));
  const out = diffBlocks(base, variant, base, variant);
  assert.deepEqual(out.problems, []);
  const c = out.changes[0] as any;
  assert.deepEqual([c.type, c.elementContent.selector.string, c.elementContent.mode], [54, '[data-pt-id="pain"]', 3], "插到后一个块（痛点）前面，不跨过无编号的元素");
  // 前面没编号、后面是另一个新块：锚不上
  const v2 = doc(sec("hero") + `<div class="plain">无编号</div>` + sec("new1") + sec("new2"));
  const b2 = doc(sec("hero") + `<div class="plain">无编号</div>`);
  assert.ok(diffBlocks(b2, v2, b2, v2).problems.some((x) => x.kind === "no_anchor" && (x as any).id === "new1"));
  // 改了的块里有脚本
  const v3 = doc(sec("hero", "改了") + `<div class="plain">无编号</div>` + sec("pain"));
  const v3out = v3.replace("改了</h2>", "改了</h2><script>alert(1)</script>");
  assert.ok(diffBlocks(base, v3, base, v3out).problems.some((x) => x.kind === "block_has_script" && (x as any).id === "hero"));
});
