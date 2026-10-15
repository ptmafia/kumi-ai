// 沙箱的分钟计量（计划 B6；设计 1.3「1 积分 / 分钟（容器醒着的分钟，向上取整）」、4.2 第 3 条）。
//
// 执行服务只有平台托管一种（sandbox/cloudflare-executor 桥接 Worker），所有沙箱句柄都登记在这里。server/engine/sandbox.ts 打开句柄后
// 交给 track()，拿回一个代理：句柄上的每次调用都算一次操作，close() 时记最后一段。
//
// 醒着怎么算（对齐执行服务：sandbox/cloudflare-executor 的容器无操作 10 分钟休眠）：
//   - 从打开起算；最后一次操作后 SANDBOX_METER_IDLE_MS 还没有新操作就算睡了，不再计；之后再有操作从那一刻续算；
//   - 命令在跑（调用还没返回）时一直算醒着，长命令不因空闲上限少记；
//   - close / 删除会话 / 停机时记到当下；关闭后容器在执行服务那边再挂的那段（最多 10 分钟）不记，由平台承担。
// 什么时候记：每 SANDBOX_METER_INTERVAL_MS 一笔（进程内一个定时器扫一遍），关闭时一笔；进程崩溃最多丢一个间隔。
//
// 不足 1 分钟按 1 分钟 + 多实例不重复：按自然分钟（时间戳 / 60 秒）认领。醒着的区间 [from, to) 覆盖到的每个自然分钟在
// idempotency 表里插一行（workspaceId + `sandbox-meter:<沙箱 key>:<分钟序号>`，主键冲突 = 别的句柄 / 实例已经记过），
// 插进去几行就记几分钟。同一沙箱被几个句柄、几个实例同时开着时，同一分钟只记一次。这些行 runId 为空，
// 由保留期清理（server/engine/retention.ts「幂等空占位」）一小时后删掉——认领只发生在刚过去的几分钟里，用不着更久。
//
// 记在谁名下：运行的沙箱记运行的发起者（与模型用量同一个人，runMeterFor 的 userId），没有运行信息时记打开沙箱的人；预览记打开预览的人。
import { SANDBOX_METER_INTERVAL_MS } from "../../shared/billing/types.ts";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { Idempotency } from "../db/entities.ts";
import { log } from "../log.ts";
import { meterSandboxMinutes } from "./meter.ts";

/** 没有操作多久算睡着（与 sandbox/cloudflare-executor/src/container.js 的 INACTIVITY_MS 一致；改了两边一起改） */
export const SANDBOX_METER_IDLE_MS = 10 * 60_000;
const MINUTE = 60_000;
/** idempotency 表里认领行的键前缀 */
const CLAIM_PREFIX = "sandbox-meter:";

export type SandboxMeterTarget = {
  workspaceId: string;
  /** 沙箱在执行服务里的 key 去掉 workspaceId 前缀的部分（会话 id，或 preview-<资产 id>）：多个句柄按它合并 */
  key: string;
  /** 写进 usage_events.sourceRef */
  sessionId: string;
  runId?: string | null;
  /** 记在谁名下：记账时才取（运行的计量信息可能晚于沙箱登记） */
  userId: () => string;
};

type Reg = {
  t: SandboxMeterTarget;
  /** 已经算过（认领过）的时间点：之前的不再记 */
  billedUntil: number;
  lastActive: number;
  inflight: number;
  closed: boolean;
  /** 同一句柄的记账按顺序执行 */
  chain: Promise<void>;
};

export type SandboxMeter = {
  /** 登记一个平台托管沙箱句柄，返回代理（调用即操作；close() 记最后一段） */
  track<E extends object>(env: E, t: SandboxMeterTarget): E;
  /** 把醒着的句柄记到当下（定时器每 SANDBOX_METER_INTERVAL_MS 调一次） */
  flush(): Promise<void>;
  /** 删除会话时：结束这个沙箱所有句柄的计时 */
  closeKey(workspaceId: string, key: string): Promise<void>;
  /** 删除工作空间时：结束这个工作空间所有句柄的计时（server/workspace-delete.ts） */
  closeWorkspace(workspaceId: string): Promise<void>;
  /** 停机时：全部记到当下并结束 */
  closeAll(): Promise<void>;
  /** 等在途的记账写完（测试用） */
  idle(): Promise<void>;
};

