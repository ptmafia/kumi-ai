/**
 * 表单分析（设计 §7「分析」、§14-1）：概览、漏斗、逐题统计、答卷列表 / 详情 / 删除、筛选、文字检索；导出在 export.ts。
 * 统计口径照 survey-form backend/src/analytics.ts，数据源换成 form_responses（sqlite 与 pg 同一套写法）：
 *   - 数据库只按 表单 / 状态 / 日期 / 语言 / 来源 过滤（能走 (formId, …) 索引）；按答案筛选与文字检索在内存里做；
 *   - 一次最多读 MAX_ROWS 份（最新的），超过时 truncated；
 *   - 日期口径：updatedAt（完成的答卷 = 提交时间，未完成的 = 最后一次分步提交）；
 *   - 漏斗：有答卷的人 → 走完第 1..n-1 步 → 提交。meta.step 是「已走完几步」（完成的是步数），见 server/forms/public.ts。
 * 数字只由这里算：分析页、module_stats（Agent 只转述）、AI 报告（report.ts）都用它。
 */
import { repo } from "../db/data-source.ts";
import { FormResponses, FormVersions, type FormResponseRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { msg, translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";
import {
  allQuestions, detailKey, detailValue, hasOptions, isEmptyAnswer, isLocale, isMultiChoice, normalizeForm, npsGroup, tx, type Answers, type FormDef, type Question,
} from "../../shared/forms/form.ts";
import { isNonScored } from "../../shared/forms/aiReport.ts";
import type {
  ChoiceSummary, FormStats, QuestionStat, ResponseDetail, ResponseFilter, ResponseRow, ResponseStatusFilter, TextAnswer,
} from "../../shared/forms/api.ts";
import { draftOf, loadForm, publishedDef, type LoadedForm } from "./service.ts";

/** 一次最多读多少份答卷 */
export const MAX_ROWS = 20_000;
/** 区间最长天数 */
const MAX_RANGE_DAYS = 731;
const DAY = 86_400_000;

// ── 定义：当前版本 + 历史版本里有、当前已删掉的题 ─────────────────────────

export type QuestionRef = { q: Question; stepIndex: number; deleted: boolean };
export type Defs = { current: FormDef; questions: QuestionRef[] };

/** 当前定义（最新发布版，没发布过用草稿）+ 历史版本里被删掉的题（deleted） */
export async function loadDefs(f: LoadedForm): Promise<Defs> {
  const current = (await publishedDef(f.row))?.def ?? draftOf(f.row);
  const questions: QuestionRef[] = allQuestions(current).map((x) => ({ ...x, deleted: false }));
  const ids = new Set(questions.map((x) => x.q.id));
  const keys = new Set(questions.map((x) => x.q.key));
  const versions = await repo(FormVersions).find({ where: { formId: f.row.id, workspaceId: f.row.workspaceId }, order: { version: "DESC" }, select: { formId: true, version: true, def: true } });
  for (const v of versions) {
    let def: FormDef;
    try {
      def = normalizeForm(JSON.parse(v.def) as FormDef);
    } catch {
      continue;
    }
    for (const x of allQuestions(def)) {
      if (ids.has(x.q.id) || keys.has(x.q.key)) continue;
      ids.add(x.q.id);
      keys.add(x.q.key);
      questions.push({ ...x, deleted: true });
    }
  }
  return { current, questions };
}

// ── 筛选 ───────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (s: unknown): s is string => typeof s === "string" && DAY_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** 本地日（tz 分钟）在 UTC 里的起点 */
const dayStart = (day: string, tz: number) => Date.parse(`${day}T00:00:00Z`) - tz * 60_000;
const localDay = (ms: number, tz: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);

export type Range = { from: string; to: string; tz: number; fromMs: number; toMs: number };

export function rangeOf(f: ResponseFilter): Range | null {
  const tz = f.tz ?? 0;
  if (!Number.isInteger(tz) || tz < -840 || tz > 840) fail(400, "时区参数 tz 不对：应为相对 UTC 的分钟数（-840 到 840 的整数）");
  if (f.from === undefined && f.to === undefined) return null;
  if ((f.from !== undefined && !isDay(f.from)) || (f.to !== undefined && !isDay(f.to))) fail(400, "日期格式不对，应为 YYYY-MM-DD");
  let to = f.to ?? localDay(Date.now(), tz);
  let from = f.from ?? addDays(to, -29);
  if (from > to) [from, to] = [to, from];
  if ((Date.parse(to) - Date.parse(from)) / DAY + 1 > MAX_RANGE_DAYS) fail(400, "日期范围最长 {days} 天，请缩小范围", { days: MAX_RANGE_DAYS });
  return { from, to, tz, fromMs: dayStart(from, tz), toMs: dayStart(addDays(to, 1), tz) };
}

const stateOf = (f: ResponseFilter, fallback: ResponseStatusFilter): ResponseStatusFilter => (f.status === "complete" || f.status === "partial" || f.status === "all" ? f.status : fallback);

/** 轻量行：解析好的答案与 meta */
export type Loaded = {
  id: string;
  version: number;
  status: "complete" | "partial";
  locale: string;
  source: string;
  durationMs: number;
  device: string;
  step: number;
  meta: Record<string, string>;
  objectId: string | null;
  createdAt: number;
  updatedAt: number;
  answers: Answers;
};

function parse<T>(s: string, fallback: T): T {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function toLoaded(r: FormResponseRow): Loaded {
  const meta = parse<Record<string, unknown>>(r.meta, {});
  const strMeta: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) if (typeof v === "string") strMeta[k] = v;
  return {
    id: r.id,
    version: r.version,
    status: r.status === "complete" ? "complete" : "partial",
    locale: r.locale,
    source: r.source,
    durationMs: Number(r.durationMs) || 0,
    device: typeof meta.device === "string" ? meta.device : "unknown",
    step: Math.max(0, Math.floor(Number(meta.step) || 0)),
    meta: strMeta,
    objectId: r.objectId,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    answers: parse<Answers>(r.answers, {}),
  };
}

/** 按数据库能做的条件读答卷（新的在前），最多 max 份；truncated = 还有更早的 */
async function loadRows(f: LoadedForm, filter: ResponseFilter, status: ResponseStatusFilter, range: Range | null, max = MAX_ROWS): Promise<{ rows: Loaded[]; truncated: boolean }> {
  const qb = repo(FormResponses)
    .createQueryBuilder("r")
    .where(`r."workspaceId" = :ws AND r."formId" = :f`, { ws: f.row.workspaceId, f: f.row.id });
  if (status !== "all") qb.andWhere("r.status = :st", { st: status });
  if (range) qb.andWhere(`r."updatedAt" >= :a AND r."updatedAt" < :b`, { a: range.fromMs, b: range.toMs });
  if (filter.locale) qb.andWhere("r.locale = :l", { l: filter.locale });
  if (filter.source) qb.andWhere("r.source = :s", { s: filter.source });
  const list = await qb.orderBy(`r."updatedAt"`, "DESC").addOrderBy("r.id", "DESC").take(max + 1).getMany();
  const truncated = list.length > max;
  return { rows: list.slice(0, max).map(toLoaded), truncated };
}

function numberOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/**
 * 按答案筛选（同 survey-form 的语义）：数组 / 矩阵含这个值；数字相等；同意题 true；
 * 文本：选项题 / 日期题完全相等，其余忽略大小写包含。多条同时满足。
 */
function answerMatch(defs: Defs, filters: NonNullable<ResponseFilter["answers"]>): (r: Loaded) => boolean {
  const checks = filters.map(({ key, value }) => {
    const ref = defs.questions.find((x) => x.q.key === key);
    const exact = !!ref && (hasOptions(ref.q) || ref.q.type === "date");
    const num = value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
    const needle = value.toLowerCase();
    return (r: Loaded) => {
      const v = r.answers[key];
      if (Array.isArray(v)) return v.includes(value);
      if (v && typeof v === "object") return Object.values(v).includes(value);
      if (typeof v === "number") return num !== null && v === num;
      if (typeof v === "boolean") return v && value === "true";
      if (typeof v === "string" && v) return exact ? v === value : v.toLowerCase().includes(needle);
      return false;
    };
  });
  return (r) => checks.every((c) => c(r));
}

/** 文字检索：任一答案（含选项值、追加填写）里出现这段文字 */
function textMatch(q: string): (r: Loaded) => boolean {
  const needle = q.toLowerCase();
  const hit = (v: unknown): boolean =>
    typeof v === "string" ? v.toLowerCase().includes(needle) : typeof v === "number" ? String(v) === q : Array.isArray(v) ? v.some(hit) : v && typeof v === "object" ? Object.values(v).some(hit) : false;
  return (r) => Object.values(r.answers).some(hit);
}

/** 读并过滤：数据库条件 + 内存里的答案筛选与检索 */
export async function selectRows(f: LoadedForm, defs: Defs, filter: ResponseFilter, status: ResponseStatusFilter, range: Range | null, max = MAX_ROWS): Promise<{ rows: Loaded[]; truncated: boolean }> {
  const r = await loadRows(f, filter, status, range, max);
  let rows = r.rows;
  if (filter.answers?.length) rows = rows.filter(answerMatch(defs, filter.answers));
  if (filter.q?.trim()) rows = rows.filter(textMatch(filter.q.trim()));
  return { rows, truncated: r.truncated };
}

// ── 标签 ───────────────────────────────────────────────────────────────

const label = (def: FormDef, text: Parameters<typeof tx>[0]) => tx(text, def.defaultLocale, def.defaultLocale);

function optionLabel(def: FormDef, q: Question, value: string): string {
  if (!hasOptions(q)) return value;
  const o = q.options.find((o) => o.value === value);
  return o ? label(def, o.label) || value : value;
}

/** 一个答案给人看的样子（详情用；导出用原始值） */
export function displayAnswer(def: FormDef, q: Question, a: Answers, ui: UiLocale): string {
  const v = a[q.key];
  if (isEmptyAnswer(v)) return q.type === "consent" ? translate(ui, "未同意") : "—";
  if (hasOptions(q)) {
    const arr = Array.isArray(v) ? v : [String(v)];
    return arr
      .map((x) => {
        const o = q.options.find((o) => o.value === x);
        const d = o?.allowOther ? detailValue(a, q, o) : undefined;
        const text = optionLabel(def, q, x);
        return typeof d === "string" && d ? `${text}（${d}）` : text;
      })
      .join("、");
  }
  if (q.type === "matrix" && typeof v === "object" && !Array.isArray(v)) {
    const m = v as Record<string, string>;
    return q.rows
      .filter((r) => m[r.value])
      .map((r) => {
        const col = q.columns.find((c) => c.value === m[r.value]);
        return `${label(def, r.label)}：${col ? label(def, col.label) : m[r.value]}`;
      })
      .join("；");
  }
  if (q.type === "consent") return v === true ? translate(ui, "已同意") : translate(ui, "未同意");
  return String(v);
}

// ── 关键词 ─────────────────────────────────────────────────────────────

const STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "can", "was", "with", "this", "that", "have", "from", "they", "would", "there", "their", "what", "about", "which", "when", "will", "more", "very", "just", "like", "also", "into", "than", "then", "them", "some", "could", "should", "it's", "its", "our", "your", "has", "had", "were", "been", "being", "too", "out", "to", "of", "in", "on", "is", "be", "it", "me", "my", "we", "an", "or", "so", "if", "at", "by", "as", "do", "please", "want", "need", "make",
  "我们", "你们", "他们", "可以", "希望", "这个", "那个", "一个", "没有", "就是", "还是", "因为", "所以", "如果", "但是", "而且", "现在", "时候", "觉得", "比较", "非常", "一些", "什么", "怎么", "这样", "有点", "能够", "需要", "已经", "不是", "还有", "一下", "特别",
  "です", "ます", "する", "した", "して", "ある", "いる", "ない", "こと", "もの", "これ", "それ", "ので", "から", "ください", "ほしい", "たい", "できる", "とても",
]);

