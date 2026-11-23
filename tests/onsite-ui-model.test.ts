// 站内触达界面的纯函数（src/features/onsite/model.ts；计划 2026-11-22-ptengine-native Task 30，设计 §9.4、§9.5、§9.7、§9.8，静态稿 p5-01 / p5-02 / p5-04）：
// 资产库专用列、各处入口预选、换人群弹层的状态、投放页签就地提示。
import test from "node:test";
import assert from "node:assert/strict";
import { adoptSuggestion, audiencePickerState, countByState, filterItems, generateBlocker, listColumns, metricCell, pendingChanges, rulesProblems, startPrefill, suggestionDiff } from "../src/features/onsite/model.ts";
import { defaultAb, defaultRules, type OnsiteRules } from "../shared/onsite/rules.ts";
import type { OnsiteAudienceList, OnsiteListItem } from "../shared/onsite/api.ts";

const page = (id: string, name: string | null, url: string | null = null) => ({ id, name, url });
function row(over: Partial<OnsiteListItem> = {}): OnsiteListItem {
  return {
    id: "om1",
    name: "试用装只剩 300 份",
    form: "popup",
    status: "live",
    permission: "edit",
    rules: { ...defaultRules("popup", [{ kind: "kumi_page", pageId: "p1" }]), start: { kind: "exit_intent", mobileSeconds: 15 }, device: "pc" },
    audience: { source: "segment", segment: { ontologyId: "o1", oid: "s1" } },
    segmentName: "换季敏感 · 回访未领取",
    pages: [page("p1", "CICA 修护精华 · 试用装", "https://lp.brand.co.uk/trial")],
    siteUrl: null,
    profile: { id: "pf1", name: "英国站" },
    createdBy: { id: "u1", name: "Ken" },
    updatedAt: 2,
    publishedAt: 1,
    stoppedAt: null,
    progress: null,
    drift: false,
    error: null,
    ...over,
  };
}

