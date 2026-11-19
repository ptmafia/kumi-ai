// Kumi 官方模块注册表（docs/superpowers/specs/2026-11-18-official-modules-design.md §4）：
// 前端入口（工作空间菜单「Kumi 自带」、全部应用、「+」新建、⌘K）与服务端开关（server/modules/settings.ts）都读这里。
// name / description 是中文原文（msg 标记，进字典），界面经 t() 显示。顺序即入口顺序（静态稿 01：落地页在前）。

import { msg } from "../i18n/index.ts";

export type ModuleId = "form" | "landing_page";

export type OfficialModule = {
  id: ModuleId;
  /** 资产类型（assets.kind）：与 id 相同 */
  assetKind: ModuleId;
  name: string;
  description: string;
  /** 图标键（src/features/assets/assetIcon.ts KIND_ICON） */
  icon: "form" | "landing_page";
  /** 列表页路由名（src/app/routes.ts） */
  listRoute: "forms" | "landingPages";
  /** 搭建类型（会话 build.kind） */
  buildKind: ModuleId;
};

export const OFFICIAL_MODULES: readonly OfficialModule[] = [
  { id: "landing_page", assetKind: "landing_page", name: msg("落地页"), description: msg("一句话生成投放落地页，可视化改、一键发布"), icon: "landing_page", listRoute: "landingPages", buildKind: "landing_page" },
  { id: "form", assetKind: "form", name: msg("表单"), description: msg("问卷、线索收集与报名，答卷直接进本体"), icon: "form", listRoute: "forms", buildKind: "form" },
];

export const MODULE_IDS: readonly ModuleId[] = OFFICIAL_MODULES.map((m) => m.id);

/** 资产类型 → 所属官方模块（不是模块的类型返回 null） */
export function moduleOf(kind: string): ModuleId | null {
  return (MODULE_IDS as readonly string[]).includes(kind) ? (kind as ModuleId) : null;
}
