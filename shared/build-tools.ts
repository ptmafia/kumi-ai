// 搭建模式专用的工具（server/engine/build-modes.ts：进入某种搭建时有效配置打开对应开关，按开关编译出这些工具）。
// 模型在模式外调到它们（还没 start_build、或运行中有人点了「结束搭建」）时，pi-durable 只回一句「Tool x is not available」：
// 服务端按这张表告诉模型这是哪种搭建的工具、该怎么做（server/engine/tool-unavailable.ts），界面的步骤行也按它写人话。
// 每种搭建比日常问答多出来的工具都要登记在这里（tests/build-tool-unavailable.test.ts 逐种核对）。
import type { SessionBuildKind } from "./types";
import { OFFICIAL_MODULES } from "./modules/registry.ts";

/** Kumi 自带模块的搭建（按注册表，shared/modules/registry.ts） */
const MODULE_BUILDS: readonly SessionBuildKind[] = OFFICIAL_MODULES.map((m) => m.buildKind);

const ONTOLOGY_ONLY = [
  // 本体构建（server/ontology/builder-tools.ts）
  "get_ontology",
  "list_sources",
  "sample_source",
  "apply_platform_pack",
  "read_weekly_report",
  "propose_mapping",
  "score_links",
  "preview_metric",
  "reconcile_totals",
  "update_build_progress",
  "run_ontology_checks",
  "save_benchmark_questions",
  "publish_ontology",
  "save_ontology",
  "create_scenario",
  "show_ontology_changes",
  "propose_type_from_data",
  // 上传文件导入、自动规则：工作空间还没有已发布本体时只在本体搭建里有
  "list_import_files",
  "preview_import",
  "import_objects",
  "create_rule",
  "update_rule",
  "pause_rule",
  "list_rules",
] as const;

/** 工具名 → 能用它的搭建（第一个是它「本来」属于的那种，提示里让模型进入这一种） */
export const BUILD_TOOL_KINDS: Readonly<Record<string, readonly SessionBuildKind[]>> = {
  ...Object.fromEntries(ONTOLOGY_ONLY.map((n) => [n, ["ontology"] as const])),
  // 系统集成：接入数据的搭建；本体搭建里也开着（缺平台数据在同一个对话里接）
  save_integration: ["integration", "ontology"],
  get_integration: ["integration", "ontology"],
  test_integration: ["integration", "ontology"],
  // 接入 MCP（server/engine/mcp-build-tools.ts）；本体搭建里也开着（Ptengine 这类走 MCP 的平台在同一个对话里接，只给所有者）
  save_mcp: ["mcp", "ontology"],
  list_mcp_tools: ["mcp", "ontology"],
  enable_mcp_tools: ["mcp", "ontology"],
  // 创建技能
  create_skill: ["skill"],
  // 新建 Agent（server/engine/agent-build-tools.ts）
  list_agent_options: ["agent"],
  get_agent: ["agent"],
  save_agent: ["agent"],
  // 应用（要执行服务）
  publish_app: ["app"],
  open_app_project: ["app"],
  // 官方模块的 AI 编辑层（server/modules/tools.ts）：每个模块的搭建里都有（module 参数只列工作空间开着的模块）
  ...Object.fromEntries(["module_create", "module_read", "module_edit", "module_undo", "module_publish", "module_stats"].map((n) => [n, MODULE_BUILDS])),
  // 只在企划搭建里：按候选 hash 采用（设计 2026-11-19 §5.4-1）
  module_adopt: ["plan"],
  // 只在企划搭建里：把企划做成落地页（服务端整页交接，Task 11）
  module_handoff: ["plan"],
  // 只在落地页搭建里：读 Figma 设计稿、存成组件
  figma_read: ["landing_page"],
  lp_component_save: ["landing_page"],
  // 只在落地页搭建里：读导入网页时的原页精简结构（server/landing-pages/import.ts）
  import_page: ["landing_page"],
  // 只在落地页搭建里：客户自定义域名（server/domains/tools.ts）
  domain_add: ["landing_page"],
  domain_status: ["landing_page"],
  // 只在落地页搭建里：区块数据与有证据的改动建议（server/landing-pages/block-tools.ts）
  ptengine_page_blocks: ["landing_page"],
  lp_block_suggest: ["landing_page"],
  // 只在企划搭建里：联网调研（server/engine/web-tools.ts）
  web_search: ["plan"],
  web_fetch: ["plan"],
  // 退出搭建：哪种搭建里都有
  end_build: ["ontology", "integration", "app", "mcp", "skill", "agent", ...MODULE_BUILDS],
};

/** 这个工具属于哪些搭建；不是搭建工具时返回空数组 */
export const buildKindsOfTool = (name: string): readonly SessionBuildKind[] => BUILD_TOOL_KINDS[name] ?? [];
