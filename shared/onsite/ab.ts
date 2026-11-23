/**
 * 站内触达的可选 A/B（计划 docs/superpowers/plans/2026-11-22-ptengine-native.md Task 32；设计 §9.12）——前后端共用的契约与纯函数。
 * 复用第 3 期：流量与判胜条件的 schema（shared/abtests/schema.ts）、判胜（shared/abtests/winrule.ts judgeAbTest，CP-12 严格口径）、进行中面板（src/features/abtests/AbResultPanel.tsx）、
 * 判出胜者只提醒一次（本体模板规则 + 条件写 abWonAt）、结论回流（onsite_messages.learnings → find_context 的 onsite.conclusion）。
 *
 * 两种（rules.ab.kind）：
 *   holdout  显示 vs 不显示：对照组不显示（Ptengine 对照组，SDK 照样记「本该看到」的曝光），测这条站内触达到底有没有用——对照组 = 「不显示」、版本 B = 「显示」；
 *   creative 两版创意：版本 B 是同一条的创意修订（创意文档的 variant）——对照组 = 原版、版本 B = 版本 B。
 * 收尾（与落地页不同：站内触达本来就是持续投放）：
 *   「保留胜出版本继续投放」= 停测（关 A/B、只留胜者，记录继续投放；Ptengine 老前端「关闭 A/B 测试」同一个写法，server/integrations/ptengine/engage/onsite.ts）；
 *   「不显示」胜出 → 建议停止这条触达（对照组不能被留下）；结论进本体（每版曝光不到 100 人、样本不够时不记）。
 * 判胜按 Ptengine 记录上绑的转化目标（rules.goal 是档案的转化目标，或页面上的 Kumi 表单映射成的 kumi_form_submit 目标）：
 * 弹窗里嵌的 Kumi 表单提交进不了 Ptengine、对照组也没有弹窗可点——做 A/B 要先选一个页面上的目标。
 *
 *   GET  /api/onsite-messages/:id/ab-report[?refresh=1]   → OnsiteAbReport（对这条 view；数要对档案也有 view）
 *   GET  /api/onsite-messages/:id/ab-end-plan?keep=control|b → OnsitePlan（action end_ab；结束 A/B 的确认卡，编辑者以上 + edit + 档案 edit）
 *   POST /api/onsite-messages/:id/ab-end { keep, fingerprint } → OnsiteView（确认后后台做：留下胜出的版本继续投放、记结论）
 */
import { msg, translate, type Locale } from "../i18n/index.ts";
import type { AbJudgement, AbVariantKey } from "../abtests/winrule.ts";
import type { AbTraffic, AbWinRule } from "../abtests/schema.ts";
import type { OnsiteAb, OnsiteAbKind } from "./rules.ts";

export const ONSITE_AB_KIND_LABEL: Record<OnsiteAbKind, string> = { holdout: msg("onsite-ab::显示 vs 不显示"), creative: msg("onsite-ab::两版创意") };
export const ONSITE_AB_KIND_DESC: Record<OnsiteAbKind, string> = {
  holdout: msg("onsite-ab::一部分访客不显示（对照组），比一比显示它的人是不是更容易完成目标：测这条站内触达到底有没有用。"),
  creative: msg("onsite-ab::版本 B 是同一条的另一版文案或图片，两版各给一部分访客，看哪一版更容易让人完成目标。"),
};
/** 两个版本的叫法（对照组 / 版本 B；与 shared/abtests/winrule.ts 的 control / b 对应） */
export const ONSITE_AB_VARIANT_LABEL: Record<OnsiteAbKind, Record<AbVariantKey, string>> = {
  holdout: { control: msg("onsite-ab::不显示"), b: msg("onsite-ab::显示") },
  creative: { control: msg("onsite-ab::原版"), b: msg("onsite-ab::版本 B") },
};

/** 卡上、更新投放「改了什么」里的一行：A/B 测试的设置 */
export function abText(ui: Locale, ab: OnsiteAb | null | undefined): string {
  if (!ab || !ab.enabled) return translate(ui, msg("onsite-ab::不做 A/B 测试"));
  const n = ONSITE_AB_VARIANT_LABEL[ab.kind];
  return translate(ui, msg("onsite-ab::{kind}：{control} {c}% · {b} {bp}%；胜率 ≥ {rate}%、至少 {days} 天、每版至少 {conv} 个达成"), {
    kind: translate(ui, ONSITE_AB_KIND_LABEL[ab.kind]),
    control: translate(ui, n.control),
    c: ab.traffic.control,
    b: translate(ui, n.b),
    bp: ab.traffic.b,
    rate: ab.winRule.minWinRate,
    days: ab.winRule.minDays,
    conv: ab.winRule.minConversions,
  });
}