test("list columns from rows", () => {
  const c = listColumns(row(), { multiProfile: true, me: "u2" });
  assert.equal(c.form, "弹窗");
  assert.equal(c.title, "试用装只剩 300 份");
  assert.match(c.when, /想离开时/);
  assert.match(c.when, /每次访问最多 1 次/);
  assert.deepEqual(c.audience, { label: "换季敏感 · 回访未领取", sub: "本体人群", kind: "segment" });
  assert.deepEqual(c.target, { label: "CICA 修护精华 · 试用装", sub: "英国站" });
  assert.deepEqual(c.status, { label: "投放中", tone: "ok", title: null });
  // 只有一个档案：不写档案名
  assert.equal(listColumns(row(), { multiProfile: false }).target.sub, null);
  // 悬浮条、客户站多条地址、条件人群
  const sticky = listColumns(
    row({
      form: "sticky_bar",
      pages: [],
      siteUrl: "https://www.brand.co.uk/",
      rules: { ...defaultRules("sticky_bar", [{ kind: "url", match: "equals", value: "https://www.brand.co.uk/" }, { kind: "url", match: "starts_with", value: "https://www.brand.co.uk/sale" }, { kind: "url", match: "contains", value: "/new" }]) },
      audience: { source: "condition", conditions: [{ field: "visitor", is: "new" }, { field: "utm_source", op: "is", values: ["meta"] }] },
      segmentName: null,
    }),
    { multiProfile: false },
  );
  assert.equal(sticky.form, "悬浮条");
  assert.match(sticky.when, /进入页面立即出现/);
  assert.equal(sticky.audience.kind, "condition");
  assert.equal(sticky.audience.sub, "条件人群");
  assert.match(sticky.audience.label, /新访客/);
  assert.match(sticky.target.label, /等 3 个$/);
  // 画像还没关联人群；别人建的草稿写名字，自己的不写；已排期写开始日；A/B；停在某一步盖过状态；在 Ptengine 里被改过
  const persona = listColumns(row({ status: "draft", audience: { source: "persona", persona: { planId: "pl", name: "春季干燥" }, segment: null }, segmentName: null }), { multiProfile: false, me: "u2" });
  assert.equal(persona.audience.label, "画像：春季干燥");
  assert.equal(persona.audience.sub, "还没关联人群");
  assert.equal(persona.status.label, "草稿 · Ken");
  assert.equal(listColumns(row({ status: "draft" }), { multiProfile: false, me: "u1" }).status.label, "草稿");
  const sched = row({ status: "scheduled" });
  sched.rules = { ...sched.rules!, schedule: { start: "2026-11-27T09:00", end: null } };
  assert.equal(listColumns(sched, { multiProfile: false }).status.label, "已排期 · 11-27");
  const ab = row();
  ab.rules = { ...ab.rules!, ab: defaultAb("holdout") };
  assert.equal(listColumns(ab, { multiProfile: false }).status.label, "投放中 · A/B");
  assert.deepEqual(listColumns(row({ progress: { action: "update", running: false, failed: true }, error: { code: "x", message: "回读不一致" } }), { multiProfile: false }).status, { label: "停在了某一步", tone: "err", title: "回读不一致" });
  assert.equal(listColumns(row({ drift: true }), { multiProfile: false }).status.tone, "warn");
  // 看不到的页面、规则读坏了
  assert.equal(listColumns(row({ pages: [page("p1", null)] }), { multiProfile: false }).target.label, "你看不到的页面");
  assert.match(listColumns(row({ rules: null }), { multiProfile: false }).when, /读不出来/);
  // 近 7 天：还没投放、骨架、等同步、只有提交、有数、取不到
  assert.deepEqual(metricCell({ publishedAt: null, status: "draft" }, undefined), { text: "还没投放", title: "还没投放过，投放后才有曝光与点击", loading: false });
  assert.equal(metricCell({ publishedAt: 1, status: "live" }, undefined).loading, true);
  assert.equal(metricCell({ publishedAt: 1, status: "live" }, { id: "om1", views: null, clickRate: null, submits: 0 }).text, "等首次同步");
  assert.equal(metricCell({ publishedAt: 1, status: "live" }, { id: "om1", views: null, clickRate: null, submits: 3 }).text, "— · — · 3");
  assert.match(metricCell({ publishedAt: 1, status: "live" }, { id: "om1", views: 2410, clickRate: 0.081, submits: 64 }).text, /2,410 · 8.1% · 64/);
  assert.deepEqual([metricCell({ publishedAt: 1, status: "live" }, undefined, "超时").text, metricCell({ publishedAt: 1, status: "live" }, undefined, "超时").title], ["暂时取不到", "这次没取到：超时"]);
  // 筛选与计数
  const items = [row(), row({ id: "om2", status: "draft", profile: { id: "pf2", name: "日本站" } }), row({ id: "om3", status: "publishing" }), row({ id: "om4", status: "stopped" })];
  assert.deepEqual(filterItems(items, { profile: "pf2", status: "all", q: "" }).map((i) => i.id), ["om2"]);
  assert.deepEqual(filterItems(items, { profile: "all", status: "busy", q: "" }).map((i) => i.id), ["om3"]);
  assert.equal(filterItems(items, { profile: "all", status: "all", q: "回访" }).length, 4);
  assert.equal(filterItems(items, { profile: "all", status: "all", q: "lp.brand" }).length, 0);
  assert.deepEqual(countByState(items), { live: 2, draft: 1, stopped: 1 });
});

