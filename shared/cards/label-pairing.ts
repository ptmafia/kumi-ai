// 正文里「标签 + 数」的配对（真实复测 r9 q8 / q7）：一句话提到某个行标签（星期几、日期、对象名），又写了几个数时，这几个数要来自同一个标签的行。
// q8「周五——上周 2.78 高于上上周同日 1.97」：1.97 是上上周周二的数；q7「周五 10,948.14 vs 13,070.16」：13,070.16 是上周六的数。
// 只做数字和标签的配对，不判断「唯一」「都」「高于」这类说法。宁可漏报，不要误报：
// - 只看这句话里出现了标签、而这个数正好是某一行（compute_metric 结果的行，按日期或对象分组）的值，且这一行的标签这句话里一个都没提到；
// - 这个数也是合计、分子分母、用户说过的数，或在卡片 / 结果里与这句话提到的标签同一行：不算；
// - 分句里有「最高 / 最低 / 其余 / 除了 / 平均 / 合计」这类跨行的说法，或写了「周一到周三」这样的范围：那一分句不看。
// 纯函数：服务端运行保护（重写提醒里写明那一行的数）与界面共用。

export type LabelledRow = {
  /** 这一行的标签键：wd:5（星期五）、d:10-09（日期）、o:<名字>（对象） */
  keys: string[];
  values: number[];
  /** 提醒里怎么称呼这一行：日期行 { date: "2026-10-09" }，对象行 { name } */
  date?: string;
  name?: string;
  /** 卡片上的行：只用来放行（卡片同一行有这个数就算对得上），不用来判错 */
  card?: boolean;
};

export type LabelMismatch = { raw: string; value: number; sentence: string; actual: LabelledRow[]; expected: LabelledRow[] };

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

