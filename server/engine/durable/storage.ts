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
// 内存不变。会话所有权租约（ownership.ts，epoch fencing）在这之上补"谁有权写"：带 fence 打开的存储每次提交
// 在同一个 SQL 事务里先按 (sessionId, ownerInstance, epoch) 条件更新 session_owners，影响 0 行（已被别的实例
// 接管）就拒绝，并毒化本存储——之后的提交一律以同一个 SessionFencedError 拒绝，宿主应关闭它。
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
import { repo, tx } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta, SessionOwners, type SessionOwnerRow } from "../../db/entities.ts";
import { now as clockNow } from "../../store";
import type { SessionFence } from "./ownership.ts";

/** 旧格式（迁移前的 db:// 提交日志）是 1，只由 legacy-read.ts 读取。 */
export const DURABLE_STORAGE_VERSION = 2;

type ChordContext = Parameters<Storage["close"]>[0];

export type DurableStoreAddress = { workspaceId: string; sessionId: string };
export type DurableStoreOptions = {
  /** 写入凭据（acquireSession 拿到的 ownerInstance + epoch）；不给就不做 fencing（只靠 seq 主键） */
  fence?: SessionFence;
};

/** 提交被 fencing 拒绝：本存储持有的 epoch 已不是当前所有者（会话已被别的实例接管或本实例重新声明过）。 */
export class SessionFencedError extends Error {
  readonly code = "session_fenced";
  constructor(
    readonly sessionId: string,
    readonly fence: SessionFence,
  ) {
    super(`会话 ${sessionId} 的写入权已转移（实例 ${fence.ownerInstance}、第 ${fence.epoch} 代已失效），本次提交被拒绝`);
    this.name = "SessionFencedError";
  }
}

export class DurableDbStorage implements Storage {
  private readonly memory = new MemoryStorage();
  private commitQueue: Promise<unknown> = Promise.resolve();
  private closed = false;
  /** 本实例最近落库的 seq；0 = 还没有提交。 */
  lastSeq = 0;
  /** 被 fencing 拒绝过一次后置上：之后的提交一律拒绝 */
  private poisoned: SessionFencedError | null = null;

  private constructor(
    readonly address: DurableStoreAddress,
    readonly fence?: SessionFence,
  ) {}

  /** 已被 fencing 拒绝（会话写入权已转移）时返回那个错误，否则 null。 */
  get fencedError(): SessionFencedError | null {
    return this.poisoned;
  }

  /**
   * 新建：写 session_meta（storageVersion 2），空内存态。
   * 会话还有旧格式正文没迁（启动迁移失败过，migrate-sessions.ts）时先迁一次、改为打开迁好的存储；再失败就抛错——
   * 不从空白存储开始，把旧历史盖掉。
   */
  static async create(address: DurableStoreAddress, options: DurableStoreOptions = {}): Promise<DurableDbStorage> {
    const { assertMigrated } = await import("./migrate-sessions.ts");
    await assertMigrated(address.workspaceId, address.sessionId);
    const migrated = await repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId }, select: { sessionId: true, storageVersion: true } });
    if (migrated && Number(migrated.storageVersion) === DURABLE_STORAGE_VERSION) return DurableDbStorage.open(address, options);
    const ts = clockNow();
    await repo(SessionMeta).insert({
      sessionId: address.sessionId,
      workspaceId: address.workspaceId,
      createdAt: ts,
      storageVersion: DURABLE_STORAGE_VERSION,
      updatedAt: ts,
    });
    return new DurableDbStorage(address, options.fence);
  }

  /** 打开：校验格式版本，按 seq 顺序回放提交日志。 */
  static async open(address: DurableStoreAddress, options: DurableStoreOptions = {}): Promise<DurableDbStorage> {
    const meta = await repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId } });
    if (!meta) throw new Error(`durable 存储 ${address.sessionId} 不存在`);
    if (Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION)
      throw new Error(`会话 ${address.sessionId} 的存储格式是 ${meta.storageVersion}，不是 durable（${DURABLE_STORAGE_VERSION}）`);
    const storage = new DurableDbStorage(address, options.fence);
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
    if (this.poisoned) throw this.poisoned;
    const prepared = this.memory.prepareCommit(writes);
    const ts = clockNow();
    const row = {
      sessionId: this.address.sessionId,
      seq: prepared.seq,
      workspaceId: this.address.workspaceId,
      writes: JSON.stringify(prepared.writes),
      timestamp: ts,
    };
    const fence = this.fence;
    if (fence) {
      // fencing：所有者校验与提交日志同一事务。pg 下这条 UPDATE 持有行锁直到提交，与 acquire / takeover 的条件更新
      // 互斥——接管要么排在本次提交之后（本次有效），要么在之前（本次影响 0 行被拒）。
      try {
        await tx(async () => {
          const r = await repo(SessionOwners).update(
            { sessionId: this.address.sessionId, ownerInstance: fence.ownerInstance, epoch: fence.epoch } as Partial<SessionOwnerRow>,
            { updatedAt: ts },
          );
          if (!r.affected) throw new SessionFencedError(this.address.sessionId, fence);
          await repo(SessionCommits).insert(row);
        });
      } catch (e) {
        if (e instanceof SessionFencedError) this.poisoned = e;
        throw e;
      }
    } else await repo(SessionCommits).insert(row);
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
