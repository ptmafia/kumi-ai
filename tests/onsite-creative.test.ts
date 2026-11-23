/**
 * 站内触达的创意（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 27；server/onsite/{creative,envelope,generate}.ts、shared/onsite/creative.ts）。
 * 信封形状对照 Ptengine backend src/components/engagev5/creative-popup.adapter.ts（及其 spec）与 experience 仓库 popupExport.ts 的规则写成夹具；
 * 假模型（completeOnce 替身、脚本模型）。不调用任何 Ptengine 接口。sqlite 与 pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "localhost,127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("./helpers/db.ts");
const { startApp, startScriptedModel } = await import("./helpers/scripted-model.ts");
type ScriptInput = import("./helpers/scripted-model.ts").ScriptInput;
await setupTestDb("onsite-creative");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages, ModuleRevisions, OntoObjects } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const { _setCompleteOnceForTests } = await import("../server/engine/complete.ts");
const { releaseBlob } = await import("../server/engine/retention.ts");
const { estimateTokens } = await import("../server/ontology/summary.ts");
const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
const CR = await import("../shared/onsite/creative.ts");
const { onsiteInsertItems } = await import("../src/features/landing-pages/editor/onsiteModel.ts");

const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" as const };

const pr = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "os-cr", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(pr.status, 201, pr.text);
let script: (i: ScriptInput) => ReturnType<Parameters<typeof model.setScript>[1]> = () => ({ text: "好" });
model.setScript("os-cr", (i) => (/你是 Kumi/.test(i.system) ? script(i) : { text: "会话" }));

let seq = 0;
async function seedProfile(name: string): Promise<{ id: string; sid: string }> {
  const sid = `oc${String(++seq).padStart(4, "0")}${Math.random().toString(36).slice(2, 6)}`;
  const a = await createAsset(ctx, "ptengine_profile", name, { sid, area: "JP", status: "connected", domains: [] });
  const t = Date.now();
  await repo(PtengineProfiles).insert({
    id: a.id, workspaceId: ws, sid, area: "JP", accountId: "aid-x", accountUid: "uid-x", accountEmail: "ops@kumi.example", timeZone: "Asia/Tokyo",
    domains: "[]", status: "connected", statusReason: null, secret: encrypt("t"), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000,
    renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t,
  });
  return { id: a.id, sid };
}
const prof = await seedProfile("英国站");

async function newOnsite(form: "popup" | "sticky_bar" = "popup", brief = "给第一次来的访客一个试用装"): Promise<string> {
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief, target: { url: "https://shop.kumi-oc.example/cica" }, profileId: prof.id, form });
  assert.equal(r.status, 200, r.text);
  return r.body.id as string;
}
const creative = async (id: string) => {
  const r = await app.request(`/onsite-messages/${id}/creative`);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const save = (id: string, body: Record<string, unknown>) => app.request(`/onsite-messages/${id}/creative`, "PUT", body);
const check = async (id: string) => {
  const r = await app.request(`/onsite-messages/${id}/creative/check`);
  assert.equal(r.status, 200, r.text);
  return r.body as { items: { rule: string; severity: string; params?: any; ptId?: string }[]; bytes: number; max: number };
};
const envelope = async (id: string) => {
  const r = await app.request(`/onsite-messages/${id}/creative/envelope`);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
/** 片段 → 编辑器里的整份文档（core.wrap） */
const { core } = await import("../server/landing-pages/core.ts");
const wrapped = (inner: string, theme = CR.BLANK_THEME) =>
  core.serialize(core.wrap(`<style type="text/tailwindcss" data-pt-id="theme">${theme}</style><div data-pt-id="root" class="relative text-ink"><a data-pt-type="button" data-pt-id="pt-close" data-pt-href="popup:close" class="absolute top-0 right-0">×</a>${inner}</div>`));

/**
 * Ptengine creative-popup.adapter.ts 的 PopupLayout（编辑器产物那一支：带 html / css / commonStyle 与 widgetSettings）——
 * 顶层 8 个键、widgetSettings 6 个键、widgetNodes 3 个键锁步；commonStyle 空串（SDK 见它非空改走 shadow-host）；位置串取 ENGAGE_POSITIONS。
 */
const FIXTURE = {
  layoutKeys: ["code", "popupHasError", "popupHasForm", "popupId", "popupName", "trigger", "widgetLayout", "widgets"],
  widgetKeys: ["widgetHasError", "widgetHasForm", "widgetId", "widgetNodes", "widgetSettings"],
  settingsKeys: ["clickMaskClosePopup", "height", "hideShadow", "position", "showMask", "stickyMode"],
  nodesKeys: ["commonStyle", "css", "html"],
  center: { position: "pos-center", showMask: true, stickyMode: "float", height: 0, hideShadow: "show", clickMaskClosePopup: true },
  stickyTop: { position: "pos-sticky-top", showMask: false, stickyMode: "float", height: 0, hideShadow: "show", clickMaskClosePopup: false },
  code: [
    { type: "css", code: "" },
    { type: "javascript", code: "" },
  ],
  trigger: { start: [], stop: [] },
};
const keys = (o: object) => Object.keys(o).sort();

