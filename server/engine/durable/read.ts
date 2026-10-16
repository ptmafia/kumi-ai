// durable 会话的只读访问（迁移计划 §5.2 运行批：会话详情 / 卡片出处 / 运行用量的读取路径）。
//
// 读路径不抢所有权、从不 commit，只调查询方法。读的是进程内回放缓存（replay-cache.ts）：会话由本进程宿主开着时直接读
// 宿主的内存态（唯一写者、提交按 seq 串行落库，读到的总是某个已提交前缀），否则只追平 lastSeq 之后的新提交。
// 一次请求里要读多次（会话详情：消息、分支树、子 Agent）时用 shareDurableReader 包起来，只打开一次。
//
// 判断一个会话是不是 durable 格式（isDurableSession）：
//   1. session_meta 有这个会话且 storageVersion = 2 → durable；
//   2. session_meta 有这个会话但版本不是 2（旧 db 存储）→ 旧格式；
//   3. 没有 session_meta：sessions.storagePath 为空（从没写过 JSONL / 旧 db 正文）且 messages 表没有它的行
//      （不是只在 messages 表的老会话）→ 按 durable 处理（还没跑过运行，读出来是空）；否则是还没迁移的旧格式
//      （启动迁移失败留下的，durable/migrate-sessions.ts；DurableDbStorage.create 前会再补迁一次）。
import { cjkLanguage } from "../../../shared/cjk-language.ts";
import { isFetchTool } from "../../../shared/final-answer.ts";
import { isClaimRewriteText, isNudgeText, isRewriteNudgeText } from "./run-state.ts";
import { metaNarration, stripCardClaims } from "../../../shared/claim-text.ts";
import { cardResendRequested, isProcessNarration, repeatsAnswer } from "../../../shared/run-guard.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { ROOT_CONVERSATION_ID, UsageDoc, type ConversationId, type Cursor, type EntryId, type EntryRecord, type Page, type Storage, type UsageState } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { repo } from "../../db/data-source.ts";
import { Messages, SessionMeta, Sessions } from "../../db/entities.ts";
import { KumiNoteEntry } from "./write.ts";
import { DURABLE_STORAGE_VERSION, DurableDbStorage, type DurableStoreAddress } from "./storage.ts";
import { peekSessionState, sessionState, trimSessionStates } from "./replay-cache.ts";
import { mainConversationId } from "./branch-doc.ts";
import { DEFAULT_VISIBLE_KINDS } from "./events-map.ts";

const cc = BACKGROUND_CONTEXT;
const PAGE = 500;

/** 后台迁移老会话还没跑完时，读到旧格式（或还没有 session_meta）的会话先按需迁一次（migrate-sessions.ts assertMigrated） */
async function migrateIfPending(address: DurableStoreAddress): Promise<boolean> {
  const m = await import("./migrate-sessions.ts");
  if (!m.legacyMigrationPending()) return false;
  await m.assertMigrated(address.workspaceId, address.sessionId);
  return true;
}

/** 见文件头的三条规则 */
export async function isDurableSession(workspaceId: string, sessionId: string): Promise<boolean> {
  let meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if ((!meta || Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION) && (await migrateIfPending({ workspaceId, sessionId })))
    meta = await repo(SessionMeta).findOne({ where: { sessionId, workspaceId }, select: { sessionId: true, storageVersion: true } });
  if (meta) return Number(meta.storageVersion) === DURABLE_STORAGE_VERSION;
  const row = await repo(Sessions).findOne({ where: { id: sessionId, workspaceId }, select: { id: true, storagePath: true } });
  if (row?.storagePath) return false;
  return !(await repo(Messages).exists({ where: { sessionId, workspaceId } }));
}

/** 只读视图：查询方法（DurableDbStorage 与 MemoryStorage 共有的那部分） */
export type DurableReader = Pick<
  Storage,
  "conversation" | "scanConversations" | "entry" | "findLatestHeadMarker" | "scanEntries" | "task" | "scanTasks" | "submission" | "scanSubmissions" | "submissionByRequest" | "findDocument" | "document" | "scanDocuments"
>;

/** 同一个异步调用链里已打开的读视图（shareDurableReader）：嵌套的 withDurableReader 直接复用，一次请求只打开一次 */
const scoped = new AsyncLocalStorage<{ key: string; reader: Promise<DurableReader | null>; value?: DurableReader | null; entries: Map<string, Promise<EntryRecord[]>> }>();
const keyOf = (a: DurableStoreAddress) => `${a.workspaceId}\u0000${a.sessionId}`;

