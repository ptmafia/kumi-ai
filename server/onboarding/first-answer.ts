/**
 * 对话式上手的第一个答案（shared/onboarding.ts answerPlans）：接好平台后，按所选角色用默认本体（先答后建，server/ontology/default-core.ts）
 * 算上周的几个数，和前一周比——投放：花费、ROAS、最拖后腿的活动（广告账户没有转化价值时换成单次转化成本，按数据判断，不看角色）；
 * 电商：销售额、订单数、客单价；内容：访问、访客、浏览量。
 * 接了哪个平台就用哪个：角色对应的指标没有、或这组靠的数在数据里没有时用接着的一组。数字全部来自 compute_metric 同一个函数（不经模型），出处照写。
 * 要选广告账户 / 生成不了 / 取数失败时如实返回，界面按它给下一步。
 */
import { log } from "../log";
import type { Context } from "../store";
import { msg, translate, LOCALE_TAG, type Locale } from "../../shared/i18n/index.ts";
import { answerPlans, type OnboardingAnswer, type OnboardingKpi, type WorkRole } from "../../shared/onboarding.ts";
import { metricSourceLabel } from "../../shared/ontology/labels.ts";
import { todayNumber, type TodayFormat } from "../../shared/today.ts";
import { roleQuestionsText } from "./copy.ts";

/** 涨了是好事 / 跌了是好事的指标（卡片上涨跌的颜色）；花费不分好坏 */
const UP_GOOD = new Set(["platform_roas", "platform_conversions", "clicks", "order_total", "orders", "aov", "site_visits", "site_visitors", "site_pageviews"]);
const DOWN_GOOD = new Set(["platform_cpa", "cpc"]);

const fmt = (v: number | null, format: string, locale: Locale, currency?: string): string => (v === null ? "—" : todayNumber(v, (["currency", "percent", "ratio"].includes(format) ? format : "number") as TodayFormat, locale, currency));
const pct = (v: number, locale: Locale) => new Intl.NumberFormat(LOCALE_TAG[locale], { style: "percent", maximumFractionDigits: 1 }).format(Math.abs(v));

function periodText(p: { from: string; to: string }, locale: Locale): string {
  const d = (s: string) => {
    const [y, m, day] = s.split("-").map(Number);
    return new Intl.DateTimeFormat(LOCALE_TAG[locale], { month: "numeric", day: "numeric", timeZone: "UTC" }).format(Date.UTC(y, m - 1, day));
  };
  return `${d(p.from)}–${d(p.to)}`;
}

/** 一个数写成半句话：「花费 $67,526，比前一周多 12%」/「和前一周差不多」/ 没有上一期时只写数 */
function kpiPhrase(k: OnboardingKpi, locale: Locale): string {
  const tr = (s: string, p?: Record<string, string>) => translate(locale, s, p);
  const value = fmt(k.value, k.format, locale, k.currency);
  if (k.value === null) return tr(msg("{label}暂时没有数"), { label: k.label });
  if (k.change === null || k.previous === null) return tr(msg("{label} {value}"), { label: k.label, value });
  if (Math.abs(k.change) < 0.05) return tr(msg("{label} {value}，和前一周差不多"), { label: k.label, value });
  // 比值（ROAS）写「从 2.9 掉到 2.4」更好懂
  if (k.format === "ratio") return tr(k.change > 0 ? msg("{label}从 {previous} 升到 {value}") : msg("{label}从 {previous} 掉到 {value}"), { label: k.label, value, previous: fmt(k.previous, k.format, locale, k.currency) });
  return tr(k.change > 0 ? msg("{label} {value}，比前一周多 {pct}") : msg("{label} {value}，比前一周少 {pct}"), { label: k.label, value, pct: pct(k.change, locale) });
}

/** 「A；B；C」（按语言的分隔） */
const joinSemi = (parts: string[], locale: Locale): string => (parts.length ? parts.slice(1).reduce((a, b) => translate(locale, msg("list::{a}；{b}"), { a, b }), parts[0]) : "");

