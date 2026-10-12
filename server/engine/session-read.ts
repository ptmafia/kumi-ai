// 会话详情读取（GET /sessions/:id 的数据层，spec §4 Phase 4/5）。
//
// 从 server/api.ts 搬出来，两个变化：
//   1. 消息按 lane 分支读：主转录只读 "main" 分支（Session.branch("main")），子 Agent 的条目
//      在各自的 "sub:<runId>" 分支上，另行以 subRuns 返回——刷新页面后仍能看到子 Agent 的步骤。
//      之前用 session.findEntries() 读全部条目，子 lane 上线后会把子 Agent 的对话混进主转录。
//   2. runs 只返回顶层运行（lane 为空）；子运行的用量已经计入所属会话的统计，不再单列。
//
// 四种会话状态（老会话只在 messages 表、新会话只在 JSONL、两边都有的切换期会话、已迁移
// 会话）的合并规则原样保留，见下方注释。
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core";
import { In, IsNull, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Events, Messages, Runs, Sessions } from "../db/entities.ts";
import { parseSources } from "../../shared/sources.ts";
import type { Context } from "../store";
import { openSessionStore } from "./sessions";
import type { ChatMessage, SubRun } from "../../shared/types";
import { displayMessage, durableConversationEntries, durableEntry, durableRootEntries, isDurableSession, isVisibleEntry } from "./durable/read.ts";
import { laneConversation } from "./durable/lanes.ts";
import { subagentUsageByRoot } from "../../shared/run-usage.ts";
import { legacyEntryInfo, legacyLaneEntries } from "./durable/migrate-sessions.ts";
import type { EntryRecord } from "@earendil-works/pi-durable";

type RunSpan = { id: string; createdAt: number; finishedAt: number | null };
/** durable 会话的消息另带 durationMs（assistant：模型响应耗时；toolResult：工具执行耗时），与 message_saved 同口径 */
export type DurableChatMessage = ChatMessage & { durationMs?: number };

export const RUN_SUMMARY_COLUMNS = {
  id: true, sessionId: true, status: true, mode: true, inputTokens: true,
  outputTokens: true, turns: true, toolCalls: true, error: true,
  createdAt: true, finishedAt: true, cost: true, agentId: true, reasoningMs: true, waitedMs: true, guard: true,
  cacheReadTokens: true, cacheWriteTokens: true, credits: true,
} as const;

/** runs.guard（JSON 文本）→ 对象；没有或坏了就不带这个键 */
export function parseRunGuard(raw: unknown): import("../../shared/types").RunGuard | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/** 按时间戳找出这条消息最可能归属的那次运行——JSONL 里的 Entry 不携带 runId。 */
export function runIdForTimestamp(runs: { id: string; createdAt: number; finishedAt: number | null }[], ts: number): string {
  const within = runs.find(
    (r) => ts >= r.createdAt && ts <= (r.finishedAt ?? Number.MAX_SAFE_INTEGER),
  );
  if (within) return within.id;
  const before = runs
    .filter((r) => r.createdAt <= ts)
    .sort((a, b) => b.createdAt - a.createdAt);
  return before[0]?.id ?? "";
}

/**
 * durable 会话根 conversation 上给人看的消息（按先后），映射成 ChatMessage。kumi.hidden、pi.system 等不可见条目不返回。
 * runId：先按运行事件 message_saved（带条目号与运行号）对，对不上（事件缺失）再按时间戳落到运行区间。
 */
export async function durableMessages(ctx: Context, sessionId: string, runs: RunSpan[], from?: EntryRecord[]): Promise<DurableChatMessage[]> {
  const entries = (from ?? (await durableRootEntries({ workspaceId: ctx.workspaceId, sessionId }))).filter(isVisibleEntry);
  if (!entries.length) return [];
  const runOfEntry = new Map<string, string>();
  if (runs.length) {
    const ev = await repo(Events).find({
      where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), type: "message_saved" },
      select: { id: true, runId: true, data: true },
    });
    for (const e of ev) {
      try {
        const id = JSON.parse(e.data)?.id;
        if (id !== undefined && id !== null) runOfEntry.set(String(id), e.runId);
      } catch {
        /* 坏数据：退回按时间对 */
      }
    }
  }
  let lastTs = 0;
  return entries.map((e) => {
    const m = displayMessage(e);
    // 从 messages 表迁来的条目（durable/migrate-sessions.ts）带原来的运行号与时间，与旧读法一致
    const legacy = legacyEntryInfo(e);
    const ts = legacy?.createdAt ?? (typeof m.timestamp === "number" ? m.timestamp : lastTs);
    lastTs = ts;
    const id = String(e.id);
    return {
      id,
      role: m.role,
      content: messageText(m),
      data: stripImageData(m),
      runId: runOfEntry.get(id) ?? legacy?.runId ?? runIdForTimestamp(runs, ts),
      createdAt: ts,
      ...((m.role === "assistant" || m.role === "toolResult") && typeof m.durationMs === "number" ? { durationMs: m.durationMs } : {}),
    };
  });
}

