/**
 * 改进建议（P1 E1，设计 §12.1；计划 §A.6 / E1）：Agent 用本体时「没找到 / 分不清 / 缺指标 / 被纠正 / 问过」的记录，攒够次数后
 * 由评判模型对每条只提一个假设，确定性校验后按检查变化的三档分流。
 *
 * 记（只存叫法、次数、人数，不存整句话；会话内容不出会话）：
 * - recordGap(tc, e)：resolve_entity 的 none / 分不清的 partial（E4 调）、compute_metric / describe_ontology 的「没有这个指标」、
 *   report_ontology_gap（Agent 记用户的纠正、问到本体里没有的概念）。叫法截到 80 字，upsert onto_gaps（次数 + 1、人数去重到 20）；
 *   每次运行最多 10 条；dismissed 且 30 天内的不重新打开；失败只记日志，不影响工具结果。
 * - noteMetricComputed + 运行结束钩子 recordAsked：这次顶层运行调过成功的 compute_metric → asked 行（key = gapKey("asked", 用户原话)，
 *   不存原话；detail.runIds 保留最近 3 个、detail.metrics 是规范名），给 E5 的 supplementBenchmark 从真实提问补基准题。
 * - 不记：评估会话（eval）、调试会话（debug）、搭建模式的运行、基准问题评估（tc.ontologyEval）。
 *
 * 处理（processGaps，每个本体一次；每天的定时任务、公共本体「检查变化」都跑；登记在 gap-jobs.ts）：
 * 1. 先对一遍上次的结果（待评审的变更发布了 / 撤回了、缺的指标补上了、自动加的同义词被撤销了）；
 * 2. 取过门槛的 open 缺口（最近 30 天出现过、次数 ≥ 3，纠正 ≥ 2），按次数排、最多 10 条；
 * 3. 评判模型（评估设置里的，judgeCompleter）对每条只选一种：同义词 / 别名 / 说明 / 缺指标 / 不是本体的问题，写一句理由；
 *    没配评判模型、回答不合格、校验不过（目标不在、和别的东西撞名）的一律降级为「待处理」交给搭建模式；
 * 4. 分流：同义词 → 变更交给 autoApply（只新增 → 自动发布新版本并通知编辑者，可撤销；自动应用关着 → 草稿待处理）；
 *    别名 → 写 onto_aliases（不是定义、不出版本，可撤销；撤销后 30 天内不再自动加）；
 *    同义词 / 别名要 ≥ GAP_AUTO_USERS_MIN（2）个人用过才自动写，只有一个人的进待处理（Semantica 建议 3）；说明 → 变更进草稿待评审；
 *    缺指标 → 「待处理」提醒，按钮是现有的「让助手处理」（预填写好缺什么）；不是本体的问题 → dismissed，记一条提醒。
 * 结果写草稿 build.gaps.report（条目复用 DriftItem：usage_gap / usage_alias / benchmark_added）与 build.gaps.evidence
 * （来自缺口的变更的依据，评审卡「依据」一行）；待处理并进 pendingDriftItems → 概览「待处理」与公共本体「检查变化」。
 */
import { randomUUID } from "node:crypto";
import { In, MoreThanOrEqual } from "typeorm";
import { repo, isUniqueViolation } from "../db/data-source.ts";
import { OntoAliases, OntoGaps, Sessions, Workspaces } from "../db/entities.ts";
import { ApiError, audit, fail, type Context } from "../store";
import { log } from "../log";
import { onRunFinished, type RunCompleted } from "../engine/run-hooks";
import type { ToolContext } from "../engine/tools.ts";
import type { Completer } from "../evals/deepeval";
import type { OntologyRuntime } from "./runtime.ts";
import type { BuildNote } from "../../shared/ontology/build/profile.ts";
import { changeHash } from "../../shared/ontology/changes.ts";
import { diffDefs } from "../../shared/ontology/diff.ts";
import { pendingDriftItems, type DriftItem } from "../../shared/ontology/drift.ts";
import {
  ASKED_RUN_IDS_MAX,
  GAP_AUTO_USERS_MIN,
  GAP_CORRECTION_MIN,
  GAP_EXPECTED_MAX,
  GAP_MIN_COUNT,
  GAP_PER_RUN_MAX,
  GAP_PROPOSAL_SCHEMA,
  GAP_TERM_MAX,
  GAP_TEXT,
  GAP_UNDO_COOLDOWN_DAYS,
  GAP_USERS_MAX,
  GAP_WINDOW_DAYS,
  gapEvidenceOf,
  gapKey,
  gapReportOf,
  parseGapProposal,
  type AskedDetail,
  type GapEvent,
  type GapEvidenceMap,
  type GapKind,
  type GapProposal,
  type GapReport,
  type GapUsage,
} from "../../shared/ontology/gaps.ts";
import { sha256Hex } from "../../shared/ontology/hash.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { templateVars } from "../../shared/ontology/template.ts";
import { TRIGGER_LEN_MAX, emptyDef, isMetricReuse, type ChangeOp, type OntologyDef } from "../../shared/ontology/types.ts";
import { getOntology, ontologyData, publisherCtx } from "./defs.ts";

const DAY = 86_400_000;
/** 一次处理最多几条 */
export const GAP_PROCESS_MAX = 10;
const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return (s ? JSON.parse(s) : fallback) ?? fallback;
  } catch {
    return fallback;
  }
};
const newId = (p: string) => `${p}_${randomUUID().replaceAll("-", "")}`;
const sys = (ctx: Context): Context => ({ ...ctx, role: "owner", system: true });

