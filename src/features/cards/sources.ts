/**
 * 卡片底部「来源：」的文字（纯函数，便于测试）：本体指标的出处按界面语言写口径（shared/ontology/labels.ts metricSourceLabel），
 * 标了自有口径指标名却引用平台自报字段的出处加「平台口径」；结果被截断、含多个币种时给一句提示（设计 §4.5，计划 M1-8）。
 * loc 默认是界面语言（测试里可以指定）。
 */
import type { CardSourceInfo } from "../../../shared/cards/types";
import { metricSourceLabel } from "../../../shared/ontology/labels.ts";
import { LOCALE_TAG } from "../../../shared/i18n/index.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";
import { certificationText, incompleteText, shortDate } from "./explain";
import { basisConfirmed, basisStatusNow } from "./basisState";

/** 出处标「平台口径」 */
const PLATFORM_TAG = msg("平台口径");
const ACTION_PREFIX = "本体动作 · "; // i18n-ignore：服务端标签的固定前缀
const list = (items: string[], loc: Locale) => items.join(loc === "en" ? ", " : "、");

/** 指标的显示名：界面语言和提问语言一样、有译名（display）时用译名，否则用本体里的名字 */
const metricTitle = (m: NonNullable<CardSourceInfo["metric"]>, loc: Locale) => (m.display && m.display.lang === loc ? m.display.title : m.title);

export function sourceLabel(s: CardSourceInfo, loc: Locale = locale()): string {
  // 默认口径确认过了：确认前算的卡片也不再写「默认口径」（确认不改定义，数是一样的）
  // 版本号不上卡片（乔布斯评审 P2-3）：只在「怎么算的」的技术细节里
  // 「默认口径」不写进文字：来源行另画一个标记（trustMark，T 可信与可控）——混在「平台口径 · 默认口径」里两个「口径」挨着，看不懂
  if (s.metric) return metricSourceLabel({ ...s.metric, title: metricTitle(s.metric, loc), defaultBasis: undefined }, loc, { versions: false });
  // 工具步骤名是服务端存的中文（「查询对象」）：按界面语言翻，字典里没有的原样
  // 本体动作的标签是「本体动作 · 动作名」（server/ontology/action-tools.ts）：框架文字按界面语言，动作名原样
  const action = s.label.startsWith(ACTION_PREFIX) ? s.label.slice(ACTION_PREFIX.length) : null;
  const label = action !== null ? translate(loc, msg("本体动作 · {name}"), { name: action }) : translate(loc, s.label);
  return s.platformReported ? [label, translate(loc, PLATFORM_TAG)].join(" · ") : label;
}

/**
 * 来源行指标后面的认证标记（T 可信与可控，设计 §1.2）：已认证 / 默认口径（确认过的默认口径不再标）；不是本体指标、没有信息时 null。
 * title 是悬停与读屏的那句话。
 */
export function trustMark(s: CardSourceInfo, loc: Locale = locale()): { kind: "certified" | "default"; label: string; title: string } | null {
  const m = effectiveCertification(s.metric);
  if (!m) return null;
  const title = certificationText(m, loc);
  if (!title) return null;
  return m.certified ? { kind: "certified", label: translate(loc, msg("已认证")), title } : { kind: "default", label: translate(loc, msg("默认口径")), title };
}

/**
 * 按现在的状态看这个出处的认证：算的时候还是默认口径、之后确认过了——按确认人、确认时间算已认证
 * （不知道是谁确认的时候不再标默认口径，也不标已认证）。认证人是当前用户时写「你」（certificationText 按 id 认）。
 */
export function effectiveCertification(m: CardSourceInfo["metric"]): CardSourceInfo["metric"] | null {
  if (!m) return null;
  if (!m.defaultBasis || m.certified) return m;
  const st = basisStatusNow();
  if (st?.state === "confirmed" && st.confirmed) return { ...m, defaultBasis: undefined, certified: st.confirmed };
  if (basisConfirmed() || st?.state === "confirmed") return { ...m, defaultBasis: undefined };
  return m;
}

