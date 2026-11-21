/**
 * 新建页 → 编辑器：这份企划刚开了搭建会话、第一句还在 outbox 里等 AI 面板发出（只在内存）。
 * 窄屏 AI 面板收在抽屉里时，编辑器据此一进来就打开抽屉，人能看到 AI 在调研、在问什么。
 * 一分钟内有效、读了不删：编辑器挂载期间可能重新挂一次（工作空间数据刷新换 key），第二次也要认得出。
 */
const pending = new Map<string, number>();
const TTL_MS = 60_000;
export const markKickoff = (planId: string) => void pending.set(planId, Date.now());
export function takeKickoff(planId: string, now = Date.now()): boolean {
  const at = pending.get(planId);
  if (at === undefined) return false;
  if (now - at > TTL_MS) {
    pending.delete(planId);
    return false;
  }
  return true;
}