test("envelope shape matches ptengine adapter fixture", async () => {
  const id = await newOnsite("popup");
  const c = await creative(id);
  assert.equal(c.rev, 0, "还没写过：空白创意");
  assert.equal(c.form, "popup");
  assert.match(c.source, /data-pt-wrap/);
  const s = await save(id, { baseRev: 0, source: c.source, envelope: c.envelope });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.body.rev, 1);
  const e = await envelope(id);
  assert.equal(e.engageType, "POPUP");
  assert.equal(e.popupType, "popup");
  for (const device of ["pc", "mobile"] as const) {
    const L = e.layouts[device];
    assert.deepEqual(keys(L), FIXTURE.layoutKeys);
    assert.equal(L.widgets.length, 1);
    assert.deepEqual(keys(L.widgets[0]), FIXTURE.widgetKeys);
    assert.deepEqual(keys(L.widgets[0].widgetSettings), FIXTURE.settingsKeys);
    assert.deepEqual(keys(L.widgets[0].widgetNodes), FIXTURE.nodesKeys);
    assert.equal(L.widgets[0].widgetNodes.commonStyle, "");
    assert.match(L.popupId, /^popup_/);
    assert.match(L.widgets[0].widgetId, /^pt_/);
    assert.equal(L.widgetLayout, "", "4.0：不带编辑器源文档");
    assert.deepEqual(L.code, FIXTURE.code);
    assert.deepEqual(L.trigger, FIXTURE.trigger);
    assert.equal(L.popupHasForm, false);
    const html = L.widgets[0].widgetNodes.html as string;
    assert.match(html, /^<div data-engage-block="engage"/);
    assert.match(html, /<div data-menu-action="insert\.popup" style="position: fixed; z-index: 2147483646;/);
    assert.match(html, /data-engage-action-close="true"/, "popup:close 翻成 Engage 关闭元素");
    assert.doesNotMatch(html, /popup:close|data-pt-wrap|<script/);
    const css = L.widgets[0].widgetNodes.css as string;
    assert.doesNotMatch(css, /:root|:host|@layer [a-z, ]+;|@property/, "scopedCSS 之后匹配不到的选择器已改写");
    assert.match(css, /\[data-engage-block="engage"\]/);
  }
  assert.deepEqual(e.layouts.pc.widgets[0].widgetSettings, FIXTURE.center);
  // 手机端默认底部小弹窗、不带遮罩
  assert.deepEqual(e.layouts.mobile.widgets[0].widgetSettings, { ...FIXTURE.center, position: "pos-center-bottom", showMask: false, clickMaskClosePopup: false });
  assert.doesNotMatch(e.layouts.mobile.widgets[0].widgetNodes.html, /background-color: rgba/, "手机端没有遮罩层的底色");
  // 悬浮条：STICKY_BAR、两端同一位置、不推开页面（stickyMode float）
  const bar = await newOnsite("sticky_bar");
  const bc = await creative(bar);
  assert.equal(bc.envelope.position, 9);
  assert.equal((await save(bar, { baseRev: 0, source: bc.source, envelope: bc.envelope })).status, 200);
  const be = await envelope(bar);
  // 编辑器产物：悬浮条同样是 popup + stickyMode float（adapter spec「keeps pos-sticky-* as a float popup instead of a stickybar」）
  assert.equal(be.engageType, "POPUP");
  assert.equal(be.popupType, "popup");
  assert.match(be.layouts.pc.popupId, /^popup_/);
  assert.deepEqual(be.layouts.pc.widgets[0].widgetSettings, FIXTURE.stickyTop);
  assert.deepEqual(be.layouts.mobile.widgets[0].widgetSettings, FIXTURE.stickyTop);
  assert.match(be.layouts.pc.widgets[0].widgetNodes.html, /width: 100%; top: 0/);
  // 位置只在投放规则里（rules.placement，Task 28）：改规则，信封跟着变；创意里交的位置不算数
  const view = (await app.request(`/onsite-messages/${id}`)).body;
  const tg = await app.request(`/onsite-messages/${id}/targeting`, "PUT", { baseUpdatedAt: view.updatedAt, rules: { ...view.rules, placement: "bottom_right" } });
  assert.equal(tg.status, 200, tg.text);
  assert.equal((await envelope(id)).layouts.pc.widgets[0].widgetSettings.position, "pos-right-bottom");
  const cur = await creative(id);
  assert.equal(cur.envelope.position, 8);
  assert.equal((await save(id, { baseRev: cur.rev, source: cur.source, envelope: { ...cur.envelope, position: 4 } })).status, 200);
  assert.equal((await creative(id)).envelope.position, 8, "信封里交的位置不算数");
  assert.equal((await repo(OnsiteMessages).findOneBy({ id }))!.form, "popup");
  await app.request(`/onsite-messages/${id}/targeting`, "PUT", { rules: { ...view.rules, placement: "center" } });
  // 站内触达只走 4.0：不附编辑器源文档（5.0 等 PQ-22 / 23 答复后再加）
  assert.equal((await envelope(id)).layouts.pc.widgetLayout, "");
  // 保留期：创意登记在 onsite_messages.creativeSha，不被回收
  const row = await repo(OnsiteMessages).findOneBy({ id });
  assert.ok(row!.creativeSha);
  assert.equal(await releaseBlob(ws, row!.creativeSha!), false, "保留期认得创意");
});

