import { SETTINGS_TABS, type SettingsTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";

/** 工作空间设置的六个子页（spec §12.1）。 */
export const SETTINGS_LABEL: Record<SettingsTab, string> = {
  models: "模型连接",
  members: "成员",
  "api-keys": "API Key",
  sandbox: "执行服务（沙箱）",
  publish: "应用发布",
  audit: "操作审计",
  data: "数据与存储",
};

/** 非所有者只看得到"模型连接"和"数据与存储"。 */
export function visibleSettingsTabs(role: Role): SettingsTab[] {
  return isOwner(role) ? [...SETTINGS_TABS] : ["models", "data"];
}

/** 非所有者直接访问其他子页时，重定向到"模型连接"（spec §12.1）。 */
export function resolveSettingsTab(tab: SettingsTab, role: Role): SettingsTab {
  return visibleSettingsTabs(role).includes(tab) ? tab : "models";
}