const WD_ZH: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
const WD_JA: Record<string, number> = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };
const WD_EN = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const isoDate = (s: unknown): string | undefined => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);
const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const dateKey = (m: number, d: number) => `d:${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const normName = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

function keysOfDate(iso: string): string[] {
  const [, m, d] = iso.split("-").map(Number);
  return [`wd:${weekdayOf(iso)}`, dateKey(m, d)];
}

/** 标签文字（卡片的行名、对象名）→ 键 */
function keysOfLabel(label: string): string[] {
  const t = label.normalize("NFKC").trim();
  if (!t) return [];
  const iso = isoDate(t);
  if (iso) return keysOfDate(iso);
  const found = mentionedKeys(t, { allowRanges: true });
  if (found.size) return [...found];
  return t.length >= 2 ? [`o:${normName(t)}`] : [];
}

/** compute_metric 结果的行 → 带标签的行（按日期或对象分组的才有） */
export function rowsOfResult(v: unknown): LabelledRow[] {
  if (!isObj(v) || !Array.isArray(v.rows)) return [];
  const out: LabelledRow[] = [];
  for (const r of v.rows) {
    if (!isObj(r) || !isObj(r.group)) continue;
    const values = ["value", "numerator", "denominator", "previous"].map((k) => num(r[k])).filter((x): x is number => x !== undefined);
    if (!values.length) continue;
    const keys: string[] = [];
    let date: string | undefined;
    let name: string | undefined;
    for (const g of Object.values(r.group)) {
      const iso = isoDate(g) ?? (isObj(g) ? isoDate(g.id) : undefined);
      if (iso) {
        date ??= iso;
        keys.push(...keysOfDate(iso));
        continue;
      }
      const title = typeof g === "string" ? g : isObj(g) ? [g.title, g.display, g.label, g.name].find((x) => typeof x === "string") : undefined;
      if (typeof title === "string" && title.trim().length >= 2) {
        name ??= title.trim();
        keys.push(`o:${normName(title)}`);
      }
    }
    if (keys.length) out.push({ keys, values, ...(date ? { date } : {}), ...(name ? { name } : {}) });
  }
  return out;
}

/** 卡片（show_card 的 details.card，已解析成数）的表格行 → 带标签的行（只用来放行） */
export function rowsOfCard(details: unknown): LabelledRow[] {
  const card = isObj(details) && isObj(details.card) ? details.card : undefined;
  const data = card && isObj(card.data) ? card.data : undefined;
  if (!data || !Array.isArray(data.rows) || !Array.isArray(data.columns)) return [];
  const textCols = (data.columns as unknown[]).filter((c) => isObj(c) && (c.type === "text" || c.type === "date" || c.type === undefined)).map((c) => String((c as { key: unknown }).key));
  const out: LabelledRow[] = [];
  for (const r of data.rows) {
    if (!isObj(r)) continue;
    const keys = textCols.flatMap((k) => (typeof r[k] === "string" ? keysOfLabel(r[k] as string) : []));
    const values = Object.values(r).map(num).filter((x): x is number => x !== undefined);
    if (keys.length && values.length) out.push({ keys, values, card: true });
  }
  return out;
}

/** 范围写法：「周一到周三」「10/5–10/11」「月〜水」 */
const RANGE_SEP = /\s*(到|至|~|～|〜|–|—|-|ー|から|to|through|thru)\s*/;

/**
 * 一段文字里提到的标签键。日期范围（「10/5–10/11」）是期间的写法，不是行标签：不算；allowRanges 时（卡片行名）照收。
 * 星期：周五、星期五、礼拜五、上周五、周末（周六 + 周日）、金曜、Fri / Friday
 */
export function mentionedKeys(text: string, o: { allowRanges?: boolean; ranged?: Set<string> } = {}): Set<string> {
  const t = text.normalize("NFKC");
  const out = new Set<string>();
  const dateRe = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])|(?<!\d)(\d{1,2})月(\d{1,2})[日号]/g;
  const dates: { at: number; end: number; key: string }[] = [];
  for (const m of t.matchAll(dateRe)) {
    const mo = Number(m[1] ?? m[3]);
    const d = Number(m[2] ?? m[4]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) dates.push({ at: m.index!, end: m.index! + m[0].length, key: dateKey(mo, d) });
  }
  for (let i = 0; i < dates.length; i++) {
    const prev = dates[i - 1];
    const next = dates[i + 1];
    const inRange = (a?: { end: number }, b?: { at: number }) => !!a && !!b && RANGE_SEP.test(t.slice(a.end, b.at)) && t.slice(a.end, b.at).replace(RANGE_SEP, "").trim() === "";
    if (!o.allowRanges && (inRange(prev, dates[i]) || inRange(dates[i], next))) {
      // 范围里的每一天（「10/10–10/11 是高点（13,070.16 / 13,180.71）」）：放行用，不算这句话提到了标签
      if (o.ranged && inRange(dates[i], next)) for (const k of daysBetween(dates[i].key, next!.key)) o.ranged.add(k);
      continue;
    }
    out.add(dates[i].key);
  }
  // 「本周一路走低」「这周一样」里的「周一」不是星期一
  for (const m of t.matchAll(/(?:周|星期|礼拜|週)([日天一二三四五六])(?<!(?:周|週)一(?=[路样直定般共半次]))/g)) out.add(`wd:${WD_ZH[m[1]]}`);
  for (const m of t.matchAll(/([日月火水木金土])曜/g)) out.add(`wd:${WD_JA[m[1]]}`);
  for (const m of t.matchAll(/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|sday|nesday|urday|rsday)?\b\.?/gi)) out.add(`wd:${WD_EN.indexOf(m[1].toLowerCase())}`);
  if (/周末|週末|weekend/i.test(t)) {
    out.add("wd:6");
    out.add("wd:0");
  }
  return out;
}

/** 这个数前面最近提到的标签（从数往前找，第一段能认出标签的文字） */
function nearestKeys(sentence: string, raw: string): Set<string> {
  const i = sentence.indexOf(raw);
  if (i <= 0) return new Set();
  const before = sentence.slice(Math.max(0, i - 80), i);
  for (let start = before.length - 1; start >= 0; start--) {
    const got = mentionedKeys(before.slice(start));
    if (got.size) return got;
  }
  return new Set();
}

/** 「d:10-10」到「d:10-11」之间的每一天（最多 62 天；跨年按同一年算不准时不展开） */
function daysBetween(a: string, b: string): string[] {
  const at = (k: string) => Date.UTC(2001, Number(k.slice(2, 4)) - 1, Number(k.slice(5, 7)));
  const from = at(a);
  const to = at(b);
  if (!(to >= from) || to - from > 62 * 86_400_000) return [];
  const out: string[] = [];
  for (let t = from; t <= to; t += 86_400_000) {
    const d = new Date(t);
    out.push(dateKey(d.getUTCMonth() + 1, d.getUTCDate()));
  }
  return out;
}

/** 分句里有跨行的说法（最高 / 最低 / 其余 / 除了 / 平均 / 合计…）：这个数可以来自别的行，不看 */
const CROSS_ROW = /最高|最低|高点|低点|区间|之间|范围|最多|最少|最大|最小|峰值|高峰|低谷|其余|其他|其它|除了|除去|以外|之外|平均|均值|日均|合计|总计|小计|一共|共计|累计|整周|全周|整段|分别|依次|排名|第一|榜首|垫底|highest|lowest|peak|between|range|most|least|average|avg|total|other|except|apart from|besides|respectively|一番|最も|平均|合計|以外|ほか|他の/i;
/** 写了星期范围（「周一到周三」「月〜水」）：几天合起来说的，不看 */
const WEEKDAY_RANGE = /(?:周|星期|礼拜|週)[日天一二三四五六]\s*(?:到|至|~|～|〜|–|—|-)\s*(?:周|星期|礼拜|週)?[日天一二三四五六]|[日月火水木金土]曜?(?:日)?\s*(?:〜|~|から|–|-)\s*[日月火水木金土]曜?|\b(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*(?:-|–|to|through|thru)\s*(?:sun|mon|tue|wed|thu|fri|sat)/i;

/** 这个数在分句里是门槛或数的范围的一端 */
function nearThreshold(clause: string, raw: string): boolean {
  const i = clause.indexOf(raw);
  if (i < 0) return false;
  const before = clause.slice(Math.max(0, i - 4), i);
  const after = clause.slice(i + raw.length, i + raw.length + 5);
  if (/(跌破|突破|超过|超出|不到|不足|低于|高于|大于|小于|破|过|达到|above|below|over|under|than|以上の|未満の)\s*$/i.test(before)) return true;
  if (/^\s*(以上|以下|以内|上下|左右|附近|之上|之下|未満|超|前後)/.test(after)) return true;
  // 数的范围、并列写的几个数（「2.34–2.83」「13,070.16 / 13,180.71」）
  if (/[\d.]\s*(–|—|-|~|～|〜|至|到|\/)\s*$/.test(before) || /^\s*(–|—|-|~|～|〜|至|到|\/)\s*-?\d/.test(after)) return true;
  return false;
}

export const clauses = (sentence: string) => sentence.split(/[，；;：、]|,(?!\d)|:(?!\d)/u).map((s) => s.trim()).filter(Boolean);

/**
 * 一个数（已在出处池里对得上）在这句话里配错了标签：它正好是某几行的值，这几行的标签这句话里一个都没提到；
 * 这句话提到的标签所在的行（结果或卡片）里都没有这个数；它也不是合计这类不分行的数（free）。返回那几行（actual）与该看的行（expected）
 */
export function labelMismatch(
  q: { raw: string; value: number; approx?: boolean },
  sentence: string,
  clause: string,
  rows: readonly LabelledRow[],
  free: readonly number[],
  same: (n: number) => boolean,
): LabelMismatch | null {
  if (!rows.length) return null;
  if (CROSS_ROW.test(clause) || WEEKDAY_RANGE.test(sentence)) return null;
  // 约数、带万 / 千的数、门槛（「跌破 2.4」「2.5 以上」）、数的范围（「2.34–2.83」「13,070.16 / 13,180.71」）：不是某一行的值
  if (q.approx || /[万千kK]/.test(q.raw) || nearThreshold(clause, q.raw)) return null;
  const ranged = new Set<string>();
  // 这个数所在的分句自己写了标签（「周二 2.37 对 1.97，…，周四 2.00 对 1.97」一句列了七天）：只按这一分句的标签对——整句的标签合起来几乎什么数都放得过
  //（真实复测 r12 q8：「周四 2.00 对 1.97」的 1.97 是周二的数，因为同一句里也写了周二，没拦住）。分句里没有标签时按整句
  const own = mentionedKeys(clause, { ranged });
  const said = own.size ? own : mentionedKeys(sentence, { ranged });
  if (!said.size) return null;
  for (const k of ranged) said.add(k);
  const hit = (r: LabelledRow) => r.values.some(same);
  const saidRow = (r: LabelledRow) => r.keys.some((k) => said.has(k));
  // 这句话提到的标签所在的行（结果或卡片）里有这个数：对得上
  if (rows.some((r) => saidRow(r) && hit(r))) return null;
  const actual = rows.filter((r) => !r.card && hit(r));
  if (!actual.length) return null;
  // 不分行的数（合计、分子分母、用户说的数）也是这个数：不判
  if (free.some(same)) return null;
  // 那几行的标签和这句话提到的标签得是同一类（都按日期 / 星期、或都按对象）：说的是对象、数来自按日期的行，不判
  const kind = (k: string) => (k.startsWith("o:") ? "o" : "t");
  const saidKinds = new Set([...said].map(kind));
  if (!actual.every((r) => r.keys.some((k) => saidKinds.has(kind(k))))) return null;
  // 该看的行：这个数前面最近提到的那个标签（「周五 10,948.14 vs 13,070.16」→ 周五）；找不到时用这句话提到的全部标签
  const near = own.size ? nearestKeys(clause, q.raw) : nearestKeys(sentence, q.raw);
  const expected0 = near.size ? rows.filter((r) => !r.card && r.keys.some((k) => near.has(k))) : [];
  const expected = expected0.length ? expected0 : rows.filter((r) => !r.card && saidRow(r));
  if (!expected.length) return null;
  return { raw: q.raw, value: q.value, sentence, actual, expected };
}

const WD_LABEL = {
  zh: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  ja: ["日", "月", "火", "水", "木", "金", "土"],
};
const fmt = (n: number, decimals: number) => n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: Math.max(decimals, 2) });
function rowName(r: LabelledRow, lang: "zh" | "en" | "ja"): string {
  if (r.date) {
    const [, m, d] = r.date.split("-").map(Number);
    const wd = weekdayOf(r.date);
    return lang === "en" ? `${WD_LABEL.en[wd]} ${m}/${d}` : lang === "ja" ? `${m}/${d}（${WD_LABEL.ja[wd]}）` : `${m}/${d}（${WD_LABEL.zh[wd]}）`;
  }
  return r.name ?? "";
}

/** 提醒里的一句：「1.97 是 9/29（周二）的数；这句话说的那一行：10/2（周五）是 2.40、10/9（周五）是 2.78」 */
export function labelHint(m: LabelMismatch, lang: "zh" | "en" | "ja"): string {
  const actual = [...new Set(m.actual.map((r) => rowName(r, lang)))].slice(0, 3);
  const decimals = /\.(\d+)/.exec(m.raw)?.[1].length ?? 0;
  const exp = m.expected.slice(0, 4).map((r) => `${rowName(r, lang)}${lang === "en" ? " is " : lang === "ja" ? " は " : " 是 "}${fmt(r.values[0], decimals)}`);
  if (lang === "en") return `${m.raw} is the number for ${actual.join(" / ")}, not for the row this sentence talks about: ${exp.join(", ")}`;
  if (lang === "ja") return `${m.raw} は ${actual.join("・")}の数で、この文が指す行の数ではありません：${exp.join("、")}`;
  return `${m.raw} 是 ${actual.join("、")}的数，不是这句话说的那一行：${exp.join("、")}`;
}
