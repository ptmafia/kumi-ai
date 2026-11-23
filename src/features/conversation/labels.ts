/**
 * 工具名 → 步骤类型与显示名。
 * 历史消息里的 toolCall.name / toolResult.toolName 是后端的内部名（.superpowers/sdd/m1-facts.md §3），
 * 标签表只在运行期间存在于服务端内存，所以这里按后端相同的命名规则在前端重建：
 * - 固定内置工具：静态表；
 * - 业务工具 "tool_" + 资源 id 末 12 位；
 * - MCP 工具 "mcp_" + MCP 资源 id 末 8 位 + "_" + sha256(远端工具名) 前 8 位 hex，显示「服务名 · 工具标题」；
 * - 系统集成动作 integrationToolName（"int_" + 集成 id 末 8 位 + "_" + 动作名），显示「集成名 · 动作标题」。
 *   浏览器端用 Web Crypto 异步计算；非安全上下文里没有 crypto.subtle，就退回显示内部名。
 */
import { plainHumanText } from "../../../shared/human-text.ts";
import { moduleById, moduleOf } from "../../../shared/modules/registry.ts";
import { integrationToolName, type IntegrationConfig, type Resource } from "../../../shared/types";
import { skillTitle } from "../../../shared/skill-title.ts";
import type { StepKind } from "./types";
import { locale, t } from "@/lib/i18n";
import { referenceStepName } from "./references";
import { commandStepName } from "./commandIntent";
import { subtaskStepName } from "./subtaskSteps";

/** 内置技能的显示名 */
const BUILTIN_SKILL_TITLE: Record<string, () => string> = {
  "integration-creator": () => t("skill-title::接入数据"),
  "ontology-builder": () => t("skill-title::新建本体"),
  "app-creator": () => t("skill-title::新建应用"),
  "skill-creator": () => t("skill-title::新建技能"),
  "agent-creator": () => t("skill-title::新建 Agent"),
  "mcp-creator": () => t("skill-title::接入 MCP"),
  "form-designer": () => t("skill-title::表单"),
  "lp-generation": () => t("skill-title::落地页"),
};
import { isOntologyActionTool, ontologyStepName, platformLabel } from "../../../shared/ontology/labels.ts";

