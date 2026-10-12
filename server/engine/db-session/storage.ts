// 会话正文入库（spec §4 Phase 10）：DbStorage implements pi-agent-core 的 Storage。
//
// 形状与 Core 自己的 JsonlStorage 相同——内存态负责查询与 seq 分配，持久层只是一条按 seq 排序的
// 提交日志（session_commits，每次 commit 一行、writes 是 CommittedWrite[] JSON）。区别只在"追加一行 JSONL"
// 换成"插入一行"。打开会话时按 seq 顺序回放。
//
// 内存态直接用 Core 的 InMemoryStorageState（JsonlStorage / MemoryStorage 共用的那份实现）。它没有出现在包的
// exports 里，只能按文件路径从 node_modules 引入——版本锁定在 0.99.2（1.0 起 Core 不再有这个文件），升级 Core 时这里是第一个要看的地方。
// 换来的好处是查询语义（scanBranch / readList / 统计）与 JSONL 存储逐位相同，一致性套件即是判定。
//
// 写穿顺序与 JsonlStorage 相同：prepareCommit（分配 seq + 校验）→ 落库 → applyValidated。落库失败内存不变。
import { type ChordContext as Context } from "../agent-types.ts";
import { type CommitResult, type CommittedWrite, type Entry, type EntryScan, type EntryStructure, type ListElement, type ListReadOptions, type SessionStats, type Storage, type StorageBranchScan, type StoredValue, type UsageRow, type UsageScan, type Value, type ValueList, type Write } from "@earendil-works/pi-agent-core";
import { InMemoryStorageState } from "../../../node_modules/@earendil-works/pi-agent-core/dist/harness/session/in-memory-storage-state.js";
import { repo } from "../../db/data-source.ts";
import { SessionCommits, SessionMeta } from "../../db/entities.ts";
import { now as clockNow } from "../../store";

export const DB_STORAGE_VERSION = 1;

export type DbSessionAddress = { workspaceId: string; sessionId: string };

export class DbStorage implements Storage {
  private readonly state = new InMemoryStorageState();
  /** 最近一批提交的首序号（= session_commits 里这个会话的 max(seq)）；用于判断内存态是否落后于数据库 */
  lastCommitSeq = 0;
  private commitQueue: Promise<unknown> = Promise.resolve();
  private lifecycle: "open" | "closing" | "closed" = "open";
  private closePromise: Promise<void> | undefined;

  private constructor(readonly address: DbSessionAddress) {}

  /** 新会话：写 session_meta，空内存态。 */
  static async create(meta: DbSessionAddress & { createdAt?: number }, _context: Context): Promise<DbStorage> {
    const ts = clockNow();
    await repo(SessionMeta).insert({
      sessionId: meta.sessionId,
      workspaceId: meta.workspaceId,
      createdAt: meta.createdAt ?? ts,
      storageVersion: DB_STORAGE_VERSION,
      updatedAt: ts,
    });
    return new DbStorage({ workspaceId: meta.workspaceId, sessionId: meta.sessionId });
  }

  /** 已有会话：按 seq 顺序回放提交日志。 */
  static async open(address: DbSessionAddress, _context: Context): Promise<DbStorage> {
    const storage = new DbStorage(address);
    const rows = await repo(SessionCommits).find({
      where: { sessionId: address.sessionId, workspaceId: address.workspaceId },
      order: { seq: "ASC" },
    });
    for (const row of rows) {
      let committed: CommittedWrite[];
      try {
        committed = JSON.parse(row.writes) as CommittedWrite[];
      } catch (e) {
        throw new Error(`会话 ${address.sessionId} 的提交日志 seq=${row.seq} 无法解析`, { cause: e });
      }
      if (committed.length === 0) continue;
      // validateCommitted 会拒绝非单调 / 重复 id / 父条目缺失的日志——日志有洞就拒绝打开，不在错位的 seq 上继续写
      storage.state.validateCommitted(committed);
      storage.state.applyValidated(committed);
      storage.lastCommitSeq = Number(row.seq);
    }
    return storage;
  }

  async commit(writes: Write[], context: Context): Promise<CommitResult> {
    if (this.lifecycle !== "open") throw new Error("DbStorage is closed");
    const result = this.commitQueue.then(() => this.applyCommit(writes, context));
    this.commitQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async applyCommit(writes: Write[], _context: Context): Promise<CommitResult> {
    const timestamp = clockNow();
    const prepared = this.state.prepareCommit(writes, timestamp);
    if (prepared.writes.length !== 0) {
      await repo(SessionCommits).insert({
        sessionId: this.address.sessionId,
        seq: prepared.result.firstSeq,
        workspaceId: this.address.workspaceId,
        writes: JSON.stringify(prepared.writes),
        timestamp,
      });
    }
    const stats = this.state.applyValidated(prepared.writes);
    if (prepared.writes.length !== 0) this.lastCommitSeq = prepared.result.firstSeq;
    return { ...prepared.result, stats };
  }

  /** 数据库里是否有本实例没见过的提交（别的实例写的）。 */
  async isFresh(): Promise<boolean> {
    const latest = await repo(SessionCommits).findOne({
      where: { sessionId: this.address.sessionId, workspaceId: this.address.workspaceId },
      order: { seq: "DESC" },
      select: { seq: true },
    });
    return Number(latest?.seq ?? 0) === this.lastCommitSeq;
  }

  private assertOpen(): void {
    if (this.lifecycle !== "open") throw new Error("DbStorage is closed");
  }
  async getEntries(ids: string[], _context: Context): Promise<Map<string, Entry>> {
    this.assertOpen();
    return this.state.getEntries(ids);
  }
  async getValue<T>(address: Value<T>, _context: Context): Promise<StoredValue<T> | undefined> {
    this.assertOpen();
    return this.state.getValue(address);
  }
  async scanValues<T>(prefix: Value<T>, _context: Context): Promise<StoredValue<T>[]> {
    this.assertOpen();
    return this.state.scanValues(prefix);
  }
  async readList<T>(address: ValueList<T>, options: ListReadOptions | undefined, _context: Context): Promise<ListElement<T>[]> {
    this.assertOpen();
    return this.state.readList(address, options);
  }
  async scanBranch(query: StorageBranchScan, _context: Context): Promise<Entry[]> {
    this.assertOpen();
    return this.state.scanBranch(query);
  }
  async scanBranchStructure(query: StorageBranchScan, _context: Context): Promise<EntryStructure[]> {
    this.assertOpen();
    return this.state.scanBranchStructure(query);
  }
  async scanEntries(query: EntryScan, _context: Context): Promise<Entry[]> {
    this.assertOpen();
    return this.state.scanEntries(query);
  }
  async scanUsage(query: UsageScan, _context: Context): Promise<UsageRow[]> {
    this.assertOpen();
    return this.state.scanUsage(query);
  }
  async getStats(_context: Context): Promise<SessionStats> {
    this.assertOpen();
    return this.state.getStats();
  }

  close(_context: Context): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.lifecycle = "closing";
    this.closePromise = this.commitQueue.then(() => {
      this.lifecycle = "closed";
    });
    return this.closePromise;
  }
}
