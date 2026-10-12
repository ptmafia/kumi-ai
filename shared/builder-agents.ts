/**
 * 内置构建助手（应用构建助手、集成构建助手、本体构建助手）的 Agent id：每个工作空间一个，第一次用时建，id 记在工作空间设置里
 * （appBuilder / integrationBuilder / ontologyBuilder 的 agentId）。
 *
 * 它们有自己的入口，不当普通 Agent：首页默认与推荐、@ 点名、质量概览、起草 Agent 的能力目录、子 Agent 勾选、「绑定到 Agent」、
 * 「让 Agent 用它」等都按这一份名单排除（以前每处各写一遍 [appBuilder, integrationBuilder]，加第三个助手时容易漏）。
 * 前后端共用、纯函数。
 */

/** 记着构建助手 id 的工作空间设置键（顺序：应用、集成、本体） */
export const BUILDER_SETTING_KEYS = ["appBuilder", "integrationBuilder", "ontologyBuilder"] as const;
export type BuilderSettingKey = (typeof BUILDER_SETTING_KEYS)[number];

export type BuilderSettings = Partial<Record<BuilderSettingKey, { agentId?: unknown } | undefined>>;

/** 工作空间设置（对象或 JSON 文本）里记着的构建助手 id；设置坏了当作没有 */
export function builderAgentIdsOf(settings: BuilderSettings | string | null | undefined): string[] {
  let s: unknown = settings;
  if (typeof settings === "string") {
    try {
      s = JSON.parse(settings || "{}");
    } catch {
      return [];
    }
  }
  if (!s || typeof s !== "object") return [];
  const out: string[] = [];
  for (const k of BUILDER_SETTING_KEYS) {
    const id = (s as BuilderSettings)[k]?.agentId;
    if (typeof id === "string" && id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * 不当普通 Agent 列出的 Agent（单一主助手计划 S1-1）：构建助手 + 主助手 Kumi（工作空间设置 assistant.agentId）。
 * Agent 列表、@ 点名的 Agent 组、子 Agent 勾选、起草的能力目录、「绑定到 Agent」的选项都按它排除。
 * 构建助手部分在 S2-6 删除；判断「是不是构建助手」（计量来源、改进建议）仍用 builderAgentIdsOf。
 */
export function hiddenAgentIdsOf(settings: (BuilderSettings & { assistant?: { agentId?: unknown } | null }) | string | null | undefined): string[] {
  let s: unknown = settings;
  if (typeof settings === "string") {
    try {
      s = JSON.parse(settings || "{}");
    } catch {
      return [];
    }
  }
  const out = builderAgentIdsOf(s as BuilderSettings);
  const kumi = s && typeof s === "object" ? (s as { assistant?: { agentId?: unknown } | null }).assistant?.agentId : undefined;
  if (typeof kumi === "string" && kumi && !out.includes(kumi)) out.push(kumi);
  return out;
}
