// 发布页「Ptengine 分析」区的纯函数（src/features/landing-pages/publish/ptengineModel.ts；计划 2026-11-22-ptengine-native Task 14）：
// 服务端推导的每一种分析状态 → 标题、状态标签、正文、主按钮（按 allowed 显示）、不能做时该找谁、要不要显示三项小数字；数字格式、默认转化目标、自动刷新节奏。
import test from "node:test";
import assert from "node:assert/strict";
import { ANALYSIS_STATES, type AnalysisAction, type AnalysisActionKind, type AnalysisState, type AnalysisStateKind } from "../shared/landing-pages/block-metrics.ts";
import { analysisCopy, blockReason, connectStep, connectStepLabels, connectTitle, defaultGoal, goalLabel, metricText, refreshDelay, sinceLine } from "../src/features/landing-pages/publish/ptengineModel.ts";

const NOW = Date.parse("2026-11-22T10:00:00Z");
const act = (kind: AnalysisActionKind, allowed = true, extra: Partial<AnalysisAction> = {}): AnalysisAction => ({ kind, allowed, contact: allowed ? null : { name: "Mika" }, ...extra });
const HREF = "https://app.ptengine.example/abc123";

/** 每种状态下服务端给的动作（与 server/landing-pages/block-metrics.ts resolve 一致；allowed 由 can 决定） */
function actionsFor(state: AnalysisStateKind, can: boolean, pending = false): AnalysisAction[] {
  switch (state) {
    case "not_published":
      return [act("publish", can)];
    case "kumi_address":
      return [act("publish_to_domain", can)];
    case "domain_issue":
      return [act("open_domain", can)];
    case "no_profile":
      return [act("choose_profile", can, can ? { api: "/domains/d1" } : {})];
    case "no_access":
      return [act("request_access", false)];
    case "reconnect":
      return [act("reconnect", can)];
    case "awaiting_registration":
      return [act("open_ptengine_settings", true, { href: HREF }), act("recheck_registration", can, { api: "/domains/d1/ptengine/recheck" })];
    case "v5_not_enabled":
      return [act("enable_v5", true, { href: HREF }), act("recheck_v5", true, { api: "/landing-pages/p1/analysis/recheck" })];
    case "blocks_pending":
      return pending ? [] : [act("retry_blocks", can, { api: "/landing-pages/p1/block-config/retry" })];
    case "blocks_waiting_ptengine":
    case "collecting":
      return [];
    case "blocks_conflict":
      return [act("takeover_blocks", can, { api: "/landing-pages/p1/block-config/takeover" }), act("keep_blocks", can, { api: "/landing-pages/p1/block-config/keep" })];
    case "blocks_denied":
    case "blocks_failed":
      return [act("retry_blocks", can, { api: "/landing-pages/p1/block-config/retry" })];
    case "ready":
      return [act("view_data"), act("open_ptengine", true, { href: HREF })];
  }
}
const LEVEL: Record<AnalysisStateKind, AnalysisState["level"]> = {
  not_published: "none",
  kumi_address: "none",
  domain_issue: "none",
  no_profile: "none",
  no_access: "none",
  reconnect: "none",
  awaiting_registration: "none",
  v5_not_enabled: "none",
  blocks_pending: "page",
  blocks_waiting_ptengine: "page",
  blocks_conflict: "page",
  blocks_denied: "page",
  blocks_failed: "page",
  collecting: "blocks",
  ready: "blocks",
};
function stateOf(state: AnalysisStateKind, o: { can?: boolean; pending?: boolean; reason?: string | null } = {}): AnalysisState {
  const can = o.can ?? true;
  return {
    pageId: "p1",
    state,
    level: LEVEL[state],
    reason: o.reason ?? null,
    actions: actionsFor(state, can, o.pending),
    version: state === "not_published" ? null : 3,
    url: state === "not_published" ? null : "https://lp.brand.co.uk/trial/",
    publishedAt: state === "not_published" ? null : NOW - 2 * 86_400_000 - 3600_000,
    draftChanged: false,
    domain: ["not_published", "kumi_address"].includes(state) ? null : { id: "d1", host: "lp.brand.co.uk" },
    profile: ["not_published", "kumi_address", "domain_issue", "no_profile", "no_access"].includes(state) ? null : { id: "prof1", name: "英国站", sid: "abc123" },
    readyAt: state === "collecting" ? NOW + 20 * 60_000 : null,
    pending: !!o.pending,
    blocks: state === "ready" || state === "collecting" ? 7 : null,
  };
}

