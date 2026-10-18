/**
 * 单指标问数的快速通道（feat/ux-fast-answer，体验北极星「快」）：前后端共用的纯函数。
 *
 * 只认「一个指标 + 一个时间范围（+ 可选一个维度选项的筛选）」这种问法，而且每一部分都要能确定地对上：
 *   - 时间：一个、且只有一个能直接换成期间预设的说法（今天 / 昨天 / 本周 / 上周 / 本月 / 上个月 / 最近 N 天，中英日）；
 *   - 指标：话里出现的指标叫法（标题、标题主干、同义词、译名，「花了」这类花钱的动词）只对上目录里的指标；
 *     对上几个时原样交回，由服务端按口径族判断（同一族、话里指明了口径才算一个）——ROAS 有两种口径就退回原路径先问；
 *   - 筛选：最多一个维度选项（「Meta」）；两个以上（「Meta 和 Google」）退回；
 *   - 其余的字只能是问数的虚词（「是多少」「how much」「いくら」）：多出任何别的词（每天、各、按、为什么、最差、活动名……）都退回。
 * 认不出就返回 { ok: false, reason }，照原路径交给模型（模型先规划、该问就问）。
 *
 * 另有：期间的说法（卡片副标题、下一步建议的句子）与回答下面「顺手的下一步」的确定规则（fastNextSteps）。
 * 文案是 msg() 源文案，按提问的语言 translate（译文在 shared/i18n/locales/{en,ja}/fastAnswer.ts）。
 */
import { cnNumber } from "./ontology/normalize-text.ts";
import { msg, translate, type Locale } from "./i18n/index.ts";

/** 运行事件：快速通道的卡片出来了（首个有用内容的时间、下一步建议）；会话详情的 runs[].fast 也是它 */
export const FAST_ANSWER_EVENT = "fast_answer";

export type FastPeriod = "today" | "yesterday" | "this_week" | "last_week" | "this_month" | "last_month" | `last_${number}_days`;

/** 目录里的一个指标（服务端按本体生成；测试直接写） */
export type FastMetricEntry = {
  /** 指标全名 */
  name: string;
  /** 用户嘴里的叫法：标题、标题主干、同义词、译名 */
  terms: string[];
  /** 口径的叫法（「平台口径」「platform-reported」）：只在这个指标也被说到时算这句话里的一部分 */
  qualifiers?: string[];
  /** 花钱类指标：「花了 / spent / 使った」也算说到它 */
  spendVerb?: boolean;
  /** 能筛选的维度选项（单选属性的选项） */
  options?: FastOption[];
};
export type FastOption = { dimension: string; value: string; label: string };

export type FastRecognition =
  /** periodText：这句话里说时间的那几个字（规范化后的原文片段；代答的 compute_metric 写进 periodQuote） */
  | { ok: true; metrics: string[]; period: FastPeriod; periodText: string; filter?: FastOption }
  | { ok: false; reason: "empty" | "too_long" | "no_period" | "multi_period" | "no_metric" | "multi_filter" | "extra_words"; detail?: string };

/** 一句话最多这么多字（规范化之后）：再长就不是「一个指标 + 一个时间」的简单问法 */
export const FAST_TEXT_MAX = 60;
/** 最近 N 天的 N 最多到这么大（再长的段交给模型） */
const LAST_N_MAX = 90;

