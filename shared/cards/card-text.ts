// 卡片与正文的对象级核对（2026-10-14 走查 P0-2 / 复测第 13 条）：
//   1. rowLabelProblems：表格卡片一行里写的对象名（文字格）和这一行 $ref 引用的结果行（rows/N）对不上——模型把第 84 行的数挂到了
//      另一个活动名下（卡片 ROAS 2.34、花费 91.53，正文同一个活动却写花费 32.84、转化价值 0）。show_card 当场退回并写明该引用哪一行。
//   2. cardRowFacts + textCardMismatch：正文里提到卡片上某个对象（某一行的名字）时，同一句里的金额 / 小数 / 百分比必须是卡片这一行的数；
//      卡片这一行没取到数（「—」、没找到出处）时正文不能给这一行的数。
//   3. totalMismatch：正文里「合计 / 一共 / total」后面的数必须是算出来的某个数，或卡片某一列的合计（「6 个活动合计约 528」实际 561）。
//   4. topNMismatch：用户问「最差的 3 个」，卡片标题写「Top 7」。
// 纯函数：show_card（server/engine/cards/show-card.ts）与运行保护（server/engine/loop-guard.ts）共用，测试直接加载。
import { dateInZone } from "../ontology/expr.ts";
import { getPointer, isCalc, isRef, splitRef } from "./values.ts";

type Lookup = (stepId: string) => { ok: boolean; value: unknown } | undefined;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s「」『』"'`*_]/g, "");

/** 结果行（compute_metric 的 rows[N]、查询的行）里能当对象名的文字：group 里的 title / 字符串值，行自己的 title / name */
function rowTitles(row: unknown): string[] {
  if (!isObj(row)) return [];
  const out: string[] = [];
  const take = (v: unknown) => {
    if (typeof v === "string" && v.trim()) out.push(v);
    else if (isObj(v) && typeof v.title === "string" && v.title.trim()) out.push(v.title);
  };
  if (isObj(row.group)) for (const v of Object.values(row.group)) take(v);
  take(row.title);
  take(row.name);
  return out;
}

/** 对象名对得上：规范化后相等，或一方包含另一方（卡片里常写短名），短的一方至少 2 个字 */
function sameObject(label: string, titles: string[]): boolean {
  const l = norm(label);
  if (l.length < 2) return true;
  return titles.some((t) => {
    const n = norm(t);
    return n === l || (n.length >= 2 && (n.includes(l) || l.includes(n)));
  });
}

const ROW_REF = /^\/rows\/(\d+)(?:\/|$)/;

/** 一个格子里的 $ref（含 $calc 参数里的）指向的 (stepId, 行号) */
function rowRefsOf(v: unknown, out: { stepId: string; row: number }[], depth = 0): void {
  if (depth > 6) return;
  if (isRef(v)) {
    const { stepId, pointer } = splitRef(v.$ref);
    const m = ROW_REF.exec(pointer);
    if (m) out.push({ stepId, row: Number(m[1]) });
    return;
  }
  if (isCalc(v)) for (const a of Array.isArray(v.$calc.args) ? v.$calc.args : []) rowRefsOf(a, out, depth + 1);
}

export type RowLabelProblem = { row: number; label: string; stepId: string; refRow: number; refTitle: string; suggest: number | null };

/**
 * 表格卡片逐行核对：这一行的数字都引用同一个结果的同一行（rows/N），而这一行写的对象名不是 rows/N 的对象、却是另一行（rows/M）的对象 → 问题。
 * 名字在结果里哪一行都找不到时不算（可能是模型写的说明文字），不误拦。
 */
