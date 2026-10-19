/**
 * 构建进度（计划 M2-4 §0.1「update_build_progress」；设计 §3.4 的第 0–10 步）：存在草稿的 build 字段里（不进定义哈希），
 * 搭建会话页头显示「正在搭建本体 · 第 N/5 步」（phaseOf 归并），点开看「第 6 步 · 口径 · 已决定 12 / 约 22」（工具结果带结构化进度，页头按界面语言渲染），检查卡写「还有 N 项按推荐暂定」。
 * 以及「人能看懂」的硬规则（计划 §F.1）：构建出来的类型、属性、关系、指标、验证规则都要有业务说明——undescribed 列出还缺的。
 * 前后端共用、纯函数。
 */
import { msg, translate, type Locale } from "../../i18n/index.ts";
import { isMetricReuse, type ConstraintDef, type LinkDef, type MetricDef, type ObjectTypeDef, type OntologyDef, type PropertyDef } from "../types.ts";

/** 第 0–10 步的名字（源文案）；第 0 步只在新建场景时有 */
export const BUILD_STEPS: readonly string[] = [
  msg("build-step::复用公共本体"),
  msg("build-step::定范围"),
  msg("build-step::盘点"),
  msg("build-step::取样"),
  msg("build-step::套模板"),
  msg("build-step::关系"),
  msg("build-step::口径"),
  msg("build-step::划分"),
  msg("build-step::基准问题"),
  msg("build-step::校验"),
  msg("build-step::评审"),
];
export const LAST_BUILD_STEP = BUILD_STEPS.length - 1;

/**
 * 从零搭建（没有模板）这条路自己的步骤（真实模型走查 8：长出类型那步显示成「第 3 步 · 取样」）。
 * 第 0 步同样是「复用公共本体」；第 1–7 步对应开场白里说的 7 步。
 */
export const SCRATCH_STEPS: readonly string[] = [
  msg("build-step::复用公共本体"),
  msg("build-step::定范围"),
  msg("build-step::数据从哪来"),
  msg("build-step::长出类型"),
  msg("build-step::找关系"),
  msg("build-step::定指标"),
  msg("build-step::基准问题"),
  msg("build-step::检查与发布"),
];
export const LAST_SCRATCH_STEP = SCRATCH_STEPS.length - 1;
export type BuildPath = "template" | "scratch";
/** 从零搭建时模型按模板流程写了第 8–10 步：对到从零搭建的步骤 */
const SCRATCH_FROM_TEMPLATE: Record<number, number> = { 8: 6, 9: 7, 10: 7 };
const stepsOf = (path: BuildPath | undefined) => (path === "scratch" ? SCRATCH_STEPS : BUILD_STEPS);
/** 模板流程的「回到第 N 步」（4 套模板、6 口径、8 基准问题、9 校验）在从零搭建里是第几步 */
export const scratchStepOf = (templateStep: number): number => ({ 4: 3, 5: 4, 6: 5, 8: 6, 9: 7, 10: 7 })[templateStep] ?? templateStep;

/**
 * 页头的 5 大步（单一主助手设计 §3.3、效果图 04「正在搭建本体 · 第 2/5 步」）：把模板路的 11 步、从零路的 8 步归并成用户看得懂的 5 步。
 * 名字与 Kumi 开场白一致：① 定范围 ② 看数据在哪 ③ 定对象和关系 ④ 定指标口径 ⑤ 检查并发布。
 */
export const BUILD_PHASES: readonly string[] = [
  msg("build-phase::定范围"),
  msg("build-phase::看数据在哪"),
  msg("build-phase::定对象和关系"),
  msg("build-phase::定指标口径"),
  msg("build-phase::检查并发布"),
];
export const BUILD_PHASE_TOTAL = BUILD_PHASES.length;
/**
 * 模板路（BUILD_STEPS 0–10）→ 大步：复用公共本体、定范围 → ①；盘点、取样（看数据在哪、长什么样）→ ②；
 * 套模板、关系（对象与关系成形）→ ③；口径、划分（指标怎么算、按什么拆）→ ④；基准问题、校验、评审（发布前的检查）→ ⑤。
 */