/** 能做的人：标题、主按钮（第一个）、是否外链、是否显示数字 */
const EXPECT: Record<AnalysisStateKind, { title: string; primary: string | null; external?: boolean; numbers: boolean; pill?: string | null; body: RegExp }> = {
  not_published: { title: "用 Ptengine 分析这个页面", primary: "发布", numbers: false, pill: null, body: /发到你的域名后/ },
  kumi_address: { title: "用 Ptengine 分析这个页面", primary: "发布到我的域名", numbers: false, pill: null, body: /只能采集你自己域名上的页面/ },
  domain_issue: { title: "用 Ptengine 分析这个页面", primary: "处理域名", numbers: false, pill: "域名不可用", body: /lp\.brand\.co\.uk 现在不可用/ },
  no_profile: { title: "用 Ptengine 分析这个页面", primary: "选择档案", numbers: false, pill: null, body: /把 lp\.brand\.co\.uk 归到一个 Ptengine 档案/ },
  no_access: { title: "用 Ptengine 分析这个页面", primary: null, numbers: false, pill: null, body: /你还没有查看权限/ },
  reconnect: { title: "Ptengine 分析", primary: "重新连接", numbers: false, pill: "连接已失效", body: /暂时取不到「英国站」的数据/ },
  awaiting_registration: { title: "用 Ptengine 分析这个页面", primary: "打开 Ptengine 档案设置", external: true, numbers: false, pill: "等待登记", body: /档案「英国站」的设置里加上 lp\.brand\.co\.uk/ },
  v5_not_enabled: { title: "用 Ptengine 分析这个页面", primary: "到 Ptengine 开通", external: true, numbers: false, pill: null, body: /开通 Ptengine 新版分析/ },
  blocks_pending: { title: "Ptengine 分析", primary: "写入区块配置", numbers: true, pill: "区块配置没写", body: /还没写进 Ptengine/ },
  blocks_waiting_ptengine: { title: "Ptengine 分析", primary: null, numbers: true, pill: "页面级数据", body: /先看页面整体的数/ },
  blocks_conflict: { title: "Ptengine 分析", primary: "接管", numbers: true, pill: "需要你决定", body: /不是 Kumi 写的区块配置/ },
  blocks_denied: { title: "Ptengine 分析", primary: "用我的权限写入", numbers: true, pill: "区块配置没写", body: /没有档案「英国站」的编辑权限/ },
  blocks_failed: { title: "Ptengine 分析", primary: "重试", numbers: true, pill: "区块配置没写", body: /量区块位置超时了/ },
  collecting: { title: "Ptengine 分析", primary: null, numbers: false, pill: "已开始采集", body: /通常 30 分钟后有区块数据（约 / },
  ready: { title: "Ptengine 分析", primary: "在编辑器里看区块数据", numbers: true, pill: null, body: /^$/ },
};

