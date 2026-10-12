/**
 * 工作空间默认模型（走查 K-03）：新建 Agent、原应用搭建 Agent、原集成搭建 Agent都默认用它。
 * 所有者在「工作空间设置 → 模型连接」里设的那一条优先；没设（或那一条已被删）就用最早建的、有密钥的连接；都没有返回 null（演示模型）。
 * 前端（新建 Agent 的默认值、列表上的「默认」标签）与服务端（原搭建 Agent）共用这一个判断。
 */
export type ProviderLike = { id: string; hasSecret: boolean; createdAt: number };

export function pickDefaultProvider<T extends ProviderLike>(providers: T[], defaultProviderId: string | null | undefined): T | null {
  const chosen = defaultProviderId ? providers.find((p) => p.id === defaultProviderId) : undefined;
  if (chosen) return chosen;
  return [...providers].filter((p) => p.hasSecret).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0] ?? null;
}
