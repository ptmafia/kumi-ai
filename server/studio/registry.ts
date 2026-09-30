// 会话级 AgentHarness 注册表（spec §4 Phase 2）。
//
// 之前的做法是每次运行 createHarness()、从不 close()：hooks 每次重挂、MCP 连接每次
// 重建、lane 状态是每个 harness 各自的内存快照（recovery.ts 里那一大段"收尾结束前建好
// 的 harness 会一直以为陈旧操作还在"的补丁，根源就在这里），steer/followUp/nextRun 也
// 只能在同一次运行内生效。
//
// 现在：一个会话在本进程里最多一个 harness，多次运行、多条 lane（子 Agent）共用；
// 引用计数归零后进入空闲计时，超时才 close；会话删除/归档立即 close；停机 close all。
// 注册表只管生命周期，不知道 harness 怎么构造——构造逻辑由调用方以 build() 传入
// （server/studio/wiring.ts）。
import { BACKGROUND_CONTEXT, type AgentHarness } from "@earendil-works/pi-agent-core";
import type { Context } from "../store";

export type ClosableConnection = { close(): Promise<void> | void };

export type HarnessBuild = {
  harness: AgentHarness;
  /** 工具/技能/MCP 绑定的摘要；变化时调用方 setTools 并更新这里。 */
  configHash: string;
  /** 随 harness 存活的 MCP 连接，close 时一并关闭。 */
  mcpConnections: ClosableConnection[];
};

export type HarnessEntry = HarnessBuild & {
  workspaceId: string;
  sessionId: string;
  refs: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  closing: boolean;
};

export const HARNESS_IDLE_MS = Number(process.env.HARNESS_IDLE_MS || 10 * 60_000);
let idleMs = HARNESS_IDLE_MS;
/** 仅测试用：缩短空闲淘汰时间；传 undefined 恢复默认。 */
export function _setIdleMsForTests(ms: number | undefined): void {
  idleMs = ms ?? HARNESS_IDLE_MS;
}

const entries = new Map<string, HarnessEntry>();
const building = new Map<string, Promise<HarnessEntry>>();

const keyOf = (workspaceId: string, sessionId: string) => `${workspaceId}\0${sessionId}`;

/** 仅测试用：当前缓存的实例数（不含正在构造中的）。 */
export function _registrySize(): number {
  return entries.size;
}

export function peekHarness(workspaceId: string, sessionId: string): HarnessEntry | undefined {
  return entries.get(keyOf(workspaceId, sessionId));
}

async function closeEntry(entry: HarnessEntry): Promise<void> {
  if (entry.closing) return;
  entry.closing = true;
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  const key = keyOf(entry.workspaceId, entry.sessionId);
  if (entries.get(key) === entry) entries.delete(key);
  try {
    await entry.harness.close(BACKGROUND_CONTEXT);
  } catch (e) {
    console.warn(
      `[registry] 关闭 harness 失败（session=${entry.sessionId}）：` +
        (e instanceof Error ? e.message : String(e)),
    );
  }
  for (const conn of entry.mcpConnections) {
    try {
      await conn.close();
    } catch (e) {
      console.warn(
        `[registry] 关闭 MCP 连接失败（session=${entry.sessionId}）：` +
          (e instanceof Error ? e.message : String(e)),
      );
    }
  }
}

function scheduleIdle(entry: HarnessEntry): void {
  if (entry.idleTimer) clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    entry.idleTimer = undefined;
    if (entry.refs === 0 && !entry.closing) void closeEntry(entry);
  }, idleMs);
  entry.idleTimer.unref?.();
}

/**
 * 取得（必要时构造）这个会话的 harness。返回的 release 必须在运行结束时调用一次；
 * 多次调用只生效一次。同一 key 的并发 acquire 共享同一个 build()。
 */
export async function acquireHarness(
  ctx: Pick<Context, "workspaceId">,
  sessionId: string,
  build: () => Promise<HarnessBuild>,
): Promise<{ entry: HarnessEntry; release: () => void }> {
  const key = keyOf(ctx.workspaceId, sessionId);
  let entry = entries.get(key);
  if (!entry || entry.closing) {
    let pending = building.get(key);
    if (!pending) {
      pending = build()
        .then((built) => {
          const created: HarnessEntry = {
            ...built,
            workspaceId: ctx.workspaceId,
            sessionId,
            refs: 0,
            closing: false,
          };
          entries.set(key, created);
          return created;
        })
        .finally(() => {
          building.delete(key);
        });
      building.set(key, pending);
    }
    entry = await pending;
  }
  entry.refs += 1;
  if (entry.idleTimer) {
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }
  let released = false;
  const target = entry;
  const release = () => {
    if (released) return;
    released = true;
    target.refs = Math.max(0, target.refs - 1);
    if (target.refs === 0 && !target.closing) scheduleIdle(target);
  };
  return { entry, release };
}

/** 会话删除 / 归档时调用：立刻关闭并移除。不存在则 no-op。 */
export async function closeSessionHarness(workspaceId: string, sessionId: string): Promise<void> {
  const key = keyOf(workspaceId, sessionId);
  const pending = building.get(key);
  if (pending) await pending.catch(() => undefined);
  const entry = entries.get(key);
  if (entry) await closeEntry(entry);
}

/** 停机时调用：关闭全部实例。 */
export async function closeAllHarnesses(): Promise<void> {
  await Promise.all([...building.values()].map((p) => p.catch(() => undefined)));
  await Promise.all([...entries.values()].map((e) => closeEntry(e)));
}