// ---------------------------------------------------------------- 记

/** 一次运行的状态（内存里；运行结束钩子清掉，6 小时没结束的也清掉） */
type RunState = { at: number; skip: boolean; count: number; asked?: { workspaceId: string; userId: string; key: string; metrics: Map<string, Set<string>> } };
const runs = new Map<string, RunState>();
const pendingStates = new Map<string, Promise<RunState>>();
const RUN_STATE_TTL = 6 * 3600_000;

/** 这次运行记不记：评估 / 调试会话、搭建模式、基准问题评估都不记（计划 §0.2 第 8 条） */
async function shouldSkip(tc: ToolContext): Promise<boolean> {
  if (tc.ontologyEval) return true;
  const ws = tc.ctx.workspaceId;
  const s = await repo(Sessions).findOne({ where: { id: tc.sessionId, workspaceId: ws }, select: { id: true, kind: true } });
  if (s && (s.kind === "eval" || s.kind === "debug")) return true;
  // Kumi 在搭建模式里不记缺口：搭建对话本身就在补
  return tc.build?.active === true;
}

async function runState(tc: ToolContext): Promise<RunState> {
  const hit = runs.get(tc.runId);
  if (hit) return hit;
  let p = pendingStates.get(tc.runId);
  if (!p) {
    p = shouldSkip(tc)
      .catch(() => true)
      .then((skip) => {
        const now = Date.now();
        for (const [k, v] of runs) if (now - v.at > RUN_STATE_TTL) runs.delete(k);
        const st: RunState = runs.get(tc.runId) ?? { at: now, skip, count: 0 };
        runs.set(tc.runId, st);
        pendingStates.delete(tc.runId);
        return st;
      });
    pendingStates.set(tc.runId, p);
  }
  return p;
}

type GapDetail = { expected?: string; metric?: string; candidates?: string[] };

/** upsert 一条缺口（不经运行状态；recordGap 与测试共用） */
export async function upsertGap(workspaceId: string, e: GapEvent, now = Date.now()): Promise<void> {
  const term = String(e.term ?? "").trim().slice(0, GAP_TERM_MAX);
  if (!term) return;
  const key = gapKey(e.kind, term).slice(0, 255);
  if (!key) return;
  const detail: GapDetail = {};
  if (e.detail?.expected) detail.expected = String(e.detail.expected).trim().slice(0, GAP_EXPECTED_MAX);
  if (e.detail?.metric) detail.metric = String(e.detail.metric).slice(0, 120);
  if (e.detail?.candidates?.length) detail.candidates = e.detail.candidates.slice(0, 4).map((c) => String(c).slice(0, 120));
  const gaps = repo(OntoGaps);
  const where = { workspaceId, ontologyId: e.ontologyId, kind: e.kind, key };
  const firstUsers = JSON.stringify(e.userId ? [e.userId] : []);
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await gaps.findOne({ where });
    if (!row) {
      try {
        await gaps.insert({ id: newId("gap"), ...where, term, count: 1, users: firstUsers, detail: JSON.stringify(detail), status: "open", firstSeenAt: now, lastSeenAt: now, processedAt: null, proposal: null, changeIds: null });
        return;
      } catch (err) {
        if (isUniqueViolation(err) && attempt === 0) continue;
        throw err;
      }
    }
    // 撤销过 / 判过不是本体问题的：冷却期内只记次数，不重新打开；过了冷却期从头算
    if (row.status === "dismissed" && (row.processedAt ?? 0) <= now - GAP_UNDO_COOLDOWN_DAYS * DAY) {
      await gaps.update({ workspaceId, id: row.id }, { term, count: 1, users: firstUsers, detail: JSON.stringify(detail), status: "open", firstSeenAt: now, lastSeenAt: now, processedAt: null, proposal: null, changeIds: null });
      return;
    }
    const users = parseJson<string[]>(row.users, []).filter((u) => typeof u === "string");
    if (e.userId && !users.includes(e.userId)) users.push(e.userId);
    const prev = parseJson<GapDetail>(row.detail, {});
    await gaps.update({ workspaceId, id: row.id }, { count: row.count + 1, users: JSON.stringify(users.slice(-GAP_USERS_MAX)), detail: JSON.stringify({ ...prev, ...detail }), lastSeenAt: now });
    return;
  }
}

/**
 * 记一条改进建议（工具里调）：跳过评估 / 调试 / 搭建模式 / 基准问题评估的运行；每次运行最多 10 条；
 * 失败只记日志，不影响工具结果。
 */
export async function recordGap(tc: ToolContext, e: Omit<GapEvent, "userId" | "runId">): Promise<void> {
  try {
    const st = await runState(tc);
    if (st.skip || st.count >= GAP_PER_RUN_MAX) return;
    st.count++;
    await upsertGap(tc.ctx.workspaceId, { ...e, userId: tc.ctx.userId, runId: tc.runId });
  } catch (err) {
    log.warn("记改进建议失败", { err });
  }
}

/** 这次运行记不记缺口 / 建议（评估、调试、搭建模式、基准问题评估都不记；缺什么自己提 server/suggestions/ 共用这一条） */
export async function recordingSkipped(tc: ToolContext): Promise<boolean> {
  try {
    return (await runState(tc)).skip;
  } catch {
    return true;
  }
}