test("close button required", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  const noClose = c.source.replace(/<a [^>]*data-pt-id="pt-close"[^>]*>×<\/a>/, "");
  assert.notEqual(noClose, c.source);
  const r = await save(id, { baseRev: 0, source: noClose, envelope: c.envelope });
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, "onsite_close_required");
  // 改成别的动作也不行（「先不用」那个关闭动作不能代替右上角的关闭按钮）
  const relinked = c.source.replace('data-pt-href="popup:close" data-pt-id="pt-close"', 'data-pt-id="pt-close" href="https://example.com"');
  assert.equal((await save(id, { baseRev: 0, source: relinked, envelope: c.envelope })).body.code, "onsite_close_required");
  // AI 编辑层同一条规则
  const { onsiteCreativeAdapter } = await import("../server/onsite/creative.ts");
  await assert.rejects(() => onsiteCreativeAdapter.applyChange(ctx, id, 0, [{ op: "delete", id: "pt-close" }], "删关闭"), (e: any) => e.code === "onsite_close_required");
  assert.equal((await repo(OnsiteMessages).findOneBy({ id }))!.creativeRev, 0, "什么都没写");
  // 改样式、位置照常
  const ok = await onsiteCreativeAdapter.applyChange(ctx, id, 0, [{ op: "set", id: "pt-close", classes: { add: ["text-2xl"] } }], "关闭按钮大一点");
  assert.equal(ok.rev, 1);
});

test("component set restricted in onsite mode", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  for (const [inner, what] of [
    ['<div data-pt-type="container" data-pt-id="c1"><video data-pt-type="media" data-pt-id="v1" src="https://example.com/a.mp4"></video></div>', "video"],
    [`<div data-pt-id="k1" data-pt-component="faq" data-pt-component-settings='{}'></div>`, "faq"],
    [`<div data-pt-component="lib" data-pt-component-id="lp_component_abc" data-pt-id="l1" data-pt-component-settings='{}'></div>`, "lib:lp_component_abc"],
  ] as const) {
    const r = await save(id, { baseRev: 0, source: wrapped(inner), envelope: c.envelope });
    assert.equal(r.status, 400, `${what}: ${r.text}`);
    assert.equal(r.body.code, "onsite_component_not_allowed", what);
    assert.equal(r.body.details?.what, what);
  }
  // 弹窗组件集里的照常：标题、正文、图片位、按钮（链接 / 关闭 / 跳到某块）、优惠码、Kumi 表单
  const okInner =
    '<div data-pt-type="container" data-pt-id="c1" class="flex flex-col gap-2"><h2 data-pt-type="text" data-pt-id="hd">标题</h2><p data-pt-type="text" data-pt-id="pg">正文</p>' +
    '<a data-pt-type="button" data-pt-id="b1" href="#faq">看常见问题</a>' +
    CR.couponFragment("优惠码", "CICA10").replace('data-pt-type="container"', 'data-pt-type="container" data-pt-id="cp"').replace(/<p data-pt-type="text" class="text-sm/, '<p data-pt-type="text" data-pt-id="cp1" class="text-sm').replace(/<p data-pt-type="text" class="select-all/, '<p data-pt-type="text" data-pt-id="cp2" class="select-all') +
    `<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-id="f1" data-pt-component-settings='{"form":""}'></div></div>`;
  const ok = await save(id, { baseRev: 0, source: wrapped(okInner), envelope: c.envelope });
  assert.equal(ok.status, 200, ok.text);
  // 编辑器的插入面板只给弹窗组件集
  const keysOf = onsiteInsertItems().map((i) => i.key);
  assert.deepEqual(keysOf, ["h2", "h3", "p", "button", "image", "coupon", "form", "container"]);
});

test("oversize envelope blocks publish", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  const big = "试用装".repeat(16_000);
  const r = await save(id, { baseRev: 0, source: wrapped(`<p data-pt-type="text" data-pt-id="big">${big}</p>`), envelope: c.envelope });
  assert.equal(r.status, 200, r.text);
  const ck = await check(id);
  const hit = ck.items.find((i) => i.rule === "ONSITE_TOO_LARGE");
  assert.ok(hit, JSON.stringify(ck.items));
  assert.equal(hit!.severity, "block");
  assert.equal(hit!.params.max, 128 * 1024);
  assert.ok(ck.bytes > ck.max);
  // 小的不拦
  const small = await newOnsite();
  const sc = await creative(small);
  await save(small, { baseRev: 0, source: sc.source, envelope: sc.envelope });
  const ok = await check(small);
  assert.ok(!ok.items.some((i) => i.severity === "block"), JSON.stringify(ok.items));
  assert.ok(ok.bytes > 0 && ok.bytes < ok.max);
});

test("mobile fullscreen mask rejected", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  await save(id, { baseRev: 0, source: c.source, envelope: { ...c.envelope, mobileMask: true, mobilePosition: 4 } });
  const ck = await check(id);
  assert.ok(ck.items.some((i) => i.rule === "ONSITE_MOBILE_MASK" && i.severity === "block"), JSON.stringify(ck.items));
  // PC 端的遮罩照常（PC 弹窗可以有遮罩）
  await save(id, { baseRev: 1, source: c.source, envelope: { ...c.envelope, maskVisible: true, mobileMask: false } });
  assert.ok(!(await check(id)).items.some((i) => i.rule === "ONSITE_MOBILE_MASK"));
  // 悬浮条没有遮罩：给了也收口成没有
  assert.equal(CR.resolveFrame({ position: 9, mobileMask: true, maskVisible: true }).mobileMask, false);
  assert.equal(CR.resolveFrame({ position: 9, maskVisible: true }).maskVisible, false);
  // 文字对比度：浅灰字在白底上提醒（不阻止），给出比值与「一键加深」的色值
  const lowInner = '<p data-pt-type="text" data-pt-id="low" class="text-[#cccccc]">先不用，谢谢</p>';
  await save(id, { baseRev: 2, source: wrapped(lowInner), envelope: c.envelope });
  const low = (await check(id)).items.find((i) => i.rule === "ONSITE_CONTRAST");
  assert.ok(low && low.severity === "warn" && low.ptId === "low", JSON.stringify(low));
  assert.ok(low!.params.ratio < 4.5);
  const fixed = CR.fixedTextColor("#cccccc", "#ffffff", 4.5)!;
  assert.ok(CR.contrastRatio(CR.parseHex(fixed)!, [255, 255, 255]) >= 4.5);
});

