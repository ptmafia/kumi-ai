/**
 * 站内触达界面的纯函数（计划 2026-11-22-ptengine-native Task 30；静态稿 p5-01 / p5-02 / p5-04 / p5-07）。测试 tests/onsite-ui-model.test.ts：
 *   listColumns        资产库专用列（形式与文案、人群、投放在、状态）怎么写；
 *   startPrefill       各处入口打开新建对话框时预选什么；
 *   audiencePickerState 换人群弹层的几种状态（加载 / 本体还没有「人群」类型 / 没有人群 / 读不到最新 / 套餐不含 / 可选）；
 *   rulesProblems      投放页签保存前就地提示的问题（按栏位）。
 * 写成人话的部分复用 shared/onsite/describe.ts（确认卡同一套说法）。
 */
import { locale, t } from "@/lib/i18n";
import { conditionsText, deviceText, frequencyText, pageLines, scheduleText, startText } from "../../../shared/onsite/describe.ts";
import { ONSITE_PLACEMENTS, rulesProblem, type OnsitePageRule, type OnsiteRules } from "../../../shared/onsite/rules.ts";
import type { OnsiteAudience, OnsiteForm, OnsiteStart, OnsiteStatus } from "../../../shared/onsite/schema.ts";
import type { OnsiteAudienceList, OnsiteListItem, OnsitePrereq } from "../../../shared/onsite/api.ts";
import type { OnsiteStats } from "../../../shared/onsite/report.ts";
import type { OnsiteRuleSuggestion } from "../../../shared/onsite/creative.ts";

export type Tone = "ok" | "info" | "warn" | "err" | "neutral";

// ── 资产库专用列 ─────────────────────────────────────────────────────