test("state to copy and primary action", () => {
  for (const kind of ANALYSIS_STATES) {
    const reason = kind === "blocks_denied" ? "profile_edit" : kind === "blocks_failed" ? "measure_timeout" : null;
    const c = analysisCopy(stateOf(kind, { reason }), { domains: true, now: NOW });
    const e = EXPECT[kind];
    assert.equal(c.title, e.title, kind);
    assert.equal(c.buttons[0]?.label ?? null, e.primary, `${kind} 主按钮`);
    assert.equal(c.buttons[0]?.external ?? false, !!e.external, `${kind} 外链`);
    assert.equal(c.numbers, e.numbers, `${kind} 数字`);
    assert.equal(c.pill?.label ?? null, e.pill ?? null, `${kind} 状态标签`);
    assert.match(c.body, e.body, kind);
    // 能做的人不看到「请某某」，唯一例外是看不到档案（谁都做不了，只能找人共享）
    assert.equal(c.blocked, kind === "no_access" ? "请 Mika 把这个档案共享给你。" : null, `${kind} blocked`);
    assert.ok(!/\{\w+\}/.test(c.body + c.title), `${kind} 没有残留占位符`);
  }
  // 两个动作的状态：第二个是次按钮
  assert.deepEqual(
    analysisCopy(stateOf("awaiting_registration")).buttons.map((b) => b.label),
    ["打开 Ptengine 档案设置", "已在 Ptengine 添加，重新检查"],
  );
  assert.deepEqual(
    analysisCopy(stateOf("v5_not_enabled")).buttons.map((b) => b.label),
    ["到 Ptengine 开通", "开通了，重新检查"],
  );
  assert.deepEqual(
    analysisCopy(stateOf("ready")).buttons.map((b) => [b.label, b.external]),
    [
      ["在编辑器里看区块数据", false],
      ["在 Ptengine 打开", true],
    ],
  );
  assert.deepEqual(analysisCopy(stateOf("blocks_conflict")).buttons.map((b) => b.label), ["接管", "保留"]);
  // 有人保留了：结论来自服务端，只剩「改为接管」，写明谁选的
  const kept = { ...stateOf("blocks_conflict"), kept: { by: "Yui", at: NOW }, actions: [act("takeover_blocks", true, { api: "/x" })] };
  const kc = analysisCopy(kept);
  assert.deepEqual([kc.pill?.label, kc.buttons.map((b) => b.label)], ["已保留原有配置", ["改为接管"]]);
  assert.match(kc.body, /已保留你在 Ptengine 的区块配置（Yui 选的）/);
  // 热图深链开着：就绪的第二个按钮是「打开热图」（服务端换令牌，不是外链）
  const heat = { ...stateOf("ready"), actions: [act("view_data"), act("open_heatmap", true, { api: "/landing-pages/p1/heatmap-link" })] };
  assert.deepEqual(analysisCopy(heat).buttons.map((b) => [b.label, b.external]), [
    ["在编辑器里看区块数据", false],
    ["打开热图", false],
  ]);
  // 就绪：脚注写区块数；正在后台写区块配置时没有按钮、标签「正在准备」
  assert.equal(analysisCopy(stateOf("ready")).blocksNote, "区块配置随每次发布自动更新（7 个区块）。");
  const pend = analysisCopy(stateOf("blocks_pending", { pending: true }));
  assert.deepEqual([pend.buttons.length, pend.pill?.label], [0, "正在准备"]);
});