/** 打开只读视图；存储还没建出来时 null。见 replay-cache.ts：宿主开着时读它的内存态，否则读进程内回放缓存（只追平新提交） */
async function openReader(address: DurableStoreAddress): Promise<{ reader: DurableReader | null; close?: () => Promise<void> }> {
  const st = peekSessionState(address);
  // 本进程宿主持有这个会话（唯一写者、没被 fencing 拒绝过）：它的内存态就是最新的已提交前缀，不查库
  if (st?.writer && !st.writer.fencedError && !st.privateWriters) return { reader: st.memory };
  const findMeta = () => repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId }, select: { sessionId: true, storageVersion: true, createdAt: true } });
  let meta = await findMeta();
  if ((!meta || Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION) && (await migrateIfPending(address))) meta = await findMeta();
  if (!meta || Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION) return { reader: null };
  const state = sessionState(address, Number(meta.createdAt));
  const reader = await state.locked(async () => {
    if (!state.writer) {
      await state.catchUp();
      return state.memory;
    }
    if (!state.writer.fencedError && !state.privateWriters) return state.memory;
    return null;
  });
  trimSessionStates();
  if (reader) return { reader };
  // 同一会话开着不止一个写者（或写者已失去所有权）：私有整段回放（不带 fence、不提交），读完即关
  const storage = await DurableDbStorage.open(address);
  return { reader: storage, close: () => storage.close(cc).catch(() => undefined) };
}

/** 只读访问（不带 fence、不提交）；存储还没建出来时 fn 拿到 null。在 shareDurableReader 里调用时复用那一次打开 */
export async function withDurableReader<T>(address: DurableStoreAddress, fn: (storage: DurableReader | null) => Promise<T>): Promise<T> {
  const outer = scoped.getStore();
  if (outer?.key === keyOf(address)) return fn(await outer.reader);
  const { reader, close } = await openReader(address);
  try {
    return await fn(reader);
  } finally {
    await close?.();
  }
}

