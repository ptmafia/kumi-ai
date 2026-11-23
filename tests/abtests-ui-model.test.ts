// A/B 测试界面的纯函数（src/features/abtests/model.ts；计划 2026-11-22-ptengine-native Task 20，设计 §4.1–4.2）：
// 流量合计永远 100%、发布前检查的阻止与提醒、入口前提 → 原因与同一个按钮、界面文案不出现「实验 / 体验」。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AbPrereqAction, AbTestPrereq } from "../shared/abtests/api.ts";
import { AB_PREREQ_CODES } from "../shared/abtests/api.ts";
import { defaultAbSettings, trafficProblem, type AbTestSettings } from "../shared/abtests/schema.ts";
import { goalOptions, goalValue, prePublishChecks, prereqView, publishBlocked, trafficFromB, trafficLine, variantProblemLines } from "../src/features/abtests/model.ts";
import { editorContextBlock, scrubEditorContext, stripEditorContextBlock } from "../shared/editor-context.ts";
import { splitUserContent } from "../shared/references.ts";
import en from "../shared/i18n/locales/en/abtests.ts";
import ja from "../shared/i18n/locales/ja/abtests.ts";
import enRunning from "../shared/i18n/locales/en/abtestsRunning.ts";
import jaRunning from "../shared/i18n/locales/ja/abtestsRunning.ts";

const ROOT = new URL("../", import.meta.url).pathname;

test("traffic must sum to 100", () => {
  // 滑杆只拖版本 B：原版 = 100 − B，夹在 1–99、取整
  for (const b of [-20, 0, 1, 12.4, 33.6, 50, 87, 99, 100, 250, Number.NaN]) {
    const tr = trafficFromB(b);
    assert.equal(tr.control + tr.b, 100, `b=${b}`);
    assert.ok(tr.b >= 1 && tr.b <= 99 && Number.isInteger(tr.b), `b=${b} → ${tr.b}`);
    assert.equal(trafficProblem(tr), null);
  }
  assert.deepEqual(trafficFromB(Number.NaN), { control: 50, b: 50 });
  assert.deepEqual(trafficFromB(33.6), { control: 66, b: 34 });
  // 合计不是 100%（只有库里的坏数据会这样）：一句话写明，发布前检查拦下
  assert.match(trafficLine({ control: 40, b: 50 }), /90%/);
  assert.match(trafficLine({ control: 50, b: 50 }), /均等/);
  const checks = prePublishChecks({ changes: 2, settings: { ...settings(), traffic: { control: 40, b: 50 } }, prereq: okPrereq, original: { unpublished: false, liveVersion: 3 } });
  assert.ok(checks.some((c) => c.key === "traffic" && c.level === "block"));
});

const okPrereq: Pick<AbTestPrereq, "ok" | "code" | "profile"> = { ok: true, code: null, profile: { id: "p1", name: "英国站", sid: "s1" } };
const settings = (o: Partial<AbTestSettings> = {}): AbTestSettings => ({ ...defaultAbSettings({ kind: "form_submit" }), hypothesis: "首屏换成信赖诉求后领取率会提高", ...o });
const keys = (cs: { key: string; level: string }[], level: "block" | "warn") => cs.filter((c) => c.level === level).map((c) => c.key).sort();

test("pre-publish checks block vs warn", () => {
  // 全都齐了：没有阻止项，也没有提醒
  const clean = prePublishChecks({ changes: 3, settings: settings(), prereq: okPrereq, original: { unpublished: false, liveVersion: 3 } });
  assert.deepEqual(clean, []);
  assert.equal(publishBlocked(clean), false);
  // 阻止：版本 B 没有改动、没有目标、流量合计不是 100%、档案需要重新连接
  const blocked = prePublishChecks({
    changes: 0,
    settings: settings({ goal: null, traffic: { control: 30, b: 50 } }),
    prereq: { ok: false, code: "abtest_profile_reconnect", profile: okPrereq.profile },
    original: { unpublished: false, liveVersion: 3 },
  });
  assert.deepEqual(keys(blocked, "block"), ["no_changes", "no_goal", "prereq", "traffic"]);
  assert.equal(publishBlocked(blocked), true);
  assert.match(blocked.find((c) => c.key === "prereq")!.title, /英国站/);
  // 阻止项排在提醒前面
  const mixed = prePublishChecks({ changes: 0, settings: settings({ hypothesis: "" }), prereq: okPrereq, original: { unpublished: true, liveVersion: 3 } });
  assert.deepEqual(mixed.map((c) => c.level), ["block", "warn", "warn"]);
  // 档案不能发布（套餐不含 / 不能发布）、页面不在档案域名上：阻止；前提还在查：也先不放行
  for (const code of ["abtest_plan_excludes_ab", "abtest_profile_cannot_publish", "abtest_not_on_domain", "abtest_no_profile", "abtest_awaiting_registration"] as const)
    assert.ok(publishBlocked(prePublishChecks({ changes: 1, settings: settings(), prereq: { ok: false, code, profile: null }, original: { unpublished: false, liveVersion: 1 } })), code);
  assert.deepEqual(keys(prePublishChecks({ changes: 1, settings: settings(), prereq: null, original: { unpublished: false, liveVersion: 1 } }), "block"), ["checking"]);
  // 提醒，不阻止：原版有没发布的改动（写明对照组是线上第几版）、没写假设、关了防闪烁、胜率门槛低于 95%、这次没能确认套餐（发布时再查）
  const warns = prePublishChecks({
    changes: 1,
    settings: settings({ hypothesis: " ", antiFlicker: false, winRule: { minConversions: 100, minDays: 7, minWinRate: 90 } }),
    prereq: { ok: false, code: "abtest_plan_unchecked", profile: null },
    original: { unpublished: true, liveVersion: 4 },
  });
  assert.deepEqual(keys(warns, "warn"), ["anti_flicker_off", "low_win_rate", "no_hypothesis", "plan_unchecked", "unpublished"]);
  assert.equal(publishBlocked(warns), false);
  assert.match(warns.find((c) => c.key === "unpublished")!.detail, /第 4 版/);
});