test("kumi form compiles to iframe with onsite id", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  const f = await app.request("/forms", "POST", { name: "试用装领取" });
  assert.equal(f.status, 200, f.text);
  const formId = f.body.id as string;
  const shell = `<div data-pt-component="lib" data-pt-component-id="kumi-form" data-pt-id="f1" data-pt-component-settings='${JSON.stringify({ form: formId })}'></div>`;
  assert.equal((await save(id, { baseRev: 0, source: wrapped(shell), envelope: c.envelope })).status, 200);
  // 表单没发布：阻止
  assert.ok((await check(id)).items.some((i) => i.rule === "FORM_NOT_PUBLISHED" && i.severity === "block"));
  const pub = await app.request(`/forms/${formId}/publish`, "POST", {});
  assert.equal(pub.status, 200, pub.text);
  const code = (await app.request(`/forms/${formId}`)).body.code as string;
  const e = await envelope(id);
  const html = e.layouts.pc.widgets[0].widgetNodes.html as string;
  const src = /<iframe src="([^"]+)"/.exec(html)?.[1]?.replace(/&amp;/g, "&");
  assert.ok(src, html.slice(0, 600));
  const u = new URL(src!);
  assert.equal(u.pathname, `/f/${code}`);
  assert.equal(u.searchParams.get("onsite"), id);
  assert.equal(u.searchParams.get("channel"), "popup");
  assert.doesNotMatch(html, /<script|embed\.js/, "弹窗里不带表单脚本");
  // CP-22 验证前：提醒（可改成按钮），不阻止
  const ck = await check(id);
  assert.ok(ck.items.some((i) => i.rule === "ONSITE_FORM_IFRAME" && i.severity === "warn"));
  assert.ok(!ck.items.some((i) => i.severity === "block"), JSON.stringify(ck.items));
  // 改成按钮的退路：表单页地址同一个，只是 channel=link
  assert.match(CR.onsiteFormPageHref("https://k.example", code, id), new RegExp(`/f/${code}\\?channel=link&onsite=`));
  // 填写页把 onsite 记进答卷的来源信息（表单运行时）
  const runtime = (await import("node:fs")).readFileSync(new URL("../server/forms/runtime/src/index.ts", import.meta.url), "utf8");
  assert.match(runtime, /k === 'onsite'/);
});

test("ai draft cites ontology evidence", async () => {
  // 本体里的人群对象（这条从人群出发）
  const { getOntology } = await import("../server/ontology/defs.ts");
  const coreOnto = await getOntology(ctx, "core");
  const oid = "seg_revisit_unclaimed";
  const t = Date.now();
  await repo(OntoObjects).insert({ id: oid, workspaceId: ws, ontologyId: coreOnto.id, type: "Segment", key: oid, value: JSON.stringify({ name: "换季敏感 · 回访未领取", visitors_7d: 1240 }), valueHash: "h", origin: "test", sources: "[]", version: 1, createdAt: t, updatedAt: t, createdBy: owner, updatedBy: owner } as never);
  const id = await newOnsite("popup", "试用装只剩 300 份，提醒回访的人来领");
  await repo(OnsiteMessages).update({ id }, { audience: JSON.stringify({ source: "segment", segment: { ontologyId: coreOnto.id, oid } }) });
  const seen: string[] = [];
  const reply = (evidence: string[], placement = "center") =>
    JSON.stringify({ headline: "试用装还有 300 份", body: "换季泛红时先用 7 天再决定，运费我们出。", cta: "领取试用装", dismiss: "先不用，谢谢", position: 4, rules: { start: { kind: "exit_intent", mobileSeconds: 20 }, frequency: "per_visit", device: "all", placement }, basis: "1,240 位回访未领取的换季敏感访客，离开前提醒真实库存。", evidence });
  const replies = [reply(["made_up_id"], "top"), reply([oid])];
  _setCompleteOnceForTests(async (_c, p) => (seen.push(typeof p.user === "string" ? p.user : ""), replies.shift()!));
  try {
    const r = await app.request(`/onsite-messages/${id}/generate`, "POST", { baseRev: 0 });
    assert.equal(r.status, 200, r.text);
    assert.equal(seen.length, 2, "第一次引用了不存在的对象：告诉模型后重来");
    assert.match(seen[0]!, new RegExp(`id: ${oid}`), "素材带真实对象 id");
    assert.match(seen[1]!, /made_up_id/);
    assert.match(seen[1]!, /rules\.placement must be one of "center", "bottom_right"/, "位置与形式对不上同样告诉模型（不静默丢）");
    assert.deepEqual(r.body.basis.evidence, [{ kind: "object", id: oid, label: "换季敏感 · 回访未领取" }]);
    assert.deepEqual(r.body.basis.rules, { start: { kind: "exit_intent", mobileSeconds: 20 }, frequency: "per_visit", device: "all", placement: "center" });
    const c = await creative(id);
    assert.equal(c.rev, 1);
    assert.match(c.source, /试用装还有 300 份/);
    assert.match(c.basis.line, /1,240/);
    const rev = await repo(ModuleRevisions).findOneBy({ assetId: id, rev: 1 });
    assert.equal(rev?.source, "ai");
    assert.equal(rev?.label, "AI 生成草稿");
    // 两次都引不存在的对象：不写，502
    const other = await newOnsite("popup");
    await repo(OnsiteMessages).update({ id: other }, { audience: JSON.stringify({ source: "segment", segment: { ontologyId: coreOnto.id, oid } }) });
    replies.push(reply(["nope"]), reply([]));
    const bad = await app.request(`/onsite-messages/${other}/generate`, "POST", { baseRev: 0 });
    assert.equal(bad.status, 502, bad.text);
    assert.equal(bad.body.code, "onsite_ai_invalid");
    assert.equal((await repo(OnsiteMessages).findOneBy({ id: other }))!.creativeRev, 0, "什么都没写");
    // 生成途中有人改过：不覆盖
    replies.push(reply([oid]));
    assert.equal((await app.request(`/onsite-messages/${id}/generate`, "POST", { baseRev: 0 })).status, 409);
  } finally {
    _setCompleteOnceForTests(null);
  }
});