/** compute_metric 算成功了一次（ontologyId 是指标所属的本体，metric 是规范名）：运行结束时写 asked 行 */
export async function noteMetricComputed(tc: ToolContext, ontologyId: string, metric: string): Promise<void> {
  try {
    const text = tc.userText?.trim();
    if (!text) return;
    const st = await runState(tc);
    if (st.skip) return;
    st.asked ??= { workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId, key: gapKey("asked", text), metrics: new Map() };
    const set = st.asked.metrics.get(ontologyId) ?? new Set<string>();
    set.add(metric);
    st.asked.metrics.set(ontologyId, set);
  } catch (err) {
    log.warn("记成功的提问失败", { err });
  }
}

/**
 * 成功的提问（运行结束钩子）：这次顶层运行调过成功的 compute_metric → 每个用到的本体一行 asked（只存问题哈希、人、次数、
 * 最近 3 个 runId、算过的指标的规范名）。自动规则请 Agent 分析的会话（automation）不算提问；补成题的行（applied）只累计。
 */
export async function recordAsked(e: RunCompleted, now = Date.now()): Promise<void> {
  const st = runs.get(e.runId);
  runs.delete(e.runId);
  pendingStates.delete(e.runId);
  const a = st?.asked;
  if (!a || st.skip || e.status !== "completed" || e.workspaceId !== a.workspaceId) return;
  const s = await repo(Sessions).findOne({ where: { id: e.sessionId, workspaceId: e.workspaceId }, select: { id: true, kind: true } });
  if (s?.kind === "automation") return;
  const gaps = repo(OntoGaps);
  for (const [ontologyId, metrics] of a.metrics) {
    const where = { workspaceId: a.workspaceId, ontologyId, kind: "asked", key: a.key };
    for (let attempt = 0; attempt < 2; attempt++) {
      const row = await gaps.findOne({ where });
      if (!row) {
        const detail: AskedDetail = { runIds: [e.runId], metrics: [...metrics] };
        try {
          await gaps.insert({ id: newId("gap"), ...where, term: "", count: 1, users: JSON.stringify(a.userId ? [a.userId] : []), detail: JSON.stringify(detail), status: "open", firstSeenAt: now, lastSeenAt: now, processedAt: null, proposal: null, changeIds: null });
          break;
        } catch (err) {
          if (isUniqueViolation(err) && attempt === 0) continue;
          throw err;
        }
      }
      const users = parseJson<string[]>(row.users, []).filter((u) => typeof u === "string");
      if (a.userId && !users.includes(a.userId)) users.push(a.userId);
      const prev = parseJson<Partial<AskedDetail>>(row.detail, {});
      const runIds = [...(prev.runIds ?? []).filter((x) => typeof x === "string" && x !== e.runId), e.runId].slice(-ASKED_RUN_IDS_MAX);
      const all = [...new Set([...(prev.metrics ?? []).filter((m) => typeof m === "string"), ...metrics])];
      const detail: AskedDetail = { runIds, ...(all.length ? { metrics: all } : {}) };
      await gaps.update({ workspaceId: a.workspaceId, id: row.id }, { count: row.count + 1, users: JSON.stringify(users.slice(-GAP_USERS_MAX)), detail: JSON.stringify(detail), lastSeenAt: now });
      break;
    }
  }
}
onRunFinished(async (e) => {
  try {
    await recordAsked(e);
  } catch (err) {
    log.warn("写成功的提问失败", { err });
  }
});

// ---------------------------------------------------------------- 处理

type GapRow = Awaited<ReturnType<typeof loadRows>>[number];
async function loadRows(workspaceId: string, ontologyId: string, statuses: string[]) {
  const rows = await repo(OntoGaps).find({ where: { workspaceId, ontologyId, status: In(statuses) } });
  return rows.filter((r) => r.kind !== "asked").map((r) => ({ ...r, kind: r.kind as Exclude<GapKind, "asked">, userList: parseJson<string[]>(r.users, []), info: parseJson<GapDetail>(r.detail, {}) }));
}

const usageOf = (g: GapRow): GapUsage => ({ gapId: g.id, kind: g.kind, term: g.term, count: g.count, users: g.userList.length, lastSeenAt: g.lastSeenAt });
const facts = (g: GapRow) => ({ term: g.term, count: g.count, users: g.userList.length, days: GAP_WINDOW_DAYS });
const note = (message: string, params: Record<string, string | number>): BuildNote => ({ message, params });
const itemId = (...parts: string[]) => "gap:" + sha256Hex(parts.join("\n")).slice(0, 12);
const guidanceName = (g: { key: string; kind: string }) => `usage_${sha256Hex(`${g.kind}\n${g.key}`).slice(0, 8)}`;

/** 给评判模型的目录（类型、属性、指标、分群的名字 / 标题 / 同义词；实体类型最多 50 个对象标题） */
type Catalog = {
  types: { name: string; title: string; synonyms?: string[]; properties: { name: string; title: string }[] }[];
  metrics: { name: string; title: string; synonyms?: string[] }[];
  segments: { name: string; title: string; synonyms?: string[] }[];
  objects: { _oid: string; type: string; title: string }[];
};
const OBJECTS_PER_TYPE = 50;
const syn = (x: { synonyms?: string[] }) => (x.synonyms?.length ? { synonyms: x.synonyms } : {});

