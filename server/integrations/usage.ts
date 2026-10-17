// 系统集成最近一次成功取数（乔布斯评审 P2-9）：连接页卡片写「最近一次取数 11:29」，取代按 Agent 绑定数算的「未使用」。
// 根因：src/app/usage.ts 的 agentsUsing 只数绑定了这个集成的自建 Agent，而 Kumi 与本体取数直接用集成、从不绑定，
// 所以每天都在取数的集成被标「未使用」。这里在调用引擎（server/integrations/engine.ts callIntegration）成功返回时记一下时间。
// - 只记成功（平台 2xx）的调用；失败、超时不算取到数。
// - 同一个集成 60 秒内只写一次库（本体一次取数会按天分块连调几十次）；写库不阻塞调用、不进调用方的事务，失败只记日志。
// - 删除集成时连同这一行删（server/assets/hooks.ts）；删除工作空间按 workspaceId 一起删（server/workspace-delete.ts 按列处理）。
import { In } from "typeorm";
import { outsideTx, repo } from "../db/data-source.ts";
import { IntegrationUsage } from "../db/entities.ts";
import { log } from "../log.ts";

const WRITE_EVERY_MS = 60_000;
const MAX_TRACKED = 5000;
const written = new Map<string, number>();

/** 清掉已过写库间隔的去重条目；还超上限就整张清空 */
export function pruneIntegrationUsage(now = Date.now()): void {
  for (const [id, at] of written) if (now - at >= WRITE_EVERY_MS) written.delete(id);
  if (written.size >= MAX_TRACKED) written.clear();
}
/** 内存里在去重的条目数（测试用） */
export const integrationUsageTracked = () => written.size;
let pending: Promise<void> = Promise.resolve();

/** 记一次成功取数（不等写库完成） */
export function markIntegrationUsed(workspaceId: string, integrationId: string, at = Date.now()): void {
  const last = written.get(integrationId) ?? 0;
  if (at - last < WRITE_EVERY_MS) return;
  // 内存表有上限（安全复核 5）：超过就清掉已过写库间隔的条目（它们只是用来去重，清了最多多写一次库）
  if (written.size >= MAX_TRACKED) pruneIntegrationUsage(Date.now());
  written.set(integrationId, at);
  pending = pending.then(() =>
    outsideTx(() => repo(IntegrationUsage).upsert({ integrationId, workspaceId, lastUsedAt: at }, ["integrationId"])).then(
      () => undefined,
      (e) => {
        written.delete(integrationId);
        log.warn("记集成最近取数时间失败", { workspaceId, integrationId, err: e });
      },
    ),
  );
}

/** 等已排队的写库做完（测试用） */
export async function flushIntegrationUsage(): Promise<void> {
  await pending;
}

/** 这些集成最近一次成功取数的时间（没有记录的不在结果里） */
export async function integrationLastUsed(workspaceId: string, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await repo(IntegrationUsage).find({ where: { workspaceId, integrationId: In(ids.slice(i, i + 500)) } });
    for (const r of rows) out.set(r.integrationId, Number(r.lastUsedAt));
  }
  return out;
}

/** 删除集成时一起删 */
export async function forgetIntegrationUsage(workspaceId: string, integrationId: string): Promise<void> {
  written.delete(integrationId);
  await repo(IntegrationUsage).delete({ workspaceId, integrationId });
}