test("executable links rejected：javascript: / 夹空白控制字符 / data-pt-href / data:text/html 在保存、AI 改动、成品兜底三处都拦；编辑器的链接输入只收 http(s)、#、mailto、tel", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  for (const attr of ['href="javascript:alert(1)"', 'href="java&#9;script:alert(1)"', 'href=" JAVASCRIPT:alert(1)"', 'data-pt-href="javascript:alert(1)"', 'href="data:text/html,<script>alert(1)</script>"', 'href="vbscript:x"']) {
    const r = await save(id, { baseRev: 0, source: wrapped(`<a data-pt-type="button" data-pt-id="bx" ${attr}>领取</a>`), envelope: c.envelope });
    assert.equal(r.status, 400, `${attr}: ${r.text}`);
    assert.equal(r.body.code, "onsite_invalid_creative", attr);
    assert.equal(r.body.details?.rule, "SCRIPT_FORBIDDEN", attr);
  }
  const { onsiteCreativeAdapter } = await import("../server/onsite/creative.ts");
  await assert.rejects(() => onsiteCreativeAdapter.applyChange(ctx, id, 0, [{ op: "set", id: "pt-cta", attrs: { href: "java\tscript:alert(1)" } }], "改链接"), (e: any) => e.code === "invalid_ops" && e.details?.rule === "SCRIPT_FORBIDDEN");
  assert.equal((await repo(OnsiteMessages).findOneBy({ id }))!.creativeRev, 0, "什么都没写");
  // 成品兜底：绕过保存直接写进对象存储的坏源，编出来的信封照样阻止
  const { buildEnvelope } = await import("../server/onsite/envelope.ts");
  const bad = await buildEnvelope(ctx, id, { ...c, source: wrapped('<a data-pt-type="button" data-pt-id="bx" href="javascript:alert(1)">x</a>') }, { rev: 0, name: "x", form: "popup" });
  assert.ok(bad.check.items.some((i) => i.rule === "ONSITE_SCRIPT" || i.rule === "SCRIPT_FORBIDDEN"), JSON.stringify(bad.check.items));
  const { isSafeHref } = await import("../src/features/landing-pages/editor/onsiteModel.ts");
  for (const ok of ["https://shop.example.com/a", "http://x.example", "#faq", "mailto:a@b.c", "tel:+81"]) assert.equal(isSafeHref(ok), true, ok);
  for (const no of ["javascript:alert(1)", "java\tscript:alert(1)", " JavaScript:x", "data:text/html,x", "//evil.example", "vbscript:x", "ftp://x"]) assert.equal(isSafeHref(no), false, no);
});

test("图片：协议相对（//）与 srcset 里的外链也拦；访客读图只出现行创意源里引用的（画布底图不对外）", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  await save(id, { baseRev: 0, source: wrapped('<img data-pt-type="media" data-pt-id="im" alt="" src="//cdn.example.com/a.png" class="w-full">'), envelope: c.envelope });
  assert.ok((await check(id)).items.some((i) => i.rule === "ONSITE_IMAGE_NOT_PUBLIC" && /cdn\.example\.com/.test(String(i.params?.file))), "协议相对地址算外链");
  // 两张图：一张在源里，一张只当底图
  const { storeMedia } = await import("../server/landing-pages/media.ts");
  const tiny = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDIwMDAwAAAhCAMB2iFg2QAAAABJRU5ErkJggg==", "base64");
  const a = await storeMedia(ctx, id, new Uint8Array(tiny));
  const b = await storeMedia(ctx, id, new Uint8Array(red));
  const cur = await creative(id);
  const r = await save(id, { baseRev: cur.rev, source: wrapped(`<img data-pt-type="media" data-pt-id="im" alt="" src="${a.url}" srcset="${a.url} 1x, https://cdn.example.com/b.png 2x" class="w-full">`), envelope: c.envelope, backdrop: { image: b.url } });
  assert.equal(r.status, 200, r.text);
  const items = (await check(id)).items;
  assert.ok(items.some((i) => i.rule === "ONSITE_IMAGE_NOT_PUBLIC" && /cdn\.example\.com\/b\.png/.test(String(i.params?.file))), "srcset 里的外链");
  const { handleOnsiteImage } = await import("../server/onsite/creative.ts");
  const hit = async (url: string) => {
    const file = url.split("/").pop()!;
    let status = 0;
    const res = { removeHeader() {}, writeHead(s: number) { status = s; }, end() {} } as never;
    await handleOnsiteImage({ method: "GET" } as never, res, id, file);
    return status;
  };
  assert.equal(await hit(a.url), 200, "源里的图对外");
  assert.equal(await hit(b.url), 404, "底图不对外");
});

