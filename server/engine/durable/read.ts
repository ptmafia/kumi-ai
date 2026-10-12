// durable 会话的只读访问（迁移计划 §5.2 运行批：会话详情 / 卡片出处 / 运行用量的读取路径）。
//
// 读路径不抢所有权：直接以「不带 fence」的方式打开 DurableDbStorage（按 seq 回放 session_commits），只调查询方法、
// 从不 commit，读完即关。运行中宿主（host.ts）持有租约开着同一个会话也不受影响——宿主是唯一写者、提交按 seq 串行落库，
// 读到的总是某个已提交前缀。
//
// 判断一个会话是不是 durable 格式（isDurableSession）：
//   1. session_meta 有这个会话且 storageVersion = 2 → durable；
//   2. session_meta 有这个会话但版本不是 2（旧 db 存储）→ 旧格式；
//   3. 没有 session_meta：durableRuntime()（KUMI_RUNTIME=durable）且 sessions.storagePath 为空（从没写过 JSONL / 旧 db 正文）
//      且 messages 表没有它的行（不是只在 messages 表的老会话）→ 按 durable 处理（还没跑过运行，读出来是空）；否则旧格式。
//      第 3 条的意义：durable 轨道下新会话还没开始跑时，其它读路径不能去调 openSessionStore——它会为会话建出旧格式正文
//      （JSONL 头或 storageVersion=1 的 session_meta），之后宿主建 durable 存储就会撞主键。
import { isNudgeText } from "./run-state.ts";
import { ROOT_CONVERSATION_ID, UsageDoc, type ConversationId, type Cursor, type EntryId, type EntryRecord, type Page, type UsageState } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { repo } from "../../db/data-source.ts";
import { Messages, SessionMeta, Sessions } from "../../db/entities.ts";
import { KumiNoteEntry } from "./write.ts";
import { DURABLE_STORAGE_VERSION, DurableDbStorage, type DurableStoreAddress } from "./storage.ts";
import { mainConversationId } from "./branch-doc.ts";
import { DEFAULT_VISIBLE_KINDS } from "./events-map.ts";
import { durableRuntime } from "./run-state.ts";

const cc = BACKGROUND_CONTEXT;
const PAGE = 500;

/** 见文件头的三条规则 */
export async function isDurableSession(workspaceId: string, sessionId: string): Promise<boolean> {
  const meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (meta) return Number(meta.storageVersion) === DURABLE_STORAGE_VERSION;
  if (!durableRuntime()) return false;
  const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, storagePath: true } });
  if (row?.storagePath) return false;
  return !(await repo(Messages).exists({ where: { sessionId, workspaceId } }));
}

/** durable 存储有没有建出来（session_meta storageVersion=2） */
async function durableStoreExists(address: DurableStoreAddress): Promise<boolean> {
  const meta = await repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId }, select: { sessionId: true, storageVersion: true } });
  return !!meta && Number(meta.storageVersion) === DURABLE_STORAGE_VERSION;
}

/** 只读打开（不带 fence、不提交），交给 fn 用完即关；存储还没建出来时 fn 拿到 null */
export async function withDurableReader<T>(address: DurableStoreAddress, fn: (storage: DurableDbStorage | null) => Promise<T>): Promise<T> {
  if (!(await durableStoreExists(address))) return fn(null);
  const storage = await DurableDbStorage.open(address);
  try {
    return await fn(storage);
  } finally {
    await storage.close(cc).catch(() => undefined);
  }
}