const TEMPLATE_PHASE = [1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5] as const;
/** 从零路（SCRATCH_STEPS 0–7）→ 大步：复用、定范围 → ①；数据从哪来 → ②；长出类型、找关系 → ③；定指标 → ④；基准问题、检查与发布 → ⑤ */
const SCRATCH_PHASE = [1, 1, 2, 3, 3, 4, 5, 5] as const;

/** 第几步（按路）→ 页头的第几大步（1–5）；越界时取最近的一端 */
export function phaseOf(step: number, path?: BuildPath): number {
  const table: readonly number[] = path === "scratch" ? SCRATCH_PHASE : TEMPLATE_PHASE;
  const i = Math.max(0, Math.min(table.length - 1, Math.round(Number.isFinite(step) ? step : 0)));
  return table[i];
}

/** 一项要人定的决定：choice 是已经选的（没有 = 还没问）；pending = 用户选了「先按推荐，之后再看」 */
export type BuildDecision = { id: string; title: string; choice?: string; recommended?: string; pending?: boolean; step?: number };

export type BuildState = {
  step: number;
  /** 哪条路：按模板（默认）/ 从零搭建；步骤名按路走 */
  path?: BuildPath;
  decisions: BuildDecision[];
  /** 最近一次更新（毫秒）与在哪个会话里 */
  updatedAt?: number;
  sessionId?: string;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** 草稿里的 build（可能是旧的、不完整的）→ BuildState；不是构建进度时 null */
export function buildStateOf(raw: unknown): BuildState | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const step = Number(o.step);
  const path: BuildPath | undefined = o.path === "scratch" ? "scratch" : o.path === "template" ? "template" : undefined;
  if (!Number.isInteger(step) || step < 0 || step > (path === "scratch" ? LAST_SCRATCH_STEP : LAST_BUILD_STEP)) return null;
  const decisions: BuildDecision[] = [];
  for (const d of Array.isArray(o.decisions) ? o.decisions.slice(0, 100) : []) {
    if (!d || typeof d !== "object") continue;
    const x = d as Record<string, unknown>;
    const id = str(x.id, 80);
    const title = str(x.title, 200);
    if (!id || !title) continue;
    const choice = str(x.choice, 200);
    const recommended = str(x.recommended, 200);
    const s = Number(x.step);
    decisions.push({ id, title, ...(choice ? { choice } : {}), ...(recommended ? { recommended } : {}), ...(x.pending === true ? { pending: true } : {}), ...(Number.isInteger(s) && s >= 0 && s <= LAST_BUILD_STEP ? { step: s } : {}) });
  }
  return { step, ...(path ? { path } : {}), decisions, ...(typeof o.updatedAt === "number" ? { updatedAt: o.updatedAt } : {}), ...(typeof o.sessionId === "string" ? { sessionId: o.sessionId } : {}) };
}

/**
 * 合并一次更新：决定按 id 覆盖或追加（模型可以只传这一批），步骤换成新的。
 * 换了路（模板 ↔ 从零搭建），或者在另一个会话里从第 0–1 步重新开始：进度清零，不沿用上一条路的决定（真实模型走查 8）。
 * 从零搭建时模型按模板流程写了第 8–10 步，对到从零搭建的步骤。
 */
export function mergeBuildState(prev: BuildState | null, next: { step: number; decisions?: BuildDecision[]; path?: BuildPath }, meta: { at: number; sessionId?: string }): BuildState {
  const path = next.path ?? prev?.path;
  const restart = !!prev && ((!!next.path && (prev.path ?? "template") !== next.path) || (!!meta.sessionId && !!prev.sessionId && meta.sessionId !== prev.sessionId && next.step <= 1));
  if (restart) prev = null;
  const step = path === "scratch" && next.step > LAST_SCRATCH_STEP ? (SCRATCH_FROM_TEMPLATE[next.step] ?? LAST_SCRATCH_STEP) : next.step;
  next = { ...next, step };
  const list = [...(prev?.decisions ?? [])];
  for (const d of next.decisions ?? []) {
    const i = list.findIndex((x) => x.id === d.id);
    const merged: BuildDecision = { ...(i >= 0 ? list[i] : {}), ...d, step: d.step ?? (i >= 0 ? list[i].step : next.step) };
    if (d.pending !== true) delete merged.pending;
    if (i >= 0) list[i] = merged;
    else list.push(merged);
  }
  return buildStateOf({ step: next.step, ...(path ? { path } : {}), decisions: list, updatedAt: meta.at, ...(meta.sessionId ? { sessionId: meta.sessionId } : {}) })!;
}

