/**
 * 回答里的「我替你做了这些选择」（feat/trust-explain，静态稿 kumi-mockups/trust-explain.html）：把 shared/ontology/trust.ts 的
 * assumptionsOf（从这一轮 compute_metric / resolve_entity 的参数、结果与只给界面的 details 确定地推出来）写成界面上的一行行文字，
 * 以及每个可换选项「按这个重算」时替用户发的那句话。纯函数，loc 默认是界面语言（测试里可以指定）。
 */
import { assumptionsOf, periodIncludesToday, type Assumption, type TrustCall, type TrustObject } from "../../../shared/ontology/trust.ts";
import { displayName } from "../../../shared/ontology/term-dictionary.ts";
import { msg, translate, LOCALE_TAG, type Locale } from "../../../shared/i18n/index.ts";
import { locale } from "@/lib/i18n";
import { amountText } from "../../../shared/number-text.ts";
import { periodRange, shortDate, timeZoneName } from "../cards/explain";
import type { Step, TurnItem } from "./types";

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
  /**
   * why 是结论的一部分、窄处也要看得到（「另外 39 个没有转化价值的单独列」——乔布斯评审 P1-5）：单独占一行、不截断；
   * 其余的 why 只是来源，窄于 28rem 时只给读屏与悬停
   */
  keepWhy?: true;
  /** 改的时候问什么 */
  question: string;
  options: AssumptionOption[];
  /**
   * 按记录认出一件、这一轮的结果里没有同名的其他几件：点「改」时再按名字去取（GET /ontology/same-name，只读、限时），
   * 取到后用 withAlternatives 换成带同名几件的选项
   */
  lazy?: { type: string; title: string; oid: string };
  /** 生成这一条的选择（取到同名几件后重新生成选项用） */
  source: Assumption;
  /** 值是一句话（必述前提）：不加粗 */
  plain?: true;
};

const PERIOD_LABEL: Record<string, string> = {
  last_7_days: msg("最近 7 天"),
  last_14_days: msg("最近 14 天"),
  last_30_days: msg("最近 30 天"),
  last_90_days: msg("最近 90 天"),
  this_week: msg("本周"),
  last_week: msg("上周（自然周）"),
  this_month: msg("本月"),
  last_month: msg("上个月"),
};
export function periodLabel(arg: string, loc: Locale = locale()): string {
  if (PERIOD_LABEL[arg]) return translate(loc, PERIOD_LABEL[arg]);
  const n = /^last_(\d+)_days$/.exec(arg);
  return n ? translate(loc, msg("最近 {n} 天"), { n: n[1] }) : arg;
}

const TZ_SOURCE: Record<string, string> = { metric: msg("指标定义的时区"), ontology: msg("本体设置的时区"), default: msg("没有设置时区，按 UTC") };
const BASIS_WHY: Record<string, string> = { memory: msg("按你之前说的偏好"), skipped: msg("你跳过了选择，按默认口径"), nobody: msg("没有指定，按默认口径"), doc: msg("按资产里写的标准"), team: msg("按团队定的口径"), only: msg("目前只有这一种口径：平台按自己的归因规则统计") };

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9_\-.]{2,}$/;
/** 对象的链接名：服务端认出的 handle；旧会话没有时从 detail 里找像链接名的值 */
const handleOf = (o: TrustObject) => o.handle ?? Object.values(o.detail ?? {}).find((v): v is string => typeof v === "string" && HANDLE.test(v) && /[-_]/.test(v));

/** 名字里的分隔处：同名几件只差颜色、款式时按词切开，不切到半个词 */
const SEP = /[\s\-–—_/|・、，,（）()【】\[\]「」:：·]/;
/**
 * 几个对象标题里各自不同的那一段（「Regina ブーツ（黒）」「Regina ブーツ（黒赤）」→「黒」「黒赤」）：去掉共同的开头与结尾，
 * 开头 / 结尾退到分隔处。标题完全相同时都是空串（界面再用链接名区分）
 */
export function distinctParts(titles: string[]): string[] {
  if (titles.length < 2 || new Set(titles).size < 2) return titles.map(() => "");
  const first = titles[0];
  let pre = 0;
  while (pre < first.length && titles.every((t) => t[pre] === first[pre])) pre++;
  while (pre > 0 && !SEP.test(first[pre - 1])) pre--;
  let suf = 0;
  while (suf < first.length - pre && titles.every((t) => t.length - suf > pre && t[t.length - 1 - suf] === first[first.length - 1 - suf])) suf++;
  while (suf > 0 && !SEP.test(first[first.length - suf])) suf--;
  return titles.map((t) => t.slice(pre, t.length - suf).replace(new RegExp(`^${SEP.source}+|${SEP.source}+$`, "g"), "").trim());
}

/**
 * 「改」里一件对象的说法（静态稿「黑色 · 在售 · 2,582 件」）：标题里能区分同名几件的那段，区分不出来时用链接名、再不行用标题；
 * 后面跟状态与库存件数（拿不到就不写）。不写编号。
 */