/** integration：系统集成动作所属的集成（会话里「需要连接」卡片用） */
export type ToolInfo = { kind: StepKind; kindLabel: string; name: string; integration?: { id: string; name: string } };
export type Labeler = (toolName: string, args: Record<string, unknown>) => ToolInfo;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
/** 网址的主机名（步骤名只写站点，不写整串地址）；不是网址时空 */
const hostOf = (v: unknown) => {
  try {
    return new URL(str(v)).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
/** 模型写的标题（提问卡、卡片）：步骤名里只要纯文字（shared/human-text.ts，「**上周** 渠道花费」→「上周 渠道花费」） */
const plain = (v: unknown) => plainHumanText(str(v)).replace(/\s+/g, " ");

const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";
/** 沙箱里的工具（K-35）：类型写「沙箱」，名字是人话 + 文件名 */
const sandbox = (name: string): ToolInfo => ({ kind: "script", kindLabel: t("执行环境"), name });

/** start_build 按搭建种类的步骤名 */
const START_BUILD_NAME: Record<string, () => string> = {
  ontology: () => t("开始新建本体"),
  integration: () => t("开始接入数据"),
  app: () => t("开始新建应用"),
  mcp: () => t("开始接入 MCP"),
  skill: () => t("开始新建技能"),
  agent: () => t("开始新建 Agent"),
  form: () => t("开始做表单"),
  landing_page: () => t("开始做落地页"),
  plan: () => t("开始做企划"),
};

/** 官方模块步骤的类型：知道是哪个模块时写它的名字 */
const moduleKind = (m?: unknown): string => {
  const mod = typeof m === "string" ? moduleOf(m) : null;
  return mod ? t(moduleById(mod).name) : t("表单 / 落地页");
};

const skillFileStep = (title: string): ToolInfo => ({ kind: "skill", kindLabel: t("kind::技能"), name: title ? t("查看「{name}」的参考说明", { name: title }) : t("查看技能的参考说明") });

const ontologyStep = (tool: string, a: Record<string, unknown>): ToolInfo => ({ kind: "ontology", kindLabel: t("本体"), name: ontologyStepName(tool, a, undefined, locale())! });

const BUILTIN: Record<string, (a: Record<string, unknown>) => ToolInfo> = {
  // 从命令认出意图（安装依赖 / 构建应用 / 检查类型…），认不出写「执行命令」；命令原文在步骤详情里（commandIntent.ts）
  bash: (a) => sandbox(commandStepName(a.command)),
  read: (a) => sandbox(str(a.path) ? t("读取 {file}", { file: base(str(a.path)) }) : t("读取文件")),
  write: (a) => sandbox(str(a.path) ? t("写入 {file}", { file: base(str(a.path)) }) : t("写入文件")),
  edit: (a) => sandbox(str(a.path) ? t("编辑 {file}", { file: base(str(a.path)) }) : t("编辑文件")),
  publish_app: (a) => ({
    kind: "artifact",
    kindLabel: t("kind::应用"),
    name: str(a.title) || str(a.name) ? t("发布「{name}」", { name: str(a.title) || str(a.name) }) : t("发布新版本"),
  }),
  preview_app: () => ({ kind: "artifact", kindLabel: t("kind::应用"), name: t("预览应用") }),
  open_app_project: () => ({ kind: "artifact", kindLabel: t("kind::应用"), name: t("打开应用源码") }),
  save_asset: (a) => ({ kind: "artifact", kindLabel: t("kind::资产"), name: str(a.name) || str(a.path) ? t("保存「{name}」到资产库", { name: str(a.name) || base(str(a.path)) }) : t("保存到资产库") }),
  create_skill: () => ({ kind: "skill", kindLabel: t("kind::技能"), name: t("新建技能") }),
  // 内置技能写业务名（「接入数据」「搭建本体」，与搭建模式一致），不写 integration-creator（M2-9 逐页阅读）
  load_skill: (a) => ({ kind: "skill", kindLabel: t("kind::技能"), name: BUILTIN_SKILL_TITLE[str(a.name)]?.() ?? (str(a.name) ? skillTitle({ name: str(a.name) }) : t("加载技能")) }),
  // 读技能包里的参考文件：写技能显示名，不露技能标识和文件路径（走查 6a）
  read_skill_file: (a) => skillFileStep(BUILTIN_SKILL_TITLE[str(a.name)]?.() ?? (str(a.name) ? skillTitle({ name: str(a.name) }) : "")),
  // 工具很多时按需加载 MCP 工具（server/engine/deferred-tools.ts）
  load_mcp_tools: (a) => ({ kind: "tool", kindLabel: t("MCP 服务"), name: str(a.server) ? t("加载「{server}」的工具", { server: str(a.server) }) : t("加载 MCP 工具") }),
  // 集成的动作按需加载（S2-3 load_integration）
  load_integration: (a) => ({ kind: "tool", kindLabel: t("kind::集成"), name: str(a.name) ? t("加载「{name}」的动作", { name: str(a.name) }) : t("加载集成动作") }),
  // 接入 MCP（server/engine/mcp-build-tools.ts）
  save_mcp: (a) => ({ kind: "tool", kindLabel: t("MCP 服务"), name: str(a.name) ? t("保存 MCP 连接「{name}」", { name: str(a.name) }) : t("保存 MCP 连接") }),
  list_mcp_tools: () => ({ kind: "tool", kindLabel: t("MCP 服务"), name: t("查看 MCP 服务的工具") }),
  // 0 个是「全部关掉」，不写「启用 0 个」；参数还没传完（没有 tools）时不写数量（稳定性反馈 M26）
  enable_mcp_tools: (a) => ({
    kind: "tool",
    kindLabel: t("MCP 服务"),
    name: !Array.isArray(a.tools) ? t("启用 MCP 工具") : a.tools.length === 1 ? t("启用 1 个 MCP 工具") : a.tools.length ? t("启用 {n} 个 MCP 工具", { n: a.tools.length }) : t("关掉这个 MCP 服务的全部工具"),
  }),
  // 新建 Agent（server/engine/agent-build-tools.ts）
  list_agent_options: () => ({ kind: "subagent", kindLabel: t("kind::Agent"), name: t("查看可以给 Agent 用的能力") }),
  get_agent: () => ({ kind: "subagent", kindLabel: t("kind::Agent"), name: t("读取 Agent 的配置") }),
  save_agent: (a) => ({ kind: "subagent", kindLabel: t("kind::Agent"), name: str(a.name) ? t("保存 Agent「{name}」", { name: str(a.name) }) : t("保存 Agent") }),
  // 官方模块的 AI 编辑层（server/modules/tools.ts）：类型写表单 / 落地页，名字带这一笔的说明
  module_create: (a) => ({ kind: "tool", kindLabel: moduleKind(a.module), name: str(a.name) ? t("新建「{name}」", { name: str(a.name) }) : t("module::新建") }),
  module_read: () => ({ kind: "tool", kindLabel: moduleKind(), name: t("读取当前内容") }),
  module_edit: (a) => ({ kind: "tool", kindLabel: moduleKind(), name: plain(a.label) || t("修改内容") }),
  module_undo: () => ({ kind: "tool", kindLabel: moduleKind(), name: t("撤回上一笔修改") }),
  // 发布带目标地址：domainId = null 发回 Kumi 默认地址；域名 id 发到客户域名（参数里只有 id 与路径，主机名在确认卡上）
  module_publish: (a) => ({
    kind: "tool",
    kindLabel: moduleKind(),
    name:
      a.action === "pause"
        ? t("module::暂停")
        : a.action === "resume"
          ? t("module::恢复")
          : a.domainId === null
            ? t("发布到 Kumi 默认地址")
            : str(a.domainId)
              ? str(a.path)
                ? t("发布到客户域名的 {path}", { path: str(a.path) })
                : t("发布到客户域名")
              : t("module::发布"),
  }),
  module_stats: () => ({ kind: "tool", kindLabel: moduleKind(), name: t("查看数据") }),
  module_adopt: () => ({ kind: "tool", kindLabel: moduleKind("plan"), name: t("采用候选") }),
  module_handoff: (a) => ({ kind: "tool", kindLabel: moduleKind("plan"), name: a.mode === "update" ? t("更新已做的那页") : t("做成页面") }),
  // 落地页搭建：读 Figma 设计稿、把片段存成组件
  figma_read: () => ({ kind: "tool", kindLabel: moduleKind("landing_page"), name: t("读取 Figma 设计稿") }),
  import_page: (a) => ({ kind: "tool", kindLabel: moduleKind("landing_page"), name: typeof a.section === "number" ? t("对照原页第 {n} 个区块", { n: a.section + 1 }) : t("读取导入的原页") }),
  lp_component_save: (a) => ({ kind: "tool", kindLabel: moduleKind("landing_page"), name: str(a.name) ? t("保存组件「{name}」", { name: str(a.name) }) : t("保存组件") }),
  // 落地页搭建：客户自定义域名（server/domains/tools.ts）
  domain_add: (a) => ({ kind: "tool", kindLabel: t("kind::域名"), name: str(a.host) ? t("添加域名 {host}", { host: str(a.host) }) : t("添加域名") }),
  domain_status: (a) => ({ kind: "tool", kindLabel: t("kind::域名"), name: str(a.id) && !/^domain_/.test(str(a.id)) ? t("查看域名 {host}", { host: str(a.id) }) : t("查看域名") }),
  // 落地页搭建：区块数据与有证据的改动建议（server/landing-pages/block-tools.ts）
  ptengine_page_blocks: (a) => ({ kind: "tool", kindLabel: moduleKind("landing_page"), name: a.device === "phone" ? t("读取区块数据（手机）") : t("读取区块数据") }),
  lp_block_suggest: (a) => ({ kind: "tool", kindLabel: moduleKind("landing_page"), name: Array.isArray(a.suggestions) && a.suggestions.length ? t("给出 {n} 条区块数据建议", { n: a.suggestions.length }) : t("给出区块数据建议") }),
  // 落地页搭建：A/B 测试（server/abtests/tools.ts）
  abtest_status: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("查看 A/B 测试") }),
  abtest_create: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("新建 A/B 测试") }),
  abtest_update: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("改 A/B 测试设置") }),
  abtest_publish: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("发布 A/B 测试") }),
  abtest_discard: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("放弃发布 A/B 测试") }),
  abtest_traffic: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("改 A/B 测试流量") }),
  abtest_stop: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("停止 A/B 测试") }),
  abtest_promote: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("推全版本 B") }),
  abtest_keep_original: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("保留原版并结束") }),
  abtest_delete: () => ({ kind: "tool", kindLabel: t("kind::A/B 测试"), name: t("删除 A/B 测试") }),
  // 站内触达（server/onsite/tools.ts，Task 29）
  onsite_draft: (a) => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: str(a.id) ? t("改站内触达草稿") : t("建站内触达草稿") }),
  onsite_publish: (a) => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: Array.isArray(a.ids) && a.ids.length > 1 ? t("发布 {n} 条站内触达", { n: a.ids.length }) : t("发布站内触达") }),
  onsite_update: () => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: t("更新投放") }),
  onsite_stop: () => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: t("停止站内触达") }),
  onsite_job: (a) => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: a.op === "discard" ? t("放弃站内触达的发布 / 更新") : t("接着做站内触达的发布 / 更新") }),
  onsite_delete: () => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: t("删除站内触达") }),
  onsite_report: () => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: t("看站内触达的数据") }),
  onsite_ab_end: (a) => ({ kind: "tool", kindLabel: t("kind::站内触达"), name: a.keep === "control" ? t("结束 A/B 测试，留下原版") : t("结束 A/B 测试，留下胜出的一版") }),
  // 企划搭建：联网调研（server/engine/web-tools.ts）；不写搜索服务的名字
  web_search: (a) => ({ kind: "tool", kindLabel: "", name: str(a.query) ? t("联网搜索：{query}", { query: str(a.query) }) : t("联网搜索") }),
  web_fetch: (a) => ({ kind: "tool", kindLabel: "", name: hostOf(a.url) ? t("读取网页：{host}", { host: hostOf(a.url) }) : t("读取网页") }),
  // 搭建模式（server/engine/build-modes.ts）
  // 与「+」菜单、页面按钮同一组说法（UX 审查 #6）：开始新建本体 / 开始接入数据…，不写「进入搭建模式」
  start_build: (a) => ({ kind: "tool", kindLabel: "", name: (START_BUILD_NAME[str(a.kind)] ?? (() => t("开始搭建")))() }),
  end_build: () => ({ kind: "tool", kindLabel: "", name: t("结束搭建") }),
  // 提问、卡片（交互卡片 §3.3 / §3.4）：写人话，不露 ask_user / show_card（UX 审查 #4）
  ask_user: (a) => ({ kind: "tool", kindLabel: "", name: plain(a.title) ? t("提问：{title}", { title: plain(a.title) }) : t("向你提问") }),
  show_card: (a) => {
    const title = plain(a.title) || plain((a.card as { title?: unknown } | undefined)?.title);
    return { kind: "artifact", kindLabel: "", name: title ? t("整理成卡片：{title}", { title }) : t("整理成卡片") };
  },
  search_memory: () => ({ kind: "memory", kindLabel: t("记忆"), name: t("检索记忆") }),
  search_history: () => ({ kind: "memory", kindLabel: t("记忆"), name: t("查往期对话") }),
  // 首页「今天」的那一份（server/engine/today-answer.ts）：问今天要注意什么、从首页点进来时先看它
  today_brief: () => ({ kind: "tool", kindLabel: "", name: t("看今天的提醒") }),
  // Kumi 查自己的帮助中心（server/engine/read-help.ts）
  read_help: () => ({ kind: "tool", kindLabel: "", name: t("查帮助中心") }),
  ptengine_query: () => ({ kind: "tool", kindLabel: "", name: t("查 Ptengine") }),
  ptengine_init: (a) => ({ kind: "tool", kindLabel: "", name: Array.isArray(a.retry) && a.retry.length ? t("重试 Ptengine 档案初始化") : t("查看 Ptengine 档案初始化") }),
  // 会话里 @ 的资产：结果回来后 model.ts 再按结果换成「读取「名字」」「…：n 个结果」
  // 读取资产：@ 的内容，或（Agent 开着「读取工作空间资产」时）当前用户有权查看的任何资产
  read_reference: (a) => ({ kind: "reference", kindLabel: t("kind::资产"), name: referenceStepName("read_reference", a, undefined)! }),
  search_assets: (a) => ({ kind: "reference", kindLabel: t("kind::资产"), name: referenceStepName("search_assets", a, undefined)! }),
  read_attachment: (a) => ({ kind: "reference", kindLabel: t("附件"), name: referenceStepName("read_attachment", a, undefined)! }),
  search_references: (a) => ({ kind: "reference", kindLabel: t("引用"), name: referenceStepName("search_references", a, undefined)! }),
  // 数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）
  // 也能查会话里的表格附件（id 是 up_…）：类型写「附件」
  query_table: (a) => ({ kind: "reference", kindLabel: /^up_[a-f0-9]{20}$/.test(str(a.id)) ? t("附件") : t("数据表"), name: referenceStepName("query_table", a, undefined)! }),
  table_insert: () => ({ kind: "tool", kindLabel: t("数据表"), name: t("加一行") }),
  table_update: () => ({ kind: "tool", kindLabel: t("数据表"), name: t("修改一行") }),
  // 个人记忆的 remember 没有标题：用内容开头（server/engine/tools.ts addPersonalMemoryTools）
  remember: (a) => ({ kind: "memory", kindLabel: t("记忆"), name: str(a.name) || str(a.title) ? t("保存「{name}」", { name: str(a.name) || str(a.title) }) : str(a.content) ? t("记住「{name}」", { name: str(a.content).slice(0, 24) }) : t("保存记忆") }),
  update_memory: (a) => ({ kind: "memory", kindLabel: t("记忆"), name: str(a.name) ? t("更新「{name}」", { name: str(a.name) }) : t("更新记忆") }),
  // 个人记忆（id 以 um_ 开头）是删除；工作空间 / Agent 的记忆是停用
  forget_memory: (a) => ({ kind: "memory", kindLabel: t("记忆"), name: str(a.id).startsWith("um_") ? t("删除记忆") : t("停用记忆") }),
  create_artifact: (a) => ({ kind: "artifact", kindLabel: t("kind::资产"), name: str(a.title) || t("创建资产") }),
  call_agent: (a) => ({ kind: "subagent", kindLabel: t("kind::子 Agent"), name: str(a.name) || t("子 Agent") }),
  // 临时子任务（server/engine/subtasks.ts）：「同时做 3 件事」，下面每件一行（subtaskSteps.ts）
  run_subtasks: (a) => ({ kind: "subagent", kindLabel: t("kind::子任务"), name: subtaskStepName(Array.isArray(a.tasks) ? a.tasks.length : 0) }),
  save_integration: (a) => ({ kind: "tool", kindLabel: t("系统集成"), name: str(a.name) ? t("保存「{name}」", { name: str(a.name) }) : t("保存系统集成") }),
  // 只有 id（integration_ee33…）时不显示它：createLabeler 按资源换成集成名，找不到就写「读取系统集成」（走查 8）
  get_integration: () => ({ kind: "tool", kindLabel: t("系统集成"), name: t("读取系统集成") }),
  test_integration: (a) => ({ kind: "tool", kindLabel: t("系统集成"), name: str(a.action) ? t("试调用「{action}」", { action: str(a.action) }) : t("step::试调用系统集成") }),
  // 本体（docs/superpowers/specs/2026-10-10-ontology-design.md §4.3）：结果回来后 model.ts 再按结果换成「计算了 ROAS（平台口径 v1）· 按渠道」
  describe_ontology: (a) => ontologyStep("describe_ontology", a),
  resolve_entity: (a) => ontologyStep("resolve_entity", a),
  query_objects: (a) => ontologyStep("query_objects", a),
  compute_metric: (a) => ontologyStep("compute_metric", a),
  // 改进建议（P1 E1）：Agent 记下用户的纠正、问到本体里没有的概念（界面不出现「缺口」这个词）
  // 纠正（kind = correction）：回答下面另有「下次也按这个算？」，这一步只说记下了（T 可信与可控，不和那一行说两遍）
  // 缺什么自己提（流 g）：Kumi 补得上的种类写「记下了要补的」，不说改进本体
  report_ontology_gap: (a) =>
    ["connection", "action", "dashboard", "report", "skill"].includes(str(a.kind))
      ? { kind: "ontology", kindLabel: t("nav::等你处理"), name: str(a.term) ? t("记下了「{term}」", { term: str(a.term) }) : t("记下了要补的东西") }
      : { kind: "ontology", kindLabel: t("本体"), name: a.kind === "correction" ? t("记下了这次纠正") : str(a.term) ? t("记下了「{term}」，之后用来改进本体", { term: str(a.term) }) : t("记下本体要改进的地方") },
  // 上传文件导入（server/ontology/import-tools.ts）
  list_import_files: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("查看可导入的文件") }),
  preview_import: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("预览导入") }),
  import_objects: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("导入数据") }),
  // 本体构建：检查与基准问题（计划 M2-6）
  run_ontology_checks: () => ({ kind: "tool", kindLabel: t("本体"), name: t("检查本体") }),
  publish_ontology: () => ({ kind: "tool", kindLabel: t("本体"), name: t("发布") }),
  save_benchmark_questions: (a) => ({ kind: "tool", kindLabel: t("本体"), name: Array.isArray(a.questions) ? t("保存基准问题（{n} 道）", { n: a.questions.length }) : t("保存基准问题") }),
  // 本体搭建（Kumi）的只读工具（计划 M2-4，server/ontology/builder-tools.ts）
  get_ontology: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("查看本体草稿") }),
  list_sources: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("盘点数据来源") }),
  // 动作名（list_orders）是技术标识：createLabeler 按资源换成集成名
  sample_source: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("取样与画像") }),
  apply_platform_pack: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: str(a.platform) ? t("套用 {platform} 数据包", { platform: platformLabel(str(a.platform), str(a.platform)) }) : t("套用平台数据包") }),
  read_weekly_report: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("读周报") }),
  propose_type_from_data: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: typeof a.title === "string" && a.title ? t("从数据长出「{title}」", { title: a.title }) : t("从数据长出类型") }),
  propose_mapping: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: Array.isArray(a.columns) ? t("核对周报的 {n} 列", { n: a.columns.length }) : t("核对周报的列") }),
  score_links: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("算关联覆盖率") }),
  // 指标名（cost_per_engagement）是技术标识，临时定义的标题是模型写的内容（不一定是界面语言）：一律写「试算指标」（走查 8）
  preview_metric: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("试算指标") }),
  reconcile_totals: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("和平台对账") }),
  update_build_progress: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: typeof a.step === "number" ? t("记录进度：第 {step} 步", { step: a.step }) : t("记录构建进度") }),
  // 本体变更清单（计划 M2-5，server/ontology/change-tools.ts）
  save_ontology: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: Array.isArray(a.changes) ? t("保存本体变更（{n} 条）", { n: a.changes.length }) : t("保存本体变更") }),
  // 不带条数：名字也用在「以后自动允许「…」」里，带着「（1 条）」读起来像只允许这一条（P1 营销人员通读）；条数在卡片的计数行里
  propose_ontology_changes: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("提议本体变更") }),
  show_ontology_changes: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("整理本体变更清单") }),
  // 自动规则（P1 N7）
  create_rule: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: typeof a.title === "string" && a.title ? t("建自动规则「{title}」", { title: a.title }) : t("建自动规则") }),
  update_rule: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: typeof a.title === "string" && a.title ? t("改自动规则「{title}」", { title: a.title }) : t("改自动规则") }),
  pause_rule: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: a.resume === true ? t("恢复自动规则") : t("暂停自动规则") }),
  list_rules: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("查看自动规则") }),
  // 背景信息（server/ontology/context/tools.ts）
  define_context_type: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: str(a.title) ? t("新加背景信息「{title}」", { title: str(a.title) }) : t("新加一类背景信息") }),
  record_context: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("记进背景信息") }),
  // 改写 / 删除已有条目：全是删除时写「删除背景信息」
  edit_context: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: Array.isArray(a.changes) && a.changes.length && a.changes.every((c) => !!c && typeof c === "object" && (c as { delete?: unknown }).delete === true) ? t("删除背景信息") : t("改背景信息") }),
  sync_context: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("同步背景信息") }),
  // 背景信息的唯一入口：团队记的与外部事件一起查（问到地区时写地区）
  find_context: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: str(a.region) ? t("查「{region}」同期的背景信息", { region: str(a.region) }) : t("查背景信息") }),
  // 按时间的自动化（server/automations/tools.ts）
  // 外部信号与背景信息（server/ontology/signals/tools.ts）
  setup_external_signals: () => ({ kind: "tool", kindLabel: t("外部信号"), name: t("接入外部信号") }),
  collect_external_signals: () => ({ kind: "tool", kindLabel: t("外部信号"), name: t("采集外部信号") }),
  create_automation: (a) => ({ kind: "tool", kindLabel: t("kind::自动化"), name: str(a.title) ? t("新建自动化「{title}」", { title: str(a.title) }) : t("新建自动化") }),
  update_automation: (a) => ({ kind: "tool", kindLabel: t("kind::自动化"), name: str(a.title) ? t("修改自动化「{title}」", { title: str(a.title) }) : t("修改自动化") }),
  // 改界面（server/ui-config/tool.ts）：撤回、恢复团队默认、改团队默认各有自己的名字
  update_ui_config: (a) => ({
    kind: "tool",
    kindLabel: t("kind::界面"),
    name: a.action === "undo" ? t("撤回界面修改") : a.action === "reset" ? t("恢复团队默认界面") : a.scope === "team" ? t("修改团队默认界面") : t("修改界面"),
  }),
  // 学一下（server/learn/tool.ts）
  // 卡片标题不重复原文名（正文第一行就是「从「X」学到 N 条」）
  save_learnings: () => ({ kind: "tool", kindLabel: t("learn::学一下"), name: t("learn::记下学到的内容") }),
  enable_ontology_action: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("打开本体动作") }),
  // 按需同步（server/ontology/sync-tools.ts）
  sync_data: () => ({ kind: "ontology", kindLabel: t("本体"), name: t("同步数据到 Kumi") }),
  create_scenario: (a) => ({ kind: "ontology", kindLabel: t("本体"), name: str(a.name) ? t("新建场景本体「{name}」", { name: str(a.name) }) : t("新建场景本体") }),
  // 评审单（交互卡片 §6.2）
  start_review: () => ({ kind: "tool", kindLabel: t("评审单"), name: t("发起评审") }),
  run_skill_script: (a) => ({ kind: "script", kindLabel: t("脚本"), name: [str(a.name), str(a.path)].filter(Boolean).join(" / ") || t("执行技能脚本") }),
};