async function buildCatalog(actor: Context, ontologyId: string, def: OntologyDef): Promise<{ catalog: Catalog; rt: OntologyRuntime | null }> {
  const catalog: Catalog = {
    types: def.types.filter((t) => !t.retired).map((t) => ({ name: t.name, title: t.title, ...syn(t), properties: t.properties.filter((p) => !p.retired).slice(0, 40).map((p) => ({ name: p.name, title: p.title })) })),
    metrics: def.metrics.flatMap((m) => (isMetricReuse(m) ? [] : [{ name: m.name, title: m.title, ...syn(m) }])),
    segments: (def.segments ?? []).map((s) => ({ name: s.name, title: s.title, ...syn(s) })),
    objects: [],
  };
  let rt: OntologyRuntime;
  try {
    const { loadRuntime } = await import("./runtime.ts");
    rt = await loadRuntime(actor, { ids: [ontologyId] });
  } catch (e) {
    log.warn("缺口处理装本体运行时失败", { err: e });
    return { catalog, rt: null };
  }
  const { scanRaw } = await import("../engine/tables/query.ts");
  const { storedTarget } = await import("./objects.ts");
  const { fetchLive } = await import("./live.ts");
  for (const t of rt.types.values()) {
    if (t.kind !== "entity") continue;
    const titleOf = (r: Record<string, unknown>) => String(r[t.titleProperty] ?? r._key ?? "");
    try {
      if (t.origin === "native") {
        let n = 0;
        for await (const r of scanRaw(storedTarget(actor, rt, t.name), {}, OBJECTS_PER_TYPE)) {
          catalog.objects.push({ _oid: String(r._oid), type: t.name, title: titleOf(r) });
          if (++n >= OBJECTS_PER_TYPE) break;
        }
      } else if (!(t.sources ?? []).some((s) => templateVars(s.input ?? {}).some((v) => v.startsWith("range.")))) {
        const r = await fetchLive(actor, rt, t.name, { limit: OBJECTS_PER_TYPE });
        for (const row of r.rows.slice(0, OBJECTS_PER_TYPE)) catalog.objects.push({ _oid: String(row._oid), type: t.name, title: titleOf(row) });
      }
    } catch (e) {
      if (!(e instanceof ApiError)) log.warn("缺口处理取对象标题失败", { err: e });
    }
  }
  return { catalog, rt };
}

const KIND_TEXT: Record<string, string> = {
  resolve_none: "Users referred to this term but nothing in the ontology matched it.",
  resolve_partial: "Users referred to this term and several objects matched; the agent could not tell which one was meant.",
  metric_missing: "The agent was asked for this metric but the ontology has no such metric.",
  correction: "Users corrected the agent's understanding of this term (naming, definition or scope).",
};

/** 评判模型的提示词（给模型看的固定指令，英文；叫法与目录是用户内容） */
export function proposalPrompt(g: { kind: string; term: string; count: number; users: number; expected?: string; metric?: string; candidates?: string[] }, catalog: Catalog): string {
  return [
    "You maintain a marketing team's ontology (a shared vocabulary of object types, properties, metrics and segments that an AI agent uses to answer questions).",
    `A usage gap was seen ${g.count} times from ${g.users} people in the last ${GAP_WINDOW_DAYS} days. ${KIND_TEXT[g.kind] ?? ""}`,
    `Term: ${JSON.stringify(g.term)}`,
    g.expected ? `What the user meant: ${JSON.stringify(g.expected)}` : "",
    g.metric ? `Metric name the agent asked for: ${JSON.stringify(g.metric)}` : "",
    g.candidates?.length ? `Candidates that matched: ${JSON.stringify(g.candidates)}` : "",
    "Ontology catalog (JSON):",
    JSON.stringify(catalog),
    "Pick exactly ONE hypothesis and give a one-sentence reason (in the same language as the term):",
    '- "synonym": the term is another name for an existing type / property / metric / segment. Set targetRef ("type" | "property" | "metric" | "segment"), targetName (its name), and targetType (the type name, only for a property).',
    '- "alias": the term is another name for one specific object listed in "objects". Set objectId (its _oid) and objectType (its type).',
    '- "guidance": the agent needs a short note to interpret the term correctly. Set text (one or two sentences, same language as the term), triggers (up to 8 short words that should bring up the note), and optionally on (type name) or metric (metric name).',
    '- "metric": a metric is missing. Set need (describe what is missing in one sentence; do NOT write a formula).',
    '- "none": this is not an ontology problem (for example the question is outside what the ontology covers).',
    "Only use names that exist in the catalog. Do not invent objects. Do not change anything just to make a benchmark question pass.",
  ]
    .filter(Boolean)
    .join("\n");
}

async function askJudge(completer: Completer, g: GapRow, catalog: Catalog): Promise<GapProposal | null> {
  try {
    const text = await completer(proposalPrompt({ kind: g.kind, term: g.term, count: g.count, users: g.userList.length, ...g.info }, catalog), GAP_PROPOSAL_SCHEMA);
    const json = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    return parseGapProposal(JSON.parse(json));
  } catch (e) {
    log.warn("缺口提议：评判模型没给出合格的回答", { err: e });
    return null;
  }
}