test("buttons follow allowed, blocked says who to ask", () => {
  const cases: [AnalysisStateKind, string][] = [
    ["not_published", "你没有这个页面的编辑权限，请 Mika 发布。"],
    ["kumi_address", "你没有这个页面的编辑权限，请 Mika 发布。"],
    ["domain_issue", "你看不到这个域名，请域名的所有者 Mika 处理。"],
    ["no_profile", "选择档案需要域名的编辑权限，请 Mika 处理。"],
    ["reconnect", "请档案的管理者 Mika 重新连接。"],
    ["blocks_conflict", "这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请 Mika 处理。"],
    ["blocks_denied", "这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请 Mika 处理。"],
    ["blocks_failed", "这一步要写 Ptengine 档案，需要页面与档案的编辑权限，请 Mika 处理。"],
  ];
  for (const [kind, line] of cases) {
    const c = analysisCopy(stateOf(kind, { can: false }));
    assert.equal(c.buttons.length, 0, kind);
    assert.equal(c.blocked, line, kind);
  }
  // 重新连接：不能做的人正文里不写「重新登录一次就能恢复」
  assert.doesNotMatch(analysisCopy(stateOf("reconnect", { can: false })).body, /重新登录/);
  assert.match(analysisCopy(stateOf("reconnect", { reason: "expired" })).body, /凭证过期了.*重新登录一次 Ptengine 就能恢复/);
  // 等登记：外链谁都能点，重新检查不能做时只留外链并写找谁
  const reg = analysisCopy(stateOf("awaiting_registration", { can: false }));
  assert.deepEqual(reg.buttons.map((b) => b.kind), ["open_ptengine_settings"]);
  assert.equal(reg.blocked, "你看不到这个域名，请域名的所有者 Mika 处理。");
  // 联系人名字取不到
  const noName = stateOf("reconnect", { can: false });
  noName.actions = [{ kind: "reconnect", allowed: false, contact: { name: "" } }];
  assert.equal(analysisCopy(noName).blocked, "请档案的管理者重新连接。");
  // 这个 Kumi 没开通自定义域名：不给「发布到我的域名」，正文说清楚
  const off = analysisCopy(stateOf("kumi_address"), { domains: false });
  assert.deepEqual([off.buttons.length, off.blocked], [0, null]);
  assert.match(off.body, /还没开通自定义域名/);
  // 热图链接是分享：没有页面 edit 时写找谁；用 API Key 时写要登录 Kumi
  const hv = { ...stateOf("ready"), actions: [act("view_data"), act("open_heatmap", false, { api: "/x" })] };
  assert.equal(analysisCopy(hv).blocked, "打开热图会生成一个分享链接，需要页面的编辑权限，请 Mika 打开。");
  const hk = { ...stateOf("ready"), actions: [act("view_data"), { kind: "open_heatmap" as const, allowed: false, api: "/x", contact: { name: "Mika" }, needs: "login" as const }] };
  assert.equal(analysisCopy(hk).blocked, "打开热图需要登录 Kumi。");
  // 保留了、自己不能接管：写「改为接管需要…」
  const kb = { ...stateOf("blocks_conflict"), kept: { by: "Yui", at: NOW }, actions: [act("takeover_blocks", false, { api: "/x" })] };
  assert.equal(analysisCopy(kb).blocked, "改为接管需要页面与档案的编辑权限，请 Mika 处理。");
  assert.match(analysisCopy(kb).body, /在 Ptengine 删掉原来的配置后点「改为接管」/);
  // 外链没有地址时不出按钮
  const noHref = stateOf("ready");
  noHref.actions = [act("view_data"), act("open_ptengine")];
  assert.deepEqual(analysisCopy(noHref).buttons.map((b) => b.kind), ["view_data"]);
});

test("block reasons", () => {
  assert.equal(blockReason("blocks_denied", "no_user", "英国站"), "发布这一版的人已经不在工作空间里");
  assert.equal(blockReason("blocks_denied", "role", "英国站"), "发布这一版的人不是编辑者");
  assert.equal(blockReason("blocks_failed", "measure_crash", "英国站"), "量区块位置时页面没能正常打开");
  assert.equal(blockReason("blocks_failed", "measure_unavailable", "英国站"), "量区块位置的服务暂时不可用");
  assert.equal(blockReason("blocks_failed", "SAVE_REJECTED", "英国站"), "Ptengine 没有接受这份区块配置");
  assert.equal(blockReason("blocks_failed", "reconnect", "英国站"), "档案「英国站」需要重新连接");
  assert.equal(blockReason("blocks_failed", "PTX_SERVICE_ERROR", "英国站"), "写入时出错（PTX_SERVICE_ERROR）");
  assert.equal(blockReason("blocks_failed", null, "英国站"), "写入时出错");
});

