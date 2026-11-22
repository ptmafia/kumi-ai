// 重计算任务化（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13「服务拆分评估」）：落地页编译、图片转换等吃 CPU 的活由 worker 角色做。
//   - 本节点有 worker 角色（默认 all 就是）：调用方直接在本进程算，和原来一模一样，没有任何额外开销；
//   - 没有（web / public 节点）：写一条任务（沿用通用定时任务表 scheduled_jobs 的认领 / 心跳 / 中断重试，种类 heavy），
//     经跨节点失效通道叫醒 worker 节点的定时任务循环；worker 算完把结果写回这一行并通知，调用方轮询这一行（收到通知立即再看），拿到后删掉。
//   - 入参 / 结果是 JSON；超过 64 KB 的转存对象存储（server/blobs/payload.ts，与事件载荷同一套）。字节类的（图片）调用方先自己存进对象存储、只传 sha。
//   - 种类在下面的 KINDS 里登记。导入网页的解析是可离开再回来的长任务，单独用定时任务种类 lp_import（server/landing-pages/import.ts），同样只在 worker 节点上跑。
// 调用方等待上限 HEAVY_WAIT_MS（缺省 120 秒）：worker 都不在时报错，不无限挂着。
import { randomUUID } from "node:crypto";
import { log } from "../log";
import { hasRole } from "./roles.ts";
import { invalidate, onInvalidate } from "./invalidate.ts";

type HeavyFn = (workspaceId: string, input: any) => Promise<unknown>;

/** 登记的重计算种类：入参 / 结果都是可 JSON 化的值 */
const KINDS: Record<string, HeavyFn> = {
  lp_compile: async (_ws, i) => (await import("../landing-pages/compile.ts")).compileWire(i),
  image_webp: async (ws, i) => (await import("../images/convert.ts")).toWebpWire(ws, i),
  image_icon: async (ws, i) => (await import("../images/convert.ts")).iconsWire(ws, i),
  font_subset: async (ws, i) => (await import("../fonts/subset.ts")).subsetWire(ws, i),
  // 落地页顶层区块的坐标（Chromium，只在 worker 镜像里有；server/landing-pages/block-measure.ts）
  lp_block_measure: async (ws, i) => (await import("../landing-pages/blocks.ts")).measureVersionWire(ws, i),
};
export type HeavyKind = keyof typeof KINDS;

const JOB_KIND = "heavy";
/** 结果在行里留多久（调用方没来取，例如它所在的节点挂了）：到点再被认领时删掉 */
const RESULT_TTL_MS = 3_600_000;
const POLL_MS = 250;
const waitMs = () => {
  const v = Number(process.env.HEAVY_WAIT_MS);
  return Number.isFinite(v) && v > 0 ? v : 120_000;
};

/** 重计算在本节点做（有 worker 角色） */
export const heavyHere = (): boolean => hasRole("worker");

type Payload = { k: string; in: string; done?: boolean; out?: string; err?: string };

/** 叫醒等结果的调用方（本节点的与别的节点的） */
const waiters = new Map<string, () => void>();
onInvalidate("heavy-done", (key) => {
  if (key === null) for (const w of waiters.values()) w();
  else waiters.get(key)?.();
});
// 有新任务：worker 节点马上跑一轮定时任务（不等 30 秒的空闲轮询）
onInvalidate("heavy", () => {
  if (!heavyHere()) return;
  void import("../engine/scheduler.ts").then((m) => m.kickScheduler());
});

/**
 * 在 worker 上算 kind(input)。本节点就是 worker 时直接算；否则排任务等结果。
 * 调用方一般先判断 heavyHere()，在本节点时直接调原函数（不经 JSON）；这里也能直接调，结果相同。
 */
export async function runHeavy<O>(kind: HeavyKind, workspaceId: string, input: unknown): Promise<O> {
  if (heavyHere()) return (await KINDS[kind]!(workspaceId, input)) as O;
  const { ensureJob, getJob, removeJob, schedulerNow } = await import("../engine/scheduler.ts");
  const { offloadPayload, inflatePayload } = await import("../blobs/payload.ts");
  const key = randomUUID();
  const payload: Payload = { k: kind, in: await offloadPayload(workspaceId, JSON.stringify(input ?? null)) };
  await ensureJob(workspaceId, JOB_KIND, key, schedulerNow(), payload);
  void invalidate("heavy", key);
  const deadline = Date.now() + waitMs();
  try {
    for (;;) {
      const row = await getJob(workspaceId, JOB_KIND, key);
      let p: Payload | null = null;
      try {
        p = row ? (JSON.parse(row.payload) as Payload) : null;
      } catch {
        /* 坏数据按没有 */
      }
      if (p?.done) {
        if (p.err !== undefined) throw new Error(p.err);
        return JSON.parse(await inflatePayload(workspaceId, p.out ?? "null")) as O;
      }
      if (!row) throw new Error(`重计算任务不见了（${kind}）`);
      if (Date.now() > deadline) throw new Error(`重计算任务等了 ${Math.round(waitMs() / 1000)} 秒还没有结果（${kind}）：检查 worker 节点是否在运行`);
      await new Promise<void>((resolve) => {
        const t = setTimeout(done, POLL_MS);
        function done() {
          clearTimeout(t);
          waiters.delete(key);
          resolve();
        }
        waiters.set(key, done);
      });
    }
  } finally {
    waiters.delete(key);
    await removeJob(workspaceId, JOB_KIND, key).catch(() => undefined);
  }
}

/** 登记定时任务种类 heavy（server/index.ts 启动时调用；只有跑定时任务循环的 worker 节点会认领） */
export async function registerHeavyJob(): Promise<void> {
  const { registerJobKind } = await import("../engine/scheduler.ts");
  const { repo } = await import("../db/data-source.ts");
  const { ScheduledJobs } = await import("../db/entities.ts");
  const { offloadPayload, inflatePayload } = await import("../blobs/payload.ts");
  registerJobKind(JOB_KIND, {
    timeoutMs: 5 * 60_000,
    async handler(ctx, job, o) {
      let p: Payload;
      try {
        p = JSON.parse(job.payload) as Payload;
      } catch {
        return { nextRunAt: null };
      }
      // 结果没人取（调用方节点挂了）：到点删掉
      if (p.done) return { nextRunAt: null };
      const fn = KINDS[p.k];
      const started = Date.now();
      let result: Payload;
      try {
        if (!fn) throw new Error(`不认识的重计算种类：${p.k}`);
        const out = await fn(ctx.workspaceId, JSON.parse(await inflatePayload(ctx.workspaceId, p.in)));
        result = { k: p.k, in: "", done: true, out: await offloadPayload(ctx.workspaceId, JSON.stringify(out ?? null)) };
      } catch (e) {
        result = { k: p.k, in: "", done: true, err: e instanceof Error ? e.message : String(e) };
      }
      log.info("重计算任务完成", { kind: p.k, ms: Date.now() - started, ok: result.err === undefined });
      // 结果先写进行里再通知（调用方被叫醒时一定读得到）；定时任务收尾会再按同样内容写一次
      const text = JSON.stringify(result);
      await repo(ScheduledJobs).update({ id: job.id }, { payload: text });
      void invalidate("heavy-done", job.key);
      return { nextRunAt: o.now + RESULT_TTL_MS, payload: result };
    },
  });
}