/** 名字 / 标题 / 同义词规范化后的占用表（→ 归属）：同义词不能和别的东西撞 */
function namesInUse(def: OntologyDef, rt: OntologyRuntime | null): Map<string, string> {
  const out = new Map<string, string>();
  const put = (owner: string, words: (string | undefined)[]) => {
    for (const w of words) {
      const n = w ? normalizeText(w) : "";
      if (n && !out.has(n)) out.set(n, owner);
    }
  };
  for (const t of def.types) {
    put(`type/${t.name}`, [t.name, t.title, ...(t.synonyms ?? [])]);
    for (const p of t.properties) put(`property/${t.name}/${p.name}`, [p.title, ...(p.synonyms ?? [])]);
  }
  for (const m of def.metrics) if (!isMetricReuse(m)) put(`metric/${m.name}`, [m.name, m.title, ...(m.synonyms ?? [])]);
  for (const s of def.segments ?? []) put(`segment/${s.name}`, [s.name, s.title, ...(s.synonyms ?? [])]);
  // 运行时里别的单元（场景用到的公共类型、公共本体的指标）也不能撞
  for (const t of rt?.types.values() ?? []) put(`rt-type/${t.name}`, [t.title, ...(t.synonyms ?? [])]);
  for (const m of rt?.metrics.values() ?? []) put(`rt-metric/${m.name}`, [m.def.title, ...(m.def.synonyms ?? [])]);
  for (const s of rt?.segments?.values() ?? []) put(`rt-segment/${s.name}`, [s.def.title, ...(s.def.synonyms ?? [])]);
  return out;
}

/** 同义词落到定义上（null = 目标不在；already = 已经有这个叫法） */
function withSynonym(def: OntologyDef, target: Extract<GapProposal, { kind: "synonym" }>["target"], term: string): { next: OntologyDef; owner: string; title: string; already: boolean } | null {
  const next = structuredClone(def);
  const add = (x: { synonyms?: string[] }) => {
    const list = x.synonyms ?? [];
    const already = list.some((s) => normalizeText(s) === normalizeText(term));
    if (!already) x.synonyms = [...list, term];
    return already;
  };
  if (target.ref === "type") {
    const t = next.types.find((x) => x.name === target.name && !x.retired);
    return t ? { next, owner: `type/${t.name}`, title: t.title, already: add(t) } : null;
  }
  if (target.ref === "property") {
    const t = next.types.find((x) => x.name === target.type && !x.retired);
    const p = t?.properties.find((x) => x.name === target.name && !x.retired);
    return t && p ? { next, owner: `property/${t.name}/${p.name}`, title: `${t.title} · ${p.title}`, already: add(p) } : null;
  }
  if (target.ref === "metric") {
    const m = next.metrics.find((x) => !isMetricReuse(x) && x.name === target.name);
    return m && !isMetricReuse(m) ? { next, owner: `metric/${m.name}`, title: m.title, already: add(m) } : null;
  }
  const s = (next.segments ?? []).find((x) => x.name === target.name);
  return s ? { next, owner: `segment/${s.name}`, title: s.title, already: add(s) } : null;
}

/** 叫法和别的对象撞了：resolveEntity 试解析，精确命中了别的对象（不是 except；分群不算） */
async function collides(actor: Context, rt: OntologyRuntime | null, term: string, except: string | null): Promise<boolean> {
  if (!rt) return false;
  try {
    const { resolveEntity } = await import("./resolve.ts");
    const r = await resolveEntity(actor, rt, { text: term, limit: 20 });
    return r.candidates.some((c) => c.exact && c._oid !== except && !c._oid.startsWith("segment:"));
  } catch (e) {
    if (e instanceof ApiError) return false;
    throw e;
  }
}

export type ProcessResult = { processed: number; applied: number; pending: number; dismissed: number; items: DriftItem[] };
export type ProcessOptions = { completer?: Completer | null };

/**
 * 发起处理的身份：定时任务（系统身份）换成最近一次发布这个本体的人（读集成要有人的凭据；来源与标题属性是他确认发布的）；
 * 拿不到就用系统身份。不用本体所有者：编辑者改了来源绑定再发布，就会借所有者的凭据取对象（安全修复，与检查变化同一口径）。
 */
async function actorOf(ctx: Context, ontologyId: string): Promise<Context> {
  if (!ctx.system) return ctx;
  return (await publisherCtx(ctx.workspaceId, ontologyId)) ?? sys(ctx);
}

/**
 * 处理一个本体的改进建议（每天的定时任务、公共本体「检查变化」）。没发布的本体不处理。
 * o.completer：测试注入；不传时取评估设置里的评判模型（没有就 null：全部进「待处理」交给搭建模式）。
 */