export function rowLabelProblems(spec: { type: string; data: unknown }, lookup: Lookup): RowLabelProblem[] {
  if (spec.type !== "table" || !isObj(spec.data)) return [];
  const rows = spec.data.rows;
  if (!Array.isArray(rows)) return [];
  const out: RowLabelProblem[] = [];
  rows.forEach((r, i) => {
    if (!isObj(r)) return;
    const refs: { stepId: string; row: number }[] = [];
    const labels: string[] = [];
    for (const v of Object.values(r)) {
      if (typeof v === "string" && /[^\d\s.,%$¥￥€+-]/.test(v)) labels.push(v);
      else rowRefsOf(v, refs);
    }
    if (!refs.length || !labels.length) return;
    // 名字里写了链接名 / 编号（「黑红（boots-reginapro-blackrubyred）」）：逐个引用比对那一行的分组值里有没有它（真实复测 r2 q4b：
    // 一行的几个数引用了不同的结果，库存那一格引用了另一件商品的行，只看「整行引用同一行」时漏掉了）
    const handled = handleProblem(i, labels, refs, lookup);
    if (handled) return void out.push(handled);
    const first = refs[0];
    if (!refs.every((x) => x.stepId === first.stepId && x.row === first.row)) return;
    const s = lookup(first.stepId);
    if (!s?.ok) return;
    const list = getPointer(s.value, "/rows");
    if (!Array.isArray(list) || !list[first.row]) return;
    const titles = rowTitles(list[first.row]);
    if (!titles.length) return;
    for (const label of labels) {
      if (sameObject(label, titles)) continue;
      const exact = list.findIndex((x, j) => j !== first.row && rowTitles(x).some((t) => norm(t) === norm(label)));
      const loose = exact >= 0 ? exact : list.findIndex((x, j) => j !== first.row && rowTitles(x).length > 0 && sameObject(label, rowTitles(x)));
      if (loose < 0) continue;
      out.push({ row: i + 1, label, stepId: first.stepId, refRow: first.row, refTitle: titles[0], suggest: loose });
      break;
    }
  });
  return out;
}

/** 链接名、编号这类标识（带连字符 / 下划线的英数串）：比对对象时最可靠 */
const handleTokens = (s: string): string[] => [...new Set((s.normalize("NFKC").toLowerCase().match(/[a-z0-9][a-z0-9._-]{3,}/g) ?? []).filter((x) => /[-_]/.test(x)).map((x) => x.replace(/[._-]+$/, "")))];

/** 一行的名字里有标识、引用的结果行也有标识、却对不上：指出来，并在同一个结果里找带这个标识的那一行 */
function handleProblem(i: number, labels: string[], refs: { stepId: string; row: number }[], lookup: Lookup): RowLabelProblem | null {
  const wanted = labels.flatMap(handleTokens);
  if (!wanted.length) return null;
  for (const ref of refs) {
    const s = lookup(ref.stepId);
    if (!s?.ok) continue;
    const list = getPointer(s.value, "/rows");
    if (!Array.isArray(list) || !list[ref.row]) continue;
    const titles = rowTitles(list[ref.row]);
    const have = titles.flatMap(handleTokens);
    if (!have.length || wanted.some((w) => have.includes(w))) continue;
    const suggest = list.findIndex((x) => rowTitles(x).flatMap(handleTokens).some((t) => wanted.includes(t)));
    const label = labels.find((l) => handleTokens(l).length) ?? labels[0];
    return { row: i + 1, label, stepId: ref.stepId, refRow: ref.row, refTitle: titles[0], suggest: suggest >= 0 ? suggest : null };
  }
  return null;
}

/**
 * 引用的步骤不是数据（「设置任务标题」这类），编号只差最后一两位的相邻步骤才是取数结果：多半是抄错了编号（真实复测 r2 q7：
 * …96dbc370 与 …96dbc371 只差末位，三次都引用成 370，整列被去掉）。返回每个抄错的步骤和它可能想引用的那个。
 */
