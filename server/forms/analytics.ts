/**
 * 表单分析（设计 §7「分析」、§14-1）：概览、漏斗、逐题统计、答卷列表 / 详情 / 删除、筛选、文字检索；导出在 export.ts。
 * 统计口径照 survey-form backend/src/analytics.ts，数据源换成 form_responses（sqlite 与 pg 同一套写法；答卷列表在 responses.ts、数据库计数在 counts.ts）：
 *   - 数据库只按 表单 / 状态 / 日期 / 语言 / 来源 过滤（能走 (formId, …) 索引）；按答案筛选与文字检索在内存里做；
 *   - 没有内存筛选时，份数 / 漏斗 / 时长 / 每天 / 分布都用数据库计数（不受上限影响）；要读答案的（逐题分布、内存筛选）一次最多读 MAX_ROWS 份（最新的），超过时 truncated；
 *   - 日期口径：updatedAt（完成的答卷 = 提交时间，未完成的 = 最后一次分步提交）；
 *   - 漏斗：有答卷的人 → 走完第 1..n-1 步 → 提交。form_responses.step 是「已走完几步」（完成的是步数），见 server/forms/public.ts。
 * 数字只由这里算：分析页、module_stats（Agent 只转述）、AI 报告（report.ts）都用它。
 */
import { getBlobText } from "../blobs/store.ts";
import { repo } from "../db/data-source.ts";
import { FormResponses, FormVersions, type FormResponseRow } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { msg, translate, type Locale as UiLocale } from "../../shared/i18n/index.ts";
import {
  allQuestions, carryCandidates, carryOf, detailKey, detailValue, hasOptions, isEmptyAnswer, isLocale, isMultiChoice, normalizeForm, npsGroup, tx, type Answers, type FormDef, type Locale, type Question,
} from "../../shared/forms/form.ts";
import { answerText } from "../../shared/forms/answerText.ts";
import { carryExposure } from "../../shared/forms/carryForward.ts";
import { pipeNumbered } from "../../shared/forms/piping.ts";
import { isNonScored } from "../../shared/forms/aiReport.ts";
import type {
  ChoiceSummary, FormStats, QuestionStat, ResponseFilter, ResponseStatusFilter, TextAnswer,
} from "../../shared/forms/api.ts";
import { draftOf, loadForm, publishedDef, type LoadedForm } from "./service.ts";

/** 一次最多读多少份答卷 */
export const MAX_ROWS = 20_000;
let readCap = MAX_ROWS;
/** 测试用：调小读取上限（null 恢复） */
export function _setReadCapForTests(n: number | null): void {
  readCap = n ?? MAX_ROWS;
}
/** 区间最长天数 */
const MAX_RANGE_DAYS = 731;
const DAY = 86_400_000;

// ── 定义：当前版本 + 历史版本里有、当前已删掉的题 ─────────────────────────

export type QuestionRef = { q: Question; stepIndex: number; deleted: boolean };
/**
 * byVersion：版本号 → 那一版的定义。一份答卷按自己 version 的那一版读（选项后来改了名或被删掉，导出与详情仍是那个人当时看到的说法；照 survey-form 1.16）。
 * 查不到（版本表里没有）就用 current。
 */
export type Defs = { current: FormDef; questions: QuestionRef[]; byVersion: Map<number, FormDef> };

