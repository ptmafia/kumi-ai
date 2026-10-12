import { SETTINGS_TABS, type SettingsTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import { t } from "@/lib/i18n";

/**
 * 设置的入口：侧栏底部账号菜单的「工作空间设置」（feat/account-menu；之前是侧边栏的「设置」一行），所有角色都有，
 * 成员、查看者只看到能看的分区；平台管理员另有「平台管理」（商店管理、订阅）。全站写导航路径时用它开头：
 * 「工作空间设置 → 模型连接」（docs/copy-style.md 第 1 节第 6 条），tests/nav-paths.test.ts 检查每一段都是界面上的真实名字。
 */
export const SETTINGS_ENTRY = t("工作空间设置");

/** 设置里的一个分区：工作空间设置（标题是工作空间名，由页面填）、平台管理（只给平台管理员）。subscriptions（订阅，#/subscriptions，计费 B9） */
export type SettingsPane = SettingsTab | "store" | "subscriptions";
export type SettingsSection = { title: string | null; items: SettingsPane[] };
export const PLATFORM_SECTION = t("平台管理");
export const PLATFORM_LABEL: Record<"store" | "subscriptions", string> = { store: t("商店管理"), subscriptions: t("订阅") };
export const paneLabel = (p: SettingsPane): string => (p === "store" || p === "subscriptions" ? PLATFORM_LABEL[p] : SETTINGS_LABEL[p]);

export function settingsSections(role: Role, isPlatformAdmin: boolean): SettingsSection[] {
  const sections: SettingsSection[] = [{ title: null, items: visibleSettingsTabs(role) }];
  if (isPlatformAdmin) sections.push({ title: PLATFORM_SECTION, items: ["store", "subscriptions"] });
  return sections;
}

/** 工作空间设置的子页（spec §12.1）。 */
export const SETTINGS_LABEL: Record<SettingsTab, string> = {
  // 单一主助手（设计 §4.7）：页面在 S1-5 落地，非所有者是否可见也由 S1-5 定
  assistant: t("Kumi 助手"),
  models: t("nav::模型连接"),
  members: t("成员"),
  billing: t("套餐与账单"),
  usage: t("用量"),
  "api-keys": t("API Key"),
  publish: t("应用发布"),
  sharing: t("nav::分享"),
  audit: t("操作审计"),
  data: t("数据与存储"),
  personalization: t("个性化"),
};

/** 非所有者只看得到"模型连接"、"用量"（只看自己的，计费设计 7.2）、"数据与存储"和"个性化"（自己的记忆，所有人都有）。 */
export function visibleSettingsTabs(role: Role): SettingsTab[] {
  return isOwner(role) ? [...SETTINGS_TABS] : ["models", "usage", "data", "personalization"];
}

/** 非所有者直接访问其他子页时，重定向到"模型连接"（spec §12.1）。 */
export function resolveSettingsTab(tab: SettingsTab, role: Role): SettingsTab {
  return visibleSettingsTabs(role).includes(tab) ? tab : "models";
}