export function refNearMisses(spec: { data: unknown }, lookup: (stepId: string) => { ok: boolean; value: unknown; tool?: string } | undefined): { stepId: string; tool: string; suggest: string }[] {
  const refs: { stepId: string; pointer: string }[] = [];
  const walk = (v: unknown, depth = 0): void => {
    if (depth > 8) return;
    if (isRef(v)) return void refs.push(splitRef(v.$ref));
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (isObj(v)) for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(spec.data);
  const out: { stepId: string; tool: string; suggest: string }[] = [];
  for (const { stepId, pointer } of refs) {
    if (out.some((x) => x.stepId === stepId)) continue;
    const s = lookup(stepId);
    if (!s?.ok || getPointer(s.value, pointer) !== undefined) continue;
    // 引用的本来就是数据结果（只是行号越界之类）：不猜
    if (isObj(s.value) && ("rows" in s.value || "total" in s.value)) continue;
    for (const near of neighbourIds(stepId)) {
      const n = lookup(near);
      const v = n?.ok ? getPointer(n.value, pointer) : undefined;
      if (typeof v === "number" || (v === null && n)) {
        out.push({ stepId, tool: s.tool ?? "", suggest: near });
        break;
      }
    }
  }
  return out;
}

/** 编号末尾的十六进制 / 数字部分 ±1…±3 */
function neighbourIds(id: string): string[] {
  const m = /^(.*?)([0-9a-f]{1,12})$/i.exec(id);
  if (!m) return [];
  const [, head, tail] = m;
  const n = parseInt(tail, 16);
  if (!Number.isFinite(n)) return [];
  const out: string[] = [];
  for (const d of [1, -1, 2, -2, 3, -3]) {
    const x = n + d;
    if (x < 0) continue;
    const t = x.toString(16).padStart(tail.length, "0");
    if (t.length !== tail.length) continue;
    out.push(head + (tail === tail.toUpperCase() && /[A-F]/.test(tail) ? t.toUpperCase() : t));
  }
  return out;
}

/** 给模型看的退回说明（show_card 抛错用） */
export function rowLabelRefusal(ps: RowLabelProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = ps.slice(0, 8).map((p) => `第 ${p.row} 行写的是「${p.label}」，但这一行的数引用的是 ${p.stepId}#/rows/${p.refRow}（那一行是「${p.refTitle}」）${p.suggest !== null ? `；「${p.label}」在 rows/${p.suggest}` : ""}`);
  // i18n-ignore：同上
  return `卡片里的对象名和引用的结果行对不上，数字会挂到别的对象名下：\n${lines.join("\n")}\n改法：每一行的 $ref 都指向这个对象自己那一行（rows/行号 以结果里的顺序为准），对象名照那一行的名字写，再用同一个标题重新调用 show_card。正文里这些对象的数字也以引用的那一行为准。`;
}

// ---------------------------------------------------------------- 卡片上的对象与它们的数

export type CardRowFacts = { label: string; numbers: number[]; missing: boolean };
export type CardFacts = { title: string; rows: CardRowFacts[]; columnSums: number[]; numbers: number[] };

const NUMERIC = new Set(["number", "currency", "percent"]);
const cellText = (v: unknown): string => (typeof v === "string" ? v : isObj(v) && typeof v.title === "string" ? v.title : "");

/** 解析后的表格卡片 → 每一行的对象名（第一列文字列）与这一行的数；没核对上（unverified）或空的数字格算「缺数」 */
export function cardFactsOf(card: { type: string; title: string; data: unknown }, unverified: readonly string[]): CardFacts | null {
  if (card.type !== "table" || !isObj(card.data)) return null;
  const cols = Array.isArray(card.data.columns) ? (card.data.columns as { key: string; type?: string }[]) : [];
  const rows = Array.isArray(card.data.rows) ? (card.data.rows as Record<string, unknown>[]) : [];
  const textCol = cols.find((c) => !NUMERIC.has(c.type ?? "text"));
  const numCols = cols.filter((c) => NUMERIC.has(c.type ?? ""));
  if (!textCol || !numCols.length) return null;
  const bad = new Set(unverified);
  const sums = numCols.map(() => 0);
  const facts: CardRowFacts[] = [];
  rows.forEach((r, i) => {
    const label = cellText(r?.[textCol.key]).trim();
    const numbers: number[] = [];
    let missing = false;
    numCols.forEach((c, k) => {
      const v = r?.[c.key];
      if (typeof v === "number" && Number.isFinite(v) && !bad.has(`data/rows/${i}/${c.key}`)) {
        numbers.push(v);
        sums[k] += v;
      } else missing = true;
    });
    if (label) facts.push({ label, numbers, missing });
  });
  return { title: card.title, rows: facts, columnSums: sums, numbers: facts.flatMap((f) => f.numbers) };
}

// ---------------------------------------------------------------- 正文里的数

/** 正文一段里「像数值」的数：带币种、带小数点、带百分号或「万 / 千 / k」的；日期、时间、序号、编号不算 */
export function quantitiesIn(text: string): { value: number; percent: boolean; raw: string }[] {
  const t = text
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, " ")
    .replace(/\b\d{1,2}[/:]\d{1,2}\b/g, " ")
    .replace(/\d{6,}/g, " ");
  const out: { value: number; percent: boolean; raw: string }[] = [];
  const re = /([$¥￥€]|US\$|USD|CNY|JPY)?\s*(-?\d[\d,]*(?:\.\d+)?)\s*(万|千|[kK](?![a-zA-Z])|%|％)?/g;
  for (let m: RegExpExecArray | null; (m = re.exec(t)); ) {
    const [raw, cur, num, unit] = m;
    const hasDot = num.includes(".");
    if (!cur && !hasDot && !unit) continue;
    let value = Number(num.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    if (unit === "万") value *= 10_000;
    else if (unit === "千" || unit === "k" || unit === "K") value *= 1000;
    out.push({ value, percent: unit === "%" || unit === "％", raw: raw.trim() });
  }
  return out;
}

/** 显示精度下相等：按正文写的位数四舍五入后相等，或相对差 ≤ 0.5%（「约 560」对 561.2） */
function closeTo(q: { value: number; percent: boolean; raw: string }, n: number, rel = 0.005): boolean {
  const cands = q.percent ? [n, n * 100] : [n];
  const dec = (/\.(\d+)/.exec(q.raw.replace(/[^\d.]/g, ""))?.[1].length ?? 0);
  return cands.some((c) => {
    if (Math.abs(Number(c.toFixed(dec)) - q.value) < 1e-9) return true;
    const scale = Math.max(Math.abs(c), Math.abs(q.value));
    return scale === 0 ? true : Math.abs(c - q.value) / scale <= rel;
  });
}

/** 正文切成句（换行、句号、分号；列表项各算一句） */
const sentences = (text: string) => text.split(/\n+|(?<=[。！？!?；;])/u).map((s) => s.trim()).filter(Boolean);

/**
 * 正文里关于卡片对象的数和卡片对不上：一句话里只提到卡片上的一个对象时，这句话里的数值都要是卡片这一行的数；
 * 卡片这一行缺数（「—」）时这句话不能给数。返回第一处对不上的句子；都对得上返回 null。
 */
export function textCardMismatch(text: string, cards: readonly CardFacts[]): { sentence: string; label: string } | null {
  const rows = cards.flatMap((c) => c.rows).filter((r) => norm(r.label).length >= 2);
  if (!rows.length) return null;
  for (const s of sentences(text)) {
    const ns = norm(s);
    const hits = rows.filter((r) => ns.includes(norm(r.label)));
    // 同一个名字在几张卡片上：数取并集
    const labels = [...new Set(hits.map((h) => norm(h.label)))];
    if (labels.length !== 1) continue;
    const same = hits.filter((h) => norm(h.label) === labels[0]);
    // 去掉对象名本身（名字里可能带数字）再找数
    let rest = s;
    for (const h of same) rest = rest.split(h.label).join(" ");
    const qs = quantitiesIn(rest);
    if (!qs.length) continue;
    const pool = same.flatMap((h) => h.numbers);
    const missing = same.every((h) => h.missing);
    for (const q of qs) {
      if (pool.some((n) => closeTo(q, n))) continue;
      if (missing || pool.length) return { sentence: s, label: same[0].label };
    }
  }
  return null;
}

// i18n-ignore：按回答文字认合计
const TOTAL_WORD = /合计|总计|共计|一共|加起来|总共|in total|\btotal\b|combined|合計|合わせて/i;

/**
 * 正文里的合计数：句子里有「合计 / 一共 / total」且不是在说卡片上的某一个对象时，紧跟合计词之后的数值必须是算出来的某个数
 * （pool：这次运行 compute_metric 结果里的数）、卡片上的某个数，或卡片某一列的合计。
 */
export function totalMismatch(text: string, cards: readonly CardFacts[], pool: readonly number[]): { sentence: string } | null {
  if (!cards.length) return null;
  const known = [...pool, ...cards.flatMap((c) => [...c.numbers, ...c.columnSums])];
  for (const s of sentences(text)) {
    const at = s.search(TOTAL_WORD);
    if (at < 0) continue;
    const qs = quantitiesIn(s.slice(at));
    if (!qs.length) continue;
    const q = qs[0];
    if (!known.some((n) => closeTo(q, n, 0.01))) return { sentence: s };
  }
  return null;
}

// i18n-ignore：按问题文字认「前 N / 最差 N 个」
const ASK_N = /(?:前|最[差好高低大小多少]的?|排名靠[前后]的?|top|worst|best|bottom|ワースト|トップ|上位|下位)\s*(\d{1,2})\s*(?:个|名|位|条|家|件|つ)?/i;
// i18n-ignore：同上
const CARD_N = /(?:top|前|worst|bottom|ワースト|トップ|上位|下位)\s*(\d{1,2})/i;

/** 用户问「最差的 3 个」，卡片标题却写「Top 7」：返回 { asked, shown }；问题里没有 N 或标题没写 N 时 null */
export function topNMismatch(question: string, cards: readonly { title: string }[]): { asked: number; shown: number } | null {
  const a = ASK_N.exec(question);
  if (!a) return null;
  const asked = Number(a[1]);
  for (const c of cards) {
    const m = CARD_N.exec(c.title);
    if (m && Number(m[1]) !== asked) return { asked, shown: Number(m[1]) };
  }
  return null;
}

// ---------------------------------------------------------------- 列名里的时间和引用的期间对不上

export type PeriodLabelProblem = { label: string; stepId: string; period: string; suggest: string; suggestPeriod: string };

type Period = { from: string; to: string };
const DAY = 86_400_000;
const dayNum = (ymd: string) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / DAY);
const ymdOf = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
const md = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
const periodText = (p: Period) => (p.from === p.to ? md(p.from) : `${md(p.from)}–${md(p.to)}`);

