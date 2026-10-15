import type { Resource } from "../../shared/types";
import { locale, t } from "@/lib/i18n";

/**
 * 哪些 Agent 用到了这个资源（spec §10.2、§12.2 的"N 个 Agent 使用"）。规则与服务端删除时的引用检查一致
 * （server/assets/api.ts 的 assertUnreferenced：providerId、skillIds、toolIds、mcpIds、integrationIds），不看 subAgentIds（基线 §8 第 1 条），不看 Kumi 行。
 * 数据来自 bootstrap，可能过期；删除时服务端还会再查一次。
 */
export function agentsUsing(target: Pick<Resource, "id" | "kind">, resources: Resource[]): Resource[] {
  const key =
    target.kind === "skill" ? "skillIds" : target.kind === "tool" ? "toolIds" : target.kind === "mcp" ? "mcpIds" : target.kind === "integration" ? "integrationIds" : null;
  return resources.filter((r) => {
    // Kumi 不算（稳定性反馈 I8，与服务端同一口径）：它用哪条连接按「Kumi 助手」设置现算，模型连接页单独写「Kumi 默认使用」
    if (r.kind !== "agent" || (r.data as { system?: unknown } | undefined)?.system === "kumi") return false;
    if (target.kind === "provider") return r.data?.providerId === target.id;
    return key ? ((r.data?.[key] as string[] | undefined) ?? []).includes(target.id) : false;
  });
}

export const usageText = (count: number): string => (count === 1 ? t("1 个 Agent 使用") : count > 0 ? t("{n} 个 Agent 使用", { n: count }) : t("未使用"));

/**
 * 模型连接的「谁在用」（UX 审查 #29）：Kumi 用的那条写「Kumi 默认使用」，同时有专用 Agent 用时写「Kumi 和 N 个 Agent 使用」；
 * 其余照旧（Kumi 的系统 Agent 行不算进 Agent 数）。kumiUses：Kumi 现在用的就是这条（「Kumi 助手」里选的，没选时工作空间默认）。
 */
export function providerUsageText(target: Pick<Resource, "id" | "kind">, resources: Resource[], kumiUses: boolean): string {
  const n = agentsUsing(target, resources).length;
  if (!kumiUses) return usageText(n);
  return n ? t("Kumi 和 {n} 个 Agent 使用", { n }) : t("Kumi 默认使用");
}

/** 删除确认框里的禁用原因；没被使用时返回 null。 */
export function inUseReason(agents: Pick<Resource, "name">[]): string | null {
  if (!agents.length) return null;
  // 名字的引号随语言：英文用 "A", "B"，中日文用「A」「B」
  const names = locale() === "en" ? agents.map((a) => `"${a.name}"`).join(", ") : agents.map((a) => `「${a.name}」`).join("");
  return t("{names}还在使用它。先在这些 Agent 的配置里解除绑定，再回来删除。", { names });
}
