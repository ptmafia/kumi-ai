// 通用定时任务（本体 P1 计划 N5 / §0.2 第 2 条；P0 设计 §2.2.1）：表 scheduled_jobs 一行一个任务（工作空间 + 种类 + 键唯一）。
// 认领照评估队列（server/evals/service.ts 的 tick）：
//   - 条件更新认领：UPDATE … SET status='running', instanceId, heartbeatAt WHERE id AND status='idle' AND nextRunAt <= now，影响 0 行就是别的实例抢到了；
//   - 跑的时候定期写心跳；心跳过期（实例崩溃 / 被杀）的 running 放回 idle 让别的实例接手；连续中断 3 次记 lastError、推迟 1 小时；
//   - 处理函数出错同样计一次，3 次推迟 1 小时；处理函数超时（timeoutMs）中止信号、计一次出错；
//   - 排空中（isDraining）不认领新的；在途的跑完（停机时 schedulerSettled 等它们，超时就把本实例的认领放回去）。
// 任务类型用注册表 registerJobKind；没登记的种类不认领（滚动升级时新旧实例并存，留给登记了的实例）。
// 另外提供按天计数的额度（consumeDailyQuota）：同一张表里 kind = "quota"、status = "counter" 的行，attempts 当计数用（条件更新，多实例安全）。
import { createHash, randomUUID } from "node:crypto";
import { LessThan } from "typeorm";
import { getDataSource, repo } from "../db/data-source.ts";
import { ScheduledJobs, type ScheduledJobRow } from "../db/entities.ts";
import type { Context } from "../store";
import { isDraining } from "../lifecycle";
import { INSTANCE_ID } from "./instance";
import { log } from "../log";

export type JobRow = ScheduledJobRow;
export type JobRunInfo = { /** 认领时的时钟（测试时钟可注入） */ now: number; /** 超时或停机时中止 */ signal: AbortSignal };
/**
 * nextRunAt = null：任务做完了，删掉这一行（一次性任务）；payload 给了就覆盖。
 * expectPayload：处理函数自己把 payload 写成了这一份（条件写进度的任务）；写回时只在 payload 还是它时才按 nextRunAt 推迟，
 * 期间被 ensureJob 改过（又有人要求做一次）就放回空闲、马上再跑（不让新请求被这次的「下次再跑」推迟）。
 */
export type JobResult = { nextRunAt: number | null; payload?: unknown; expectPayload?: string };
export type JobKind = {
  /** ctx 是这个工作空间的系统身份（system: true）；要用某个人的身份时处理函数自己 authorize */
  handler(ctx: Context, job: JobRow, o: JobRunInfo): Promise<JobResult>;
  timeoutMs: number;
  /**
   * 一次性任务（返回 nextRunAt = null）跑的过程中被 ensureJob 改过 payload（又有人要求做一次，例如新的信标）：
   * 不删这一行，放回空闲、这么久之后再跑一次（缺省 1 秒）。payload 里带一个每次都变的序号就能用上这条规则。
   */
  rerunDelayMs?: number;
};

const kinds = new Map<string, JobKind>();
/** 登记一种任务（模块加载时调用）。同名再登记会覆盖（测试里换处理函数用） */
export function registerJobKind(kind: string, o: JobKind): void {
  if (kind.length > 32) throw new Error(`job kind too long: ${kind}`);
  kinds.set(kind, o);
}
export const jobKindRegistered = (kind: string): boolean => kinds.has(kind);

// ---------------------------------------------------------------- 时钟与参数

let clock: () => number = () => Date.now();
/** 测试时钟（不传恢复真实时钟） */
export function _setSchedulerClock(fn: (() => number) | undefined): void {
  clock = fn ?? (() => Date.now());
}
export const schedulerNow = (): number => clock();

