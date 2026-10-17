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
import { TEXT_NUMBER_SOURCE, writtenReadings, type Reading } from "../locale-numbers.ts";
import { durationUnitOf, formatDuration } from "./duration.ts";
import type { PairFacts } from "./compare-facts.ts";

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
/** kpis：指标卡上的每一项（名字、数、单位），正文里同名指标的写法与数值要和它一致（UX 北极星 ②） */
export type CardKpiFacts = { label: string; value: number; unit?: string };
export type CardFacts = { title: string; rows: CardRowFacts[]; columnSums: number[]; numbers: number[]; kpis?: CardKpiFacts[]; /** 两期逐行对比的事实（shared/cards/compare-facts.ts） */ pairs?: PairFacts };

const NUMERIC = new Set(["number", "currency", "percent"]);
const cellText = (v: unknown): string => (typeof v === "string" ? v : isObj(v) && typeof v.title === "string" ? v.title : "");

/** 解析后的表格卡片 → 每一行的对象名（第一列文字列）与这一行的数；没核对上（unverified）或空的数字格算「缺数」 */
export function cardFactsOf(card: { type: string; title: string; data: unknown }, unverified: readonly string[]): CardFacts | null {
  if (card.type === "kpi" && isObj(card.data) && Array.isArray(card.data.items)) {
    const bad = new Set(unverified);
    const kpis = (card.data.items as { label?: unknown; value?: unknown; unit?: unknown }[]).flatMap((it, i) =>
      typeof it?.label === "string" && typeof it.value === "number" && Number.isFinite(it.value) && !bad.has(`data/items/${i}/value`) ? [{ label: it.label, value: it.value, ...(typeof it.unit === "string" ? { unit: it.unit } : {}) }] : [],
    );
    return kpis.length ? { title: card.title, rows: [], columnSums: [], numbers: kpis.map((k) => k.value), kpis } : null;
  }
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

/** 正文里的一个数：value 是主读法；readings 是各地写法下的全部读法（「1.234」= 1.234 或 1234，「12,5」= 12.5），核对时任何一种对得上都算对 */
export type TextQuantity = { value: number; percent: boolean; raw: string; readings: { value: number; decimals: number }[] };

/**
 * 正文一段里「像数值」的数：带币种、带小数、带百分号或「万 / 千 / k」的；日期、时间、序号、编号不算。
 * 数的写法按各地习惯认（1,234.56 / 1.234,56 / 1 234,56 / 12,5 %，shared/locale-numbers.ts），不看回答是什么语言。
 */
export function quantitiesIn(text: string): TextQuantity[] {
  const t = text
    .replace(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g, " ")
    .replace(/\b\d{1,2}[/:]\d{1,2}\b/g, " ")
    .replace(/\d{6,}/g, " ");
  const out: TextQuantity[] = [];
  const re = new RegExp(String.raw`([$¥￥€£₩]|US\$|R\$|USD|CNY|JPY|EUR)?\s*(?<![\d.,])(-?${TEXT_NUMBER_SOURCE})\s*(万|千|[kK](?![a-zA-Z])|%|％)?`, "g");
  for (let m: RegExpExecArray | null; (m = re.exec(t)); ) {
    const [raw, cur, num, unit] = m;
    const rs = writtenReadings(num);
    if (!rs.length) continue;
    // 主读法带小数（「12.5」「12,5」「1.234」）才算像数值的数（「1,234」这种整数和以前一样要带币种或单位）
    if (!cur && !rs[0].decimals && !unit) continue;
    const mult = unit === "万" ? 10_000 : unit === "千" || unit === "k" || unit === "K" ? 1000 : 1;
    const readings = rs.map((r: Reading) => ({ value: r.value * mult, decimals: r.decimals }));
    out.push({ value: readings[0].value, percent: unit === "%" || unit === "％", raw: raw.trim(), readings });
  }
  return out;
}

/** 显示精度下相等：按正文写的位数四舍五入后相等，或相对差 ≤ 0.5%（「约 560」对 561.2）；正文的数有几种读法时任何一种对上都算 */
function closeTo(q: TextQuantity, n: number, rel = 0.005): boolean {
  const cands = q.percent ? [n, n * 100] : [n];
  return q.readings.some((r) =>
    cands.some((c) => {
      if (Math.abs(Number(c.toFixed(r.decimals)) - r.value) < 1e-9) return true;
      const scale = Math.max(Math.abs(c), Math.abs(r.value));
      return scale === 0 ? true : Math.abs(c - r.value) / scale <= rel;
    }),
  );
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

// ---------------------------------------------------------------- 正文里的指标和指标卡（UX 北极星 ②：卡片「完成下单率 72%」、正文「0.0098」）

export type KpiTextMismatch = { label: string; text: string; card: number; unit?: string; kind: "value" | "format" };

// i18n-ignore：按回答文字认比较的说法
const COMPARE_WORDS = /下降|上升|增长|增加|减少|变化|高于|低于|相比|比上|比昨|提升|回落|差了|多了|少了|\bvs\.?\b|\bup\b|\bdown\b|than|change|増|減|比べ/i;

/**
 * 正文写到指标卡上的某项（名字一样）、名字后面紧跟着一个数（中间只隔冒号、括号或「今天 / 整体」这类词）时：
 * - 写法（kind format）：这个数就是卡片上的数、写法却不一样（卡片是百分比、正文写 0.6763；卡片是时长、正文写 102,871）——总是看；
 * - 数值（kind value）：这个数和卡片上的不一样。只在这一分句说的就是卡片那个范围时看：名字前面没有渠道、活动、页面、上一期、
 *   英文名这类限定（「Meta 渠道跳出率 88.8%」说的是 Meta），数后面不是「→ / 升到」这类对比。
 * 名字是更长说法的一部分（「平均 PV」里的「PV」）的不看。宁可漏报，不要误报。
 */
export function kpiTextMismatches(text: string, cards: readonly CardFacts[]): KpiTextMismatch[] {
  const kpis = cards.flatMap((c) => c.kpis ?? []).filter((k) => norm(k.label).length >= 2);
  if (!kpis.length) return [];
  const out: KpiTextMismatch[] = [];
  for (const para of text.split(/\n+/)) {
    let from = 0;
    for (const s of sentences(para)) {
      const start = para.indexOf(s, from);
      from = start < 0 ? from : start + s.length;
      for (const k of kpis) {
        if (out.some((x) => x.label === k.label)) continue;
        for (let at = s.indexOf(k.label); at >= 0; at = s.indexOf(k.label, at + 1)) {
          const head = s.slice(Math.max(0, at - 4), at);
          if (/(平均|人均|均|每|新|日均|avg|average|per)\s*$/i.test(head) && !/^(平均|人均|日均|avg|average)/i.test(k.label)) continue;
          const rest = s.slice(at + k.label.length);
          const m = KPI_NUMBER.exec(rest);
          if (!m) continue;
          const after = rest.slice(m[0].length, m[0].length + 6);
          if (/^\s*(个百分点|百分点|pp|倍|ポイント|x\b)/i.test(after)) continue;
          // 日期、时间（「10/15」「00:25」）不是指标值
          if (/^[/:月]\d/.test(rest.slice(m[0].length))) continue;
          // 各地写法的全部读法（「45,2%」= 45.2%，「1.234」= 1.234 或 1234）：任何一种对上都算一样
          const qs = writtenReadings(m[1]);
          if (!qs.length) continue;
          const q = qs[0].value;
          const pct = !!m[2];
          const sameAs = (a: number, b: number, dec: number) => Math.abs(Number(a.toFixed(dec)) - b) < 1e-9 || (Math.max(Math.abs(a), Math.abs(b)) > 0 && Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) <= 0.005);
          const same = (a: number, _q: number) => qs.some((x) => sameAs(a, x.value, x.decimals));
          // 这句话说的是不是卡片那个范围：名字前面（这一段里）没有限定——渠道、活动、上一期、日期、英文名（「Meta」「Direct」「10/8」）；数后面不是对比
          // 限定常写在同一段的前一句（「看 Facebook 投放：…？跳出率 78% 说明…」）：从这一段开头看起
          const sentenceHead = (start > 0 ? para.slice(0, start) : "") + s.slice(0, at);
          const scoped = !SCOPE_WORDS.test(sentenceHead) && !/[A-Za-z]{2,}/.test(sentenceHead.replace(/\b(ROAS|CTR|CVR|PV|UV|GMV|CPA|CPC|CPM)\b/g, "")) && !/\d{1,2}[/月]\d{1,2}/.test(sentenceHead) && !/^\s*(→|->|～|~|–|到|升到|降到|涨到|跌到|变成|vs)/i.test(after);
          const push = (kind: "value" | "format") => out.push({ label: k.label, text: m[0].replace(/^[\s：:（(]*(?:(?:今天|今日|当前|目前|整体|全站|总体)\s*)?/, "").trim(), card: k.value, ...(k.unit ? { unit: k.unit } : {}), kind });
          if (k.unit === "percent") {
            const r = Math.abs(k.value) > 1.5 ? k.value / 100 : k.value;
            if (!pct && (same(r, q) || same(r * 100, q))) push("format");
            else if (scoped && !(pct ? same(r * 100, q) : false)) push("value");
          } else if (durationUnitOf(k.unit)) {
            // 正文写了「分 / 秒 / 小时」就算写成了时长
            if (/^\s*(分|秒|小时|時間|min|m\b|s\b|sec)/i.test(after)) break;
            if (same(k.value, q)) push("format");
            else if (scoped) push("value");
          } else if (scoped && (pct || !same(k.value, q))) push("value");
          break;
        }
      }
    }
  }
  return out;
}

/** 指标名后面紧跟的数（中间只隔冒号、括号或「今天 / 整体」）：数的写法按各地习惯认 */
const KPI_NUMBER = new RegExp(String.raw`^[\s：:（(]*(?:(?:今天|今日|当前|目前|整体|全站|总体)\s*)?(?<![A-Za-z\d.\-_])(-?${TEXT_NUMBER_SOURCE})(?![A-Za-z\d_.,])\s*(%|％)?`);

// i18n-ignore：按回答文字认限定的说法（渠道、活动、页面、上一期…）
const SCOPE_WORDS = /渠道|来源|活动|广告|页面|落地页|设备|地区|国家|城市|人群|新客|老客|从|由|上一|前一|上周|上上|昨天|昨日|前天|去年|之前|以前|对比|环比|同比|相比|其中|分别|各|每个|最高|最低/;

/** 提醒里写卡片上的数：百分比（0.0098 → 0.98%）、时长（102871 毫秒 → 1 分 43 秒）、金额与普通数字（千分位，最多两位小数） */
export function kpiDisplay(value: number, unit: string | undefined, lang: "zh" | "en" | "ja"): string {
  if (unit === "percent") {
    const p = (Math.abs(value) > 1.5 ? value : value * 100);
    return `${p.toFixed(Math.abs(p) < 10 ? 2 : 1)}%`;
  }
  const dur = durationUnitOf(unit);
  if (dur) return formatDuration(value, dur, lang) ?? String(value);
  const n = value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (unit?.startsWith("currency:")) return `${n} ${unit.slice(9).toUpperCase()}`;
  return unit ? `${n} ${unit}` : n;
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

/** suggest：卡片引用的另一次计算正好是列名的期间（两列挂反）；missing：这一列引用的计算没覆盖列名期间里的这几天（补算漏了开头 / 结尾） */
export type PeriodLabelProblem = { label: string; stepId: string; period: string; suggest?: string; suggestPeriod?: string; missing?: string[] };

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
/** 列名 / 指标名写的期间和这次计算的期间对不对得上；列名没写期间、结果没有期间时 null（自动对正用，shared/cards/ref-align.ts） */
export function columnPeriodFits(label: string, v: unknown): boolean | null {
  const t = labelTime(label);
  return t ? periodMatches(t, v) : null;
}

/** 这次计算的期间（「10/5–10/11」）；没有期间时 null */
export function periodTextOf(v: unknown): string | null {
  const p = isObj(v) && isObj(v.period) ? v.period : null;
  return p && typeof p.from === "string" && typeof p.to === "string" ? periodText({ from: p.from, to: p.to }) : null;
}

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

/** 列名的时间说法在这次结果的年份 / 取数时间下是哪一段（具体日期段按结果期间的年份；上周、本周按取数时间，周起始日按结果的期间认） */
function expectedRange(t: LabelTime, v: unknown): Period | null {
  if (!isObj(v) || !isObj(v.period)) return null;
  const p = v.period as Partial<Period>;
  if (typeof p.from !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(p.from)) return null;
  if (t.kind === "dates") {
    const y = Number(p.from.slice(0, 4));
    const from = `${y}-${t.from}`;
    const to = `${t.to < t.from ? y + 1 : y}-${t.to}`;
    return dayNum(from) > 0 && dayNum(to) >= dayNum(from) ? { from, to } : null;
  }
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
    return { from: d, to: d };
  }
  if (w === "month0" || w === "month1") {
    const [y, mo] = today.split("-").map(Number);
    const [fy, fm] = w === "month0" ? [y, mo] : mo === 1 ? [y - 1, 12] : [y, mo - 1];
    const from = `${fy}-${String(fm).padStart(2, "0")}-01`;
    const last = ymdOf(dayNum(fm === 12 ? `${fy + 1}-01-01` : `${fy}-${String(fm + 1).padStart(2, "0")}-01`) - 1);
    return { from, to: w === "month0" ? today : last };
  }
  const back = w === "week0" ? 0 : w === "week1" ? 7 : 14;
  const dow = new Date(n * DAY).getUTCDay();
  const starts = [n - ((dow + 6) % 7) - back, n - dow - back];
  const start = starts.find((x) => ymdOf(x) === p.from) ?? starts[0];
  return { from: ymdOf(start), to: ymdOf(w === "week0" ? Math.min(start + 6, n) : start + 6) };
}

const daysOf = (r: Period): string[] => {
  const out: string[] = [];
  for (let d = dayNum(r.from); d <= dayNum(r.to) && out.length < 400; d++) out.push(ymdOf(d));
  return out;
};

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
      const pv = (v as { period: Period }).period;
      if (suggest) {
        const ps = (value(suggest) as { period: Period }).period;
        out.push({ label: g.label, stepId: id, period: periodText(pv), suggest, suggestPeriod: periodText(ps) });
        break;
      }
      // 没有对得上的另一次：看这一列引用的几次计算有没有覆盖列名的整段——补算漏了开头 / 结尾时写明缺了哪几天
      //（真实复测 r5 q8：「上周（10/5–10/11）」这一列引用的补算从 10/6 开始，10/5 没算，「周一」挂成了 10/6）。和列名毫不相干的不报
      const exp = expectedRange(t, v);
      if (!exp) continue;
      const covered = new Set<string>();
      for (const x of g.ids) {
        const pp = (value(x) as { period?: Partial<Period> } | undefined)?.period;
        if (typeof pp?.from === "string" && typeof pp?.to === "string") for (const day of daysOf({ from: pp.from, to: pp.to })) covered.add(day);
      }
      const want = daysOf(exp);
      const missing = want.filter((day) => !covered.has(day));
      if (missing.length && missing.length < want.length) out.push({ label: g.label, stepId: id, period: periodText(pv), missing });
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 行名写的星期几 / 第几天 / 日期和引用行的日期对不上

export type RowDateProblem = { row: number; label: string; column: string; stepId: string; refRow: number; refDate: string; expected?: string; suggest?: number; /** 引用写在 $calc 里（差值、比值的一个参数） */ inCalc?: true };

const WEEKDAYS: [RegExp, number][] = [
  [/^(周|星期|週|禮拜|礼拜)(一)$|^mon(day)?\.?$|^月(曜日?)?$/i, 1],
  [/^(周|星期|週|禮拜|礼拜)(二)$|^tue(s|sday)?\.?$|^火(曜日?)?$/i, 2],
  [/^(周|星期|週|禮拜|礼拜)(三)$|^wed(nesday)?\.?$|^水(曜日?)?$/i, 3],
  [/^(周|星期|週|禮拜|礼拜)(四)$|^thu(rs|rsday)?\.?$|^木(曜日?)?$/i, 4],
  [/^(周|星期|週|禮拜|礼拜)(五)$|^fri(day)?\.?$|^金(曜日?)?$/i, 5],
  [/^(周|星期|週|禮拜|礼拜)(六)$|^sat(urday)?\.?$|^土(曜日?)?$/i, 6],
  [/^(周|星期|週|禮拜|礼拜)(日|天)$|^sun(day)?\.?$|^日(曜日?)?$/i, 0],
];

type RowWhen = { kind: "weekday"; dow: number } | { kind: "date"; md: string } | { kind: "nth"; n: number };

/** 行名里写的时间：日期（10/6、2026-10-06）、星期几（周一）、第几天（第 1 天）；都不是返回 null */
function rowWhen(label: string): RowWhen | null {
  const s = label.normalize("NFKC").trim();
  const full = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (full) return { kind: "date", md: `${full[2]}-${full[3]}` };
  const m = /^(\d{1,2})\s*[/月]\s*(\d{1,2})\s*日?(?:\s*[（(].*[)）])?$/.exec(s);
  if (m) return { kind: "date", md: `${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` };
  const nth = /^第\s*(\d{1,3})\s*天$|^day\s*(\d{1,3})$|^(\d{1,3})\s*日目$/i.exec(s);
  if (nth) return { kind: "nth", n: Number(nth[1] ?? nth[2] ?? nth[3]) };
  for (const [re, dow] of WEEKDAYS) if (re.test(s)) return { kind: "weekday", dow };
  return null;
}

const dowOf = (ymd: string) => new Date(dayNum(ymd) * DAY).getUTCDay();
const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/**
 * 表格逐行核对时间：行名写的是星期几（「周一」）、第几天（「第 1 天」）或日期（「10/6」）时，这一行每个格子引用的结果行（rows/N）的日期
 * 要和它对得上——按列名的期间推出这一行该是哪一天（真实复测 r5 q8：「周一」引用的是补算结果的第 0 行 10/6（周二），之后每天错开一天，核对却通过了）。
 * 结果行没有日期（不是按天分组）、行名不是时间说法时不判断。
 */
export function rowDateProblems(spec: { type: string; data: unknown }, lookup: Lookup): RowDateProblem[] {
  if (spec.type !== "table" || !isObj(spec.data)) return [];
  const cols = Array.isArray(spec.data.columns) ? spec.data.columns.filter(isObj) : [];
  const rows = Array.isArray(spec.data.rows) ? spec.data.rows : [];
  const out: RowDateProblem[] = [];
  const value = (id: string) => {
    const s = lookup(id);
    return s?.ok ? s.value : undefined;
  };
  rows.forEach((r, i) => {
    if (!isObj(r)) return;
    const label = Object.values(r).find((x): x is string => typeof x === "string" && rowWhen(x) !== null);
    if (!label) return;
    const when = rowWhen(label)!;
    for (const c of cols) {
      if (typeof c.key !== "string") continue;
      const cell = r[c.key];
      // 格子直接写的引用，和 $calc 里的每个引用（真实复测 r10 q8：差值把上上周那一项引用成了 rows/6 周日，周六那一行算成 −0.90）一视同仁
      const inCalc = isCalc(cell);
      const cellRefs = isRef(cell) ? [splitRef(cell.$ref)] : inCalc ? refsIn(cell) : [];
      for (const { stepId, pointer } of cellRefs) {
      const m = ROW_REF.exec(pointer);
      if (!m) continue;
      const v = value(stepId);
      const list = isObj(v) && Array.isArray(v.rows) ? v.rows : null;
      const at = Number(m[1]);
      const refDate = list && isObj(list[at]) && isObj(list[at].group) ? list[at].group.date : undefined;
      if (typeof refDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(refDate)) continue;
      if (isObj(v) && typeof v.grain === "string" && v.grain !== "day") continue;
      // 这一列该是哪段日期：列名写了时间就按列名，否则按这次计算的期间（$calc 的参数可能来自两段时间：按各自那次计算的期间）
      const t = !inCalc && typeof c.label === "string" ? labelTime(c.label) : null;
      const span = (t && expectedRange(t, v)) ?? (isObj(v) && isObj(v.period) && typeof v.period.from === "string" && typeof v.period.to === "string" ? { from: v.period.from, to: v.period.to } : null);
      if (!span) continue;
      const days = daysOf(span as Period);
      // 行名是另一段时间里的日期（「10/10」这一行的「上上周」列放 10/3）：这一列的期间里没有这一天时按星期对位核对
      // （稳定性 T-weekgap：两周逐日对比、行名写上周的日期，上上周那一列被当成挂错日期退回）
      // $calc 里的引用（差值、环比）常跨两段时间取同一个星期几（「10/10」这一行的差值 = 10/10 − 10/3，两项可以来自同一次计算）：也按星期对位
      const byDow = when.kind === "date" && (inCalc || !days.some((d) => d.slice(5) === when.md)) ? dowOf(`${days[0]?.slice(0, 4) ?? "2000"}-${when.md}`) : null;
      const fits = (d: string) => (byDow !== null ? dowOf(d) === byDow : when.kind === "weekday" ? dowOf(d) === when.dow : when.kind === "date" ? d.slice(5) === when.md : d === days[when.n - 1]);
      if (fits(refDate)) continue;
      const expected = days.find(fits);
      const suggest = expected ? list!.findIndex((x) => isObj(x) && isObj(x.group) && x.group.date === expected) : -1;
      out.push({ row: i + 1, label, column: String(c.label ?? c.key), stepId, refRow: at, refDate, ...(expected ? { expected } : {}), ...(suggest >= 0 ? { suggest } : {}), ...(inCalc ? { inCalc: true as const } : {}) });
      }
    }
  });
  return out;
}

/** 给模型看的退回说明（show_card 抛错用）：列的期间没覆盖整段、行的日期挂错 */
export function dateRefusal(periods: PeriodLabelProblem[], rows: RowDateProblem[]): string {
  const lines: string[] = [];
  // i18n-ignore：给模型看的工具错误
  for (const p of periods.slice(0, 6)) lines.push(p.suggest ? `「${p.label}」这一列引用的是 ${p.stepId}（期间 ${p.period}），应该引用 ${p.suggest}（期间 ${p.suggestPeriod}）` : `「${p.label}」这一列引用的 ${p.stepId} 期间是 ${p.period}，缺了 ${p.missing!.map(md).join("、")}：要覆盖整段就重新算（期间从 ${md(p.missing![0])} 起，或直接算列名的整段），再引用那次结果`);
  for (const r of rows.slice(0, 8)) {
    const was = `${md(r.refDate)}，${WEEKDAY_ZH[dowOf(r.refDate)]}`;
    // i18n-ignore：同上
    lines.push(`第 ${r.row} 行「${r.label}」在「${r.column}」这一列${r.inCalc ? "的 $calc 里" : ""}引用的是 ${r.stepId}#/rows/${r.refRow}（${was}）` + (r.expected ? (r.suggest !== undefined ? `，应该引用 rows/${r.suggest}（${md(r.expected)}）` : `，应该是 ${md(r.expected)}，这次计算里没有这一天`) : ""));
  }
  // i18n-ignore：同上
  return `卡片里的日期和引用的计算对不上，数会挂到错的那天：\n${lines.join("\n")}\n改法：每一格的 $ref 都指向这一行那一天的结果行（rows/行号按结果里的日期认，不按顺序数），缺的日子先补算，再用同一个标题重新调用 show_card。正文里的数也以对上日期的那一行为准。`;
}

/** 给模型看的退回说明（show_card 抛错用） */
export function periodLabelRefusal(ps: PeriodLabelProblem[]): string {
  if (ps.some((p) => !p.suggest)) return dateRefusal(ps, []);
  // i18n-ignore：给模型看的工具错误
  const lines = ps.slice(0, 8).map((p) => `「${p.label}」这一列引用的是 ${p.stepId}（期间 ${p.period}），应该引用 ${p.suggest}（期间 ${p.suggestPeriod}）`);
  // i18n-ignore：同上
  return `卡片里列名写的时间和引用的那次计算的期间对不上，两段时间的数挂反了：\n${lines.join("\n")}\n改法：每一列的 $ref 都指向和列名同一段时间的那次计算，再用同一个标题重新调用 show_card。正文里两段时间的数也以各自那次计算为准。`;
}

// ---------------------------------------------------------------- 对象那一行引用了合计

export type TotalRowProblem = { row: number; label: string; column: string; stepId: string; pointer: string; suggest: number | null };

/** 合计 / 小计 / 全部这类行名：这些行可以引用 total */
const TOTAL_LABEL = /合计|總計|总计|小计|小計|共计|合計|汇总|彙總|匯總|整周|全周|整週|全週|整段|整月|全月|整体|整體|全期|平均|均值|全部|全店|总数|總數|全体|全體|\b(total|totals|sum|all|overall|subtotal|avg|average|mean|whole (week|month|period)|full (week|month|period))\b/i;

/** 一个值（含 $calc 参数）里所有 $ref 的 (stepId, pointer) */
function refsIn(v: unknown, out: { stepId: string; pointer: string }[] = [], depth = 0): { stepId: string; pointer: string }[] {
  if (depth > 8) return out;
  if (isRef(v)) out.push(splitRef(v.$ref));
  else if (isCalc(v)) for (const a of Array.isArray(v.$calc.args) ? v.$calc.args : []) refsIn(a, out, depth + 1);
  return out;
}
const TOTAL_PTR = /^\/(total|topTotal|totals|completeTotal)(\/|$)/;
/** 只按日期（时间桶）分组的结果：「整周」「整段」这种汇总行引用它的合计是正常的 */
const byTimeOnly = (v: unknown): boolean => {
  if (!isObj(v) || !Array.isArray(v.groupBy)) return false;
  return v.groupBy.length > 0 && v.groupBy.every((g) => g === "date");
};

/**
 * 表格逐行核对：某个对象（分组）那一行的格子引用了分组结果的合计（#/total、#/topTotal），数会挂成合计（真实复测 r7 q4b：
 * 「灰绿 · 草稿」的可售库存引用了 #/total/value，显示成全店合计 4,688，实际是 0）。只有合计行（行名是「合计 / 全部」这类）能引用合计。
 * 引用的结果没有分组（只有一个合计）时不算。能在那次结果里找到这个对象自己那一行时一并写出来。
 */
export function totalRowProblems(spec: { type: string; data: unknown }, lookup: Lookup): TotalRowProblem[] {
  if (spec.type !== "table" || !isObj(spec.data)) return [];
  const cols = Array.isArray(spec.data.columns) ? spec.data.columns.filter(isObj) : [];
  const rows = Array.isArray(spec.data.rows) ? spec.data.rows : [];
  const out: TotalRowProblem[] = [];
  rows.forEach((r, i) => {
    if (!isObj(r)) return;
    const labels = Object.values(r).filter((x): x is string => typeof x === "string" && /[^\d\s.,%$¥￥€+-]/.test(x));
    if (!labels.length || labels.some((l) => TOTAL_LABEL.test(l))) return;
    // 汇总行的另一种认法：这一行的数全都引用合计、引用的结果都只按日期分组（真实复测 r8 q8：「整周」那一行的两周 ROAS 都引用 total，
    // 被当成对象行退回了两次）。按对象分组的结果不这样放过——对象那一行引用合计正是 r7 q4b 的错法
    const refs = cols.flatMap((c) => (typeof c.key === "string" ? refsIn(r[c.key]) : []));
    if (refs.length && refs.every((x) => TOTAL_PTR.test(x.pointer)) && refs.every((x) => byTimeOnly(lookup(x.stepId)?.value))) return;
    for (const c of cols) {
      if (typeof c.key !== "string") continue;
      const cell = r[c.key];
      if (!isRef(cell)) continue;
      const { stepId, pointer } = splitRef(cell.$ref);
      if (!/^\/(total|topTotal|totals)(\/|$)/.test(pointer)) continue;
      const s = lookup(stepId);
      const list = s?.ok && isObj(s.value) && Array.isArray(s.value.rows) ? s.value.rows : null;
      if (!list || list.length < 2) continue;
      const suggest = list.findIndex((x) => rowTitles(x).length > 0 && labels.some((l) => sameObject(l, rowTitles(x))));
      out.push({ row: i + 1, label: labels[0], column: String(c.label ?? c.key), stepId, pointer, suggest: suggest >= 0 ? suggest : null });
    }
  });
  return out;
}

/** 给模型看的退回说明（show_card 抛错用） */
export function totalRowRefusal(ps: TotalRowProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = ps.slice(0, 8).map((p) => `第 ${p.row} 行「${p.label}」的「${p.column}」引用的是 ${p.stepId}#${p.pointer}（这次结果的合计）` + (p.suggest !== null ? `，这一行该引用它自己那一行 rows/${p.suggest}` : "，这次结果里没有这一行：它在这次计算的范围里没有记录，写「—」或照结果说明，不要用合计"));
  // i18n-ignore：同上
  return `卡片里有对象那一行引用了合计，数会挂成全部加起来的数：\n${lines.join("\n")}\n改法：每一行只引用这个对象自己那一行（rows/行号按结果里的名字认）；只有汇总行才引用 total——要放汇总行，就把行名写成「合计」，这一行照旧引用 total、不要把数挪进说明文字。再用同一个标题重新调用 show_card。`;
}

// ---------------------------------------------------------------- 指标卡只列了分组结果的一部分

export type KpiBreakdownProblem = { stepId: string; listed: number; rows: number; missing: string[] };

/**
 * 指标卡逐个列分组结果的几行、又引用了合计，却没把这次结果的行列全（真实复测 r11 q9：7 个配色只列了 5 个——指标卡最多 6 项，
 * 模型截断后在说明里补「另有银灰 108 件…」）：当场退回，逐个列全改用表格卡。只看行数不多（≤ 30）的结果；Top N 这类只引用几行、不引用合计的不判
 */
export function kpiBreakdownProblems(spec: { type: string; data: unknown }, lookup: Lookup): KpiBreakdownProblem[] {
  if (spec.type !== "kpi" || !isObj(spec.data) || !Array.isArray(spec.data.items)) return [];
  const rowsBy = new Map<string, Set<number>>();
  const totals = new Set<string>();
  for (const it of spec.data.items) {
    if (!isObj(it)) continue;
    for (const r of refsIn(it.value)) {
      const m = ROW_REF.exec(r.pointer);
      if (m) rowsBy.set(r.stepId, (rowsBy.get(r.stepId) ?? new Set<number>()).add(Number(m[1])));
      else if (/^\/total(\/|$)/.test(r.pointer)) totals.add(r.stepId);
    }
  }
  const out: KpiBreakdownProblem[] = [];
  for (const [stepId, listed] of rowsBy) {
    if (listed.size < 2 || !totals.has(stepId)) continue;
    const s = lookup(stepId);
    const rows = s?.ok && isObj(s.value) && Array.isArray(s.value.rows) ? s.value.rows : null;
    if (!rows || rows.length > 30 || listed.size >= rows.length) continue;
    const name = (r: unknown) => {
      const g = isObj(r) && isObj(r.group) ? Object.values(r.group)[0] : undefined;
      return typeof g === "string" ? g : isObj(g) && typeof g.title === "string" ? g.title : "";
    };
    const missing = rows.map((r, i) => (listed.has(i) ? "" : name(r) || `rows/${i}`)).filter(Boolean);
    out.push({ stepId, listed: listed.size, rows: rows.length, missing });
  }
  return out;
}

/** 给模型看的退回说明 */
export function kpiBreakdownRefusal(ps: KpiBreakdownProblem[]): string {
  // i18n-ignore：给模型看的工具错误
  const lines = ps.map((p) => `${p.stepId} 有 ${p.rows} 行，指标卡只列了 ${p.listed} 行，缺：${p.missing.slice(0, 8).join("、")}`);
  // i18n-ignore：同上
  return `指标卡逐个列了分组结果、又放了合计，但没有列全，看的人会以为合计就是这几项加起来：\n${lines.join("\n")}\n改法：逐个列全就用表格卡（type: table，每行一个，可以加一行「合计」引用 total）；指标卡最多 6 项，只适合放合计和一两个关键数。不要截断后在说明或正文里补剩下的。`;
}
