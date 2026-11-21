import { t } from "@/lib/i18n";
import type { DraftKey } from "./model";

/**
 * 编辑器左栏的 4 个页签（docs/superpowers/specs/2026-10-09-agent-create-design.md §4）：基本 / 能力 / 高级 / 质量。
 * 每个设置在哪个页签（「高级」里再分三组）只由 FIELD_TAB 决定：保存校验没过时据此切到出错字段所在的页签、展开所在的组。
 */
const TABS = [
  { id: "basic", label: t("tab::基本") },
  { id: "capabilities", label: t("tab::能力") },
  { id: "advanced", label: t("tab::高级") },
  { id: "quality", label: t("tab::质量") },
] as const;
export type TabId = (typeof TABS)[number]["id"];
export const TAB_IDS: readonly TabId[] = TABS.map((x) => x.id);
export const tabLabel = (id: TabId): string => TABS.find((x) => x.id === id)!.label;

export type AdvancedGroup = "permissions" | "limits" | "templates";
export const ADVANCED_GROUPS: readonly AdvancedGroup[] = ["permissions", "limits", "templates"];

/** 每个表单字段所在的页签与（高级里的）分组。新增字段必须在这里登记（tests/agent-tabs.test.ts 遍历 DRAFT_KEYS 检查） */
export const FIELD_PLACE: Record<DraftKey, { tab: TabId; group?: AdvancedGroup }> = {
  name: { tab: "basic" },
  avatar: { tab: "basic" },
  color: { tab: "basic" },
  prompt: { tab: "basic" },
  description: { tab: "basic" },
  starters: { tab: "basic" },
  providerId: { tab: "basic" },
  skillIds: { tab: "capabilities" },
  toolIds: { tab: "capabilities" },
  mcpIds: { tab: "capabilities" },
  integrationIds: { tab: "capabilities" },
  ontology: { tab: "capabilities" },
  interactiveUi: { tab: "capabilities" },
  artifactEnabled: { tab: "capabilities" },
  memoryEnabled: { tab: "capabilities" },
  subAgentIds: { tab: "capabilities" },
  soloMode: { tab: "advanced", group: "permissions" },
  memoryWrite: { tab: "advanced", group: "permissions" },
  sandboxTools: { tab: "advanced", group: "permissions" },
  sandboxConfirm: { tab: "advanced", group: "permissions" },
  skillCreator: { tab: "advanced", group: "permissions" },
  appCreator: { tab: "advanced", group: "permissions" },
  integrationCreator: { tab: "advanced", group: "permissions" },
  mcpCreator: { tab: "advanced", group: "permissions" },
  agentCreator: { tab: "advanced", group: "permissions" },
  formEditor: { tab: "advanced", group: "permissions" },
  landingPageEditor: { tab: "advanced", group: "permissions" },
  planEditor: { tab: "advanced", group: "permissions" },
  ontologyCreator: { tab: "advanced", group: "permissions" },
  workspaceAssets: { tab: "advanced", group: "permissions" },
  tableWrite: { tab: "advanced", group: "permissions" },
  autoApprove: { tab: "advanced", group: "permissions" },
  model: { tab: "advanced", group: "limits" },
  reasoningLevel: { tab: "advanced", group: "limits" },
  temperature: { tab: "advanced", group: "limits" },
  maxTurns: { tab: "advanced", group: "limits" },
  timeoutSeconds: { tab: "advanced", group: "limits" },
  maxTokens: { tab: "advanced", group: "limits" },
  approvalTimeoutSeconds: { tab: "advanced", group: "limits" },
  promptTemplates: { tab: "advanced", group: "templates" },
  // 状态不在表单里（页头「发布」/「改回草稿」）
  status: { tab: "basic" },
};

/** 字段在页面上的 DOM id：点「保存」时切页签、滚动并聚焦到第一个出错的字段。starters.2 → agent-field-starters-2 */
export const fieldDomId = (field: string): string => `agent-field-${field.replace(/\./g, "-")}`;
/** 出错字段的 DOM 元素在页面上找不到（Minor 修复 F4）时，用它取 FIELD_LABEL 要查的字段名：子字段（如 starters.2）取父字段。 */
export const fieldBaseKey = (field: string): string => field.split(".")[0];
/** 出错字段（含 starters.2 这类子字段）在哪个页签、哪个组 */
export const placeOf = (field: string): { tab: TabId; group?: AdvancedGroup } => FIELD_PLACE[fieldBaseKey(field) as DraftKey] ?? { tab: "basic" };
