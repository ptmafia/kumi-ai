// pi-durable 会话所有权租约（迁移基础批 B1，docs/superpowers/plans/2026-10-13-pi-durable-migration.md §5.1）。
//
// 多实例部署下，同一个 durable 会话同一时刻只能有一个实例写：
//   - session_owners 每个会话一行：ownerInstance、epoch（单调递增）、leaseUntil（租约到期时刻）。
//   - acquire：没人持有 / 自己持有 / 别人的租约已过期 → 取得所有权，epoch + 1；别人的租约还有效 → 拿不到。
//     每次 acquire 都是一次新的声明（epoch 必加 1），同一实例里旧的 Storage 也随之失效。
//   - renew：按 (sessionId, ownerInstance, epoch) 条件续租；影响 0 行 = 已被接管，所有权丢失。
//   - release：只把 leaseUntil 清零、不删行，epoch 永不回退（删行会让 epoch 从 1 重来，fencing 失效）。
//   - takeover：不管租约是否到期都强行接管（运维 / 明确的「接管」操作）；过期接管走 acquire 即可。
// fencing 在 DurableDbStorage 的提交路径上（storage.ts）：同一个 SQL 事务里先按 (sessionId, ownerInstance, epoch)
// 条件更新本表，影响 0 行就拒绝并毒化存储。租约只决定"谁可以开始写"，epoch 才是"写进去的一定是当前所有者"。
//
// 本进程持有的租约登记在内存里，instance.ts 的进程心跳调 renewHeldLeases 统一续租；续租发现丢失时回调 onLost
// （宿主据此关掉该会话的 Harness）。
import { repo, isUniqueViolation } from "../../db/data-source.ts";
import { SessionOwners, type SessionOwnerRow } from "../../db/entities.ts";
import { now as clockNow } from "../../store";

/** 写入凭据：DurableDbStorage 的 fence 选项 */
export type SessionFence = { ownerInstance: string; epoch: number };
export type SessionLease = SessionFence & { sessionId: string; leaseUntil: number };
/** 取得所有权时被替换掉的前任（null = 之前没人持有过） */
export type PreviousOwner = { ownerInstance: string; epoch: number; leaseUntil: number; expired: boolean };
export type AcquireResult =
  | { ok: true; lease: SessionLease; previous: PreviousOwner | null }
  | { ok: false; heldBy: { ownerInstance: string; epoch: number; leaseUntil: number } };

export type LeaseOptions = {
  /** 本实例 id（生产用 instance.ts 的 INSTANCE_ID） */
  instance: string;
  /** 租约时长，缺省 DEFAULT_SESSION_LEASE_MS；应不短于两个心跳间隔 */
  leaseMs?: number;
  /** 续租发现所有权已被别的实例拿走时回调（只回调一次，随即从本进程登记里移除） */
  onLost?: (lease: SessionLease) => void;
};

/** 缺省租约时长：与 instance.ts 的 INSTANCE_STALE_MS 缺省值一致（心跳 15s × 4） */
export const DEFAULT_SESSION_LEASE_MS = Math.max(2000, Number(process.env.SESSION_LEASE_MS) || 60_000);

type Held = { lease: SessionLease; leaseMs: number; onLost?: (lease: SessionLease) => void };
/** 本进程持有的租约：键 = instance + sessionId（测试里一个进程模拟多个实例） */
const held = new Map<string, Held>();
const heldKey = (instance: string, sessionId: string) => `${instance}\u0000${sessionId}`;

const MAX_ATTEMPTS = 5;

/**
 * 同一个实例号、但不是本进程拿的租约（稳定性审查 I4）：INSTANCE_ID 误配给两个进程时，两边的 ownerInstance 一样，
 * 原来「自己持有就直接拿」会把另一个活进程正在用的会话抢过来。这一代（epoch）不是本进程拿的、租约还没过期、而且是在本进程启动之后才续上的
 * （leaseUntil 超过「本进程启动时刻 + 租约时长」）——只可能是同 id 的另一个活进程，拿不到并报告冲突。
 * 上一代进程（已退出）最后一次续租一定早于本进程启动，它留下的租约照旧可以直接接过来，崩溃重启不用等租约过期。
 */