function objectLabel(o: TrustObject, distinct: string, loc: Locale): string {
  const name = distinct || handleOf(o) || o.title;
  return [name, ...(o.status ? [o.status] : []), ...(typeof o.stock === "number" ? [translate(loc, msg("{n} 件"), { n: o.stock.toLocaleString(LOCALE_TAG[loc]) })] : [])].join(" · ");
}

function view(a: Assumption, loc: Locale): AssumptionView {
  return { ...viewOf(a, loc), source: a };
}

/** 点「改」后取到的同名几件 → 换成带它们的选项（「改」里能换成哪件） */
export function withAlternatives(v: AssumptionView, alternatives: TrustObject[], loc: Locale = locale()): AssumptionView {
  if (v.source.kind !== "featured" || !alternatives.length) return { ...v, lazy: undefined };
  return { ...view({ ...v.source, options: alternatives }, loc), lazy: undefined };
}

function viewOf(a: Assumption, loc: Locale): Omit<AssumptionView, "source"> {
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
    const today = a.includesToday ?? periodIncludesToday(a.arg);
    const why = [
      tr(msg("按「{period}」"), { period: a.quote ?? periodLabel(a.arg, loc) }),
      ...(a.timezone ? [tr(msg("{zone}（{source}）"), { zone: timeZoneName(a.timezone, loc), source: tr(TZ_SOURCE[a.tzSource ?? "default"]) })] : []),
      // 模型传的结束日还没到、截到了今天（真实复测 r11 q7）
      ...(a.clippedFrom ? [tr(msg("原本写到 {date}，后面几天还没到，算到今天"), { date: shortDate(a.clippedFrom, loc) })] : []),
      // 模型补取用的子区间（真实复测 r13 q3b）：不单列，在这一段下面带一句
      ...(a.refetched?.length ? [tr(msg("其中 {ranges} 重新取过一次"), { ranges: a.refetched.map((r) => `${shortDate(r.from, loc)}–${shortDate(r.to, loc)}`).join(loc === "en" ? ", " : "、") })] : []),
    ];
    return {
      key: a.key,
      label: tr(msg("时间范围")),
      value: periodRange(a, loc),
      ...(today === false ? { extra: tr(msg("，不含今天")) } : today === true ? { extra: tr(msg("，含今天")) } : {}),
      why: why.join(" · "),
      question: tr(msg("换成哪段时间？")),
      options: [
        { id: "current", label: a.quote ?? periodLabel(a.arg, loc), current: true },
        ...a.options.map((p) => ({ id: p, label: periodLabel(p, loc), message: tr(msg("把时间范围换成「{period}」，按这个重算"), { period: periodLabel(p, loc) }) })),
      ],
    };
  }
  // 排名 / 筛选只比较了有意义的样本（UX 北极星 ⑤；静态稿 ux-north-star §5「比哪些」）：写明只比了哪些、没比的有几个，可改成全都比
  if (a.kind === "sample") {
    const n = (x: number) => x.toLocaleString(LOCALE_TAG[loc]);
    // 门槛带币种（「花费 ≥ US$40」，和卡片同一个写法）；没有花费的也列上——和正文、表格脚注同一组数（乔布斯评审 P1-6）
    const threshold = a.currency ? amountText(a.threshold, a.currency, LOCALE_TAG[loc], Number.isInteger(a.threshold) ? { digits: 0 } : {}) : n(a.threshold);
    const value = tr(msg("{denominator} ≥ {threshold} 且有{numerator}的 {kept} 个"), { numerator: a.numerator, denominator: a.denominator, threshold, kept: n(a.kept) });
    const skipped = [
      ...(a.zeroNumerator ? [tr(msg("{n} 个没有{numerator}的"), { n: n(a.zeroNumerator), numerator: a.numerator })] : []),
      ...(a.belowThreshold ? [tr(msg("{n} 个{denominator}不到 {threshold} 的"), { n: n(a.belowThreshold), denominator: a.denominator, threshold })] : []),
      ...(a.noDenominator ? [tr(msg("{n} 个没有{denominator}的"), { n: n(a.noDenominator), denominator: a.denominator })] : []),
    ];
    const all = tr(msg("包括没有{numerator}的"), { numerator: a.numerator });
    const some = tr(msg("只比有{numerator}的"), { numerator: a.numerator });
    // 用户要求全比（真实复测 r14 P0-2）：照样写「比哪些」——比的是全部、含几个没有{分子}的，一键改回只比有{分子}的
    if (a.all)
      return {
        key: a.key,
        label: tr(msg("比哪些{dimension}"), { dimension: a.dimension }),
        value: tr(msg("有{denominator}的全部 {of} 个，含 {zero} 个没有{numerator}的"), { denominator: a.denominator, of: n(a.of), zero: n(a.zeroNumerator), numerator: a.numerator }),
        why: a.noDenominator ? tr(msg("另外 {n} 个没有{denominator}的不参与排名"), { n: n(a.noDenominator), denominator: a.denominator }) : tr(msg("按你说的，没有{numerator}的也放进比较"), { numerator: a.numerator }),
        question: tr(msg("排名要比哪些{dimension}？"), { dimension: a.dimension }),
        options: [
          { id: "all", label: all, current: true },
          { id: "current", label: some, message: tr(msg("排名时只比有{numerator}的{dimension}，按这个重算"), { numerator: a.numerator, dimension: a.dimension }) },
        ],
      };
    return {
      key: a.key,
      label: tr(msg("比哪些{dimension}"), { dimension: a.dimension }),
      value,
      why: tr(msg("另外 {list}单独列，不混进排名"), { list: skipped.join(loc === "en" ? ", " : "、") }),
      keepWhy: true,
      question: tr(msg("排名要比哪些{dimension}？"), { dimension: a.dimension }),
      options: [
        { id: "current", label: some, current: true },
        { id: "all", label: all, message: tr(msg("排名时包括没有{numerator}的{dimension}，按这个重算"), { numerator: a.numerator, dimension: a.dimension }) },
      ],
    };
  }
  // 必述前提（本体实测 2026-10-27 P0-3）：不是选择，没有「改」；本体里挂在指标上的说明原样写，没取全的提醒按界面语言翻
  if (a.kind === "premise")
    return {
      key: a.key,
      label: tr(msg("前提")),
      value: "text" in a ? a.text : tr(a.message, a.params),
      why: "text" in a ? tr(msg("这个指标定义里写的")) : tr(msg("这次取数的情况")),
      plain: true,
      question: "",
      options: [],
    };
  const picked = a.picked[0];
  const all = [...a.picked, ...a.options];
  const parts = distinctParts(all.map((o) => o.title));
  const sameName = a.options.length > 0 && a.options.every((o) => o.title === picked.title);
  const label = (o: TrustObject) => objectLabel(o, parts[all.indexOf(o)] ?? "", loc);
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
    // 正文写商品名，链接名放后面当次要信息
    ...(a.picked.length === 1 && handleOf(picked) ? { extra: ` · ${handleOf(picked)}` } : {}),
    why: [r ? tr(msg("按「{type}」记录"), { type: r.type }) : tr(msg("按团队记下的主推记录")), ...(when ? [when] : []), ...(r?.source ? [tr(msg("来源：{source}"), { source: r.source })] : [])].join(" · "),
    question: a.options.length ? (sameName ? tr(msg("同名的还有 {n} 件，要换成哪件？"), { n: a.options.length }) : tr(msg("要换成哪件？"))) : tr(msg("要不要改成按全店算？")),
    ...(!a.options.length && a.picked.length === 1 && picked.title.trim() ? { lazy: { type: picked.type, title: picked.title, oid: picked.oid } } : {}),
    options: [
      { id: "current", label: a.picked.length === 1 ? label(picked) : a.picked.map((p) => p.title).join(loc === "en" ? ", " : "、"), current: true },
      ...a.options.map((o) => ({ id: o.oid, label: label(o), message: named(o) })),
      { id: "store", label: tr(msg("不按主推，算全店")), message: tr(msg("不按主推的那件，按全店重新算")) },
    ],
  };
}

