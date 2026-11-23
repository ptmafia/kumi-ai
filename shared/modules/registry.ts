// Kumi 官方模块注册表（docs/superpowers/specs/2026-11-18-official-modules-design.md §4；第三个模块「企划」见 2026-11-19-plan-and-assets-design.md §1）：
// 前端入口（工作空间菜单「Kumi 自带」、全部应用、「+」新建、⌘K）、服务端开关（server/modules/settings.ts）、AI 编辑层工具（server/modules/tools.ts）、
// 搭建模式的开关（server/engine/build-modes.ts）、搭建工具表（shared/build-tools.ts）、内置技能组（shared/builtin-skills.ts）都从这里派生——
// 加一个模块 = 这里一条 + 一个 ModuleAdapter（server/modules/adapter.ts）。
// name / description 是中文原文（msg 标记，进字典），界面经 t() 显示。顺序即入口顺序（静态稿 01：落地页在前）。

import { msg } from "../i18n/index.ts";

export type ModuleId = "form" | "landing_page" | "plan";
/** 模块另一种文档的资产类型（与 server/assets/codecs.ts ASSET_KINDS 一致） */
export type AssetKindName = "onsite_message";
/** 搭建模式打开的有效配置开关（AgentConfig 上同名字段；只有 Kumi 的搭建模式会打开，Agent 没有这些开关） */
export type ModuleEditorFlag = "formEditor" | "landingPageEditor" | "planEditor";

export type OfficialModule = {
  id: ModuleId;
  /** 资产类型（assets.kind）：与 id 相同 */
  assetKind: ModuleId;
  name: string;
  description: string;
  /** 图标键（src/features/assets/assetIcon.ts KIND_ICON） */
  icon: ModuleId;
  /** 列表页路由名（src/app/routes.ts） */
  listRoute: "forms" | "landingPages" | "plans";
  /** 搭建类型（会话 build.kind） */
  buildKind: ModuleId;
  /** 进入这种搭建时打开的开关：模块工具与内置技能按它挂 */
  editorFlag: ModuleEditorFlag;
  /** 编辑器地址（hash，与 src/app/routes.ts 的编辑器路由一致）：工具结果里告诉用户去哪打开 */
  url: (id: string) => string;
  /** 给模型看、服务端步骤名里的叫法（中文原文，不进字典） */
  toolLabel: string;
  /**
   * 这个模块的编辑器与 AI 编辑层还改哪些资产类型（同一个编辑器的另一种文档）：落地页模块改站内触达的创意（弹窗画布，计划 2026-11-22-ptengine-native Task 27）。
   * 搭建会话、模块开关、module_* 工具按所属模块算；这些类型不进模块的入口与列表。
   */
  documentKinds?: readonly AssetKindName[];
};

const hash = (base: string) => (id: string) => `#/${base}/${encodeURIComponent(id)}`;

export const OFFICIAL_MODULES: readonly OfficialModule[] = [
  { id: "landing_page", assetKind: "landing_page", name: msg("落地页"), description: msg("一句话生成投放落地页，可视化改、一键发布"), icon: "landing_page", listRoute: "landingPages", buildKind: "landing_page", editorFlag: "landingPageEditor", url: hash("landing-pages"), toolLabel: "落地页", documentKinds: ["onsite_message"] },
  { id: "form", assetKind: "form", name: msg("表单"), description: msg("问卷、线索收集与报名，答卷直接进本体"), icon: "form", listRoute: "forms", buildKind: "form", editorFlag: "formEditor", url: hash("forms"), toolLabel: "表单" },
  { id: "plan", assetKind: "plan", name: msg("企划"), description: msg("先想清楚给谁、卖什么、凭什么，再交给落地页或表单"), icon: "plan", listRoute: "plans", buildKind: "plan", editorFlag: "planEditor", url: hash("plans"), toolLabel: "企划" },
];

export const MODULE_IDS: readonly ModuleId[] = OFFICIAL_MODULES.map((m) => m.id);
export const MODULE_EDITOR_FLAGS: readonly ModuleEditorFlag[] = OFFICIAL_MODULES.map((m) => m.editorFlag);

/** 资产类型 → 所属官方模块（不是模块的类型返回 null） */
export function moduleOf(kind: string): ModuleId | null {
  return (MODULE_IDS as readonly string[]).includes(kind) ? (kind as ModuleId) : null;
}

/** 资产类型 → 由哪个模块改（模块自己的类型，或某个模块的 documentKinds）；都不是返回 null */
export function moduleOfAsset(kind: string): ModuleId | null {
  return moduleOf(kind) ?? OFFICIAL_MODULES.find((m) => (m.documentKinds as readonly string[] | undefined)?.includes(kind))?.id ?? null;
}
/** 一个模块能改的资产类型（自己的 + documentKinds） */
export const assetKindsOf = (id: ModuleId): (ModuleId | AssetKindName)[] => {
  const m = OFFICIAL_MODULES.find((x) => x.id === id)!;
  return [m.assetKind, ...(m.documentKinds ?? [])];
};
/** 站内触达创意的资产 id（资产 id 带类型前缀，与语言无关的确定性判断）：搭建模式按它换成站内触达的做法与技能 */
export const isOnsiteAssetId = (id: string | null | undefined): boolean => typeof id === "string" && id.startsWith("onsite_message_");

/** 模块的注册条目（id 一定是注册过的） */
export const moduleById = (id: ModuleId): OfficialModule => OFFICIAL_MODULES.find((m) => m.id === id)!;
