// 本会话里能当卡片出处的步骤（spec §3.5 第 1 条）：主分支（含这次运行刚落下的工具结果）、
// 以及这次顶层运行派生的子 Agent（任务拥有的子 conversation）上的工具结果。show_card 自己和出错的结果不能当出处。
// 同时收集本会话出现过的 https 地址（工具结果、用户消息里的引用块与附件清单）：卡片里的外链图片只认这些。
import { msg } from "../../../shared/i18n/index.ts";
import { type ChordContext } from "../agent-types.ts";
import { repo } from "../../db/data-source.ts";
import { Runs } from "../../db/entities.ts";
import { rootRunOf } from "../run-tree";
import type { ToolContext } from "../tools";
import type { StepSource } from "../../../shared/cards/resolve.ts";
import type { CardSourceMetric } from "../../../shared/cards/types.ts";
import { metricExplainOf, objectTitles, type MetricExplain } from "../../../shared/ontology/trust.ts";
import { objectFacts } from "../../ontology/trust.ts";
import type { OntologyRuntime } from "../../ontology/runtime.ts";
import { markerIdOf, resultText } from "../../../shared/step-marker.ts";
import { durableConversationEntries, durableRootEntries, entryMessage } from "../durable/read.ts";
import { laneConversation } from "../durable/lanes.ts";

export const SHOW_CARD = "show_card";

/** details：只给界面的那部分（compute_metric 的「怎么算的」，feat/trust-explain） */
type ToolResultEntry = { toolCallId: string; toolName: string; isError: boolean; content: any[]; details?: unknown };