/** fn 里对同一会话的 withDurableReader 共用一次打开（会话详情：消息、分支树、子 Agent 一起读） */
export async function shareDurableReader<T>(address: DurableStoreAddress, fn: () => Promise<T>): Promise<T> {
  const opened = openReader(address);
  const store: { key: string; reader: Promise<DurableReader | null>; value?: DurableReader | null; entries: Map<string, Promise<EntryRecord[]>> } = {
    key: keyOf(address),
    reader: opened.then((o) => (store.value = o.reader)),
    entries: new Map(),
  };
  store.reader.catch(() => undefined);
  try {
    return await scoped.run(store, fn);
  } finally {
    await (await opened.catch(() => ({ close: undefined }))).close?.();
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
export async function conversationEntries(storage: DurableReader, conversationId: ConversationId = ROOT_CONVERSATION_ID as ConversationId): Promise<EntryRecord[]> {
  // shareDurableReader 里同一个 conversation 只读一次（会话详情的消息与分支树都要主分支的全部条目）；结果只读，不要改
  const store = scoped.getStore();
  const memo = store && store.value === storage ? store.entries : undefined;
  const hit = memo?.get(String(conversationId));
  if (hit) return hit;
  const p = (async () => {
    if (!(await storage.conversation(conversationId, cc))) return [];
    return scanAll((cursor) => storage.scanEntries({ conversationId, order: "ascending" }, PAGE, cursor, cc));
  })();
  memo?.set(String(conversationId), p);
  return p;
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

/**
 * 主分支上最近 n 条给人看的用户消息的文字（按先后；多块内容按换行拼）。倒序扫、够数就停：O(n)，不读整段历史
 * （运行前判断话题是否变了只要最近几句，性能报告 §3.2）。
 */
export async function recentUserTexts(address: DurableStoreAddress, n: number): Promise<string[]> {
  if (n <= 0) return [];
  return withDurableReader(address, async (s) => {
    if (!s) return [];
    const conversationId = await mainConversationId(s);
    if (!(await s.conversation(conversationId, cc))) return [];
    const out: string[] = [];
    let cursor: Cursor | undefined;
    do {
      const page = await s.scanEntries({ conversationId, order: "descending" }, 50, cursor, cc);
      for (const e of page.items) {
        if (!isVisibleEntry(e)) continue;
        const m = displayMessage(e);
        if (m?.role !== "user") continue;
        out.push(typeof m?.content === "string" ? m.content : (m?.content ?? []).filter((x: any) => x?.type === "text").map((x: any) => x.text).join("\n"));
        if (out.length >= n) return out.reverse();
      }
      cursor = page.next;
    } while (cursor);
    return out.reverse();
  });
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
const entryText = (m: any): string => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((b: any) => (b?.type === "text" ? b.text : "")).join("") : "");

/**
 * 被「重写整段回答」的提醒替换掉的回答（条目号 → 怎么藏）：这种提醒（pi.user）之前的整段回答——从上一次取数之后起的助手消息
 * （中间出卡片 show_card 不算取数）。没有调用的整条不显示（"all"）；带调用的（例如先写结论再出卡片）只去掉文字、卡片照旧（"text"）。
 * 门槛 H01：重写后的回答和被重写的同时显示，界面上出现两段一样的结论。会话详情按它藏；给模型的上下文照旧（模型要知道自己重写了什么）。
 */
export function supersededEntries(entries: readonly EntryRecord[]): Map<string, "all" | "text" | "strip"> {
  const out = new Map<string, "all" | "text" | "strip">();
  let segment: { id: string; calls: boolean; text: string }[] = [];
  // 「声称有确认卡」的重写提醒之前的那段回答：重写稿带元叙述（「我上一条说」）时不用重写稿，改为保留它、只删那一句（真实复测 2026-10-16）
  let claimOrig: { id: string; calls: boolean; text: string }[] | null = null;
  let resend = false;
  let lang: string | null = null;
  for (const e of entries) {
    const m = displayMessage(e);
    if (e.kind === "pi.assistant") {
      const text = entryText(m);
      if (claimOrig) {
        if (metaNarration(text)) {
          out.set(String(e.id), Array.isArray(m?.content) && m.content.some((b: any) => b?.type === "toolCall") ? "text" : "all");
          for (const x of claimOrig) out.set(x.id, "strip");
          claimOrig = null;
          continue;
        }
        claimOrig = null;
      }
      // 同一段回答里结论又原样写了一遍：前一遍的文字不显示（shared/run-guard.ts repeatsAnswer；带调用的只去掉文字）
      for (const x of segment) if (!out.has(x.id) && repeatsAnswer(x.text, text)) out.set(x.id, x.calls ? "text" : "all");
      segment.push({ id: String(e.id), calls: Array.isArray(m?.content) && m.content.some((b: any) => b?.type === "toolCall"), text });
      if ((resend && resendNarration(m)) || wrongLanguageNarration(m, lang)) out.set(String(e.id), "text");
    } else if (e.kind === "pi.tool-result") {
      // 展示 / 提问 / 收尾 / 任务标题（PRESENT_TOOLS）不算取数，不打断这段回答（shared/final-answer.ts，与工作卡片同一口径）
      if (!m?.toolName || isFetchTool(m.toolName)) segment = [];
      resend = cardResendRequested(m);
    } else if (e.kind === "pi.user") {
      claimOrig = isClaimRewriteText(entryText(m)) ? [...segment] : null;
      if (isRewriteNudgeText(entryText(m))) for (const x of segment) out.set(x.id, x.calls ? "text" : "all");
      else if (!isNudgeText(entryText(m))) lang = utteranceLanguage(entryText(m)) ?? lang;
      segment = [];
      resend = false;
    }
  }
  return out;
}

/**
 * 运行保护要求重发卡片（上一条工具结果是 show_card 且要求重发）之后，这条助手消息重发卡片、文字只有过程话（「我把卡片里的数字改成引用结果，重新发一次」）：
 * 文字不显示，卡片照旧（门槛 H01-2：过程话顶掉了第一句结论）。带结论的文字照常显示（shared/run-guard.ts isProcessNarration）。
 * 会话详情按它藏（supersededEntries），运行中由 kumi-run.ts 发 message_hidden { textOnly }。
 */
export function resendNarration(message: any): boolean {
  const blocks: any[] = Array.isArray(message?.content) ? message.content : [];
  if (!blocks.some((b) => b?.type === "toolCall" && b.name === "show_card")) return false;
  const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  return isProcessNarration(text);
}

/**
 * 调用工具前的那句说明用了别的语言（2026-10-14 走查：中文用户第一句收到「I'll start by getting into ontology-building mode…」）：
 * 带工具调用、文字不长（≤ 240 字）、而且整句是另一种语言——中文 / 日文用户收到一句没有汉字假名的英文，或英文用户收到一句以汉字为主的话。
 * 这句话不显示（调用照旧）；会话详情按它藏（supersededEntries），运行中由 kumi-run.ts 发 message_hidden { textOnly }。
 */
export function wrongLanguageNarration(message: any, lang: string | null | undefined): boolean {
  if (!lang) return false;
  const blocks: any[] = Array.isArray(message?.content) ? message.content : [];
  if (!blocks.some((b) => b?.type === "toolCall")) return false;
  const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n").trim();
  if (!text || text.length > 240) return false;
  const cjk = (text.match(/[\u3040-\u30ff\u3400-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (lang === "zh" || lang === "ja") return cjk === 0 && latin >= 8;
  return lang === "en" && cjk >= 2 && cjk >= latin;
}

/** 用户这句话的语言（与回复语言提醒同一判断：日文句子是日文（中文里夹的日文商品名不算，shared/cjk-language.ts），汉字为主是中文，否则有字母是英文） */
export function utteranceLanguage(text: string): "zh" | "en" | "ja" | null {
  const cjk = cjkLanguage(text);
  if (cjk === "ja") return "ja";
  if (cjk === "mixed") return null;
  const han = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (han > 0 && (han >= 2 || latin < 20)) return "zh";
  return latin > 0 ? "en" : null;
}

/** 删掉一条助手消息里声称有确认卡的那句（重写稿带元叙述、不用它时，原回答这样显示） */
export function withoutCardClaims(message: any): any {
  if (typeof message?.content === "string") return { ...message, content: stripCardClaims(message.content) };
  return Array.isArray(message?.content) ? { ...message, content: message.content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? { ...b, text: stripCardClaims(b.text) } : b)) } : message;
}

/** 去掉一条助手消息里的文字块（被重写替换、但带调用的那条：卡片照旧显示） */
export function withoutText(message: any): any {
  return Array.isArray(message?.content) ? { ...message, content: message.content.filter((b: any) => b?.type !== "text") } : message;
}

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
