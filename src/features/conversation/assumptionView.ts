/**
 * 回答里的「我替你做了这些选择」（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：把 shared/ontology/trust.ts 的
 * assumptionsOf（从这一轮 compute_metric / resolve_entity 的参数、结果与只给界面的 details 确定地推出来）写成界面上的一行行文字，
 * 以及每个可换选项「按这个重算」时替用户发的那句话。纯函数，loc 默认是界面语言（测试里可以指定）。
 */
import { assumptionsOf, periodIncludesToday, type Assumption, type TrustCall, type TrustObject } from "../../../shared/ontology/trust.ts";
import { displayName } from "../../../shared/ontology/term-dictionary.ts";
import { msg, translate, LOCALE_TAG, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";
import { periodRange, shortDate, timeZoneName } from "../cards/explain";
import type { Step } from "./types";

export type AssumptionOption = { id: string; label: string; /** 选了以后替用户发的话；当前这个没有 */ message?: string; current?: true };
export type AssumptionView = {
  key: string;
  /** 左边的小标签：「ROAS 口径」「时间范围」「主推的是」 */
  label: string;
  /** 加粗的值 */
  value: string;
  /** 值后面的补充（「，不含今天」） */
  extra?: string;
  /** 为什么这样选（半句来源）：「本体设置的时区」「按「本月主推」记录」 */
  why: string;
  /** 改的时候问什么 */
  question: string;
  options: AssumptionOption[];
};

const PERIOD_LABEL: Record<string, string> = {
  last_7_days: msg("最近 7 天"),
  last_14_days: msg("最近 14 天"),
  last_30_days: msg("最近 30 天"),
  last_90_days: msg("最近 90 天"),
  this_week: msg("本周"),
  last_week: msg("上周（自然周）"),
  this_month: msg("本月"),
};
export function periodLabel(arg: string, loc: Locale = locale()): string {
  if (PERIOD_LABEL[arg]) return translate(loc, PERIOD_LABEL[arg]);
  const n = /^last_(\d+)_days$/.exec(arg);
  return n ? translate(loc, msg("最近 {n} 天"), { n: n[1] }) : arg;
}

const TZ_SOURCE: Record<string, string> = { metric: msg("指标定义的时区"), ontology: msg("本体设置的时区"), default: msg("没有设置时区，按 UTC") };
const BASIS_WHY: Record<string, string> = { memory: msg("按你之前说的偏好"), skipped: msg("你跳过了选择，按默认口径"), nobody: msg("没有指定，按默认口径"), doc: msg("按资产里写的标准") };

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_\-.]{2,}$/;
/** 对象的编号 / 链接名（detail 里第一个像标识的值） */
const handleOf = (o: TrustObject) => Object.values(o.detail ?? {}).find((v): v is string => typeof v === "string" && HANDLE.test(v) && /[-_]/.test(v));
/** 区分同名对象的那几个值：「boots-reginapro-blackrubyred · 在售 · 1,341」 */
function detailLine(o: TrustObject, loc: Locale): string {
  const vals = Object.values(o.detail ?? {})
    .filter((v) => (typeof v === "string" && v.trim()) || typeof v === "number")
    .slice(0, 3)
    .map((v) => (typeof v === "number" ? v.toLocaleString(LOCALE_TAG[loc]) : String(v)));
  return vals.join(" · ");
}

function view(a: Assumption, loc: Locale): AssumptionView {
  const tr = (s: string, p?: Record<string, string | number>) => translate(loc, s, p);
  if (a.kind === "basis") {
    const term = displayName(a.term, loc);
    const chosen = displayName(a.chosen, loc);
    return {
      key: a.key,
      label: tr(msg("{term} 口径"), { term }),
      value: chosen,
      why: tr(BASIS_WHY[a.why] ?? BASIS_WHY.nobody),
      question: tr(msg("「{term}」要按哪个口径算？"), { term }),
      options: [
        { id: "current", label: chosen, current: true },
        ...a.options.map((o, i) => ({ id: `o${i}`, label: displayName(o, loc), message: tr(msg("「{term}」改用「{label}」，按这个重算"), { term, label: displayName(o, loc) }) })),
      ],
    };
  }
  if (a.kind === "period") {
    const today = periodIncludesToday(a.arg);
    const why = [
      a.weekFixed ? tr(msg("你说的是「上周」，按上一个自然周算")) : tr(msg("按「{period}」"), { period: periodLabel(a.arg, loc) }),
      ...(a.timezone ? [tr(msg("{zone}（{source}）"), { zone: timeZoneName(a.timezone, loc), source: tr(TZ_SOURCE[a.tzSource ?? "default"]) })] : []),
    ];
    return {
      key: a.key,
      label: tr(msg("时间范围")),
      value: periodRange(a, loc),
      ...(today === false ? { extra: tr(msg("，不含今天")) } : today === true ? { extra: tr(msg("，含今天")) } : {}),
      why: why.join(" · "),
      question: tr(msg("换成哪段时间？")),
      options: [
        { id: "current", label: periodLabel(a.arg, loc), current: true },
        ...a.options.map((p) => ({ id: p, label: periodLabel(p, loc), message: tr(msg("把时间范围换成「{period}」，按这个重算"), { period: periodLabel(p, loc) }) })),
      ],
    };
  }
  const picked = a.picked[0];
  const sameName = a.options.length > 0 && a.options.every((o) => o.title === picked.title);
  const label = (o: TrustObject) => (sameName ? detailLine(o, loc) || o.title : [o.title, detailLine(o, loc)].filter(Boolean).join(" · "));
  const named = (o: TrustObject) => {
    const h = handleOf(o);
    return h ? tr(msg("把主推的那件换成「{title}」（{handle}），按这个重算"), { title: o.title, handle: h }) : tr(msg("把主推的那件换成「{title}」，按这个重算"), { title: o.title });
  };
  const r = a.record;
  const when = r?.from ? (r.to ? `${shortDate(r.from, loc)}–${shortDate(r.to, loc)}` : tr(msg("{date} 起"), { date: shortDate(r.from, loc) })) : "";
  return {
    key: a.key,
    label: tr(msg("主推的是")),
    value: a.picked.map((p) => p.title).join(loc === "en" ? ", " : "、"),
    ...(a.picked.length === 1 && handleOf(picked) ? { extra: ` · ${handleOf(picked)}` } : {}),
    why: [r ? tr(msg("按「{type}」记录"), { type: r.type }) : tr(msg("按团队记下的主推记录")), ...(when ? [when] : []), ...(r?.source ? [tr(msg("来源：{source}"), { source: r.source })] : [])].join(" · "),
    question: a.options.length ? (sameName ? tr(msg("同名的还有 {n} 件，要换成哪件？"), { n: a.options.length }) : tr(msg("要换成哪件？"))) : tr(msg("要不要改成按全店算？")),
    options: [
      { id: "current", label: a.picked.length === 1 ? label(picked) || picked.title : tr(msg("现在这样")), current: true },
      ...a.options.map((o) => ({ id: o.oid, label: label(o), message: named(o) })),
      { id: "store", label: tr(msg("不按主推，算全店")), message: tr(msg("不按主推的那件，按全店重新算")) },
    ],
  };
}

/** 这一轮的步骤 → 「我替你做了这些选择」的几行（没有选择时空数组） */
export function turnAssumptions(steps: Step[], loc: Locale = locale()): AssumptionView[] {
  const calls: TrustCall[] = steps.map((s) => ({ tool: s.toolName, args: s.args ?? {}, result: s.result, details: s.details, ok: s.status === "done" }));
  return assumptionsOf(calls).map((a) => view(a, loc));
}