/** 读某条 lane 分支上的消息（按时间正序），映射成 ChatMessage。分支不存在返回空。
 * durable 会话：main 读根 conversation（durableMessages）；子 Agent 的消息在 readSessionDetail 里按 runs.lane 读子 conversation，这里返回空。 */
export async function branchMessages(
  ctx: Context,
  sessionId: string,
  branchName: string,
  runs: RunSpan[],
): Promise<ChatMessage[]> {
  if (await isDurableSession(ctx.workspaceId, sessionId)) return branchName === "main" ? durableMessages(ctx, sessionId, runs) : [];
  const session = await openSessionStore(ctx, sessionId);
  const branch = await session.branch(branchName, BACKGROUND_CONTEXT);
  if (!branch) return [];
  const entries = await branch.findEntries({ type: "message", order: "oldestFirst" }, BACKGROUND_CONTEXT);
  return entries
    .filter((e: any) => e.type === "message")
    // 只给模型看的说明消息（限制 A-2 的 display:false）不展示
    .filter((e: any) => !(e.message?.role === "custom" && e.message?.display === false))
    .map((e: any) => {
      // 消息真实发生的时间在 e.message.timestamp（迁移写入的条目 e.timestamp 是迁移时刻）
      const ts = e.message?.timestamp ?? e.timestamp;
      return {
        id: e.id,
        role: e.message.role,
        content: messageText(e.message),
        data: stripImageData(e.message),
        runId: runIdForTimestamp(runs, ts),
        createdAt: ts,
      };
    });
}

/** 详情里不回传 base64 原图：image 块换成 { type, mimeType, size, index }，原图另走
 * GET /sessions/:id/entries/:entryId/images/:index（spec Phase 8）。 */
export function stripImageData(message: any): any {
  if (!Array.isArray(message?.content)) return message;
  let touched = false;
  const content = message.content.map((block: any, index: number) => {
    if (block?.type !== "image" || typeof block.data !== "string") return block;
    touched = true;
    return { type: "image", mimeType: block.mimeType, size: Math.floor((block.data.replace(/=+$/, "").length * 3) / 4), index };
  });
  return touched ? { ...message, content } : message;
}

/** 读某条消息里第 index 个内容块的原图。 */
export async function readEntryImage(
  ctx: Context,
  sessionId: string,
  entryId: string,
  index: number,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  let block: any;
  if (await isDurableSession(ctx.workspaceId, sessionId)) {
    const entry = await durableEntry({ workspaceId: ctx.workspaceId, sessionId }, entryId);
    block = entry && isVisibleEntry(entry) ? displayMessage(entry)?.content?.[index] : undefined;
  } else {
    const session = await openSessionStore(ctx, sessionId);
    const entry = await session.getEntry(entryId, BACKGROUND_CONTEXT);
    block = entry && entry.type === "message" ? (entry as any).message?.content?.[index] : undefined;
  }
  if (!block || block.type !== "image" || typeof block.data !== "string") {
    throw Object.assign(new Error("图片不存在"), { status: 404 });
  }
  return { bytes: Buffer.from(block.data, "base64"), mimeType: String(block.mimeType || "application/octet-stream") };
}

export type SessionDetailData = { messages: ChatMessage[]; runs: any[]; subRuns: SubRun[] };