test("图片读取：允许的图随行缓存（键带现行创意的哈希，改了创意当场换集合、删了行当场 404）；按 IP 限流（每分钟 300 次，别的 IP 不受影响）", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  const { storeMedia } = await import("../server/landing-pages/media.ts");
  const tiny = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const a = await storeMedia(ctx, id, new Uint8Array(tiny));
  assert.equal((await save(id, { baseRev: c.rev, source: wrapped(`<img data-pt-type="media" data-pt-id="im" alt="" src="${a.url}" class="w-full">`), envelope: c.envelope })).status, 200);
  const { handleOnsiteImage } = await import("../server/onsite/creative.ts");
  const { _resetRateLimitsForTests } = await import("../server/cluster/ratelimit.ts");
  const { ModuleMedia } = await import("../server/db/entities.ts");
  const file = a.url.split("/").pop()!;
  const hit = async (ip = "198.51.100.7") => {
    let status = 0;
    const res = { removeHeader() {}, writeHead(s: number) { status = s; }, end() {} } as never;
    await handleOnsiteImage({ method: "GET", headers: {}, socket: { remoteAddress: ip } } as never, res, id, file);
    return status;
  };
  await _resetRateLimitsForTests("onsite-img:");
  assert.equal(await hit(), 200);
  // 缓存：登记表里这一行的类型被改了也照旧出（集合已算好；没有每次重读创意与登记表）
  const sha = file.split(".")[0]!;
  await repo(ModuleMedia).update({ ownerAssetId: id, sha256: sha }, { mime: "image/gif" });
  assert.equal(await hit(), 200, "命中缓存");
  await repo(ModuleMedia).update({ ownerAssetId: id, sha256: sha }, { mime: "image/png" });
  // 改了创意（不再引用这张图）：键跟着变，当场 404；改回来又能读
  const cur = await creative(id);
  assert.equal((await save(id, { baseRev: cur.rev, source: wrapped('<p data-pt-type="text" data-pt-id="noimg">没有图了</p>'), envelope: c.envelope })).status, 200);
  assert.equal(await hit(), 404, "现行创意不引用就不出");
  // 限流：同一个 IP 一分钟第 301 次 429，别的 IP 照常
  const cur2 = await creative(id);
  assert.equal((await save(id, { baseRev: cur2.rev, source: wrapped(`<img data-pt-type="media" data-pt-id="im" alt="" src="${a.url}" class="w-full">`), envelope: c.envelope })).status, 200);
  await _resetRateLimitsForTests("onsite-img:");
  for (let i = 0; i < 300; i++) assert.equal(await hit("203.0.113.9"), 200, `第 ${i + 1} 次`);
  assert.equal(await hit("203.0.113.9"), 429);
  assert.equal(await hit("203.0.113.10"), 200, "别的 IP 不受影响");
  await _resetRateLimitsForTests("onsite-img:");
  // 这条没了：当场 404（不靠缓存过期）
  await repo(OnsiteMessages).delete({ id });
  assert.equal(await hit(), 404);
});

test("图片：内联 style 与 <style> 里的 url()、image-set、@import（含 CSS 转义）在成品兜底里都拦；Kumi 公开地址、data:image、页内引用放行", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  const { buildEnvelope } = await import("../server/onsite/envelope.ts");
  const rulesOf = async (inner: string) => {
    const env = await buildEnvelope(ctx, id, { ...c, source: wrapped(inner) }, { rev: 0, name: "x", form: "popup" });
    return env.check.items.filter((i) => i.rule === "ONSITE_IMAGE_NOT_PUBLIC");
  };
  const box = (style: string) => `<div data-pt-type="container" data-pt-id="bg" style="${style}"><h2 data-pt-type="text" data-pt-id="t">x</h2></div>`;
  for (const [style, file] of [
    ["background-image: url(https://cdn.example.com/a.png)", "https://cdn.example.com/a.png"],
    ["background: url('//cdn.example.com/b.png')", "//cdn.example.com/b.png"],
    ["background: url(img/c.png)", "img/c.png"],
    ["background: \\75 rl(https://cdn.example.com/d.png)", "https://cdn.example.com/d.png"],
    ["background-image: image-set('https://cdn.example.com/e.png' 1x)", "https://cdn.example.com/e.png"],
  ] as const) {
    const bad = await rulesOf(box(style));
    assert.ok(bad.some((i) => i.params?.file === file && i.ptId === "bg"), `${style}: ${JSON.stringify(bad)}`);
  }
  for (const css of ["@import url(https://cdn.example.com/x.css);", '@import "https://cdn.example.com/y.css";', "@\\69mport 'https://cdn.example.com/z.css';"]) {
    const bad = await rulesOf(`<style>${css}</style>${box("color: red")}`);
    assert.ok(bad.some((i) => i.params?.file === "@import"), `${css}: ${JSON.stringify(bad)}`);
  }
  assert.ok((await rulesOf(`<style>.q { background: url("https://cdn.example.com/s.png") }</style>${box("color: red")}`)).some((i) => i.params?.file === "https://cdn.example.com/s.png"), "<style> 里的 url()");
  // 放行：data:image、页内引用（SVG 渐变 / 滤镜）
  assert.deepEqual(await rulesOf(box("background: url(data:image/png;base64,AAAA); filter: url(#blur)")), []);
});