/** 平台内置的工具（有人话步骤名）：步骤行不跟原始参数（UX 审查 #5） */
export const isBuiltinTool = (toolName: string): boolean => toolName in BUILTIN;
/** 有步骤名的内置工具名（与 shared/tool-names.ts 的 BUILTIN_TOOL_NAMES 同一份，测试核对） */
export const builtinToolNames = (): string[] => Object.keys(BUILTIN);

/**
 * 步骤名已经用人话写清做了什么的本体类工具（本体构建、变更清单、检查与基准问题、导入、自动规则…）：
 * 步骤行不再跟一串原始参数（「changes: [{"op":…」「type: marketing_initiative」），参数留在展开后的「参数」里。
 */
export function stepNameSaysAll(toolName: string): boolean {
  const b = BUILTIN[toolName];
  if (!b) return false;
  const l = b({});
  return l.kind === "ontology" || l.kindLabel === t("本体");
}

/**
 * 确认卡标题（N9a-2）：服务端存下的工具标签（approval.name）是运行时写的中文；认得的工具（内置、本体、自动规则、本体动作）
 * 换成界面上的步骤名，跟着界面语言走。认不出的（系统集成、MCP、自定义工具）照用服务端的（那是用户起的名字）。
 */
export function localApprovalLabel<O extends { source: string | null; label: string }>(o: O, tool: string | undefined, args: Record<string, unknown>, label: Labeler, preview?: { component?: string; data?: unknown } | null): O {
  if (!tool) return o;
  // 保存本体变更：条数用确认卡清单里的（服务端合并同一类型的新增与加属性、去掉和草稿一样的），和正文「N 条变更」一致（走查 11 G3）
  const total = preview?.component === "ontology_changes" ? (preview.data as { counts?: { total?: unknown } } | undefined)?.counts?.total : undefined;
  if (tool === "save_ontology" && typeof total === "number") return { ...o, label: t("保存本体变更（{n} 条）", { n: total }) };
  // 本体动作：服务端写「本体动作 · 改预算」（动作名是用户写的），框架文字按界面语言
  if (isOntologyActionTool(tool)) {
    const prefix = "本体动作 · "; // i18n-ignore：服务端标签的固定前缀（server/ontology/action-tools.ts）
    return o.label.startsWith(prefix) ? { ...o, label: t("本体动作 · {name}", { name: o.label.slice(prefix.length) }) } : o;
  }
  // MCP 工具：服务端存的是「服务名 / 远端工具名」（ask_wiki_question），写成「服务名 · 工具标题」（界面扫描 M7：通知中心原样显示工具名）
  if (tool.startsWith("mcp_")) {
    const i = o.label.lastIndexOf(" / ");
    return i > 0 ? { ...o, label: `${o.label.slice(0, i)} · ${mcpToolTitle({ name: o.label.slice(i + 3) })}` } : o;
  }
  if (!(tool in BUILTIN)) return o;
  return { ...o, label: label(tool, args ?? {}).name };
}

