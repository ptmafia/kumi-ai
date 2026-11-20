// durable 会话的进程内回放缓存（性能报告 2026-10-13 §3.1 / §5 第 2、3 条）。
//
// 打开一个 durable 会话要把 session_commits 整条日志回放进 MemoryStorage；长会话（500 轮约 3500 条提交）每次几十毫秒，
// 而详情接口、运行前的参考聊天记录、宿主重开都会各打开一次。这里按会话在进程内留一份回放好的 MemoryStorage + lastSeq：
//   - 再打开时只查 seq ≥ lastSeq 的提交，核对 lastSeq 那一行还是原来那一行（会话被删后同号重建、测试换库都能识别），
//     只回放新增的部分；核对不上就整段重放。
//   - 宿主（带 fence 的 DurableDbStorage）打开时把这份状态借走当自己的内存态（writer）：提交直接落进这一份，读路径
//     （withDurableReader）在会话由本进程宿主持有时直接读它，不再查库、不再回放——宿主内存就是最新的已提交前缀。
//     宿主关闭时还回来（被 fencing 拒绝过的不还：可能已落后）。
//   - 同一会话同时有第二个写者（同进程模拟多实例、接管）时，第二个用私有的整段回放，不碰共享的这份；读路径这时也退回
//     私有回放，保证读不到落后的状态。
//   - 回放已落库的提交走信任路径：日志里的每条提交在落库前已由 prepareCommit 校验过，回放时只检查 seq 严格递增，跳过
//     逐条深拷贝 / 冻结 / 全局 id 与文档动作的重复校验（剖析里占回放的大头）。pi-durable 的内部方法缺失时退回 prepareCommit。
//   - 没有写者的缓存做 LRU，按回放过的提交内容（writes 的 JSON）字节数近似计内存——提交大小差别很大（一条流式文字片段几十字节，
//     一次工具结果可能几百 KB），按条数计会让少数大会话撑爆内存。预算沿用 SESSION_REPLAY_CACHE_COMMITS 这个名字，单位是
//     「约 4 KB 的提交当量」（REPLAY_CACHE_UNIT_BYTES）：缺省 50000 ≈ 200 MB。宿主开着的会话不计入、不淘汰。
import { inflatePayload } from "../../blobs/payload.ts";
import { MemoryStorage, type Seq, type StorageWrite } from "@earendil-works/pi-durable";
import { MoreThanOrEqual } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { SessionCommits } from "../../db/entities.ts";
import { envNonNegativeInt } from "../../env-number.ts";

/** writes 是提交内容原文；raw 是库里那一格（超过 64 KB 转存时是引用，server/blobs/payload.ts），核对「库里还是同一份日志」按它比 */
export type CommitRow = { seq: number | string; writes: string; raw?: string };

/** MemoryStorage 的内部方法（pi-durable 1.1.0 dist/storage/memory.js）；信任回放用 */
type MemoryInternals = {
  nextSeq: number;
  resolveDocumentCopies?: (writes: StorageWrite[]) => StorageWrite[];
  prepareDocumentActions?: (writes: StorageWrite[]) => unknown;
  applyPreparedCommit?: (writes: StorageWrite[], actions: unknown, seq: number) => number;
};

const trustedReplay = process.env.SESSION_REPLAY_VALIDATE !== "1";

/** 把一条已落库的提交回放进内存态。日志有洞（seq 不递增）抛错；writes 是新解析出来的私有对象，不再拷贝。 */
export function replayCommit(memory: MemoryStorage, writes: StorageWrite[], seq: number): void {
  const m = memory as unknown as MemoryInternals;
  if (trustedReplay && m.resolveDocumentCopies && m.prepareDocumentActions && m.applyPreparedCommit && typeof m.nextSeq === "number") {
    if (!Number.isSafeInteger(seq) || seq < m.nextSeq) throw new Error(`Commit sequence ${seq} does not strictly increase`);
    const resolved = m.resolveDocumentCopies(writes);
    m.applyPreparedCommit(resolved, m.prepareDocumentActions(resolved), seq);
    return;
  }
  memory.prepareCommit(writes, seq as Seq).apply();
}

export type DurableKey = { workspaceId: string; sessionId: string };