/** 当前定义（最新发布版，没发布过用草稿）+ 历史版本里被删掉的题（deleted） */
export async function loadDefs(f: LoadedForm): Promise<Defs> {
  const current = (await publishedDef(f.row))?.def ?? draftOf(f.row);
  const questions: QuestionRef[] = allQuestions(current).map((x) => ({ ...x, deleted: false }));
  const ids = new Set(questions.map((x) => x.q.id));
  const keys = new Set(questions.map((x) => x.q.key));
  const byVersion = new Map<number, FormDef>();
  const versions = await repo(FormVersions).find({ where: { formId: f.row.id, workspaceId: f.row.workspaceId }, order: { version: "DESC" }, select: { formId: true, version: true, workspaceId: true, defSha: true } });
  for (const v of versions) {
    let def: FormDef;
    try {
      def = normalizeForm(JSON.parse(await getBlobText(v.workspaceId, v.defSha)) as FormDef);
    } catch {
      continue;
    }
    byVersion.set(v.version, def);
    for (const x of allQuestions(def)) {
      if (ids.has(x.q.id) || keys.has(x.q.key)) continue;
      ids.add(x.q.id);
      keys.add(x.q.key);
      questions.push({ ...x, deleted: true });
    }
  }
  return { current, questions, byVersion };
}

// ── 筛选 ───────────────────────────────────────────────────────────────

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (s: unknown): s is string => typeof s === "string" && DAY_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** 本地日（tz 分钟）在 UTC 里的起点 */
const dayStart = (day: string, tz: number) => Date.parse(`${day}T00:00:00Z`) - tz * 60_000;
export const localDay = (ms: number, tz: number) => new Date(ms + tz * 60_000).toISOString().slice(0, 10);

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

export const stateOf = (f: ResponseFilter, fallback: ResponseStatusFilter): ResponseStatusFilter => (f.status === "complete" || f.status === "partial" || f.status === "all" ? f.status : fallback);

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

export function toLoaded(r: FormResponseRow): Loaded {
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
    device: r.device || "unknown",
    step: Math.max(0, Math.floor(Number(r.step) || 0)),
    meta: strMeta,
    objectId: r.objectId,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
    answers: parse<Answers>(r.answers, {}),
  };
}

/** 数据库能做的条件（表单、状态、日期、语言、来源）；按答案筛选与检索不在这里 */
export function baseQuery(f: LoadedForm, filter: ResponseFilter, status: ResponseStatusFilter, range: Range | null) {
  const qb = repo(FormResponses)
    .createQueryBuilder("r")
    .where(`r."workspaceId" = :ws AND r."formId" = :f`, { ws: f.row.workspaceId, f: f.row.id });
  if (status !== "all") qb.andWhere("r.status = :st", { st: status });
  if (range) qb.andWhere(`r."updatedAt" >= :a AND r."updatedAt" < :b`, { a: range.fromMs, b: range.toMs });
  if (filter.locale) qb.andWhere("r.locale = :l", { l: filter.locale });
  if (filter.source) qb.andWhere("r.source = :s", { s: filter.source });
  return qb;
}

/** 有没有只能在内存里做的筛选（按答案、文字检索） */
export const needsScan = (f: ResponseFilter) => !!(f.answers?.length || f.q?.trim());

/** 按数据库能做的条件读答卷（新的在前），最多 max 份；truncated = 还有更早的 */
async function loadRows(f: LoadedForm, filter: ResponseFilter, status: ResponseStatusFilter, range: Range | null, max = readCap): Promise<{ rows: Loaded[]; truncated: boolean }> {
  const list = await baseQuery(f, filter, status, range).orderBy(`r."updatedAt"`, "DESC").addOrderBy("r.id", "DESC").take(max + 1).getMany();
  const truncated = list.length > max;
  return { rows: list.slice(0, max).map(toLoaded), truncated };
}