/** 高频词：每条回答里同一个词只算一次，出现至少 2 次的前 max 个 */
function keywords(texts: string[], max = 30): Array<{ word: string; count: number }> {
  const counts = new Map<string, number>();
  const seg = new Intl.Segmenter(undefined, { granularity: "word" });
  for (const t of texts) {
    const words = new Set<string>();
    for (const s of seg.segment(t)) {
      if (!s.isWordLike) continue;
      const w = s.segment.toLowerCase();
      if (w.length >= 2 && !/^\d+$/.test(w) && !STOPWORDS.has(w)) words.add(w);
    }
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([word, count]) => ({ word, count }));
}

// ── 逐题 ───────────────────────────────────────────────────────────────

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

const firstNpsKey = (defs: Defs) => defs.questions.find((x) => x.q.type === "nps" && !x.deleted)?.q.key ?? null;

const textAnswer = (r: Loaded, text: string, npsKey: string | null): TextAnswer => ({
  responseId: r.id,
  text,
  locale: isLocale(r.locale) ? r.locale : null,
  source: r.source,
  submittedAt: r.updatedAt,
  nps: npsKey ? numberOf(r.answers[npsKey]) : null,
});

function summarize(def: FormDef, ref: QuestionRef, rows: Loaded[], npsKey: string | null): QuestionStat {
  const { q } = ref;
  const answeredRows = rows.filter((r) => !isEmptyAnswer(r.answers[q.key]));
  const answered = answeredRows.length;
  let data: QuestionStat["data"];
  if (hasOptions(q)) {
    const counts = new Map<string, number>();
    let otherCount = 0;
    for (const r of answeredRows) {
      const v = r.answers[q.key];
      for (const x of Array.isArray(v) ? v : [String(v)]) counts.set(x, (counts.get(x) ?? 0) + 1);
      if (q.options.some((o) => { const d = o.allowOther ? detailValue(r.answers, q, o) : undefined; return typeof d === "string" && !!d.trim(); })) otherCount++;
    }
    const otherOpt = q.options.find((o) => o.isOther && o.allowOther) ?? q.options.find((o) => o.allowOther);
    let other: ChoiceSummary["other"];
    if (otherOpt) {
      const textOf = (r: Loaded) => { const d = detailValue(r.answers, q, otherOpt); return typeof d === "string" ? d.trim() : ""; };
      const filled = answeredRows.filter((r) => textOf(r));
      const key = detailKey(q, otherOpt);
      other = { key, value: otherOpt.value, label: label(def, otherOpt.label) || otherOpt.value, filled: filled.length, keywords: keywords(filled.map(textOf)), recent: filled.slice(0, 5).map((r) => textAnswer(r, textOf(r), npsKey)) };
    }
    data = {
      kind: "choice",
      multiple: isMultiChoice(q),
      options: q.options.map((o) => { const count = counts.get(o.value) ?? 0; return { value: o.value, label: label(def, o.label) || o.value, count, pct: answered ? count / answered : 0 }; }),
      otherCount,
      ...(other ? { other } : {}),
    };
  } else if (q.type === "nps") {
    const dist = Array.from({ length: 11 }, () => 0);
    let promoters = 0, passives = 0, detractors = 0;
    for (const r of answeredRows) {
      const n = numberOf(r.answers[q.key]);
      if (n === null || n < 0 || n > 10) continue;
      dist[Math.round(n)]!++;
      const g = npsGroup(n);
      if (g === "promoter") promoters++;
      else if (g === "passive") passives++;
      else detractors++;
    }
    const total = promoters + passives + detractors;
    data = { kind: "nps", dist, promoters, passives, detractors, score: total ? Math.round(((promoters - detractors) / total) * 100) : null };
  } else if (q.type === "rating" || q.type === "scale" || q.type === "number") {
    const nums = answeredRows.map((r) => numberOf(r.answers[q.key])).filter((n): n is number => n !== null);
    const counts = new Map<number, number>();
    for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1);
    let dist: Array<{ value: number; count: number }>;
    if (q.type === "number") dist = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).sort((a, b) => a[0] - b[0]).map(([value, count]) => ({ value, count }));
    else {
      const [lo, hi] = q.type === "rating" ? [1, q.max] : [q.min, q.max];
      dist = [];
      for (let v = lo; v <= hi; v++) dist.push({ value: v, count: counts.get(v) ?? 0 });
    }
    data = {
      kind: "numeric",
      avg: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null,
      median: median(nums),
      min: nums.length ? Math.min(...nums) : null,
      max: nums.length ? Math.max(...nums) : null,
      dist,
    };
  } else if (q.type === "matrix") {
    data = {
      kind: "matrix",
      columns: q.columns.map((c) => ({ value: c.value, label: label(def, c.label) || c.value })),
      rows: q.rows.map((row) => {
        const counts = q.columns.map(() => 0);
        for (const r of answeredRows) {
          const v = r.answers[q.key];
          if (!v || typeof v !== "object" || Array.isArray(v)) continue;
          const ci = q.columns.findIndex((c) => c.value === (v as Record<string, string>)[row.value]);
          if (ci >= 0) counts[ci]!++;
        }
        // 加权平均只算计分列：「不知道」列不参与，也不占分值
        let sum = 0, scoredN = 0, score = 0;
        q.columns.forEach((c, i) => {
          if (isNonScored(label(def, c.label))) return;
          score++;
          sum += counts[i]! * score;
          scoredN += counts[i]!;
        });
        return { value: row.value, label: label(def, row.label) || row.value, counts, answered: counts.reduce((a, b) => a + b, 0), avg: scoredN ? sum / scoredN : null };
      }),
    };
  } else if (q.type === "consent") {
    data = { kind: "consent", accepted: answeredRows.filter((r) => r.answers[q.key] === true).length };
  } else {
    data = {
      kind: "text",
      keywords: q.type === "text" || q.type === "textarea" ? keywords(answeredRows.map((r) => String(r.answers[q.key]))) : [],
      recent: answeredRows.slice(0, 5).map((r) => textAnswer(r, String(r.answers[q.key] ?? ""), npsKey)),
    };
  }
  return { id: q.id, key: q.key, type: q.type, title: label(def, q.title) || q.key, stepIndex: ref.stepIndex, deleted: ref.deleted, answered, skipped: rows.length - answered, data };
}