test("start chips prefill from touchpoints", () => {
  assert.deepEqual(startPrefill({ from: "library" }), { start: "segment", brief: "", segment: null, persona: null, personas: null, target: { kind: "page", pageId: null }, profileId: null, focus: "start" });
  // 资产库空状态的三个起点
  assert.deepEqual([startPrefill({ from: "library", start: "persona" }).start, startPrefill({ from: "library", start: "sentence" }).focus], ["persona", "brief"]);
  // 本体人群对象：起点选好人群、档案跟着人群，光标停在输入框
  const seg = startPrefill({ from: "segment", segment: { oid: "s1", name: "会员", profileId: "pf1" } });
  assert.equal(seg.start, "segment");
  assert.deepEqual(seg.segment, { oid: "s1", name: "会员" });
  assert.equal(seg.profileId, "pf1");
  assert.equal(seg.focus, "brief");
  assert.deepEqual(startPrefill({ from: "segment", segment: { oid: "s1", name: "会员" }, pageId: "lp9" }).target, { kind: "page", pageId: "lp9" });
  // 企划画像卡：一个 / 全部（去重）
  const one = startPrefill({ from: "persona", planId: "pl1", persona: "换季敏感" });
  assert.deepEqual([one.start, one.persona, one.personas], ["persona", { planId: "pl1", name: "换季敏感" }, null]);
  const all = startPrefill({ from: "personas", planId: "pl1", personas: ["换季敏感", "成分党", "换季敏感"] });
  assert.deepEqual(all.personas, { planId: "pl1", names: ["换季敏感", "成分党"] });
  assert.equal(all.persona, null);
  // 落地页发布页：投到哪选好这一页；档案详情：档案预选
  assert.deepEqual(startPrefill({ from: "page", pageId: "lp1" }).target, { kind: "page", pageId: "lp1" });
  assert.equal(startPrefill({ from: "profile", profileId: "pf9" }).profileId, "pf9");
  // 「今天」方案卡：一句话 + 人群 + 页面
  const prop = startPrefill({ from: "proposal", brief: "离开时提醒试用装只剩 300 份", segment: { oid: "s1", name: "换季敏感", profileId: "pf1" }, pageId: "lp1" });
  assert.deepEqual([prop.start, prop.brief, prop.target, prop.profileId], ["segment", "离开时提醒试用装只剩 300 份", { kind: "page", pageId: "lp1" }, "pf1"]);
  assert.equal(startPrefill({ from: "proposal", brief: "给新访客免运费" }).start, "sentence");
  // 生成按钮缺什么
  const base = { brief: "", segment: null, persona: null, personas: null, target: { kind: "page" as const, pageId: "lp1" }, needProfile: false, profileId: null, hidden: false };
  assert.equal(generateBlocker({ ...base, start: "segment" }), "选一个人群");
  assert.equal(generateBlocker({ ...base, start: "persona", personas: { names: ["a"] } }), null);
  assert.equal(generateBlocker({ ...base, start: "sentence", brief: "  " }), "写一句想对谁、在什么时候、说什么");
  assert.equal(generateBlocker({ ...base, start: "sentence", brief: "x", target: { kind: "url", url: "brand.co.uk" } }), "填客户站的页面网址（https:// 开头）");
  assert.equal(generateBlocker({ ...base, start: "sentence", brief: "x", needProfile: true }), "选这条投在哪个档案上");
  assert.equal(generateBlocker({ ...base, start: "sentence", brief: "x", hidden: true }), "这个页面属于一个你看不到的档案");
  assert.equal(generateBlocker({ ...base, start: "segment", segment: {} }), null);
});

test("audience picker states", () => {
  const list = (o: Partial<OnsiteAudienceList> = {}): OnsiteAudienceList => ({ profile: { id: "pf1", name: "英国站", sid: "s" }, ontology: "ready", items: [{ ref: { ontologyId: "o", oid: "s1" }, name: "会员", rule: null, segmentId: "g1" }], stale: null, ...o });
  const all = { source: "all" } as const;
  assert.equal(audiencePickerState(all, null, null).segments, "loading");
  assert.equal(audiencePickerState(all, "error", null).segments, "error");
  assert.equal(audiencePickerState(all, list({ ontology: "pending", items: [] }), null).segments, "pending");
  assert.equal(audiencePickerState(all, list({ items: [] }), null).segments, "empty");
  const ready = audiencePickerState(all, list({ stale: "ptengine_reconnect" }), true);
  assert.deepEqual([ready.segments, ready.stale, ready.excluded, ready.tab], ["ready", true, false, "segment"]);
  assert.deepEqual(ready.enabled, { segment: true, persona: true, condition: true, all: true });
  // 套餐不含按人群投放：只能选全部访客，打开就停在那一页
  const ex = audiencePickerState({ source: "segment", segment: { ontologyId: "o", oid: "s1" } }, list(), false);
  assert.deepEqual([ex.excluded, ex.tab], [true, "all"]);
  assert.deepEqual(ex.enabled, { segment: false, persona: false, condition: false, all: true });
  // 打开时停在现在的人群来源那一页；套餐没读到不拦
  assert.equal(audiencePickerState({ source: "persona", persona: { planId: "p", name: "x" }, segment: null }, list(), null).tab, "persona");
  assert.equal(audiencePickerState({ source: "condition", conditions: [{ field: "visitor", is: "new" }] }, list(), null).tab, "condition");
});