/** 每个会话各自的进度最多留几份（按更新时间留最新的） */
const SESSIONS_MAX = 12;

/**
 * 按会话取进度（真实模型走查 9：几个业务在不同会话里搭，进度只有一份、互相覆盖）：这个会话自己的那份；
 * 没有（新会话说「接着完善」）就用最近一次的。
 */
export function sessionBuildState(raw: unknown, sessionId?: string): BuildState | null {
  const own = sessionId ? (raw as { sessions?: Record<string, unknown> } | undefined)?.sessions?.[sessionId] : undefined;
  return buildStateOf(own) ?? buildStateOf(raw);
}

/**
 * 记一次进度：只改这个会话自己的那份（sessions[会话]），顶层留最近一次的（检查卡、发布检查读它）。
 * 这个会话还没有记录时：第 2 步以后是接着上一次（新会话里「接着完善」），第 0–1 步从头开始。
 */
export function mergeSessionBuild(raw: Record<string, unknown> | undefined, next: { step: number; decisions?: BuildDecision[]; path?: BuildPath }, meta: { at: number; sessionId?: string }): { build: Record<string, unknown>; state: BuildState } {
  const base = raw ?? {};
  const sessions = { ...((base.sessions as Record<string, unknown> | undefined) ?? {}) };
  const own = meta.sessionId ? buildStateOf(sessions[meta.sessionId]) : null;
  const latest = buildStateOf(base);
  const prev = own ?? (latest && (next.step > 1 || latest.sessionId === meta.sessionId) ? latest : null);
  const state = mergeBuildState(prev, next, meta);
  if (meta.sessionId) sessions[meta.sessionId] = state;
  const kept = Object.entries(sessions)
    .sort((a, b) => Number((b[1] as { updatedAt?: number })?.updatedAt ?? 0) - Number((a[1] as { updatedAt?: number })?.updatedAt ?? 0))
    .slice(0, SESSIONS_MAX);
  const { step: _s, path: _p, decisions: _d, updatedAt: _u, sessionId: _i, ...rest } = base;
  return { build: { ...rest, ...state, sessions: Object.fromEntries(kept) }, state };
}

export type BuildSummary = { step: number; stepTitle: string; decided: number; total: number; pending: number; pendingTitles: string[] };

export function buildSummary(s: BuildState, locale: Locale = "zh"): BuildSummary {
  const decided = s.decisions.filter((d) => d.choice).length;
  const pendingList = s.decisions.filter((d) => d.pending);
  return { step: s.step, stepTitle: translate(locale, stepsOf(s.path)[s.step]), decided, total: s.decisions.length, pending: pendingList.length, pendingTitles: pendingList.map((d) => d.title) };
}

export const PROGRESS_LINE = msg("第 {step} 步 · {title} · 已决定 {decided} / 约 {total}");
export const PROGRESS_LINE_NO_DECISIONS = msg("第 {step} 步 · {title}");
export const PENDING_LINE = msg("还有 {n} 项按推荐暂定，之后再看");
export const PENDING_LINE_TITLES = msg("{line}：{titles}");

/**
 * 工具结果里的结构化进度（M2-12）：页头按界面语言渲染，不用运行时语言写好的句子。
 * stepKey 是步骤名的源文案键（BUILD_STEPS），只含数字和键——结果被截断时页头也能从开头读出来。
 */
export type BuildProgressData = { step: number; stepKey: string; decided: number; total: number; pending: number; /** 页头的第几大步（1–5，phaseOf） */ phase?: number };

export function buildProgressData(s: BuildState): BuildProgressData {
  return { step: s.step, phase: phaseOf(s.step, s.path), stepKey: stepsOf(s.path)[s.step], decided: s.decisions.filter((d) => d.choice).length, total: s.decisions.length, pending: s.decisions.filter((d) => d.pending).length };
}

/** 暂定项的题目（用户写的，原样显示） */
export const pendingTitlesOf = (s: BuildState): string[] => s.decisions.filter((d) => d.pending).map((d) => d.title);