// ── 概览 ───────────────────────────────────────────────────────────────

const FUNNEL_RESPONDED = msg("有答卷的人");
const FUNNEL_STEP = msg("走完第 {n} 步");
const FUNNEL_SUBMIT = msg("funnel::提交");

/** 一份表单的统计（Agent 的 module_stats 也用它） */
export async function formStats(ctx: Context, id: string, filter: ResponseFilter, ui: UiLocale): Promise<FormStats> {
  const f = await loadForm(ctx, id);
  const defs = await loadDefs(f);
  const def = defs.current;
  const range = rangeOf(filter);
  const { rows: all, truncated } = await selectRows(f, defs, filter, "all", range);
  const qState = stateOf(filter, "complete");
  const done = all.filter((r) => r.status === "complete");
  const total = all.length;
  const complete = done.length;

  const n = def.steps.length;
  const funnel: FormStats["funnel"] = [{ kind: "responded", label: translate(ui, FUNNEL_RESPONDED), count: total }];
  let prev = total;
  for (let k = 1; k < n; k++) {
    const reached = all.filter((r) => r.status === "complete" || r.step >= k).length;
    const c = Math.min(prev, reached);
    funnel.push({ kind: "step", stepIndex: k - 1, label: translate(ui, FUNNEL_STEP, { n: k }), count: c });
    prev = c;
  }
  funnel.push({ kind: "submit", label: translate(ui, FUNNEL_SUBMIT), count: Math.min(prev, complete) });
  let biggestDrop: FormStats["biggestDrop"] = null;
  for (let i = 0; i < funnel.length - 1; i++) {
    const drop = funnel[i]!.count - funnel[i + 1]!.count;
    if (drop > 0 && (!biggestDrop || drop > biggestDrop.count)) biggestDrop = { index: i, count: drop };
  }

  const durations = done.map((r) => r.durationMs).filter((d) => d > 0);
  const tz = range?.tz ?? filter.tz ?? 0;
  const to = range?.to ?? localDay(Date.now(), tz);
  const from = range?.from ?? addDays(to, -29);
  const perDay = new Map<string, number>();
  for (const r of done) {
    const d = localDay(r.updatedAt, tz);
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
  }
  const daily: FormStats["daily"] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) daily.push({ day: d, complete: perDay.get(d) ?? 0 });

  const breakdown: FormStats["breakdown"] = { locales: {}, sources: {}, devices: {} };
  const sel = qState === "all" ? all : all.filter((r) => r.status === qState);
  for (const r of sel) {
    breakdown.locales[r.locale || "unknown"] = (breakdown.locales[r.locale || "unknown"] ?? 0) + 1;
    breakdown.sources[r.source] = (breakdown.sources[r.source] ?? 0) + 1;
    breakdown.devices[r.device] = (breakdown.devices[r.device] ?? 0) + 1;
  }
  const npsKey = firstNpsKey(defs);
  return {
    range: range ? { from: range.from, to: range.to } : null,
    total,
    complete,
    partial: total - complete,
    completionRate: total ? complete / total : null,
    avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
    medianDurationMs: median(durations),
    funnel,
    biggestDrop,
    daily,
    breakdown,
    questions: defs.questions.map((ref) => summarize(def, ref, sel, npsKey)),
    truncated,
  };
}