/** 同时最多跑几个任务（每个实例；不含重计算任务） */
export const SCHEDULER_CONCURRENCY = Math.max(1, Number(process.env.SCHEDULER_CONCURRENCY) || 4);
const STALE_MS = Math.max(30_000, Number(process.env.SCHEDULER_STALE_MS) || 3 * 60_000);
/**
 * 重计算任务（种类 heavy，server/cluster/heavy.ts）：调用方在另一个节点上同步等结果，单独的名额（不占 SCHEDULER_CONCURRENCY、先于其他种类认领），
 * 心跳更勤、失联判定更短（短于调用方的等待上限 HEAVY_WAIT_MS，worker 挂了能在调用方放弃之前换一个 worker 重跑）
 */
export const HEAVY_KIND = "heavy";
export const HEAVY_CONCURRENCY = Math.max(1, Number(process.env.HEAVY_CONCURRENCY) || 2);
const HEAVY_STALE_MS = Math.max(5_000, Number(process.env.HEAVY_STALE_MS) || 30_000);
const HEAVY_HEARTBEAT_MS = Math.max(1_000, Math.floor(HEAVY_STALE_MS / 4));
const MAX_ATTEMPTS = 3;
/** 连续失败 3 次后推迟多久 */
export const SCHEDULER_GIVE_UP_DELAY_MS = 3_600_000;
/** 失败后多久再试（还没到 3 次时） */
const RETRY_DELAY_MS = 60_000;
/** 空闲时多久轮询一次（缺省 30 秒；多节点测试里调短，到点的任务马上被某个节点认领，不用等真实的 30 秒） */
const IDLE_POLL_MS = Math.max(200, Number(process.env.SCHEDULER_IDLE_POLL_MS) || 30_000);
const BUSY_POLL_MS = 1000;

const quote = (c: string) => getDataSource().driver.escape(c);
const errText = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 2000);
const systemCtx = (workspaceId: string): Context => ({ workspaceId, userId: "system", role: "owner", system: true });

// ---------------------------------------------------------------- 建 / 删任务

/**
 * 建任务（幂等：工作空间 + 种类 + 键唯一）。已经有了：空闲时 nextRunAt 取较早的那个（不会把到点的任务往后推）；给了 payload 就覆盖。
 * 可以在事务里调（INSERT … ON CONFLICT DO NOTHING，不靠捕获唯一键冲突）。
 */
export async function ensureJob(workspaceId: string, kind: string, key: string, nextRunAt: number, payload?: unknown): Promise<void> {
  await repo(ScheduledJobs)
    .createQueryBuilder()
    .insert()
    .values({ id: `job_${randomUUID().replaceAll("-", "")}`, workspaceId, kind, key, nextRunAt, status: "idle", instanceId: null, heartbeatAt: null, attempts: 0, lastRunAt: null, lastError: null, payload: JSON.stringify(payload ?? {}) })
    .orIgnore()
    .execute();
  // 已经有了：空闲时取较早的时间（刚插入的这一行条件不成立，什么也不改）
  await repo(ScheduledJobs)
    .createQueryBuilder()
    .update()
    .set({ nextRunAt })
    .where(`${quote("workspaceId")} = :ws AND ${quote("kind")} = :kind AND ${quote("key")} = :key AND ${quote("status")} = :idle AND ${quote("nextRunAt")} > :t`, { ws: workspaceId, kind, key, idle: "idle", t: nextRunAt })
    .execute();
  if (payload !== undefined) await repo(ScheduledJobs).update({ workspaceId, kind, key }, { payload: JSON.stringify(payload) });
  if (nextRunAt <= clock()) kick();
}

/** 删任务（在跑的那次跑完后写回会落空，不会复活） */
export async function removeJob(workspaceId: string, kind: string, key: string): Promise<void> {
  await repo(ScheduledJobs).delete({ workspaceId, kind, key });
}

/** 读一个任务（界面 / 测试用） */
export async function getJob(workspaceId: string, kind: string, key: string): Promise<JobRow | null> {
  return repo(ScheduledJobs).findOne({ where: { workspaceId, kind, key } });
}

// ---------------------------------------------------------------- 认领与执行

let active = 0;
let heavyActive = 0;
const inflight = new Set<Promise<void>>();
const controllers = new Set<AbortController>();
let timer: ReturnType<typeof setTimeout> | undefined;
let started = false;
let ticking = false;