/** 落地页搭建会话（目标是这条站内触达）里发一句话 */
async function start(targetId: string, input: string) {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  await updateRows("sessions", { id: sid }, { build: JSON.stringify({ kind: "landing_page", target: { id: targetId, name: "试用装弹窗" }, active: true, startedAt: Date.now(), skillGiven: true }) });
  const r = await app.request(`/sessions/${sid}/runs`, "POST", { input });
  assert.equal(r.status, 201, r.text);
  return { sessionId: sid, runId: r.body.runId as string };
}
const jsonOf = (content: string) => JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1));
function calls(steps: { name: string; args: unknown | ((r: Record<string, any>) => unknown); id: string }[][], out: Record<string, any>, seen: { tools?: string[]; system?: string } = {}) {
  let round = 0;
  return (i: ScriptInput) => {
    if (round === 0) {
      seen.tools = i.tools;
      seen.system = i.system;
    }
    for (const r of i.toolResults) out[r.id] = jsonOf(r.content);
    const step = steps[round++];
    if (!step) return { text: "好了" };
    return { calls: step.map((c) => ({ id: c.id, name: c.name, args: typeof c.args === "function" ? (c.args as (r: Record<string, any>) => unknown)(out) : c.args })) };
  };
}

test("creative revision undoable", async () => {
  const id = await newOnsite();
  const c = await creative(id);
  await save(id, { baseRev: 0, source: c.source, envelope: c.envelope });
  const out: Record<string, any> = {};
  script = calls(
    [
      [{ name: "module_read", args: { id }, id: "r1" }],
      [{ name: "module_edit", args: (o: Record<string, any>) => ({ id, baseRev: o.r1.rev, label: "标题改温和一点", change: [{ op: "set", id: "pt-headline", text: "这一批试用装，留给还在犹豫的你" }] }), id: "e1" }],
      [{ name: "module_edit", args: (o: Record<string, any>) => ({ id, baseRev: o.e1.rev, label: "去掉遮罩", change: { frame: { maskVisible: false } } }), id: "e2" }],
      [{ name: "module_undo", args: { id }, id: "u1" }],
      [{ name: "module_undo", args: { id }, id: "u2" }],
    ],
    out,
  );
  const { runId } = await start(id, "标题温和一点，再放到右下角，然后撤回");
  assert.equal((await app.waitRun(runId)).status, "completed");
  assert.equal(out.r1.ok, true, JSON.stringify(out.r1));
  assert.equal(out.r1.content.kind, "onsite_message");
  assert.equal(out.r1.content.form, "popup");
  assert.equal(out.e1.ok, true, JSON.stringify(out.e1));
  assert.equal(out.e2.ok, true, JSON.stringify(out.e2));
  assert.equal(out.u1.ok, true, JSON.stringify(out.u1));
  assert.equal(out.u2.ok, false, "撤回过了不再撤");
  const now = await creative(id);
  assert.equal(now.envelope.maskVisible, true, "撤回了「去掉遮罩」");
  assert.match(now.source, /这一批试用装/, "标题那一笔还在");
  const revs = await repo(ModuleRevisions).find({ where: { assetId: id }, order: { rev: "ASC" } });
  assert.deepEqual(
    revs.map((r) => [r.rev, r.source, r.label]),
    [
      [1, "user", "在编辑器里修改"],
      [2, "ai", "标题改温和一点"],
      [3, "ai", "去掉遮罩"],
      [4, "ai", "撤回：去掉遮罩"],
    ],
  );
  // 撤回第一笔（编辑器里的撤销栈之外，按修订回到它之前）同样可行：快照是整份文档
  const { onsiteCreativeAdapter } = await import("../server/onsite/creative.ts");
  const { revisionSnapshot } = await import("../server/modules/revisions.ts");
  const back = await onsiteCreativeAdapter.restore(ctx, id, await revisionSnapshot(revs[1]!), 4);
  assert.equal(back.rev, 5);
  assert.doesNotMatch((await creative(id)).source, /这一批试用装/);
  // 站内触达不经 module_publish
  const out2: Record<string, any> = {};
  script = calls([[{ name: "module_publish", args: { id, action: "publish" }, id: "p1" }]], out2);
  await app.waitRun((await start(id, "发布")).runId);
  assert.equal(out2.p1.ok, false);
  assert.equal(out2.p1.error, "onsite_publish_elsewhere");
  // 位置在投放规则里：AI 改 frame.position 被拒并说明
  const { onsiteCreativeAdapter: A } = await import("../server/onsite/creative.ts");
  const r6 = (await creative(id)).rev;
  await assert.rejects(() => A.applyChange(ctx, id, r6, { frame: { position: 8 } }, "挪位置"), (e: any) => e.code === "onsite_position_in_rules");
  // { placement } 写进投放规则（不进信封），事件带新旧位置给编辑器提示；形式不配的位置被拒
  await assert.rejects(() => A.applyChange(ctx, id, r6, { placement: "top" }, "挪位置"), (e: any) => e.code === "onsite_position_in_rules");
  const moved = await A.applyChange(ctx, id, r6, { placement: "bottom_right", frame: { maskVisible: false } }, "右下角、关遮罩");
  assert.equal((moved.event as any).placement, "bottom_right");
  assert.equal((moved.event as any).placementBefore, "center");
  assert.equal((moved.event as any).envelope.maskVisible, false);
  assert.equal(JSON.parse((await repo(OnsiteMessages).findOneBy({ id }))!.rules as string).placement, "bottom_right");
  assert.equal(typeof (moved.event as any).placementAt, "number", "位置事件有自己的序号（规则的 updatedAt）");
  // 只改位置：不写创意、修订号不动、不新增修订（经 module_edit 工具层）；事件只带位置，不带信封
  const revN = (await creative(id)).rev;
  const revsN = await repo(ModuleRevisions).count({ where: { assetId: id } });
  const only = await A.applyChange(ctx, id, revN, { placement: "center" }, "回到居中");
  assert.equal(only.rev, revN);
  assert.equal((only.event as any).envelope, undefined);
  assert.equal((only.event as any).placementBefore, "bottom_right");
  const out3: Record<string, any> = {};
  script = calls([[{ name: "module_edit", args: { id, baseRev: revN, label: "换到右下角", change: { placement: "bottom_right" } }, id: "m1" }]], out3);
  await app.waitRun((await start(id, "换到右下角")).runId);
  assert.equal(out3.m1.ok, true, JSON.stringify(out3.m1));
  assert.equal(out3.m1.rev, revN, "修订号只在创意内容变化时增加");
  assert.equal((await creative(id)).rev, revN);
  assert.equal(await repo(ModuleRevisions).count({ where: { assetId: id } }), revsN, "只改位置不新增修订");
  assert.equal(JSON.parse((await repo(OnsiteMessages).findOneBy({ id }))!.rules as string).placement, "bottom_right");
  // 投放中：module_edit { placement } 被拒（与界面同一条 onsite_live_edit），规则不动；界面那条路径（PUT targeting）同样被拒
  await repo(OnsiteMessages).update({ id }, { status: "live" });
  const out4: Record<string, any> = {};
  script = calls([[{ name: "module_edit", args: { id, baseRev: revN, label: "回到居中", change: { placement: "center" } }, id: "m2" }]], out4);
  await app.waitRun((await start(id, "回到居中")).runId);
  assert.equal(out4.m2.ok, false, JSON.stringify(out4.m2));
  assert.equal(out4.m2.error, "onsite_live_edit", JSON.stringify(out4.m2));
  const view = (await app.request(`/onsite-messages/${id}`)).body;
  const put = await app.request(`/onsite-messages/${id}/targeting`, "PUT", { baseUpdatedAt: view.updatedAt, rules: { ...view.rules, placement: "center" } });
  assert.equal(put.status, 409);
  assert.equal(put.body.code, "onsite_live_edit");
  assert.equal(JSON.parse((await repo(OnsiteMessages).findOneBy({ id }))!.rules as string).placement, "bottom_right", "投放中位置没动");
  await repo(OnsiteMessages).update({ id }, { status: "draft" });
});