type Span = { from: number; to: number };
type Hit = Span & { metric: string };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ASCII_WORD = /^[a-z0-9 ._'-]+$/;
const norm = (s: string) => String(s ?? "").normalize("NFKC").toLowerCase();

/**
 * 叫法在这句话里出现的位置（规范化后的文字上）：纯英文 / 数字按整词（「roi」不认「roic」），空格可有可无；
 * 含中日文的逐字可夹空白（「平台 ROAS」也认「平台ROAS」），两头是英文字母时同样要整词。
 */
export function termSpans(hay: string, term: string): Span[] {
  const t = norm(term).trim();
  if ([...t.replace(/\s+/g, "")].length < 2) return [];
  // 快筛：第一个字都不在话里就不用编正则（叫法多了以后——本体的各语言叫法——识别仍是毫秒级）
  if (!hay.includes([...t][0])) return [];
  let body: string;
  if (ASCII_WORD.test(t)) body = t.split(/\s+/).map(esc).join("\\s*");
  else body = [...t.replace(/\s+/g, "")].map(esc).join("\\s*");
  const head = /^[a-z0-9]/.test(t) ? "(?<![a-z0-9])" : "";
  const tail = /[a-z0-9]$/.test(t) ? "(?![a-z0-9])" : "";
  const re = new RegExp(head + body + tail, "g");
  const out: Span[] = [];
  for (const m of hay.matchAll(re)) if (m[0].length) out.push({ from: m.index!, to: m.index! + m[0].length });
  return out;
}

// i18n-ignore：按用户的话认期间（三语）（快路：没命中只会变慢，交给模型照常做）
const PERIOD_RULES: { re: RegExp; period: (m: RegExpMatchArray) => FastPeriod | null }[] = [
  { re: /今天|今日|本日|きょう|(?<![a-z])today(?![a-z])/g, period: () => "today" },
  { re: /(?<!前)昨天|昨日|きのう|(?<![a-z])yesterday(?![a-z])/g, period: () => "yesterday" },
  { re: /本周|这周|這週|这个星期|這個星期|本星期|这礼拜|今週|(?<![a-z])this\s+week(?![a-z])/g, period: () => "this_week" },
  { re: /(?<!上)上一?个?(?:周|星期|礼拜)(?!末)|上週|先週|(?<![a-z])(?:last|previous)\s+week(?![a-z])/g, period: () => "last_week" },
  { re: /本月|这个?月|這個月|今月|(?<![a-z])this\s+month(?![a-z])/g, period: () => "this_month" },
  { re: /(?<!上)上一?个?月|先月|(?<![a-z])(?:last|previous)\s+month(?![a-z])/g, period: () => "last_month" },
  {
    re: /(?:最近|过去|過去|近|直近)\s*(\d{1,3}|[一二两三四五六七八九十]+)\s*(?:天|日間|日)|(?<![a-z])(?:the\s+)?(?:last|past|previous)\s+(\d{1,3})\s+days?(?![a-z])/g,
    period: (m) => {
      const raw = m[1] ?? m[2] ?? "";
      const n = /^\d+$/.test(raw) ? Number(raw) : cnNumber(raw);
      return n && n >= 1 && n <= LAST_N_MAX ? (`last_${n}_days` as FastPeriod) : null;
    },
  },
];

/** 期间以外、又像是在说时间的词：有就不是这几个预设能表达的（上上周、前天、去年、双 11、10 月……） */
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const OTHER_TIME = /上上|前天|大前天|明天|后天|下周|下个?月|去年|今年|明年|季度|半年|年初|年底|月初|月底|周末|工作日|节假日|双\s*1\s*1|双十一|618|黑五|一昨日|明日|来週|来月|去年|今年|四半期|(?<![a-z])(?:tomorrow|quarter|ytd|mtd|weekend|year)(?![a-z])/;

/** 「花了 / spent / 使った」：花钱类指标 */
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const SPEND_VERB = /花了|花掉了?|消耗了|(?<![a-z])(?:spent|spend|spending)(?![a-z])|使った|使いました|かかった|かかりました/g;

/**
 * 问数的虚词：去掉它们之后应该什么都不剩。只放不改变问题意思的词——「每 / 各 / 按 / 比 / 最 / 和」这类会改意思的都不放，
 * 「上 / 下 / 前」这类单字也不放（会把「上上周」剩下的「上」吃掉）。
 */
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const FILLERS_CJK = [
  "截至目前", "目前为止", "到现在为止", "到目前为止", "一共是", "总共是", "一共花了", "是多少", "有多少", "多少钱", "花多少", "多少", "一共", "总共", "合计", "总计", "共计", "总额",
  "整体", "全部", "到现在", "为止", "截至", "截止", "目前", "我们", "咱们", "帮我", "给我", "请问", "麻烦", "查一下", "查下", "查查", "看一下", "看下", "看看",
  "算一下", "算下", "算算", "告诉我", "一下", "广告", "投放", "金额", "块钱",
  "どのくらい", "どれくらい", "どれだけ", "いくら", "でしたか", "ですか", "でした", "です", "だった", "ました", "教えて", "ください", "下さい", "知りたい", "合計", "全体", "総額", "広告", "とは", "って",
  "总", "共", "是", "了", "的", "呢", "吗", "呀", "啊", "吧", "钱", "元", "块", "我", "请", "查", "看", "在", "里",
  "は", "の", "を", "が", "で", "に", "も", "か", "ね", "よ", "円",
].sort((a, b) => b.length - a.length);
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const FILLERS_EN = [
  "how", "much", "many", "what", "what's", "whats", "is", "are", "was", "were", "did", "do", "does", "we", "our", "i", "my", "the", "a", "an", "in", "on", "for", "total", "overall",
  "so", "far", "to", "date", "been", "has", "have", "us", "me", "tell", "show", "give", "please", "can", "you", "ads", "ad", "advertising", "of", "at", "it", "its", "it's", "there", "get", "s",
];
const FILLER_EN_RE = new RegExp(`(?<![a-z0-9'])(?:${FILLERS_EN.map(esc).join("|")})(?![a-z0-9'])`, "g");

/** 把这些位置换成空格（长度不变，位置照旧） */
function blank(s: string, spans: Span[]): string {
  let out = s;
  for (const sp of spans) out = out.slice(0, sp.from) + " ".repeat(sp.to - sp.from) + out.slice(sp.to);
  return out;
}
const inside = (a: Span, b: Span) => a.from >= b.from && a.to <= b.to && (a.from !== b.from || a.to !== b.to);
const overlaps = (a: Span, b: Span) => a.from < b.to && b.from < a.to;

/** 认一句话：一个时间 + 指标（可能几个同族的）+ 可选一个选项筛选；多出别的词就退回 */
export function recognizeFastQuestion(text: string, catalog: FastMetricEntry[]): FastRecognition {
  const t = norm(text).trim();
  if (!t) return { ok: false, reason: "empty" };
  if (t.replace(/\s+/g, "").length > FAST_TEXT_MAX) return { ok: false, reason: "too_long" };
  if (OTHER_TIME.test(t)) return { ok: false, reason: "multi_period", detail: OTHER_TIME.exec(t)?.[0] };

  // 时间
  const periodHits: (Span & { period: FastPeriod | null })[] = [];
  for (const r of PERIOD_RULES) for (const m of t.matchAll(r.re)) periodHits.push({ from: m.index!, to: m.index! + m[0].length, period: r.period(m) });
  if (!periodHits.length) return { ok: false, reason: "no_period" };
  const periods = new Set(periodHits.map((h) => h.period));
  if (periods.has(null)) return { ok: false, reason: "no_period", detail: "unsupported range" };
  if (periods.size > 1) return { ok: false, reason: "multi_period", detail: [...periods].join(",") };
  const period = periodHits[0].period!;

  // 指标（时间说法里的字不算：「今日」里没有指标）
  let hits: Hit[] = [];
  for (const e of catalog) for (const term of e.terms) for (const s of termSpans(t, term)) if (!periodHits.some((p) => overlaps(p, s))) hits.push({ ...s, metric: e.name });
  for (const m of t.matchAll(SPEND_VERB)) for (const e of catalog) if (e.spendVerb) hits.push({ from: m.index!, to: m.index! + m[0].length, metric: e.name });
  // 被另一个指标更长的叫法整个包住的不算（「点击率」里的「点击」）
  hits = hits.filter((h) => !hits.some((o) => o.metric !== h.metric && inside(h, o)));
  const metrics = [...new Set(hits.map((h) => h.metric))];
  if (!metrics.length) return { ok: false, reason: "no_metric" };
  const said = new Set(metrics);
  const qualifierSpans: Span[] = [];
  for (const e of catalog) if (said.has(e.name)) for (const q of e.qualifiers ?? []) qualifierSpans.push(...termSpans(t, q));

  // 选项筛选（说到的指标能筛的维度选项）
  const optionHits: (Span & { option: FastOption })[] = [];
  for (const e of catalog)
    if (said.has(e.name))
      for (const o of e.options ?? [])
        for (const w of new Set([o.label, o.value]))
          for (const s of termSpans(t, w)) if (![...hits, ...periodHits].some((x) => overlaps(x, s))) optionHits.push({ ...s, option: o });
  const options = new Map(optionHits.map((h) => [`${h.option.dimension}\u0000${h.option.value}`, h.option]));
  if (options.size > 1) return { ok: false, reason: "multi_filter", detail: [...options.values()].map((o) => o.label).join(",") };

  // 剩下的只能是虚词
  let rest = blank(t, [...periodHits, ...hits, ...qualifierSpans, ...optionHits]);
  rest = rest.replace(FILLER_EN_RE, " ");
  for (const f of FILLERS_CJK) rest = rest.split(f).join(" ");
  rest = rest.replace(/[\s\p{P}\p{S}]+/gu, "");
  if (rest) return { ok: false, reason: "extra_words", detail: rest.slice(0, 40) };
  const filter = [...options.values()][0];
  return { ok: true, metrics, period, periodText: t.slice(periodHits[0].from, periodHits[0].to), ...(filter ? { filter } : {}) };
}

// ---------------------------------------------------------------- 期间的说法

/** 期间的说法（按提问的语言） */
export function periodPhrase(period: FastPeriod, lang: Locale): string {
  const n = /^last_(\d+)_days$/.exec(period)?.[1];
  if (n) return translate(lang, msg("fast-period::最近 {n} 天"), { n });
  const words: Record<string, string> = {
    today: msg("fast-period::今天"),
    yesterday: msg("fast-period::昨天"),
    this_week: msg("fast-period::本周"),
    last_week: msg("fast-period::上周"),
    this_month: msg("fast-period::本月"),
    last_month: msg("fast-period::上个月"),
  };
  return translate(lang, words[period] ?? period);
}

/** 紧挨着的上一期的说法（「和上上周比」）；本周、本月这种还没过完的不给 */
export function previousPhrase(period: FastPeriod, lang: Locale): string | null {
  const n = /^last_(\d+)_days$/.exec(period)?.[1];
  if (n) return translate(lang, msg("fast-period::再往前 {n} 天"), { n });
  const words: Record<string, string> = { today: msg("fast-period::昨天"), yesterday: msg("fast-period::前天"), last_week: msg("fast-period::上上周"), last_month: msg("fast-period::上上个月") };
  return words[period] ? translate(lang, words[period]) : null;
}

/** 这段期间是不是只有一天 */
export const singleDay = (p: FastPeriod) => p === "today" || p === "yesterday" || p === "last_1_days";

/** 「6/1–6/7」这类日期写法（卡片副标题） */
export function dateSpan(range: { from: string; to: string }): string {
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return range.from === range.to ? md(range.from) : `${md(range.from)}–${md(range.to)}`;
}

// ---------------------------------------------------------------- 回答下面的下一步

/** 点一下就发出的一句话 */
export type FastNextStep = { label: string; prompt: string };

/** 生成下一步要用的东西：都是服务端按本体与这次的参数确定地给出的（显示名已按提问的语言） */
export type FastNextInput = {
  lang: Locale;
  period: FastPeriod;
  /** 指标的显示名 */
  metric: string;
  /** 筛选的选项显示名（「Meta」） */
  filter?: string;
  /** 能拆开的维度（这次没筛的）：对象维度（广告活动）在前，选项维度（渠道）在后 */
  breakdowns: { name: string; title: string }[];
  /** 本体里有目标类背景信息 */
  hasGoal?: boolean;
};

/**
 * 2–3 条顺手的下一步（规则，不让模型写）：
 *   1. 拆开：按第一个还没用上的维度（广告活动优先）——「按活动拆开」；
 *   2. 走势：多天的期间看每天；只有一天的看最近 7 天每天；
 *   3. 对比：本体里有目标就「和目标比」，否则和紧挨着的上一期比（本周、本月还没过完，不给）。
 */
export function fastNextSteps(o: FastNextInput): FastNextStep[] {
  const { lang } = o;
  const p = { period: periodPhrase(o.period, lang), metric: o.filter ? translate(lang, msg("{filter} {metric}"), { filter: o.filter, metric: o.metric }) : o.metric };
  const out: FastNextStep[] = [];
  const push = (label: string, prompt: string) => out.push({ label: spaced(label, lang), prompt: spaced(prompt, lang) });
  const dim = o.breakdowns[0];
  if (dim) push(translate(lang, msg("按{dim}拆开"), { dim: dim.title }), translate(lang, msg("把{period}的{metric}按{dim}拆开看看"), { ...p, dim: dim.title }));
  if (singleDay(o.period)) push(translate(lang, msg("最近 7 天的走势")), translate(lang, msg("最近 7 天每天的{metric}"), { metric: p.metric }));
  else push(translate(lang, msg("每天的走势")), translate(lang, msg("{period}每天的{metric}"), p));
  const prev = previousPhrase(o.period, lang);
  if (o.hasGoal) push(translate(lang, msg("和目标比")), translate(lang, msg("{period}的{metric}和目标比怎么样"), p));
  else if (prev) push(translate(lang, msg("和{prev}比"), { prev }), translate(lang, msg("{period}的{metric}和{prev}比怎么样"), { ...p, prev }));
  return out.slice(0, 3);
}

/**
 * 中日文里汉字 / 假名和英文、数字挨着时补一个半角空格（「上周的 Meta 花费」「Meta の広告費」）：
 * 与界面其余文案的写法一致（docs/copy-style.md 日文第 9 条）；英文原样
 */
function spaced(s: string, lang: Locale): string {
  if (lang === "en") return s;
  const cjk = "\\u3041-\\u30fa\\u30fc-\\u30ff\\u4e00-\\u9fff";
  return s.replace(new RegExp(`([${cjk}])([A-Za-z0-9])`, "g"), "$1 $2").replace(new RegExp(`([A-Za-z0-9%])([${cjk}])`, "g"), "$1 $2");
}

// ---------------------------------------------------------------- 运行事件 / 会话详情里的记录

/** 快速通道这次运行的记录（运行事件 fast_answer 的 data，会话详情 runs[].fast）：首个有用内容（卡片）的时间与下一步 */
export type FastAnswerInfo = { v: 1; firstCardMs: number; nextSteps: FastNextStep[] };

export function parseFastAnswer(x: unknown): FastAnswerInfo | null {
  const o = x as Partial<FastAnswerInfo> | null;
  if (!o || typeof o !== "object" || o.v !== 1 || typeof o.firstCardMs !== "number" || !Array.isArray(o.nextSteps)) return null;
  const steps = o.nextSteps.filter((s): s is FastNextStep => !!s && typeof s.label === "string" && typeof s.prompt === "string" && !!s.label.trim() && !!s.prompt.trim()).slice(0, 3);
  return { v: 1, firstCardMs: Math.max(0, Math.round(o.firstCardMs)), nextSteps: steps };
}

// ---------------------------------------------------------------- 边想边取：宽松识别（只用来推测要取什么，不代答）

/** 宽松识别最多看这么长的话（规范化之后） */
const LOOSE_TEXT_MAX = 200;
// i18n-ignore：按用户的话认意图（三语）（快路：没命中只会变慢，交给模型照常做）
const RANK_INTENT = /最(?:高|低|好|差|多|少|贵|便宜)|排名|排行|前\s*\d+|后\s*\d+|哪个|哪些|哪几|(?<![a-z])(?:top|bottom|best|worst|highest|lowest|rank(?:ing)?)(?![a-z])|ランキング|一番|ワースト|ベスト|どの/;
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const TREND_INTENT = /每天|每日|逐日|走势|趋势|(?<![a-z])(?:daily|trend|per\s+day|by\s+day|day\s+by\s+day)(?![a-z])|日別|毎日|推移/;
// i18n-ignore：同上（快路：没命中只会变慢，交给模型照常做）
const COMPARE_INTENT = /对比|比较|环比|相比|和.{1,12}比|跟.{1,12}比|(?<![a-z])(?:vs\.?|versus|compare[ds]?|compared)(?![a-z])|比べ|前期比|と比/;

// i18n-ignore：同上（「怎么样 / 表现如何」：模型通常和上一期比、再看每天的走势）（快路：没命中只会变慢，交给模型照常做）
const ASSESS_INTENT = /怎么样|怎样|如何|表现|情况|好不好|(?<![a-z])(?:how\s+(?:is|was|are|were|did|does|do)|how's|perform(?:ance|ing)?)(?![a-z])|どう|どんな/;

/** 宽松识别的结果：说到的指标（可能几个、可能跨口径族）、唯一的时间、最多一个选项筛选，以及排名 / 走势 / 对比 / 「怎么样」的意图 */
export type LooseRecognition = { metrics: string[]; period: FastPeriod; periodText: string; filter?: FastOption; rank: boolean; trend: boolean; compare: boolean; assess: boolean };

/**
 * 边想边取（server/engine/prefetch.ts）用的宽松识别：和 recognizeFastQuestion 同一套时间、指标、选项规则，但允许多出别的字
 * （「上个月转化怎么样」「上周 ROAS 最差的 3 个活动」）。认不出唯一的时间或一个指标都没有时 null。
 * 只决定「提前取哪些数」：推测错了只是白取（取到的数不进回答），正确性由模型真正的调用决定。
 */
export function recognizeLoose(text: string, catalog: FastMetricEntry[]): LooseRecognition | null {
  const t = norm(text).trim();
  if (!t || t.replace(/\s+/g, "").length > LOOSE_TEXT_MAX || OTHER_TIME.test(t)) return null;
  const periodHits: (Span & { period: FastPeriod | null })[] = [];
  for (const r of PERIOD_RULES) for (const m of t.matchAll(r.re)) periodHits.push({ from: m.index!, to: m.index! + m[0].length, period: r.period(m) });
  const periods = new Set(periodHits.map((h) => h.period));
  if (periods.size !== 1 || periods.has(null)) return null;
  const period = periodHits[0].period!;
  let hits: Hit[] = [];
  for (const e of catalog) for (const term of e.terms) for (const s of termSpans(t, term)) if (!periodHits.some((p) => overlaps(p, s))) hits.push({ ...s, metric: e.name });
  for (const m of t.matchAll(SPEND_VERB)) for (const e of catalog) if (e.spendVerb) hits.push({ from: m.index!, to: m.index! + m[0].length, metric: e.name });
  hits = hits.filter((h) => !hits.some((o) => o.metric !== h.metric && inside(h, o)));
  const metrics = [...new Set(hits.map((h) => h.metric))];
  if (!metrics.length) return null;
  const said = new Set(metrics);
  const options = new Map<string, FastOption>();
  for (const e of catalog)
    if (said.has(e.name))
      for (const o of e.options ?? [])
        for (const w of new Set([o.label, o.value])) for (const s of termSpans(t, w)) if (![...hits, ...periodHits].some((x) => overlaps(x, s))) options.set(`${o.dimension}\u0000${o.value}`, o);
  const filter = options.size === 1 ? [...options.values()][0] : undefined;
  return { metrics, period, periodText: t.slice(periodHits[0].from, periodHits[0].to), ...(filter ? { filter } : {}), rank: RANK_INTENT.test(t), trend: TREND_INTENT.test(t), compare: COMPARE_INTENT.test(t), assess: ASSESS_INTENT.test(t) };
}
