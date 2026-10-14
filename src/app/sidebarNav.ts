import { AlarmClock, FileCode, Network, Plug, type LucideIcon } from "lucide-react";
import { t } from "@/lib/i18n";
import type { Route } from "./routes";

/**
 * 侧边栏按「我要做什么」分组（feat/sidebar）：顶部是马上要做的事（新会话、搜索、通知），
 * 「团队」是团队一起搭的东西（本体、资产库、连接与能力），「应用」是拿来用的，「最近」是自己的会话。
 * 评估不再常驻侧栏（一致性审查附录 A-6）：Kumi 的质量在「工作空间设置 → Kumi 助手 → 质量」，Agent 的在它编辑页的「质量」页签，⌘K 能直达。
 * 分组名用「团队」：这几页放的都是工作空间共用的配置与产出，不是某个人的。
 * 展开的侧栏和收起后的图标栏共用这一张表。
 */
export const TEAM_SECTION = t("nav::团队");

export type TeamNavItem = { key: "ontology" | "assets" | "automations" | "connections"; label: string; icon: LucideIcon; route: Route; active: (r: Route) => boolean };

/**
 * 团队分组里的入口（单一主助手设计 §4.5、效果图 07）：本体、资产库、自动化、连接与能力。所有角色一样：
 * - 「自动化」（2026-10-15）：按时间的自动化与本体自动规则的统一列表，名字后面是数量（不是待办角标）；
 * - 不再有 Agent 入口：Agent 列表是「连接与能力 → Agent」页签，Agent 编辑页（#/agents/:id）归在「连接与能力」下高亮；
 * - 「连接与能力」对所有角色可见（成员能看、能用 Agent），编辑按钮在各页签里按角色显示；
 * - 「本体」所有角色都有：成员和查看者在那里查定义与对象，改定义的按钮按角色显示（本体设计 §5）。
 */
export function teamNav(): TeamNavItem[] {
  return [
    { key: "ontology", label: t("本体"), icon: Network, route: { name: "ontology" }, active: (r) => r.name === "ontology" || r.name === "ontologyCore" || r.name === "ontologyScene" },
    { key: "assets", label: t("资产库"), icon: FileCode, route: { name: "assets" }, active: (r) => r.name === "assets" || r.name === "asset" },
    { key: "automations", label: t("kind::自动化"), icon: AlarmClock, route: { name: "automations" }, active: (r) => r.name === "automations" || r.name === "automation" },
    { key: "connections", label: t("连接与能力"), icon: Plug, route: { name: "connections", tab: "integrations" }, active: (r) => r.name === "connections" || r.name === "agent" },
  ];
}
