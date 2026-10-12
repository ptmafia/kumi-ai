// pi-durable 原型（迁移原型批，docs/superpowers/plans/2026-10-13-pi-durable-migration.md）：
// 在 session_commits 提交日志上实现 pi-durable 的 Storage。不接入任何现有运行路径。
//
// 形状照抄上游 JsonlStorage（packages/durable/src/storage/jsonl/storage.ts）：查询、seq 分配、校验全部交给公开的
// MemoryStorage，持久层只是一条按 seq 排序的提交日志——prepareCommit（校验 + 分配 seq，不改内存）→ 落库 →
// apply。落库失败内存不变；打开时按 seq 顺序回放。与旧 DbStorage（db-session/storage.ts）相比不再深引用包内部路径。
//
// 同一个 session_commits 表、同一个 (sessionId, seq) 主键：session_meta.storageVersion = 2 标记 durable 格式，
// 旧 harness 的会话是 1，两种格式不会互相打开。
//
// 主键 (sessionId, seq) 本身就是一道乐观并发闸：落后的进程用旧内存态分配到已被别人占用的 seq，插入会失败、
// 内存不变。基础批的会话所有权租约（epoch fencing）在这之上补"谁有权写"，这里只负责"写错了一定失败"。
import {
  MemoryStorage,
  type ConversationId,
  type ConversationQuery,
  type Cursor,
  type DocumentAddress,
  type DocumentId,
  type DocumentPoint,
  type DocumentQuery,
  type EntryId,
  type EntryQuery,
  type Id,
  type Seq,
  type Storage,
  type StorageWrite,
  type SubmissionId,
  type SubmissionQuery,
  type TaskId,
  type TaskQuery,
} from "@earendil-works/pi-durable";
import { repo } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta } from "../../db/entities.ts";
import { now as clockNow } from "../../store";

/** pi-agent-core 0.x 的 DbStorage 是 1。 */
export const DURABLE_STORAGE_VERSION = 2;

type ChordContext = Parameters<Storage["close"]>[0];

export type DurableStoreAddress = { workspaceId: string; sessionId: string };

export class DurableDbStorage implements Storage {
  private readonly memory = new MemoryStorage();
  private commitQueue: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** 本实例最近落库的 seq；0 = 还没有提交。 */
  lastSeq = 0;

  private constructor(readonly address: DurableStoreAddress) {}

  /** 新建：写 session_meta（storageVersion 2），空内存态。 */
  static async create(address: DurableStoreAddress): Promise<DurableDbStorage> {
    const ts = clockNow();
    await repo(SessionMeta).insert({
      sessionId: address.sessionId,
      workspaceId: address.workspaceId,
      createdAt: ts,
      storageVersion: DURABLE_STORAGE_VERSION,
      updatedAt: ts,
    });
    return new DurableDbStorage(address);
  }

  /** 打开：校验格式版本，按 seq 顺序回放提交日志。 */
  static async open(address: DurableStoreAddress): Promise<DurableDbStorage> {
    const meta = await repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId } });
    if (!meta) throw new Error(`durable 存储 ${address.sessionId} 不存在`);
    if (Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION)
      throw new Error(`会话 ${address.sessionId} 的存储格式是 ${meta.storageVersion}，不是 durable（${DURABLE_STORAGE_VERSION}）`);
    const storage = new DurableDbStorage(address);
    const rows = await repo(SessionCommits).find({
      where: { sessionId: address.sessionId, workspaceId: address.workspaceId },
      order: { seq: "ASC" },
    });
    for (const row of rows) {
      const seq = Number(row.seq);
      let writes: StorageWrite[];
      try {
        writes = JSON.parse(row.writes) as StorageWrite[];
      } catch (e) {
        throw new Error(`durable 存储 ${address.sessionId} 的提交 seq=${seq} 无法解析`, { cause: e });
      }
      // prepareCommit 要求 seq 严格递增并重新校验全部写入：日志有洞或被篡改就拒绝打开
      storage.memory.prepareCommit(writes, seq as Seq).apply();
      storage.lastSeq = seq;
    }
    return storage;
  }

  commit(writes: readonly StorageWrite[], context: ChordContext): Promise<Seq> {
    const result = this.commitQueue.then(() => this.applyCommit(writes, context));
    this.commitQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async applyCommit(writes: readonly StorageWrite[], _context: ChordContext): Promise<Seq> {
    this.assertOpen();
    const prepared = this.memory.prepareCommit(writes);
    await repo(SessionCommits).insert({
      sessionId: this.address.sessionId,
      seq: prepared.seq,
      workspaceId: this.address.workspaceId,
      writes: JSON.stringify(prepared.writes),
      timestamp: clockNow(),
    });
    const seq = prepared.apply();
    this.lastSeq = seq;
    return seq;
  }

  private get store(): MemoryStorage {
    this.assertOpen();
    return this.memory;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("DurableDbStorage is closed");
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    return this.store.mintId<I>();
  }

  async conversation(id: ConversationId, context: ChordContext) {
    return this.store.conversation(id, context);
  }

  async scanConversations(query: ConversationQuery, limit: number, cursor: Cursor | undefined, context: ChordContext) {
    return this.store.scanConversations(query, limit, cursor, context);
  }

  entry(id: EntryId, context: ChordContext): ReturnType<Storage["entry"]>;
  entry(conversationId: ConversationId, id: EntryId, context: ChordContext): ReturnType<Storage["entry"]>;
  async entry(a: EntryId | ConversationId, b: EntryId | ChordContext, c?: ChordContext) {
    if (c === undefined) return this.store.entry(a as EntryId, b as ChordContext);
    return this.store.entry(a as ConversationId, b as EntryId, c);
  }

  async findLatestHeadMarker(conversationId: ConversationId, atOrBeforeEntryId: EntryId | undefined, context: ChordContext) {
    return this.store.findLatestHeadMarker(conversationId, atOrBeforeEntryId, context);
  }

  async scanEntries(query: EntryQuery, limit: number, cursor: Cursor | undefined, context: ChordContext) {
    return this.store.scanEntries(query, limit, cursor, context);
  }

  async task(id: TaskId, context: ChordContext) {
    return this.store.task(id, context);
  }

  async scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined, context: ChordContext) {
    return this.store.scanTasks(query, limit, cursor, context);
  }

  async submission(id: SubmissionId, context: ChordContext) {
    return this.store.submission(id, context);
  }

  async scanSubmissions(query: SubmissionQuery, limit: number, cursor: Cursor | undefined, context: ChordContext) {
    return this.store.scanSubmissions(query, limit, cursor, context);
  }

  async submissionByRequest(conversationId: ConversationId, requestId: string, context: ChordContext) {
    return this.store.submissionByRequest(conversationId, requestId, context);
  }

  async findDocument(address: DocumentAddress, at: DocumentPoint, context: ChordContext) {
    return this.store.findDocument(address, at, context);
  }

  async document(id: DocumentId, at: DocumentPoint, context: ChordContext) {
    return this.store.document(id, at, context);
  }

  async scanDocuments(query: DocumentQuery, limit: number, cursor: Cursor | undefined, context: ChordContext) {
    return this.store.scanDocuments(query, limit, cursor, context);
  }

  /** 等在途提交落定后关闭；之后的操作一律拒绝（Storage 契约）。 */
  async close(context: ChordContext): Promise<void> {
    if (this.closed) return;
    await this.commitQueue;
    this.closed = true;
    await this.memory.close(context);
  }
}