function kick(): void {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void loop(), 0);
}

/** 叫醒一次定时任务循环（事务提交后补一次：事务里排的任务，pg 下提交前看不到） */
export const kickScheduler = (): void => kick();

/** 启动定时任务（服务启动后调用一次）；返回停止函数：停止认领新的（在途的照常跑完，见 schedulerSettled） */
export function startScheduler(): () => void {
  started = true;
  kick();
  return () => {
    started = false;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
}

async function loop(): Promise<void> {
  timer = undefined;
  if (ticking) {
    if (started) timer = setTimeout(() => void loop(), 200);
    return;
  }
  ticking = true;
  try {
    await tickOnce(clock(), INSTANCE_ID);
  } catch (e) {
    log.warn("定时任务出错", { err: e });
  } finally {
    ticking = false;
  }
  if (started && !timer) timer = setTimeout(() => void loop(), active || heavyActive ? BUSY_POLL_MS : IDLE_POLL_MS);
}

/** 一轮：清旧额度计数、回收心跳过期的、认领到点的（不等它们跑完；返回启动的任务） */
async function tickOnce(t: number, instanceId: string): Promise<Promise<void>[]> {
  await repo(ScheduledJobs).delete({ status: "counter", nextRunAt: LessThan(t) });
  // 重计算任务失联判定更短：放回去让别的 worker 马上重跑（次数照常计）
  await repo(ScheduledJobs).update({ kind: HEAVY_KIND, status: "running", heartbeatAt: LessThan(t - HEAVY_STALE_MS), attempts: LessThan(MAX_ATTEMPTS) }, { status: "idle", instanceId: null, heartbeatAt: null });
  const stale = t - STALE_MS;
  // 心跳过期：还有次数的放回；次数用完的记错、推迟 1 小时、归零
  await repo(ScheduledJobs).update({ status: "running", heartbeatAt: LessThan(stale), attempts: LessThan(MAX_ATTEMPTS) }, { status: "idle", instanceId: null, heartbeatAt: null });
  await repo(ScheduledJobs).update(
    { status: "running", heartbeatAt: LessThan(stale) },
    { status: "idle", instanceId: null, heartbeatAt: null, attempts: 0, lastError: "多次中断，推迟 1 小时再试", nextRunAt: t + SCHEDULER_GIVE_UP_DELAY_MS },
  );
  const started: Promise<void>[] = [];
  if (isDraining() || !kinds.size) return started;
  // 先认领重计算任务（单独名额），再认领其他种类
  const pools = [
    { heavy: true, room: () => HEAVY_CONCURRENCY - heavyActive },
    { heavy: false, room: () => SCHEDULER_CONCURRENCY - active },
  ];
  for (const pool of pools) {
    if (pool.room() <= 0 || isDraining()) continue;
    const names = [...kinds.keys()].filter((k) => (k === HEAVY_KIND) === pool.heavy);
    if (!names.length) continue;
    const candidates = await repo(ScheduledJobs)
      .createQueryBuilder("j")
      .select(["j.id", "j.kind"])
      .where("j.status = :st", { st: "idle" })
      .andWhere("j.nextRunAt <= :t", { t })
      .andWhere("j.kind IN (:...kinds)", { kinds: names })
      .orderBy("j.nextRunAt", "ASC")
      .limit((pool.heavy ? HEAVY_CONCURRENCY : SCHEDULER_CONCURRENCY) * 4)
      .getMany();
    for (const c of candidates) {
      if (pool.room() <= 0 || isDraining()) break;
      const claimed = await repo(ScheduledJobs)
        .createQueryBuilder()
        .update()
        .set({ status: "running", instanceId, heartbeatAt: t, attempts: () => `${quote("attempts")} + 1` })
        .where(`id = :id AND ${quote("status")} = :idle AND ${quote("nextRunAt")} <= :t`, { id: c.id, idle: "idle", t })
        .execute();
      if (!claimed.affected) continue;
      if (pool.heavy) heavyActive++;
      else active++;
      const p: Promise<void> = runJob(c.id, t, instanceId)
        .catch((e) => log.warn("定时任务收尾出错", { err: e }))
        .finally(() => {
          if (pool.heavy) heavyActive--;
          else active--;
          inflight.delete(p);
          kick();
        });
      inflight.add(p);
      started.push(p);
    }
  }
  return started;
}

async function runJob(id: string, t: number, instanceId: string): Promise<void> {
  const job = await repo(ScheduledJobs).findOne({ where: { id } });
  if (!job) return;
  const kind = kinds.get(job.kind);
  const mine = { id, status: "running", instanceId };
  if (!kind) {
    // 认领时登记过、现在没了（测试里换注册表）：放回去
    await repo(ScheduledJobs).update(mine, { status: "idle", instanceId: null, heartbeatAt: null });
    return;
  }
  const ac = new AbortController();
  controllers.add(ac);
  const hb = setInterval(() => void repo(ScheduledJobs).update(mine, { heartbeatAt: clock() }).catch(() => undefined), job.kind === HEAVY_KIND ? HEAVY_HEARTBEAT_MS : Math.max(5000, STALE_MS / 4));
  let to: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      to = setTimeout(() => {
        const e = new Error(`定时任务超时（${kind.timeoutMs}ms）`);
        // 先判超时再中止：处理函数收到中止后可能马上正常返回，不能让它抢在前面算成功
        reject(e);
        ac.abort(e);
      }, kind.timeoutMs);
    });
    const r = await Promise.race([kind.handler(systemCtx(job.workspaceId), job, { now: t, signal: ac.signal }), timeout]);
    if (r.nextRunAt === null) {
      // 条件删除：跑的过程中 payload 被 ensureJob 改过（又有人要求做一次）就不删，放回空闲稍后再跑（不丢跑的过程中来的请求）
      const gone = await repo(ScheduledJobs).delete({ ...mine, payload: job.payload });
      if (gone.affected) return;
      await repo(ScheduledJobs).update(mine, { status: "idle", instanceId: null, heartbeatAt: null, attempts: 0, lastRunAt: t, lastError: null, nextRunAt: Math.max(clock(), t) + (kind.rerunDelayMs ?? 1000) });
      return;
    }
    const back = {
      status: "idle",
      instanceId: null,
      heartbeatAt: null,
      attempts: 0,
      lastRunAt: t,
      lastError: null,
      nextRunAt: Math.max(r.nextRunAt, t + 1),
      ...(r.payload !== undefined ? { payload: JSON.stringify(r.payload) } : {}),
    };
    if (r.expectPayload !== undefined) {
      const kept = await repo(ScheduledJobs).update({ ...mine, payload: r.expectPayload }, back);
      if (kept.affected) return;
      const { payload: _dropped, ...rest } = back as typeof back & { payload?: string };
      await repo(ScheduledJobs).update(mine, { ...rest, nextRunAt: Math.max(clock(), t) + (kind.rerunDelayMs ?? 1000) });
      return;
    }
    await repo(ScheduledJobs).update(mine, back);
  } catch (e) {
    // job 是认领之后读的：attempts 已经算上了这一次
    const giveUp = job.attempts >= MAX_ATTEMPTS;
    log.warn("定时任务失败", { kind: job.kind, key: job.key, attempts: job.attempts, err: e });
    await repo(ScheduledJobs).update(mine, {
      status: "idle",
      instanceId: null,
      heartbeatAt: null,
      lastError: errText(e),
      ...(giveUp ? { attempts: 0, nextRunAt: t + SCHEDULER_GIVE_UP_DELAY_MS } : { nextRunAt: t + RETRY_DELAY_MS }),
    });
  } finally {
    clearInterval(hb);
    clearTimeout(to);
    controllers.delete(ac);
  }
}