export async function readSessionDetail(
  ctx: Context,
  session: string | { id: string; storagePath?: string | null; migratedAt?: number | null },
): Promise<SessionDetailData> {
  const s =
    typeof session === "string"
      ? ((await repo(Sessions).findOne({
          where: { id: session, workspaceId: ctx.workspaceId },
          select: { id: true, storagePath: true, migratedAt: true },
        })) ?? { id: session })
      : session;
  const allRuns = (await repo(Runs).find({
    where: { workspaceId: ctx.workspaceId, sessionId: s.id },
    select: { ...RUN_SUMMARY_COLUMNS, lane: true, parentRunId: true, parentToolCallId: true },
    order: { createdAt: "ASC" },
  })) as any[];
  const runs = allRuns
    .filter((r) => !r.lane)
    .map(({ lane: _l, parentRunId: _p, parentToolCallId: _t, guard, ...rest }) => {
      const g = parseRunGuard(guard);
      return g ? { ...rest, guard: g } : rest;
    });
  // 回答的出处（server/engine/sources.ts）：每次运行取最后一条 sources_used 事件（带这次运行的全部出处）
  if (runs.length) {
    const ev = await repo(Events).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), type: "sources_used" }, select: { id: true, runId: true, data: true } });
    const last = new Map<string, string>();
    for (const e of ev.sort((a, b) => a.id - b.id)) last.set(e.runId, e.data);
    for (const r of runs) {
      const raw = last.get(r.id);
      if (!raw) continue;
      try {
        const items = parseSources(JSON.parse(raw));
        if (items.length) r.sources = items;
      } catch {
        /* 坏数据：不带出处 */
      }
    }
  }
  // 每次运行由谁回答（会话里 @ 点名时不是主 Agent）：名字取运行快照里的，Agent 删了也能显示。每个 Agent 只读一份快照
  const firstRunOf = new Map<string, string>();
  for (const r of runs) if (r.agentId && !firstRunOf.has(r.agentId)) firstRunOf.set(r.agentId, r.id);
  if (firstRunOf.size) {
    const snaps = await repo(Runs).find({ where: { id: In([...firstRunOf.values()]), workspaceId: ctx.workspaceId }, select: { id: true, agentId: true, snapshot: true } });
    const names = new Map<string, string>();
    for (const r of snaps) {
      try {
        names.set(r.agentId, String(JSON.parse(r.snapshot)?.name ?? ""));
      } catch {
        /* 快照坏了：不给名字 */
      }
    }
    for (const r of runs) if (r.agentId) r.agentName = names.get(r.agentId) ?? "";
  }

  // 查 messages 表这一步做成惰性函数：已迁移的会话不需要它。
  const legacyMessages = async (): Promise<ChatMessage[]> =>
    (
      await repo(Messages).find({
        where: { workspaceId: ctx.workspaceId, sessionId: s.id },
        select: { seq: true, id: true, role: true, content: true, data: true, runId: true, createdAt: true },
        order: { seq: "ASC" },
      })
    ).map(({ seq: _seq, ...m }) => ({ ...m, data: JSON.parse(m.data) }));
  // 四种状态：
  //   1. 老会话只在 messages 表（storagePath 为空）——只读 messages 表。
  //   2. 新会话只在 JSONL（storagePath 非空、messages 表没有它）——只读 JSONL 主分支。
  //   3. 两边都有且是不同轮次（运行时切换期）——合并后按 createdAt 排序。
  //   4. 已迁移（migratedAt 非空）——同一段历史的两份拷贝，只读 JSONL。
  // durable 会话（durable/read.ts 的 isDurableSession）：只读根 conversation，子 Agent 的 subRuns 暂为空（恢复批 V3）。
  // 迁来的老会话（durable/migrate-sessions.ts）：子 Agent 的 lane 在各自的 conversation 里，照旧以 subRuns 返回
  // call_agent 的子 Agent（恢复批 V3）：任务拥有的子会话，runs.lane = conv:<子 conversation 号>，消息读那个 conversation
  const durable = await isDurableSession(ctx.workspaceId, s.id);
  if (durable) {
    // 子 Agent 的用量各自计量（父运行不上卷）：顶层运行另带 subagents（全部子 Agent 运行的合计，shared/run-usage.ts）
    // 只算 durable 的子运行（lane = conv:…）；迁来的老子运行（sub:…）当时已上卷进父运行
    const usage = subagentUsageByRoot(allRuns.filter((r) => laneConversation(r.lane) !== undefined));
    for (const r of runs) if (usage.has(r.id)) r.subagents = usage.get(r.id);
    const messages = await durableMessages(ctx, s.id, runs);
    const subRows = await subRunRows(ctx, s.id);
    if (!subRows.length) return { messages, runs, subRuns: [] };
    const address = { workspaceId: ctx.workspaceId, sessionId: s.id };
    const convs = await durableConversationEntries(address, subRows.map((r) => laneConversation(r.lane)).filter((c): c is number => c !== undefined));
    const legacyRows = subRows.filter((r) => laneConversation(r.lane) === undefined);
    const lanes = legacyRows.length ? await legacyLaneEntries(address, legacyRows.map((r) => r.lane)) : undefined;
    const subRuns: SubRun[] = [];
    for (const r of subRows) {
      const conv = laneConversation(r.lane);
      const entries = conv !== undefined ? convs.get(conv) : lanes?.get(r.lane);
      if (!entries) continue;
      subRuns.push(subRunOf(r, await durableMessages(ctx, s.id, [r], entries)));
    }
    return { messages, runs, subRuns };
  }
  const messages = s.migratedAt
    ? await branchMessages(ctx, s.id, "main", runs)
    : s.storagePath
      ? [...(await legacyMessages()), ...(await branchMessages(ctx, s.id, "main", runs))].sort(
          (a, b) => a.createdAt - b.createdAt,
        )
      : await legacyMessages();

  // 子 Agent 运行：runs 里带 lane 的行，各自的条目在同名分支上。
  const subRuns: SubRun[] = [];
  for (const r of await subRunRows(ctx, s.id)) subRuns.push(subRunOf(r, await branchMessages(ctx, s.id, r.lane, [r])));
  return { messages, runs, subRuns };
}