export async function processGaps(ctx: Context, ontologyId: string, now = Date.now(), o: ProcessOptions = {}): Promise<ProcessResult> {
  const result: ProcessResult = { processed: 0, applied: 0, pending: 0, dismissed: 0, items: [] };
  const ws = ctx.workspaceId;
  const a = await getOntology(sys(ctx), ontologyId);
  const data = ontologyData(a);
  const pub = data.published;
  if (!pub || !data.v) return result;
  const id = a.id;
  const gaps = repo(OntoGaps);

  // 1. 对一遍上次的结果
  const open = new Set(diffDefs(pub, data.draft ?? pub).map((c) => c.id));
  for (const g of await loadRows(ws, id, ["proposed", "applied"])) {
    const p = parseJson<GapProposal | null>(g.proposal, null);
    const changeIds = parseJson<string[]>(g.changeIds, []);
    const synNow = p?.kind === "synonym" ? withSynonym(pub, p.target, g.term) : null;
    if (g.status === "proposed" && changeIds.length) {
      if (changeIds.some((c) => open.has(c))) continue;
      // 待评审的变更不在草稿里了：发布了算 applied，撤回了算 dismissed（30 天内不再提）
      const live = p?.kind === "synonym" ? !!synNow?.already : p?.kind === "guidance" ? pub.guidance.some((x) => x.name === guidanceName(g)) : false;
      await gaps.update({ workspaceId: ws, id: g.id }, { status: live ? "applied" : "dismissed", processedAt: now });
    } else if (g.status === "proposed") {
      // 缺的指标补上了（名字 / 标题 / 同义词对上了）；挂了 30 天还没人处理的收起来
      const n = normalizeText(g.term);
      const has = pub.metrics.some((m) => !isMetricReuse(m) && [m.name, m.title, ...(m.synonyms ?? [])].some((w) => normalizeText(w) === n));
      if (has) await gaps.update({ workspaceId: ws, id: g.id }, { status: "applied", processedAt: now });
      else if ((g.processedAt ?? now) < now - GAP_WINDOW_DAYS * DAY) await gaps.update({ workspaceId: ws, id: g.id }, { status: "dismissed", processedAt: now });
    } else if (g.status === "applied" && synNow && !synNow.already) {
      // 自动加的同义词被撤销了（撤销自动应用 / 回滚）：30 天内不再自动加
      await gaps.update({ workspaceId: ws, id: g.id }, { status: "dismissed", processedAt: now });
    }
  }

  // 2. 过门槛的
  const due = (await loadRows(ws, id, ["open"]))
    .filter((g) => g.lastSeenAt >= now - GAP_WINDOW_DAYS * DAY && g.count >= (g.kind === "correction" ? GAP_CORRECTION_MIN : GAP_MIN_COUNT))
    .sort((x, y) => y.count - x.count || y.lastSeenAt - x.lastSeenAt)
    .slice(0, GAP_PROCESS_MAX);

  const evidence: GapEvidenceMap = {};
  if (due.length) {
    const actor = await actorOf(ctx, id);
    const completer = o.completer !== undefined ? o.completer : await (await import("../evals/service.ts")).judgeCompleter(sys(ctx), { source: "gap" });
    const built = completer ? await buildCatalog(actor, id, pub) : null;
    const rt = built?.rt ?? null;
    const used = namesInUse(pub, rt);
    const { autoApply } = await import("./auto-apply.ts");
    let def = pub;

    for (const g of due) {
      result.processed++;
      const f = facts(g);
      const usage = usageOf(g);
      let proposal = completer && built ? await askJudge(completer, g, built.catalog) : null;
      const mark = (status: "proposed" | "applied" | "dismissed", changeIds: string[] = []) =>
        gaps.update({ workspaceId: ws, id: g.id }, { status, processedAt: now, proposal: proposal ? JSON.stringify(proposal) : null, changeIds: changeIds.length ? JSON.stringify(changeIds) : null });
      /** 降级：交给搭建模式（「让助手处理」） */
      const handOff = async () => {
        proposal = null;
        const text = g.kind === "correction" && g.info.expected ? note(GAP_TEXT.correctionPending, { ...f, expected: g.info.expected }) : note(GAP_TEXT.unmatchedPending, f);
        result.items.push({ id: itemId("pending", g.id), kind: "usage_gap", status: "pending", gap: g.id, text, next: { kind: "assistant" } });
        result.pending++;
        await mark("proposed");
      };
      if (!proposal) {
        await handOff();
        continue;
      }
      const reason = proposal.reason;

      if (proposal.kind === "none") {
        result.items.push({ id: itemId("none", g.id), kind: "usage_gap", status: "info", gap: g.id, text: note(GAP_TEXT.none, { ...f, reason: reason || "—" }) });
        result.dismissed++;
        await mark("dismissed");
        await audit(sys(ctx), "ontology.gap.dismiss", id, { gapId: g.id, kind: g.kind, by: "judge" });
        continue;
      }

      if (proposal.kind === "metric") {
        const need = proposal.need;
        result.items.push({ id: itemId("metric", g.id), kind: "usage_gap", status: "pending", gap: g.id, text: note(GAP_TEXT.metricPending, { ...f, need }), next: { kind: "assistant", prefill: note(GAP_TEXT.metricPrefill, { ...f, need }) } });
        result.pending++;
        await mark("proposed");
        continue;
      }

      // 只有一个人用过的说法：不自动写（同义词进草稿待处理，别名交给助手）
      const corroborated = g.userList.length >= GAP_AUTO_USERS_MIN;
      if (proposal.kind === "alias") {
        const want = proposal;
        if (!corroborated) {
          await handOff();
          continue;
        }
        const obj = built!.catalog.objects.find((x) => x._oid === want.objectId);
        const norm = normalizeText(g.term);
        const sameTitle = built!.catalog.objects.some((x) => x._oid !== obj?._oid && normalizeText(x.title) === norm);
        if (!obj || !norm || g.term.length > 120 || norm.length > 120 || used.has(norm) || sameTitle || (await collides(actor, rt, g.term, obj._oid))) {
          await handOff();
          continue;
        }
        const aliasId = newId("alias");
        try {
          await repo(OntoAliases).insert({ id: aliasId, workspaceId: ws, ontologyId: id, objectId: obj._oid, type: obj.type, alias: g.term, aliasNorm: norm, source: "gap", gapId: g.id, by: "system", at: now });
        } catch (e) {
          if (!isUniqueViolation(e)) throw e;
          await handOff();
          continue;
        }
        await audit(sys(ctx), "ontology.alias.add", id, { aliasId, objectId: obj._oid, type: obj.type, source: "gap", gapId: g.id });
        const typeTitle = rt?.types.get(obj.type)?.title ?? obj.type;
        result.items.push({ id: itemId("alias", g.id), kind: "usage_alias", status: "applied", class: "auto", gap: g.id, alias: aliasId, text: note(GAP_TEXT.aliasApplied, { ...f, type: typeTitle, title: obj.title }) });
        result.applied++;
        await mark("applied");
        continue;
      }

      // 同义词 / 说明：落到定义上，交给 autoApply 分档（只新增的同义词自动发布；说明待评审）
      let next: OntologyDef;
      let applied: BuildNote;
      let pending: BuildNote;
      if (proposal.kind === "synonym") {
        const norm = normalizeText(g.term);
        const s = withSynonym(def, proposal.target, g.term);
        const owner = used.get(norm);
        const objectTitle = built!.catalog.objects.some((x) => normalizeText(x.title) === norm);
        if (!s || !norm || (owner && owner !== s.owner) || objectTitle || (await collides(actor, rt, g.term, null))) {
          await handOff();
          continue;
        }
        if (s.already) {
          await mark("applied");
          continue;
        }
        next = s.next;
        applied = note(GAP_TEXT.synonymApplied, { ...f, target: s.title });
        pending = note(GAP_TEXT.synonymPending, { ...f, target: s.title });
      } else {
        const gd = proposal;
        const name = guidanceName(g);
        const onOk = !gd.on || def.types.some((t) => t.name === gd.on && !t.retired);
        const metricOk = !gd.metric || def.metrics.some((m) => !isMetricReuse(m) && m.name === gd.metric);
        if (!onOk || !metricOk || def.guidance.some((x) => x.name === name)) {
          await handOff();
          continue;
        }
        const triggers = gd.triggers.length ? gd.triggers : g.term.length <= TRIGGER_LEN_MAX ? [g.term] : [];
        next = structuredClone(def);
        next.guidance = [...next.guidance, { name, text: gd.text, ...(gd.on ? { on: gd.on } : {}), ...(gd.metric ? { metric: gd.metric } : {}), ...(triggers.length ? { triggers } : {}) }];
        applied = pending = note(GAP_TEXT.guidancePending, { ...f, text: gd.text });
      }
      const changes: ChangeOp[] = diffDefs(def, next).map((c) => ({ ...c, ...(reason ? { reason } : {}), evidence: { ...(c.evidence ?? {}), usage } }));
      if (!changes.length) {
        await mark("applied");
        continue;
      }
      const r = await autoApply(actor, id, changes, { notes: new Map(changes.map((c) => [c.id, applied])), ...(corroborated ? {} : { force: "pending" as const }) });
      const ids = changes.map((c) => c.id);
      if (r.status === "applied") {
        def = next;
        result.items.push({ id: itemId("applied", g.id), kind: "usage_gap", status: "applied", class: "auto", gap: g.id, text: applied });
        result.applied++;
        await mark("applied", ids);
      } else {
        for (const c of changes) evidence[c.id] = { hash: changeHash(c), usage };
        result.items.push({ id: itemId("pending", g.id), kind: "usage_gap", status: "pending", gap: g.id, text: pending, changes: ids, next: { kind: "assistant" } });
        result.pending++;
        await mark("proposed", ids);
      }
    }
  }

  await writeGapReport(ctx, id, result.items, now, { evidence, mode: "replace" });
  if (result.processed) await audit(sys(ctx), "ontology.gap.process", id, { processed: result.processed, applied: result.applied, pending: result.pending, dismissed: result.dismissed });
  return result;
}