async function scanAll<T>(scan: (cursor: Cursor | undefined) => Promise<Page<T, Cursor>>): Promise<T[]> {
  const out: T[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await scan(cursor);
    out.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return out;
}

/** 某个 conversation 的全部条目（含继承的 fork 历史），按先后 */
export async function conversationEntries(storage: DurableDbStorage, conversationId: ConversationId = ROOT_CONVERSATION_ID as ConversationId): Promise<EntryRecord[]> {
  if (!(await storage.conversation(conversationId, cc))) return [];
  return scanAll((cursor) => storage.scanEntries({ conversationId, order: "ascending" }, PAGE, cursor, cc));
}

/** 一批 conversation 各自的全部条目（call_agent 的子会话，恢复批 V3）；存储不存在或 conversation 不在时没有那一项 */
export async function durableConversationEntries(address: DurableStoreAddress, conversationIds: readonly number[]): Promise<Map<number, EntryRecord[]>> {
  const out = new Map<number, EntryRecord[]>();
  if (!conversationIds.length) return out;
  await withDurableReader(address, async (s) => {
    if (!s) return;
    for (const id of new Set(conversationIds)) out.set(id, await conversationEntries(s, id as unknown as ConversationId));
  });
  return out;
}

/**
 * 主分支（kumi.branch 记的当前 conversation，没有记录时是根 conversation，收尾批 E1）的全部条目（含 fork 继承的历史）；
 * 存储不存在时为空。会话详情、卡片出处都读它。
 */
export async function durableRootEntries(address: DurableStoreAddress): Promise<EntryRecord[]> {
  return withDurableReader(address, async (s) => (s ? conversationEntries(s, await mainConversationId(s)) : []));
}

/** 一个条目（entryId 是 durable 条目号的十进制字符串）：先按主分支找，不在主分支上时按条目号全局找（别的分支上的消息） */
export async function durableEntry(address: DurableStoreAddress, entryId: string): Promise<EntryRecord | undefined> {
  const n = Number(entryId);
  if (!Number.isSafeInteger(n) || n <= 0) return undefined;
  return withDurableReader(address, async (s) => {
    if (!s) return undefined;
    return (await s.entry(await mainConversationId(s), n as EntryId, cc))?.entry ?? (await s.entry(n as EntryId, cc))?.entry;
  });
}

/** 条目里给模型的第一条消息（pi-ai Message） */
export function entryMessage(entry: EntryRecord): any | undefined {
  return entry.model?.[0];
}

/** 条目给人看的那条消息：kumi.note（服务端追加的 custom 消息，write.ts）取 data.message 原样还原，其余同 entryMessage */
export function displayMessage(entry: EntryRecord): any | undefined {
  if (entry.kind === KumiNoteEntry.kind) return (entry.data as { message?: unknown } | undefined)?.message ?? entryMessage(entry);
  return entryMessage(entry);
}

const VISIBLE = new Set<string>([...DEFAULT_VISIBLE_KINDS, KumiNoteEntry.kind]);

/** 会话里给人看的条目：pi.user / pi.assistant / pi.tool-result（与事件映射器的 message_saved 同口径）与 kumi.note；kumi.hidden、pi.system 等不算 */
export function isVisibleEntry(entry: EntryRecord): boolean {
  if (!VISIBLE.has(entry.kind)) return false;
  const m = displayMessage(entry);
  if (!m) return false;
  if (m.role === "custom" && m.display === false) return false;
  // 运行保护补的隐藏提醒（onYield 续一轮写成普通用户消息）不显示
  if (entry.kind === "pi.user" && isNudgeText(typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((b: any) => (b?.type === "text" ? b.text : "")).join("") : "")) return false;
  return true;
}

export type DurableUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };

/**
 * 会话累计用量（Harness.usage 的口径：所有 conversation 的 pi.usage，models + tools 两个桶全部相加）。
 * 只读，不抢所有权；存储还没建出来时全 0。一次运行的用量 = 运行后减运行前。
 */
export async function durableUsage(workspaceId: string, sessionId: string): Promise<DurableUsage> {
  const sum: DurableUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  await withDurableReader({ workspaceId, sessionId }, async (s) => {
    if (!s) return;
    const conversations = await scanAll((cursor) => s.scanConversations({}, PAGE, cursor, cc));
    for (const { id } of conversations) {
      const rec = await s.findDocument({ kind: UsageDoc.definition.kind, scope: { kind: "conversation", conversationId: id } }, "current", cc);
      if (!rec) continue;
      const doc = await s.document(rec.id, "current", cc);
      const state = doc?.value as unknown as UsageState | undefined;
      if (!state) continue;
      for (const bucket of [state.models, state.tools])
        for (const u of Object.values(bucket ?? {})) {
          sum.input += Number(u.input) || 0;
          sum.output += Number(u.output) || 0;
          sum.cacheRead += Number(u.cacheRead) || 0;
          sum.cacheWrite += Number(u.cacheWrite) || 0;
        }
    }
  });
  return sum;
}
