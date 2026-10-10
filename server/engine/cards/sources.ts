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
import { resultText } from "../../../shared/step-marker.ts";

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

export async function stepSourcesFor(
  tc: ToolContext,
  context: ChordContext,
): Promise<{ lookup: (stepId: string) => StepSource | undefined; knownUrls: Set<string> }> {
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
  take(await entriesOf(tc.lane, context));
  const session = await openSessionStore(tc.ctx, tc.sessionId);
  if (!tc.lane || tc.lane.name !== "main") take(await entriesOf(await session.branch("main", BACKGROUND_CONTEXT), BACKGROUND_CONTEXT));
  if (tc.runId) {
    const lanes = (await descendantLanes(tc)).filter((l) => l !== tc.lane?.name);
    for (const l of lanes) take(await entriesOf(await session.branch(l, BACKGROUND_CONTEXT), BACKGROUND_CONTEXT));
  }
  // 子 Agent 的工具名只登记在它自己的工具集里
  const labelOf = (name: string) => tc.labels.get(name) ?? [...(tc.subToolsets?.values() ?? [])].map((s) => s.tc.labels.get(name)).find(Boolean) ?? name;
  const lookup = (stepId: string): StepSource | undefined => {
    const r = results.get(stepId);
    if (!r) return undefined;
    const text = resultText(r.content);
    const value = parse(text);
    // 本体指标（compute_metric）：来源写口径与范围「ROAS · 平台口径 v1 · 实时 · 只含 Meta」（结果里的 source，server/ontology/tools.ts）
    const metricLabel = r.toolName === "compute_metric" && value && typeof (value as { source?: unknown }).source === "string" ? (value as { source: string }).source : null;
    return {
      stepId,
      label: metricLabel ?? labelOf(r.toolName),
      ok: !r.isError && r.toolName !== SHOW_CARD,
      ...(r.toolName === SHOW_CARD ? { card: true } : {}),
      value,
      text,
    };
  };
  return { lookup, knownUrls };
}