export type RoleAnswer = { answer: OnboardingAnswer; real: boolean };

/**
 * 算第一个答案。ensure：先按默认口径生成公共本体（能发布的人；接好平台后后台通常已经生成过，这里补一次）。
 * picks：多个广告账户时用户选的那个。
 */
export async function roleAnswer(ctx: Context, role: WorkRole | null, locale: Locale, o: { picks?: Record<string, string> } = {}): Promise<RoleAnswer> {
  const tr = (s: string, p?: Record<string, string>) => translate(locale, s, p);
  const { answerFirst } = await import("../ontology/default-core.ts");
  const af = await answerFirst(ctx, locale, { ensure: true, answer: false, ...(o.picks ? { picks: o.picks } : {}) });
  if (af.state === "choose" && af.choices?.length) {
    const c = af.choices[0];
    if (c.options.length) return { real: false, answer: { kind: "choose", choice: { key: c.key, title: c.title, options: c.options.map((x) => ({ value: x.value, label: x.label })) } } };
    return { real: false, answer: { kind: "blocked", message: c.manual?.error || c.manual?.help || c.title } };
  }
  if (af.state === "blocked" && af.blocked?.length) {
    const b = af.blocked[0];
    return { real: false, answer: { kind: "blocked", message: tr(msg("{platform}：{message}"), { platform: b.label, message: b.message }), ...(b.next?.integrationId ? { integrationId: b.next.integrationId } : {}) } };
  }
  if (af.state === "no_platform" || af.state === "unavailable" || af.state === "waiting" || af.state === "ready") return { real: false, answer: { kind: "error", message: tr(msg("还没看到接好的数据：接好后点「再试一次」。")) } };
  const platforms = af.platforms.map((p) => p.platform);
  try {
    const { loadRuntime } = await import("../ontology/runtime.ts");
    const { computeMetric } = await import("../ontology/metrics.ts");
    const { displayName } = await import("../../shared/ontology/term-dictionary.ts");
    const rt = await loadRuntime(ctx, { ids: ["core"] });
    for (const plan of answerPlans(role)) {
      const names = plan.metrics.filter((n) => rt.metrics.has(n));
      if (!names.length) continue;
      // 这组靠的数上周、前一周都是 0：数据里没有（B2B 的广告账户没有转化价值），不给「ROAS 0.00」，换下一组
      if (plan.needs) {
        if (!rt.metrics.has(plan.needs)) continue;
        const n = await computeMetric(ctx, rt, { metric: plan.needs, period: "last_week", compare: "previous_period", locale });
        if (!n.total.value && !n.previous?.total.value) continue;
      }
      const kpis: OnboardingKpi[] = [];
      let source = "";
      let period = "";
      for (const name of names) {
        const r = await computeMetric(ctx, rt, { metric: name, period: "last_week", compare: "previous_period", locale });
        const value = r.total.value ?? null;
        const previous = r.previous?.total.value ?? null;
        const currency = r.currency ?? r.total.currency;
        kpis.push({ label: displayName(r.metric.title, locale), value, format: r.metric.format, ...(currency ? { currency } : {}), previous, change: value !== null && previous ? (value - previous) / previous : null, ...(UP_GOOD.has(name) ? { goodWhen: "up" as const } : DOWN_GOOD.has(name) ? { goodWhen: "down" as const } : {}) });
        if (!source) source = metricSourceLabel({ ...r.provenance, title: displayName(r.metric.title, locale) }, locale);
        if (!period) period = periodText(r.period, locale);
      }
      const parts = kpis.map((k) => kpiPhrase(k, locale));
      // 最拖后腿的活动：上周这个指标最差的（有数的活动里；ROAS 最低、单次转化成本最高）
      const w = plan.worst;
      if (w && rt.metrics.has(w.metric)) {
        const g = await computeMetric(ctx, rt, { metric: w.metric, period: "last_week", groupBy: ["campaign"], locale }).catch(() => null);
        const rows = (g?.rows ?? []).filter((x) => x.value !== null && Number.isFinite(x.value));
        if (g && rows.length > 1) {
          const worse = (a: number, b: number) => (w.bad === "low" ? b < a : b > a);
          const worst = rows.reduce((a, b) => (worse(a.value as number, b.value as number) ? b : a));
          const gv = worst.group.campaign;
          const name = typeof gv === "string" ? gv : gv && typeof gv === "object" ? gv.title : "";
          if (name) {
            kpis.push({ label: tr(msg("最拖后腿")), value: null, format: "text", previous: null, change: null, text: name });
            parts.push(tr(msg("最拖后腿的是「{name}」（{metric} {value}）"), { name, metric: tr(w.label), value: fmt(worst.value, g.metric.format, locale, g.currency ?? g.total.currency) }));
          }
        }
      }
      const sentence = tr(msg("接好了。这是你上周（{period}）的情况：{parts}。"), { period, parts: joinSemi(parts, locale) });
      const title = tr(msg("上周 · {platforms}"), { platforms: af.platforms.map((p) => p.label).join(locale === "en" ? ", " : "、") });
      return { real: kpis.some((k) => k.value !== null), answer: { kind: "result", title, kpis, sentence, source, questions: roleQuestionsText(role, platforms, locale) } };
    }
    return { real: false, answer: { kind: "error", message: tr(msg("接好的数据里还没有能算的指标：直接在下面问我，我按你的数据答。")) } };
  } catch (e) {
    log.warn("对话式上手：第一个答案没算出来", { err: e instanceof Error ? e.message : String(e) });
    return { real: false, answer: { kind: "error", message: tr(msg("这次没取到数：平台暂时没有响应。点「再试一次」，或直接在下面问我。")) } };
  }
}

