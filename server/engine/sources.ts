// 回答的出处（单一主助手设计 §3.2「出处」、§4.2；计划 S1-2）：这次运行用到了哪些本体、资产、记忆。
//   - 本体：describe_ontology / query_objects / compute_metric / resolve_entity 实际用到的那一套（带发布版本，见 server/ontology/tools.ts）；
//   - 资产：read_reference / query_table 读过的、用户在这条消息里 @ 的（search_assets 的命中只是候选，不算用到）；
//   - 记忆：系统提示词里注入的「关于你」条目（server/memory/inject.ts）、search_memory 命中的个人记忆。
// 每次有新的出处就发一条 sources_used 事件（带这次运行到目前为止的全部出处，前端整体替换），回答上方显示「用到：…」；
// 事件落在 events 表，会话详情按运行取最后一条（server/engine/session-read.ts），刷新后照样显示。
// 只记顶层运行（子 Agent 的运行不单独显示）；运行结束时清掉内存里的记录。
import type { AgentMessage, HookHandler } from "@earendil-works/pi-agent-core";
import { emit } from "../runtime";
import { runOf } from "./run-context";
import { onRunFinished } from "./run-hooks";
import type { Context } from "../store";
import { splitUserContent } from "../../shared/references.ts";
import { MAX_SOURCES, type SourceRef } from "../../shared/sources.ts";

export type { SourceRef } from "../../shared/sources.ts";
export const SOURCES_EVENT = "sources_used";

const byRun = new Map<string, Map<string, SourceRef>>();
onRunFinished((e) => void byRun.delete(e.runId));

const keyOf = (s: Pick<SourceRef, "kind" | "id">) => `${s.kind}\0${s.id}`;

/** 合并一条出处：同一项的明细取并集（最多 6 条），版本取最新的 */
function merge(a: SourceRef, b: SourceRef): SourceRef {
  const detail = [...new Set([...(a.detail ?? []), ...(b.detail ?? [])])].slice(0, 6);
  return { ...a, ...b, ...(detail.length ? { detail } : {}), ...(b.version ?? a.version ? { version: b.version ?? a.version } : {}) };
}

/** 这次运行到目前为止的出处（按记下的先后） */
export function sourcesOf(runId: string): SourceRef[] {
  return [...(byRun.get(runId)?.values() ?? [])];
}

/**
 * 记下出处；有变化时发 sources_used（带全部出处）。只记顶层运行：运行注册表里查不到、或是子运行时不记。
 * 出错一律吞掉（出处不影响回答）。
 */