type LabelWord = "week0" | "week1" | "week2" | "month0" | "month1" | "day0" | "day1";
type LabelTime = { kind: "words"; word: LabelWord } | { kind: "dates"; from: string; to: string };

const WORDS: [RegExp, LabelWord][] = [
  [/上上周|上上週|前前週|two weeks ago/i, "week2"],
  [/上周|上週|上星期|先週|last week/i, "week1"],
  [/本周|本週|这周|這週|这星期|今週|this week/i, "week0"],
  [/上个月|上個月|上月|先月|last month/i, "month1"],
  [/本月|这个月|這個月|今月|this month/i, "month0"],
  [/昨天|昨日|yesterday/i, "day1"],
  [/今天|今日|today/i, "day0"],
];

/** 列名 / 系列名里写的时间：具体日期段（10/5–10/11、10月5日-11日）优先，否则唯一一个相对说法（上周 / 本周…）；写了两种以上的不认 */
function labelTime(label: string): LabelTime | null {
  const s = label.normalize("NFKC");
  const m = /(\d{1,2})\s*[/月.]\s*(\d{1,2})\s*日?\s*[–—~〜\-至到]\s*(?:(\d{1,2})\s*[/月.]\s*)?(\d{1,2})\s*日?/.exec(s);
  if (m) {
    const pad = (n: string) => n.padStart(2, "0");
    return { kind: "dates", from: `${pad(m[1])}-${pad(m[2])}`, to: `${pad(m[3] ?? m[1])}-${pad(m[4])}` };
  }
  let found: LabelTime | null = null;
  let rest = s;
  for (const [re, word] of WORDS) {
    if (!re.test(rest)) continue;
    if (found) return null;
    found = { kind: "words", word };
    rest = rest.replace(new RegExp(re.source, "gi"), " ");
  }
  return found;
}