/** 按语言渲染：line =「第 6 步 · 口径 · 已决定 12 / 约 22」；pending =「还有 N 项按推荐暂定，之后再看：题目、题目」（没有暂定项时没有） */
export function buildProgressText(p: BuildProgressData & { pendingTitles?: string[] }, locale: Locale = "zh"): { line: string; pending?: string } {
  const title = BUILD_STEPS.includes(p.stepKey) || SCRATCH_STEPS.includes(p.stepKey) ? translate(locale, p.stepKey) : translate(locale, BUILD_STEPS[p.step] ?? "");
  const line = p.total ? translate(locale, PROGRESS_LINE, { step: p.step, title, decided: p.decided, total: p.total }) : translate(locale, PROGRESS_LINE_NO_DECISIONS, { step: p.step, title });
  if (!p.pending) return { line };
  const head = translate(locale, PENDING_LINE, { n: p.pending });
  const titles = (p.pendingTitles ?? []).filter(Boolean);
  return { line, pending: titles.length ? translate(locale, PENDING_LINE_TITLES, { line: head, titles: titles.join(locale === "en" ? ", " : "、") }) : head };
}

/** 页头的一句话：「第 6 步 · 口径 · 已决定 12 / 约 22」（给模型看的结果与检查卡用） */
export function progressLine(s: BuildState, locale: Locale = "zh"): string {
  return buildProgressText(buildProgressData(s), locale).line;
}

/** 已发布的本体在别的会话里读到时的进度行（不说「已建到第 8 步」：那是上一次搭建的步数，本体已经能用了） */
export const PUBLISHED_LINE = msg("已发布 v{v}，可以在它基础上继续完善");
export function publishedLine(v: number, locale: Locale = "zh"): string {
  return translate(locale, PUBLISHED_LINE, { v });
}

/** 「还有 N 项按推荐暂定」；没有暂定项时 null */
export function pendingLine(s: BuildState, locale: Locale = "zh"): string | null {
  const n = s.decisions.filter((d) => d.pending).length;
  return n ? translate(locale, PENDING_LINE, { n }) : null;
}

// ── 人能看懂：还缺业务说明的条目 ──

export type UndescribedKind = "type" | "property" | "link" | "metric" | "constraint";
export type Undescribed = { kind: UndescribedKind; name: string; title: string };

/** 草稿里还没有业务说明的类型、属性、关系、指标、验证规则（已退役的不算；主键以外的技术属性同样要写——业务人员会在抽屉里看到它） */
export function undescribed(def: Pick<OntologyDef, "types" | "links" | "metrics" | "constraints"> & Partial<Pick<OntologyDef, "extends">>): Undescribed[] {
  // 草稿可能暂时不合法（模型交的说明是对象、属性里有 null）：只认字符串，非对象的条目跳过，不抛错（fix/save-ontology-robust）
  const blank = (s: unknown) => typeof s !== "string" || !s.trim();
  const objs = <T>(xs: unknown): T[] => (Array.isArray(xs) ? xs.filter((x): x is T => !!x && typeof x === "object") : []);
  const out: Undescribed[] = [];
  for (const t of objs<ObjectTypeDef>(def.types)) {
    if (t.retired) continue;
    if (blank(t.description)) out.push({ kind: "type", name: t.name, title: t.title || t.name });
    for (const p of objs<PropertyDef>(t.properties)) if (!p.retired && blank(p.description)) out.push({ kind: "property", name: `${t.name}.${p.name}`, title: `${t.title || t.name} · ${p.title || p.name}` });
  }
  for (const [ty, ext] of Object.entries(def.extends ?? {})) for (const p of objs<PropertyDef>(ext?.properties)) if (!p.retired && blank(p.description)) out.push({ kind: "property", name: `${ty}.${p.name}`, title: `${ty} · ${p.title || p.name}` });
  for (const l of objs<LinkDef>(def.links)) if (blank(l.description)) out.push({ kind: "link", name: l.name, title: l.title || l.name });
  for (const m of objs<MetricDef>(def.metrics).filter((x) => !isMetricReuse(x))) if (blank(m.description)) out.push({ kind: "metric", name: m.name, title: m.title || m.name });
  for (const c of objs<ConstraintDef>(def.constraints)) if (blank(c.description)) out.push({ kind: "constraint", name: c.name, title: c.message || c.name });
  return out;
}