/** 先用示例数据看看：按角色给一组固定的示例数（卡片上写明「示例数据」，不算第一个真实答案） */
export function sampleAnswer(role: WorkRole | null, locale: Locale): OnboardingAnswer {
  const tr = (s: string, p?: Record<string, string>) => translate(locale, s, p);
  const kpis: OnboardingKpi[] =
    role === "ecommerce"
      ? [
          { label: tr(msg("订单金额")), value: 128400, format: "currency", currency: "USD", previous: 121130, change: 0.06, goodWhen: "up" },
          { label: tr(msg("订单数")), value: 1532, format: "number", previous: 1490, change: 0.028, goodWhen: "up" },
          { label: tr(msg("客单价")), value: 83.8, format: "currency", currency: "USD", previous: 81.3, change: 0.031, goodWhen: "up" },
        ]
      : role === "content"
        ? [
            { label: tr(msg("访问次数")), value: 48210, format: "number", previous: 50220, change: -0.04, goodWhen: "up" },
            { label: tr(msg("访客数")), value: 31905, format: "number", previous: 32480, change: -0.018, goodWhen: "up" },
            { label: tr(msg("浏览量")), value: 162330, format: "number", previous: 158900, change: 0.022, goodWhen: "up" },
          ]
        : [
            { label: tr(msg("花费")), value: 67526, format: "currency", currency: "USD", previous: 60291, change: 0.12 },
            { label: tr(msg("ROAS（平台口径）")), value: 2.41, format: "ratio", previous: 2.9, change: -0.169, goodWhen: "up" },
            { label: tr(msg("最拖后腿")), value: null, format: "text", previous: null, change: null, text: tr(msg("示例活动 F")) },
          ];
  const parts = kpis.filter((k) => k.value !== null).map((k) => kpiPhrase(k, locale));
  return {
    kind: "result",
    sample: true,
    title: tr(msg("示例数据 · 上周")),
    kpis,
    sentence: tr(msg("这是一组示例数据（不是你的数），看看我会怎么回答：{parts}。"), { parts: joinSemi(parts, locale) }),
    source: tr(msg("示例数据，接上你的平台后换成真实的数")),
    questions: [],
  };
}