/** 这次结果的期间和时间说法对得上吗；结果没有期间 / 取数时间时不判断（null） */
function periodMatches(t: LabelTime, v: unknown): boolean | null {
  if (!isObj(v) || !isObj(v.period)) return null;
  const p = v.period as Partial<Period>;
  const ok = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x);
  if (!ok(p.from) || !ok(p.to)) return null;
  if (t.kind === "dates") return p.from.slice(5) === t.from && p.to.slice(5) === t.to;
  if (typeof v.fetchedAt !== "number") return null;
  let today: string;
  try {
    today = dateInZone(v.fetchedAt, typeof v.timezone === "string" && v.timezone ? v.timezone : "UTC");
  } catch {
    return null;
  }
  const n = dayNum(today);
  const w = t.word;
  if (w === "day0" || w === "day1") {
    const d = ymdOf(n - (w === "day1" ? 1 : 0));
    return p.from === d && p.to === d;
  }
  if (w === "month0" || w === "month1") {
    const [y, mo] = today.split("-").map(Number);
    const first = w === "month0" ? `${y}-${String(mo).padStart(2, "0")}-01` : mo === 1 ? `${y - 1}-12-01` : `${y}-${String(mo - 1).padStart(2, "0")}-01`;
    return p.from === first;
  }
  const back = w === "week0" ? 0 : w === "week1" ? 7 : 14;
  const dow = new Date(n * DAY).getUTCDay(); // 0 = 周日
  // 周一开始与周日开始都认（周起始日跟着工作空间设置走）
  const starts = [n - ((dow + 6) % 7) - back, n - dow - back].map(ymdOf);
  return starts.includes(p.from);
}

