/** 编辑器左栏的分区（spec §9.2）：顶部锚点点击滚动到分区，滚动时锚点跟随高亮。 */
export const SECTIONS = [
  { id: "basic", label: "基本信息" },
  { id: "prompt", label: "指令" },
  { id: "capabilities", label: "能力" },
  { id: "subagents", label: "子 Agent" },
  { id: "approvals", label: "审批" },
  { id: "memory", label: "记忆与资产" },
  { id: "runtime", label: "模型与运行" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

export const sectionLabel = (id: SectionId): string => SECTIONS.find((s) => s.id === id)!.label;
export const sectionDomId = (id: SectionId): string => `agent-section-${id}`;
/** 字段在页面上的 DOM id：点「保存」时滚动并聚焦到第一个出错的字段。starters.2 → agent-field-starters-2 */
export const fieldDomId = (field: string): string => `agent-field-${field.replace(/\./g, "-")}`;

/** 当前高亮的锚点：顶部已滚过视口上沿（留 offset 余量）的最后一个分区；滚到底时取最后一个。 */
export function activeSection(tops: { id: SectionId; top: number }[], scrollTop: number, atBottom: boolean, offset = 24): SectionId | null {
  if (!tops.length) return null;
  if (atBottom) return tops[tops.length - 1].id;
  let current = tops[0].id;
  for (const t of tops) if (t.top <= scrollTop + offset) current = t.id;
  return current;
}