test("提示词预算：站内触达的搭建会话系统提示词 ≤ 8,100 tokens、不比落地页搭建长；onsite-messaging 按需加载（在技能目录里、不进系统提示正文），落地页专有工具与技能不挂", async (t) => {
  const id = await newOnsite();
  const seen: { tools?: string[]; system?: string } = {};
  script = calls([], {}, seen);
  assert.equal((await app.waitRun((await start(id, "改一下标题")).runId)).status, "completed");
  const total = estimateTokens(seen.system!);
  t.diagnostic(`站内触达搭建：系统提示词约 ${total} tokens，首轮工具 ${seen.tools!.length} 个`);
  assert.ok(total <= 8100, `系统提示词 ${total} tokens`);
  assert.match(seen.system!, /<name>onsite-messaging<\/name>/, "技能目录里有它");
  assert.doesNotMatch(seen.system!, /<name>lp-generation<\/name>|<name>landing-page-analysis<\/name>|<name>lp-figma<\/name>/, "落地页的三份技能不在");
  assert.doesNotMatch(seen.system!, /## 写法/, "技能正文不进系统提示");
  assert.match(seen.system!, /站内触达「试用装弹窗」的创意/);
  for (const n of ["figma_read", "lp_component_save", "import_page"]) assert.ok(!seen.tools!.includes(n), n);
  // 与落地页搭建比
  const page = await app.request("/landing-pages", "POST", { name: "对照页" });
  const seenLp: { tools?: string[]; system?: string } = {};
  script = calls([], {}, seenLp);
  assert.equal((await app.waitRun((await start(page.body.id, "改一下标题")).runId)).status, "completed");
  const lp = estimateTokens(seenLp.system!);
  t.diagnostic(`落地页搭建：系统提示词约 ${lp} tokens`);
  assert.ok(total <= lp, `站内触达 ${total} ≤ 落地页 ${lp}`);
  const desc = /\ndescription: (.*)\n/.exec(BUILTIN_SKILL_FILES["onsite-messaging"]!["SKILL.md"]!)![1]!;
  assert.ok(estimateTokens(desc) <= 80, "技能目录里一行短");
});

test("底图只是展示：Kumi 页底图的成品去掉脚本（组件运行时等），布局与内容不动", async () => {
  const { backdropDocument } = await import("../server/onsite/creative.ts");
  const out = await backdropDocument('<!doctype html><html><head><script>localStorage.getItem("x")</script><script type="application/ld+json">{}</script></head><body><div class="kumi-form-embed" data-form="abcdefghij"></div><p>首屏</p><script src="https://kumi.example/f/embed.js"></script></body></html>');
  assert.doesNotMatch(out, /<script/i);
  assert.match(out, /<div class="kumi-form-embed" data-form="abcdefghij"><\/div><p>首屏<\/p>/);
  // 接口：目标是 Kumi 页时底图成品里没有脚本
  const page = await app.request("/landing-pages", "POST", { name: "底图页" });
  const r = await app.request("/onsite-messages", "POST", { start: "sentence", brief: "离开时提醒库存", target: { pageId: page.body.id }, profileId: prof.id, form: "popup" });
  assert.equal(r.status, 200, r.text);
  const b = await app.request(`/onsite-messages/${r.body.id}/backdrop`);
  assert.equal(b.status, 200, b.text);
  assert.equal(b.body.kind, "page");
  if (b.body.html) assert.doesNotMatch(b.body.html, /<script/i);
});