/** runs 里带 lane 的行（子 Agent 运行），按先后 */
async function subRunRows(ctx: Context, sessionId: string): Promise<any[]> {
  return (await repo(Runs).find({
    where: { workspaceId: ctx.workspaceId, sessionId, lane: Not(IsNull()) },
    select: { id: true, lane: true, parentRunId: true, parentToolCallId: true, status: true, createdAt: true, finishedAt: true, snapshot: true, error: true },
    order: { createdAt: "ASC" },
  })) as any[];
}

function subRunOf(r: any, messages: ChatMessage[]): SubRun {
  let agentId = "";
  let agentName = "";
  try {
    const snap = JSON.parse(r.snapshot || "{}");
    agentId = snap.id ?? "";
    agentName = snap.name ?? "";
  } catch {
    /* 快照不可解析就留空 */
  }
  return {
    runId: r.id,
    lane: r.lane,
    parentRunId: r.parentRunId,
    parentToolCallId: r.parentToolCallId,
    agentId,
    agentName,
    status: r.status,
    error: r.error ?? null,
    messages,
  };
}

/**
 * 长会话分段读取（规模化审查 S-11）：按「轮」（一条用户提问起算）取一段主分支消息。
 *   turns：最多几轮；limit：消息条数够了也停（在一轮的开头停）；before：取这条消息之前的；from：从这条消息起到最后（找不到就退回最近 turns 轮）。
 * 返回窗口里的消息、更早的还有没有（hasMore）、窗口第一条的 id（下一次往上取的游标）、窗口之前有几条提问（earlier）。
 */
export function historyWindow<M extends { id: string; role: string }>(
  messages: M[],
  o: { turns: number; limit?: number; before?: string | null; from?: string | null },
): { messages: M[]; hasMore: boolean; first: string | null; earlier: number } {
  /** 窗口之前还有几条提问（页头「N 轮」按整个会话算） */
  const earlierThan = (i: number) => messages.slice(0, i).filter((m) => m.role === "user").length;
  let end = messages.length;
  if (o.from) {
    const i = messages.findIndex((m) => m.id === o.from);
    if (i >= 0) return { messages: messages.slice(i), hasMore: i > 0, first: messages[i]?.id ?? null, earlier: earlierThan(i) };
  } else if (o.before) {
    const i = messages.findIndex((m) => m.id === o.before);
    if (i >= 0) end = i;
  }
  let start = 0;
  let turns = 0;
  for (let i = end - 1; i >= 0; i--) {
    // 到了轮数，或者消息条数已到上限（在一轮的开头停，不把一轮切成两半）；一直没停 = 取到开头
    // （第一轮之前的非提问消息——系统提示、通知——一并带上）
    if (messages[i].role === "user" && (++turns >= o.turns || (o.limit !== undefined && end - i >= o.limit))) {
      start = i;
      break;
    }
  }
  const slice = messages.slice(start, end);
  return { messages: slice, hasMore: start > 0, first: slice[0]?.id ?? null, earlier: earlierThan(start) };
}

/** 窗口里的运行派生出来的子 Agent 运行（含多层嵌套），其余的不带 */
export function subRunsFor<S extends { runId: string; parentRunId: string | null }>(subRuns: S[], runIds: Set<string>): S[] {
  const keep = new Set(runIds);
  const out: S[] = [];
  for (const s of subRuns)
    if (s.parentRunId && keep.has(s.parentRunId)) {
      keep.add(s.runId);
      out.push(s);
    }
  return out;
}
