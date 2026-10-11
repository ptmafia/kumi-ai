import { Bot, FileCode, Gauge, Network, Plug, type LucideIcon } from "lucide-react";
import { t } from "@/lib/i18n";
import { canEdit, type Role } from "./permissions";
import type { Route } from "./routes";

/**
 * 侧边栏按「我要做什么」分组（feat/sidebar）：顶部是马上要做的事（新会话、搜索、通知），
 * 「团队」是团队一起搭的东西（Agent、连接与能力、资产库、评估），「应用」是拿来用的，「最近」是自己的会话。
 * 分组名用「团队」：对应产品标语「组建你的 Agent 团队」，这几页放的都是工作空间共用的配置与产出，不是某个人的。
 * 展开的侧栏和收起后的图标栏共用这一张表。
 */
export const TEAM_SECTION = t("nav::团队");

export type TeamNavItem = { key: "agents" | "connections" | "ontology" | "assets" | "evals"; label: string; icon: LucideIcon; route: Route; active: (r: Route) => boolean };

/**
 * 团队分组里的入口，按角色裁剪：「连接与能力」只给能改配置的人（编辑者以上）——成员、查看者在那里只能看
 * （成员连接自己的账号走会话里的「需要连接」卡片和 ⌘K 搜索，页面本身照样能进）。
 * 「本体」所有角色都有：成员和查看者在那里查定义与对象，改定义的按钮按角色显示（本体设计 §5）。
 */
export function teamNav(role: Role): TeamNavItem[] {
  const items: TeamNavItem[] = [
    { key: "agents", label: t("nav::Agent"), icon: Bot, route: { name: "agents" }, active: (r) => r.name === "agents" || r.name === "agent" },
    { key: "connections", label: t("连接与能力"), icon: Plug, route: { name: "connections", tab: "tools" }, active: (r) => r.name === "connections" },
    { key: "ontology", label: t("本体"), icon: Network, route: { name: "ontology" }, active: (r) => r.name === "ontology" || r.name === "ontologyCore" || r.name === "ontologyScene" },
    { key: "assets", label: t("资产库"), icon: FileCode, route: { name: "assets" }, active: (r) => r.name === "assets" || r.name === "asset" },
    { key: "evals", label: t("nav::评估"), icon: Gauge, route: { name: "evals", tab: "overview" }, active: (r) => r.name === "evals" || r.name === "evalRun" || r.name === "evalSet" },
  ];
  return items.filter((i) => i.key !== "connections" || canEdit(role));
}
