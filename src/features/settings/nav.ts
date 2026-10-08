import { SETTINGS_TABS, type SettingsTab } from "@/app/routes";
import { canEdit, isOwner, type Role } from "@/app/permissions";
import { t } from "@/lib/i18n";

/**
 * 侧边栏的「设置」入口（走查 K-06）。全站写导航路径时用它开头：「设置 → 模型连接」（docs/copy-style.md 第 1 节第 6 条），
 * tests/nav-paths.test.ts 检查所有路径的每一段都是界面上的真实名字。
 */
export const SETTINGS_ENTRY = t("nav::设置");
/**
 * 侧边栏的「设置」给所有者、编辑者看；成员、查看者能看的两页（模型连接、数据与存储）仍可从工作空间菜单进。
 * 平台管理员不论角色都给：「商店管理」在设置的「平台管理」分区里（feat/sidebar：不占主导航）。
 */
export const settingsEntryVisible = (role: Role, isPlatformAdmin = false): boolean => canEdit(role) || isPlatformAdmin;

/** 设置里的一个分区：工作空间设置（标题是工作空间名，由页面填）、平台管理（只给平台管理员） */
export type SettingsPane = SettingsTab | "store";
export type SettingsSection = { title: string | null; items: SettingsPane[] };
export const PLATFORM_SECTION = t("平台管理");
export const PLATFORM_LABEL: Record<"store", string> = { store: t("商店管理") };
export const paneLabel = (p: SettingsPane): string => (p === "store" ? PLATFORM_LABEL.store : SETTINGS_LABEL[p]);

export function settingsSections(role: Role, isPlatformAdmin: boolean): SettingsSection[] {
  const sections: SettingsSection[] = [{ title: null, items: visibleSettingsTabs(role) }];
  if (isPlatformAdmin) sections.push({ title: PLATFORM_SECTION, items: ["store"] });
  return sections;
}

/** 工作空间设置的子页（spec §12.1）。 */
export const SETTINGS_LABEL: Record<SettingsTab, string> = {
  models: t("nav::模型连接"),
  members: t("成员"),
  "api-keys": t("API Key"),
  sandbox: t("执行服务"),
  publish: t("应用发布"),
  sharing: t("nav::分享"),
  audit: t("操作审计"),
  data: t("数据与存储"),
};

/** 非所有者只看得到"模型连接"和"数据与存储"。 */
export function visibleSettingsTabs(role: Role): SettingsTab[] {
  return isOwner(role) ? [...SETTINGS_TABS] : ["models", "data"];
}

/** 非所有者直接访问其他子页时，重定向到"模型连接"（spec §12.1）。 */
export function resolveSettingsTab(tab: SettingsTab, role: Role): SettingsTab {
  return visibleSettingsTabs(role).includes(tab) ? tab : "models";
}