/** 一个会话在本进程里的回放状态 */
export class SessionState {
  memory = new MemoryStorage();
  /** 已回放 / 已提交到的 seq；0 = 空 */
  lastSeq = 0;
  /** lastSeq 那条提交的 writes 原文：再打开时核对它还在，确认库里还是同一份日志 */
  tail = "";
  /** 已回放 / 已提交的 writes 原文的总长度（回放缓存预算按它近似计内存） */
  bytes = 0;
  /** 借走这份状态的写者（宿主的存储）；有写者时由它推进，读路径直接读 */
  writer: { readonly fencedError: unknown } | null = null;
  /** 同一会话另外开着的私有写者个数（第二个写者不共享内存态） */
  privateWriters = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    readonly workspaceId: string,
    readonly sessionId: string,
    /** session_meta.createdAt：会话被删后同号重建时对不上 */
    readonly createdAt: number,
  ) {}

  /** 串行执行（追平日志、借走 / 归还都排这一把锁） */
  locked<T>(fn: () => Promise<T>): Promise<T> {
    const r = this.chain.then(fn);
    this.chain = r.then(
      () => undefined,
      () => undefined,
    );
    return r;
  }

  /** 把这些提交（按 seq 升序）回放进来；遇到坏行抛错，已回放的部分保留 */
  applyRows(rows: readonly CommitRow[]): void {
    for (const row of rows) {
      const seq = Number(row.seq);
      if (seq <= this.lastSeq) continue;
      let writes: StorageWrite[];
      try {
        writes = JSON.parse(row.writes) as StorageWrite[];
      } catch (e) {
        throw new Error(`durable 存储 ${this.sessionId} 的提交 seq=${seq} 无法解析`, { cause: e });
      }
      replayCommit(this.memory, writes, seq);
      this.lastSeq = seq;
      this.tail = row.raw ?? row.writes;
      this.bytes += row.writes.length;
    }
  }

  /** 追平库里的日志：只取 seq ≥ lastSeq 的行；lastSeq 那一行对不上（日志被换掉）就整段重放 */
  async catchUp(): Promise<void> {
    const where = { sessionId: this.sessionId, workspaceId: this.workspaceId };
    const rows = (await repo(SessionCommits).find({
      where: this.lastSeq ? { ...where, seq: MoreThanOrEqual(this.lastSeq) } : where,
      select: { seq: true, writes: true },
      order: { seq: "ASC" },
    })) as CommitRow[];
    if (this.lastSeq && (!rows.length || Number(rows[0].seq) !== this.lastSeq || rows[0].writes !== this.tail)) {
      this.reset();
      return this.catchUp();
    }
    try {
      const full: CommitRow[] = [];
      for (const r of rows) full.push({ seq: r.seq, writes: String(await inflatePayload(this.workspaceId, r.writes)), raw: r.writes });
      this.applyRows(full);
    } catch (e) {
      this.reset(); // 回放到一半失败：这份状态不再可信
      throw e;
    }
  }

  reset(): void {
    this.memory = new MemoryStorage();
    this.lastSeq = 0;
    this.tail = "";
    this.bytes = 0;
  }

  /** 写者落库了一条提交（storage.ts） */
  noteCommitted(seq: number, writes: string, size = writes.length): void {
    this.lastSeq = seq;
    this.tail = writes;
    this.bytes += size;
  }

  get commits(): number {
    return this.lastSeq;
  }
}

const states = new Map<string, SessionState>();
const keyOf = (k: DurableKey) => `${k.workspaceId}\u0000${k.sessionId}`;
/** 预算单位：SESSION_REPLAY_CACHE_COMMITS 的 1 = 约 4 KB 的提交内容（一条普通提交的量级） */
export const REPLAY_CACHE_UNIT_BYTES = 4096;
/** 回放缓存的字节预算（按 writes 原文长度近似） */
const budget = () => envNonNegativeInt("SESSION_REPLAY_CACHE_COMMITS", 50_000) * REPLAY_CACHE_UNIT_BYTES;

/** 取（没有就建）这个会话的回放状态；createdAt 对不上（同号重建）时换一份新的。用一次挪到 LRU 末尾。 */
export function sessionState(key: DurableKey, createdAt: number): SessionState {
  const k = keyOf(key);
  let st = states.get(k);
  if (st && st.createdAt !== createdAt) st = undefined;
  if (st) states.delete(k);
  else st = new SessionState(key.workspaceId, key.sessionId, createdAt);
  states.set(k, st);
  return st;
}

/** 已有的回放状态（不新建） */
export function peekSessionState(key: DurableKey): SessionState | undefined {
  return states.get(keyOf(key));
}

/** 没有写者的状态按提交内容字节数淘汰最久没用的 */
export function trimSessionStates(): void {
  const max = budget();
  let total = 0;
  for (const st of states.values()) if (!st.writer) total += st.bytes;
  if (total <= max) return;
  for (const [k, st] of states) {
    if (total <= max) break;
    if (st.writer) continue;
    states.delete(k);
    total -= st.bytes;
  }
}

/** 会话正文被删 / 被改写（迁移）时丢掉缓存（还开着的写者继续用它手里那份，之后的读另起一份） */
export function forgetSessionState(key: DurableKey): void {
  states.delete(keyOf(key));
}

/** 这份状态已不可信（写者被 fencing 拒绝过）：还在登记里就移除 */
export function dropSessionState(st: SessionState): void {
  const k = keyOf(st);
  if (states.get(k) === st) states.delete(k);
}

/** 测试用：清空、看大小 */
export function _resetSessionStatesForTests(): void {
  states.clear();
}
export function _sessionStateStats(): { sessions: number; commits: number; bytes: number } {
  let commits = 0;
  let bytes = 0;
  for (const st of states.values()) {
    commits += st.commits;
    bytes += st.bytes;
  }
  return { sessions: states.size, commits, bytes };
}