// ── 答卷列表 / 详情 / 删除 ─────────────────────────────────────────────

function toRow(r: Loaded, npsKey: string | null, steps: number): ResponseRow {
  return {
    id: r.id,
    status: r.status,
    version: r.version,
    locale: r.locale,
    source: r.source,
    device: r.device,
    durationMs: r.durationMs || null,
    // 停在第几步：完成的是最后一步；未完成的是已走完的步数 + 1
    lastStep: r.status === "complete" ? steps : Math.min(steps, r.step + 1),
    nps: npsKey ? numberOf(r.answers[npsKey]) : null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** 游标 = 上一页最后一份的 updatedAt + id（新的在前） */
const cursorOf = (r: Loaded) => `${r.updatedAt}:${r.id}`;
function afterCursor(cursor: string | undefined): (r: Loaded) => boolean {
  const m = /^(\d+):(.+)$/.exec(cursor ?? "");
  if (!m) return () => true;
  const t = Number(m[1]);
  const id = m[2]!;
  return (r) => r.updatedAt < t || (r.updatedAt === t && r.id < id);
}

export async function listResponses(ctx: Context, id: string, filter: ResponseFilter & { cursor?: string; limit?: number }): Promise<{ total: number; items: ResponseRow[]; nextCursor: string | null; truncated: boolean }> {
  const f = await loadForm(ctx, id);
  const defs = await loadDefs(f);
  const limit = Math.min(100, Math.max(1, Math.floor(filter.limit ?? 20) || 20));
  const { rows, truncated } = await selectRows(f, defs, filter, stateOf(filter, "all"), rangeOf(filter));
  const rest = rows.filter(afterCursor(filter.cursor));
  const page = rest.slice(0, limit);
  const npsKey = firstNpsKey(defs);
  return { total: rows.length, items: page.map((r) => toRow(r, npsKey, defs.current.steps.length)), nextCursor: rest.length > limit ? cursorOf(page[page.length - 1]!) : null, truncated };
}

async function responseRow(f: LoadedForm, rid: string): Promise<FormResponseRow> {
  const r = await repo(FormResponses).findOneBy({ id: String(rid), formId: f.row.id, workspaceId: f.row.workspaceId });
  if (!r) fail(404, "找不到这份答卷，可能已经删除了");
  return r;
}

export async function responseDetail(ctx: Context, id: string, rid: string, ui: UiLocale): Promise<ResponseDetail> {
  const f = await loadForm(ctx, id);
  const r = toLoaded(await responseRow(f, rid));
  const defs = await loadDefs(f);
  const def = defs.current;
  return {
    ...toRow(r, firstNpsKey(defs), def.steps.length),
    answers: r.answers,
    meta: r.meta,
    objectId: r.objectId,
    items: defs.questions
      .filter((x) => !x.deleted || !isEmptyAnswer(r.answers[x.q.key]))
      .map((x) => ({ questionId: x.q.id, key: x.q.key, title: label(def, x.q.title) || x.q.key, type: x.q.type, display: displayAnswer(def, x.q, r.answers, ui), deleted: x.deleted })),
  };
}

/** 删一份答卷（编辑者以上）；本体里由它写出的「表单答卷」对象一并删掉（线索是人，留着） */
export async function deleteResponse(ctx: Context, id: string, rid: string): Promise<void> {
  const f = await loadForm(ctx, id, "edit");
  const r = await responseRow(f, rid);
  await repo(FormResponses).delete({ id: r.id, formId: f.row.id, workspaceId: f.row.workspaceId });
  if (r.objectId) {
    try {
      const { deleteResponseObject } = await import("./ontology.ts");
      await deleteResponseObject(f.row.workspaceId, r.id);
    } catch (e) {
      console.warn("[forms] 删除答卷对应的本体对象失败：" + (e instanceof Error ? e.message : String(e)));
    }
  }
}

// ── 查询参数 ───────────────────────────────────────────────────────────

/** 查询参数 → 筛选（不认识的值忽略，格式错的 400） */
export function filterFromQuery(q: URLSearchParams): ResponseFilter & { cursor?: string; limit?: number } {
  const out: ResponseFilter & { cursor?: string; limit?: number } = {};
  const s = (k: string) => q.get(k) ?? undefined;
  if (s("from")) out.from = s("from");
  if (s("to")) out.to = s("to");
  if (s("tz")) out.tz = Number(s("tz"));
  const st = s("status");
  if (st === "complete" || st === "partial" || st === "all") out.status = st;
  if (s("locale")) out.locale = s("locale")!.slice(0, 20);
  if (s("source")) out.source = s("source")!.slice(0, 20);
  if (s("q")) out.q = s("q")!.slice(0, 200);
  if (s("cursor")) out.cursor = s("cursor")!.slice(0, 120);
  if (s("limit")) out.limit = Number(s("limit"));
  const raw = s("filters");
  if (raw) {
    let list: unknown;
    try {
      list = JSON.parse(raw);
    } catch {
      fail(400, "筛选条件格式不对");
    }
    if (!Array.isArray(list) || list.length > 20) fail(400, "筛选条件格式不对");
    out.answers = list.map((x) => {
      if (!x || typeof x !== "object" || typeof (x as any).key !== "string" || !["string", "number", "boolean"].includes(typeof (x as any).value)) fail(400, "筛选条件格式不对");
      return { key: String((x as any).key).slice(0, 200), value: String((x as any).value).slice(0, 500) };
    });
  }
  return out;
}

/** module_stats 的区间（YYYY-MM-DD）→ 筛选 */
export const periodFilter = (period?: { from: string; to: string }): ResponseFilter => (period ? { from: period.from, to: period.to } : {});