const URL_RE = /https:\/\/[^\s"'<>)\]\\]+/g;

export { resultText };

function parse(text: string): unknown {
  const t = text.trim();
  if (!/^[[{"\d-]/.test(t)) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

/** 这次顶层运行派生的所有子运行（多层委派） */
async function descendantLanes(tc: ToolContext): Promise<string[]> {
  const root = rootRunOf(tc.runId);
  const rows = (await repo(Runs).find({ where: { workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }, select: { id: true, lane: true, parentRunId: true } })).filter((r) => r.lane);
  const keep = new Set([root]);
  const lanes: string[] = [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows)
      if (r.parentRunId && keep.has(r.parentRunId) && !keep.has(r.id)) {
        keep.add(r.id);
        lanes.push(r.lane!);
        grew = true;
      }
  }
  return lanes;
}

/**
 * compute_metric 的结果 → 卡片出处里的口径（字段对应 provenance）；不是指标结果返回 null。
 * details 是那次结果只给界面的部分（MetricTrustDetails）：连同结果写成「怎么算的」（explain）；titleOf 把筛选里的对象编号换成名字
 */
export function metricSourceOf(value: unknown, details?: unknown, titleOf?: (oid: string) => string | undefined): CardSourceMetric | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, any>;
  const p = v.provenance as Record<string, any> | undefined;
  const m = v.metric as Record<string, any> | undefined;
  if (!p || !m || typeof m.name !== "string" || typeof p.title !== "string") return null;
  const currencies = Array.isArray(v.totals) ? [...new Set((v.totals as { currency?: unknown }[]).map((t) => t.currency).filter((c): c is string => typeof c === "string"))] : [];
  return {
    name: m.name,
    title: p.title,
    perspective: p.perspective === "platform" ? "platform" : "ours",
    version: Number(p.version) || 1,
    scope: String(p.scope ?? "core"),
    ...(typeof v.ontology?.id === "string" ? { ontologyId: v.ontology.id } : {}),
    ...(typeof v.ontology?.v === "number" && v.ontology.v > 0 ? { ontologyV: v.ontology.v } : {}),
    ...(typeof p.scenarioTitle === "string" ? { scenarioTitle: p.scenarioTitle } : {}),
    ...(typeof p.variantLabel === "string" ? { variantLabel: p.variantLabel } : {}),
    mode: p.mode === "stored" ? "stored" : "live",
    ...(p.mode === "stored" && p.synced === true ? { synced: true as const } : {}),
    ...(v.sync && typeof v.sync.coveredFrom === "string"
      ? { syncPartial: { from: v.sync.coveredFrom, backfilling: v.sync.status === "backfilling", ...(typeof v.sync.etaSeconds === "number" ? { etaSeconds: v.sync.etaSeconds } : {}), ...(typeof v.sync.through === "string" ? { to: v.sync.through } : {}), ...(v.sync.grainFrom === "month" || v.sync.grainFrom === "week" ? { grainFrom: v.sync.grainFrom, grainTo: v.grain === "week" ? "week" : "day" } : {}) } }
      : {}),
    ...(v.attribution && typeof v.attribution.unmatched === "number" && (v.attribution.unmatched > 0 || v.attribution.ambiguous > 0) ? { attribution: v.attribution } : {}),
    ...(typeof p.asOf === "number" ? { asOf: p.asOf } : {}),
    ...(typeof p.fetchedAt === "number" ? { fetchedAt: p.fetchedAt } : {}),
    platforms: Array.isArray(p.platforms) ? p.platforms.map(String) : [],
    ...(Array.isArray(p.parts) && p.parts.length > 1 ? { parts: (p.parts as { what?: unknown; platforms?: unknown }[]).map((x) => ({ what: Array.isArray(x.what) ? x.what.map(String) : [], platforms: Array.isArray(x.platforms) ? x.platforms.map(String) : [] })) } : {}),
    ...(p.defaultBasis === true ? { defaultBasis: true as const } : {}),
    ...certifiedOf(details),
    ...(typeof m.summary === "string" && m.summary ? { summary: m.summary } : {}),
    ...(v.truncated === true ? { truncated: true } : {}),
    ...(currencies.length > 1 ? { currencies } : {}),
    ...(typeof v.display?.title === "string" && (v.display.lang === "en" || v.display.lang === "ja") ? { display: { title: v.display.title, lang: v.display.lang } } : {}),
    ...explainOf(value, details, titleOf),
  };
}

/** compute_metric details 里的认证（只给界面；坏数据丢掉） */
function certifiedOf(details: unknown): { certified?: NonNullable<CardSourceMetric["certified"]> } {
  const c = (details as { certified?: { by?: unknown; left?: unknown; at?: unknown; id?: unknown } } | null | undefined)?.certified;
  if (!c || typeof c.at !== "number") return {};
  return { certified: { by: typeof c.by === "string" ? c.by : null, ...(c.left === true ? { left: true as const } : {}), at: c.at, ...(typeof c.id === "string" ? { id: c.id } : {}) } };
}

function explainOf(value: unknown, details: unknown, titleOf?: (oid: string) => string | undefined): { explain?: MetricExplain } {
  try {
    const explain = metricExplainOf(value, details, titleOf);
    return explain ? { explain } : {};
  } catch {
    return {};
  }
}

/**
 * 本会话结果里的对象编号 → 名字（「怎么算的」的筛选写名字，不写编号）：resolve_entity 的候选（有链接名的商品带上链接名，
 * 同一款的几个颜色同名）、compute_metric 的分组值、query_objects 的行（真实复测 r2：按商品分组算出来的那几件原来认不出）
 */
function oidTitles(results: Map<string, ToolResultEntry>, rt?: OntologyRuntime | null): (oid: string) => string | undefined {
  let map: Map<string, string> | null = null;
  return (oid) => {
    map ??= objectTitles(
      [...results.values()].filter((r) => !r.isError && (r.toolName === "resolve_entity" || r.toolName === "compute_metric" || r.toolName === "query_objects")).map((r) => ({ tool: r.toolName, value: parse(resultText(r.content)) })),
      (type, detail) => (rt ? objectFacts(rt.types.get(type), detail).handle : undefined),
    );
    return map.get(oid);
  };
}

export async function stepSourcesFor(
  tc: ToolContext,
  context: ChordContext,
): Promise<{ lookup: (stepId: string) => StepSource | undefined; canonical: (stepId: string) => string; knownUrls: Set<string>; values: () => unknown[]; steps: () => { stepId: string; tool?: string; ok: boolean; value: unknown }[]; userTexts: () => string[] }> {
  const { results, knownUrls, userTexts, aliases } = await gather(tc);
  // 短步骤编号（[step:s3]，shared/step-marker.ts）→ 真实调用号；认不出的原样（长编号照样能用）
  const canonical = (stepId: string) => (results.has(stepId) ? stepId : (aliases.get(stepId) ?? stepId));
  // 子 Agent 的工具名只登记在它自己的工具集里
  const titleOf = oidTitles(results, tc.ontology);
  const labelOf = (name: string) => tc.labels.get(name) ?? [...(tc.subToolsets?.values() ?? [])].map((s) => s.tc.labels.get(name)).find(Boolean) ?? name;
  const lookup = (id: string): StepSource | undefined => {
    const stepId = canonical(id);
    const r = results.get(stepId);
    if (!r) return undefined;
    const text = resultText(r.content);
    const value = parse(text);
    // 本体指标（compute_metric）：来源写口径与范围「ROAS · 平台口径 v1 · 实时 · 只含 Meta」（结果里的 source，server/ontology/tools.ts）；
    // 结构化的口径出处给界面按语言渲染、悬停看口径、截断 / 多币种提示
    const metric = r.toolName === "compute_metric" && !r.isError ? metricSourceOf(value, r.details, titleOf) : null;
    const metricLabel = metric && typeof (value as { source?: unknown }).source === "string" ? (value as { source: string }).source : null;
    // query_table 查的是会话附件：来源写「统计附件 / 查询附件」，不写「查询数据表」
    const attachment = r.toolName === "query_table" && !r.isError && (value as { kind?: unknown } | null)?.kind === "attachment";
    return {
      stepId,
      label: metricLabel ?? (attachment ? (Array.isArray((value as { groups?: unknown }).groups) ? msg("统计附件") : msg("查询附件")) : labelOf(r.toolName)),
      tool: r.toolName,
      ok: !r.isError && r.toolName !== SHOW_CARD,
      ...(r.toolName === SHOW_CARD ? { card: true } : {}),
      ...(metric ? { metric } : {}),
      value,
      text,
    };
  };
  // 这次运行全部结果解析后的值（找「编号 → 名字」这类跨结果的说明用）
  const values = () => [...results.values()].filter((r) => !r.isError && r.toolName !== SHOW_CARD).map((r) => parse(resultText(r.content)));
  // 这一轮的全部步骤（卡片引用的编号抄错时自动对正用：shared/cards/ref-align.ts）
  const steps = () => [...results.entries()].filter(([, r]) => r.toolName !== SHOW_CARD).map(([stepId, r]) => ({ stepId, tool: r.toolName, ok: !r.isError, value: parse(resultText(r.content)) }));
  // 这次运行开始的那句话（还没落进会话正文时也算）+ 会话里用户说过的话
  return { lookup, canonical, knownUrls, values, steps, userTexts: () => [...(tc.userText ? [tc.userText] : []), ...userTexts] };
}

/**
 * 本会话里这些工具的成功结果（解析后的 JSON），按时间先后。原本体搭建 Agent核对选项、确认卡依据里的数字用（真实模型走查 9：数字要出自 preview_metric）。
 * 确认卡预览时没有运行的 context，用后台 context 读。
 */
export async function sessionToolResults(tc: ToolContext, tools: string[], context?: ChordContext): Promise<{ toolCallId: string; tool: string; value: unknown }[]> {
  const { results } = await gather(tc);
  return [...results.values()].filter((r) => !r.isError && tools.includes(r.toolName)).map((r) => ({ toolCallId: r.toolCallId, tool: r.toolName, value: parse(resultText(r.content)) }));
}

async function gather(tc: ToolContext): Promise<{ results: Map<string, ToolResultEntry>; knownUrls: Set<string>; userTexts: string[]; aliases: Map<string, string> }> {
  const results = new Map<string, ToolResultEntry>();
  /** 步骤标记里的短编号 → 真实调用号 */
  const aliases = new Map<string, string>();
  const knownUrls = new Set<string>();
  /** 本会话主对话里用户说的话（卡片声明的 limitQuote 这类用户原话片段按它核对；子 Agent 收到的委派说明不算） */
  const userTexts: string[] = [];
  const take = (entries: any[], root = false) => {
    for (const e of entries) {
      const m = e?.message;
      if (!m) continue;
      if (m.role === "toolResult" && typeof m.toolCallId === "string") {
        results.set(m.toolCallId, { toolCallId: m.toolCallId, toolName: m.toolName ?? "", isError: !!m.isError, content: Array.isArray(m.content) ? m.content : [], ...(m.details !== undefined ? { details: m.details } : {}) });
        // show_card 的编号写在结果那句话里（「已展示卡片「…」（table）[step:s4]」），别的写在开头独立的一块
        const marker = markerIdOf(m.content) ?? (m.toolName === SHOW_CARD ? /\[step:([^\]\s]{1,200})\]/.exec(resultText(m.content))?.[1] : undefined);
        if (marker && marker !== m.toolCallId) aliases.set(marker, m.toolCallId);
        if (!m.isError) for (const u of resultText(m.content).match(URL_RE) ?? []) knownUrls.add(u);
      } else if (m.role === "user") {
        const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n") : "";
        for (const u of text.match(URL_RE) ?? []) knownUrls.add(u);
        if (root && text.trim()) userTexts.push(text);
      }
    }
  };
  const address = { workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId };
  const pick = (entries: { kind: string }[]) =>
    entries.filter((e) => e.kind === "pi.user" || e.kind === "pi.tool-result").map((e) => ({ message: entryMessage(e as never) }));
  take(pick(await durableRootEntries(address).catch(() => [])), true);
  // 子 Agent（call_agent）：这次顶层运行派生的子运行所在的 conversation（runs.lane = conv:<号>）
  if (tc.runId) {
    const convs = (await descendantLanes(tc)).map(laneConversation).filter((c): c is number => c !== undefined);
    for (const entries of (await durableConversationEntries(address, convs).catch(() => new Map())).values()) take(pick(entries));
  }
  return { results, knownUrls, userTexts, aliases };
}

/** 模型写的步骤编号（短编号或真实调用号）→ 真实调用号；本会话里找不到时原样（start_review 等按编号找卡片的工具用） */
export async function canonicalStepId(tc: ToolContext, id: string): Promise<string> {
  const { results, aliases } = await gather(tc);
  return results.has(id) ? id : (aliases.get(id) ?? id);
}
