// 本会话里能当卡片出处的步骤（spec §3.5 第 1 条）：当前 lane 分支（含这次运行刚落下的工具结果）、主分支、
// 以及这次顶层运行派生的子 Agent lane 上的工具结果。show_card 自己和出错的结果不能当出处。
// 同时收集本会话出现过的 https 地址（工具结果、用户消息里的引用块与附件清单）：卡片里的外链图片只认这些。
import { BACKGROUND_CONTEXT, type Context as ChordContext } from "@earendil-works/pi-agent-core";
import { repo } from "../../db/data-source.ts";
import { Runs } from "../../db/entities.ts";
import { openSessionStore } from "../sessions";
import { rootRunOf } from "../run-tree";
import type { ToolContext } from "../tools";
import type { StepSource } from "../../../shared/cards/resolve.ts";
import type { CardSourceMetric } from "../../../shared/cards/types.ts";
import { resultText } from "../../../shared/step-marker.ts";
import { durableRootEntries, entryMessage, isDurableSession } from "../durable/read.ts";

export const SHOW_CARD = "show_card";

type ToolResultEntry = { toolCallId: string; toolName: string; isError: boolean; content: any[] };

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

async function entriesOf(scan: { findEntries: (q: any, c: ChordContext) => Promise<any[]> } | undefined | null, context: ChordContext): Promise<any[]> {
  if (!scan) return [];
  try {
    return await scan.findEntries({ type: "message", order: "oldestFirst" }, context);
  } catch {
    return [];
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

/** compute_metric 的结果 → 卡片出处里的口径（字段对应 provenance）；不是指标结果返回 null */
export function metricSourceOf(value: unknown): CardSourceMetric | null {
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
    ...(typeof p.asOf === "number" ? { asOf: p.asOf } : {}),
    ...(typeof p.fetchedAt === "number" ? { fetchedAt: p.fetchedAt } : {}),
    platforms: Array.isArray(p.platforms) ? p.platforms.map(String) : [],
    ...(typeof m.summary === "string" && m.summary ? { summary: m.summary } : {}),
    ...(v.truncated === true ? { truncated: true } : {}),
    ...(currencies.length > 1 ? { currencies } : {}),
  };
}

export async function stepSourcesFor(
  tc: ToolContext,
  context: ChordContext,
): Promise<{ lookup: (stepId: string) => StepSource | undefined; knownUrls: Set<string> }> {
  const { results, knownUrls } = await gather(tc, context);
  // 子 Agent 的工具名只登记在它自己的工具集里
  const labelOf = (name: string) => tc.labels.get(name) ?? [...(tc.subToolsets?.values() ?? [])].map((s) => s.tc.labels.get(name)).find(Boolean) ?? name;
  const lookup = (stepId: string): StepSource | undefined => {
    const r = results.get(stepId);
    if (!r) return undefined;
    const text = resultText(r.content);
    const value = parse(text);
    // 本体指标（compute_metric）：来源写口径与范围「ROAS · 平台口径 v1 · 实时 · 只含 Meta」（结果里的 source，server/ontology/tools.ts）；
    // 结构化的口径出处给界面按语言渲染、悬停看口径、截断 / 多币种提示
    const metric = r.toolName === "compute_metric" && !r.isError ? metricSourceOf(value) : null;
    const metricLabel = metric && typeof (value as { source?: unknown }).source === "string" ? (value as { source: string }).source : null;
    return {
      stepId,
      label: metricLabel ?? labelOf(r.toolName),
      tool: r.toolName,
      ok: !r.isError && r.toolName !== SHOW_CARD,
      ...(r.toolName === SHOW_CARD ? { card: true } : {}),
      ...(metric ? { metric } : {}),
      value,
      text,
    };
  };
  return { lookup, knownUrls };
}

/**
 * 本会话里这些工具的成功结果（解析后的 JSON），按时间先后。本体构建助手核对选项、确认卡依据里的数字用（真实模型走查 9：数字要出自 preview_metric）。
 * 确认卡预览时没有运行的 context，用后台 context 读。
 */
export async function sessionToolResults(tc: ToolContext, tools: string[], context?: ChordContext): Promise<{ toolCallId: string; tool: string; value: unknown }[]> {
  const { results } = await gather(tc, context ?? BACKGROUND_CONTEXT);
  return [...results.values()].filter((r) => !r.isError && tools.includes(r.toolName)).map((r) => ({ toolCallId: r.toolCallId, tool: r.toolName, value: parse(resultText(r.content)) }));
}

async function gather(tc: ToolContext, context: ChordContext): Promise<{ results: Map<string, ToolResultEntry>; knownUrls: Set<string> }> {
  const results = new Map<string, ToolResultEntry>();
  const knownUrls = new Set<string>();
  const take = (entries: any[]) => {
    for (const e of entries) {
      const m = e?.message;
      if (!m) continue;
      if (m.role === "toolResult" && typeof m.toolCallId === "string") {
        results.set(m.toolCallId, { toolCallId: m.toolCallId, toolName: m.toolName ?? "", isError: !!m.isError, content: Array.isArray(m.content) ? m.content : [] });
        if (!m.isError) for (const u of resultText(m.content).match(URL_RE) ?? []) knownUrls.add(u);
      } else if (m.role === "user") {
        const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n") : "";
        for (const u of text.match(URL_RE) ?? []) knownUrls.add(u);
      }
    }
  };
  if (await isDurableSession(tc.ctx.workspaceId, tc.sessionId)) {
    // durable 会话：根 conversation 的条目（工具结果在提交后即落库）；子 Agent 的 conversation 暂不纳入（恢复批 V3）
    const entries = await durableRootEntries({ workspaceId: tc.ctx.workspaceId, sessionId: tc.sessionId }).catch(() => []);
    take(entries.filter((e) => e.kind === "pi.user" || e.kind === "pi.tool-result").map((e) => ({ message: entryMessage(e) })));
    return { results, knownUrls };
  }
  take(await entriesOf(tc.lane, context));
  const session = await openSessionStore(tc.ctx, tc.sessionId);
  if (!tc.lane || tc.lane.name !== "main") take(await entriesOf(await session.branch("main", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT));
  if (tc.runId) {
    const lanes = (await descendantLanes(tc)).filter((l) => l !== tc.lane?.name);
    for (const l of lanes) take(await entriesOf(await session.branch(l, BACKGROUND_CONTEXT), BACKGROUND_CONTEXT));
  }
  return { results, knownUrls };
}