export const formName = (form: OnsiteForm) => (form === "sticky_bar" ? t("悬浮条") : t("弹窗"));
const host = (u: string) => u.replace(/^https?:\/\//, "").replace(/\/$/, "");

export type ListColumns = {
  form: string;
  title: string;
  /** 第二行：出现时机 · 频次（规则读不出来时写明） */
  when: string;
  audience: { label: string; sub: string | null; kind: OnsiteAudience["source"] };
  target: { label: string; sub: string | null };
  status: { label: string; tone: Tone; title: string | null };
};

const STATUS: Record<OnsiteStatus, () => string> = {
  draft: () => t("onsite-status::草稿"),
  publishing: () => t("onsite-status::发布中"),
  scheduled: () => t("onsite-status::已排期"),
  live: () => t("onsite-status::投放中"),
  updating: () => t("onsite-status::更新投放中"),
  stopped: () => t("onsite-status::已停止"),
};
const STATUS_TONE: Record<OnsiteStatus, Tone> = { draft: "neutral", publishing: "info", scheduled: "info", live: "ok", updating: "info", stopped: "neutral" };

/**
 * 一行的各列：形式与文案（名字 + 出现时机 · 频次）、人群（名字 + 来源）、投放在（页面 / 网址；多个档案时第二行写档案名）、状态（草稿写谁建的；已排期写开始日；
 * 停在某一步 / 在 Ptengine 里被改过盖过状态）。o.me：当前用户（自己建的草稿不写名字）。
 */
export function listColumns(item: OnsiteListItem, o: { multiProfile: boolean; me?: string; /** 草稿写不写谁建的（各处入口的短行不写） */ creator?: boolean }): ListColumns {
  const ui = locale();
  const r = item.rules;
  const when = r ? [startText(ui, r), frequencyText(ui, { frequency: r.frequency, stop: { closed: false, clicked: false, submitted: false } })].join(" · ") : t("投放规则读不出来，打开后重新设置");
  const a = item.audience;
  const audience: ListColumns["audience"] =
    a.source === "all"
      ? { label: t("全部访客"), sub: null, kind: "all" }
      : a.source === "segment"
        ? { label: item.segmentName ?? t("人群已不在"), sub: t("本体人群"), kind: "segment" }
        : a.source === "persona"
          ? { label: t("画像：{name}", { name: a.persona.name }), sub: a.segment ? (item.segmentName ?? t("人群已不在")) : t("还没关联人群"), kind: "persona" }
          : { label: conditionsText(ui, a.conditions), sub: t("条件人群"), kind: "condition" };
  const kumi = item.pages;
  const urls = r ? r.pages.filter((p): p is Extract<OnsitePageRule, { kind: "url" }> => p.kind === "url") : [];
  const u = urls[0];
  const first = kumi.length ? (kumi[0]!.name ?? t("你看不到的页面")) : u ? (u.match === "equals" ? host(u.value) : u.match === "starts_with" ? t("{prefix} 开头的页面", { prefix: host(u.value) }) : pageLines(ui, { pages: [u], exclude: [] }, {})[0]!) : item.siteUrl ? host(item.siteUrl) : "—";
  const n = kumi.length || urls.length;
  const target = { label: n > 1 ? t("{first} 等 {n} 个", { first, n }) : first, sub: o.multiProfile ? (item.profile.name ?? t("你看不到的档案")) : null };

  let status: ListColumns["status"] = { label: STATUS[item.status](), tone: STATUS_TONE[item.status], title: null };
  if (item.status === "draft") status = { ...status, label: o.creator !== false && item.createdBy.id !== o.me && item.createdBy.name ? t("草稿 · {name}", { name: item.createdBy.name }) : STATUS.draft() };
  if (item.status === "scheduled" && r?.schedule.start) status = { ...status, label: t("已排期 · {date}", { date: r.schedule.start.slice(5, 10) }) };
  if (r?.ab.enabled && (item.status === "live" || item.status === "scheduled")) status = { ...status, label: `${status.label} · A/B` };
  if (item.status === "stopped" && item.error) status = { ...status, title: item.error.message };
  if (item.drift) status = { label: t("在 Ptengine 里被改过"), tone: "warn", title: null };
  if (item.progress?.running) status = { label: item.progress.action === "stop" ? t("正在停止…") : item.progress.action === "publish" ? t("发布中…") : t("更新投放中…"), tone: "info", title: null };
  else if (item.progress?.failed) status = { label: t("停在了某一步"), tone: "err", title: item.error?.message ?? null };
  return { form: formName(item.form), title: item.name, when, audience, target, status };
}

/**
 * 近 7 天那一格（曝光 · 点击率 · 表单提交）：stat = GET /onsite-messages/stats 的一项（undefined 还在取）；error = 这次没取到。
 * 还没投放过写「—」；投放了但本体里还没有日成绩（每天同步一次）时曝光与点击率写「—」，提交照常（来自 Kumi 答卷）。
 */
export function metricCell(item: Pick<OnsiteListItem, "publishedAt" | "status">, stat: OnsiteStats | undefined, error?: string | null): { text: string; title: string | null; loading: boolean } {
  if (item.publishedAt == null && (item.status === "draft" || item.status === "publishing")) return { text: t("还没投放"), title: t("还没投放过，投放后才有曝光与点击"), loading: false };
  if (error) return { text: t("暂时取不到"), title: t("这次没取到：{reason}", { reason: error }), loading: false };
  if (!stat) return { text: "", title: null, loading: true };
  const pct = stat.clickRate === null ? "—" : `${(stat.clickRate * 100).toFixed(stat.clickRate < 0.1 ? 1 : 0)}%`;
  const views = stat.views === null ? "—" : stat.views.toLocaleString();
  if (stat.views === null && !stat.submits) return { text: t("等首次同步"), title: t("还没有曝光数据：数字定时从 Ptengine 同步，投放后稍等就有"), loading: false };
  return { text: `${views} · ${pct} · ${stat.submits.toLocaleString()}`, title: stat.views === null ? t("曝光与点击每天同步一次，还没有同步到；表单提交按 Kumi 收到的答卷") : t("曝光人数 · 点击率 · 表单提交"), loading: false };
}

/** 状态筛选（资产库专用列） */
export const ONSITE_STATUS_FILTERS: { value: "all" | "live" | "scheduled" | "draft" | "stopped" | "busy"; label: () => string }[] = [
  { value: "all", label: () => t("状态：全部") },
  { value: "live", label: () => t("onsite-status::投放中") },
  { value: "scheduled", label: () => t("onsite-status::已排期") },
  { value: "draft", label: () => t("onsite-status::草稿") },
  { value: "stopped", label: () => t("onsite-status::已停止") },
  { value: "busy", label: () => t("发布 / 更新中") },
];
const BUSY: OnsiteStatus[] = ["publishing", "updating"];
/** 列表筛选（档案、状态、搜索词：名字、人群、页面） */
export function filterItems(items: OnsiteListItem[], f: { profile: string; status: string; q: string }): OnsiteListItem[] {
  const q = f.q.trim().toLowerCase();
  return items.filter((i) => {
    if (f.profile !== "all" && i.profile.id !== f.profile) return false;
    if (f.status !== "all" && !(f.status === "busy" ? BUSY.includes(i.status) : i.status === f.status)) return false;
    if (!q) return true;
    const hay = [i.name, i.segmentName, i.audience.source === "persona" ? i.audience.persona.name : null, ...i.pages.map((p) => p.name), i.siteUrl, ...(i.rules?.pages.flatMap((p) => (p.kind === "url" ? [p.value] : [])) ?? [])];
    return hay.some((h) => !!h && h.toLowerCase().includes(q));
  });
}

/** 档案详情一行计数：投放中（含已排期、发布 / 更新中）· 草稿 · 已停止 */
export function countByState(items: Pick<OnsiteListItem, "status">[]): { live: number; draft: number; stopped: number } {
  return {
    live: items.filter((i) => i.status !== "draft" && i.status !== "stopped").length,
    draft: items.filter((i) => i.status === "draft").length,
    stopped: items.filter((i) => i.status === "stopped").length,
  };
}

// ── 新建对话框：各处入口预选 ───────────────────────────────────────────

/** 从哪里打开（就地入口）：资产库 / 本体人群对象 / 企划画像卡（一个或全部）/ 落地页发布页 / 档案详情 /「今天」方案卡 */
export type OnsiteTouchpoint =
  | { from: "library"; /** 空状态的三个起点：直接选好起点 */ start?: OnsiteStart }
  | { from: "segment"; segment: { oid: string; name: string; profileId?: string | null }; /** 这群人最近一条站内触达投的页面（预选；没有就不选） */ pageId?: string | null }
  | { from: "persona"; planId: string; persona: string }
  | { from: "personas"; planId: string; personas: string[] }
  | { from: "page"; pageId: string }
  | { from: "profile"; profileId: string }
  | { from: "proposal"; brief: string; segment?: { oid: string; name: string; profileId?: string | null }; pageId?: string };

export type DialogTarget = { kind: "page"; pageId: string | null } | { kind: "url"; url: string };
export type NewOnsiteInit = {
  start: OnsiteStart;
  brief: string;
  segment: { oid: string; name: string } | null;
  persona: { planId: string; name: string } | null;
  /** 批量（给所有画像）：要建的画像 */
  personas: { planId: string; names: string[] } | null;
  target: DialogTarget;
  /** 预选的档案（本体人群、档案详情带过来；投到哪推出别的档案时以推出的为准） */
  profileId: string | null;
  /** 打开时光标停在哪（预选好了人群 / 画像的，停在输入框补一句） */
  focus: "brief" | "start";
};

/** 入口 → 对话框打开时的样子（静态稿 p5-02「从就地入口打开（预填）」） */
export function startPrefill(tp: OnsiteTouchpoint): NewOnsiteInit {
  const base: NewOnsiteInit = { start: "segment", brief: "", segment: null, persona: null, personas: null, target: { kind: "page", pageId: null }, profileId: null, focus: "start" };
  switch (tp.from) {
    case "library":
      return tp.start ? { ...base, start: tp.start, focus: tp.start === "sentence" ? "brief" : "start" } : base;
    case "segment":
      return { ...base, start: "segment", segment: { oid: tp.segment.oid, name: tp.segment.name }, profileId: tp.segment.profileId ?? null, target: { kind: "page", pageId: tp.pageId ?? null }, focus: "brief" };
    case "persona":
      return { ...base, start: "persona", persona: { planId: tp.planId, name: tp.persona }, focus: "brief" };
    case "personas":
      return { ...base, start: "persona", personas: { planId: tp.planId, names: [...new Set(tp.personas)] }, focus: "brief" };
    case "page":
      return { ...base, target: { kind: "page", pageId: tp.pageId } };
    case "profile":
      return { ...base, profileId: tp.profileId };
    case "proposal":
      return { ...base, start: tp.segment ? "segment" : "sentence", brief: tp.brief, segment: tp.segment ? { oid: tp.segment.oid, name: tp.segment.name } : null, profileId: tp.segment?.profileId ?? null, target: { kind: "page", pageId: tp.pageId ?? null }, focus: "brief" };
  }
}

/** 「生成草稿」能不能点、不能点时差什么（按钮旁一句） */
export function generateBlocker(s: { start: OnsiteStart; brief: string; segment: unknown; persona: unknown; personas: { names: string[] } | null; target: DialogTarget; needProfile: boolean; profileId: string | null; hidden: boolean }): string | null {
  if (s.start === "segment" && !s.segment) return t("选一个人群");
  if (s.start === "persona" && !s.persona && !(s.personas && s.personas.names.length)) return t("选一个画像");
  if (s.start === "sentence" && !s.brief.trim()) return t("写一句想对谁、在什么时候、说什么");
  if (s.target.kind === "page" && !s.target.pageId) return t("选一个落地页");
  if (s.target.kind === "url" && !/^https?:\/\/[^\s/?#]+/i.test(s.target.url.trim())) return t("填客户站的页面网址（https:// 开头）");
  if (s.hidden) return t("这个页面属于一个你看不到的档案");
  if (s.needProfile && !s.profileId) return t("选这条投在哪个档案上");
  return null;
}

// ── 换人群 ──────────────────────────────────────────────────────────

export type AudienceTab = "segment" | "persona" | "condition" | "all";
export type AudiencePickerState = {
  /** 本体人群页签的样子 */
  segments: "loading" | "error" | "pending" | "empty" | "ready";
  /** 读不到 Ptengine 最新分群（列表是本体里已有的）：写一句 */
  stale: boolean;
  /** 套餐不含按人群投放：除了「全部访客」都不能选，写明并给升级 */
  excluded: boolean;
  /** 打开时停在哪个页签 */
  tab: AudienceTab;
  /** 各页签能不能用 */
  enabled: Record<AudienceTab, boolean>;
};

/** list：GET /onsite-messages/audiences 的结果（null 还在取，"error" 取失败）；planAudience：套餐含不含按人群投放（null 没读到，不拦） */
export function audiencePickerState(current: OnsiteAudience, list: OnsiteAudienceList | null | "error", planAudience: boolean | null): AudiencePickerState {
  const excluded = planAudience === false;
  const segments: AudiencePickerState["segments"] = list === null ? "loading" : list === "error" ? "error" : list.ontology === "pending" ? "pending" : list.items.length ? "ready" : "empty";
  const tab: AudienceTab = excluded ? "all" : current.source === "persona" ? "persona" : current.source === "condition" ? "condition" : current.source === "all" ? "segment" : "segment";
  return { segments, stale: !!list && list !== "error" && !!list.stale, excluded, tab, enabled: { segment: !excluded, persona: !excluded, condition: !excluded, all: true } };
}

// ── 投放页签 ────────────────────────────────────────────────────────

export type RulesField = "pages" | "exclude" | "start" | "schedule" | "placement" | "goal" | "ab";
export type RulesIssue = { field: RulesField; index?: number; message: string };

const RULE_CODE_FIELD: Record<string, RulesField> = {
  onsite_rules_mixed_pages: "pages",
  onsite_rules_exclude_kumi: "exclude",
  onsite_rules_page_event_site: "start",
  onsite_rules_duplicate_page: "pages",
  onsite_rules_bad_url: "pages",
  onsite_rules_placement: "placement",
  onsite_rules_bad_time: "schedule",
  onsite_rules_end_before_start: "schedule",
  onsite_rules_ab_traffic: "ab",
};

/**
 * 保存前就地提示（按栏位；没有问题空数组）：每条页面地址、排除、出现时机的数字范围与页面事件要选好的东西、排期（结束晚于开始、结束不在过去）、
 * 再加一遍共享的 rulesProblem（与服务端同一份约束）。nowLocal：档案时区的当地时间 YYYY-MM-DDTHH:mm（判断结束时间已过）。
 */
export function rulesProblems(r: OnsiteRules, form: OnsiteForm, o: { nowLocal?: string } = {}): RulesIssue[] {
  const out: RulesIssue[] = [];
  if (!r.pages.length) out.push({ field: "pages", message: t("至少要投到一个页面") });
  r.pages.forEach((p, i) => {
    if (p.kind !== "url") return;
    const v = p.value.trim();
    if (!v) out.push({ field: "pages", index: i, message: t("填一个地址") });
    else if (p.match !== "contains" && !/^https?:\/\/[^\s/?#]+/i.test(v)) out.push({ field: "pages", index: i, message: t("「等于」和「开头是」要填完整地址（https:// 开头）") });
  });
  r.exclude.forEach((e, i) => !e.trim() && out.push({ field: "exclude", index: i, message: t("填一段地址里会出现的文字，或者删掉这一条") }));
  const s = r.start;
  if (s.kind === "delay" && !(Number.isInteger(s.seconds) && s.seconds >= 0 && s.seconds <= 3600)) out.push({ field: "start", message: t("秒数在 0–3600 之间") });
  if ((s.kind === "idle" && !(Number.isInteger(s.seconds) && s.seconds >= 1 && s.seconds <= 3600)) || (s.kind === "exit_intent" && !(Number.isInteger(s.mobileSeconds) && s.mobileSeconds >= 1 && s.mobileSeconds <= 3600)))
    out.push({ field: "start", message: t("秒数在 1–3600 之间") });
  if (s.kind === "scroll" && !(s.percent >= 10 && s.percent <= 100 && s.percent % 10 === 0)) out.push({ field: "start", message: t("滚动比例按 10% 一档，10%–100%") });
  if (s.kind === "page_event") {
    const e = s.event;
    if (e.type === "block_idle" && !e.blockId) out.push({ field: "start", message: t("选一块页面区块") });
    if (e.type === "click" && !e.elementId) out.push({ field: "start", message: t("选一个按钮") });
    if ((e.type === "block_idle" || e.type === "form_idle") && !(Number.isInteger(e.seconds) && e.seconds >= 1 && e.seconds <= 600)) out.push({ field: "start", message: t("秒数在 1–600 之间") });
  }
  if (r.schedule.end && o.nowLocal && r.schedule.end <= o.nowLocal) out.push({ field: "schedule", message: t("结束时间已经过了") });
  if (!ONSITE_PLACEMENTS[form].includes(r.placement)) out.push({ field: "placement", message: t("位置和形式对不上") });
  if (!out.length) {
    const p = rulesProblem(r, form);
    if (p) out.push({ field: RULE_CODE_FIELD[p.code] ?? "pages", message: RULE_PROBLEM_TEXT[p.code]?.() ?? p.code });
  }
  return out;
}

const RULE_PROBLEM_TEXT: Record<string, () => string> = {
  onsite_rules_mixed_pages: () => t("一条站内触达只投一种页面：全是 Kumi 落地页，或全是客户站地址"),
  onsite_rules_exclude_kumi: () => t("Kumi 落地页按页面投放，不用排除"),
  onsite_rules_page_event_site: () => t("「页面里发生某件事」只能用在 Kumi 落地页上"),
  onsite_rules_duplicate_page: () => t("有重复的页面"),
  onsite_rules_bad_url: () => t("「等于」和「开头是」要填完整地址（https:// 开头）"),
  onsite_rules_placement: () => t("位置和形式对不上"),
  onsite_rules_bad_time: () => t("时间不对"),
  onsite_rules_end_before_start: () => t("结束时间要晚于开始时间"),
  onsite_rules_ab_traffic: () => t("A/B 测试两边的流量加起来要是 100%"),
};

/** AI 的规则建议和现在的规则哪几项不一样（「采用建议」只在有不同时给） */
export function suggestionDiff(r: OnsiteRules, s: OnsiteRuleSuggestion | null): ("start" | "frequency" | "device" | "placement")[] {
  if (!s) return [];
  const out: ("start" | "frequency" | "device" | "placement")[] = [];
  if (JSON.stringify(r.start) !== JSON.stringify(s.start)) out.push("start");
  if (r.frequency !== s.frequency) out.push("frequency");
  if (r.device !== s.device) out.push("device");
  if (r.placement !== s.placement) out.push("placement");
  return out;
}

/** 采用建议：建议里的出现时机、频次、设备、位置合进规则（页面事件之外；位置与形式对不上的不采用） */
export function adoptSuggestion(r: OnsiteRules, s: OnsiteRuleSuggestion, form: OnsiteForm): OnsiteRules {
  return { ...r, start: s.start, frequency: s.frequency, device: s.device, placement: ONSITE_PLACEMENTS[form].includes(s.placement) ? s.placement : r.placement };
}

/** 投放中改了哪几处（还没投出去的改动；更新投放卡上会逐条列） */
export function pendingChanges(saved: { audience: OnsiteAudience; rules: OnsiteRules }, local: { audience: OnsiteAudience; rules: OnsiteRules }): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(saved.audience, local.audience)) out.push(t("onsite-col::人群"));
  if (!same([saved.rules.pages, saved.rules.exclude], [local.rules.pages, local.rules.exclude])) out.push(t("页面"));
  if (!same(saved.rules.start, local.rules.start)) out.push(t("出现时机"));
  if (!same([saved.rules.frequency, saved.rules.stop], [local.rules.frequency, local.rules.stop])) out.push(t("频次与收起"));
  if (!same(saved.rules.schedule, local.rules.schedule)) out.push(t("排期"));
  if (saved.rules.device !== local.rules.device) out.push(t("设备"));
  if (saved.rules.placement !== local.rules.placement) out.push(t("位置"));
  if (!same(saved.rules.goal, local.rules.goal)) out.push(t("目标"));
  if (!same(saved.rules.ab, local.rules.ab)) out.push(t("A/B 测试"));
  return out;
}

/** 「这条会这样投放」一句话：人群、页面、出现时机、频次、设备、排期 */
export function deliverySentence(r: OnsiteRules, o: { audience: string; pages: string[]; timeZone: string | null }): string {
  const ui = locale();
  const pages = o.pages.length > 1 ? t("「{first}」等 {n} 个页面", { first: o.pages[0]!, n: o.pages.length }) : o.pages[0] ? t("「{name}」", { name: o.pages[0] }) : "—";
  return t("对「{audience}」，在{pages}{start}出现；{frequency}；{device}；{schedule}。", {
    audience: o.audience,
    pages,
    start: startText(ui, r),
    frequency: frequencyText(ui, r),
    device: deviceText(ui, r.device),
    schedule: scheduleText(ui, r, o.timeZone ?? "UTC"),
  });
}

/** 前提检查没过：卡在哪一类（投放页签顶上一条说明） */
export function prereqTone(p: OnsitePrereq | null): Tone | null {
  if (!p || p.ok) return null;
  return p.code === "onsite_plan_unchecked" || p.code === "onsite_site_unchecked" || p.code === "onsite_awaiting_registration" ? "info" : p.code === "onsite_sticky_slot_taken" ? "err" : "warn";
}