export function noteSources(t: { ctx: Context; runId: string }, refs: SourceRef[]): void {
  try {
    if (!t.runId || !refs.length) return;
    const rec = runOf(t.runId);
    if (!rec || rec.parentRunId) return;
    // durable 轨道：出处在会话文档 kumi.sources 里（与工具结果同一会话，崩溃恢复后不丢），宿主 watch 到变化再发 sources_used
    if (rec.durable) return rec.durable.noteSources(refs);
    const cur = byRun.get(t.runId) ?? new Map<string, SourceRef>();
    let changed = false;
    for (const r of refs) {
      if (!r.id || !r.name) continue;
      const k = keyOf(r);
      const prev = cur.get(k);
      if (!prev && cur.size >= MAX_SOURCES) continue;
      const next = prev ? merge(prev, r) : r;
      if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) {
        cur.set(k, next);
        changed = true;
      }
    }
    if (!changed) return;
    byRun.set(t.runId, cur);
    emit(t.ctx, t.runId, SOURCES_EVENT, { items: [...cur.values()] });
  } catch (e) {
    console.warn("[sources] 记出处失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

const jsonOf = (content: unknown): Record<string, unknown> | unknown[] | null => {
  for (const b of Array.isArray(content) ? content : []) {
    const text = (b as { type?: string; text?: unknown })?.type === "text" ? String((b as { text?: unknown }).text ?? "") : "";
    if (!text.startsWith("{") && !text.startsWith("[")) continue;
    try {
      return JSON.parse(text);
    } catch {
      /* 不是 JSON：看下一块 */
    }
  }
  return null;
};

const clip = (s: string, n = 24) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** 工具结果 → 出处（资产、记忆；本体在本体工具里直接记） */
export function sourcesFromTool(toolName: string, args: Record<string, unknown>, content: unknown): SourceRef[] {
  if (toolName === "read_reference" || toolName === "query_table") {
    const r = jsonOf(content) as { id?: unknown; name?: unknown; kind?: unknown } | null;
    if (!r || Array.isArray(r)) return [];
    const id = String(r.id ?? args.id ?? "");
    const name = String(r.name ?? "");
    if (!id || !name) return [];
    return [{ kind: "asset", id, name, ...(r.kind ? { assetKind: String(r.kind) } : toolName === "query_table" ? { assetKind: "table" } : {}), detail: [toolName === "query_table" ? "query" : "read"] }];
  }
  if (toolName === "search_memory") {
    const r = jsonOf(content);
    if (!Array.isArray(r)) return [];
    return r
      .filter((m: any) => m && m.scope === "personal" && m.id && m.content)
      .slice(0, 5)
      .map((m: any) => ({ kind: "memory" as const, id: String(m.id), name: clip(String(m.content)), detail: ["search"] }));
  }
  return [];
}

/** after_tool：成功的读取 / 检索记下出处（不改结果） */
export function createSourcesAfterTool(): HookHandler<"after_tool"> {
  return (event) => {
    if (event.isError) return undefined;
    const runId = (event as { runId?: string }).runId ?? "";
    const rec = runOf(runId);
    if (!rec) return undefined;
    const refs = sourcesFromTool(event.toolName, (event.args ?? {}) as Record<string, unknown>, event.content);
    if (refs.length) noteSources({ ctx: rec.ctx, runId }, refs);
    return undefined;
  };
}

/** 用户消息里 @ 的资产（引用块） */
function referencedAssets(prompt: AgentMessage[] | undefined): SourceRef[] {
  const user = [...(prompt ?? [])].reverse().find((m) => (m as { role?: string }).role === "user");
  const c = (user as { content?: unknown } | undefined)?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join("") : "";
  return splitUserContent(text).refs.map((r) => ({ kind: "asset" as const, id: r.id, name: r.name, ...(r.kind ? { assetKind: r.kind } : {}), detail: ["mention"] }));
}

/** 注入进系统提示词的「关于你」条目（与 server/memory/inject.ts 的 aboutYouSection 同一挑法） */
async function injectedMemories(rec: NonNullable<ReturnType<typeof runOf>>): Promise<SourceRef[]> {
  const { runEligibility } = await import("../memory/inject");
  if (!(await runEligibility(rec)).memory) return [];
  const { ownMemories } = await import("../memory/store");
  const { pickForPrompt, normalizeCategory } = await import("../../shared/personal-memory.ts");
  const rows = await ownMemories({ workspaceId: rec.ctx.workspaceId, userId: rec.ctx.userId });
  if (!rows.length) return [];
  const { kept } = pickForPrompt(rows.map((r) => ({ id: r.id, category: normalizeCategory(r.category), content: r.content, confirmedAt: Number(r.confirmedAt) })));
  return kept.map((m) => ({ kind: "memory" as const, id: m.id, name: clip(m.content), detail: ["profile"] }));
}

/** before_run：记下这条消息 @ 的资产、注入的个人记忆（不加消息） */
/** 一条消息开始时的出处：@ 的资产 + 注入的「关于你」（durable 轨道交给 submitKumiTurn 在清零后记下） */
export async function turnSources(rec: NonNullable<ReturnType<typeof runOf>>, text: string): Promise<SourceRef[]> {
  if (rec.parentRunId) return [];
  return [...referencedAssets([{ role: "user", content: text } as AgentMessage]), ...(await injectedMemories(rec).catch(() => []))];
}

export function createSourcesBeforeRun(): HookHandler<"before_run"> {
  return async (event) => {
    try {
      const runId = (event as { runId?: string }).runId ?? "";
      const rec = runOf(runId);
      if (!rec || rec.parentRunId) return undefined;
      const refs = [...referencedAssets(event.prompt), ...(await injectedMemories(rec).catch(() => []))];
      if (refs.length) noteSources({ ctx: rec.ctx, runId }, refs);
    } catch (e) {
      console.warn("[sources] 记出处失败：" + (e instanceof Error ? e.message : String(e)));
    }
    return undefined;
  };
}