export function createSandboxMeter(o: { clock?: () => number; idleMs?: number; intervalMs?: number } = {}): SandboxMeter {
  const clock = o.clock ?? (() => Date.now());
  const idleMs = o.idleMs ?? SANDBOX_METER_IDLE_MS;
  const intervalMs = o.intervalMs ?? SANDBOX_METER_INTERVAL_MS;
  /** 还没关闭的句柄（睡着的也在，再有操作要续算） */
  const regs = new Set<Reg>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const awakeEnd = (r: Reg, t: number) => (r.inflight > 0 ? t : Math.min(t, r.lastActive + idleMs));

  /** 把 [billedUntil, 醒着的终点) 排进这个句柄的记账队列 */
  function settle(r: Reg, t: number) {
    const end = awakeEnd(r, t);
    if (end <= r.billedUntil) return;
    const from = r.billedUntil;
    r.billedUntil = end;
    r.chain = r.chain.then(() => bill(r, from, end, t)).catch((e) => log.warn("沙箱分钟记账失败", { workspaceId: r.t.workspaceId, key: r.t.key, err: e }));
  }

  /** 一次操作（开始或结束）：醒着时只推后空闲起点；睡着之后的这次操作先记完睡前那段，中间睡着的不记，从现在续算 */
  function touch(r: Reg) {
    if (r.closed) return;
    const t = clock();
    if (r.inflight === 0 && t > r.lastActive + idleMs) {
      settle(r, t);
      if (r.billedUntil < t) r.billedUntil = t;
    }
    r.lastActive = Math.max(r.lastActive, t);
  }

  async function close(r: Reg) {
    if (!r.closed) {
      settle(r, clock());
      r.closed = true;
      regs.delete(r);
    }
    await r.chain;
  }

  function ensureTimer() {
    if (timer) return;
    timer = setInterval(() => void meter.flush(), intervalMs);
    timer.unref?.();
  }

  const meter: SandboxMeter = {
    track<E extends object>(env: E, t: SandboxMeterTarget): E {
      const now = clock();
      const r: Reg = { t, billedUntil: now, lastActive: now, inflight: 0, closed: false, chain: Promise.resolve() };
      regs.add(r);
      ensureTimer();
      return new Proxy(env, {
        get(target, prop) {
          const v = Reflect.get(target, prop, target);
          if (typeof v !== "function" || prop === "constructor") return v;
          if (prop === "close")
            return async (...args: unknown[]) => {
              try {
                return await (v as (...a: unknown[]) => unknown).apply(target, args);
              } finally {
                await close(r);
              }
            };
          return (...args: unknown[]) => {
            touch(r);
            r.inflight++;
            const done = () => {
              touch(r);
              r.inflight--;
            };
            let out: unknown;
            try {
              out = (v as (...a: unknown[]) => unknown).apply(target, args);
            } catch (e) {
              done();
              throw e;
            }
            if (out && typeof (out as Promise<unknown>).then === "function") return (out as Promise<unknown>).finally(done);
            done();
            return out;
          };
        },
      });
    },
    async flush() {
      const t = clock();
      for (const r of regs) settle(r, t);
      await meter.idle();
    },
    async closeKey(workspaceId, key) {
      await Promise.all([...regs].filter((r) => r.t.workspaceId === workspaceId && r.t.key === key).map(close));
    },
    async closeWorkspace(workspaceId) {
      await Promise.all([...regs].filter((r) => r.t.workspaceId === workspaceId).map(close));
    },
    async closeAll() {
      await Promise.all([...regs].map(close));
      if (timer) clearInterval(timer);
      timer = undefined;
    },
    async idle() {
      await Promise.all([...regs].map((r) => r.chain));
    },
  };
  return meter;
}

/** 认领 [from, to) 覆盖到的自然分钟，返回这次新认领到的分钟数（别的句柄 / 实例已认领的不算） */
async function claimMinutes(t: SandboxMeterTarget, from: number, to: number): Promise<number> {
  const first = Math.floor(from / MINUTE);
  const last = Math.ceil(to / MINUTE) - 1;
  let claimed = 0;
  for (let m = first; m <= last; m++) {
    try {
      await repo(Idempotency).insert({ workspaceId: t.workspaceId, key: `${CLAIM_PREFIX}${t.key}:${m}`, runId: null, sessionId: null, createdAt: Date.now() });
      claimed++;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  return claimed;
}

async function bill(r: Reg, from: number, to: number, at: number): Promise<void> {
  const minutes = await claimMinutes(r.t, from, to);
  if (!minutes) return;
  const res = await meterSandboxMinutes({ workspaceId: r.t.workspaceId, userId: r.t.userId(), runId: r.t.runId ?? null, sessionId: r.t.sessionId, minutes, at });
  // 透支用光：在跑的跑完（设计 0.1-4），下一次打开平台托管沙箱时 canStart 会拦
  if (res.out) log.info("沙箱分钟扣到透支上限", { workspaceId: r.t.workspaceId, key: r.t.key });
}

// ---------------- 进程内的默认实例（server/engine/sandbox.ts 用） ----------------

let testClock: (() => number) | undefined;
/** 测试用：注入时钟（undefined 复原） */
export function _setSandboxMeterClockForTests(fn: (() => number) | undefined): void {
  testClock = fn;
}
export const sandboxMeter = createSandboxMeter({ clock: () => (testClock ? testClock() : Date.now()) });
/** 测试用：立刻把醒着的句柄记到当下（等同定时器到点） */
export const _flushSandboxMeterForTests = (): Promise<void> => sandboxMeter.flush();