/**
 * 写处理结果（草稿 build.gaps）。replace：这次的条目 + 上次还没处理掉的待处理（变更还在草稿里的、缺口还在待处理的）；
 * 这次什么都没有、待处理也没变时不写（保留上次的结果，同一天重复跑不会把它冲掉）。append：在上次的结果后面加（补基准题的提醒）。
 */
export async function writeGapReport(ctx: Context, ontologyId: string, items: DriftItem[], now: number, o: { evidence?: GapEvidenceMap; mode: "replace" | "append" }): Promise<void> {
  const { updateDraft } = await import("./auto-apply.ts");
  const a = await getOntology(sys(ctx), ontologyId);
  const data = ontologyData(a);
  const prev = gapReportOf(data.draft?.build);
  const proposed = new Set((await repo(OntoGaps).find({ where: { workspaceId: ctx.workspaceId, ontologyId: a.id, status: "proposed" }, select: { id: true } })).map((r) => r.id));
  const open = new Set(diffDefs(data.published, data.draft ?? data.published ?? emptyDef()).map((c) => c.id));
  const still = (i: DriftItem) => i.status === "pending" && !items.some((x) => x.id === i.id) && (i.changes?.length ? i.changes.some((c) => open.has(c)) : !i.gap || proposed.has(i.gap));
  const carried = (prev?.items ?? []).filter(still);
  if (o.mode === "replace" && !items.length && (!prev || carried.length === prev.items.filter((i) => i.status === "pending").length)) return;
  const report: GapReport = o.mode === "append" ? { at: now, items: [...(prev?.items ?? []).filter((i) => !items.some((x) => x.id === i.id)), ...items] } : { at: now, items: [...items, ...carried] };
  await updateDraft(sys(ctx), a.id, (d) => {
    const build = (d.build as Record<string, unknown>) ?? {};
    const ev: GapEvidenceMap = {};
    for (const [cid, v] of Object.entries({ ...gapEvidenceOf(build), ...(o.evidence ?? {}) })) if (open.has(cid) || o.evidence?.[cid]) ev[cid] = v;
    return { ...d, build: { ...build, gaps: { report, evidence: ev } } };
  });
}

