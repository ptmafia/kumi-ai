// 会话详情读取（GET /sessions/:id 的数据层，spec §4 Phase 4/5）。
//
// 正文是 durable 会话存储（server/engine/durable/read.ts）：主转录读主分支的 conversation，子 Agent（call_agent 的任务拥有的
// 子 conversation，runs.lane = conv:<号>；迁来的老会话的子 Agent lane 记在 kumi.legacy 文档里）另行以 subRuns 返回。
// runs 只返回顶层运行（lane 为空）；子 Agent 的用量各自计量，顶层运行另带 subagents 合计。
import { inflateRows } from "../blobs/payload.ts";
import { maskMessage, maskSources, memoryMaskFor } from "./private-memory.ts";
import type { Locale } from "../../shared/i18n/index.ts";
import { In, IsNull, Not } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { Events, Runs, Sessions } from "../db/entities.ts";
import { parseSources } from "../../shared/sources.ts";
import { TASK_TITLE_EVENT, parseAutoTaskTitle } from "../../shared/auto-task-title.ts";
import { FAST_ANSWER_EVENT, parseFastAnswer } from "../../shared/fast-answer.ts";
import { CONNECT_OFFER_EVENT, parseConnectOffer } from "../../shared/connect-first.ts";
import type { Context } from "../store";
import type { ChatMessage, SubRun } from "../../shared/types";
import { displayMessage, durableConversationEntries, durableEntry, durableRootEntries, isVisibleEntry, supersededEntries, withoutCardClaims, withoutText } from "./durable/read.ts";
import { laneConversation } from "./durable/lanes.ts";
import { subagentUsageByRoot } from "../../shared/run-usage.ts";
import { legacyEntryInfo, legacyLaneEntries } from "./durable/migrate-sessions.ts";
import { supersededAborted } from "../../shared/aborted-answer.ts";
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
  const all = from ?? (await durableRootEntries({ workspaceId: ctx.workspaceId, sessionId }));
  // 被「重写整段回答」的提醒替换掉的回答不显示（门槛 H01：界面上出现两段一样的结论）
  const superseded = supersededEntries(all);
  const entries = all.filter((e) => isVisibleEntry(e) && superseded.get(String(e.id)) !== "all");
  if (!entries.length) return [];
  const runOfEntry = new Map<string, string>();
  if (runs.length) {
    // 只取条目号（数据库里抽 data.id），不把每条 message_saved 的整段消息读出来再解析——长会话上千条，这是详情接口的大头
    const pg = getDataSource().options.type === "postgres";
    const ev = (await repo(Events)
      .createQueryBuilder("e")
      .select('"e"."runId"', "runId")
      .addSelect(pg ? `("e"."data"::json->>'id')` : `json_extract("e"."data", '$.id')`, "entryId")
      .where('"e"."workspaceId" = :w', { w: ctx.workspaceId })
      .andWhere('"e"."runId" IN (:...ids)', { ids: runs.map((r) => r.id) })
      .andWhere('"e"."type" = :t', { t: "message_saved" })
      .getRawMany()) as { runId: string; entryId: string | number | null }[];
    for (const e of ev) if (e.entryId !== undefined && e.entryId !== null) runOfEntry.set(String(e.entryId), e.runId);
  }
  let lastTs = 0;
  const mapped: DurableChatMessage[] = entries.map((e) => {
    const how = superseded.get(String(e.id));
    const m = how === "text" ? withoutText(displayMessage(e)) : how === "strip" ? withoutCardClaims(displayMessage(e)) : displayMessage(e);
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
  // 运行被接管 / 重试后重新生成了回答：同一运行里中断（aborted）的半截不再显示（稳定性审查 I3；运行中 model.ts 用同一个函数）
  const aborted = supersededAborted(mapped);
  if (!aborted.size) return mapped;
  return mapped.filter((m) => aborted.get(m.id) !== "all").map((m) => (aborted.get(m.id) === "text" ? { ...m, content: "", data: withoutText(m.data) } : m));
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
  const entry = await durableEntry({ workspaceId: ctx.workspaceId, sessionId }, entryId);
  const block: any = entry && isVisibleEntry(entry) ? displayMessage(entry)?.content?.[index] : undefined;
  if (!block || block.type !== "image" || typeof block.data !== "string") {
    throw Object.assign(new Error("图片不存在"), { status: 404 });
  }
  return { bytes: Buffer.from(block.data, "base64"), mimeType: String(block.mimeType || "application/octet-stream") };
}

export type SessionDetailData = { messages: ChatMessage[]; runs: any[]; subRuns: SubRun[] };

export async function readSessionDetail(
  ctx: Context,
  session: string | { id: string; storagePath?: string | null; migratedAt?: number | null },
  /** maskMemory：不管谁看都遮住个人记忆（评估把对话发给评判模型时，安全复审 P） */
  o: { locale?: Locale; maskMemory?: boolean } = {},
): Promise<SessionDetailData> {
  const d = await readSessionDetailRaw(ctx, session);
  // 不是会话主人：遮住主人的个人记忆（「用到」里的记忆、search_memory 的结果；server/engine/private-memory.ts）
  const id = typeof session === "string" ? session : session.id;
  const owner = (await repo(Sessions).findOne({ where: { id, workspaceId: ctx.workspaceId }, select: { id: true, createdBy: true } }))?.createdBy;
  const mask = memoryMaskFor(o.maskMemory ? undefined : ctx.userId, owner, o.locale);
  if (!mask) return d;
  return {
    ...d,
    messages: d.messages.map((m) => maskMessage(m, mask)),
    runs: d.runs.map((r: any) => (Array.isArray(r.sources) ? { ...r, sources: maskSources(r.sources, mask) } : r)),
    subRuns: d.subRuns.map((r) => ({ ...r, messages: r.messages.map((m) => maskMessage(m, mask)) })),
  };
}

async function readSessionDetailRaw(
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
  // 缺什么自己提（流 g，server/suggestions/service.ts）：这一轮碰到的「建议补上」的进展（已提给谁 / 正在补 / 已补上 · 重新回答）：runs[].suggestions
  if (runs.length) {
    try {
      const { suggestionLinesFor } = await import("../suggestions/service.ts");
      const lines = await suggestionLinesFor(ctx, s.id);
      for (const r of runs) if (lines.has(r.id)) (r as { suggestions?: unknown }).suggestions = lines.get(r.id);
    } catch (e) {
      console.warn("[session-read] 建议补上的进展没取到：" + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 回答的出处（server/engine/sources.ts）：每次运行取最后一条 sources_used 事件（带这次运行的全部出处）
  if (runs.length) {
    // 同一次查询顺带取任务标题的兜底（task_title 事件，server/engine/durable/kumi-run.ts noteTaskTitle）：runs[].autoTask
    // 快速通道的记录（fast_answer 事件，server/engine/fast-answer.ts）：runs[].fast（首张卡片的时间、回答下面的下一步）
    const ev = await inflateRows(ctx.workspaceId, await repo(Events).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), type: In(["sources_used", TASK_TITLE_EVENT, FAST_ANSWER_EVENT, CONNECT_OFFER_EVENT]) }, select: { id: true, runId: true, type: true, data: true } }), "data");
    const last = new Map<string, string>();
    const autoTask = new Map<string, string>();
    const fast = new Map<string, string>();
    // 问到没接的平台时回答下面的「连接 X」「上传表格」（connect_offer 事件，server/engine/connect-first.ts）：runs[].connectOffer
    const offer = new Map<string, string>();
    for (const e of ev.sort((a, b) => a.id - b.id)) (e.type === TASK_TITLE_EVENT ? autoTask : e.type === FAST_ANSWER_EVENT ? fast : e.type === CONNECT_OFFER_EVENT ? offer : last).set(e.runId, e.data);
    for (const r of runs) {
      const raw = offer.get(r.id);
      if (!raw) continue;
      try {
        const o = parseConnectOffer(JSON.parse(raw));
        if (o) (r as { connectOffer?: unknown }).connectOffer = o;
      } catch {
        /* 坏数据：不带 */
      }
    }
    for (const r of runs) {
      const raw = fast.get(r.id);
      if (!raw) continue;
      try {
        const f = parseFastAnswer(JSON.parse(raw));
        if (f) r.fast = f;
      } catch {
        /* 坏数据：不带 */
      }
    }
    for (const r of runs) {
      const raw = autoTask.get(r.id);
      if (!raw) continue;
      try {
        const a = parseAutoTaskTitle(JSON.parse(raw));
        if (a) r.autoTask = a;
      } catch {
        /* 坏数据：不带兜底标题 */
      }
    }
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

  // call_agent 的子 Agent（恢复批 V3）：任务拥有的子会话，runs.lane = conv:<子 conversation 号>，消息读那个 conversation；
  // 迁来的老会话（durable/migrate-sessions.ts）：子 Agent 的 lane 在各自的 conversation 里（kumi.legacy 文档记着对应关系）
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
    // durable 子运行（conv:<号>）带起止时间：刷新后临时子任务的每一行写用时；迁来的老会话（sub:…）照旧不带
    ...(String(r.lane ?? "").startsWith("conv:") ? { startedAt: Number(r.createdAt) || 0, finishedAt: r.finishedAt == null ? null : Number(r.finishedAt) } : {}),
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
