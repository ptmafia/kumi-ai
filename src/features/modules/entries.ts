/**
 * Kumi 官方模块的入口模型（纯函数，设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §4、静态稿 01）：
 * 工作空间菜单「Kumi 自带」组、全部应用「Kumi 自带」一节、输入框「+ → 创建」、⌘K 共用。
 * 只列工作空间里开着的模块（GET /api/modules，server/modules/settings.ts）；关掉的入口全部不出现。
 * 数据的取与刷新在 useModules.ts。
 */
import type { LucideIcon } from "lucide-react";
import { ClipboardList, LayoutPanelTop, Lightbulb } from "lucide-react";
import type { Route } from "@/app/routes";
import { t } from "@/lib/i18n";
import { OFFICIAL_MODULES, type ModuleId } from "../../../shared/modules/registry.ts";

/** GET /api/modules 的一项：开没开、当前用户看得到几份 */
export type ModuleState = { id: ModuleId; enabled: boolean; count: number };

/** 模块在入口上的名字（与资产类型同名：菜单、⌘K、列表页标题） */
export const MODULE_LABEL: Record<ModuleId, () => string> = {
  landing_page: () => t("kind::落地页"),
  form: () => t("kind::表单"),
  plan: () => t("kind::企划"),
};
/** 模块图标：与资产库同一个（src/features/assets/assetIcon.ts KIND_ICON） */
export const MODULE_ICON: Record<ModuleId, LucideIcon> = { landing_page: LayoutPanelTop, form: ClipboardList, plan: Lightbulb };

const moduleRoute = (id: ModuleId): Route => ({ name: OFFICIAL_MODULES.find((m) => m.id === id)!.listRoute });

/** 按注册表的顺序取开着的模块（落地页在前）；还没取到（null）时什么都不列 */
function enabledInOrder(modules: readonly ModuleState[] | null | undefined): ModuleState[] {
  if (!modules) return [];
  const on = new Map(modules.filter((m) => m.enabled).map((m) => [m.id, m]));
  return OFFICIAL_MODULES.flatMap((m) => (on.has(m.id) ? [on.get(m.id)!] : []));
}

/** 开着的模块 id（输入框「+」、意图入口用） */
export const enabledModuleIds = (modules: readonly ModuleState[] | null | undefined): ModuleId[] => enabledInOrder(modules).map((m) => m.id);

/** 工作空间菜单「Kumi 自带」组：名字、数量、去模块列表页 */
export function workspaceModuleItems(modules: readonly ModuleState[] | null | undefined): { id: ModuleId; label: string; count: number; route: Route }[] {
  return enabledInOrder(modules).map((m) => ({ id: m.id, label: MODULE_LABEL[m.id](), count: m.count, route: moduleRoute(m.id) }));
}

/** 全部应用「探索」最上面的「Kumi 自带」一节：卡片写一句能做什么，点开进模块列表 */
export function exploreModuleCards(modules: readonly ModuleState[] | null | undefined): { id: ModuleId; label: string; description: string; count: number; route: Route }[] {
  return enabledInOrder(modules).map((m) => ({
    id: m.id,
    label: MODULE_LABEL[m.id](),
    description: t(OFFICIAL_MODULES.find((x) => x.id === m.id)!.description),
    count: m.count,
    route: moduleRoute(m.id),
  }));
}

/** ⌘K 固定页面里的模块列表页（key = module:<id>）；keywords 是同义词（问卷、LP……） */
export function moduleSearchPages(modules: readonly ModuleState[] | null | undefined): { key: string; label: string; route: Route; kind: "page"; keywords: string }[] {
  const keywords: Record<ModuleId, () => string> = {
    landing_page: () => t("search::落地页 LP 活动页 投放页 landing page"),
    form: () => t("search::表单 问卷 调查 报名 留资 线索 答卷"),
    plan: () => t("search::企划 策划 提案 诉求 构成 线框 brief"),
  };
  return enabledInOrder(modules).map((m) => ({ key: `module:${m.id}`, label: MODULE_LABEL[m.id](), route: moduleRoute(m.id), kind: "page" as const, keywords: keywords[m.id]() }));
}

/** 当前页属于哪个模块（列表、新建、编辑器）：工作空间菜单打勾、「工作空间 · 表单」用 */
export function moduleOfRoute(r: Route): ModuleId | null {
  if (r.name === "forms" || r.name === "formNew" || r.name === "formEdit") return "form";
  if (r.name === "landingPages" || r.name === "landingPageNew" || r.name === "landingPageEdit") return "landing_page";
  if (r.name === "plans" || r.name === "planNew" || r.name === "planEdit") return "plan";
  return null;
}