test("metric text, since line, default goal, refresh delay", () => {
  const p = { visits: 1500, pv: 2000, visitors: 1284, avgDurationSec: 42, bounceRate: 0.4, exitRate: 0.5, conversionRate: 0.068 };
  assert.equal(metricText(p, "visitors"), "1,284");
  assert.equal(metricText(p, "duration"), "42 秒");
  assert.equal(metricText({ ...p, avgDurationSec: 65 }, "duration"), "1 分 05 秒");
  assert.equal(metricText(p, "conversion"), "6.8%");
  assert.equal(metricText({ ...p, conversionRate: 0.234 }, "conversion"), "23%");
  assert.equal(metricText({ ...p, conversionRate: null }, "conversion"), "—");
  assert.equal(metricText(null, "visitors"), "—");

  assert.equal(sinceLine({ version: 3, publishedAt: NOW - 2.2 * 86_400_000 }, NOW), "第 3 版上线以来（2 天）");
  assert.equal(sinceLine({ version: 3, publishedAt: NOW - 3600_000 }, NOW), "第 3 版上线以来（今天）");
  assert.equal(sinceLine({ version: 3, publishedAt: null }, NOW), "第 3 版上线以来");

  const goals = [
    { id: "11", name: "checkout_completed" },
    { id: "12", name: "kumi_form_submit" },
  ];
  assert.equal(defaultGoal(goals, null), "12", "默认 Kumi 表单提交");
  assert.equal(defaultGoal(goals, "11"), "11", "这页选过的优先");
  assert.equal(defaultGoal(goals, "99"), "12", "选过的不在了退回默认");
  assert.equal(defaultGoal([{ id: "11", name: "checkout_completed" }], null), null, "没有 Kumi 表单提交时让人选");
  assert.equal(goalLabel({ id: "12", name: "kumi_form_submit" }), "Kumi 表单提交");
  assert.equal(goalLabel({ id: "11", name: "checkout_completed" }), "checkout_completed");
  assert.equal(goalLabel({ id: "13", name: "" }), "13");

  assert.equal(refreshDelay(stateOf("blocks_pending", { pending: true }), NOW), 5_000);
  assert.equal(refreshDelay(stateOf("collecting"), NOW), 20 * 60_000 + 1_000);
  assert.equal(refreshDelay({ ...stateOf("collecting"), readyAt: NOW - 5_000 }, NOW), 1_000);
  assert.equal(refreshDelay(stateOf("awaiting_registration"), NOW), 60_000);
  assert.equal(refreshDelay(stateOf("v5_not_enabled"), NOW), 60_000);
  assert.equal(refreshDelay(stateOf("ready"), NOW), null);
  assert.equal(refreshDelay(stateOf("blocks_conflict"), NOW), null);
});

// 「先接上 Ptengine」前提卡（「优化」页签顶部、「数据」页签没接上时）：哪些状态算还差一步、差的是哪一步、标题
test("connectStep：发布到你的域名 → 域名归到档案 → 档案开始采集；接上之后（新版分析、区块配置、采集中、就绪）为 null", () => {
  const expected: Record<AnalysisStateKind, 1 | 2 | 3 | null> = {
    not_published: 1,
    kumi_address: 1,
    domain_issue: 1,
    no_profile: 2,
    no_access: 2,
    awaiting_registration: 3,
    reconnect: 3,
    v5_not_enabled: null,
    blocks_pending: null,
    blocks_waiting_ptengine: null,
    blocks_conflict: null,
    blocks_denied: null,
    blocks_failed: null,
    collecting: null,
    ready: null,
  };
  for (const s of ANALYSIS_STATES) assert.equal(connectStep(s), expected[s], s);
  assert.equal(connectStepLabels().length, 3);
});

test("connectTitle：每个前提状态一句标题，与 A/B 测试前提说明同一套说法", () => {
  assert.equal(connectTitle("not_published"), "先把页面发布到你的域名");
  assert.equal(connectTitle("kumi_address"), "先把页面发布到你的域名");
  assert.equal(connectTitle("domain_issue"), "页面所在的域名现在不可用");
  assert.equal(connectTitle("no_profile"), "域名还没归到 Ptengine 档案");
  assert.equal(connectTitle("no_access"), "域名所属的 Ptengine 档案没有共享给你");
  assert.equal(connectTitle("awaiting_registration"), "等 Ptengine 登记这个域名");
  assert.equal(connectTitle("reconnect"), "档案需要重新连接");
});