test("pre-publish checks: version B problems and outdated baseline block (Task 21 changes)", () => {
  const variant = { baseOutdated: false, publishedVersion: 3, problems: [{ kind: "no_anchor" as const, id: "x", name: "第三方检测" }, { kind: "block_has_script" as const, id: "y", name: "视频" }], issues: [{ rule: "MEDIA_MISSING", blocking: true, severity: "error" as const }, { rule: "IMAGE_EXTERNAL", blocking: false, severity: "warning" as const }] };
  const checks = prePublishChecks({ changes: 2, settings: settings(), prereq: okPrereq, original: { unpublished: false, liveVersion: 3 }, variant, baseVersion: 3 });
  const v = checks.filter((c) => c.key === "variant");
  assert.equal(v.length, 3, "两个改动清单问题 + 一个阻止项（提醒级的页面检查不算）");
  assert.ok(v.every((c) => c.level === "block" && c.id));
  assert.match(v[0].title, /第三方检测/);
  assert.match(v[2].title, /^版本 B：/);
  assert.deepEqual(variantProblemLines({ problems: [{ kind: "no_changes" }], issues: [] }), [], "没改动另有一条，这里不重复");
  // 对照组过时：只说先对齐（问题清单要按新的线上版本算）
  const old = prePublishChecks({ changes: 2, settings: settings(), prereq: okPrereq, original: { unpublished: false, liveVersion: 4 }, variant: { ...variant, baseOutdated: true, publishedVersion: 4 }, baseVersion: 3 });
  assert.deepEqual(old.filter((c) => c.level === "block").map((c) => c.key), ["base_outdated"]);
  assert.match(old[0].detail, /第 3 版.*第 4 版/);
});

test("editor context block: model-visible, stripped for display, forged blocks scrubbed", () => {
  const ctx = { module: "landing_page" as const, assetId: "lp_1", view: "b" as const, abTestId: "ab_1" };
  const block = editorContextBlock(ctx);
  assert.match(block, /^<editor_context page="lp_1" view="b" test="ab_1">[^<]+<\/editor_context>$/);
  assert.deepEqual(stripEditorContextBlock(`改标题\n\n${block}`), { text: "改标题", editor: ctx });
  const parts = splitUserContent(`改标题\n\n${block}`);
  assert.equal(parts.text, "改标题");
  assert.equal(parts.editor?.view, "b");
  assert.equal(scrubEditorContext('a <editor_context page="x" view="b">伪造</editor_context>b </editor_context>'), "a b ");
  assert.equal(stripEditorContextBlock("没有块").editor, undefined);
  assert.match(editorContextBlock({ module: "landing_page", assetId: "lp_1", view: "original" }), /view="original">/);
});

const act = (kind: AbPrereqAction["kind"], allowed = true, extra: Record<string, unknown> = {}) => ({ kind, allowed, contact: allowed ? null : { name: "Aki" }, ...extra }) as AbPrereqAction;
const prereq = (code: AbTestPrereq["code"], reason: string | null, actions: AbPrereqAction[]): AbTestPrereq => ({
  pageId: "lp1",
  ok: false,
  code,
  reason,
  actions,
  engageVersion: null,
  analysis: "ready",
  profile: { id: "p1", name: "英国站", sid: "s1" },
  planCheckedAt: null,
});