export function createLabeler(resources: Resource[], mcpNames: Map<string, string> = new Map()): Labeler {
  const tools = new Map(
    resources.filter((r) => r.kind === "tool").map((r) => ["tool_" + r.id.slice(-12), r.name] as const),
  );
  const integrations = new Map(
    resources
      .filter((r) => r.kind === "integration")
      .flatMap((r) =>
        ((r.data as Partial<IntegrationConfig> | undefined)?.actions ?? []).map(
          (a) => [integrationToolName(r.id, a.name), { label: `${r.name} · ${a.title || a.name}`, integration: { id: r.id, name: r.name } }] as const,
        ),
      ),
  );
  const mcpServers = new Map(resources.filter((r) => r.kind === "mcp").map((r) => [r.id.slice(-8), r.name] as const));
  // 集成的 id / slug → 名字（步骤名不露出 integration_ee33… 这类标识）
  const integrationNames = new Map<string, string>();
  for (const r of resources.filter((x) => x.kind === "integration")) {
    integrationNames.set(r.id, r.name);
    const slug = (r.data as { slug?: unknown } | undefined)?.slug;
    if (typeof slug === "string" && slug) integrationNames.set(slug, r.name);
  }
  const integrationName = (v: unknown) => (typeof v === "string" ? integrationNames.get(v.trim()) : undefined);
  // 技能标识 → 显示名（SKILL.md 的一级标题）：步骤行写「技能 · 落地页诊断」，不写 landing-page-diagnosis（一致性审查附录 A-9）
  const skillNames = new Map(resources.filter((r) => r.kind === "skill").map((r) => [r.name, skillTitle({ name: r.name, title: (r.data as { title?: unknown } | undefined)?.title })] as const));
  return (toolName, args) => {
    if ((toolName === "load_skill" || toolName === "read_skill_file") && !BUILTIN_SKILL_TITLE[str((args ?? {}).name)]) {
      const title = skillNames.get(str((args ?? {}).name));
      if (title && toolName === "load_skill") return { kind: "skill", kindLabel: t("kind::技能"), name: title };
      if (title) return skillFileStep(title);
    }
    if (toolName === "get_integration" || toolName === "sample_source") {
      const name = integrationName((args ?? {})[toolName === "get_integration" ? "id" : "integration"]);
      if (name) return toolName === "get_integration" ? { kind: "tool", kindLabel: t("系统集成"), name: t("读取「{name}」", { name }) } : { kind: "ontology", kindLabel: t("本体"), name: t("取样「{name}」", { name }) };
    }
    const builtin = BUILTIN[toolName];
    if (builtin) return builtin(args ?? {});
    if (toolName.startsWith("int_")) {
      const hit = integrations.get(toolName);
      return hit ? { kind: "tool", kindLabel: t("系统集成"), name: hit.label, integration: hit.integration } : { kind: "tool", kindLabel: t("系统集成"), name: toolName };
    }
    // MCP：「服务名 · 工具名」；工具名还没算出来（或已不在服务的工具列表里）时先显示服务名，不显示内部名
    // 本体动作：执行后 model.ts 按结果换成「执行了「改预算」· 双 11 · 改了 1 项」
    if (isOntologyActionTool(toolName)) return { kind: "ontology", kindLabel: t("本体"), name: ontologyStepName(toolName, args ?? {}, undefined, locale())! };
    if (toolName.startsWith("mcp_")) return { kind: "mcp", kindLabel: "MCP", name: mcpNames.get(toolName) ?? mcpServers.get(toolName.slice(4, 12)) ?? toolName };
    return { kind: "tool", kindLabel: t("kind::工具"), name: tools.get(toolName) ?? toolName };
  };
}