/**
 * 停机：等在途任务跑完，最多 timeoutMs；超时就中止它们，并把本实例还占着的认领放回（别的实例马上能接手，不用等心跳过期）。
 * 关库之前调用（server/index.ts 的停机顺序里，运行结束钩子旁边）。
 */
export async function schedulerSettled(timeoutMs = 5000): Promise<void> {
  const all = Promise.all([...inflight]).then(() => undefined);
  let to: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([all.then(() => true), new Promise<boolean>((r) => (to = setTimeout(() => r(false), timeoutMs)))]);
  clearTimeout(to);
  if (done) return;
  for (const ac of controllers) ac.abort(new Error("服务停机"));
  await repo(ScheduledJobs)
    .createQueryBuilder()
    .update()
    .set({ status: "idle", instanceId: null, heartbeatAt: null, attempts: () => `${quote("attempts")} - 1` })
    .where(`${quote("status")} = :st AND ${quote("instanceId")} = :me AND ${quote("attempts")} > 0`, { st: "running", me: INSTANCE_ID })
    .execute()
    .catch(() => undefined);
}

/**
 * 测试用：跑一轮并等这一轮认领的任务跑完。instanceId 模拟别的实例（两个「实例」并发 tick）。返回认领了几个。
 */
export async function _tickSchedulerOnce(now?: number, o: { instanceId?: string } = {}): Promise<number> {
  const ps = await tickOnce(now ?? clock(), o.instanceId ?? INSTANCE_ID);
  await Promise.all(ps);
  return ps.length;
}