/** 补基准题（E5 的 supplementBenchmark）并把结果写成一条提醒（「从最近的对话补了 2 道基准题：…」） */
export async function supplementAndReport(ctx: Context, ontologyId: string, now = Date.now()): Promise<{ added: { id: string; input: string }[] }> {
  const { supplementBenchmark } = await import("./benchmark-history.ts");
  const r = await supplementBenchmark(ctx, ontologyId, now);
  if (r.added.length) {
    const questions = r.added.map((x) => `「${x.input.length > 40 ? x.input.slice(0, 40) + "…" : x.input}」`).join("、");
    await writeGapReport(ctx, ontologyId, [{ id: itemId("benchmark", String(now)), kind: "benchmark_added", status: "info", text: note(GAP_TEXT.benchmarkAdded, { n: r.added.length, questions }) }], now, { mode: "append" });
  }
  return r;
}

/** 处理缺口 + 补基准题（公共本体「检查变化」末尾调）：一步出错不影响另一步，也不影响检查变化本身 */
export async function runUsageSteps(ctx: Context, ontologyId: string, now = Date.now(), o: ProcessOptions = {}): Promise<void> {
  try {
    await processGaps(ctx, ontologyId, now, o);
  } catch (e) {
    log.warn("处理改进建议失败", { ontologyId, err: e });
  }
  try {
    await supplementAndReport(ctx, ontologyId, now);
  } catch (e) {
    log.warn("从真实提问补基准题失败", { ontologyId, err: e });
  }
}

// ---------------------------------------------------------------- 给自动规则、界面

/** 自动规则 when.gap 的来源：since 之后新进「待处理」的缺口 */
export async function newProposedGaps(ctx: Context, ontologyId: string, since: number): Promise<{ id: string; term: string }[]> {
  const rows = await repo(OntoGaps).find({ where: { workspaceId: ctx.workspaceId, ontologyId, status: "proposed", processedAt: MoreThanOrEqual(since) }, select: { id: true, term: true, kind: true }, take: 50 });
  return rows.filter((r) => r.kind !== "asked").map((r) => ({ id: r.id, term: r.term }));
}

/** GET /ontology/:id/usage：最近一次处理的结果与其中还没处理掉的待处理 */
export async function usageStatus(ctx: Context, ref: string): Promise<{ report: GapReport | null; pending: DriftItem[] }> {
  const a = await getOntology(ctx, ref);
  const data = ontologyData(a);
  const report = gapReportOf(data.draft?.build);
  if (!report) return { report: null, pending: [] };
  const ids = new Set(report.items.map((i) => i.id));
  return { report, pending: pendingDriftItems({ draft: data.draft, published: data.published }).filter((i) => ids.has(i.id)) };
}

export type AliasView = { id: string; alias: string; objectId: string; type: string; ontologyId: string; source: string; canRemove: boolean };

/** 一个对象的别名（对象抽屉「同义词」）：只列看得到的本体里的；能编辑那个本体的人可以删 */
export async function aliasesOf(ctx: Context, objectId: string): Promise<AliasView[]> {
  const rows = await repo(OntoAliases).find({ where: { workspaceId: ctx.workspaceId, objectId }, order: { at: "ASC" }, take: 50 });
  const out: AliasView[] = [];
  const access = new Map<string, "edit" | "view" | null>();
  for (const r of rows) {
    if (!access.has(r.ontologyId))
      access.set(
        r.ontologyId,
        await getOntology(ctx, r.ontologyId, { need: "edit" }).then(
          () => "edit" as const,
          () => getOntology(ctx, r.ontologyId).then(() => "view" as const, () => null),
        ),
      );
    const can = access.get(r.ontologyId);
    if (can) out.push({ id: r.id, alias: r.alias, objectId: r.objectId, type: r.type, ontologyId: r.ontologyId, source: r.source, canRemove: can === "edit" });
  }
  return out;
}

/**
 * 删别名 / 撤销自动加的别名（编辑者以上）：审计 ontology.alias.remove；自动加的（source = gap）同时把缺口标 dismissed，
 * 30 天内不再自动加；处理结果里那条「已自动加」的条目去掉。
 */
export async function removeAlias(ctx: Context, aliasId: string): Promise<{ removed: true }> {
  const row = await repo(OntoAliases).findOne({ where: { workspaceId: ctx.workspaceId, id: aliasId } });
  if (!row) fail(404, "这个同义词已经不在了");
  const r = row!;
  await getOntology(ctx, r.ontologyId, { need: "edit" });
  await repo(OntoAliases).delete({ workspaceId: ctx.workspaceId, id: aliasId });
  await audit(ctx, "ontology.alias.remove", r.ontologyId, { aliasId, objectId: r.objectId, alias: r.alias, source: r.source });
  if (r.source === "gap" && r.gapId) {
    await repo(OntoGaps).update({ workspaceId: ctx.workspaceId, id: r.gapId }, { status: "dismissed", processedAt: Date.now() });
    await audit(ctx, "ontology.gap.dismiss", r.ontologyId, { gapId: r.gapId, by: "undo" });
  }
  try {
    const { updateDraft } = await import("./auto-apply.ts");
    const a = await getOntology(sys(ctx), r.ontologyId);
    const prev = gapReportOf(ontologyData(a).draft?.build);
    if (prev?.items.some((i) => i.alias === aliasId))
      await updateDraft(sys(ctx), a.id, (d) => {
        const build = (d.build as Record<string, unknown>) ?? {};
        const g = (build.gaps as Record<string, unknown>) ?? {};
        return { ...d, build: { ...build, gaps: { ...g, report: { ...prev, items: prev.items.filter((i) => i.alias !== aliasId) } } } };
      });
  } catch (e) {
    log.warn("撤销别名后更新处理结果失败", { err: e });
  }
  return { removed: true };
}