let processStartedAt = clockNow();
/** 续租时刻的判定余量：本进程启动前后一瞬间的续租不算 */
const RENEWED_AFTER_START_SLACK_MS = 1000;
let onSameInstanceConflict: ((sessionId: string) => void) | undefined;
/** 本进程拿到过的每个会话的最近一代 epoch（释放写库失败、登记被清掉时也认得出「这是自己的」）；只留最近的一批 */
const acquiredHere = new Map<string, number>();
const ACQUIRED_HERE_MAX = 50_000;
function noteAcquired(key: string, epoch: number): void {
  acquiredHere.delete(key);
  acquiredHere.set(key, epoch);
  if (acquiredHere.size > ACQUIRED_HERE_MAX) for (const k of acquiredHere.keys()) {
    acquiredHere.delete(k);
    if (acquiredHere.size <= ACQUIRED_HERE_MAX) break;
  }
}
/** instance.ts 登记：发现同 id 另一个活进程持有会话租约时回调（计数、告警） */
export function setSameInstanceLeaseConflictHandler(fn: (sessionId: string) => void): void {
  onSameInstanceConflict = fn;
}
/** 测试用：模拟刚启动的新进程 */
export function _setLeaseProcessStartedAtForTests(t: number): void {
  processStartedAt = t;
}

async function claim(sessionId: string, opts: LeaseOptions, force: boolean): Promise<AcquireResult> {
  const leaseMs = opts.leaseMs ?? DEFAULT_SESSION_LEASE_MS;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const ts = clockNow();
    const row = await repo(SessionOwners).findOne({ where: { sessionId } });
    let lease: SessionLease;
    let previous: PreviousOwner | null = null;
    if (!row) {
      lease = { sessionId, ownerInstance: opts.instance, epoch: 1, leaseUntil: ts + leaseMs };
      try {
        await repo(SessionOwners).insert({ ...lease, updatedAt: ts });
      } catch (e) {
        if (isUniqueViolation(e)) continue; // 别的实例同时插入了，重读再判
        throw e;
      }
    } else {
      const epoch = Number(row.epoch);
      const leaseUntil = Number(row.leaseUntil);
      const expired = leaseUntil <= ts;
      if (row.ownerInstance !== opts.instance && !expired && !force)
        return { ok: false, heldBy: { ownerInstance: row.ownerInstance, epoch, leaseUntil } };
      if (
        row.ownerInstance === opts.instance &&
        !expired &&
        !force &&
        acquiredHere.get(heldKey(opts.instance, sessionId)) !== epoch &&
        leaseUntil > processStartedAt + leaseMs + RENEWED_AFTER_START_SLACK_MS
      ) {
        onSameInstanceConflict?.(sessionId);
        return { ok: false, heldBy: { ownerInstance: row.ownerInstance, epoch, leaseUntil } };
      }
      lease = { sessionId, ownerInstance: opts.instance, epoch: epoch + 1, leaseUntil: ts + leaseMs };
      // 条件更新：读到的那一代还在才写，期间被别人抢先改过就重读再判
      const r = await repo(SessionOwners).update(
        { sessionId, ownerInstance: row.ownerInstance, epoch: row.epoch } as Partial<SessionOwnerRow>,
        { ownerInstance: lease.ownerInstance, epoch: lease.epoch, leaseUntil: lease.leaseUntil, updatedAt: ts },
      );
      if (!r.affected) continue;
      previous = { ownerInstance: row.ownerInstance, epoch, leaseUntil, expired };
    }
    held.set(heldKey(opts.instance, sessionId), { lease, leaseMs, onLost: opts.onLost });
    noteAcquired(heldKey(opts.instance, sessionId), lease.epoch);
    return { ok: true, lease, previous };
  }
  throw new Error(`会话 ${sessionId} 的所有权争用过于频繁，请稍后重试`);
}