/** 结束 A/B 时留下哪一版（对照组 control / 版本 B b；holdout 只能留「显示」= b） */
export type OnsiteAbKeep = AbVariantKey;

export type OnsiteAbReport = {
  id: string;
  /** null = 这条没开 A/B（或已经结束） */
  kind: OnsiteAbKind | null;
  /**
   * not_started 还没开始（开着 A/B 还没投放出去）；ready 有数；unavailable 这次没取到（problem 写原因，可重试）；reconnect 档案要重新连接；no_access 对档案没有查看权限
   */
  state: "not_started" | "ready" | "unavailable" | "reconnect" | "no_access";
  problem: { code: string; message: string } | null;
  /** 报告的日期范围（档案时区，含两端）：这一轮 A/B 开始那天到今天（停止了到停止那天） */
  range: { start: string; end: string; timeZone: string } | null;
  goal: { id: string; name: string | null } | null;
  rule: AbWinRule;
  traffic: AbTraffic;
  judgement: AbJudgement | null;
  /** 第一次判出胜者的时刻（只提醒一次） */
  wonAt: number | null;
  /** 「判出胜者」提醒规则（公共本体里那一条模板规则；还没建为 null） */
  reminder: { ruleId: string; ontologyId: string } | null;
  /** 在 Ptengine 打开 A/B 报告（4.0 老界面 /app/<sid>/experience/<id>/abTest） */
  openInPtengine: string | null;
  /** 能不能收尾（编辑者以上 + 这条 edit；投放中、没有步骤在做） */
  canEnd: boolean;
  fetchedAt: number;
};

/**
 * 结论里的 A/B（那一刻冻结）：哪种、谁胜出（没判出为 null）、胜率、提升（版本 B 对对照组）、目标、两个版本各多少人看到、留下了哪一版（结束测试时）。
 */
export type OnsiteAbLearning = {
  kind: OnsiteAbKind;
  winner: AbVariantKey | null;
  winRate: number | null;
  uplift: number | null;
  goal: string | null;
  visitors: { control: number; b: number };
  rates: { control: number | null; b: number | null };
  kept: AbVariantKey | null;
  days: number;
};

const pct = (x: number | null | undefined, digits = 1) => (typeof x === "number" && Number.isFinite(x) ? `${(Math.round(x * 100 * 10 ** digits) / 10 ** digits).toFixed(digits).replace(/\.0+$/, "")}%` : "—");
const signed = (x: number | null | undefined) => {
  if (typeof x !== "number" || !Number.isFinite(x)) return "—";
  const v = Math.round(x * 1000) / 10;
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1).replace(/\.0$/, "")}%`;
};

/** 结论那一句里 A/B 的部分（接在站内触达那一句后面） */
export function abLearningClause(a: OnsiteAbLearning, tr: (s: string, p?: Record<string, string | number>) => string): string {
  const n = ONSITE_AB_VARIANT_LABEL[a.kind];
  const kind = tr(ONSITE_AB_KIND_LABEL[a.kind]);
  if (!a.winner) return tr(msg("onsite-ab::A/B 测试（{kind}）{days} 天没判出胜者：「{b}」{rb}、「{control}」{rc}"), { kind, days: a.days, b: tr(n.b), rb: pct(a.rates.b, 2), control: tr(n.control), rc: pct(a.rates.control, 2) });
  const w = tr(n[a.winner]);
  const kept = a.kept ? tr(msg("onsite-ab::，留下「{name}」继续投放"), { name: tr(n[a.kept]) }) : "";
  if (a.kind === "holdout" && a.winner === "control") return tr(msg("onsite-ab::A/B 测试（{kind}）：不显示反而更好，显示时目标达成率 {u}（胜率 {p}）——这条没有帮上忙{kept}"), { kind, u: signed(a.uplift), p: pct(a.winRate), kept });
  return tr(msg("onsite-ab::A/B 测试（{kind}）：「{winner}」胜出，「{b}」的目标达成率比「{control}」{u}（胜率 {p}）{kept}"), { kind, winner: w, b: tr(n.b), control: tr(n.control), u: signed(a.uplift), p: pct(a.winRate), kept });
}

/** 本体「站内触达」的「A/B 结果」一句（按写的人的语言） */
export function abResultText(ui: Locale, kind: OnsiteAbKind, j: AbJudgement): string {
  if (j.status === "winner" && j.winner) {
    const w = j.versions.find((v) => v.key === j.winner);
    return translate(ui, msg("onsite-ab::「{winner}」胜出（胜率 {p}）"), { winner: translate(ui, ONSITE_AB_VARIANT_LABEL[kind][j.winner]), p: pct(w?.winRate) });
  }
  return translate(ui, j.status === "pending" ? msg("onsite-ab::样本够了，还在等胜率或天数") : msg("onsite-ab::样本还不够，先别下结论"));
}
