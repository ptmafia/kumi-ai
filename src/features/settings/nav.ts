import { SETTINGS_TABS, type SettingsTab } from "@/app/routes";
import { isOwner, type Role } from "@/app/permissions";
import { t } from "@/lib/i18n";

/**
 * 设置的入口：侧栏底部账号菜单的「工作空间设置」（feat/account-menu；之前是侧边栏的「设置」一行），所有角色都有，
 * 成员、查看者只看到能看的分区；平台管理员另有「平台管理」（商店管理、订阅、回答质量、试点、域名健康）。全站写导航路径时用它开头：
 * 「工作空间设置 → 模型连接」（docs/copy-style.md 第 1 节第 6 条），tests/nav-paths.test.ts 检查每一段都是界面上的真实名字。
 */
export const SETTINGS_ENTRY = t("工作空间设置");

/** 设置里的一个分区：工作空间设置（标题是工作空间名，由页面填）、平台管理（只给平台管理员）。subscriptions（订阅，#/subscriptions，计费 B9）；quality（回答质量，#/quality，质量把关按天的命中率）；pilot（试点，#/pilot，三个成功指标、卡点与反馈）；domain-health（域名健康，#/domain-health，客户域名每天对账的报告） */
export type SettingsPane = SettingsTab | PlatformPane;
export type PlatformPane = "store" | "subscriptions" | "quality" | "pilot" | "domain-health";
export const PLATFORM_PANES: readonly PlatformPane[] = ["store", "subscriptions", "quality", "pilot", "domain-health"];
export const isPlatformPane = (p: string): p is PlatformPane => (PLATFORM_PANES as readonly string[]).includes(p);
export type SettingsSection = { title: string | null; items: SettingsPane[] };
export const PLATFORM_SECTION = t("平台管理");
export const PLATFORM_LABEL: Record<PlatformPane, string> = { store: t("商店管理"), subscriptions: t("订阅"), quality: t("回答质量"), pilot: t("试点"), "domain-health": t("域名健康") };
export const paneLabel = (p: SettingsPane): string => (isPlatformPane(p) ? PLATFORM_LABEL[p] : SETTINGS_LABEL[p]);

export function settingsSections(role: Role, isPlatformAdmin: boolean): SettingsSection[] {
  const sections: SettingsSection[] = [{ title: null, items: visibleSettingsTabs(role) }];
  if (isPlatformAdmin) sections.push({ title: PLATFORM_SECTION, items: [...PLATFORM_PANES] });
  return sections;
}

/** 工作空间设置的子页（spec §12.1）。 */
export const SETTINGS_LABEL: Record<SettingsTab, string> = {
  // 单一主助手（设计 §4.7；S1-5）：所有者、编辑者能看，只有所有者能改
  assistant: t("Kumi 助手"),
  models: t("nav::模型连接"),
  members: t("成员"),
  billing: t("套餐与账单"),
  usage: t("用量"),
  "api-keys": t("API Key"),
  // 行业叫法 Connected apps（ChatGPT、Slack、Notion、GitHub 都把「授权给第三方的应用」放在这一名下）；中文加「外部」与 Kumi 自己的「应用」区分
  "connected-apps": t("已连接的外部应用"),
  publish: t("应用发布"),
  sharing: t("nav::分享"),
  audit: t("操作审计"),
  data: t("数据与存储"),
  personalization: t("个性化"),
};

/**
 * 非所有者只看得到"模型连接"、"用量"（只看自己的，计费设计 7.2）、"已连接的外部应用"（自己授权的外部 AI 客户端）、"数据与存储"和"个性化"（自己的记忆，所有人都有）；
 * 编辑者另有"Kumi 助手"（能看能改，单一主助手 S1-5）。成员、查看者不显示这个分区（billing-ux-count：成员分区数不增加），
 * 团队说明在会话页头 Kumi 的小卡片里只读可见。
 * 下面的 return 一行保持「isOwner(role) ? [...SETTINGS_TABS] : [成员的分区]」的写法：scripts/billing-ux-count.mjs 按这个形状数成员分区。
 */
export function visibleSettingsTabs(role: Role): SettingsTab[] {
  // 已连接的外部应用：每个人管自己授权的外部 AI 客户端，所有角色都有（MCP 服务端设计 §4.7）
  if (role === "editor") return ["assistant", "models", "usage", "connected-apps", "data", "personalization"];
  return isOwner(role) ? [...SETTINGS_TABS] : ["models", "usage", "connected-apps", "data", "personalization"];
}

/** 非所有者直接访问其他子页时，重定向到"模型连接"（spec §12.1）。 */
export function resolveSettingsTab(tab: SettingsTab, role: Role): SettingsTab {
  return visibleSettingsTabs(role).includes(tab) ? tab : "models";
}
