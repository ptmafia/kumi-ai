// 实例标识（spec §4 Phase 10）：多实例部署下，每个 Studio 进程有一个 INSTANCE_ID，写进它驱动的 runs 行，
// 并定期刷新 heartbeatAt。启动收尾（server/studio/recovery.ts）据此只处理"自己上次没跑完的"与
// "别的实例已经死掉的"运行——活着的实例正在驱动的运行不能被误判为 interrupted。
import { hostname } from "node:os";
import { randomBytes } from "node:crypto";
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Runs } from "../db/entities.ts";
import { now } from "../store";

/** 可用 INSTANCE_ID 显式指定（容器编排里通常是 pod 名）；缺省用 主机名-pid-随机 */
export const INSTANCE_ID: string = process.env.INSTANCE_ID || `${hostname()}-${process.pid}-${randomBytes(3).toString("hex")}`;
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

let timer: ReturnType<typeof setInterval> | undefined;
/** 进程级心跳计时器（server/index.ts 启动后调用一次）。unref：不阻止进程退出。 */
export function startInstanceHeartbeat(): () => void {
  if (!timer) {
    timer = setInterval(() => void heartbeatOnce(), HEARTBEAT_MS);
    timer.unref();
  }
  return () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
}