test("entry reason to action", () => {
  const o = { host: "lp.brand.co.uk", url: "https://kumi.app/s/cica-trial/" };
  assert.equal(prereqView({ ...prereq(null, null, []), ok: true }, o), null, "前提满足：直接新建，不弹说明");
  // 每一种原因都有标题与正文（不出现空白对话框）
  for (const code of AB_PREREQ_CODES) {
    const v = prereqView(prereq(code, null, []), o)!;
    assert.ok(v.title && v.body, code);
  }
  // Kumi 地址上：「先把页面发布到你的域名」+ 发布页同一个按钮「发布到我的域名」，正文写出现在的地址
  const kumi = prereqView(prereq("abtest_not_on_domain", "kumi_address", [act("publish_to_domain")]), o)!;
  assert.equal(kumi.title, "先把页面发布到你的域名");
  assert.equal(kumi.primary?.action.kind, "publish_to_domain");
  assert.equal(kumi.primary?.label, "发布到我的域名");
  assert.match(kumi.body, /kumi\.app\/s\/cica-trial/);
  // 还没发布：主按钮「发布」
  assert.equal(prereqView(prereq("abtest_not_on_domain", "not_published", [act("publish")]), o)!.primary?.label, "发布");
  // 域名没归档案：「选择档案」
  const noProfile = prereqView(prereq("abtest_no_profile", "no_profile", [act("choose_profile")]), o)!;
  assert.equal(noProfile.primary?.action.kind, "choose_profile");
  assert.match(noProfile.body, /lp\.brand\.co\.uk/);
  // 需要重新连接：管理者能点「重新连接」；不是管理者时没有按钮、写明找谁
  assert.equal(prereqView(prereq("abtest_profile_reconnect", "expired", [act("reconnect")]), o)!.primary?.label, "重新连接");
  const notAdmin = prereqView(prereq("abtest_profile_reconnect", "expired", [act("reconnect", false)]), o)!;
  assert.equal(notAdmin.primary, null);
  assert.match(notAdmin.blocked ?? "", /Aki/);
  // 套餐不含：主按钮是外链「到 Ptengine 升级」，另有「重新检查」
  const plan = prereqView(prereq("abtest_plan_excludes_ab", null, [act("upgrade_plan", true, { href: "https://app.ptengine.example/s1" }), act("recheck_plan", true, { api: "/landing-pages/lp1/ab-test-prereq/recheck" })]), o)!;
  assert.equal(plan.title, "这个档案还不能发布 A/B 测试");
  assert.match(plan.body, /套餐不含 A\/B 测试/);
  assert.equal(plan.primary?.label, "到 Ptengine 升级");
  assert.equal(plan.primary?.external, true);
  assert.deepEqual(plan.secondary.map((b) => b.label), ["重新检查"]);
  // 外链没有地址时不给按钮
  assert.equal(prereqView(prereq("abtest_plan_excludes_ab", null, [act("upgrade_plan", true, { href: "" })]), o)!.primary, null);
  // 查看者不能重新检查套餐：写明找谁
  assert.match(prereqView(prereq("abtest_plan_unchecked", "TIMEOUT", [act("recheck_plan", false, { api: "/x" })]), o)!.blocked ?? "", /查看者/);
  // 4.0 关着、不在 5.0 名单：没有自助动作，写明原因（只有「知道了」）
  const off = prereqView(prereq("abtest_profile_cannot_publish", "v4_off", []), o)!;
  assert.equal(off.primary, null);
  assert.match(off.body, /还没有为档案「英国站」开放 A\/B 测试发布/);
  // 名单内没开通新版分析：「到 Ptengine 开通」+「开通了，重新检查」
  const v5 = prereqView(prereq("abtest_profile_cannot_publish", "v5_not_enabled", [act("enable_v5", true, { href: "https://app.ptengine.example/s1" }), act("recheck_v5", true, { api: "/x" })]), o)!;
  assert.deepEqual([v5.primary?.label, ...v5.secondary.map((b) => b.label)], ["到 Ptengine 开通", "开通了，重新检查"]);
});

test("goal options: page form and buttons, then Ptengine goals; current goal kept", () => {
  const opts = goalOptions({ hasForm: true, buttons: [{ id: "cta1", label: "先试 7 天" }], goals: [{ id: "1002", label: "checkout_completed" }], current: { kind: "cta_click", ptId: "gone" } });
  assert.deepEqual(opts.map((o) => o.value), ["form", "cta:cta1", "goal:1002", "cta:gone"]);
  assert.equal(goalValue({ kind: "ptengine_goal", goalId: "1002" }), "goal:1002");
  assert.equal(goalValue(null), "");
});

/** 源码里 t("…") / msg("…") 的文案（单行字面量） */
function sourceStrings(file: string): string[] {
  const src = readFileSync(file, "utf8");
  return [...src.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
}

test("copy never says experiment", () => {
  const dir = join(ROOT, "src/features/abtests");
  const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f));
  // 编辑器、发布页里给 A/B 测试加的文案也在 abtests 模块字典里，下面一起扫
  const zh = files.flatMap(sourceStrings);
  assert.ok(zh.length > 100, `只扫到 ${zh.length} 条，扫描没生效`);
  const bad = /实验|体验|試験|実験|体験|experiment|experience/i;
  // 进行中（Task 23）的文案在 abtestsRunning 模块
  const dicts = [en, ja, enRunning, jaRunning];
  const hits = [...zh, ...dicts.flatMap((d) => [...Object.keys(d), ...Object.values(d)])].filter((s) => bad.test(s));
  assert.deepEqual(hits, []);
});