/** 一个值（含 $calc 参数）里引用到的步骤 */
function stepIdsIn(v: unknown, out: Set<string>, depth = 0): void {
  if (depth > 8) return;
  if (isRef(v)) return void out.add(splitRef(v.$ref).stepId);
  if (isCalc(v)) for (const a of Array.isArray(v.$calc.args) ? v.$calc.args : []) stepIdsIn(a, out, depth + 1);
}

/**
 * 卡片逐列核对时间：列名（表格列、图表系列、指标卡 / 对比卡的标签）写了「上周 / 本周 / 10/5–10/11」，这一列引用的那次计算却是别的期间，
 * 而卡片引用的另一次计算正好是这个期间 → 两列引用换了（真实复测 r3 q7：「上周」列引用的是本周 10/12–10/16，「本周」列引用的是上周）。
 * 找不到对得上的另一次计算时不报（不误拦只写了一个时间段的卡片）。
 */
export function periodLabelProblems(spec: { type: string; data: unknown; sources?: { stepId: string }[] }, lookup: Lookup): PeriodLabelProblem[] {
  if (!isObj(spec.data)) return [];
  const d = spec.data;
  const groups: { label: string; ids: Set<string> }[] = [];
  const rows = Array.isArray(d.rows) ? d.rows.filter(isObj) : [];
  const cols = spec.type === "table" ? d.columns : spec.type === "chart" ? d.series : null;
  if (Array.isArray(cols))
    for (const c of cols) {
      if (!isObj(c) || typeof c.key !== "string" || typeof c.label !== "string") continue;
      const ids = new Set<string>();
      for (const r of rows) stepIdsIn(r[c.key], ids);
      groups.push({ label: c.label, ids });
    }
  if (Array.isArray(d.items))
    for (const it of d.items) {
      if (!isObj(it)) continue;
      if (typeof it.label === "string") {
        const ids = new Set<string>();
        stepIdsIn(it.value, ids);
        groups.push({ label: it.label, ids });
      }
      if (isObj(it.compare) && typeof it.compare.label === "string") {
        const ids = new Set<string>();
        stepIdsIn(it.compare.value, ids);
        groups.push({ label: it.compare.label, ids });
      }
    }
  const all = new Set<string>(spec.sources?.map((s) => s.stepId) ?? []);
  for (const g of groups) for (const id of g.ids) all.add(id);
  const value = (id: string) => {
    const s = lookup(id);
    return s?.ok ? s.value : undefined;
  };
  const out: PeriodLabelProblem[] = [];
  for (const g of groups) {
    const t = labelTime(g.label);
    if (!t) continue;
    for (const id of g.ids) {
      const v = value(id);
      if (periodMatches(t, v) !== false) continue;
      const suggest = [...all].find((x) => x !== id && periodMatches(t, value(x)) === true);
      if (!suggest) continue;
      const pv = (v as { period: Period }).period;
      const ps = (value(suggest) as { period: Period }).period;
      out.push({ label: g.label, stepId: id, period: periodText(pv), suggest, suggestPeriod: periodText(ps) });
      break;
    }
  }
  return out;
}

/** 给模型看的退回说明（show_card 抛错用） */
export function periodLabelRefusal(ps: PeriodLabelProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = ps.slice(0, 8).map((p) => `「${p.label}」这一列引用的是 ${p.stepId}（期间 ${p.period}），应该引用 ${p.suggest}（期间 ${p.suggestPeriod}）`);
  // i18n-ignore：同上
  return `卡片里列名写的时间和引用的那次计算的期间对不上，两段时间的数挂反了：\n${lines.join("\n")}\n改法：每一列的 $ref 都指向和列名同一段时间的那次计算，再用同一个标题重新调用 show_card。正文里两段时间的数也以各自那次计算为准。`;
}