/** 「来源：」里同一个出处只写一次（同一指标算了几次，按显示的文字去重，留第一个；走查 9） */
export function uniqueSources(sources: CardSourceInfo[], loc: Locale = locale()): CardSourceInfo[] {
  const seen = new Set<string>();
  return sources.filter((s) => {
    const k = sourceLabel(s, loc);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** 实时取的数、期间含取数那天或前一天（按指标的时区）：平台数据可能还在更新。库存这类「现在的数」不算 */
export function recentLive(m: CardSourceInfo["metric"]): boolean {
  const to = m?.explain?.period?.to;
  if (!m || m.mode !== "live" || !m.fetchedAt || !to || m.explain?.current) return false;
  let day: string;
  try {
    day = new Intl.DateTimeFormat("en-CA", { timeZone: m.explain?.timezone || "UTC" }).format(new Date(m.fetchedAt));
  } catch {
    day = new Date(m.fetchedAt).toISOString().slice(0, 10);
  }
  const prev = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return to >= prev;
}

/**
 * 来源行末尾的灰字（不是提醒）：期间含今天或昨天的实时数，平台还会回填，几分钟后再问可能差几分钱。
 * 这句以前要模型写进正文（乔布斯评审 P0-3 挪到卡片来源行）。没有时 null
 */
export function sourceHint(sources: CardSourceInfo[], loc: Locale = locale()): string | null {
  return sources.some((s) => recentLive(s.metric)) ? translate(loc, msg("平台数据可能还在更新")) : null;
}

/** 回填完以后，更早给的部分结果（复评 I5）：一句灰字说明（不是提醒）；不是这种卡时 null */
export function supersededNote(sources: CardSourceInfo[], loc: Locale = locale()): string | null {
  const sp = sources.find((s) => s.metric?.syncSuperseded)?.metric?.syncSuperseded;
  if (!sp) return null;
  const span = sp.to ? translate(loc, msg("{from}–{to}"), { from: shortDate(sp.from, loc), to: shortDate(sp.to, loc) }) : translate(loc, msg("{from} 起"), { from: shortDate(sp.from, loc) });
  return translate(loc, msg("这是回填中途先给的部分结果（只含 {span}），完整结果在后面的回答里"), { span });
}

/** 截断、多币种的提示（按指标去重） */
export function sourceNotes(sources: CardSourceInfo[], loc: Locale = locale()): string[] {
  const out: string[] = [];
  // 带「怎么算的」的出处（feat/trust-explain）：写明取到多少（「没取全：时限内只取到约 40%（3,300 条），数字偏小」）
  const explained = sources.filter((s) => s.metric?.explain || s.metric?.syncPartial);
  for (const s of explained) {
    const why = incompleteText(s.metric!, loc);
    const line = why ? `${metricTitle(s.metric!, loc)} · ${why}` : null;
    if (line && !out.includes(line)) out.push(line);
  }
  // 按订单归因：没对上 / 同名对上多个的订单写明（比值只算了对上的那些）
  for (const s of sources) {
    const a = s.metric?.attribution;
    if (!a) continue;
    if (a.unmatched) {
      // 金额写法和表格一致（¥7,311），不写「CNY 7,311」
      const money = a.unmatchedAmount !== undefined ? (a.currency ? new Intl.NumberFormat(LOCALE_TAG[loc], { style: "currency", currency: a.currency, maximumFractionDigits: 0 }).format(a.unmatchedAmount) : a.unmatchedAmount.toLocaleString(LOCALE_TAG[loc])) : "";
      const share = typeof a.share === "number" && a.share > 0 ? `${a.share < 0.01 ? "<1" : Math.round(a.share * 100)}%` : "";
      const amount = money && share ? translate(loc, msg("（{amount}，约占 {share}）"), { amount: money, share }) : money ? translate(loc, msg("（{amount}）"), { amount: money }) : "";
      const line = translate(loc, msg("另有 {n} 笔{type}{amount}对不上{target}，没算进任何一个{target}，各{target}的比值可能偏低"), { n: a.unmatched, type: a.type, target: a.target, amount });
      if (!out.includes(line)) out.push(line);
    }
    if (a.ambiguous) {
      const line = translate(loc, msg("{n} 笔{type}的活动参数对上了不止一个{target}（同名），没有归"), { n: a.ambiguous, type: a.type, target: a.target });
      if (!out.includes(line)) out.push(line);
    }
  }
  const truncated = [...new Set(sources.filter((s) => s.metric?.truncated && !s.metric.explain).map((s) => metricTitle(s.metric!, loc)))];
  if (truncated.length) out.push(translate(loc, msg("{metrics} 的数据被截断（实时查询有上限），数字偏小"), { metrics: list(truncated, loc) }));
  for (const s of sources.filter((x) => (x.metric?.currencies?.length ?? 0) > 1))
    out.push(translate(loc, msg("{metric} 含多个币种（{currencies}），按币种分别计算，没有合计"), { metric: metricTitle(s.metric!, loc), currencies: list(s.metric!.currencies!, loc) }));
  return out;
}

export type MetricDrawerTarget = { ontology: string; name: string; /** 卡片上标的口径版本 */ version: number; /** 算的时候本体的版本 */ ontologyV?: number };

/**
 * 点「来源：」里的本体指标出处打开只读的指标抽屉（计划 M1-11）：本体按 id 找（旧卡片没有 id 时公共本体按 core），
 * 指标名去掉运行时加的场景前缀；带上卡片标的口径版本，抽屉按它取当时的定义。场景指标又没有本体 id 时定位不了，返回 null，照旧跳到步骤。
 */
export function metricDrawerTarget(s: CardSourceInfo): MetricDrawerTarget | null {
  const m = s.metric;
  if (!m) return null;
  const scoped = m.scope !== "core";
  const name = scoped && m.name.startsWith(`${m.scope}.`) ? m.name.slice(m.scope.length + 1) : m.name;
  const ontology = m.ontologyId ?? (scoped ? null : "core");
  return ontology ? { ontology, name, version: m.version, ...(m.ontologyV ? { ontologyV: m.ontologyV } : {}) } : null;
}
