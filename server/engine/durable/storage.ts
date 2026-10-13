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
// 按 (sessionId, ownerInstance, epoch) 核对 session_owners，不匹配（已被别的实例接管）就拒绝，并毒化本存储——之后的提交一律以同一个 SessionFencedError 拒绝，宿主应关闭它。校验与插入合成一条语句
// （insertFenced），pg 上每次提交 1 次往返。
//
// 打开时不再每次整段回放：内存态来自进程内回放缓存（replay-cache.ts），只追平 lastSeq 之后的新提交。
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
import { getDataSource, repo } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta } from "../../db/entities.ts";
import { now as clockNow } from "../../store";
import type { SessionFence } from "./ownership.ts";
import { dropSessionState, replayCommit, sessionState, trimSessionStates, type SessionState } from "./replay-cache.ts";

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
  /** 内存态：借来的共享回放状态（replay-cache.ts，本存储是它的写者）或私有的一份（同一会话已有别的写者时） */
  private memory = new MemoryStorage();
  /** 借来的共享回放状态；关闭时还回去 */
  private shared: SessionState | null = null;
  /** 私有回放时，同一会话的共享状态（计数用） */
  private privateOf: SessionState | null = null;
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
    return DurableDbStorage.attach(address, options, ts);
  }

  /** 打开：校验格式版本，按 seq 顺序回放提交日志。 */
  static async open(address: DurableStoreAddress, options: DurableStoreOptions = {}): Promise<DurableDbStorage> {
    const findMeta = () => repo(SessionMeta).findOne({ where: { sessionId: address.sessionId, workspaceId: address.workspaceId } });
    let meta = await findMeta();
    if (meta && Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION) {
      // 旧格式（db:// 旧提交日志）还没迁（后台迁移还没轮到它）：先迁
      await (await import("./migrate-sessions.ts")).assertMigrated(address.workspaceId, address.sessionId);
      meta = await findMeta();
    }
    if (!meta) throw new Error(`durable 存储 ${address.sessionId} 不存在`);
    if (Number(meta.storageVersion) !== DURABLE_STORAGE_VERSION)
      throw new Error(`会话 ${address.sessionId} 的存储格式是 ${meta.storageVersion}，不是 durable（${DURABLE_STORAGE_VERSION}）`);
    return DurableDbStorage.attach(address, options, Number(meta.createdAt));
  }

  /**
   * 接上这个会话在本进程的回放状态（replay-cache.ts）：追平库里的新提交（只回放 lastSeq 之后的）后借来当内存态。
   * 同一会话已有写者开着时不共享：整段回放一份私有的（与改动前的打开方式相同）。
   */
  private static async attach(address: DurableStoreAddress, options: DurableStoreOptions, createdAt: number): Promise<DurableDbStorage> {
    const storage = new DurableDbStorage(address, options.fence);
    const st = sessionState(address, createdAt);
    await st.locked(async () => {
      if (st.writer) {
        st.privateWriters++;
        storage.privateOf = st;
        try {
          await storage.replayPrivate();
        } catch (e) {
          st.privateWriters--;
          throw e;
        }
        return;
      }
      await st.catchUp();
      st.writer = storage;
      storage.shared = st;
      storage.memory = st.memory;
      storage.lastSeq = st.lastSeq;
    });
    trimSessionStates();
    return storage;
  }

  /** 私有内存态：按 seq 整段回放 */
  private async replayPrivate(): Promise<void> {
    const rows = await repo(SessionCommits).find({
      where: { sessionId: this.address.sessionId, workspaceId: this.address.workspaceId },
      select: { seq: true, writes: true },
      order: { seq: "ASC" },
    });
    for (const row of rows) {
      const seq = Number(row.seq);
      let writes: StorageWrite[];
      try {
        writes = JSON.parse(row.writes) as StorageWrite[];
      } catch (e) {
        throw new Error(`durable 存储 ${this.address.sessionId} 的提交 seq=${seq} 无法解析`, { cause: e });
      }
      replayCommit(this.memory, writes, seq);
      this.lastSeq = seq;
    }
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
      if (!(await insertFenced(row, fence))) {
        this.poisoned = new SessionFencedError(this.address.sessionId, fence);
        throw this.poisoned;
      }
    } else await repo(SessionCommits).insert(row);
    const seq = prepared.apply();
    this.lastSeq = seq;
    if (this.shared) {
      this.shared.lastSeq = seq;
      this.shared.tail = row.writes;
    }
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
    const st = this.shared;
    if (st) {
      // 共享的内存态还回去（不关）：被 fencing 拒绝过的可能已落后，丢掉
      this.shared = null;
      if (st.writer === this) st.writer = null;
      if (this.poisoned) dropSessionState(st);
      trimSessionStates();
      return;
    }
    if (this.privateOf) this.privateOf.privateWriters--;
    this.privateOf = null;
    await this.memory.close(context);
  }
}

/**
 * 带 fencing 的提交：一条语句完成「所有者校验 + 写提交日志」（pg 上 1 次往返，改动前是 BEGIN / UPDATE / INSERT / COMMIT 4 次）。
 * 所有者行不匹配（已被接管）时插入 0 行 → 返回 false。pg 下子查询 FOR SHARE 锁住所有者行到本语句提交：与 acquire /
 * takeover 的条件更新互斥——接管要么排在本次提交之后（本次有效），要么在之前（重新求值后不匹配，本次被拒）。
 * sqlite 是单写者，整条语句原子执行。
 */
async function insertFenced(row: { sessionId: string; seq: number; workspaceId: string; writes: string; timestamp: number }, fence: SessionFence): Promise<boolean> {
  const pg = getDataSource().options.type === "postgres";
  const sql = pg
    ? `INSERT INTO "session_commits" ("sessionId", "seq", "workspaceId", "writes", "timestamp")
       SELECT $1::varchar, $2::bigint, $3::varchar, $4::text, $5::bigint
       WHERE EXISTS (SELECT 1 FROM "session_owners" WHERE "sessionId" = $1::varchar AND "ownerInstance" = $6::varchar AND "epoch" = $7::bigint FOR SHARE)
       RETURNING "seq"`
    : `INSERT INTO "session_commits" ("sessionId", "seq", "workspaceId", "writes", "timestamp")
       SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM "session_owners" WHERE "sessionId" = ? AND "ownerInstance" = ? AND "epoch" = ?)
       RETURNING "seq"`;
  const params = pg
    ? [row.sessionId, row.seq, row.workspaceId, row.writes, row.timestamp, fence.ownerInstance, fence.epoch]
    : [row.sessionId, row.seq, row.workspaceId, row.writes, row.timestamp, row.sessionId, fence.ownerInstance, fence.epoch];
  const out = (await repo(SessionCommits).query(sql, params)) as unknown;
  return Array.isArray(out) && out.length > 0;
}