/** 取得会话所有权：没人持有、自己持有或别人的租约已过期时成功（epoch + 1）；别人的租约仍有效时返回 ok: false。 */
export function acquireSession(sessionId: string, opts: LeaseOptions): Promise<AcquireResult> {
  return claim(sessionId, opts, false);
}

/** 强行接管：不论现任租约是否到期，epoch + 1；现任的下一次提交会被 fencing 拒绝。 */
export async function takeoverSession(sessionId: string, opts: LeaseOptions): Promise<Extract<AcquireResult, { ok: true }>> {
  const r = await claim(sessionId, opts, true);
  if (!r.ok) throw new Error(`会话 ${sessionId} 接管失败`); // force 时不会走到
  return r;
}

/** 续租：仍是这一代所有者就把 leaseUntil 推到 now + leaseMs 并返回新租约；已被接管返回 null（并移出本进程登记）。 */
export async function renewSession(lease: SessionLease, leaseMs?: number): Promise<SessionLease | null> {
  const key = heldKey(lease.ownerInstance, lease.sessionId);
  const entry = held.get(key);
  const ms = leaseMs ?? (entry?.lease.epoch === lease.epoch ? entry.leaseMs : DEFAULT_SESSION_LEASE_MS);
  const ts = clockNow();
  const next: SessionLease = { ...lease, leaseUntil: ts + ms };
  const r = await repo(SessionOwners).update(
    { sessionId: lease.sessionId, ownerInstance: lease.ownerInstance, epoch: lease.epoch } as Partial<SessionOwnerRow>,
    { leaseUntil: next.leaseUntil, updatedAt: ts },
  );
  if (!r.affected) {
    if (entry?.lease.epoch === lease.epoch) held.delete(key);
    return null;
  }
  if (entry?.lease.epoch === lease.epoch) entry.lease = next;
  return next;
}

/** 释放：仍是这一代所有者才清零租约（别的实例可立即 acquire）；返回是否真的释放了。行与 epoch 保留。 */
export async function releaseSession(lease: SessionFence & { sessionId: string }): Promise<boolean> {
  const key = heldKey(lease.ownerInstance, lease.sessionId);
  if (held.get(key)?.lease.epoch === lease.epoch) held.delete(key);
  const r = await repo(SessionOwners).update(
    { sessionId: lease.sessionId, ownerInstance: lease.ownerInstance, epoch: lease.epoch } as Partial<SessionOwnerRow>,
    { leaseUntil: 0, updatedAt: clockNow() },
  );
  return !!r.affected;
}

/** 当前所有者（只读，诊断 / 提示用）；没有行返回 null。 */
export async function sessionOwner(sessionId: string): Promise<SessionLease | null> {
  const row = await repo(SessionOwners).findOne({ where: { sessionId } });
  return row ? { sessionId, ownerInstance: row.ownerInstance, epoch: Number(row.epoch), leaseUntil: Number(row.leaseUntil) } : null;
}

/** 本进程持有的租约快照（可按实例过滤） */
export function heldLeases(instance?: string): SessionLease[] {
  return [...held.values()].map((h) => h.lease).filter((l) => !instance || l.ownerInstance === instance);
}

/**
 * 进程心跳：续本进程持有的全部租约（可按实例过滤）。丢失的移出登记并回调 onLost。
 * 数据库出错直接抛给调用方（instance.ts 记心跳失败），不当作丢失。
 */
export async function renewHeldLeases(instance?: string): Promise<{ renewed: number; lost: SessionLease[] }> {
  let renewed = 0;
  const lost: SessionLease[] = [];
  for (const h of [...held.values()]) {
    if (instance && h.lease.ownerInstance !== instance) continue;
    const next = await renewSession(h.lease, h.leaseMs);
    if (next) renewed++;
    else {
      lost.push(h.lease);
      try {
        h.onLost?.(h.lease);
      } catch (e) {
        console.warn("[ownership] onLost 回调出错：" + (e instanceof Error ? e.message : String(e)));
      }
    }
  }
  return { renewed, lost };
}

/** 测试用：清空本进程登记 */
export function _resetHeldLeasesForTests(): void {
  held.clear();
}
