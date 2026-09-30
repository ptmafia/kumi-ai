// 实例标识（spec §4 Phase 10）：多实例部署下，每个 Studio 进程有一个 INSTANCE_ID，写进它驱动的 runs 行，
// 并定期刷新 heartbeatAt。启动收尾（server/studio/recovery.ts）据此只处理"自己上次没跑完的"与
// "别的实例已经死掉的"运行——活着的实例正在驱动的运行不能被误判为 interrupted。
//
// 终审 C2 两点：
//   1. 缺省 INSTANCE_ID 必须跨重启稳定，否则短于 INSTANCE_STALE_MS 的重启（dev --watch、崩溃拉起）会把
//      上一代进程的运行当成"别的活实例"永远不收尾——缺省值持久化在 DATA_DIR/.instance-id。
//   2. 活着的实例周期性回收心跳过期的运行（reclaimStaleRuns），不用等到下一次有实例启动。
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { In, LessThan, Not } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs } from "../db/entities.ts";
import { dataDir, now } from "../store";

/** 缺省实例 id：DATA_DIR/.instance-id 里的值，没有就生成一个并写下（主机名-随机），重启后不变。 */
export function resolveInstanceId(dir: string): string {
  const file = join(dir, ".instance-id");
  try {
    if (existsSync(file)) {
      const v = readFileSync(file, "utf8").trim();
      if (/^[A-Za-z0-9_.-]{4,120}$/.test(v)) return v;
    }
  } catch {
    /* 读失败就重新生成 */
  }
  const v = `${hostname().replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 40)}-${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, v, { mode: 0o600 });
  } catch (e) {
    console.warn("[instance] 写 .instance-id 失败，本进程用临时实例 id：" + (e instanceof Error ? e.message : String(e)));
  }
  return v;
}

/** 可用 INSTANCE_ID 显式指定（容器编排里通常是 pod 名 / StatefulSet 序号）；缺省持久化在 DATA_DIR */
export const INSTANCE_ID: string = process.env.INSTANCE_ID || resolveInstanceId(dataDir);
/** 心跳间隔 */
export const HEARTBEAT_MS = Math.max(1000, Number(process.env.HEARTBEAT_MS) || 15_000);
/** 心跳超过这么久没刷新，就认为驱动它的实例已经死了 */
export const INSTANCE_STALE_MS = Math.max(HEARTBEAT_MS * 2, Number(process.env.INSTANCE_STALE_MS) || 60_000);

export const RUNNING_STATUSES = ["running", "awaiting_approval"];

/** 刷新本实例所有在途运行的心跳。失败只记日志（下一次会再刷）。 */
export async function heartbeatOnce(): Promise<void> {
  try {
    await repo(Runs).update({ instanceId: INSTANCE_ID, status: In(RUNNING_STATUSES) }, { heartbeatAt: now() });
  } catch (e) {
    console.warn("[instance] 心跳写入失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

/**
 * 回收别的实例遗留的、心跳已过期的运行：落 interrupted、释放会话锁、审批过期、会话标 needsResume
 * （lane 上的陈旧操作由下一次发消息时懒收尾）。多个活实例同时回收也安全——落定用条件更新。
 */
export async function reclaimStaleRuns(): Promise<{ reclaimed: number }> {
  const staleBefore = now() - INSTANCE_STALE_MS;
  const rows = await repo(Runs).find({
    where: { status: In(RUNNING_STATUSES), instanceId: Not(INSTANCE_ID), heartbeatAt: LessThan(staleBefore) },
    select: { id: true, sessionId: true },
  });
  if (!rows.length) return { reclaimed: 0 };
  const { interruptRuns } = await import("./recovery");
  const n = await interruptRuns(rows.map((r) => r.id), [...new Set(rows.map((r) => r.sessionId))], "驱动该运行的实例已失联；外部动作不会自动重试，请核实执行记录。");
  if (n) console.warn(`[instance] 回收了 ${n} 个失联实例遗留的运行`);
  return { reclaimed: n };
}

let timer: ReturnType<typeof setInterval> | undefined;
/** 进程级心跳 + 回收计时器（server/index.ts 启动后调用一次）。unref：不阻止进程退出。 */
export function startInstanceHeartbeat(): () => void {
  if (!timer) {
    timer = setInterval(() => {
      void heartbeatOnce().then(() => reclaimStaleRuns().catch((e) => console.warn("[instance] 回收失联运行失败：" + (e instanceof Error ? e.message : String(e)))));
    }, HEARTBEAT_MS);
    timer.unref();
  }
  return () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
}