type McpToolInfo = { name: string; title?: string; annotations?: { title?: string } };

/**
 * MCP 工具的显示名：服务给了标题（title，或 annotations.title）就用标题；
 * 没有就把工具名里的连字符、下划线换成空格（Get-Current-Account → Get Current Account）。
 */
export function mcpToolTitle(tool: McpToolInfo): string {
  const title = tool.title?.trim() || tool.annotations?.title?.trim();
  return title || tool.name.replace(/[-_]+/g, " ").trim() || tool.name;
}

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildMcpNameMap(
  resources: Resource[],
  digest: (s: string) => Promise<string> = sha256Hex,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    for (const r of resources) {
      if (r.kind !== "mcp") continue;
      for (const t of ((r.data as { tools?: McpToolInfo[] })?.tools ?? [])) {
        map.set("mcp_" + r.id.slice(-8) + "_" + (await digest(t.name)).slice(0, 8), `${r.name} · ${mcpToolTitle(t)}`);
      }
    }
  } catch {
    // 非安全上下文没有 crypto.subtle：退回显示内部名
  }
  return map;
}

/** 子 Agent 转发到顶层运行的事件，name 形如「子 Agent 名 · 标签」（m1-facts §2）。 */
export function splitForwardedName(name: string): { agent: string; name: string } | null {
  const i = name.indexOf(" · ");
  return i > 0 ? { agent: name.slice(0, i), name: name.slice(i + 3) } : null;
}