test("rules panel validation", () => {
  const kumi = defaultRules("popup", [{ kind: "kumi_page", pageId: "p1" }]);
  assert.deepEqual(rulesProblems(kumi, "popup"), []);
  // 客户站地址：等于 / 开头是要完整地址，包含随意；空的要填
  const site: OnsiteRules = { ...defaultRules("sticky_bar", [{ kind: "url", match: "equals", value: "brand.co.uk" }, { kind: "url", match: "contains", value: "" }]), exclude: [" "] };
  const issues = rulesProblems(site, "sticky_bar");
  assert.deepEqual(issues.map((i) => [i.field, i.index]), [["pages", 0], ["pages", 1], ["exclude", 0]]);
  // 出现时机：数字范围、滚动 10% 一档、页面事件要选好区块 / 按钮
  assert.equal(rulesProblems({ ...kumi, start: { kind: "delay", seconds: 4000 } }, "popup")[0]!.field, "start");
  assert.equal(rulesProblems({ ...kumi, start: { kind: "scroll", percent: 55 } }, "popup")[0]!.message, "滚动比例按 10% 一档，10%–100%");
  assert.equal(rulesProblems({ ...kumi, start: { kind: "page_event", event: { type: "block_idle", blockId: "", seconds: 10 } } }, "popup")[0]!.message, "选一块页面区块");
  assert.equal(rulesProblems({ ...kumi, start: { kind: "page_event", event: { type: "click", elementId: "" } } }, "popup")[0]!.message, "选一个按钮");
  // 排期：结束早于开始、结束已过
  assert.equal(rulesProblems({ ...kumi, schedule: { start: "2026-12-02T10:00", end: "2026-12-01T10:00" } }, "popup")[0]!.message, "结束时间要晚于开始时间");
  assert.equal(rulesProblems({ ...kumi, schedule: { start: null, end: "2026-11-01T10:00" } }, "popup", { nowLocal: "2026-11-23T10:00" })[0]!.message, "结束时间已经过了");
  // 共享约束：页面事件只给 Kumi 页、混投、位置与形式
  const siteOk = defaultRules("popup", [{ kind: "url", match: "equals", value: "https://www.brand.co.uk/" }]);
  assert.equal(rulesProblems({ ...siteOk, start: { kind: "page_event", event: { type: "form_idle", seconds: 20 } } }, "popup")[0]!.message, "「页面里发生某件事」只能用在 Kumi 落地页上");
  assert.equal(rulesProblems({ ...kumi, pages: [...kumi.pages, ...siteOk.pages] }, "popup")[0]!.field, "pages");
  assert.equal(rulesProblems({ ...kumi, placement: "top" }, "popup")[0]!.field, "placement");
  // 采用 AI 建议：出现时机、频次、设备、位置合进来；对不上形式的位置不采用
  const s = { start: { kind: "exit_intent" as const, mobileSeconds: 15 }, frequency: "per_visitor" as const, device: "mobile" as const, placement: "bottom_right" as const };
  assert.deepEqual(suggestionDiff(kumi, s), ["start", "frequency", "device", "placement"]);
  const adopted = adoptSuggestion(kumi, s, "popup");
  assert.deepEqual(suggestionDiff(adopted, s), []);
  assert.equal(adoptSuggestion(defaultRules("sticky_bar", kumi.pages), s, "sticky_bar").placement, "top");
  // 投放中还没投出去的改动
  const saved = { audience: { source: "all" } as const, rules: kumi };
  assert.deepEqual(pendingChanges(saved, saved), []);
  assert.deepEqual(pendingChanges(saved, { audience: { source: "condition", conditions: [{ field: "visitor", is: "new" }] }, rules: { ...kumi, device: "pc", schedule: { start: null, end: "2026-12-01T00:00" } } }), ["人群", "排期", "设备"]);
});

test("basis keeps the settings from before the AI suggestion was applied", async () => {
  const { encodeCreative, decodeCreative } = await import("../shared/onsite/creative.ts");
  const rules = { start: { kind: "exit_intent", mobileSeconds: 15 }, frequency: "per_visitor", device: "all", placement: "center" } as const;
  const prev = { start: { kind: "delay", seconds: 5 }, frequency: "per_visit", device: "all" } as const;
  const doc = { source: "<div></div>", envelope: {} as never, basis: { line: "x", evidence: [], rules, at: 1, prev }, backdrop: null };
  assert.deepEqual(decodeCreative(encodeCreative(doc as never), "popup")?.basis?.prev, prev);
  const bad = { ...doc, basis: { ...doc.basis, prev: { start: { kind: "nope" }, frequency: "per_visit", device: "all" } } };
  assert.equal(decodeCreative(encodeCreative(bad as never), "popup")?.basis?.prev, undefined);
});