// ---------------------------------------------------------------- 每日额度

const DAY_MS = 86_400_000;
/** 额度的「一天」：给了时区按那个时区的本地日（自动化按自己的时区计，稳定性审查 M11），否则按 UTC 日 */
const dayOf = (t: number, tz?: string) => {
  if (tz && tz !== "UTC") {
    try {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
    } catch {
      /* 时区不认识：按 UTC */
    }
  }
  return new Date(t).toISOString().slice(0, 10);
};
const quotaId = (workspaceId: string, key: string) => `jq_${createHash("sha256").update(`${workspaceId}|${key}`).digest("hex").slice(0, 48)}`;

/**
 * 用掉一次今天（UTC 日；给了 tz 按那个时区的本地日）的额度：没超过 limit 返回 true 并加一，超过返回 false。name 例：`rule_checks`、`rule_agent`、`rule_agent:<ruleId>`。
 * 计数行两天后清掉。多实例安全（条件更新）。
 */
export async function consumeDailyQuota(workspaceId: string, name: string, limit: number, now = clock(), tz?: string): Promise<boolean> {
  if (limit <= 0) return false;
  const key = `${name}@${dayOf(now, tz)}`.slice(0, 120);
  const id = quotaId(workspaceId, key);
  await repo(ScheduledJobs)
    .createQueryBuilder()
    .insert()
    .values({ id, workspaceId, kind: "quota", key, nextRunAt: Math.floor(now / DAY_MS) * DAY_MS + 2 * DAY_MS, status: "counter", instanceId: null, heartbeatAt: null, attempts: 0, lastRunAt: null, lastError: null, payload: "{}" })
    .orIgnore()
    .execute();
  const r = await repo(ScheduledJobs)
    .createQueryBuilder()
    .update()
    .set({ attempts: () => `${quote("attempts")} + 1` })
    .where(`id = :id AND ${quote("attempts")} < :limit`, { id, limit })
    .execute();
  return !!r.affected;
}

/** 退回一次今天的额度（占了额度但没真正用上时） */
export async function releaseDailyQuota(workspaceId: string, name: string, now = clock(), tz?: string): Promise<void> {
  const id = quotaId(workspaceId, `${name}@${dayOf(now, tz)}`.slice(0, 120));
  await repo(ScheduledJobs)
    .createQueryBuilder()
    .update()
    .set({ attempts: () => `${quote("attempts")} - 1` })
    .where(`id = :id AND ${quote("attempts")} > 0`, { id })
    .execute();
}

/** 今天已经用了几次 */
export async function dailyQuotaUsed(workspaceId: string, name: string, now = clock(), tz?: string): Promise<number> {
  const r = await repo(ScheduledJobs).findOne({ where: { id: quotaId(workspaceId, `${name}@${dayOf(now, tz)}`.slice(0, 120)) }, select: { id: true, attempts: true } });
  return r?.attempts ?? 0;
}