/**
 * 这一轮里要交给「选择」块的步骤：步骤列表里的取数，加上卡片那一步（show_card 单独成块、不在步骤列表里）——
 * 没有卡片那一步就不知道卡片引用了哪几次计算，同一个指标算了两次（本周、上周）时只剩最后一次（真实复测 r3 q7）。被后来的卡片换掉的不算。
 */
export function turnSteps(items: readonly TurnItem[]): Step[] {
  return items.flatMap((i) => (i.type === "steps" ? i.steps : i.type === "card" && !i.superseded ? [i.step] : []));
}

/** 排名只比了有意义的样本时，回答下面的下一步：「看 39 个没有转化价值的广告活动」（点一下就是一句普通消息） */
export function sampleNextSteps(views: readonly AssumptionView[], loc: Locale = locale()): { label: string; prompt: string }[] {
  return views.flatMap((v) => {
    const a = v.source;
    if (a.kind !== "sample" || !a.zeroNumerator || a.all) return [];
    const p = { n: a.zeroNumerator.toLocaleString(LOCALE_TAG[loc]), numerator: a.numerator, dimension: a.dimension };
    return [{ label: translate(loc, msg("看 {n} 个没有{numerator}的{dimension}"), p), prompt: translate(loc, msg("把刚才排名时没比的、没有{numerator}的 {n} 个{dimension}列出来"), p) }];
  });
}

/** 这一轮的步骤 → 「我替你做了这些选择」的几行（没有选择时空数组） */
export function turnAssumptions(steps: Step[], loc: Locale = locale()): AssumptionView[] {
  const calls: TrustCall[] = steps.map((s) => ({ id: s.id, tool: s.toolName, args: s.args ?? {}, result: s.result, details: s.details, ok: s.status === "done" }));
  return assumptionsOf(calls).map((a) => view(a, loc));
}