export function numberOf(v: unknown): number | null {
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
export async function selectRows(f: LoadedForm, defs: Defs, filter: ResponseFilter, status: ResponseStatusFilter, range: Range | null, max = readCap): Promise<{ rows: Loaded[]; truncated: boolean }> {
  const r = await loadRows(f, filter, status, range, max);
  let rows = r.rows;
  if (filter.answers?.length) rows = rows.filter(answerMatch(defs, filter.answers));
  if (filter.q?.trim()) rows = rows.filter(textMatch(filter.q.trim()));
  return { rows, truncated: r.truncated };
}

// ── 标签 ───────────────────────────────────────────────────────────────

export const label = (def: FormDef, text: Parameters<typeof tx>[0]) => tx(text, def.defaultLocale, def.defaultLocale);

/**
 * 题干在报表里的样子：引用别的题时显示成「〔第 2 题的答案〕」，不显示占位符原文，也不按某一份答卷解析（照 survey-form titleText）
 */
export function titleText(def: FormDef, q: Question): string {
  return pipeNumbered(def, label(def, q.title)) || q.key;
}

/**
 * 一个答案给人看的样子（答卷详情；导出走 shared/forms/answerText.ts 的 exportCell，同一份口径）。
 * q 与 locale 按这份答卷填写时的版本与语言给（调用方传）；连接符、空值、同意与否是看报表的人的说法，按界面语言。
 */
export function displayAnswer(def: FormDef, q: Question, a: Answers, ui: UiLocale, locale: Locale = def.defaultLocale): string {
  return answerText(q, a, { locale, fallback: def.defaultLocale, join: translate(ui, "、"), empty: "—", consentYes: translate(ui, "已同意"), consentNo: translate(ui, "未同意") });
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

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export const firstNpsKey = (defs: Defs) => defs.questions.find((x) => x.q.type === "nps" && !x.deleted)?.q.key ?? null;

const textAnswer = (r: Loaded, text: string, npsKey: string | null): TextAnswer => ({
  responseId: r.id,
  text,
  locale: isLocale(r.locale) ? r.locale : null,
  source: r.source,
  submittedAt: r.updatedAt,
  nps: npsKey ? numberOf(r.answers[npsKey]) : null,
});

/**
 * 统计口径下的那道题：选项继承的题用来源题的选项全集当列头（全集是确定的，继承题照样出一张完整的统计表；每个人看到的是子集，那是分母的事，见 carryExposure）
 */
function forStats(def: FormDef, q: Question): Question {
  if (!carryOf(q)) return q;
  const cands = carryCandidates(def, q);
  if (q.type === "matrix") return { ...q, rows: cands.map((o) => ({ id: o.id, value: o.value, label: o.label })) };
  return hasOptions(q) ? { ...q, options: cands } : q;
}

function summarize(def: FormDef, ref: QuestionRef, rows: Loaded[], npsKey: string | null): QuestionStat {
  const q = forStats(def, ref.q);
  const answeredRows = rows.filter((r) => !isEmptyAnswer(r.answers[q.key]));
  const answered = answeredRows.length;
  // 继承题按「看到过这一项的人数」当分母，其余按「答过这题的人数」
  const exposure = carryExposure(def, ref.q, answeredRows);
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
      options: q.options.map((o) => {
        const count = counts.get(o.value) ?? 0;
        const base = exposure ? (exposure.get(o.value) ?? 0) : answered;
        return { value: o.value, label: label(def, o.label) || o.value, count, pct: base ? count / base : 0 };
      }),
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
  return { id: q.id, key: q.key, type: q.type, title: titleText(def, q), stepIndex: ref.stepIndex, deleted: ref.deleted, answered, skipped: rows.length - answered, data };
}

// ── 概览 ───────────────────────────────────────────────────────────────

const FUNNEL_RESPONDED = msg("有答卷的人");
const FUNNEL_STEP = msg("走完第 {n} 步");
const FUNNEL_SUBMIT = msg("funnel::提交");

/** 概览要的计数：按 (状态, 已走完几步) 的份数、完成答卷的时长、每天完成数、分布 */
export type Counts = {
  byStep: Array<{ status: string; step: number; n: number }>;
  avgDurationMs: number | null;
  medianDurationMs: number | null;
  perDay: Map<string, number>;
  breakdown: FormStats["breakdown"];
};

/** 内存里数（有按答案筛选 / 检索时，在读出来的行上） */
function countRows(all: Loaded[], sel: Loaded[], tz: number): Counts {
  const byStep = new Map<string, { status: string; step: number; n: number }>();
  for (const r of all) {
    const k = `${r.status}:${r.step}`;
    const e = byStep.get(k) ?? { status: r.status, step: r.step, n: 0 };
    e.n++;
    byStep.set(k, e);
  }
  const done = all.filter((r) => r.status === "complete");
  const durations = done.map((r) => r.durationMs).filter((d) => d > 0);
  const perDay = new Map<string, number>();
  for (const r of done) perDay.set(localDay(r.updatedAt, tz), (perDay.get(localDay(r.updatedAt, tz)) ?? 0) + 1);
  const breakdown: FormStats["breakdown"] = { locales: {}, sources: {}, devices: {} };
  for (const r of sel) {
    breakdown.locales[r.locale || "unknown"] = (breakdown.locales[r.locale || "unknown"] ?? 0) + 1;
    breakdown.sources[r.source] = (breakdown.sources[r.source] ?? 0) + 1;
    breakdown.devices[r.device] = (breakdown.devices[r.device] ?? 0) + 1;
  }
  return { byStep: [...byStep.values()], avgDurationMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null, medianDurationMs: median(durations), perDay, breakdown };
}

/**
 * 一份表单的统计（Agent 的 module_stats 也用它）。没有按答案筛选 / 检索时，份数、漏斗、时长、每天、分布都在数据库里数（不受读取上限影响）；
 * 逐题分布要读答案，只读最新 MAX_ROWS 份，超过时 truncated。有按答案筛选 / 检索时全部在读出来的行上算，同样标 truncated。
 */
export async function formStats(ctx: Context, id: string, filter: ResponseFilter, ui: UiLocale): Promise<FormStats> {
  const f = await loadForm(ctx, id);
  const defs = await loadDefs(f);
  const def = defs.current;
  const range = rangeOf(filter);
  const qState = stateOf(filter, "complete");
  const tz = range?.tz ?? filter.tz ?? 0;
  const to = range?.to ?? localDay(Date.now(), tz);
  const from = range?.from ?? addDays(to, -29);

  let counts: Counts;
  let sel: Loaded[];
  let truncated: boolean;
  if (needsScan(filter)) {
    const r = await selectRows(f, defs, filter, "all", range);
    sel = qState === "all" ? r.rows : r.rows.filter((x) => x.status === qState);
    truncated = r.truncated;
    counts = countRows(r.rows, sel, tz);
  } else {
    const { countInDb } = await import("./counts.ts");
    counts = await countInDb(f, filter, range, qState, { from, to, tz });
    const r = await selectRows(f, defs, filter, qState, range);
    sel = r.rows;
    truncated = r.truncated;
  }

  const total = counts.byStep.reduce((a, b) => a + b.n, 0);
  const complete = counts.byStep.filter((x) => x.status === "complete").reduce((a, b) => a + b.n, 0);
  const n = def.steps.length;
  const funnel: FormStats["funnel"] = [{ kind: "responded", label: translate(ui, FUNNEL_RESPONDED), count: total }];
  let prev = total;
  for (let k = 1; k < n; k++) {
    const reached = counts.byStep.filter((x) => x.status === "complete" || x.step >= k).reduce((a, b) => a + b.n, 0);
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
  const daily: FormStats["daily"] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) daily.push({ day: d, complete: counts.perDay.get(d) ?? 0 });
  const npsKey = firstNpsKey(defs);
  return {
    range: range ? { from: range.from, to: range.to } : null,
    total,
    complete,
    partial: total - complete,
    completionRate: total ? complete / total : null,
    avgDurationMs: counts.avgDurationMs,
    medianDurationMs: counts.medianDurationMs,
    funnel,
    biggestDrop,
    daily,
    breakdown: counts.breakdown,
    questions: defs.questions.map((ref) => summarize(def, ref, sel, npsKey)),
    truncated,
  };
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
