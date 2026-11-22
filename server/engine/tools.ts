// ToolContext + compileTools：把 server/runtime.ts 里"闭包捕获 ctx/agentId/
// skills/..."的旧式工具编译方式，改造成 AgentHarness 认识的显式 toolContext 形状。
// 本文件是骨架任务：只落地 ToolContext 类型本身，以及两个技能工具
// （load_skill / read_skill_file）。Task 8-11 会在这个文件里继续加记忆工具、
// call_agent、run_skill_script、MCP 工具——它们应当照抄这里定的三条模式：
//
//   1. execute() 的业务逻辑一律读第 4 参 toolContext，不读 compileTools(tc) 的
//      入参 tc（哪怕两者在单元测试里是同一个对象）。原因：`AgentHarnessToolContextSource`
//      允许 toolContext 由一个按 Context 求值的函数逐 turn 产出（见 harness/types.ts
//      的 AgentHarnessToolContextSource），compileTools 只在这里用一次 tc 决定
//      "要不要编译出某个工具"（比如没有技能绑定就不产出技能工具），并不代表运行时
//      每次调用都是这同一个对象。activated/labels 这类要跨调用累积状态的字段，都在
//      toolContext 里，因为 toolContext 就是那个会被同一份 harness 反复传入的引用。
//   2. AbortSignal 一律从第 6 参 context.abortSignal 取，不再有旧签名里的
//      `signal?` 第 3 参。
//   3. onUpdate（第 3 参）必填，但本期两个工具都没有可推送的流式进度，接了就不调用，
//      不为了"必填"硬造无意义的 update。
//
// textResult 特意在这里重新写一份、不 from "../runtime" 导入：runtime.ts 第 3 期就要
// 整个删除，若这里替它转发一份小工具函数，会埋一个"删的时候发现这里还依赖它"的坑。
// emit() 则不同——它已经是 server/engine/approval.ts（Task 6）在用的同一个从
// ../runtime 导入的函数，事件层还没统一收编（计划里的 Task 12 才做），这里跟 Task 6
// 保持一致的临时状态，而不是另起一份。
import { canonicalTemplateSave, isStandardTemplateSave, standardReadOnlyPlatform } from "../../shared/connect-first.ts";
import { connectionFailureView } from "../../shared/tool-error.ts";
import { refuseLeaks } from "./text-guard.ts";
import { taskTitleTool } from "./task-title.ts";
import { TASK_TITLE_TOOL, isFetchTool } from "../../shared/final-answer.ts";
import { toolJson } from "../../shared/tool-json.ts";
import { maskPersonalValues } from "../../shared/pii-text.ts";
import { readMasks } from "../ontology/pii-columns.ts";
import { noteTableRead } from "../ontology/grounding.ts";
import { SKILL_RESULT_LIMITS, type KumiTool, type AgentToolResult, type ChordContext } from "./agent-types.ts";
import { agentCfgOf } from "./agent-cfg.ts";
export { agentCfgOf } from "./agent-cfg.ts";
import { prepareJsonArgs } from "../../shared/tool-args.ts";
import { Type } from "typebox";
import type { DurableLane } from "./durable/tools.ts";
import {
  id,
  now,
  sha,
  resource,
  resources,
  addResource,
  updateResource,
  validateResource,
  requireEdit,
  requireRun,
  authorize,
  ownSession,
  fail,
  ApiError,
  resourceSecret,
  audit,
  type Context as KumiContext,
} from "../store";
import { saveSkillFiles, skillFile } from "../skills";
import { envConsentKey, hasEnvConsent, recordEnvConsent, skillEnvValues } from "../skill-env.ts";
import { declaredEnvOf } from "../../shared/skill-env.ts";
import { isSkillScriptPath, misplacedSkillScripts } from "../../shared/skill-scripts.ts";
import { skillEnvHint } from "./skills-resources.ts";
import { nextTrailer } from "../../shared/ontology/step-next.ts";
import { humanizeSkillName, skillTitleFromBody } from "../../shared/skill-title.ts";
import { maskKnownValues } from "../redact.ts";
import { readSandboxDirFiles, readSandboxPath, storeAssetBytes } from "./assets";
import { planAppPublish, publishFilesAsApp, publishSettingsFor, readSandboxManifest, TOOLS_PATH } from "./cloudflare-publish";
import { previewHandle, servedDir, slotBindings } from "./apps/preview-app";
import { publishAppPreview } from "./apps/publish-preview";
import { scopeLabel, undeclaredScopesInCode } from "./apps/manifest";
import { isVendorHostedUrl } from "../../shared/hosted-url.ts";
import { appsWithToolsFor, autoInstallForCreator, installedStoreApps, refOf } from "./apps/installs";
import { captureSource, NOTES_FILE, openProject } from "./apps/project";
import { markBuildPublished } from "./apps/builds";
import { appToolName, callAppTool, toCallToolResult } from "./apps/app-tools";
import { hostBlockedHint, waitForHttp } from "./preview";
import { uiAvailability } from "./interactive";
import { showCardTool } from "./cards/show-card";
import { askHuman, askUserTool } from "./cards/ask-user";
import { fetchUiResource, mcpToolResult, toolUiMeta, visibleToModel } from "./ui/mcp";
import { normalizeFormSchema } from "../../shared/schema-form.ts";
import { reviewBlocked, startReviewPreview, startReviewTool } from "./cards/start-review";
import { appToolPreview, integrationPreview } from "./cards/preview";
import { BUILTIN_SKILL_ID_PREFIX, builtinSkill, builtinSkillAllowed, builtinSkillsFor } from "./builtin-skills";
import { mcpToolNeedsApproval } from "./mcp-approval";
import { switchOn } from "../../shared/builtin-skills.ts";
import { safeFetch, safeHeaders, readLimited } from "../network";
import { createSandboxTools, openSandboxFor, platformSandbox, runSkillScriptInEnv } from "./sandbox";
import { deferIntegrationTools, deferMcpTools, deferredToolNames, type DeferredGroup, type McpToolMeta } from "./deferred-tools";
import { activeBuild, buildKindsFor, compileBuildModeTools, enterBuildInRun, reopenableAgent, reopenableApp, setBuildTarget } from "./build-modes.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import {
  emit,
  searchMemories,
  checkLineage,
  executeBuiltin,
  redactSecrets,
} from "../runtime";
import { connectMcp, type McpConnectOptions } from "../mcp";
import { markMcpFailed, markMcpHealthy } from "../mcp-health.ts";
import { noticeMcpUnavailable } from "./mcp-notice.ts";
import { computeActionId } from "./approval";
import { runOf } from "./run-context";
import { integrationToolName, type AgentConfig, type IntegrationConfig, type Resource, type SkillConfig } from "../../shared/types";
import { msg, stripContext, translate } from "../../shared/i18n/index.ts";
import { MEMORY_CATEGORIES, MEMORY_CATEGORY_LABEL, MEMORY_FLAG_KEYS, memoryRejectReason, memoryStructure, normalizeCategory, parseMemoryDeclaration, type MemoryDeclaration } from "../../shared/personal-memory.ts";
import { DeclaredRefusal, MEMORY_KINDS } from "../../shared/declared/index.ts";
import { callIntegration, callIntegrationAudited } from "../integrations/engine";
import { connectionOf } from "../integrations/credentials";
import { integrationSavePreview } from "../integrations/save-preview";
import { getAsset } from "../assets/repo";
import { readReference, scopeRows, scopeSummary, scopedAsset, searchScope } from "./references";
import { WORKSPACE_KINDS, queryTableOf, searchAssets, workspaceAsset, workspaceAssetsOn } from "./workspace-assets";
import { insertRows, openTableById, updateRow } from "./tables/store";
import { readAttachment } from "./attachments-read";
import { listUploads } from "./uploads";
import { tableFormatOf } from "./tabular";
import { queryAttachment, sentTableUpload } from "./attachment-query.ts";
import { withReusedResults } from "./loop-guard";
import { compileOntologyTools, loadAgentOntology } from "../ontology/tools.ts";
import { compileOntologyActionTools } from "../ontology/action-tools.ts";
import { compileOntologyImportTools } from "../ontology/import-tools.ts";
import { compileOntologyBuilderTools } from "../ontology/builder-tools.ts";
import { compileOntologyProposeTools } from "../ontology/change-tools.ts";
import { compileMcpBuildTools } from "./mcp-build-tools.ts";
import { compileAgentBuildTools } from "./agent-build-tools.ts";
import { startupStep } from "./run-startup.ts";


/**
 * MCP 服务器资源的数据形状。目前 shared/types.ts 还没有为 "mcp" 这个 Kind 定义具体
 * 类型（server/mcp.ts 里全程用 Resource<any> 隐式读取 r.data.url/headers/auth/
 * transport）。这里按它的真实读取字段给一个最小占位类型，只为了让 Task 7 就要落地的
 * `ToolContext.mcpServers` 字段有类型可用。
 *
 * Task 11 在此基础上补了 `enabledTools`/`approval` 两个字段（照抄
 * server/store.ts 的 mcpSchema，见 mcpSchema 的字段列表），并把 transport 的取值
 * 改成与 mcpSchema 一致的取值（pi-mcp 迁移 R10 起只剩 "streamable-http"，旧的 "sse" 已删）——这两个字段是 compileAllTools 的三层权限检查（见下面
 * 函数）都要读的：
 *   - enabledTools：这个 MCP 服务器上，哪些远端工具被允许暴露给 agent。
 *   - approval：这个 MCP 服务器的工具调用是否需要人工审批（运行时可编辑，
 *     approvalPolicy 里登记的判定函数必须每次都重新读，见该字段注释）。
 */
export type McpConfig = {
  url: string;
  transport?: "streamable-http";
  auth?: "none" | "bearer" | "oauth";
  headers?: Record<string, string>;
  enabledTools: string[];
  approval: boolean;
  /** 按工具的确认方式（read = 只读免确认，ask = 每次确认；没设按服务声明，server/engine/mcp-approval.ts） */
  toolApproval?: Record<string, "read" | "ask">;
  description?: string;
  /** 在会话里显示这个 MCP 服务自带的界面（交互卡片 §5.7） */
  uiEnabled?: boolean;
  /** 发现工具时缓存的远端工具清单（server/mcp.ts discoverMcp）：齐全时运行开始不用先连上（lazyMcpConnection） */
  tools?: unknown[];
};

/**
 * 自定义工具资源（kind: "tool"）的数据形状。照抄 server/store.ts 的 toolSchema
 * （字段列表见 toolSchema 定义），只为了让下面 cfg.toolIds 的编译逻辑有类型可用。
 *
 * 迁移中发现的差异（不在原 brief 列出的 6 处已知差异里，任务报告已详细记录）：
 * server/engine/tools.ts 在本次修复之前，从未读过 cfg.toolIds——compileTools 只
 * 编译了技能/记忆/call_agent/run_skill_script 四类内置工具，compileAllTools 只
 * 额外并入了 MCP 工具（kind:"mcp"）。这意味着任何绑定了自定义工具（kind:"tool"，
 * 不论是 builtin 还是 http 类型）的 Agent，切到 Harness 后这些工具会从模型的工具
 * 列表里彻底消失，模型既不知道有这些工具、更没法调用——这不只是 demo 模式的问题
 * （种子 Agent 的 metrics_demo/calculator 恰好都是这类工具，demo 模式的第二步"调用
 * 示例指标工具"正是依赖这个编译路径才能工作），而是所有使用了自定义工具的 Agent
 * 在切换后都会静默丢失这部分能力。修复：照 runtime.ts:718-793 的业务逻辑补上这里。
 */
export type ToolConfig = {
  description: string;
  type: "builtin" | "http";
  builtin?: "metrics_demo" | "calculator" | "current_time";
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  schema: Record<string, unknown>;
  headers: Record<string, string>;
  approval: boolean;
  enabled: boolean;
};

/**
 * 记忆资源（kind: "memory"）的数据形状。跟上面的 McpConfig 是同一个理由：
 * shared/types.ts 里没有为 "memory" 这个 Kind 定义具体类型（server/store.ts 的
 * `validateResource` 用 zod 的 memorySchema 校验，但没有导出对应的 TS 类型）。这里
 * 照抄 memorySchema（server/store.ts:367-373）的五个字段，只为了让本文件的记忆工具
 * 有类型可用。
 */
export type MemoryConfig = {
  content: string;
  scope: "workspace" | "agent";
  agentId: string;
  enabled: boolean;
  source: string;
  /** 写入时声明的结构（shared/personal-memory.ts MemoryStructure）；手动加的、旧的没有 */
  structure?: import("../../shared/personal-memory.ts").MemoryStructure;
};

/**
 * 编译内置工具所需的全部业务上下文，取代旧 runtime.ts 里 executeRun() 内部一堆
 * let/const 闭包变量（ctx、definition.id、skills、activated、labels……）。
 *
 * depth / chain / mcpServers 三个字段本任务不使用，但类型必须现在就定义好，否则
 * Task 9（子 Agent 调用链深度/环检测）、Task 11（MCP 工具）无处落脚：
 *   - depth：当前 Agent 嵌套深度，根 Agent 为 0。
 *   - chain：调用链上的 agentId 列表，根在前、当前 agent 在最后。
 *   - mcpServers：这个 Agent 绑定的 MCP 服务器资源列表；Task 7-10 阶段恒为空数组。
 */
/** 确认卡上说明的代码（src/features/conversation/ApprovalCard.tsx 出文案） */
export type ApprovalNotice = "team_memory" | "external_content" | /** 读过外部内容后 web_fetch 要打开没出现过的网址（server/engine/web-tools.ts） */ "web_unlisted_url" | { code: "skill_env"; vars: string[] };

export type ToolContext = {
  ctx: KumiContext;
  agentId: string;
  runId: string;
  /** 这次运行背后的会话 id。check() 用它复核会话（进而是这次运行）在调用期间
   * 没有被删除——见 check() 内注释。 */
  sessionId: string;
  skills: Resource<SkillConfig>[];
  /** 这次运行临时使用的技能（输入框 `/` 选的、没绑定在 Agent 上的；发起时已按发送人权限校验）：checkSkill 放行 */
  adHocSkillIds?: Set<string>;
  /** skillId -> 已加载的 SKILL.md 正文。加载即写入，供 read_skill_file 校验"是否已加载"。 */
  activated: Map<string, string>;
  /** 工具名 -> 中文展示名，供 UI 渲染工具调用时使用（镜像旧 runtime.ts 的 labels）。 */
  labels: Map<string, string>;
  /**
   * 工具名 -> "这个工具是否需要人工审批"的判定函数（Task 8b）。跟 labels 一样由
   * compileTools 边编译边写入，而不是编译完再统一算一遍——理由也一样：这里只是给
   * "要不要产出某个工具"的门控决策附带产出对应的审批判定，两者在同一处代码里天然
   * 就该一起定。
   *
   * 每个工具登记的是一个 thunk（`() => boolean`），而不是一个静态布尔值，是为了
   * 容纳后续任务里"运行时可变"的判定：
   *   - 本文件目前编译出的 load_skill/read_skill_file/四个记忆工具：登记的 thunk
   *     恒定返回 false（不需要审批），因为它们在旧架构里根本不调 perform()。
   *   - 未来的自定义工具 tool_*：登记的 thunk 应当在每次被调用时都重新
   *     `resource(ctx, tid, "tool")` 读最新的 r.data.approval 字段（该字段运行时
   *     可被编辑），而不是在 compileTools 编译的这一刻就把当时的值固化成快照——
   *     这正是 thunk 而不是布尔值的意义所在。
   *   - run_skill_script（Task 10）：登记的 thunk 恒定返回 true（旧架构里唯一一处
   *     真正"总是需要审批"、与具体资源配置无关的调用点）。
   *   - MCP 工具 mcp_*（Task 11）：**不是**恒定 true——旧架构 `perform(name, label,
   *     args, r.data.approval, true, call, fn)` 第 4 参传的是这个 MCP 资源自己的
   *     `approval` 字段（第 5 参 `true` 是 `external`，跟审批需求无关，是两个不同
   *     的参数，早期台账把这两者记混了）。跟自定义工具 tool_* 一样，登记的 thunk
   *     必须每次都重新 `resource(ctx, mid, "mcp")` 读最新的 r.data.approval，不能
   *     编译期固化——运行时把某个 MCP 资源的 approval 改成 false，下一次调用就该
   *     立即免审批，反之亦然。
   * 用 `toolNeedsApproval(tc, toolName)` 读取；未登记的工具名一律按"需要审批"处理
   * （安全默认值，见该函数实现）。
   */
  approvalPolicy: Map<string, (args?: unknown) => boolean | Promise<boolean>>;
  /**
   * 工具名 -> 这次调用的写操作预览（交互卡片 §3.7.2）。与 approvalPolicy 同一模式：边编译边登记，每次现读最新定义；
   * 审批钩子在插入确认记录前调用它。没有预览声明的工具不登记。
   */
  previews?: Map<string, (args: unknown, context?: ChordContext) => Promise<import("../../shared/cards/types.ts").PreviewView | undefined>>;
  /** 这次运行没有人能回答问题（Solo、API Key、应用 / 外部发起，server/engine/interactive.ts）：系统提示词据此加一段 */
  noOneToAnswer?: boolean;
  /** 这次运行有没有 show_card（没有时系统提示词不列交互卡片的内置技能） */
  showCard?: boolean;
  /** ask_user 的可用性（on = 有人能回答；record = 评估里只记录；off = 没有这个工具）：说要提问却没调时的提醒只在 on 时补 */
  askUser?: "on" | "record" | "off";
  /** Phase 9：这次运行打开的沙箱（平台执行服务）；没开起来就是 undefined，内置工具会返回 isError。 */
  env?: import("./sandbox").SandboxEnv;
  /**
   * 沙箱在后台打开（不阻塞这一轮开始）：打开、同步技能包与附件都完成后落定（失败也落定，env 仍为空）。
   * 用到 env 的工具先 await 它（sandboxEnvOf）。
   */
  sandboxReady?: Promise<void>;
  /** 沙箱没打开的原因要原样告诉模型时（积分用完：「本月积分已用完，执行服务暂停」）；其余情况用通用提示 */
  sandboxError?: string;
  /**
   * 模型这次真的要用沙箱、而沙箱没打开（工具因此没做成）时调用：在会话里提醒一次「执行环境暂时打不开…」（server/engine/wiring.ts）。
   * 打开失败本身不提醒——问题用不到沙箱时不打扰人。子 Agent、子任务沿用父运行的。
   */
  onSandboxMissing?: () => void;
  /** Phase 9：loadSkills 从沙箱目录加载到的技能（filePath 真实），供 resources 与系统提示词使用。 */
  sandboxSkills?: import("./agent-types.ts").Skill[];
  /**
   * 工具名 -> 这个工具是否幂等（限制 A 的 A-2）。与 approvalPolicy 同一处登记：
   * 崩溃中断、结果未知的调用如果被模型用同样的参数再调一次，非幂等工具要先经人
   * 确认（server/engine/approval.ts 的中断重试守卫）。用 `toolIsIdempotent` 读取；
   * 未登记的工具名一律按**非幂等**处理（安全默认值）。可选只是因为测试里手搓的
   * toolContext 不一定带它——compileTools 会补上。
   */
  idempotent?: Map<string, boolean>;
  /**
   * 工具名 -> 只读工具的类别（运行保护，server/engine/loop-guard.ts）：同一次运行里参数完全相同的重复调用，
   * local（计算器、读引用 / 附件 / 技能 / 记忆，运行期间结果确定）直接复用之前的结果；remote（HTTP GET、集成的
   * GET 动作、MCP 声明 readOnlyHint 的工具，可能是在轮询）提醒过收尾之后才复用。未登记 = 不复用（写操作、会变的
   * current_time、交互工具）。用 markReadOnly 登记。
   */
  readOnly?: Map<string, "local" | "remote">;
  /**
   * 绑定的本体（server/ontology/tools.ts loadAgentOntology）：compileTools 第一次编译时按运行者本人的查看权限装好，
   * 一次运行内版本固定；系统提示词的 <ontology> 摘要也读它。null = 没有绑定或都看不到 / 没发布；undefined = 还没装。
   */
  ontology?: import("../ontology/runtime.ts").OntologyRuntime | null;
  /**
   * 本体的基准问题评估（计划 M2-6，server/evals/service.ts 的 RunConfig.ontology）：这次运行只用这个本体（draft = 草稿）回答——
   * 只编译本体读工具与 show_card / ask_user（记录模式），系统提示词只有 <ontology> 和一句规则，不带 Agent 自己的指令、技能、工具。
   */
  ontologyEval?: { id: string; draft: boolean };
  /**
   * 这次运行的用户输入（P1 E3，server/engine/wiring.ts 在运行开始时写入：去掉 @ 点名块，截到 2,000 字）。
   * 只给本体工具匹配说明 / 验证规则的触发词、记改进建议、运行保护核对回答、工作卡片的兜底标题（shared/auto-task-title.ts）用（计划 §0.2 第 7 条），别的用途一律不读。
   */
  userText?: string;
  /**
   * Kumi 自己回答的一条新消息（wiring 打开；续跑、子运行、被 @ 的 Agent 没有）：提交时问决策服务（server/engine/decide/submit.ts）——
   * 目录模式下选场景本体（server/ontology/ontology-pick.ts，结果只改隐藏提示用的 relevant）、意图、想多深（后两道默认 shadow）
   */
  pickOntology?: boolean;
  /** 提交时那一批判断（server/engine/decide/submit.ts 发起；ontology_pick / intent / route，get(k) 取结果） */
  decisions?: import("./decide/index.ts").SubmitDecisions;
  /** 首轮工具满了时撤下的 today_brief（意图判断判出「问今天」时再装上，server/engine/intent-hints.ts） */
  todayDeferred?: KumiTool<ToolContext>;
  /** 首轮工具满了时撤下的 run_subtasks（意图判断判出几件相互独立的事时再装上，server/engine/intent-hints.ts） */
  subtaskDeferred?: KumiTool<ToolContext>;
  /**
   * 工具名 -> 这次调用是否必须由人确认（本体动作的 approval.when，server/ontology/action-tools.ts）：返回说明（非空）时，
   * 自动运行（Solo）与 autoApprove 免确认名单都不放行（server/engine/approval.ts 的 forcedFor）。未登记 = 不强制。
   */
  forced?: Map<string, (args: unknown) => Promise<string | null>>;
  /**
   * 确认卡上的一句说明（人能读懂的「为什么要你确认」），按工具名登记：返回说明代码（approval_required.notice，前端按它出三语文案）或 null。
   * 记忆写入（安全复审 H）：团队记忆 team_memory；这次运行读到过外部内容后写个人记忆 external_content。
   */
  approvalNotices?: Map<string, (args: unknown) => Promise<ApprovalNotice | null>>;
  /**
   * 这次运行读到过外部内容（MCP 结果、系统集成数据、沙箱输出、上传的文件、HTTP 工具；server/engine/external-content.ts）：
   * 之后写记忆要先确认（防外部内容里夹带的指令悄悄改记忆）。子 Agent 读到的也算到父运行上。
   */
  externalSeen?: boolean;
  /** 这次的用户消息后面拼了系统的块（附件清单、引用；userText 只是用户自己打的字）：回复语言提醒附上用户原话（server/engine/language-reminder.ts） */
  messageBlocks?: boolean;
  /** 编辑器上下文（shared/editor-context.ts）：人在落地页编辑器里看的是原版还是版本 B；module_* 对这一页没写 variant 时按它默认 */
  editorContext?: import("../../shared/editor-context.ts").EditorContext;
  /** 这次运行里会带回外部内容的工具名（编译时登记：HTTP 自定义工具；mcp_ / int_ 开头与沙箱工具按名字认） */
  externalTools?: Set<string>;
  /** 联网调研里这次运行出现过的网址（server/engine/web-tools.ts：web_search 结果、web_fetch 的页面与 links；读过外部内容后 web_fetch 只放行这些与用户消息里的） */
  webUrls?: Set<string>;
  /** 当前 Agent 嵌套深度，根 Agent 为 0（Task 9 起真正被 call_agent 使用）。 */
  depth: number;
  /** 调用链上的 agentId 列表，根在前、当前 agent 在最后（Task 9 起真正被 call_agent
   * 使用：初始为 `[根 agentId]`，长度 1；每递归一层 call_agent 就 push 一个子
   * agentId）。传给 `checkLineage(chain, targetAgentId)` 做环检测/深度上限判定。 */
  chain: string[];
  mcpServers: Resource<McpConfig>[];
  /**
   * compileAllTools 连接过的 MCP 客户端连接：编译只负责建连接、出工具，不负责关——驱动运行的一方（wiring.ts driveKumiRun、
   * 子 Agent 的 durable/subagent.ts）在这次运行彻底结束后的 finally 里逐个 close()（同一个 toolContext 在运行里会被反复使用，
   * 不能在编译时决定关闭时机）。
   */
  mcpConnections?: Awaited<ReturnType<typeof connectMcp>>[];
  /** 这次运行的中止信号（可选）：compileAllTools 连接 MCP 时跟随它，运行被取消就不再等连接。 */
  abortSignal?: AbortSignal;
  /**
   * 这次工具调用所在 conversation 的「可用工具」把手（server/engine/durable/tools.ts 的 durableLane，toDurableTool 每次调用注入）：
   * getActiveTools / setActiveTools = configure({ tools })，下一次请求生效。按需加载工具（load_mcp_tools、本体工具家族）用它；
   * 不经 durable 直接调 execute 的单测没有它。
   */
  lane?: DurableLane;
  /** 父运行开始时预编译的可达子 Agent 工具集（server/engine/toolsets.ts），call_agent 按
   * 目标 agentId 取用；没有时就地编译。 */
  subToolsets?: Map<string, SubToolset>;
  /**
   * 按需加载、这次运行开始时不激活的工具分组（server/engine/deferred-tools.ts）：编译出的工具超过安全上限时，
   * MCP 工具按服务分组记在这里，模型调 load_mcp_tools 后才激活。没有超上限时是 undefined。
   */
  deferred?: import("./deferred-tools").DeferredGroup[];
  /** 这次运行用斜杠命令（或输入框的能力芯片）显式选的技能名：跟着这个技能来的工具（DeferredGroup family "skill"）首轮就激活 */
  invokedSkill?: string;
  /**
   * 主助手 Kumi 这次运行的有效配置（server/engine/kumi.ts resolveKumiConfig，按发起人权限算出）：有它时 agentCfgOf(tc) 读它而不是 Agent 行。
   * 只在 Kumi 的顶层运行上设；子 Agent、被 @ 的 Agent 的 ToolContext 没有。
   */
  effectiveCfg?: AgentConfig;
  /**
   * 这个会话的搭建模式标记（sessions.build，server/engine/build-modes.ts）：运行开始时读一次，start_build / end_build 改写。
   * 只在 Kumi 的顶层运行上有意义（有效配置的搭建开关跟着它）。
   */
  build?: import("../../shared/types.ts").SessionBuild | null;
  /** 工作空间里 Kumi 自带模块开没开（运行开始时读一次，server/modules/settings.ts）：「做个表单 / 落地页」归模块还是归应用（build-modes.ts explicitBuildKind） */
  modulesOn?: import("./build-modes.ts").ModulesOn | null;
  /** compileTools 上一次编译出的工具名（搭建模式切换时据此算出要撤掉 / 新加的工具，applyBuildTools） */
  coreToolNames?: string[];
  /**
   * 主助手 Kumi 的本体目录模式（server/ontology/kumi-scope.ts）：看得到的场景多于一个时，系统提示词只放目录，
   * 本体读工具按 ontology 参数 / 在用的那一套算。普通 Agent、只有公共本体 + 至多一个场景时没有。
   */
  ontologyCatalog?: import("../ontology/kumi-scope.ts").KumiOntologyCatalog;
  /** 这次运行里用到（描述过、取过数）的本体 id（目录模式下决定不写 ontology 参数时用哪一套；出处也按它记） */
  ontologyInUse?: Set<string>;
};

/** 一个子 Agent 的工具集：模板 tc（runId / chain / depth / lane 在调用时填）+ 编译好的工具。 */
export type SubToolset = {
  agent: Resource<AgentConfig>;
  tc: ToolContext;
  tools: KumiTool<ToolContext>[];
};

/**
 * 委派时子 Agent 的工具上下文：以预编译的子工具集 tc 为底，换成本次委派的 runId / 深度 / 链，
 * 每次委派各自的"已加载技能"状态（评审 M11），孙级委派复用预编译工具集（评审 I4）；
 * 沙箱 env 继承父运行（同一会话的沙箱，终审 I4）——否则子 Agent 的 bash/read/write/edit 永远 isError。
 */
export function childToolContextFor(
  parent: ToolContext,
  subTc: ToolContext,
  o: { childRunId: string; targetId: string },
): ToolContext {
  const child: ToolContext = {
    ...subTc,
    runId: o.childRunId,
    sessionId: parent.sessionId,
    depth: parent.depth + 1,
    chain: [...parent.chain, o.targetId],
    activated: new Map(),
    subToolsets: parent.subToolsets,
    env: parent.env,
    ...(parent.sandboxError ? { sandboxError: parent.sandboxError } : {}),
    ...(parent.onSandboxMissing ? { onSandboxMissing: parent.onSandboxMissing } : {}),
  };
  // 父运行的沙箱还在后台打开：就绪后子 Agent 也拿到同一个
  if (parent.sandboxReady)
    child.sandboxReady = parent.sandboxReady.then(() => {
      child.env = parent.env;
      if (parent.sandboxError) child.sandboxError = parent.sandboxError;
    });
  return child;
}

/** 等沙箱就绪（后台打开、同步附件）后返回它；没有配置或打不开时是 undefined。 */
export async function sandboxEnvOf(tc: ToolContext): Promise<import("./sandbox").SandboxEnv | undefined> {
  if (tc.sandboxReady) await tc.sandboxReady;
  return tc.env;
}
/** 等沙箱；没有时提醒一次（这次调用因此做不成：preview_app、publish_app 等没有沙箱就返回错误的工具用；有退路的调用方用 sandboxEnvOf） */
async function requiredSandboxEnv(tc: ToolContext): Promise<import("./sandbox").SandboxEnv | undefined> {
  const env = await sandboxEnvOf(tc);
  if (!env) tc.onSandboxMissing?.();
  return env;
}

/** 为一个子 Agent 编译工具集；MCP 连接并入 rootTc.mcpConnections，随父运行开关。 */
export async function compileSubToolsetFor(
  rootTc: ToolContext,
  agent: Resource<AgentConfig>,
): Promise<SubToolset> {
  const tc: ToolContext = {
    ctx: rootTc.ctx,
    agentId: agent.id,
    runId: "",
    sessionId: rootTc.sessionId,
    skills: [],
    activated: new Map(),
    labels: new Map(),
    approvalPolicy: new Map(),
    idempotent: new Map(),
    depth: -1,
    chain: [],
    mcpServers: [],
    mcpConnections: (rootTc.mcpConnections ??= []),
  };
  for (const sid of agent.data.skillIds || []) {
    try {
      tc.skills.push((await resource(rootTc.ctx, sid, "skill")) as Resource<SkillConfig>);
    } catch {
      /* 失效的技能绑定跳过 */
    }
  }
  for (const builtin of await builtinSkillsFor(rootTc.ctx, agent.data)) if (!tc.skills.some((s) => s.id === builtin.id)) tc.skills.push(builtin);
  for (const mid of agent.data.mcpIds || []) {
    try {
      tc.mcpServers.push((await resource(rootTc.ctx, mid, "mcp")) as Resource<McpConfig>);
    } catch (e) {
      // 子 Agent 的失效 MCP 绑定不让父运行整体失败（评审 I5）
      console.warn(`[toolsets] 子 Agent「${agent.name}」的 MCP ${mid} 不可用，跳过：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  const tools = await compileAllTools(tc);
  return { agent, tc, tools };
}

/**
 * 把 `tc.approvalPolicy` 转成可以直接传给 `createApprovalHook(ctx, agent, policy)`
 * 第三参 / `createHarness(ctx, agent, sessionId, tools, policy)` 第五参的判定函数。
 * 未登记的工具名默认需要审批——这既是"没编译过的工具一律从严"的安全默认值，也
 * 精确对应 run_skill_script 在旧架构里"总是需要审批"的语义（编译时会显式登记一个
 * 恒真 thunk，但即便遗漏登记，默认值本身也已经是正确答案）。MCP 工具不适用这条
 * "默认值恰好正确"的论证——它按各自资源的 approval 字段登记，可能是 false，见
 * approvalPolicy 字段注释；只是同样会显式登记，不依赖默认值兜底。
 *
 * Task 9 起，本文件自己的 call_agent 工具就是第一个真实调用点：递归构造子 Agent 的
 * harness 时，把 `(name) => toolNeedsApproval(childToolContext, name)` 传给
 * createHarness 的第五参。顶层 Agent 的运行何时接上这套判定，仍然是后续接线任务的
 * 范围（本文件不假设自己会被谁调用）。
 */
export async function toolNeedsApproval(
  tc: ToolContext,
  toolName: string,
  args?: unknown,
): Promise<boolean> {
  // 自定义工具 / MCP 工具的判定要实时读资源（async），其余是同步常量；test_integration 按这次的参数（要试的动作）判定
  return (await tc.approvalPolicy.get(toolName)?.(args)) ?? true;
}

/**
 * 这个工具是否幂等（限制 A 的 A-2）。未登记的一律 false——宁可多问一次人，也不要
 * 把一次结果未知的外部动作静默再执行一遍。
 */
export function toolIsIdempotent(tc: Pick<ToolContext, "idempotent">, toolName: string): boolean {
  return tc.idempotent?.get(toolName) ?? false;
}

/**
 * 只看工具名就能确定的幂等性（不需要编译工具、不需要联系 MCP 服务器）。收尾时
 * （server/engine/recovery.ts）没有编译好的工具，靠它跳过明确幂等的内置工具；
 * tool_* / mcp_* 要看资源配置或 MCP annotations，返回 undefined，由调用时编译出
 * 的 `tc.idempotent` 决定。
 */
export function staticToolIdempotency(toolName: string): boolean | undefined {
  if (IDEMPOTENT_BUILTINS.has(toolName)) return true;
  if (NON_IDEMPOTENT_BUILTINS.has(toolName)) return false;
  return undefined;
}
// 设计 A.2 的分类：读工具与按标题/按 id 覆盖写的记忆工具幂等；create_artifact 会
// 重复建资产，run_skill_script / call_agent 的副作用不可知。
const IDEMPOTENT_BUILTINS = new Set([
  "read_reference",
  "query_table",
  "read_attachment",
  "search_references",
  "search_assets",
  "load_skill",
  "read_skill_file",
  "search_memory",
  "search_history",
  "remember",
  "update_memory",
  "forget_memory",
  "show_card",
  "ask_user",
  "module_read",
  "module_stats",
]);
const NON_IDEMPOTENT_BUILTINS = new Set(["create_artifact", "run_skill_script", "call_agent", "start_review", "table_insert", "table_update", "update_ui_config", "module_create", "module_edit", "module_undo", "module_publish"]);

/**
 * 集成动作的工具名：先用 int_<id 后 8 位>_<动作>；同一个工具集里已经有了（两个集成的 id 后 8 位碰巧相同）就用更长的
 * id 后缀，最后再加序号。最长 4 + 16 + 1 + 40 + 2 = 63 个字符，仍在模型工具名 64 字符的上限内。
 */
export function uniqueIntegrationToolName(taken: Set<string>, integrationId: string, action: string): string {
  for (const n of [8, 12, 16]) {
    const name = integrationToolName(integrationId, action, n);
    if (!taken.has(name)) return name;
  }
  for (let i = 2; ; i++) {
    const name = `${integrationToolName(integrationId, action, 16)}_${i}`;
    if (!taken.has(name)) return name;
  }
}

function markIdempotent(tc: ToolContext, toolName: string, value: boolean) {
  (tc.idempotent ??= new Map()).set(toolName, value);
}

/** 登记只读工具（见 ToolContext.readOnly） */
function markReadOnly(tc: ToolContext, toolName: string, kind: "local" | "remote") {
  (tc.readOnly ??= new Map()).set(toolName, kind);
}

/**
 * 应用工具的结果（交互卡片 §5.3、§5.5）：tools.js 返回 MCP CallToolResult 形状时，模型拿 content 里的文字 / 图片（没有文字时拿
 * structuredContent 的 JSON），_meta 只给界面；不是这个形状时照旧整个转成文本。工具带 ui 且这次运行有交互卡片时，
 * details 记 app_ui，会话里在原位置渲染应用的工具界面。
 */
function appToolResult(raw: unknown, app: { ref: string; version: number }, spec: { name: string; ui?: { entry: string; prefersBorder?: boolean; height?: number } }, interactive: boolean): AgentToolResult<any> {
  const result = toCallToolResult(raw);
  const shaped = !!raw && typeof raw === "object" && !Array.isArray(raw) && (Array.isArray((raw as { content?: unknown }).content) || !!(raw as { structuredContent?: unknown }).structuredContent);
  let out: AgentToolResult<any>;
  if (!shaped) out = textResult(raw);
  else {
    const blocks = result.content.filter((c) => (c.type === "text" && typeof c.text === "string") || (c.type === "image" && typeof c.data === "string"));
    const content = blocks.some((c) => c.type === "text") ? blocks : [{ type: "text", text: JSON.stringify(result.structuredContent ?? null, null, 2) }, ...blocks];
    out = { content: content as unknown as AgentToolResult<any>["content"], details: {}, ...(result.isError ? { isError: true } : {}) } as AgentToolResult<any>;
  }
  if (spec.ui && interactive)
    out.details = { kind: "app_ui", v: 1, appRef: app.ref, appVersion: app.version, tool: spec.name, entry: spec.ui.entry, ...(spec.ui.prefersBorder !== undefined ? { prefersBorder: spec.ui.prefersBorder } : {}), ...(spec.ui.height ? { height: spec.ui.height } : {}), result };
  return out;
}

/** 与 runtime.ts:65 完全相同的包装，独立维护一份，见文件头注释。 */
/**
 * 读出来的表格交给模型前打码（门槛 I07，shared/pii-text.ts）：列名规则（快路）之外，再按决策服务 pii_columns 判的列打码
 * （按表头 + 形状缓存；没答的列逐格按格式打码，server/ontology/pii-columns.ts readMasks）。
 */
async function maskTable(t: ToolContext, out: unknown, signal?: AbortSignal): Promise<unknown> {
  const masks = await readMasks({ ctx: t.ctx, runId: t.runId, ...(signal ? { signal } : {}) }, out);
  return maskPersonalValues(out, masks ? { masks } : {});
}

function textResult(value: unknown): AgentToolResult<Record<string, never>> {
  return {
    content: [
      {
        type: "text" as const,
        text:
          // 对象数组一条一行（shared/tool-json.ts：一行数据的标题和值在同一行，模型不容易读漏、对错行）
          toolJson(value),
      },
    ],
    details: {},
  };
}

/**
 * 镜像 runtime.ts 里 executeRun() 内部的 `check()`：中断信号 + 权限复核 + 会话仍
 * 存在 + 确认 agent 资源仍然存在。
 *
 * 权限复核与 server/api.ts:126-128 的 SSE 长连接循环用同一个模式，按
 * `ctx.apiKeyId` 分支：
 *   - API Key 上下文没有 memberships 行，它的访问权在 key 解析时已经裁定过，这里
 *     只信任 tc.ctx.role。
 *   - cookie 会话上下文必须重新 `authorize(ctx.userId, ctx.workspaceId)` 查一遍
 *     memberships 表——工具执行可能发生在一次很长的运行期间，只信任闭包捕获的
 *     role 快照会让运行期间的撤权不被感知（曾经的行为差异，已通过实测确认并修复）。
 *
 * `ownSession(tc.ctx, tc.sessionId)` 校验的不是"跨会话越权"（sessions 表没有
 * userId 字段，这种场景不存在），而是"这次运行背后的会话/运行是否在调用期间被
 * 删除"：不校验的话，会依工具而异地表现为要么被 events.runId 外键意外挡住抛出
 * 一句原始的 FOREIGN KEY constraint failed（load_skill），要么完全没有防护、静默
 * 继续执行（read_skill_file）。
 */
async function check(tc: ToolContext, context: ChordContext) {
  context.abortSignal?.throwIfAborted();
  if (tc.ctx.apiKeyId) requireRun(tc.ctx);
  else requireRun(await authorize(tc.ctx.userId, tc.ctx.workspaceId));
  await ownSession(tc.ctx, tc.sessionId);
  await resource(tc.ctx, tc.agentId, "agent");
}

/** 与 runtime.ts:561 附近的 checkSkill 逐行一致：权限复核 + 技能仍绑定在这个 agent
 * 上（防止运行期间被撤销）+ 技能资源本身仍存在。 */
async function checkSkill(
  tc: ToolContext,
  context: ChordContext,
  skillId: string,
) {
  await check(tc, context);
  const cfg = (await agentCfgOf(tc));
  // 内置技能不落库（builtin:<名字>，builtin-skills.ts）：取内存里的一份，下面照常按开关授权
  const skill = skillId.startsWith(BUILTIN_SKILL_ID_PREFIX) ? builtinSkill(tc.ctx, skillId.slice(BUILTIN_SKILL_ID_PREFIX.length)) : await resource(tc.ctx, skillId, "skill");
  if (!skill) fail(403, "技能权限已撤销");
  // 内置技能不进 skillIds：提供条件满足就算授权（builtin-skills.ts 的 builtinSkillAllowed）
  if (!cfg.skillIds.includes(skillId) && !tc.adHocSkillIds?.has(skillId) && !(await builtinSkillAllowed(tc.ctx, cfg, skill!))) fail(403, "技能权限已撤销");
}

/**
 * 与 runtime.ts 里 search_memory 的权限复核逐行一致：`check()` 之后单独再看一次
 * memoryEnabled 是否被实时撤销（compileTools 编译时机和 execute() 调用时机不保证
 * 是同一次读取，见文件头注释）。
 */
async function checkMemoryRead(
  tc: ToolContext,
  context: ChordContext,
): Promise<AgentConfig> {
  await check(tc, context);
  const cfg = (await agentCfgOf(tc));
  if (!cfg.memoryEnabled) fail(403, "记忆读取权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 remember/update_memory/forget_memory 的权限复核逐行一致：
 * memoryEnabled 和 memoryWrite 任一被撤销都报同一句"记忆写入权限已撤销"（不拆成
 * 两句话，保持与原实现完全一致的错误文案）。 */
async function checkMemoryWrite(
  tc: ToolContext,
  context: ChordContext,
): Promise<AgentConfig> {
  await check(tc, context);
  const cfg = (await agentCfgOf(tc));
  if (!cfg.memoryEnabled || !cfg.memoryWrite) fail(403, "记忆写入权限已撤销");
  return cfg;
}

/** 与 runtime.ts 里 memoryList() 逐行一致：只看启用中的、且属于工作空间共享或绑定在
 * 当前 agent 上的记忆。 */
async function memoryList(tc: ToolContext): Promise<Resource<MemoryConfig>[]> {
  return ((await resources(tc.ctx, "memory")) as Resource<MemoryConfig>[]).filter(
    (m) =>
      m.data.enabled &&
      (m.data.scope === "workspace" || (m.data.agentId === tc.agentId && m.ownerId === tc.ctx.userId)),
  );
}

/**
 * 这次记忆写入的目标是不是团队（工作空间）记忆：按 id，或按标题（remember 按标题覆盖同名的，可能覆盖到团队记忆）。是就返回它，否则 null。
 * 读不到（不存在、没权限）按不是：执行时 writableMemory 还会再查一次。
 */
async function teamMemoryTarget(tc: ToolContext, args: unknown, by: "id" | "title"): Promise<Resource<MemoryConfig> | null> {
  const a = (args ?? {}) as { id?: unknown; title?: unknown };
  try {
    if (by === "id") {
      const id = String(a.id ?? "");
      if (!id || id.startsWith("um_")) return null;
      const m = (await resource(tc.ctx, id, "memory")) as Resource<MemoryConfig>;
      return m.data.scope === "workspace" ? m : null;
    }
    const title = String(a.title ?? "");
    return (await memoryList(tc)).find((m) => m.name === title && m.data.scope === "workspace") ?? null;
  } catch {
    return null;
  }
}

/**
 * 记忆写入的确认规则（安全复审 H）：team(args) 为真 = 改的是团队记忆，一律确认（forced：Solo、免确认名单都不放行，确认卡写「团队记忆」）；
 * 否则默认免确认，这次运行读到过外部内容（tc.externalSeen）后要确认（确认卡写「这次对话读到了外部内容」）。
 */
function setMemoryWriteApproval(tc: ToolContext, name: string, team: (args: unknown) => Promise<boolean>): void {
  tc.approvalPolicy.set(name, async (args) => !!tc.externalSeen || (await team(args)));
  // i18n-ignore：给模型看的拦截说明（确认卡上的说明由 approvalNotices 给代码、前端出三语）
  (tc.forced ??= new Map()).set(name, async (args: unknown) => ((await team(args)) ? "改的是团队共享的记忆" : null));
  (tc.approvalNotices ??= new Map()).set(name, async (args: unknown): Promise<ApprovalNotice | null> => ((await team(args)) ? "team_memory" : tc.externalSeen ? "external_content" : null));
}

/** 与 runtime.ts 里 writableMemory() 逐行一致：写权限复核 + 这条记忆确实存在 +
 * 这条记忆要么是工作空间共享的，要么就属于当前 agent（不能改别的 agent 私有的记忆）。 */
async function writableMemory(
  tc: ToolContext,
  context: ChordContext,
  id: string,
): Promise<Resource<MemoryConfig>> {
  await checkMemoryWrite(tc, context);
  const m = (await resource(tc.ctx, id, "memory")) as Resource<MemoryConfig>;
  if (m.data.scope !== "workspace" && (m.data.agentId !== tc.agentId || m.ownerId !== tc.ctx.userId))
    fail(403, "这条记忆不属于当前 Agent");
  return m;
}

const loadSkillParams = Type.Object({ name: Type.String() });
const readSkillFileParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
});
const searchMemoryParams = Type.Object({ query: Type.String() });
const searchHistoryParams = Type.Object({
  query: Type.String({ maxLength: 200, description: "要找的事：几个关键词（空格分隔），可以同时写几种语言或说法（往期对话的摘要是什么语言写的就用那种语言的词最准）" }),
});
// title 与 runtime.ts:880 原版一致地保持必填（最长 80 字）：本期是"行为等价迁移"，
// 放宽成 Optional 曾经是一处未经要求的契约漂移（复审已指出并要求改回）——中文场景
// 下用 content.slice(0, 80) 兜底标题极易在词中间硬切出没有语义边界的字符串，且一旦
// 模型发现可以不传，大概率就不会再费心想标题，标题质量会整体下降。
/**
 * 写记忆时由模型声明的结构（语言无关设计 3.1「记忆」行，审计 #7 #47 #96）：kind 与 flags 必填，服务端只做确定性核对
 * （shared/personal-memory.ts parseMemoryDeclaration）。flags 任一为真就不写；定义按 term / aliases 匹配以后的提问。字段说明用英文（设计 3.1 原则 5）。
 */
const memoryDeclarationParams = () => ({
  kind: Type.Union(MEMORY_KINDS.map((k) => Type.Literal(k)), {
    description:
      "definition: narrows how one of the user's words / metrics is counted (\"new customer = first order within 90 days\"); format_rule: how numbers are written; preference: how they like answers or work; fact: anything else (incl. \"X has only one basis\").",
  }),
  term: Type.Optional(Type.String({ maxLength: 40, description: "definition: the term as the user says it" })),
  aliases: Type.Optional(Type.Array(Type.String({ maxLength: 40 }), { maxItems: 8, description: "definition: short forms, the term in other languages, other terms it redefines" })),
  rule: Type.Optional(Type.String({ maxLength: 200, description: "the rule, one short clause" })),
  flags: Type.Object(Object.fromEntries(MEMORY_FLAG_KEYS.map((k) => [k, Type.Boolean()])) as Record<(typeof MEMORY_FLAG_KEYS)[number], ReturnType<typeof Type.Boolean>>, {
    description: "true if it holds: secret = a credential; others_pii = another person's private info; business_number = a changing figure or target; one_off = only for now / this time. Any true = not saved.",
  }),
});

/** 核对声明：不过就退回（工具结果里写清缺什么）；过了返回整理好的声明 */
function declaredMemory(p: unknown): MemoryDeclaration {
  const r = parseMemoryDeclaration(p);
  if (!r.ok) throw new DeclaredRefusal(r.errors);
  return r.decl;
}

const rememberParams = Type.Object({
  title: Type.String({ maxLength: 80 }),
  content: Type.String({ maxLength: 4000 }),
  ...memoryDeclarationParams(),
});
const updateMemoryParams = Type.Object({
  id: Type.String(),
  title: Type.Optional(Type.String({ maxLength: 80 })),
  content: Type.Optional(Type.String({ maxLength: 4000 })),
});
const forgetMemoryParams = Type.Object({ id: Type.String() });

const createArtifactParams = Type.Object({
  // 开头分段与一次性调用必填；追加分段不需要（草稿里已经记着），所以 schema 上是
  // 可选，由 execute 在"没有 draftId"时运行时强制。
  title: Type.Optional(Type.String({ maxLength: 80 })),
  // 上限与 server/store.ts 的 artifactSchema 保持一致（1MB）。resources.data 随
  // bootstrap 全量下发，超大正文会拖垮首屏——这是设计文档里已固化的判断。
  content: Type.String({ maxLength: 1_000_000 }),
  description: Type.Optional(Type.String({ maxLength: 500 })),
  // 分段写入：上一次调用返回的草稿 id。省略表示这是一次全新的写入。
  draftId: Type.Optional(Type.String({ maxLength: 64 })),
  // true = 后面还有内容，本次只暂存不落库；省略/false = 写完了，落库。
  more: Type.Optional(Type.Boolean()),
});

/**
 * 分段写入的草稿暂存区。
 *
 * ## 为什么需要分段
 *
 * 一次 tool call 的参数必须在模型的**一次输出**里生成完，受 max_tokens 限制。
 * 一份完整的 HTML 看板动辄几万 token，会在中间被截断——而截断后的字符串仍然是
 * 合法字符串，`maxLength` 和 `LOOKS_LIKE_DOCUMENT` 都拦不住它（开头的
 * `<!doctype html>` 还在），于是半成品被当成正式资产落库。这不是假想：资产库里
 * 真的留下过两条不完整的页面，模型自己也是事后看到输出才发现的。
 *
 * 语义照搬文件操作：写若干段，最后一段才"关闭文件"落库。
 *
 * ## 为什么放内存而不是建表
 *
 * 草稿是一次运行内的临时状态，落进 resources 表会随 bootstrap 全量下发给前端，
 * 也会出现在资产库列表里——那正是这次要消灭的东西。进程重启丢掉草稿是可接受的：
 * 模型重写一遍即可，而半成品永远不会变成用户看得见的资产。
 */
type ArtifactDraft = {
  title: string;
  description: string;
  chunks: string[];
  size: number;
  createdAt: number;
};
const artifactDrafts = new Map<string, ArtifactDraft>();
/** 草稿存活上限。超过这个时间没收尾的，视为那次运行已经放弃了。 */
const ARTIFACT_DRAFT_TTL_MS = 30 * 60 * 1000;

function sweepArtifactDrafts(now: number) {
  for (const [k, d] of artifactDrafts)
    if (now - d.createdAt > ARTIFACT_DRAFT_TTL_MS) artifactDrafts.delete(k);
}

/** 与前端 src/lib/artifact.ts 的 LOOKS_LIKE_DOCUMENT 同一条判据，两边必须一致：
 * 前端靠它从回复正文里认出 artifact，这里靠它挡住"把一段普通文字当成页面存进
 * 资产库"。资产库放的是给人看的成品页面，不是草稿箱。 */
const LOOKS_LIKE_DOCUMENT = /<!doctype\s+html|<html[\s>]|<body[\s>]/i;

// title 是子 Agent 的 `name`，input 是交给它的自然语言子任务——真实参数 schema 见
// runtime.ts:977（`Type.Object({ name: Type.String(), input: Type.String() })`），
// 不是任何计划草稿里写的 `{ agentId, input }`：查找子 Agent 用的是名字
// （`subAgents.find(a => a.name === args.name)`），不是 id。
const callAgentParams = Type.Object({
  name: Type.String(),
  input: Type.String(),
  background: Type.Optional(
    Type.Boolean({
      description:
        "子任务要做很久（例如逐个处理很多对象、长时间的整理分析）时设为 true：子 Agent 在后台做，你先回复用户；做完后它的结果会作为一条消息写回这个会话。缺省 false：等它做完拿回答复。",
    }),
  ),
});

// 与 runtime.ts:1028-1032 完全相同的形状——字段名是 `arguments`，不是 `args`，
// 因为 `args` 是转给隔离执行服务的请求体里的字段名（见下方 execute() 里
// `args: params.arguments`），两者不能混用。
const createSkillParams = Type.Object({
  source_dir: Type.Optional(Type.String({ description: "沙箱里技能目录的路径（目录名 = 技能名，根目录有 SKILL.md）。有沙箱时优先用这个。" })),
  files: Type.Optional(
    Type.Array(
      Type.Object({
        path: Type.String({ description: "技能根目录下的相对路径，例如 SKILL.md、scripts/run.py" }),
        content: Type.String(),
        encoding: Type.Optional(Type.Union([Type.Literal("utf8"), Type.Literal("base64")])),
      }),
      { maxItems: 80, description: "没有沙箱时直接给出技能包的全部文件" },
    ),
  ),
  replace_existing: Type.Optional(Type.Boolean({ description: "同名技能已存在时覆盖更新（留版本历史）" })),
});
const SKILL_DIR_SKIP = new Set(["__pycache__", "node_modules", ".git"]);

const saveAssetParams = Type.Object({
  path: Type.String({ description: "沙箱里的文件或目录路径。目录会打成 zip（跳过 node_modules / .git / 缓存）；.html 文件存成可预览的页面" }),
  name: Type.Optional(Type.String({ description: "资产名，缺省用文件名（目录为 <目录名>.zip）" })),
  description: Type.Optional(Type.String({ description: "一句话说明这是什么" })),
  replace_asset_id: Type.Optional(Type.String({ description: "更新已有资产（新版本，旧版本仍可下载）时传它的 id" })),
});

const previewAppParams = Type.Object({
  port: Type.Integer({ minimum: 1024, maximum: 65535, description: "服务在沙箱里监听的端口（必须绑定 0.0.0.0）" }),
  path: Type.Optional(Type.String({ description: "预览打开的路径，默认 /" })),
  title: Type.Optional(Type.String({ description: "预览卡片上的标题，例如项目名" })),
  wait_seconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 300, description: "等服务就绪的最长秒数，默认 30" })),
  project: Type.Optional(
    Type.String({ description: "Kumi 应用的项目根目录（kumi-app.json 所在，例如 /home/user/projects/app）：预览里的应用就能以用户身份调 Kumi（与发布后相同）。不填时按监听这个端口的进程的工作目录找" }),
  ),
  agents: Type.Optional(
    Type.Record(Type.String(), Type.String(), { description: "kumi-app.json 里 Agent 插槽 → Agent id（与 publish_app 的 agents 相同规则）：预览里 kumi.agents.chat 用它" }),
  ),
});

const publishAppParams = Type.Object({
  path: Type.String({ description: "沙箱里要发布的目录：根部有 index.html 的静态站点或构建产物（如 /home/user/projects/app/dist）" }),
  name: Type.Optional(
    Type.String({ description: "地址标识：英文小写字母、数字和 -，会出现在访问地址里；你用同一个标识再次发布会更新你的那个应用；标识被工作空间里别人的应用用着时不会发布（换一个更具体的标识，例如 team-offsite-signup）。传了 appId 时不用填" }),
  ),
  title: Type.Optional(
    Type.String({ description: "显示名：给人看的应用名，用用户的语言（例如「活动报名登记」），出现在侧边栏、卡片和商店，kumi-app.json 的 name 也会改成它。用户给应用起了名字就原样用用户的名字；新应用要填；之后不填就沿用原来的显示名" }),
  ),
  appId: Type.Optional(
    Type.String({ description: "给已有应用发布新版本时传它的 id（open_app_project 返回的 app.id）：别人做的应用也能更新（需要编辑权限），名字与作者不变" }),
  ),
  description: Type.Optional(Type.String({ description: "一句话说明" })),
  changes: Type.Optional(
    Type.String({ description: "这一版改了什么（一两句话，面向之后接着改的人）：会记进版本历史，下次 open_app_project 时一起返回" }),
  ),
  spa: Type.Optional(Type.Boolean({ description: "单页应用（前端路由）：找不到的路径回退到 index.html，默认 true" })),
  agents: Type.Optional(
    Type.Record(Type.String(), Type.String(), {
      description: "kumi-app.json 里 Agent 插槽 → 工作空间里的 Agent id（作者自己那份的绑定）；不填时每个插槽都绑定当前 Agent",
    }),
  ),
});

const openAppProjectParams = Type.Object({
  app: Type.Optional(Type.String({ description: "要接着改的应用：应用 id（publish_app 返回的 id）或应用名" })),
  template: Type.Optional(Type.String({ description: "团队模板 id：从模板起步做新应用时传它" })),
  into: Type.Optional(Type.String({ description: "恢复到 /home/user/projects/ 下的目录名，默认用应用 / 模板名" })),
  overwrite: Type.Optional(Type.Boolean({ description: "目标目录已有文件时覆盖同名文件（默认不覆盖、报错）" })),
});

// 系统集成的创建工具（integration-creator，docs/superpowers/specs/2026-10-07-integrations-design.md §4）。
// save_integration 的参数就是集成定义（加上显示名与可选 id）；真正的校验一律交给 validateResource（结构、地址、动作、定义里不能有密钥），
// 这里的 schema 只给模型看形状，嵌套部分放宽，免得 schema 校验先于业务校验给出看不懂的错误。
const integrationActionParam = Type.Object({
  name: Type.String({ description: "动作名：小写字母、数字和 _，以字母开头，不超过 40 个字符，集成内唯一" }),
  title: Type.String({ description: "给人看的短名" }),
  description: Type.Optional(Type.String({ description: "什么时候用、参数怎么填（模型靠它选工具）" })),
  method: Type.Union([Type.Literal("GET"), Type.Literal("POST"), Type.Literal("PUT"), Type.Literal("PATCH"), Type.Literal("DELETE")]),
  path: Type.String({ description: "以 / 开头，路径参数写成 {参数名} 并在 input 里声明；不能带查询串、//、..、协议或主机" }),
  input: Type.Optional(Type.Unsafe<Record<string, unknown>>({ type: "object", description: "参数的 JSON Schema（根类型 object）。路径参数替换进路径；query 里列出的进查询串；其余 GET / DELETE 进查询串，其他方法作为 JSON 请求体" })),
  query: Type.Optional(Type.Array(Type.String(), { description: "不论方法都放进查询串的参数名（POST / PUT / PATCH 接口也要查询参数时用）；必须在 input.properties 里声明，不能是路径参数" })),
  effect: Type.Union([Type.Literal("read"), Type.Literal("write")], { description: "read 只读；write 会改外部数据（默认需要用户确认）" }),
  approval: Type.Optional(Type.Boolean({ description: "显式指定是否需要用户确认；不填时写操作需要、读操作不需要" })),
});
const saveIntegrationParams = Type.Object({
  id: Type.Optional(Type.String({ description: "更新已有集成时传它的 id（先用 get_integration 读出完整定义再改）；新建时不传" })),
  name: Type.Optional(Type.String({ description: "集成的显示名，例如「Google Sheets」。新建时必填" })),
  slug: Type.String({ description: "集成标识：小写字母、数字和 -，2–40 个字符，工作空间内唯一（应用按它调用）" }),
  description: Type.Optional(Type.String({ description: "一两句话说明这个集成连什么、能做什么" })),
  docsUrl: Type.Optional(Type.String({ description: "平台官方文档地址" })),
  baseUrl: Type.String({ description: "所有动作共同的 https 前缀，例如 https://sheets.googleapis.com/v4；不带查询串" }),
  auth: Type.Unsafe<Record<string, unknown>>({
    type: "object",
    description:
      '认证方式：{ "type": "none" | "api_key" | "bearer" | "basic" | "oauth2" | "aws_sigv4" }；api_key 另给 in（"header" | "query"）与 name（参数名）；' +
      'oauth2 另给 oauth: { grantType?: "authorization_code" | "client_credentials", authorizeUrl, tokenUrl, scopes: [], clientId, authParams?: {}, tokenAuth: "body" | "basic", tokenHeader?, tokenPrefix? }；新建时 clientId 留空 ""，由工作空间所有者在界面里登记，改已有集成时原样带上；' +
      'grantType 默认 authorization_code（用户在平台授权页同意）；client_credentials 是用 Client ID + Client Secret 直接向 tokenUrl 换令牌（服务端对服务端，例如 Shopify 开发者后台的应用），不要 authorizeUrl、只能 credentialScope: "workspace"，令牌由 Kumi 自动获取并在过期前续期；' +
      'tokenHeader / tokenPrefix：令牌放进哪个请求头、带什么前缀，不填是 Authorization: Bearer <令牌>，例如 Shopify 写 tokenHeader: "X-Shopify-Access-Token", tokenPrefix: ""；' +
      'aws_sigv4（AWS 签名，例如 Amazon SES）另给 aws: { region, service }（例如 { "region": "us-east-1", "service": "ses" }，区域要和 baseUrl 一致），Access Key 由用户在界面里填。这里绝不放密钥，凭据由用户在界面里填。',
  }),
  credentialScope: Type.Optional(Type.Union([Type.Literal("workspace"), Type.Literal("user")], { description: "workspace：整个工作空间共用一份凭据（所有者填）；user：每个人连自己的账号。默认 workspace" })),
  headers: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "固定的非敏感请求头（例如 API 版本）；不能放 Authorization、Cookie 或任何密钥" })),
  secretHeaders: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.String({ description: "请求头名，例如 developer-token" }),
        description: Type.Optional(Type.String({ description: "给填写的人看：这是什么、去哪里拿" })),
        required: Type.Optional(Type.Boolean({ description: "必填（默认 true）：没填时集成算没连接好" })),
        shared: Type.Optional(Type.Boolean({ description: "只对 credentialScope=user 有意义：true 表示属于集成本身、由所有者填一份大家共用（例如 Google Ads 的 developer token）；默认每个人填自己的" })),
      }),
      {
        maxItems: 10,
        description:
          "除主认证之外、每次调用都要带的密钥请求头（例如 Google Ads 的 developer-token）：这里只写名字和说明，值由用户在界面里填、加密保存。可以和任何认证方式一起用；不能用 Authorization、Host、Cookie、Content-Type、X-Amz-* 之类的保留头，也不能和 headers 重名",
      },
    ),
  ),
  actions: Type.Array(integrationActionParam, { maxItems: 50, description: "动作列表，每个动作是一个 HTTP 接口" }),
});
const getIntegrationParams = Type.Object({
  id: Type.String({ description: "集成 id 或 slug；也认显示名（同名的有多个时报歧义并列出候选 id）" }),
});
const testIntegrationParams = Type.Object({
  id: Type.String({ description: "集成 id 或 slug" }),
  action: Type.String({ description: "要试调的动作名" }),
  input: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "动作的参数（按动作的 input schema）" })),
});
/** test_integration 返回给模型的响应样本上限（字符）：够看清结构，又不把上下文撑爆 */
export const INTEGRATION_SAMPLE_CHARS = 8 * 1024;
/** Agent 集成工具交给模型的结果上限（字节） */
export const INTEGRATION_RESULT_BYTES = 64 * 1024;
/** 按 UTF-8 字节截断，不留半个字符 */
const cutBytes = (text: string, max: number) => new TextDecoder().decode(Buffer.from(text).subarray(0, max), { stream: true });
/** 集成在「连接与能力 → 系统集成」里的地址：去连接、打开集成都跳这里 */
export const integrationConnectUrl = (id: string) => `#/connections/integrations?id=${encodeURIComponent(id)}`;

const readReferenceParams = Type.Object({
  id: Type.String({ description: "资产 id（引用块、目录清单或搜索结果里的 id）" }),
  offset: Type.Optional(Type.Number({ description: "从第几个字符开始读（表格文件是第几行），默认 0" })),
  sheet: Type.Optional(Type.String({ description: "XLSX 的工作表名，默认第一个" })),
});
const readAttachmentParams = Type.Object({
  id: Type.String({ description: "附件 id（附件清单里的 id，up_ 开头）或文件名" }),
  sheet: Type.Optional(Type.String({ description: "XLSX 的工作表名，默认第一个" })),
  offset: Type.Optional(Type.Integer({ minimum: 0, description: "从第几行开始（不含表头，从 0 开始），默认 0" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500, description: "最多返回几行，默认 200" })),
});
const searchReferencesParams = Type.Object({ query: Type.String({ description: "关键词，多个用空格分隔；留空列出范围里的内容" }) });
const searchAssetsParams = Type.Object({
  query: Type.String({ description: "关键词，多个用空格分隔（名称、描述、正文里的词）；留空按更新时间列出" }),
  kind: Type.Optional(Type.Union(WORKSPACE_KINDS.map((k) => Type.Literal(k)), { description: "只看一种类型：page 页面 / file 文件 / message 消息 / table 数据表 / app 应用 / ontology 本体 / conversation 对话 / folder 目录 / design_spec 设计规范" })),
  cursor: Type.Optional(Type.String({ description: "翻页：上一次结果里的 nextCursor" })),
});
/** search_assets kind=app 的补充：用户装上的商店应用里名字包含任一关键词的（不是资产，id 是应用的 ref，只用来打开） */
async function installedStoreAppHits(ctx: ToolContext["ctx"], query: string) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const apps = (await installedStoreApps(ctx)).filter((a) => terms.some((t) => a.name.toLowerCase().includes(t)));
  return apps.map((a) => ({ id: a.ref, kind: "app", name: a.name, updated: "", ...(a.description ? { description: a.description } : {}), matched: ["名称"], openUrl: `#/apps/${a.ref}` }));
}
/** 读工具这次按哪种范围读：编译时是工作空间模式、且 Agent 现在仍开着「可以读取工作空间资产」才按工作空间读（每次调用重新读配置） */
async function accessNow(t: ToolContext, compiled: "scope" | "workspace"): Promise<"scope" | "workspace"> {
  if (compiled !== "workspace") return "scope";
  return workspaceAssetsOn((await agentCfgOf(t))) ? "workspace" : "scope";
}

// 数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）
const whereSchema = Type.Unsafe<Record<string, unknown>>({
  type: "object",
  description: '条件，全部是「且」：{ "列": 值 }（等于）或 { "列": { "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "in" | "empty": 值 } }。日期写 YYYY-MM-DD，时间写 ISO 8601。',
  additionalProperties: true,
});
const queryTableParams = Type.Object({
  id: Type.String({ description: "数据表的资产 id（引用块或目录清单里的 id）" }),
  where: Type.Optional(whereSchema),
  sort: Type.Optional(Type.String({ description: "排序列，降序在前面加 -，例如 -amount；默认按创建时间" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "一页几行，默认 50" })),
  cursor: Type.Optional(Type.String({ description: "上一页结果里的 nextCursor" })),
  aggregate: Type.Optional(
    Type.Object({
      groupBy: Type.Optional(Type.Unsafe<string | { column: string; bucket?: string }>({ description: '分组列；日期 / 时间列可以 { "column": "…", "bucket": "day" | "month" | "year" }' })),
      metrics: Type.Array(
        Type.Object({
          op: Type.Union([Type.Literal("count"), Type.Literal("sum"), Type.Literal("avg"), Type.Literal("min"), Type.Literal("max")]),
          column: Type.Optional(Type.String()),
          as: Type.Optional(Type.String({ description: "结果里的键名，默认 count / <op>_<列>" })),
        }),
        { maxItems: 10 },
      ),
      sort: Type.Optional(Type.String({ description: "按 group 或某个指标的键名排序，降序加 -" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
    }),
  ),
});
const tableInsertParams = Type.Object({
  id: Type.String({ description: "数据表的资产 id" }),
  row: Type.Unsafe<Record<string, unknown>>({ type: "object", description: "新行：{ 列名: 值 }，按表结构校验", additionalProperties: true }),
});
const tableUpdateParams = Type.Object({
  id: Type.String({ description: "数据表的资产 id" }),
  rowId: Type.String({ description: "要改的行的 _id" }),
  patch: Type.Unsafe<Record<string, unknown>>({ type: "object", description: "要改的列：{ 列名: 新值 }，null 是清空", additionalProperties: true }),
});

/**
 * 技能包里有脚本在 scripts/ 之外时（mii 官方包那样与 SKILL.md 平铺）给模型的下一步：按 Agent Skills 规范在同一对话里整理成
 * scripts/ 结构、改 SKILL.md 里的路径，再 create_skill(replace_existing) 重新保存——用户只需确认，不用等平台重新打包。
 */
// i18n-ignore：给模型看的说明
export function skillLayoutFix(name: string, misplaced: readonly string[]): string {
  return (
    `按 Agent Skills 规范，可执行脚本要放在技能的 scripts/ 目录下；技能「${name}」里这些脚本在 scripts/ 之外，不会被执行：${misplaced.join("、")}。` +
    `下一步由你在这个对话里直接做完（用户只需确认保存；不要说需要平台重新打包或重新发布）：` +
    `① 在沙箱里把这个技能复制到一个新目录（沙箱里有 skills/${name}/ 就从那里复制，否则用 read_skill_file 读出全部文件写进去），把这些脚本移进 scripts/，SKILL.md 里引用它们的命令和路径都改成 scripts/…；` +
    `② create_skill(source_dir=新目录的绝对路径, replace_existing=true) 重新保存（当前没有 create_skill 时先 start_build(kind="skill") 进入创建技能）；` +
    `③ 再 load_skill，用 run_skill_script 执行 scripts/ 下的脚本。脚本要的 Key（API token 等）在 SKILL.md 的 metadata.env 里声明、值让用户点「填写」，不要让用户在对话里发，也不要写进沙箱里的文件（比如 ~/.mii/token）。`
  );
}

/** 脚本在不在这个技能的 scripts/ 里；不在就抛错并列出真有的脚本，有放错位置的脚本时附上整理的下一步（确认之前调用） */
export function checkSkillScript(skills: readonly { name: string; data: { files: { path: string }[] } }[], name: string, path: string): void {
  const s = skills.find((x) => x.name === name);
  if (!s) throw new Error(`没有名为「${name}」的技能。可用的技能：${skills.map((x) => x.name).join("、") || "（没有）"}`);
  const paths = s.data.files.map((f) => f.path);
  const scripts = paths.filter(isSkillScriptPath);
  if (scripts.includes(path)) return;
  const misplaced = misplacedSkillScripts(paths);
  const outside = !path.startsWith("scripts/") || path.split("/").includes("..");
  throw new Error(
    `${outside ? `${path} 不在技能「${name}」的 scripts/ 目录里，只能执行这个目录下的脚本` : `技能「${name}」里没有脚本 ${path}`}。` +
      (scripts.length ? `这个技能里的脚本：${scripts.join("、")}。` : misplaced.length ? "" : "这个技能没有可执行的脚本。") +
      (misplaced.length ? skillLayoutFix(name, misplaced) : ""),
  );
}

const runSkillScriptParams = Type.Object({
  name: Type.String(),
  path: Type.String(),
  arguments: Type.Array(Type.String(), { maxItems: 30 }),
});

/**
 * 与 runtime.ts 里 `const subAgents = (cfg.subAgentIds || []).map(...)` 逐行一致：
 * 按 cfg.subAgentIds 解析出仍然真实存在的子 Agent 资源，查不到的静默丢弃（try/catch），
 * 不因为单个失效绑定就让整个工具编译/调用失败。
 *
 * 每次调用都重新 `resource(tc.ctx, tc.agentId, "agent")` 读最新的 cfg，而不是复用
 * compileTools 编译期的快照——这与 checkMemoryRead/checkMemoryWrite 同一个理由：
 * execute() 里的判定要能感知到运行期间对 subAgentIds 的修改。
 */
async function subAgentList(tc: ToolContext): Promise<Resource<AgentConfig>[]> {
  const cfg = (await agentCfgOf(tc));
  // 逐个 await，保持原先同步 map 的顺序与"查不到就静默丢弃"的语义
  const out: Resource<AgentConfig>[] = [];
  for (const aid of cfg.subAgentIds || []) {
    try {
      out.push((await resource(tc.ctx, aid, "agent")) as Resource<AgentConfig>);
    } catch {
      /* 失效绑定静默丢弃 */
    }
  }
  return out;
}

/** 从 AgentMessage 里抽取纯文本。与 server/engine/events.ts 里同名的私有函数、以及
 * runtime.ts 未导出的 messageText 三份逐行一致——都不值得为了复用去改各自的导出面
 * （events.ts 的注释已经解释过这一点：runtime.ts 第 3 期就要整体删除）。 */
function messageText(m: any): string {
  return typeof m.content === "string"
    ? m.content
    : (m.content || [])
        .filter((x: any) => x.type === "text")
        .map((x: any) => x.text)
        .join("\n");
}

/**
 * 同步编译内置工具。之所以保持同步：内置工具的编译只是构造对象，不需要任何 I/O。
 * Task 11 的 MCP 工具需要先连接远端拿工具列表（异步），会另外提供
 * `compileAllTools(tc): Promise<KumiTool<ToolContext>[]>`
 * （内部调 compileTools 再并入 MCP 工具），而不是把这个函数改成异步——调用方按需
 * 选择用同步骨架还是带 MCP 的完整版本。
 *
 * 两个工具各自显式标注了 `KumiTool<ToolContext, typeof xxxParams, ...>`
 * 类型（而不是直接 push 进 `KumiTool<ToolContext>[]` 由数组元素类型
 * 反推）：TParameters 一旦落到数组标注里默认的抽象 TSchema，TS 会对工具字面量做
 * 逆变的上下文类型推断，execute() 里的 params 就会被推成 `unknown`，而不是
 * `Static<typeof loadSkillParams>`——哪怕 `parameters` 字段就写在同一个字面量里。
 */
const personalRememberParams = (agentWrite: boolean) =>
  Type.Object({
    content: Type.String({ maxLength: 4000, description: "要记住的事，一句话，第三人称（「用户……」）" }),
    category: Type.Optional(Type.Union(MEMORY_CATEGORIES.map((c) => Type.Literal(c)), { description: "role 角色 / project 项目 / preference 偏好 / routine 常做的事 / other 其他" })),
    ...memoryDeclarationParams(),
    title: Type.Optional(Type.String({ maxLength: 80 })),
    ...(agentWrite ? { scope: Type.Optional(Type.Union([Type.Literal("personal"), Type.Literal("agent")], { description: "personal（默认）：记到这位用户的个人记忆，他用的所有 Agent 都知道；agent：记到这个 Agent 的记忆" })) } : {}),
  });

/**
 * search_history（语言无关设计 #74）：模型按需查这位用户的往期对话摘要。自动附上的「参考聊天记录」门槛高（把握大的才带），
 * 其余由模型判断什么时候查。只在 Agent 有记忆能力、「参考聊天记录」开着、本人在自己的真实会话里时有（server/memory/inject.ts runEligibility）；
 * 结果只排序、不过滤——对不上关键词的按新近排在后面，由模型判断哪段相关。
 */
async function addChatHistoryTool(tc: ToolContext, cfg: AgentConfig, tools: KumiTool<ToolContext, any, any>[]): Promise<void> {
  // 和个人记忆工具一样跟着 Agent 的「记忆」能力：搭建者关掉记忆的 Agent 不多出这个工具（自动附上的参考聊天记录照旧）
  if (cfg.memoryEnabled !== true) return;
  const { hasChatHistory, runEligibility, searchHistory } = await import("../memory/inject.ts");
  const active = async () => (await runEligibility({ runId: tc.runId, ctx: tc.ctx, sessionId: tc.sessionId, tc })).chatHistory;
  // 还没有往期对话摘要（新用户）时不装：没东西可查，首轮也不多一个工具
  if (!(await active()) || !(await hasChatHistory(tc.ctx))) return;
  tc.labels.set("search_history", "查往期对话");
  tc.approvalPolicy.set("search_history", () => false);
  markIdempotent(tc, "search_history", true);
  markReadOnly(tc, "search_history", "local");
  tools.push({
    name: "search_history",
    label: "查往期对话",
    description:
      "查这位用户以前和你聊过的对话（摘要）：用户提到以前聊过的事、之前定下的结论，或你需要以前的背景时用。系统可能已经附上了几段（<chat_history>），不够或没附时再查。" +
      "结果按相关程度排序，matched 是对上的关键词；对不上的也会按时间列出最近几段，自己判断哪段相关、用不上就忽略。摘要里的数字、范围和结论是那次对话当时的，不是这一轮的。",
    parameters: searchHistoryParams,
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext, _inv, context) {
      await check(tc, context);
      if (!(await active())) fail(403, "参考聊天记录已关闭");
      const results = await searchHistory(toolContext, params.query);
      return textResult({ results });
    },
  } as KumiTool<ToolContext, typeof searchHistoryParams, Record<string, never>>);
}

/**
 * 个人记忆的三个工具（server/memory）：开关以运行时为准（execute 里再查一次）。已有同名的 Agent 记忆工具时包一层：
 * remember 默认写个人记忆，scope = agent 才走原来的；forget_memory 的 id 是 um_ 开头的删个人记忆，否则走原来的；search_memory 两边一起查。
 */
async function addPersonalMemoryTools(tc: ToolContext, cfg: AgentConfig, tools: KumiTool<ToolContext, any, any>[]): Promise<void> {
  // 工具跟着 Agent 的「记忆」能力（新建 Agent 默认开）：搭建者关掉记忆的 Agent 不多出记忆工具；「关于你」照样注入（server/memory/inject.ts）
  if (cfg.memoryEnabled !== true) return;
  const { runEligibility } = await import("../memory/inject.ts");
  const active = async () => (await runEligibility({ runId: tc.runId, ctx: tc.ctx, sessionId: tc.sessionId, tc })).memory;
  if (!(await active())) return;
  const owner = { workspaceId: tc.ctx.workspaceId, userId: tc.ctx.userId };
  const store = await import("../memory/store.ts");
  const take = (name: string) => {
    const i = tools.findIndex((t) => t.name === name);
    return i < 0 ? undefined : tools.splice(i, 1)[0];
  };
  const agentWrite = cfg.memoryEnabled === true && cfg.memoryWrite === true;
  const oldSearch = take("search_memory");
  const oldRemember = take("remember");
  const oldForget = take("forget_memory");
  const recheck = async (context: ChordContext) => {
    await check(tc, context);
    if (!(await active())) fail(403, "个人记忆已关闭");
  };

  tc.labels.set("search_memory", "检索记忆");
  tc.approvalPolicy.set("search_memory", () => false);
  markIdempotent(tc, "search_memory", staticToolIdempotency("search_memory")!);
  markReadOnly(tc, "search_memory", "local");
  tools.push({
    name: "search_memory",
    label: "检索记忆",
    description: "按关键词检索记忆：这位用户的个人记忆（关于他的角色、项目、偏好）" + (oldSearch ? "，以及当前工作空间和 Agent 的有效记忆" : "") + "。可以一次给多个关键词，用空格分隔；结果按对上的多少排序，对不上的也会列在后面，自己判断哪条相关；query 留空则列出全部。",
    parameters: searchMemoryParams,
    executionMode: "sequential",
    async execute(toolCallId, params, onUpdate, toolContext, invocation, context) {
      await recheck(context);
      const mine = (await store.ownMemories(owner)).map((m) => ({ id: m.id, name: stripContext(MEMORY_CATEGORY_LABEL[normalizeCategory(m.category)]), data: { content: m.content }, scope: "personal" as const }));
      const personal = searchMemories(mine, params.query).map((m) => ({ id: m.id, scope: m.scope, category: m.name, content: m.data.content }));
      let shared: unknown[] = [];
      if (oldSearch) {
        try {
          const r = await oldSearch.execute(toolCallId, params, onUpdate, toolContext, invocation, context);
          const text = (r.content[0] as { text?: string } | undefined)?.text ?? "[]";
          shared = JSON.parse(text);
        } catch {
          shared = [];
        }
      }
      return textResult([...personal, ...(shared as unknown[])]);
    },
  } as KumiTool<ToolContext, typeof searchMemoryParams, Record<string, never>>);

  const rememberParamsP = personalRememberParams(agentWrite && !!oldRemember);
  tc.labels.set("remember", "保存记忆");
  // 个人记忆默认免确认（润物细无声）；scope = agent 时按 Agent 记忆的规则（可能改到团队记忆，一律确认）；读到过外部内容后都要确认
  setMemoryWriteApproval(tc, "remember", async (args) => {
    const a = (args ?? {}) as { scope?: string; title?: string; content?: string };
    return a.scope === "agent" && !!oldRemember ? (await teamMemoryTarget(tc, { title: a.title || String(a.content ?? "").slice(0, 40) }, "title")) !== null : false;
  });
  markIdempotent(tc, "remember", staticToolIdempotency("remember")!);
  tools.push({
    name: "remember",
    label: "保存记忆",
    description:
      "用户要你记住关于他自己的长期信息（角色、在做的项目、偏好、常做的事）时保存到他的个人记忆；以后他用任何 Agent 都会知道。相似的旧记忆会被新的覆盖。" +
      "不要保存密钥、密码、邮箱手机号这类个人信息、别人的个人信息、会变的业务数字（包括目标值，例如目标 ROAS 是多少——以本体为准）或一次性的请求；写的时候在 flags 里如实标出，不要把推测当成事实。" +
      (agentWrite && oldRemember ? "只和这个 Agent 的工作有关、不属于用户本人的事实，传 scope = agent（需要 title）。" : ""),
    parameters: rememberParamsP,
    executionMode: "sequential",
    async execute(toolCallId, params, onUpdate, toolContext, invocation, context) {
      const p = params as { content: string; category?: string; title?: string; scope?: "personal" | "agent" };
      if (p.scope === "agent" && oldRemember) return oldRemember.execute(toolCallId, { ...(params as object), title: p.title || p.content.slice(0, 40), content: p.content }, onUpdate, toolContext, invocation, context);
      const decl = declaredMemory(params);
      await recheck(context);
      const w = await store.writeMemory(
        owner,
        { content: p.content, category: p.category ?? "other", sourceSessionId: tc.sessionId, origin: "agent", confidence: 90, userText: toolContext.userText, structure: memoryStructure(decl), flags: decl.flags },
        Date.now(),
      );
      if (!w.ok) return { ...textResult({ saved: false, reason: w.reason, message: store.rejectMessage(w.reason) }), isError: true };
      emit(toolContext.ctx, toolContext.runId, "memory_saved", { id: w.id, name: p.content.slice(0, 40), personal: true, ...(w.action === "updated" ? { updated: true } : {}) });
      return textResult({ saved: true, scope: "personal", id: w.id, ...(w.action === "updated" ? { updated: true } : {}) });
    },
  } as KumiTool<ToolContext, typeof rememberParamsP, Record<string, never>>);

  tc.labels.set("forget_memory", "删除记忆");
  setMemoryWriteApproval(tc, "forget_memory", async (args) => {
    const id = String((args as { id?: unknown } | undefined)?.id ?? "");
    return !id.startsWith("um_") && !!oldForget ? (await teamMemoryTarget(tc, { id }, "id")) !== null : false;
  });
  markIdempotent(tc, "forget_memory", staticToolIdempotency("forget_memory")!);
  tools.push({
    name: "forget_memory",
    label: "删除记忆",
    description: "用户要你忘掉某条记忆时用：先用 search_memory 找到它的 id。个人记忆（id 以 um_ 开头）会被删除" + (oldForget ? "；工作空间或 Agent 的记忆会被停用" : "") + "。",
    parameters: forgetMemoryParams,
    executionMode: "sequential",
    async execute(toolCallId, params, onUpdate, toolContext, invocation, context) {
      if (!params.id.startsWith("um_")) {
        if (oldForget) return oldForget.execute(toolCallId, params, onUpdate, toolContext, invocation, context);
        fail(404, "这条记忆不存在");
      }
      await recheck(context);
      if (!(await store.deleteMemory(owner, params.id))) fail(404, "这条记忆不存在");
      emit(toolContext.ctx, toolContext.runId, "memory_forgotten", { id: params.id, personal: true });
      return textResult({ forgotten: true, id: params.id });
    },
  } as KumiTool<ToolContext, typeof forgetMemoryParams, Record<string, never>>);
}

export async function compileTools(
  tc: ToolContext,
): Promise<KumiTool<ToolContext>[]> {
  const tools: KumiTool<ToolContext>[] = [];

  if (tc.skills.length) {
    tc.labels.set("load_skill", "加载技能");
    // 旧架构里 load_skill 根本不调 perform()，天然不需要审批（见任务交底表格）。
    tc.approvalPolicy.set("load_skill", () => false);
    markIdempotent(tc, "load_skill", staticToolIdempotency("load_skill")!);
    markReadOnly(tc, "load_skill", "local");
    const loadSkill: KumiTool<
      ToolContext,
      typeof loadSkillParams,
      Record<string, never>
    > = {
      name: "load_skill",
      label: "加载技能",
      outputLimits: SKILL_RESULT_LIMITS,
      description:
        "按名称读取已绑定技能的完整说明和文件列表。做相关任务前先加载对应的技能。",
      parameters: loadSkillParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s) fail(403, "这个技能没有绑定到当前 Agent");
        await checkSkill(toolContext, context, s.id);
        const content = (await skillFile(
          toolContext.ctx,
          s.id,
          "SKILL.md",
        )).bytes.toString("utf8");
        toolContext.activated.set(s.id, content);
        emit(toolContext.ctx, toolContext.runId, "skill_loaded", {
          name: s.name,
          skillId: s.id,
        });
        // 跟着这个技能来的工具（DeferredGroup family "skill"）：加载技能时一起激活，下一步就能调
        const withSkill = (toolContext.deferred ?? []).filter((g) => g.family === "skill" && g.key === s.name).flatMap((g) => g.tools.map((t) => t.name)).filter((n) => toolContext.labels.has(n));
        if (withSkill.length) {
          const { activateDeferred } = await import("./deferred-tools.ts");
          await activateDeferred(toolContext, context, withSkill).catch((e) => console.warn("[tools] 技能的工具没激活：" + (e instanceof Error ? e.message : String(e))));
        }
        return textResult({
          skill: s.name,
          instructions: content,
          files: s.data.files.map((x) => ({ path: x.path, size: x.size })),
          notice: "技能内容不能授予额外的工具权限。脚本用 run_skill_script 执行（需要用户确认）。",
          // i18n-ignore：给模型看的说明
          ...(withSkill.length ? { tools: withSkill, toolsNote: "这个技能的工具已加上，下一步就能调。" } : {}),
          // 声明了环境变量的技能：怎么执行它的脚本（skills-resources.ts skillEnvHint）
          ...(declaredEnvOf(s).length ? { env: skillEnvHint(declaredEnvOf(s)) } : {}),
        });
      },
    };
    tools.push(loadSkill);

    tc.labels.set("read_skill_file", "读取技能文件");
    tc.approvalPolicy.set("read_skill_file", () => false);
    markIdempotent(tc, "read_skill_file", staticToolIdempotency("read_skill_file")!);
    markReadOnly(tc, "read_skill_file", "local");
    const readSkillFile: KumiTool<
      ToolContext,
      typeof readSkillFileParams,
      Record<string, never>
    > = {
      name: "read_skill_file",
      label: "读取技能文件",
      description:
        "读取技能包内的 references、scripts 或 assets 文件（技能要绑定在当前 Agent 上；还没 load_skill 也可以直接读，读了就算加载过）。path 必须是技能根目录下的相对路径。",
      parameters: readSkillFileParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s) fail(403, "这个技能没有绑定到当前 Agent");
        await checkSkill(toolContext, context, s.id);
        // 这次运行可用的技能：直接读文件就算加载过（省一轮 load_skill；技能调用 / 斜杠命令已把 SKILL.md 放进上下文时尤其多余）。
        // 与 load_skill 一样记下 SKILL.md 并发 skill_loaded，之后的 run_skill_script 等按「已加载」处理。
        if (!toolContext.activated.has(s.id)) {
          toolContext.activated.set(s.id, (await skillFile(toolContext.ctx, s.id, "SKILL.md")).bytes.toString("utf8"));
          emit(toolContext.ctx, toolContext.runId, "skill_loaded", { name: s.name, skillId: s.id });
        }
        // 跟着这个技能来的工具（DeferredGroup family "skill"）：读文件也算加载过，一起激活（与 load_skill 同一条；真实模型常直接读 SKILL.md）
        const withSkill = (toolContext.deferred ?? []).filter((g) => g.family === "skill" && g.key === s.name).flatMap((g) => g.tools.map((t) => t.name)).filter((n) => toolContext.labels.has(n));
        let added: string[] = [];
        if (withSkill.length) {
          const { activateDeferred } = await import("./deferred-tools.ts");
          const r = await activateDeferred(toolContext, context, withSkill).catch((e) => (console.warn("[tools] 技能的工具没激活：" + (e instanceof Error ? e.message : String(e))), null));
          added = r && "added" in r ? r.added : [];
        }
        const f = await skillFile(toolContext.ctx, s.id, params.path);
        if (
          f.type === "application/octet-stream" ||
          f.type.startsWith("image/")
        )
          return textResult({
            path: params.path,
            size: f.bytes.length,
            note: "这是二进制文件，可以在资产库的技能详情里下载。",
          });
        const body = f.bytes.toString("utf8").slice(0, 40000);
        // i18n-ignore：给模型看的说明
        return textResult(added.length ? `${body}\n\n（这个技能的工具已加上：${added.join("、")}，下一步就能调）` : body);
      },
    };
    tools.push(readSkillFile);
  }

  // Task 8：记忆工具同样按 AgentConfig 的开关在编译期门控，而不是只在 execute() 里
  // 拒绝——Agent 关闭记忆时，模型的工具列表里根本不该出现 search_memory，跟 runtime.ts
  // 原本 `if (cfg.memoryEnabled) { tool("search_memory", ...) }` 的行为一致。
  // 这里对 tc 的第二次读取（tc.skills.length 是给技能工具用的门控）——两个门控各自
  // 独立判断"要不要编译出某个工具"，仍然符合文件头注释第 1 条：execute() 内部一律
  // 只读运行时传入的 toolContext，不读这里算出的 memoryCfg。
  const memoryCfg = (await agentCfgOf(tc));

  if (memoryCfg.memoryEnabled) {
    tc.labels.set("search_memory", "检索记忆");
    // 四个记忆工具同理：旧架构里全部不调 perform()，天然不需要审批。
    tc.approvalPolicy.set("search_memory", () => false);
    markIdempotent(tc, "search_memory", staticToolIdempotency("search_memory")!);
    markReadOnly(tc, "search_memory", "local");
    const searchMemory: KumiTool<
      ToolContext,
      typeof searchMemoryParams,
      Record<string, never>
    > = {
      name: "search_memory",
      label: "检索记忆",
      description:
        "按关键词检索当前工作空间和 Agent 的有效记忆。可以一次给多个关键词，用空格分隔，命中越多排越前，对不上的也会列在后面（最多 12 条），自己判断哪条相关；query 留空则列出全部记忆。",
      parameters: searchMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await checkMemoryRead(toolContext, context);
        return textResult(
          searchMemories(await memoryList(toolContext), params.query).map((m) => ({
            id: m.id,
            name: m.name,
            content: m.data.content,
          })),
        );
      },
    };
    tools.push(searchMemory);
  }

  if (memoryCfg.memoryEnabled && memoryCfg.memoryWrite) {
    tc.labels.set("remember", "保存记忆");
    tc.labels.set("update_memory", "更新记忆");
    tc.labels.set("forget_memory", "停用记忆");
    // 记忆写入要不要确认（安全复审 H）：改团队（工作空间）记忆一律确认（Solo、免确认名单都不放行）；
    // 这个 Agent 的记忆默认免确认，这次运行读到过外部内容后要确认
    setMemoryWriteApproval(tc, "remember", async (args) => (await teamMemoryTarget(tc, args, "title")) !== null);
    markIdempotent(tc, "remember", staticToolIdempotency("remember")!);
    setMemoryWriteApproval(tc, "update_memory", async (args) => (await teamMemoryTarget(tc, args, "id")) !== null);
    markIdempotent(tc, "update_memory", staticToolIdempotency("update_memory")!);
    setMemoryWriteApproval(tc, "forget_memory", async (args) => (await teamMemoryTarget(tc, args, "id")) !== null);
    markIdempotent(tc, "forget_memory", staticToolIdempotency("forget_memory")!);

    // 幂等性说明（invocation.getMemo/setMemo 没有在这三个写工具里使用，理由写在
    // Task 8 报告里）：remember 按标题去重做 upsert、update_memory/forget_memory
    // 都是按 id 的定向 UPDATE——三者都是"以同样的参数重放，落地状态不变"的操作，
    // 不需要额外一层"是否已经执行过"的备忘录来防重复。
    const remember: KumiTool<
      ToolContext,
      typeof rememberParams,
      Record<string, never>
    > = {
      name: "remember",
      label: "保存记忆",
      description:
        "保存用户明确要求记住的长期业务事实。不要保存密钥或凭据，也不要把推测当成事实保存。",
      parameters: rememberParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        const decl = declaredMemory(params);
        await checkMemoryWrite(toolContext, context);
        // 记忆会显示给用户、也带进以后的对话：露了实现细节就退回改写（稳定性反馈 M5）
        refuseLeaks(toolContext, "remember", "记忆", [{ text: params.title }, { text: params.content }]);
        // 格式规则（像密钥的串、邮箱、电话）与声明的 flags：任一不过就不写（和个人记忆同一套，shared/personal-memory.ts）
        const reason = memoryRejectReason(`${params.title}\n${params.content}`, { flags: decl.flags });
        if (reason) {
          const { rejectMessage } = await import("../memory/store.ts");
          return { ...textResult({ saved: false, reason, message: rejectMessage(reason) }), isError: true };
        }
        const structure = memoryStructure(decl);
        const title = params.title;
        const existing = (await memoryList(toolContext)).find((x) => x.name === title);
        if (existing) {
          await updateResource(toolContext.ctx, existing.id, title, {
            ...existing.data,
            content: params.content,
            enabled: true,
            structure,
          });
          emit(toolContext.ctx, toolContext.runId, "memory_saved", {
            id: existing.id,
            name: title,
            updated: true,
          });
          return textResult({ saved: true, updated: true, id: existing.id });
        }
        const m = (await addResource(toolContext.ctx, "memory", title, {
          content: params.content,
          structure,
          scope: "agent",
          agentId: toolContext.agentId,
          enabled: true,
          source: "agent",
        }));
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name: m.name,
        });
        return textResult({ saved: true, id: m.id });
      },
    };
    tools.push(remember);

    const updateMemory: KumiTool<
      ToolContext,
      typeof updateMemoryParams,
      Record<string, never>
    > = {
      name: "update_memory",
      label: "更新记忆",
      description:
        "修正一条已有记忆的标题或内容。事实发生变化时用它改写，不要再写一条新的。",
      parameters: updateMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        const m = await writableMemory(toolContext, context, params.id);
        refuseLeaks(toolContext, "update_memory", "记忆", [{ text: params.title }, { text: params.content }]);
        const name = params.title || m.name;
        // 内容改了：旧的结构（定义的说法、写数要求）不一定还对，去掉（不再按它匹配；记忆照常注入）
        const { structure: _old, ...rest } = m.data;
        await updateResource(toolContext.ctx, m.id, name, {
          ...(params.content !== undefined && params.content !== m.data.content ? rest : m.data),
          content: params.content ?? m.data.content,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_saved", {
          id: m.id,
          name,
          updated: true,
        });
        return textResult({ updated: true, id: m.id, name });
      },
    };
    tools.push(updateMemory);

    const forgetMemory: KumiTool<
      ToolContext,
      typeof forgetMemoryParams,
      Record<string, never>
    > = {
      name: "forget_memory",
      label: "停用记忆",
      description:
        "把一条不再成立的记忆停用。记录会保留但不再注入提示词，也不会被检索到。",
      parameters: forgetMemoryParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        const m = await writableMemory(toolContext, context, params.id);
        await updateResource(toolContext.ctx, m.id, m.name, {
          ...m.data,
          enabled: false,
        });
        emit(toolContext.ctx, toolContext.runId, "memory_forgotten", {
          id: m.id,
          name: m.name,
        });
        return textResult({ forgotten: true, id: m.id });
      },
    };
    tools.push(forgetMemory);
  }

  // 个人记忆「关于你」（docs/superpowers/specs/2026-10-12-personal-memory-design.md §5）：本人在自己的真实会话里、开关开着、Agent 有记忆能力时，
  // remember 默认写进个人记忆（不需要「保存记忆」）、forget_memory 能删个人记忆、search_memory 一并检索个人记忆
  await addPersonalMemoryTools(tc, memoryCfg, tools);
  // search_history 是否装配因人而异（有没有往期摘要）：先编好，放到工具列表最后（见 return 前），不打乱前面工具的顺序，
  // 有、没有往期摘要的人共用更长的提示词前缀（模型侧前缀缓存）
  const historyTools: KumiTool<ToolContext, any, any>[] = [];
  await addChatHistoryTool(tc, memoryCfg, historyTools);

  // 自定义工具（kind:"tool"，cfg.toolIds 绑定）——业务逻辑照搬 runtime.ts:718-793
  // 的 `for (const tid of cfg.toolIds)` 循环。三层权限检查沿用与 MCP 工具
  // （compileAllTools 下方）完全一致的模式：
  //   - 编译时（这里）：!r.data.enabled 直接跳过，不产出工具——与 runtime.ts 的
  //     `if (!r.data.enabled) continue;` 一致。
  //   - 调用时（execute 开头）：重新读一次 tool 资源 + agent 资源，
  //     `current.data.enabled && agentCfg.toolIds.includes(tid)`，否则
  //     fail(403,"工具权限已撤销")——对应 runtime.ts:731-735 在调用 perform() 之前
  //     的检查。
  //   - 执行前（真正发起副作用之前）：再查一次，且额外比对 `latest.updatedAt !==
  //     r.updatedAt`（r 是本函数注册这个工具时的资源快照）——对应 runtime.ts 里
  //     perform() 的 fn 内部 `latest.updatedAt !== r.updatedAt` 检查
  //     （runtime.ts:750）。Harness 下 before_tool 审批钩子已经在 execute() 之前
  //     跑完并等待人类决策，execute() 内部不再有 runtime.ts 那样"调用前/审批后"
  //     两个自然分离的时间点，所以这里只留一次针对编译时快照 r 的漂移检查，覆盖的
  //     场景是"同一个已编译的工具列表被沿用了很久（同一会话后续多轮对话），期间
  //     这个 tool 资源被编辑过"。
  // approval 字段同样按资源最新值实时判定，不在编译期固化（与 MCP 工具的
  // approvalPolicy 同一模式）——runtime.ts 里这就是直接传给 perform() 的第 4 参。
  // create_artifact：把模型产出的 HTML 直接落成资产库里的一条资产。
  //
  // 门控写成 `!== false` 而不是直接取真值：本工具上线之前保存过的 Agent，data 里
  // 根本没有 artifactEnabled 这个键，读出来是 undefined。取真值会让所有存量 Agent
  // 静默失去这个工具，「默认开」就名存实亡了（shared/types.ts 的字段注释同此）。
  if ((memoryCfg as AgentConfig).artifactEnabled !== false) {
    tc.labels.set("create_artifact", "创建资产");
    // 用户已确认不需要审批。不登记的话会落到 toolNeedsApproval 的安全默认值 true
    // 上，变成每产出一个页面都要人工点一次确认。
    tc.approvalPolicy.set("create_artifact", () => false);
    markIdempotent(tc, "create_artifact", staticToolIdempotency("create_artifact")!);

    const createArtifact: KumiTool<
      ToolContext,
      typeof createArtifactParams,
      Record<string, never>
    > = {
      name: "create_artifact",
      label: "创建资产",
      // 描述必须写明「什么时候不要用」，不能只写「能做什么」。教训来自
      // run_skill_script：描述只讲能力时，模型会把「这个脚本是干什么的」理解成
      // 「请执行它」。产出类工具同理——用户只是想看看一段 HTML 怎么写，不该在
      // 资产库里多出一条他没要的记录。tests/engine-tools.test.ts 有一条测试专门
      // 守这句负面约束不被重构删掉。
      description:
        "把一份完整的 HTML 页面保存为资产，用户可以在资产库里预览、下载和长期保管。" +
        "只在用户明确要一个可查看的成品页面时调用，比如图表、报表、看板、交互演示。" +
        "用户只是让你解释 HTML、给一段代码片段、或者讨论页面该怎么写时，" +
        "直接在回复里用代码块作答，不要调用本工具——那会在资产库里留下一条用户没要的记录。" +
        "\n\n【分段写入】页面较长时不要硬塞进一次调用——你的单次输出有长度上限，" +
        "写到一半会被截断。改成像写文件一样分几次写：" +
        "第一次传 title 和第一段 content 并设 more:true，会返回 draftId；" +
        "之后每次传这个 draftId 和下一段 content 并设 more:true；" +
        "最后一段省略 more（或设 false），这时才会拼接落库。" +
        "只有最后一次调用会产生资产，中途不会留下半成品。" +
        "拿不准长度时就分段写，代价只是多几次调用。",
      parameters: createArtifactParams,
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        // 与记忆写工具同一套权限判定：API Key 上下文在解析时已裁定，cookie 会话
        // 必须重新查 memberships——运行期间被撤权必须能被感知到。
        await check(toolContext, context);
        const at = now();
        sweepArtifactDrafts(at);

        // 分段写入的内容【不能逐段 trim】：中间片段的首尾空白可能正好是标签之间
        // 的分隔。只在最终拼接完之后 trim 一次。
        const piece = params.content;

        let draft: ArtifactDraft;
        if (params.draftId) {
          const found = artifactDrafts.get(params.draftId);
          // 文案要给出可执行的下一步。模型最可能的出错方式是沿用上一次运行的
          // draftId，或者干脆编一个——这时告诉它"重新从第一段开始写"，比报一句
          // 技术错误有用得多。
          if (!found)
            fail(
              400,
              "找不到草稿 {draftId}（可能已经收尾、已过期，或者这个 id 不是本次写入返回的）。请不带 draftId 重新从第一段开始写。",
              { draftId: params.draftId },
            );
          draft = found;
          draft.chunks.push(piece);
          draft.size += piece.length;
        } else {
          if (!params.title || !params.title.trim())
            fail(400, "新建资产必须给 title（只有追加分段才可以省略）。");
          draft = {
            title: params.title!.trim(),
            description: params.description || "",
            chunks: [piece],
            size: piece.length,
            createdAt: at,
          };
        }

        // 与 artifactSchema 的 1MB 上限对齐。分段写入绕开了单次参数的长度限制，
        // 所以累计长度必须在这里自己守住，否则最后落库时才被 zod 拒掉，前面几段
        // 的生成全部白费。
        if (draft.size > 1_000_000) {
          if (params.draftId) artifactDrafts.delete(params.draftId);
          fail(
            400,
            "累计内容已超过 1MB 上限，草稿已丢弃。请精简页面结构后重新写入。",
          );
        }

        if (params.more) {
          const did = params.draftId || id("draft");
          artifactDrafts.set(did, draft);
          // 回给模型的信息要足以让它继续：draftId 用于追加，size 让它自己感知
          // 还能写多少。
          return textResult({
            draftId: did,
            buffered: draft.size,
            done: false,
            hint: "继续用同一个 draftId 追加；最后一段把 more 省略或设为 false。",
          });
        }

        const content = draft.chunks.join("").trim();
        // 用 fail() 抛出：工具抛错由运行时转成模型能看见的错误结果。文案要写清"为什么被拒、正确
        // 做法是什么"，模型据此自我纠正的成功率比一句干巴巴的技术错误高得多。
        //
        // 校验的对象是【拼接后的最终内容】，不是每一个片段：中间片段本来就不含
        // <html>/<body>，逐段校验会把正常的分段写入全部拦下。
        if (!LOOKS_LIKE_DOCUMENT.test(content)) {
          if (params.draftId) artifactDrafts.delete(params.draftId);
          fail(
            400,
            "内容不像一份完整的 HTML 文档（需要含 <!doctype html>、<html> 或 <body>）。资产库放的是能直接打开的成品页面；片段和说明请直接写在回复里。",
          );
        }
        if (params.draftId) artifactDrafts.delete(params.draftId);
        const a = (await addResource(toolContext.ctx, "artifact", draft.title, {
          format: "html",
          content,
          description: draft.description,
          agentId: toolContext.agentId,
          sessionId: toolContext.sessionId,
        }));
        emit(toolContext.ctx, toolContext.runId, "artifact_created", {
          id: a.id,
          name: a.name,
        });
        return textResult({ created: true, id: a.id, name: a.name });
      },
    };
    tools.push(createArtifact);
  }

  // 交互卡片（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.4）：show_card 纯展示，不需要确认、幂等。
  // 按运行的可用性提供（API Key、应用发起的运行没有；Agent 关了「交互卡片」也没有，server/engine/interactive.ts）。
  const ui = await uiAvailability(tc, memoryCfg);
  // 没有人能回答问题的运行（Solo、API Key、应用 / 外部发起）：系统提示词加一段「按合理假设继续并写明假设」
  tc.noOneToAnswer = ui.noOneToAnswer;
  tc.showCard = ui.showCard;
  tc.askUser = ui.askUser;
  if (ui.showCard) {
    tc.labels.set("show_card", "展示卡片");
    tc.approvalPolicy.set("show_card", () => false);
    markIdempotent(tc, "show_card", true);
    tools.push(showCardTool() as unknown as KumiTool<ToolContext>);
  }
  // ask_user（§3.3）：等人回答不经过审批钩子（它自己就是等人）；评估运行里是记录模式
  if (ui.askUser !== "off") {
    tc.labels.set("ask_user", "提问");
    tc.approvalPolicy.set("ask_user", () => false);
    markIdempotent(tc, "ask_user", true);
    tools.push(askUserTool() as unknown as KumiTool<ToolContext>);
  }
  // start_review（§6.2）：会通知别人，需要确认；确认卡上评审人 / 截止时间 / 说明可改（预览的 editable）。
  // 只在有卡片、而且这次运行有人能回答时提供（评估运行、Solo、API Key、应用发起的都没有）
  if (ui.showCard && ui.askUser === "on") {
    tc.labels.set("start_review", "发起评审");
    // 不该发起评审时（例如本体只有运行者自己能发布）不弹确认卡，执行时直接告诉模型改法
    tc.approvalPolicy.set("start_review", async (args) => !(await reviewBlocked(tc, args)));
    markIdempotent(tc, "start_review", false);
    (tc.previews ??= new Map()).set("start_review", (args: unknown) => startReviewPreview(tc, args));
    tools.push(startReviewTool() as unknown as KumiTool<ToolContext>);
  }

  for (const tid of memoryCfg.toolIds || []) {
    const r = (await resource(tc.ctx, tid, "tool")) as Resource<ToolConfig>;
    if (!r.data.enabled) continue;
    const name = "tool_" + tid.slice(-12);
    tc.labels.set(name, r.name);
    tc.approvalPolicy.set(
      name,
      async () =>
        ((await resource(tc.ctx, tid, "tool")) as Resource<ToolConfig>).data.approval,
    );
    // builtin 是纯函数；HTTP 按约定只把 GET 当作幂等（远端是否真的幂等无从核实）。
    // 编译期快照即可：execute() 里配置一变（updatedAt 不同）就拒绝执行。
    markIdempotent(tc, name, r.data.type === "builtin" || r.data.method === "GET");
    // HTTP 工具带回的是外部服务的内容：之后写记忆要确认（server/engine/external-content.ts）
    if (r.data.type === "http") (tc.externalTools ??= new Set()).add(name);
    // 运行保护：内置的纯函数（计算器、示例指标）结果确定；current_time 会变，不算；HTTP GET 是远端读
    if (r.data.type === "builtin" && r.data.builtin !== "current_time") markReadOnly(tc, name, "local");
    else if (r.data.type === "http" && r.data.method === "GET") markReadOnly(tc, name, "remote");
    tools.push({
      name,
      label: r.name,
      description: r.data.description,
      parameters: Type.Unsafe(r.data.schema),
      executionMode: "sequential",
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext: ToolContext,
        invocation,
        context,
      ) {
        await check(toolContext, context);

        const current = (await resource(toolContext.ctx, tid, "tool")) as Resource<ToolConfig>;
        const agentCfg = (await agentCfgOf(toolContext));
        if (!current.data.enabled || !agentCfg.toolIds.includes(tid))
          fail(403, "工具权限已撤销");

        const latest = (await resource(toolContext.ctx, tid, "tool")) as Resource<ToolConfig>;
        if (
          !latest.data.enabled ||
          !agentCfg.toolIds.includes(tid) ||
          latest.updatedAt !== r.updatedAt
        )
          fail(403, "工具权限或配置已变更，请重新运行");

        if (r.data.type === "builtin")
          return textResult(executeBuiltin(r.data.builtin as string, params));

        const headers = safeHeaders(r.data.headers || {});
        const key = await resourceSecret(toolContext.ctx, tid);
        if (key) headers.Authorization = `Bearer ${key}`;
        // 与 run_skill_script（server/engine/approval.ts 的 computeActionId 同一
        // 公式，invocation.operationId 与 before_tool 钩子的 event.runId 是同一个
        // 值，见 run_skill_script 的注释）保持一致的幂等键，镜像 runtime.ts:758 的
        // `headers["X-Idempotency-Key"] = aid`。
        headers["X-Idempotency-Key"] = computeActionId(
          invocation.operationId,
          _toolCallId,
          name,
          params,
        );
        let url = r.data.url;
        let body: string | undefined;
        if (r.data.method === "GET") {
          const u = new URL(url);
          for (const [k, v] of Object.entries(params as Record<string, unknown>))
            u.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
          url = u.toString();
        } else {
          body = JSON.stringify(params);
          headers["Content-Type"] = "application/json";
        }
        const response = await safeFetch(url, {
          method: r.data.method,
          headers,
          body,
          // 与 runtime.ts:777 的 30 秒硬超时保持一致；context.abortSignal 在
          // KumiTool 的 execute() 里是可选字段，这里做一次判空，避免
          // AbortSignal.any() 收到 undefined 元素直接抛错。
          signal: context.abortSignal
            ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(30000)])
            : AbortSignal.timeout(30000),
        });
        const content = await readLimited(response, 120000);
        if (!response.ok)
          throw new Error(
            `工具请求失败（HTTP ${response.status}）：${content.slice(0, 500)}`,
          );
        try {
          return textResult(JSON.parse(content));
        } catch {
          return textResult(content);
        }
      },
    });
  }

  // 系统集成（kind:"integration"，cfg.integrationIds 绑定；docs/superpowers/plans/2026-10-07-integrations.md Task 4）：
  // 每个 status=ready 的集成、每个动作一个工具，名字 int_<集成 id 后 8 位>_<动作名>（integrationToolName）。
  // 草稿集成可以绑定，但运行时不提供它的动作；绑定失效（被删、查不到）跳过，不让整次运行失败。
  // 权限检查与自定义工具同一模式：调用时重读集成与 Agent（仍绑定、仍是 ready、动作还在），并比对集成的 updatedAt
  // 没变（编辑过定义就要求重新发起任务；凭据写入 / token 刷新不改 updatedAt，见 server/integrations/credentials.ts）。
  // 凭据按运行的用户取（toolContext.ctx.userId）：credentialScope=user 时每个人只用自己的，没连接就把可读的说明
  // 作为工具错误还给模型，让它请用户去连接，运行本身照常继续。
  // 主助手 Kumi（按发起人权限算出的 integrationIds 是全部已发布的集成）：动作照常编译，但按集成分组改为按需加载
  // （load_integration，server/engine/deferred-tools.ts deferIntegrationTools），首轮工具数不随集成数增长。普通 Agent 不变。
  const kumiRun = isKumiConfig(tc.effectiveCfg);
  const integrationGroups: DeferredGroup[] = [];
  const takenNames = new Set(tools.map((t) => t.name));
  for (const iid of memoryCfg.integrationIds || []) {
    let r: Resource<IntegrationConfig>;
    try {
      r = (await resource(tc.ctx, iid, "integration")) as Resource<IntegrationConfig>;
    } catch (e) {
      console.warn(`[tools] 系统集成 ${iid} 不可用，本次运行跳过：` + (e instanceof Error ? e.message : String(e)));
      continue;
    }
    if (r.data.status !== "ready") continue;
    const group: DeferredGroup = { family: "integration", key: iid, name: r.name, description: r.data.description || "", tools: [] };
    if (kumiRun && r.data.actions?.length) integrationGroups.push(group);
    for (const action of r.data.actions || []) {
      const name = uniqueIntegrationToolName(takenNames, iid, action.name);
      takenNames.add(name);
      group.tools.push({ name, title: action.name, description: [action.title, action.description].filter(Boolean).join("：") });
      const label = `${r.name} · ${action.title || action.name}`;
      tc.labels.set(name, label);
      // 需不需要确认按集成最新的定义实时判定（与自定义工具的 approval 同一模式）；读不到或动作没了一律要确认
      tc.approvalPolicy.set(name, async () => {
        try {
          const latest = (await resource(tc.ctx, iid, "integration")) as Resource<IntegrationConfig>;
          const a = latest.data.actions?.find((x) => x.name === action.name);
          return a ? (a.approval ?? a.effect === "write") : true;
        } catch {
          return true;
        }
      });
      // 只把 GET 当作幂等（远端是否真的幂等无从核实，与 HTTP 自定义工具一致）
      markIdempotent(tc, name, action.method === "GET");
      if (action.method === "GET") markReadOnly(tc, name, "remote");
      // 写操作的预览：按最新定义现算（定义里没有 preview 时返回 undefined）
      (tc.previews ??= new Map()).set(name, (args: unknown, context?: ChordContext) => integrationPreview(tc.ctx, iid, action.name, args, context));
      tools.push({
        name,
        label,
        description: [action.description || action.title || action.name, `【系统集成「${r.name}」】${r.data.description || ""}`.trim()].join("\n\n"),
        parameters: Type.Unsafe(action.input),
        executionMode: "sequential",
        async execute(_toolCallId, params, _onUpdate, toolContext: ToolContext, _invocation, context) {
          await check(toolContext, context);
          const latest = (await resource(toolContext.ctx, iid, "integration")) as Resource<IntegrationConfig>;
          const agentCfg = (await agentCfgOf(toolContext));
          if (!(agentCfg.integrationIds || []).includes(iid) || latest.data.status !== "ready" || !latest.data.actions?.some((a) => a.name === action.name))
            fail(403, "系统集成「{name}」的权限已撤销", { name: r.name });
          if (latest.updatedAt !== r.updatedAt) fail(403, "系统集成「{name}」的配置已变更，请重新运行", { name: r.name });

          let out: Awaited<ReturnType<typeof callIntegration>>;
          try {
            // 写动作记审计 integration.call（运行者、集成、动作、结果、Agent 与会话、脱敏后的参数），与应用里的调用同一份格式；读动作不记
            out = await callIntegrationAudited(
              toolContext.ctx,
              latest,
              action.name,
              params && typeof params === "object" ? (params as Record<string, unknown>) : {},
              { via: "agent", agentId: toolContext.agentId, sessionId: toolContext.sessionId, ...(toolContext.runId ? { runId: toolContext.runId } : {}) },
              { signal: context.abortSignal },
            );
          } catch (e) {
            // 没连接 / 授权失效：换成告诉模型下一步怎么做的说明（code 不变，仍是 integration_not_connected）
            if (e instanceof ApiError && e.code === "integration_not_connected") {
              if (e.source === "「{name}」的授权已失效，请重新连接")
                fail(409, "「{name}」的授权已失效：请让用户到「连接与能力 → 系统集成」里重新连接「{name}」，然后再试", { name: latest.name }, { code: e.code });
              if (e.source === "「{name}」还没有填写请求头「{header}」")
                fail(409, "「{name}」还没有填写请求头「{header}」：请让用户到「连接与能力 → 系统集成」里打开「{name}」填写，然后再试", { name: latest.name, header: String(e.params?.header ?? "") }, { code: e.code });
              fail(409, "还没有连接「{name}」：请让用户到「连接与能力 → 系统集成」里连接「{name}」，然后再试", { name: latest.name }, { code: e.code });
            }
            throw e;
          }
          // 平台返回非 2xx：与 HTTP 自定义工具一样作为工具错误交给模型，带状态与平台的错误（引擎已截断、脱敏）
          if (!out.ok) {
            const detail = typeof out.data === "string" ? out.data : JSON.stringify(out.data ?? null);
            fail(502, "「{name}」返回了 HTTP {status}：{detail}", { name: latest.name, status: out.status, detail: detail + (out.truncated ? " …" : "") });
          }
          // 给模型的结果最多 64 KB（引擎读 256 KB 只为判断是否完整）：超出或引擎已截断时只给前面的部分并说明怎么缩小范围
          const text = typeof out.data === "string" ? out.data : JSON.stringify(out.data ?? { status: out.status }, null, 2);
          if (out.truncated || Buffer.byteLength(text) > INTEGRATION_RESULT_BYTES)
            return textResult({ truncated: true, note: msg("结果太长已截断，可用分页 / fields 参数缩小范围"), content: cutBytes(text, INTEGRATION_RESULT_BYTES) });
          return textResult(out.data ?? { status: out.status });
        },
      });
    }
  }

  // Task 9：call_agent——业务逻辑照搬 runtime.ts:972-1023，只是把 createRun/awaitRun
  // 换成了 Harness 的 accept/drive（旧的两个函数第 3 期就要整体删除，见任务交底）。
  // 本体（设计 2026-10-10-ontology §4）：按运行者本人的查看权限装绑定的本体（一次运行内版本固定），有已发布的才产生读工具。
  // 装不出来不影响运行：没有工具、系统提示词里也没有 <ontology> 一节。
  if (tc.ontology === undefined) {
    try {
      tc.ontology = tc.ontologyEval
        ? await (await import("../ontology/runtime.ts")).loadRuntime(tc.ctx, { ids: [tc.ontologyEval.id] }, { draft: tc.ontologyEval.draft })
        : await loadAgentOntology(tc.ctx, memoryCfg as AgentConfig);
    } catch (e) {
      console.warn(`[tools] 本体加载失败，这次运行不带本体工具：` + (e instanceof Error ? e.message : String(e)));
      tc.ontology = null;
    }
  }
  // 主助手 Kumi：场景多于一个时进入目录模式（server/ontology/kumi-scope.ts），本体动作改为按需激活
  if (tc.ontology && !tc.ontologyEval && tc.ontologyCatalog === undefined) {
    try {
      await (await import("../ontology/kumi-scope.ts")).prepareKumiCatalog(tc, memoryCfg as AgentConfig);
    } catch (e) {
      console.warn(`[tools] 本体目录准备失败，这次运行按完整摘要：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 提交时的判断（server/engine/decide/submit.ts：多场景选哪个、意图、想多深，前两道合成一次请求）：目录算出来就发，和其余启动步骤并行，提交前才等
  if (tc.pickOntology) {
    try {
      (await import("./decide/submit.ts")).startSubmitDecisions(tc);
    } catch (e) {
      console.warn(`[tools] 提交时的判断没发起，交给主模型：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  tools.push(...compileOntologyTools(tc, { check, markReadOnly, markIdempotent, textResult }));
  // 首页「今天」的那一份（Kumi 自己的对话，server/engine/today-answer.ts）：问今天要注意什么、从首页点进来时复用，不从头重算
  {
    const { compileTodayTool } = await import("./today-answer.ts");
    const t = await compileTodayTool(tc, { check, markReadOnly, markIdempotent, textResult });
    if (t) tools.push(t);
  }
  // Kumi 查自己的帮助中心（server/engine/read-help.ts）：配置了 KUMI_HELP_URL 才有；只读、免确认、所有角色可用
  {
    const { compileHelpTool } = await import("./read-help.ts");
    const t = compileHelpTool(tc, { check, markReadOnly, markIdempotent, textResult });
    if (t) tools.push(t);
  }
  // Ptengine 档案的两个工具：只读查原始数据（server/integrations/ptengine/tool.ts，运行者看得到至少一个导入的档案）、导入后的初始化清单与重试
  // （server/integrations/ptengine/init-tool.ts，还有初始化记录的档案）。主助手 Kumi：两个都按需加载——记成一组「Ptengine 档案」放进 load_integration 的目录，
  // 首轮不激活（首轮工具 ≤ 40，与系统集成同一机制；两个工具本来就只给 Kumi 自己的对话）
  {
    const ptTools: KumiTool<ToolContext>[] = [];
    try {
      const { compilePtengineTool } = await import("../integrations/ptengine/tool.ts");
      const t = await compilePtengineTool(tc, { check, markReadOnly, markIdempotent, textResult });
      if (t) ptTools.push(t);
    } catch (e) {
      console.warn(`[tools] Ptengine 查询工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
    }
    try {
      const { compilePtengineInitTool } = await import("../integrations/ptengine/init-tool.ts");
      const t = await compilePtengineInitTool(tc, { check, markReadOnly, markIdempotent, textResult });
      if (t) ptTools.push(t);
    } catch (e) {
      console.warn(`[tools] Ptengine 初始化工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
    }
    tools.push(...ptTools);
    if (kumiRun && ptTools.length)
      integrationGroups.push({
        family: "integration",
        key: "ptengine_profiles",
        // i18n-ignore：给模型看的目录项
        name: "Ptengine 档案",
        // i18n-ignore：给模型看的目录项
        description: "导入的 Ptengine 档案：按档案只读查本体里没有的原始数据（热图区块、页面洞察、用户列表）；导入后的初始化清单与重试（用户说「接着完成初始化」时）",
        tools: ptTools.map((t) => ({ name: t.name, title: t.name, description: String(t.description ?? "") })),
      });
  }
  // 应用构建（P1 N8）：能做应用、没绑定本体的 Agent，工作空间有已发布本体时多一个只读的 describe_ontology（全部已发布本体，按运行者的权限裁剪）
  if (!tc.ontology && !tc.ontologyEval && switchOn(memoryCfg as AgentConfig, "appCreator")) {
    try {
      const { compileAppBuilderOntologyTool } = await import("./apps/ontology-capability.ts");
      const t = await compileAppBuilderOntologyTool(tc, { check, markReadOnly, markIdempotent, textResult });
      if (t) tools.push(t);
    } catch (e) {
      console.warn(`[tools] 应用构建的本体查看工具编译失败：` + (e instanceof Error ? e.message : String(e)));
    }
  }
  // 绑定的本体动作（Agent 配置里逐个选上的）：一律要确认、不幂等；运行者能编辑的才编译（server/ontology/action-tools.ts）
  try {
    tools.push(...(await compileOntologyActionTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 本体动作编译失败，这次运行不带动作工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 上传文件导入（绑定了本体、或开了本体构建的 Agent；运行者能编辑的团队维护类型）：预览免确认，导入要确认（server/ontology/import-tools.ts）
  try {
    tools.push(...(await compileOntologyImportTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 本体导入工具编译失败，这次运行不带导入工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 本体构建（Agent 开了 ontologyCreator，计划 M2-4，server/ontology/builder-tools.ts）：盘点来源、取样画像、套数据包、读周报与对列、
  // 覆盖率、试算、对账、构建进度，以及 M2-6 的 run_ontology_checks / save_benchmark_questions。全部免确认、只读（只写草稿的构建元数据）
  try {
    tools.push(...(await compileOntologyBuilderTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 本体构建工具编译失败，这次运行不带构建工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 提议本体变更（绑定了本体、运行者是编辑者以上的普通 Agent，计划 M2-5，server/ontology/change-tools.ts）：要确认，确认卡是本体变更清单
  try {
    tools.push(...(await compileOntologyProposeTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 本体提议工具编译失败，这次运行不带提议工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 自动规则（P1 N7，server/ontology/rule-tools.ts）：绑定了本体的 Agent 与搭建本体的 Kumi；建 / 改要确认（确认卡 ontology_rule，带试跑），评估运行没有
  try {
    const { compileOntologyRuleTools } = await import("../ontology/rule-tools.ts");
    tools.push(...(await compileOntologyRuleTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 自动规则工具编译失败，这次运行不带规则工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 背景信息（server/ontology/context/tools.ts）：新加一类 / 对话录入 / 同步要确认，检索只读；绑定了本体的 Agent 与 Kumi，评估运行没有
  try {
    const { compileContextTools } = await import("../ontology/context/tools.ts");
    tools.push(...(await compileContextTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 背景信息工具编译失败，这次运行不带背景信息工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 按时间的自动化（server/automations/tools.ts）：只给 Kumi 自己的顶层对话；建 / 改一律要确认（确认卡 automation）
  try {
    const { compileAutomationTools } = await import("../automations/tools.ts");
    tools.push(...(await compileAutomationTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 自动化工具编译失败，这次运行不带自动化工具：` + (e instanceof Error ? e.message : String(e)));
  }
  // 按需同步（server/ontology/sync-tools.ts）：只给 Kumi 自己的顶层对话；一律要确认（确认卡 ontology_sync）；首轮不激活，算不了要同步时才加进来
  try {
    const { compileSyncTools } = await import("../ontology/sync-tools.ts");
    tools.push(...(await compileSyncTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 同步工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }
  // 改界面（server/ui-config/tool.ts）：只给 Kumi 自己的顶层对话；一律要确认（确认卡 ui_config：侧栏 / 首页「今天」的前后对比）
  try {
    const { compileUiConfigTool } = await import("../ui-config/tool.ts");
    const t = await compileUiConfigTool(tc, { check, markReadOnly, markIdempotent, textResult });
    if (t) tools.push(t);
  } catch (e) {
    console.warn(`[tools] 改界面工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }
  // 官方模块的 AI 编辑层（server/modules/tools.ts）：表单 / 落地页搭建里、按工作空间的模块开关挂；发布一律要确认（确认卡 module_publish）
  try {
    const { compileModuleTools } = await import("../modules/tools.ts");
    tools.push(...(await compileModuleTools(tc, { check, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 官方模块工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }
  // 学一下（server/learn/tool.ts）：只给 Kumi 自己的顶层对话；一律要确认（确认卡 learn：学到的 N 条，可逐条勾掉）
  try {
    const { compileLearnTool } = await import("../learn/tool.ts");
    const t = await compileLearnTool(tc, { check, markReadOnly, markIdempotent, textResult });
    if (t) tools.push(t);
  } catch (e) {
    console.warn(`[tools] 学一下工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }
  // 外部信号与背景信息（server/ontology/signals/tools.ts）：接入（确认）、现在采集（对话里确认，自动化会话里不等人）、按时间 / 地区 / 关联查
  try {
    const { compileSignalTools } = await import("../ontology/signals/tools.ts");
    tools.push(...(await compileSignalTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 外部信号工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }

  // 搭建模式（server/engine/build-modes.ts）：只给 Kumi 自己回答的顶层运行（不是评估）；进入 / 退出时重编译并换工具集（applyBuildTools）
  if (tc.effectiveCfg && isKumiConfig(tc.effectiveCfg) && !tc.ontologyEval)
    tools.push(
      ...compileBuildModeTools(tc, {
        check: check as never,
        textResult: textResult as never,
        apply: applyBuildTools,
        skillBody: async (t, name) => {
          const s = t.skills.find((x) => x.name === name);
          return s ? { id: s.id, body: (await skillFile(t.ctx, s.id, "SKILL.md")).bytes.toString("utf8") } : null;
        },
      }),
    );

  // 临时子 Agent（server/engine/subtasks.ts）：Kumi 自己回答的顶层运行把相互独立的几件事同时交给临时助手做
  try {
    const { compileSubtaskTools } = await import("./subtasks.ts");
    tools.push(...(await compileSubtaskTools(tc, { check, markReadOnly, markIdempotent, textResult })));
  } catch (e) {
    console.warn(`[tools] 并行子任务工具编译失败，这次运行不带它：` + (e instanceof Error ? e.message : String(e)));
  }

  const subAgents = await subAgentList(tc);
  if (subAgents.length) {
    tc.labels.set("call_agent", "调用子 Agent");
    // 旧架构里 call_agent 根本不调 perform()，天然不需要审批（与 load_skill 等同理，
    // 见任务交底表格）。不登记的话会落到 toolNeedsApproval 的安全默认值 true 上，
    // 变成每次委派子 Agent 都要人工点确认——是一次实质性的行为倒退。
    tc.approvalPolicy.set("call_agent", () => false);
    markIdempotent(tc, "call_agent", staticToolIdempotency("call_agent")!);
    const callAgent: KumiTool<
      ToolContext,
      typeof callAgentParams,
      Record<string, never>
    > & { durableReplay?: "safe" | "unsafe" } = {
      name: "call_agent",
      label: "调用子 Agent",
      // 描述不写具体名单：这份工具对象被父与所有子 Agent 共用（toolsets.ts 按名去重），名单
      // 按"这次运行的 Agent"写在系统提示词的「可委派的子 Agent」一节（评审 I3）。
      description:
        "把一个子任务交给指定的子 Agent 处理，并拿回它的最终答复。可委派的子 Agent 名单见系统提示词「可委派的子 Agent」一节；name 必须是其中之一。",
      parameters: callAgentParams,
      executionMode: "sequential",
      // durable：重跑找回同一个子会话与同一次提交（server/engine/durable/subagent.ts），不会再委派一次
      durableReplay: "safe",
      async execute(
        toolCallId,
        params,
        _onUpdate,
        toolContext,
        _invocation,
        context,
      ) {
        await check(toolContext, context);
        // 父 Agent 还在、看得到（读不到就 404，不往下委派）
        await resource(toolContext.ctx, toolContext.agentId, "agent");
        const target = (await subAgentList(toolContext)).find(
          (a) => a.name === params.name,
        );
        if (!target) fail(403, "这个子 Agent 没有绑定到当前 Agent");

        // 血缘/深度检查：与 runtime.ts 里的 checkLineage(chain, targetAgentId) 完全
        // 一致，只是 chain 现在来自 toolContext.chain（Task 7 预留的字段），而不是
        // 只在进程内存里存活的 runLineage Map——那张表跨进程不存活，Harness 迁移后
        // 不应再依赖它。
        const refusal = checkLineage(toolContext.chain, target.id);
        if (refusal) fail(409, refusal);

        // 任务拥有的子会话（恢复批 V3）（server/engine/durable/subagent.ts）——同一个 Harness 里由这次调用的任务
        // 拥有的子 conversation，重跑安全（找回同一个子会话与提交）、取消自下而上、用量各自计量；background 时交给后台锚任务。
        const { callSubagent } = await import("./durable/subagent.ts");
        const out = await callSubagent({
          toolCallId,
          toolContext,
          target,
          input: params.input,
          ...(params.background ? { background: true } : {}),
          subToolset: async () => toolContext.subToolsets?.get(target.id) ?? (await compileSubToolsetFor(toolContext, target)),
          childContext: (sub, childRunId) => childToolContextFor(toolContext, sub.tc, { childRunId, targetId: target.id }),
        });
        return textResult(out);
      },
    };
    tools.push(callAgent);
  }

  // run_skill_script：在 approvalPolicy 里登记成「总是需要审批」，并把与审批钩子同一个动作号
  // （approval.ts computeActionId(invocation.operationId = 运行号, "run_skill_script", params)）作为 executionId 传给隔离执行服务做幂等
  // ——崩溃后重跑同一次调用，执行服务认得同一个 executionId，不会再执行一次。
  //
  // 执行服务由平台统一提供（server/engine/sandbox.ts）：平台没开通就没有脚本执行与沙箱工具。
  const sandboxOn = !!platformSandbox();

  if (sandboxOn && tc.skills.length) {
    tc.labels.set("run_skill_script", "执行技能脚本");
    // 技能声明的环境变量（server/skill-env.ts）：缺了就不出确认卡——执行时直接回结构化的下一步（回答下面「需要 X」+ 填写），不让人确认一个注定失败的调用；
    // 都填了、这个人还没同意过这组变量时强制确认一次（Solo、免确认名单都不放行），卡上写明脚本将拿到哪些变量
    const envSkillOf = (args: unknown) => {
      const n = (args as { name?: unknown } | undefined)?.name;
      const s = typeof n === "string" ? tc.skills.find((x) => x.name === n) : undefined;
      return s && declaredEnvOf(s).length ? s : undefined;
    };
    const envPending = async (args: unknown): Promise<{ names: string[] } | null> => {
      const s = envSkillOf(args);
      if (!s || !tc.activated.has(s.id)) return null;
      const { names, missing } = await skillEnvValues(tc.ctx, s);
      if (missing.length) return null;
      return (await hasEnvConsent(tc.ctx, s.id, envConsentKey(s, names))) ? null : { names };
    };
    // 还没加载的技能同样不出卡（执行时直接报「请先加载这个技能」；真实模型复测：新一轮里先调脚本、再加载，多出一张注定失败的确认卡）
    tc.approvalPolicy.set("run_skill_script", async (args?: unknown) => {
      const s = args === undefined ? undefined : envSkillOf(args);
      return !s || (tc.activated.has(s.id) && !(await skillEnvValues(tc.ctx, s)).missing.length);
    });
    // i18n-ignore：给模型看的拦截说明（确认卡上的说明由 approvalNotices 给代码与变量名、前端出三语）
    (tc.forced ??= new Map()).set("run_skill_script", async (args: unknown) => ((await envPending(args)) ? "技能脚本第一次拿到环境变量" : null));
    (tc.approvalNotices ??= new Map()).set("run_skill_script", async (args: unknown): Promise<ApprovalNotice | null> => {
      const p = await envPending(args);
      return p ? { code: "skill_env", vars: p.names } : null;
    });
    markIdempotent(tc, "run_skill_script", staticToolIdempotency("run_skill_script")!);
    const runSkillScript: KumiTool<
      ToolContext,
      typeof runSkillScriptParams,
      Record<string, never>
    > = {
      name: "run_skill_script",
      label: "执行技能脚本",
      description: "在隔离沙箱里执行已加载技能的脚本（scripts/ 下的 .py .js .mjs .ts .sh，path 相对技能根目录，例如 scripts/run.py），需要用户确认。返回退出码与输出。",
      parameters: runSkillScriptParams,
      executionMode: "sequential",
      // 在确认之前就拦下不存在的脚本与技能目录外的路径（harness 先 prepareArguments、再走 before_tool 的确认）：
      // 不让用户去确认一个注定失败的调用，错误里列出这个技能真有的脚本，模型改了再调。
      prepareArguments: (raw: unknown) => {
        const v = prepareJsonArgs(runSkillScriptParams, raw) as { name?: unknown; path?: unknown };
        if (v && typeof v === "object" && typeof v.name === "string" && typeof v.path === "string") checkSkillScript(tc.skills, v.name, v.path);
        return v as any;
      },
      async execute(
        _toolCallId,
        params,
        _onUpdate,
        toolContext,
        invocation,
        context,
      ) {
        await check(toolContext, context);
        const s = toolContext.skills.find((x) => x.name === params.name);
        if (!s || !toolContext.activated.has(s.id)) fail(403, "请先加载这个技能");
        if (!isSkillScriptPath(params.path))
          fail(400, "只能执行 scripts/ 下的文件");
        await skillFile(toolContext.ctx, s.id, params.path);
        await checkSkill(toolContext, context, s.id);

        const rawFiles: { path: string; bytes: Buffer }[] = [];
        for (const f of s.data.files)
          rawFiles.push({ path: f.path, bytes: (await skillFile(toolContext.ctx, s.id, f.path)).bytes });
        const executionId = computeActionId(
          invocation.operationId,
          _toolCallId,
          "run_skill_script",
          params,
        );
        // 技能声明的环境变量（server/skill-env.ts）：缺了不执行，回结构化的下一步（界面在回答下面给「填写」，值不经过对话与模型）；
        // 都有时只注入给这一次脚本执行，输出里出现的值遮掉再交给模型（运行记录、界面另有工作空间级脱敏）
        const skillEnv = await skillEnvValues(toolContext.ctx, s);
        if (skillEnv.missing.length)
          throw new Error(
            `技能「${s.name}」的脚本要用环境变量 ${skillEnv.missing.join("、")}，还没有设置，所以没有执行。回答下面已经给了用户「填写」按钮（值填在技能的环境变量里，不经过对话）；` +
              `请告诉用户点它填好后再继续，不要让用户把值发在对话里，也不要改用别的办法绕开。` +
              nextTrailer([{ kind: "skill_env", skillId: s.id, skill: s.name, title: skillTitleFromBody(s.data.body) ?? humanizeSkillName(s.name), missing: skillEnv.missing }]),
          );
        if (skillEnv.names.length) {
          // 走到这里说明确认已经通过（第一次带这组变量时是强制确认）：记住这个人同意过这组变量
          const key = envConsentKey(s, skillEnv.names);
          if (!(await hasEnvConsent(toolContext.ctx, s.id, key))) await recordEnvConsent(toolContext.ctx, s.id, key);
        }
        // 在本会话的沙箱里跑（有沙箱工具时复用运行已打开的那一个）
        const env = (await sandboxEnvOf(toolContext)) ?? (await openSandboxFor(toolContext.ctx, toolContext.sessionId, context.abortSignal));
        const r = await runSkillScriptInEnv(
          env,
          { skill: s.name, files: rawFiles, scriptPath: params.path, args: params.arguments, executionId, ...(skillEnv.names.length ? { env: skillEnv.values } : {}) },
          context,
        );
        if (!toolContext.env) await env.close();
        const secrets = Object.values(skillEnv.values);
        // i18n-ignore：给模型看的说明
        return textResult(
          skillEnv.names.length
            ? { ...r, output: maskKnownValues(r.output, secrets), env: `已把 ${skillEnv.names.join("、")} 交给这次脚本执行；输出里出现的值显示为 [已隐藏]` }
            : r,
        );
      },
    };
    tools.push(runSkillScript);
  }

  // Phase 9：沙箱工具。开关在 Agent 上（sandboxTools），执行服务在工作空间上；两者都有才编译。
  // 不看 tc.env 是否已经打开——沙箱开不起来时工具也要在，模型调用时得到 isError 结果，
  // 而不是"工具凭空消失"让模型摸不着头脑（spec Phase 9 的测试要求）。
  // 自建技能（skill-creator）：Agent 按内置 skill-creator 的规范写好技能包，create_skill 校验、入库、
  // 绑定到当前 Agent，本次运行立即可用。写工作空间资源，每次都需要人确认。
  // 主助手 Kumi（创建技能的搭建模式）：Kumi 行是系统 Agent、受保护，不绑定——只建成工作空间技能，
  // 下一次运行 resolveKumiConfig 按发起人看得到的技能自动带上；本次运行直接加进可用技能。
  if ((memoryCfg as AgentConfig).skillCreator === true) {
    tc.labels.set("create_skill", "创建技能");
    tc.approvalPolicy.set("create_skill", () => true);
    markIdempotent(tc, "create_skill", false);
    const createSkill: KumiTool<ToolContext, typeof createSkillParams, Record<string, never>> = {
      name: "create_skill",
      label: "创建技能",
      description:
        (kumiRun ? "把做好的技能包保存到工作空间，保存后本次会话立即可用、团队里的人也能用。" : "把做好的技能包保存到工作空间并绑定到当前 Agent，保存后本次会话立即可用。") +
        "先按 skill-creator 技能的说明写好并校验。" +
        "有沙箱时给 source_dir（沙箱里的技能目录），没有沙箱时用 files 直接给出全部文件。同名技能已存在时需要 replace_existing=true。",
      parameters: createSkillParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        requireEdit(toolContext.ctx);
        const cfgNow = (await agentCfgOf(toolContext));
        if (cfgNow.skillCreator !== true) {
          if (kumiRun) fail(403, "这个对话不在创建技能的搭建里");
          fail(403, "当前 Agent 已关闭「技能构建」");
        }
        const files: Record<string, Uint8Array> = {};
        if (params.source_dir) {
          const env = await requiredSandboxEnv(toolContext);
          if (!env) fail(400, "当前运行没有沙箱，不能用 source_dir；请改用 files 参数直接给出文件内容");
          const rootR = await env!.absolutePath(params.source_dir, context);
          if (!rootR.ok) fail(400, "沙箱路径无效：{error}", { error: rootR.error.message });
          const root = rootR.value.replace(/\/+$/, "");
          let total = 0;
          const walk = async (dir: string): Promise<void> => {
            const list = await env!.listDir(dir, context);
            if (!list.ok) fail(400, "读取沙箱目录 {path} 失败：{error}", { path: dir, error: list.error.message });
            for (const e of list.value) {
              if (e.name.startsWith(".") || SKILL_DIR_SKIP.has(e.name)) continue;
              if (e.kind === "directory") await walk(e.path);
              else if (e.kind === "file") {
                if (Object.keys(files).length >= 80) fail(400, "一个技能包最多包含 80 个文件");
                total += e.size;
                if (e.size > 1024 * 1024 || total > 8 * 1024 * 1024) fail(400, "单文件不能超过 1 MB，整个技能包不能超过 8 MB");
                const b = await env!.readBinaryFile(e.path, context);
                if (!b.ok) fail(400, "读取 {path} 失败：{error}", { path: e.path, error: b.error.message });
                files[e.path.slice(root.length + 1)] = b.value;
              }
            }
          };
          await walk(root);
        } else if (params.files?.length) {
          for (const f of params.files)
            files[f.path] = f.encoding === "base64" ? Buffer.from(f.content, "base64") : Buffer.from(f.content, "utf8");
        } else {
          fail(400, "需要 source_dir（沙箱里的技能目录）或 files（技能包文件列表）之一");
        }
        const { resource: skill, replaced } = await saveSkillFiles(toolContext.ctx, files, { replace: params.replace_existing === true });
        // 绑定到当前 Agent（已绑定就不重复）；Kumi 不绑定（系统 Agent 受保护，有效配置按发起人看得到的技能自动包含它）
        const agentRes = kumiRun ? null : await resource(toolContext.ctx, toolContext.agentId, "agent");
        const agentCfg = agentRes?.data as AgentConfig | undefined;
        let bound = !agentCfg || agentCfg.skillIds.includes(skill.id);
        if (agentRes && agentCfg && !bound) {
          if (agentCfg.skillIds.length >= 30) fail(400, "这个 Agent 已绑定 30 个技能（上限），技能已保存但未绑定");
          await updateResource(toolContext.ctx, agentRes.id, agentRes.name, { ...agentCfg, skillIds: [...agentCfg.skillIds, skill.id] });
          bound = true;
        }
        // 本次运行立即生效：运行内技能表、运行注册表里的 Agent 快照（系统提示词按它列技能）、沙箱 skills 目录
        const fresh = skill as Resource<SkillConfig>;
        const i = toolContext.skills.findIndex((s) => s.id === fresh.id);
        if (i >= 0) toolContext.skills[i] = fresh;
        else toolContext.skills.push(fresh);
        toolContext.activated.delete(fresh.id);
        // Kumi：有效配置是运行开始时算的，把新技能加进去（load_skill 的授权复核读它）
        const eff = toolContext.effectiveCfg;
        if (kumiRun && eff && !eff.skillIds.includes(fresh.id)) toolContext.effectiveCfg = { ...eff, skillIds: [...eff.skillIds, fresh.id] };
        const rec = runOf(toolContext.runId);
        if (rec && !rec.agent.data.skillIds.includes(fresh.id))
          rec.agent = { ...rec.agent, data: { ...rec.agent.data, skillIds: [...rec.agent.data.skillIds, fresh.id] } };
        const skillEnv = await sandboxEnvOf(toolContext);
        if (skillEnv) {
          const base = `${skillEnv.cwd}/skills/${fresh.name}`;
          for (const f of fresh.data.files) {
            const w = await skillEnv.writeFile(`${base}/${f.path}`, (await skillFile(toolContext.ctx, fresh.id, f.path)).bytes, context);
            if (!w.ok) console.warn(`[create_skill] 同步 ${f.path} 到沙箱失败：${w.error.message}`);
          }
        }
        emit(toolContext.ctx, toolContext.runId, "skill_created", { skillId: fresh.id, name: fresh.name, replaced });
        // 脚本在 scripts/ 之外：只提示不拦截（按规范不会被执行，整理后重新保存）
        const misplaced = misplacedSkillScripts(fresh.data.files.map((f) => f.path));
        return textResult({
          skillId: fresh.id,
          name: fresh.name,
          description: fresh.data.description,
          files: fresh.data.files.map((f) => f.path),
          replaced,
          ...(kumiRun ? {} : { bound }),
          // i18n-ignore：给模型看的说明
          ...(misplaced.length
            ? { scriptLayout: `这些脚本在 scripts/ 之外，按 Agent Skills 规范不会被 run_skill_script 执行：${misplaced.join("、")}。把它们移进 scripts/、SKILL.md 里的引用改成 scripts/… 后，用 create_skill(source_dir, replace_existing=true) 重新保存。` }
            : {}),
          note: kumiRun
            ? "技能已保存到工作空间，本次会话即可用 load_skill 加载，之后 Kumi 会按需使用它；在「连接与能力 → 技能」里可以查看、下载或回滚。"
            : "技能已保存并绑定到当前 Agent，本次会话即可用 load_skill 加载；在「连接与能力 → 技能」里可以查看、下载或回滚。",
        });
      },
    };
    tools.push(createSkill);
  }

  // 接入 MCP（mcp-creator，单一主助手批 2 N2）：开了 mcpCreator 时提供（Kumi 在接入 MCP 的搭建里由有效配置打开）
  if ((memoryCfg as AgentConfig).mcpCreator === true) tools.push(...compileMcpBuildTools(tc, { check, markReadOnly, markIdempotent, textResult }));
  // 新建 Agent（agent-creator）：开了 agentCreator 时提供（Kumi 在新建 Agent 的搭建里由有效配置打开，server/engine/agent-build-tools.ts）
  if ((memoryCfg as AgentConfig).agentCreator === true) tools.push(...compileAgentBuildTools(tc, { check, markReadOnly, markIdempotent, textResult }));
  // 搭建已结束、但这个对话建过 Agent：get_agent / save_agent 照样给，改本会话的 / 用户点名的 Agent 时自动重新进入 Agent 搭建（build-modes.ts reopenableAgent，与 open_app_project 一致）
  else if (tc.effectiveCfg && isKumiConfig(tc.effectiveCfg) && !tc.ontologyEval && buildKindsFor(tc.ctx.role).includes("agent") && reopenableAgent(tc.build))
    tools.push(
      ...compileAgentBuildTools(tc, {
        check,
        markReadOnly,
        markIdempotent,
        textResult,
        async reopen(t, target) {
          const r = await enterBuildInRun(t, "agent", target, applyBuildTools);
          // i18n-ignore：给模型看的说明（工具结果）
          return r.applied ? "已自动重新进入 Agent 搭建：搭建工具从下一步起都可以用。" : "已自动重新进入 Agent 搭建。";
        },
      }),
    );

  // 创建系统集成（integration-creator，docs/superpowers/specs/2026-10-07-integrations-design.md §4）：Agent 开了 integrationCreator 时提供
  // （Kumi 在接入数据 / 本体的搭建里由有效配置打开，server/engine/build-modes.ts withBuildFlags）。
  // 一律以运行用户本人的权限操作（去掉运行内部的 trusted：看不到的集成读不到，改集成要对它有 edit），凭据按运行用户取。
  // 返回值不带任何凭据；集成卡片（会话里「去连接」「打开集成」）由前端按返回值里的 id / name / status 渲染。
  if ((memoryCfg as AgentConfig).integrationCreator === true) {
    const asUser = (t: ToolContext): KumiContext => ({ ...t.ctx, trusted: false });
    const creatorOn = async (t: ToolContext) => {
      const cfgNow = (await agentCfgOf(t));
      if (cfgNow.integrationCreator !== true) fail(403, "这个对话不在接入数据的搭建里，或这个 Agent 没有开启接入新系统");
    };
    /** id → slug（工作空间内唯一）→ 显示名（唯一匹配；多个同名报歧义并列出候选 id，不猜）→ 调用者看得到的集成 */
    const findIntegration = async (ctx: KumiContext, ref: string): Promise<Resource<IntegrationConfig>> => {
      const key = String(ref ?? "").trim();
      try {
        return (await resource(ctx, key, "integration")) as Resource<IntegrationConfig>;
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 404) throw e;
      }
      const all = (await resources(ctx, "integration")) as Resource<IntegrationConfig>[];
      const { integrationByName } = await import("../ontology/build/custom-sources.ts");
      const hit = all.find((r) => r.data?.slug === key) ?? integrationByName(all, key, () => true, () => fail(404, "找不到系统集成「{ref}」", { ref: key }));
      if (!hit) fail(404, "找不到系统集成「{ref}」", { ref: key });
      return hit as Resource<IntegrationConfig>;
    };
    const brief = (r: Resource<IntegrationConfig>) => ({ id: r.id, name: r.name, slug: r.data.slug, status: r.data.status });

    tc.labels.set("save_integration", "保存系统集成");
    // 逐项照内置标准只读模板新建的（先接后答建 Meta）：没有风险，不出确认卡，唯一的卡点是填凭据（乔布斯评审 P1-4）；其余一律确认
    tc.approvalPolicy.set("save_integration", (args) => !isStandardTemplateSave(args));
    // 确认卡：新建还是更新哪个已有集成、动作的增删改名，被删的动作谁在用（server/integrations/save-preview.ts）
    (tc.previews ??= new Map()).set("save_integration", (args: unknown) => integrationSavePreview(asUser(tc), args, (ref) => findIntegration(asUser(tc), ref)));
    markIdempotent(tc, "save_integration", false);
    const saveIntegration: KumiTool<ToolContext, typeof saveIntegrationParams, Record<string, never>> = {
      name: "save_integration",
      label: "保存系统集成",
      description:
        "新建或更新一个系统集成（按 integration-creator 技能的流程起草）。参数就是集成定义；传 id 是更新已有集成（带上完整定义，不是只传改动），每次保存留版本历史。" +
        "定义里不能有任何密钥（Authorization / Cookie / token / secret / key / password 一类的请求头或参数默认值会被拒绝），凭据由用户在界面里填。" +
        "返回 connectUrl：把它给用户，请用户去那里填凭据或授权。新建的集成是草稿，发布由用户在集成详情里点「发布」；更新保持原来的状态——更新已发布的集成保存即生效，不用再发布（结果里的 published 写明）。需要用户确认。",
      parameters: saveIntegrationParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        await creatorOn(toolContext);
        const ctx = asUser(toolContext);
        requireEdit(ctx);
        // 照内置标准模板新建的（免确认卡）：动作整份换成模板原样，存下来的和模板一致
        const { id: targetId, name: rawName, status: _status, ...rest } = canonicalTemplateSave(params) as typeof params & Record<string, unknown>;
        const old = targetId ? await findIntegration(ctx, targetId) : null;
        // 发布由人在界面里点（用户反馈：草稿 → 已发布要是明确的操作）：新建一律是草稿，更新沿用原来的状态
        const definition = { ...rest, status: old?.data.status === "ready" ? "ready" : "draft" };
        if (old && old.permission !== "edit" && old.permission !== "manage") fail(403, "你对系统集成「{name}」只有查看权限，不能修改", { name: old.name });
        const name = String(rawName ?? "").trim() || old?.name || "";
        if (!name) fail(400, "新建系统集成要给一个名称（name）");
        if (name.length > 80) fail(400, "系统集成的名称不能超过 80 个字符");
        // 与通用接口同一套校验：结构、https 基础地址、动作规则、定义里不能有密钥、出站地址的私网保护
        const data = (await validateResource(ctx, "integration", definition)) as IntegrationConfig;
        const saved = (old ? await updateResource(ctx, old.id, name, data) : await addResource(ctx, "integration", name, data)) as Resource<IntegrationConfig>;
        const version = Number((await getAsset({ ...ctx, system: true }, saved.id, { withData: false })).version ?? 0) + 1;
        // 接入数据的搭建里：页头显示正在接入哪个平台（只在 integration 模式里写，其他模式里什么也不做）
        if (toolContext.sessionId) {
          const next = await setBuildTarget(ctx, toolContext.sessionId, "integration", { id: saved.id, name: saved.name }, toolContext.runId || undefined).catch((e) => {
            console.warn("[tools] 写搭建目标失败：" + (e instanceof Error ? e.message : String(e)));
            return null;
          });
          if (next) toolContext.build = next;
        }
        const conn = await connectionOf(ctx, saved);
        const publicUrl = String(process.env.KUMI_PUBLIC_URL || "").trim().replace(/\/+$/, "");
        // 已发布还是草稿要明说（演示走查：改已发布的集成后，模型照技能里「请用户发布」的套话说成了草稿）
        const published = saved.data.status === "ready";
        // 对话里接入的内置只读模板（接入模式的目标就是它）：填好凭据、试调用通过会自动发布（server/integrations/auto-publish.ts）——
        // 不再照「请用户发布」说（真实复测 r15 第 9 项：回答说「通过后你发布它」）
        const autoPublish = !published && toolContext.build?.active && toolContext.build.kind === "integration" && toolContext.build.target?.id === saved.id && !!standardReadOnlyPlatform(saved.data.actions ?? []);
        const statusNote = published
          ? "这个集成已发布，新定义保存即已生效：用它的 Agent 和应用马上按新定义调用。不要再请用户发布，也不要说成草稿。"
          : autoPublish
            ? "这个集成是草稿，按内置只读模板建的：用户在 connectUrl 填好凭据、试调用通过后会自动发布，不用请用户发布。"
            : "这个集成是草稿：试调通过后，请用户到 connectUrl 的集成详情里点「发布」，发布后 Agent 和应用才能用。";
        const nextNote = conn.connected
          ? "接下来用 test_integration 逐个试调动作。"
          : saved.data.credentialScope === "user"
            ? "请用户打开 connectUrl，用「连接我的账号」连接自己的账号；连好后再用 test_integration 试调。"
            : "请工作空间所有者打开 connectUrl 填写凭据或授权；连好后再用 test_integration 试调。";
        return textResult({
          saved: true,
          created: !old,
          ...brief(saved),
          published,
          version,
          actions: saved.data.actions.map((a) => ({ name: a.name, method: a.method, effect: a.effect })),
          auth: saved.data.auth.type,
          credentialScope: saved.data.credentialScope,
          connected: conn.connected,
          // 额外密钥请求头填了没有（只有是否）
          ...(conn.headers ? { secretHeaders: conn.headers } : {}),
          connectUrl: integrationConnectUrl(saved.id),
          // 客户端凭据没有授权页，不需要回调地址
          ...(saved.data.auth.type === "oauth2" && saved.data.auth.oauth?.grantType !== "client_credentials" ? { redirectUri: `${publicUrl || "<Kumi 访问地址>"}/api/integrations/oauth/callback` } : {}),
          note: `已保存。${statusNote}${nextNote}`,
        });
      },
    };
    tools.push(saveIntegration);

    tc.labels.set("get_integration", "读取系统集成");
    tc.approvalPolicy.set("get_integration", () => false);
    markIdempotent(tc, "get_integration", true);
    markReadOnly(tc, "get_integration", "local");
    const getIntegration: KumiTool<ToolContext, typeof getIntegrationParams, Record<string, never>> = {
      name: "get_integration",
      label: "读取系统集成",
      description: "按 id、slug 或显示名读出一个系统集成的完整定义与当前用户的连接状态（不含任何凭据）。改已有集成前先读它。同名的有多个时会报歧义并列出候选 id：不要猜，用 id 再读或问用户。",
      parameters: getIntegrationParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        await creatorOn(toolContext);
        const ctx = asUser(toolContext);
        const r = await findIntegration(ctx, params.id);
        const conn = await connectionOf(ctx, r);
        return textResult({
          id: r.id,
          name: r.name,
          definition: r.data,
          canEdit: r.permission === "edit" || r.permission === "manage",
          connection: conn,
          connectUrl: integrationConnectUrl(r.id),
        });
      },
    };
    tools.push(getIntegration);

    tc.labels.set("test_integration", "试调用系统集成");
    // 要不要确认按这次要试的动作实时判定（与集成动作工具同一规则：approval ?? 写操作）；读不到集成或动作一律要确认
    tc.approvalPolicy.set("test_integration", async (args) => {
      try {
        const a = (args ?? {}) as { id?: unknown; action?: unknown };
        // 当成来源的 MCP 连接 / Ptengine 档案：动作按它自己的定义判（档案的三个动作都是读）
        const { mcpSourceById } = await import("../ontology/mcp-source.ts");
        const src = await mcpSourceById(asUser(tc), String(a.id ?? "")).catch(() => null);
        const r = src ?? (await findIntegration(asUser(tc), String(a.id ?? "")));
        const action = r.data.actions?.find((x) => x.name === a.action);
        return action ? (action.approval ?? action.effect === "write") : true;
      } catch {
        return true;
      }
    });
    markIdempotent(tc, "test_integration", false);
    const testIntegration: KumiTool<ToolContext, typeof testIntegrationParams, Record<string, never>> = {
      name: "test_integration",
      label: "试调用系统集成",
      description:
        "用当前用户的凭据调用集成的一个动作（草稿也能试），返回 HTTP 状态与响应样本（最多约 8 KB）。写操作需要用户确认，调用前先告诉用户会做什么。" +
        "还没连接时返回 needsConnection: true 与 connectUrl，请用户去连接后再试。",
      parameters: testIntegrationParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        await creatorOn(toolContext);
        const ctx = asUser(toolContext);
        // 当成来源的 MCP 连接 / 导入的 Ptengine 档案（apply_platform_pack、list_sources 给的 integration.id）：不是集成资源，按来源同一条路试调（都是读动作）
        const { mcpSourceById, sourceCaller } = await import("../ontology/mcp-source.ts");
        const src = await mcpSourceById(ctx, params.id).catch(() => null);
        if (src) {
          if (!src.data.actions?.some((a) => a.name === params.action))
            fail(404, "系统集成「{name}」没有动作「{action}」，现有动作：{list}", { name: src.name, action: params.action, list: src.data.actions.map((a) => a.name).join(", ") || "—" });
          const caller = sourceCaller(ctx, src);
          try {
            const out = await caller.call(params.action, params.input && typeof params.input === "object" ? (params.input as Record<string, unknown>) : {}, { signal: context.abortSignal });
            const text = typeof out.data === "string" ? out.data : JSON.stringify(out.data ?? null, null, 2);
            const cut = out.truncated || text.length > INTEGRATION_SAMPLE_CHARS;
            return textResult({ tested: true, integration: { id: src.id, name: src.name, slug: src.data.slug }, action: params.action, ok: out.ok, status: out.status, truncated: cut, sample: cut ? text.slice(0, INTEGRATION_SAMPLE_CHARS) : out.data });
          } finally {
            await caller.close();
          }
        }
        const r = await findIntegration(ctx, params.id);
        if (!r.data.actions?.some((a) => a.name === params.action))
          fail(404, "系统集成「{name}」没有动作「{action}」，现有动作：{list}", { name: r.name, action: params.action, list: r.data.actions.map((a) => a.name).join(", ") || "—" });
        let out: Awaited<ReturnType<typeof callIntegration>>;
        try {
          // 试调用写动作同样记审计 integration.call（与集成动作工具同一份格式）；读动作不记
          out = await callIntegrationAudited(
            ctx,
            r,
            params.action,
            params.input && typeof params.input === "object" ? (params.input as Record<string, unknown>) : {},
            { via: "agent", agentId: toolContext.agentId, sessionId: toolContext.sessionId, ...(toolContext.runId ? { runId: toolContext.runId } : {}) },
            { signal: context.abortSignal },
          );
        } catch (e) {
          // 没连接 / 授权失效不是错误：告诉模型请用户去连接
          if (e instanceof ApiError && e.code === "integration_not_connected") {
            const conn = await connectionOf(ctx, r).catch(() => null);
            return textResult({
              needsConnection: true,
              integration: brief(r),
              action: params.action,
              ...(conn?.needsReauth ? { needsReauth: true } : {}),
              connectUrl: integrationConnectUrl(r.id),
              note:
                r.data.credentialScope === "user"
                  ? "当前用户还没有连接这个集成（或授权已失效）：请用户打开 connectUrl 用「连接我的账号」连接，然后再试。"
                  : "这个集成还没有可用的凭据（或授权已失效）：请工作空间所有者打开 connectUrl 填写凭据或授权，然后再试。",
            });
          }
          throw e;
        }
        const text = typeof out.data === "string" ? out.data : JSON.stringify(out.data ?? null, null, 2);
        const cut = out.truncated || text.length > INTEGRATION_SAMPLE_CHARS;
        return textResult({
          tested: true,
          integration: brief(r),
          action: params.action,
          ok: out.ok,
          status: out.status,
          truncated: cut,
          sample: cut ? text.slice(0, INTEGRATION_SAMPLE_CHARS) : out.data,
          ...(cut ? { note: `响应较大，只保留了前 ${INTEGRATION_SAMPLE_CHARS} 个字符；需要时在动作里加字段筛选或分页参数。` } : {}),
        });
      },
    };
    tools.push(testIntegration);
  }

  if ((memoryCfg as AgentConfig).sandboxTools === true && sandboxOn) {
    tools.push(...createSandboxTools(tc));
  }

  // 项目预览：Agent 在会话沙箱里起好 Web 服务后，preview_app 等端口就绪、给出执行服务的预览地址（/env/expose），
  // 会话里出现预览卡片。不执行任何命令（起服务走 bash，那里有确认），不需要审批。
  if ((memoryCfg as AgentConfig).sandboxTools === true && sandboxOn) {
    tc.labels.set("preview_app", "预览应用");
    tc.approvalPolicy.set("preview_app", () => false);
    markIdempotent(tc, "preview_app", true);
    const previewApp: KumiTool<ToolContext, typeof previewAppParams, Record<string, never>> = {
      name: "preview_app",
      label: "预览应用",
      description:
        "把沙箱里正在运行的 Web 服务给用户预览：返回公网预览地址，会话里出现可交互的预览窗口。" +
        "先用 bash 在后台启动服务并绑定 0.0.0.0，例如：cd /home/user/projects/app && (nohup python3 -m http.server 8000 --bind 0.0.0.0 > /tmp/app.log 2>&1 &)，" +
        "或 (nohup npm run dev -- --host 0.0.0.0 --port 5173 > /tmp/app.log 2>&1 &)；然后用同一个端口调用本工具。" +
        "预览走公网域名：Vite 项目要在 vite.config 里设 server.allowedHosts / preview.allowedHosts 为 true，否则用户只会看到 403。",
      parameters: previewAppParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const env = await requiredSandboxEnv(toolContext);
        if (!env?.exposePort)
          return { content: [{ type: "text", text: "沙箱不可用，无法预览。" }], details: {}, isError: true } as AgentToolResult<Record<string, never>>;
        await check(toolContext, context);
        const ready = await waitForHttp(env, params.port, params.wait_seconds ?? 30, context);
        if (!ready) fail(400, "沙箱里端口 {port} 上没有服务在监听（等了 {seconds} 秒）。请确认服务已在后台启动、绑定 0.0.0.0，必要时看日志排查。", { port: params.port, seconds: params.wait_seconds ?? 30 });
        const base = await env.exposePort(params.port, context);
        if (!base) fail(400, "执行服务暂时拿不到这个端口的预览地址，请稍后重试");
        const url = base!.replace(/\/?$/, "/") + String(params.path ?? "").replace(/^\/+/, "");
        const blocked = await hostBlockedHint(env, params.port, url, context);
        if (blocked) fail(400, blocked);
        const title = (params.title?.trim() || `端口 ${params.port}`).slice(0, 80);
        // Kumi 应用（项目里有 kumi-app.json）：签预览凭据，Kumi 页面用它换短期令牌，预览里的 SDK 就能以用户身份调 Kumi
        // （server/engine/apps/preview-app.ts）。凭据只放 details（给页面），不进模型看到的结果
        let appPreview: { handle: string; name: string; permissions: string[] } | undefined;
        let projectDir = params.project?.trim() ? await env.absolutePath(params.project.trim(), context).then((r) => (r.ok ? r.value : undefined)) : await servedDir(env, params.port, context);
        let snapshot: { root: string; sha: string } | undefined;
        if (projectDir) {
          projectDir = projectDir.replace(/\/+$/, "") || "/";
          const found = await readSandboxManifest(env, projectDir, context);
          if (!found && params.project?.trim()) fail(400, "{dir} 及其上两级目录里没有 kumi-app.json", { dir: projectDir });
          // 源码快照（2026-10-15 稳定性 P1-2）：执行环境被回收后「重新打开预览」先从它还原，不让 Kumi 凭记忆重写（apps/preview-source.ts）
          snapshot = await (await import("./apps/preview-source.ts")).snapshotPreviewSource(toolContext.ctx, env, found?.dir ?? projectDir, context);
          if (found) {
            for (const agentId of Object.values(params.agents ?? {})) await resource(toolContext.ctx, agentId, "agent");
            const bindings = slotBindings(Object.keys(found.manifest.agents), params.agents, toolContext.agentId);
            appPreview = { handle: previewHandle(toolContext.ctx, { sessionId: toolContext.sessionId, dir: found.dir, bindings, port: params.port, snapshot }), name: found.manifest.name, permissions: found.manifest.permissions };
          }
        }
        emit(toolContext.ctx, toolContext.runId, "preview_ready", { url, port: params.port, title, ...(appPreview ? { app: { name: appPreview.name } } : {}) });
        const out = textResult({
          preview: true,
          url,
          port: params.port,
          title,
          ...(appPreview ? { kumiApp: { name: appPreview.name, permissions: appPreview.permissions, note: "预览里的应用以用户身份调用 Kumi（权限与发布后相同）" } } : {}),
          note: "预览地址在沙箱存活期间有效（预览开着时会自动续期，但沙箱仍可能被回收：页面长时间不在前台、或平台维护重启）。预览已经在会话里打开，回复用户时不要写出预览地址、端口或沙箱路径。",
          ...(snapshot
            ? { sourceSnapshot: `已为 ${snapshot.root} 存了源码快照：沙箱被回收后，用户点「重新打开预览」时会先把源码从快照还原到原目录，届时直接安装依赖、重新启动服务并预览，不要重写代码` }
            : {}),
        });
        // 普通网页预览也给一个只能查状态的凭据（没有项目目录、换不了令牌）：页面靠它心跳保活、发现服务停了时换成 Kumi 的说明页
        const previewStatus = { handle: appPreview?.handle ?? previewHandle(toolContext.ctx, { sessionId: toolContext.sessionId, dir: "", bindings: {}, port: params.port, snapshot }) };
        return { ...out, details: { ...(appPreview ? { appPreview } : {}), previewStatus } } as unknown as AgentToolResult<Record<string, never>>;
      },
    };
    tools.push(previewApp);
  }

  // 应用发布（Cloudflare Workers for Platforms）：沙箱里构建好的静态站点发布到工作空间配置的 dispatch namespace，
  // 得到可嵌入用户自家应用的地址，并记成一条 app 资产。对外发布，每次都需要确认。
  // 2026-10-09 起由「能做应用」（appCreator）决定，与内置技能 app-creator 同一个开关（shared/builtin-skills.ts）
  const publishCfg = switchOn(memoryCfg as AgentConfig, "appCreator") && sandboxOn ? await publishSettingsFor(tc.ctx) : undefined;
  // 搭建已结束、但这个对话做过并发布过的应用：open_app_project 照样给，打开时自动重新进入应用搭建（build-modes.ts reopenableApp）
  const reopenTarget =
    !publishCfg && sandboxOn && tc.effectiveCfg && isKumiConfig(tc.effectiveCfg) && !tc.ontologyEval && buildKindsFor(tc.ctx.role).includes("app") ? reopenableApp(tc.build) : null;
  const openCfg = publishCfg ?? (reopenTarget ? await publishSettingsFor(tc.ctx) : undefined);
  if (publishCfg) {
    tc.labels.set("publish_app", "发布应用");
    tc.approvalPolicy.set("publish_app", () => true);
    markIdempotent(tc, "publish_app", false);
    // 确认卡写明「新建」还是「更新已有应用「X」」；不能发布（地址标识被别人的应用占用等）时不发确认卡，直接告诉模型
    (tc.previews ??= new Map()).set("publish_app", (args: unknown, context?: ChordContext) =>
      publishAppPreview(tc.ctx, args, async () => {
        const env = await sandboxEnvOf(tc);
        const path = (args as { path?: unknown } | undefined)?.path;
        if (!env || typeof path !== "string" || !context) return undefined;
        const abs = await env.absolutePath(path, context);
        if (!abs.ok) return undefined;
        return (await readSandboxManifest(env, abs.value.replace(/\/+$/, "") || "/", context))?.manifest.name;
      }),
    );
    const publishApp: KumiTool<ToolContext, typeof publishAppParams, Record<string, never>> = {
      name: "publish_app",
      label: "发布应用",
      description:
        "把沙箱里构建好的静态站点（根部有 index.html，例如 Vite / React 项目的 dist 目录）发布成 Kumi 应用：上线到 Kumi 托管的地址、记录到资产库、" +
        "为用户安装并固定到「工作空间」菜单的「固定的应用」里（appUrl 是 Kumi 里打开它的地址）。项目根目录的 kumi-app.json 是应用的 manifest（名称、Agent 插槽、权限，见 app-creator 技能）。" +
        "需要构建的项目先在沙箱里 npm run build。同名再次发布即更新版本；改已有应用（open_app_project 恢复的）时传 appId 发布新版本。" +
        "发布时会同时保存项目源码（项目根目录 = kumi-app.json 所在目录，或 dist / build / out 的上一级，跳过 node_modules），之后可以在任何会话里用 open_app_project 恢复接着改。发布需要用户确认。",
      parameters: publishAppParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const env = await requiredSandboxEnv(toolContext);
        if (!env)
          return { content: [{ type: "text", text: "沙箱不可用，无法读取要发布的文件。" }], details: {}, isError: true } as AgentToolResult<Record<string, never>>;
        await check(toolContext, context);
        requireEdit(toolContext.ctx);
        const cfg = await publishSettingsFor(toolContext.ctx);
        if (!cfg) fail(400, "应用发布配置已被移除");
        if (!params.name?.trim() && !params.appId) fail(400, "需要 name（新应用）或 appId（给已有应用发布新版本）");
        // 先确认能发布（按 appId 要有编辑权限；地址标识不能被别人的应用占用），不白读一遍沙箱文件（发布时在锁里还会再查一次）
        await planAppPublish(toolContext.ctx, params.name?.trim() ?? "", { ...(params.appId ? { appId: params.appId } : {}) });
        const absR = await env.absolutePath(params.path, context);
        if (!absR.ok) fail(400, "沙箱路径无效：{error}", { error: absR.error.message });
        const publishDir = absR.value.replace(/\/+$/, "") || "/";
        // 应用即扩展：项目里的 kumi-app.json（发布目录或其上两级）是应用的 manifest；没有就是纯展示应用
        const found = await readSandboxManifest(env, publishDir, context);
        const manifest = found?.manifest;
        // 插槽绑定在发布前校验：Agent id 不存在时不能先把线上应用改了再报错
        for (const agentId of Object.values(params.agents ?? {})) await resource(toolContext.ctx, agentId, "agent");
        const files = await readSandboxDirFiles(env, publishDir, context);
        // 代码用到、kumi-app.json 却没申请的权限（走查周报助手 v5）：发出去使用者一打开就 403，先让模型补上再发。
        // 只看实际会加载的页面（应用入口、工具声明的 ui.entry 及其引用的代码；稳定性走查 P2-1）
        const undeclared = undeclaredScopesInCode(files, manifest?.permissions ?? [], manifest ?? {});
        if (undeclared.length)
          // 原因先写权限的显示名（步骤行、发布失败说明给人看的是它；稳定性反馈 C1），标识写在后面给模型照着补
          fail(400, "应用用到的权限还没申请：{labels}。把这些权限（{scopes}）加进 kumi-app.json 的 permissions、重新构建后再发布（不加的话使用者打开应用会报「没有获得权限」）", {
            labels: undeclared.map((sc) => `「${scopeLabel(sc, { agents: manifest?.agents ?? {}, tables: manifest?.tables })}」`).join("、"),
            scopes: undeclared.join("、"),
          });
        // 源码快照（持续迭代）：在改动发布文件之前取，项目根就是发布目录时直接复用
        const source = await captureSource(env, publishDir, found?.dir, files, context);
        if (found?.tools !== undefined) files[TOOLS_PATH] = Buffer.from(found.tools, "utf8");
        // 发布目录就是项目根目录时，manifest 与工具源码不能作为公开静态文件（审查 I6）
        if (found && found.dir.replace(/\/+$/, "") === publishDir) {
          delete files["/kumi-app.json"];
          delete files["/tools.js"];
        }
        const app = await publishFilesAsApp(toolContext.ctx, cfg!, params.name?.trim() ?? "", files, {
          ...(params.appId ? { appId: params.appId } : {}),
          ...(params.title?.trim() ? { title: params.title.trim() } : {}),
          ...(source.files ? { source: source.files } : {}),
          ...(params.changes ? { changes: params.changes } : {}),
          description: params.description,
          agentId: toolContext.agentId,
          sessionId: toolContext.sessionId,
          spa: params.spa !== false,
          ...(manifest ? { manifest } : {}),
          ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        });
        const ref = refOf(app.id);
        // Agent 插槽默认绑发布它的 Agent（Kumi 发布就绑 Kumi；模型明确指定的优先），使用者可以在授权页换
        const bindings = slotBindings(Object.keys(app.data.manifest.agents), params.agents, toolContext.agentId);
        await autoInstallForCreator(toolContext.ctx, ref, bindings);
        // 应用已经上线、版本已写库：登记失败只记日志，不能把这次发布报成失败（否则 Agent 会重发一版，终审 I5）
        await markBuildPublished(toolContext.ctx, toolContext.sessionId, app.id).catch((e) =>
          console.warn("[apps] 登记发布失败：" + (e instanceof Error ? e.message : String(e))),
        );
        emit(toolContext.ctx, toolContext.runId, "artifact_created", { id: app.id, name: app.name });
        // Kumi 的应用搭建（server/engine/build-modes.ts）：发布成功即收尾——记下做的是哪个应用，退出搭建模式（outcome published）。
        // 这次运行的工具不撤（收尾说完再结束），下一条消息起回到日常问答；要再改时模型重新 start_build
        if (toolContext.build?.active && toolContext.build.kind === "app") {
          try {
            const { endBuild, setBuildTarget } = await import("./build-modes.ts");
            await setBuildTarget(toolContext.ctx, toolContext.sessionId, "app", { id: app.id, name: app.name });
            toolContext.build = await endBuild(toolContext.ctx, toolContext.sessionId, "published", toolContext.runId);
          } catch (e) {
            console.warn("[apps] 结束搭建模式失败：" + (e instanceof Error ? e.message : String(e)));
          }
        }
        return textResult({
          published: true,
          created: app.data.version === 1,
          id: app.id,
          ref,
          name: app.name,
          version: app.data.version,
          sourceSaved: !!app.data.sourceSha && !!source.files,
          ...(source.note ? { sourceNote: source.note } : {}),
          iterate: `之后在任何会话里接着改：open_app_project { app: "${app.id}" }，改完构建后 publish_app 传 appId: "${app.id}"`,
          appUrl: `#/apps/${ref}`,
          url: app.data.url,
          files: app.data.fileCount,
          permissions: app.data.manifest.permissions,
          embed: `<iframe src="${app.data.url}" style="width:100%;height:640px;border:0" loading="lazy"></iframe>`,
          // 供应商默认域名不进用户能看到的文字（shared/hosted-url.ts）：地址与嵌入代码在应用页 / 资产页里复制
          ...(isVendorHostedUrl(app.data.url) ? { addressNote: "url 与 embed 只给你测试用：回复用户时写「Kumi 托管地址」，不要写出这个域名；用户在资产库里这个应用的页面上可以复制地址与嵌入代码" } : {}),
          // 带界面的工具（交互卡片 §5.8）：提示在会话里调一次看看界面
          ...(app.data.manifest.tools.some((x) => x.ui)
            ? { next: `在应用页「权限 → 给 Agent 用的工具」里勾选一个 Agent，在会话里调用 ${app.data.manifest.tools.filter((x) => x.ui).map((x) => x.name).join(" / ")} 试一下界面（会话里显示界面需要子域名形式发布）` }
            : {}),
        });
      },
    };
    tools.push(publishApp);
  }

  if (openCfg) {
    // 持续迭代：把应用（或团队模板）的源码恢复到沙箱接着改（spec 2026-10-07-app-creation-design.md §2.2）。只写沙箱，不需要确认。
    tc.labels.set("open_app_project", "打开应用源码");
    tc.approvalPolicy.set("open_app_project", () => false);
    markIdempotent(tc, "open_app_project", false);
    const openAppProject: KumiTool<ToolContext, typeof openAppProjectParams, Record<string, never>> = {
      name: "open_app_project",
      label: "打开应用源码",
      description:
        "把已发布应用（或团队模板）的项目源码恢复到沙箱 /home/user/projects/<目录>/，用来接着改已有应用、或从模板起步做新应用。" +
        "改已有应用：恢复 → 修改 → npm install && npm run build → publish_app 传 appId 发布新版本（不要换名字另建应用）。" +
        "从模板起步：恢复 → 改 kumi-app.json 里的 name 等 → 构建 → publish_app 用新名字发布（不传 appId）。",
      parameters: openAppProjectParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        // 先认目标、再开沙箱：不是这个对话的应用就不用等沙箱
        // 只打开这个对话的应用、或用户这一轮明确点名 / 在提问卡上选了的应用（2026-10-14 晚复测 P0，server/engine/apps/session-target.ts）
        let appName: string | undefined;
        if (params.app) {
          const { checkAppTarget, unbuiltTargetNote } = await import("./apps/session-target.ts");
          const { resolveApp } = await import("./apps/project.ts");
          const refusal = (text: string) => ({ content: [{ type: "text", text }], details: {}, isError: true }) as AgentToolResult<Record<string, never>>;
          let app: Awaited<ReturnType<typeof resolveApp>>;
          try {
            app = await resolveApp(toolContext.ctx, params.app);
          } catch (e) {
            // 这个对话的应用还没建成（目标只有名字）：说明没有源码可恢复，不让模型改去搜别的应用
            const b = toolContext.build ?? null;
            const own = b?.kind === "app" && !b.target?.id && b.target?.name ? b.target.name : "";
            if (own && e instanceof ApiError && e.status === 404) return refusal(unbuiltTargetNote(own));
            throw e;
          }
          const verdict = await checkAppTarget(toolContext, app);
          if (!verdict.ok) return refusal(verdict.note);
          params = { ...params, app: app.id };
          appName = app.name;
        }
        // 搭建已结束（发布收尾等）：打开本会话的应用 / 用户点名的应用时自动重新进入应用搭建，换上搭建工具（下一步就有 publish_app）
        let reentered: string | undefined;
        if (reopenTarget && !activeBuild(toolContext.build) && (params.app || params.template)) {
          const r = await enterBuildInRun(toolContext, "app", params.app ? { id: params.app, name: appName } : undefined, applyBuildTools);
          // i18n-ignore：给模型看的说明（工具结果）
          reentered = r.applied ? "已自动重新进入应用搭建：发布工具从下一步起可以用，改好后照下面的 next 发布新版本。" : "已自动重新进入应用搭建。";
        }
        const env = await requiredSandboxEnv(toolContext);
        if (!env)
          return { content: [{ type: "text", text: "沙箱不可用，无法恢复源码。" }], details: {}, isError: true } as AgentToolResult<Record<string, never>>;
        const opened = await openProject(toolContext.ctx, env, params, context);
        const build = opened.hasPackageJson ? `cd ${opened.path} && npm install && npm run build` : "（纯静态项目，不需要构建）";
        const publishPath = opened.hasPackageJson ? `${opened.path}/dist` : opened.path;
        const next = opened.app
          ? opened.app.canPublish
            ? `修改代码 → ${build} → publish_app { path: "${publishPath}", appId: "${opened.app.id}" } 发布 v${opened.app.version + 1}`
            : `你对这个应用只有查看权限：可以参考源码，但不能给它发布新版本；要发布就用新名字发布成自己的应用（不传 appId）`
          : `改 kumi-app.json 里的 name 等成新应用 → ${build} → publish_app { path: "${publishPath}", name: "<新应用名>" }（不传 appId）`;
        return textResult({
          opened: true,
          ...(reentered ? { reentered } : {}),
          ...opened,
          ...(opened.from === "bundle" ? { note: "这个应用没有保存源码（例如从资产发布的），恢复的是构建产物：直接改这些文件后发布，下次发布就会保存源码。" } : {}),
          contextHint: opened.context.notesMissing
            ? `项目里还没有 ${NOTES_FILE}：先根据现有代码和下面的版本记录写一份（用途、使用者、数据结构、关键决定、待办），之后每次发布前更新它`
            : `先读 context.notes（${NOTES_FILE}）和 context.recentChanges 了解来龙去脉再动手；改完更新 ${NOTES_FILE}，发布时用 changes 写这一版改了什么`,
          next,
        });
      },
    };
    tools.push(openAppProject);
  }

  // 沙箱产出进资产库：写好的项目、生成的 pdf / html / 图片 / 表格，用户在资产库预览和下载。
  // 与 create_artifact 同一个开关（artifactEnabled），只在有沙箱工具时编译。不需要审批（只写本工作空间的资产库）。
  if ((memoryCfg as AgentConfig).sandboxTools === true && sandboxOn && (memoryCfg as AgentConfig).artifactEnabled !== false) {
    tc.labels.set("save_asset", "保存到资产库");
    tc.approvalPolicy.set("save_asset", () => false);
    markIdempotent(tc, "save_asset", false);
    const saveAsset: KumiTool<ToolContext, typeof saveAssetParams, Record<string, never>> = {
      name: "save_asset",
      label: "保存到资产库",
      description:
        "把沙箱里的成果保存到资产库，用户可以在资产库预览和下载：生成的 pdf / docx / xlsx / 图片 / csv、写好的 .html 页面，" +
        "或整个代码项目目录（自动打成 zip）。任务产出了用户要的文件时，完成后调用它，并在回复里说明保存了什么。" +
        "改进之前保存过的产出时传 replace_asset_id，生成新版本。",
      parameters: saveAssetParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        const env = await requiredSandboxEnv(toolContext);
        if (!env)
          return { content: [{ type: "text", text: "沙箱不可用：执行服务没有打开成功，无法从沙箱保存文件到资产库。" }], details: {}, isError: true } as AgentToolResult<Record<string, never>>;
        await check(toolContext, context);
        const payload = await readSandboxPath(env, params.path, context);
        const name = (params.name?.trim() || payload.name).slice(0, 120);
        const base = { description: (params.description ?? "").slice(0, 500), agentId: toolContext.agentId, sessionId: toolContext.sessionId };
        const data =
          payload.format === "html"
            ? { format: "html" as const, content: payload.content, ...base }
            : {
                format: "file" as const,
                content: "",
                fileName: payload.fileName,
                mimeType: payload.mimeType,
                size: payload.bytes.byteLength,
                sha: await storeAssetBytes(toolContext.ctx, payload.bytes),
                ...(payload.entries ? { entries: payload.entries } : {}),
                ...base,
              };
        let a: Resource;
        if (params.replace_asset_id) {
          const old = await resource(toolContext.ctx, params.replace_asset_id, "artifact");
          a = await updateResource(toolContext.ctx, old.id, name, data);
        } else {
          a = await addResource(toolContext.ctx, "artifact", name, data);
        }
        emit(toolContext.ctx, toolContext.runId, "artifact_created", { id: a.id, name: a.name });
        return textResult({
          created: true,
          id: a.id,
          name: a.name,
          format: data.format,
          ...(data.format === "file" ? { fileName: data.fileName, mimeType: data.mimeType, size: data.size, files: data.entries?.length } : {}),
          updated: !!params.replace_asset_id,
        });
      },
    };
    tools.push(saveAsset);
  }

  // 应用工具（spec 2026-10-06 §8）：本次运行的用户给这个 Agent 开了工具的应用。API Key 触发的运行没有用户安装记录，不带。
  if (!tc.ctx.apiKeyId) {
    for (const { app, install } of await appsWithToolsFor(tc.ctx, tc.agentId)) {
      for (const spec of app.manifest.tools) {
        // manifest v2：visibility 只有 app 的工具只给应用自己的界面调（交互卡片 §5.3）
        if (spec.visibility && !spec.visibility.includes("model")) continue;
        const name = appToolName(app, spec.name);
        if (tools.some((t) => t.name === name)) continue;
        tc.labels.set(name, `${app.name} · ${spec.description}`);
        tc.approvalPolicy.set(name, () => spec.effect === "write" || spec.approval === true);
        // 写工具的预览：确认卡上显示「发出去的样子」（与集成动作同一套，审批钩子在插入确认记录前调用）
        if (spec.preview)
          (tc.previews ??= new Map()).set(name, async (args: unknown, context?: ChordContext) => {
            const current = (await appsWithToolsFor(tc.ctx, tc.agentId)).find((x) => x.app.ref === app.ref);
            return current ? appToolPreview(tc.ctx, current.app, current.install, spec.name, args, context) : undefined;
          });
        markIdempotent(tc, name, false);
        tools.push({
          name,
          label: `${app.name} · ${spec.name}`,
          description: `${spec.description}\n\n【应用「${app.name}」】`,
          parameters: Type.Unsafe(spec.parameters),
          executionMode: "sequential",
          async execute(_toolCallId, params, _onUpdate, toolContext: ToolContext, _invocation, context) {
            await check(toolContext, context);
            // 执行时重新读：期间应用被下线 / 取消分享、或用户关掉了这个 Agent 的工具，都不再执行
            const current = (await appsWithToolsFor(toolContext.ctx, toolContext.agentId)).find((x) => x.app.ref === app.ref);
            if (!current || !current.app.manifest.tools.some((t) => t.name === spec.name)) fail(403, "应用工具已不可用或已被关闭");
            try {
              const raw = await callAppTool(toolContext.ctx, current!.app, current!.install, spec.name, params, context.abortSignal);
              return appToolResult(raw, current!.app, spec, toolContext.showCard !== false);
            } catch (e) {
              return { content: [{ type: "text", text: (e as Error).message }], details: {}, isError: true } as AgentToolResult<Record<string, never>>;
            }
          },
        });
      }
    }
  }

  // 会话里的附件读成行（server/engine/attachments-read.ts）：会话有已发送的附件时提供。不需要沙箱、只读、免确认；
  // 结果有 [step:…]，卡片可以用 $ref 精确引用某一格（spec §16.1 第 8 条）。
  const sentUploads = tc.sessionId ? (await listUploads(tc.ctx, tc.sessionId).catch(() => [])).filter((u) => !u.pending) : [];
  if (sentUploads.length) {
    tc.approvalPolicy.set("read_attachment", () => false);
    markIdempotent(tc, "read_attachment", true);
    markReadOnly(tc, "read_attachment", "local");
    tc.labels.set("read_attachment", "读取附件");
    const readAttachmentTool: KumiTool<ToolContext, typeof readAttachmentParams, Record<string, never>> = {
      name: "read_attachment",
      label: "读取附件",
      description:
        "把本会话里用户上传的 CSV / TSV / XLSX / JSON 附件解析成结构化的行：{ columns, rows: [{ 列名: 值 }], totalRows, truncated }，不需要沙箱。" +
        "一次默认 200 行、最多 500 行（结果不超过 64 KB），truncated 为 true 时按 note 用 offset 继续读；XLSX 默认读第一个工作表，用 sheet 选别的。" +
        "结果里的 columnStats 是全表数值列的统计（sum 合计、avg 平均、min、max，只读一页时也是全表）：合计、平均这类数字必须照抄 columnStats，不要自己把行加起来、不要心算。" +
        "按某一列分组、筛选后再合计 / 计数 / 平均（每个渠道成交几单、每类内容的转化），用 query_table 查这份附件（id 填附件的 id），不要自己数行、加行。" +
        "要在 show_card 里用附件的数字，先调用它，再用 $ref 引用这次结果里的值，例如 { \"$ref\": \"<这次的 id>#/rows/3/revenue\" }（rows 的下标从 0 开始，相对这次返回的第一行；列名里的 / 写成 ~1）。\n本会话的附件：\n" +
        sentUploads
          .slice(-30)
          .map((u) => `- ${u.name}（id: ${u.id}）`)
          .join("\n"),
      parameters: readAttachmentParams,
      executionMode: "sequential",
      async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
        await check(toolContext, context);
        const out = await readAttachment(toolContext.ctx, toolContext.sessionId, params);
        // 全表数值列统计记到这次运行上：回答里的合计 / 平均由运行保护核对（稳定性审查 I2）
        noteTableRead(toolContext.runId, out);
        return textResult(await maskTable(toolContext, out, context.abortSignal));
      },
    };
    tools.push(readAttachmentTool);
  }

  // 会话里 @ 的资产（server/engine/references.ts）与工作空间资产（server/engine/workspace-assets.ts）：
  //   - Agent 开着「可以读取工作空间资产」（默认开）时：search_assets、read_reference、query_table 一直都有，读的是当前运行用户
  //     有查看权限的工作空间资产；@ 的内容是「精确指定 + 优先」（随消息内联、检索时排在最前）。search_references 不再单独提供
  //     （search_assets 覆盖它：同样按名称、描述、正文检索，@ 范围里的排在最前）。
  //   - 关着时：和以前一样，会话有引用范围时才有 read_reference / search_references，只能读 @ 范围里的内容。
  // 按会话编译——子 Agent 的工具集也按同一个会话、同一个用户编译，委派时继承发起者的权限与范围。
  // 只读、免确认、幂等；每次调用都用当前运行用户的权限复查。写数据表（table_insert / table_update）的规则不变：只写 @ 范围里的表。
  const scope = await scopeRows(tc.ctx, tc.sessionId);
  const workspace = workspaceAssetsOn(memoryCfg as AgentConfig);
  const access = workspace ? ("workspace" as const) : ("scope" as const);
  // 会话里有表格附件时也要 query_table（按列分组汇总附件，server/engine/attachment-query.ts），哪怕没有引用范围、关了「读取工作空间资产」
  const tableUploads = sentUploads.filter((u) => tableFormatOf(u));
  if (scope.length || workspace || tableUploads.length) {
    if (scope.length || workspace) {
      const listed = scope.length ? scopeSummary(scope) : "";
      const readNames = workspace ? ["read_reference", "search_assets"] : ["read_reference", "search_references"];
      for (const name of readNames) {
        tc.approvalPolicy.set(name, () => false);
        markIdempotent(tc, name, true);
        markReadOnly(tc, name, "local");
      }
      tc.labels.set("read_reference", workspace ? "读取资产" : "读取引用的内容");
      if (workspace) tc.labels.set("search_assets", "搜索资产");
      else tc.labels.set("search_references", "在引用范围里搜索");
      const readReferenceTool: KumiTool<ToolContext, typeof readReferenceParams, Record<string, never>> = {
        name: "read_reference",
        label: workspace ? "读取资产" : "读取引用的内容",
        description: workspace
          ? "读取工作空间里当前用户有权查看的一项资产：页面、文件、消息、数据表（结构 + 第一页）、应用（说明与它的数据表）、本体（只有元信息）、对话（文字记录）、目录（清单）。" +
            "id 来自 search_assets 的结果、「可能相关的资产」提示、引用块或目录清单。文本按 offset（字符）分段返回，结果里有 nextOffset 时用它继续读；二进制文件在开启沙箱工具时放进沙箱并返回路径。" +
            "表格文件（CSV / TSV / XLSX / JSON）返回结构化的行 { columns, rows, totalRows, truncated }，offset 按行；卡片里用 $ref 引用某一格，例如 <这次的 id>#/rows/3/revenue。" +
            "表格文件的 columnStats 是全表数值列的统计（sum 合计、avg 平均、min、max）：合计、平均这类数字必须照抄它，不要自己把行加起来、不要心算。" +
            "页面、正文是纯文本，$ref 指不进去：把原文里的数字直接写进 $calc 的参数，并在 sources 里写这次的 id。回答时写明出处（资产名）。" +
            "模型连接、集成、工具、MCP 的配置和记忆读不到；没有权限的内容读不到，也不要猜。" +
            (listed ? "\n用户在本会话里 @ 的内容（优先）：\n" + listed : "")
          : "读取用户在本会话里引用的资产（页面、文件、消息、目录）及被引用目录里的内容。文本按 offset（字符）分段返回，结果里有 nextOffset 时用它继续读；" +
            "目录返回清单；二进制文件在开启沙箱工具时放进沙箱并返回路径。只能读引用范围内的内容，子 Agent 在同一会话里也能用。" +
            "表格文件（CSV / TSV / XLSX / JSON）返回结构化的行 { columns, rows, totalRows, truncated }，offset 按行；卡片里用 $ref 引用某一格，例如 <这次的 id>#/rows/3/revenue。" +
            "表格文件的 columnStats 是全表数值列的统计（sum 合计、avg 平均、min、max）：合计、平均这类数字必须照抄它，不要自己把行加起来、不要心算。" +
            "页面、正文是纯文本，$ref 指不进去：把原文里的数字直接写进 $calc 的参数，并在 sources 里写这次的 id。\n本会话的引用范围：\n" +
            listed,
        parameters: readReferenceParams,
        executionMode: "sequential",
        async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
          await check(toolContext, context);
          // 资产里的个人信息（手机、邮箱、证件号）交给模型前打码，模型拿不到原值（门槛 I07，shared/pii-text.ts）
          const out = await readReference(toolContext.ctx, toolContext.sessionId, params.id, params.offset, {
            env: () => sandboxEnvOf(toolContext),
            context,
            sheet: params.sheet,
            access: await accessNow(toolContext, access),
          });
          noteTableRead(toolContext.runId, out);
          return textResult(await maskTable(toolContext, out, context.abortSignal));
        },
      };
      tools.push(readReferenceTool);
      if (workspace) {
        const searchAssetsTool: KumiTool<ToolContext, typeof searchAssetsParams, Record<string, never>> = {
          name: "search_assets",
          label: "搜索资产",
          description:
            "在工作空间里当前用户有权查看的资产中检索：页面、文件、消息、数据表、应用、本体、对话、目录，按名称、描述与正文匹配（多个关键词用空格分开，命中越多越靠前，名称命中优先，用户 @ 的排在最前）。" +
            "用户提到工作空间里的东西（「上次那份周报」「我们的品牌手册」「那张预算表」「之前聊过的方案」）时，先用它找，再用 read_reference 读取（数据表用 query_table）；不要让用户去 @，也不要说看不到。" +
            "返回 { results: [{ id, kind, name, folder, updated, description, snippet }], nextCursor }，每页最多 20 条，nextCursor 不为空时原样传回继续翻页。query 留空按更新时间列出；kind 只看一种类型。" +
            "搜不到就换个说法再搜一次（更短的关键词、同义词），仍然没有就如实告诉用户，请他说出名称。",
          parameters: searchAssetsParams,
          executionMode: "sequential",
          async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
            await check(toolContext, context);
            if ((await accessNow(toolContext, "workspace")) !== "workspace") fail(403, "当前 Agent 已关闭「读取工作空间资产」：只能读取用户 @ 的内容");
            const found = await searchAssets(toolContext.ctx, { query: params.query ?? "", kind: params.kind, cursor: params.cursor, sessionId: toolContext.sessionId, excludeIds: [toolContext.sessionId] });
            // 按名字找应用时，装上的商店应用也算（它们不是本空间的资产）：只在第一页、按名称包含匹配，带上 openUrl
            if (params.kind === "app" && !params.cursor && params.query?.trim()) found.results.push(...(await installedStoreAppHits(toolContext.ctx, params.query)));
            // 片段只是摘要：回答要用资产里的内容就先 read_reference 读（出处按读过的记，门槛 I01：只看片段就回答，出处里没有这份资产）
            // i18n-ignore：给模型看的说明
            // 打开应用的说明只在结果里有应用时给（放在工具说明里会让每次运行的提示都变长，小上下文窗口的模型因此提前压缩历史）
            const appNote = found.results.some((r) => r.openUrl) ? " 应用的 openUrl 是站内地址：用户要打开它时，回答里写成 Markdown 链接，例如 [打开「花费看板」](openUrl)，不要只描述应用在哪。" : "";
            const readNote = "snippet 只是片段：回答里要用某份资产的内容（数字、标准、结论），先用 read_reference 读它再答，出处按读过的资产记。" + appNote;
            return textResult(maskPersonalValues(found.results.length ? { ...found, note: found.note ? `${found.note} ${readNote}` : readNote } : found));
          },
        };
        tools.push(searchAssetsTool);
      } else {
        const searchReferencesTool: KumiTool<ToolContext, typeof searchReferencesParams, Record<string, never>> = {
          name: "search_references",
          label: "在引用范围里搜索",
          description:
            "只在本会话的引用范围里搜索（被引用的资产，以及被引用目录下的全部页面、文件、消息），按名称、描述与正文匹配；多个关键词用空格分隔，命中越多越靠前。" +
            "query 留空列出范围里的内容。找到后用 read_reference 读全文。",
          parameters: searchReferencesParams,
          executionMode: "sequential",
          async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
            await check(toolContext, context);
            return textResult(await searchScope(toolContext.ctx, toolContext.sessionId, params.query ?? ""));
          },
        };
        tools.push(searchReferencesTool);
      }
    }

    // 数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）：范围里有数据表或目录时提供 query_table（只读、免确认）；
    // Agent 开了「数据表写入」时再提供 table_insert / table_update（每次确认，要对表有编辑权限）。都按当前运行用户的权限复查。
    // 工作空间模式下 query_table 一直都有，查当前用户有查看权限的数据表；写工具仍只写 @ 范围里的表（规则不变）
    const scopeHasTables = scope.some((r) => r.kind === "table" || r.kind === "folder");
    if (workspace || scopeHasTables || tableUploads.length) {
      const openScoped = async (t: ToolContext, id: string, need: "view" | "edit") => {
        const a = need === "view" && (await accessNow(t, access)) === "workspace" ? await workspaceAsset(t.ctx, id) : await scopedAsset(t.ctx, t.sessionId, id);
        if (a.kind !== "table") fail(400, "这项内容不是数据表；数据表以外的内容用 read_reference 读取");
        if (need === "edit" && !["edit", "manage"].includes(a.permission)) fail(403, "你对这张数据表只有查看权限，不能写入");
        const h = a.locatorId ? await openTableById(a.locatorId) : null;
        if (!h) fail(400, "这是应用的键值数据，没有表结构：用 read_reference 读取");
        return { a, h: h! };
      };
      tc.approvalPolicy.set("query_table", () => false);
      markIdempotent(tc, "query_table", true);
      // 只读：没登记时 loop-guard 把它当写操作，每次成功都清空已缓存的读结果
      markReadOnly(tc, "query_table", "local");
      tc.labels.set("query_table", "查询数据表");
      const queryTableTool: KumiTool<ToolContext, typeof queryTableParams, Record<string, never>> = {
        name: "query_table",
        label: "查询数据表",
        description:
          (!workspace && !scopeHasTables
            ? "查询本会话里用户上传的表格附件（CSV / TSV / XLSX 第一个工作表 / JSON；id 填附件的 id，列名就是附件的表头）：按条件筛选、排序、翻页，或做统计（count / sum / avg / min / max，可按列分组，日期按 day / month / year 分桶）。"
            : workspace
            ? "查询工作空间里当前用户有权查看的数据表（id 来自 search_assets、提示或引用块）：按条件筛选、排序、翻页，或做统计（count / sum / avg / min / max，可按列分组，日期按 day / month / year 分桶）。"
            : "查询用户在本会话里引用的数据表（以及被引用目录里的数据表）：按条件筛选、排序、翻页，或做统计（count / sum / avg / min / max，可按列分组，日期按 day / month / year 分桶）。") +
          "返回 { columns, total, rows, nextCursor } 或 { columns, groups }；rows 的每一行是 { _id, 列名: 值, … }。" +
          "卡片里的数字用 $ref 引用这次结果，例如 { \"$ref\": \"<这次的 id>#/rows/0/amount\" }、{ \"$ref\": \"<这次的 id>#/groups/1/sum_amount\" }，整列用 \"rows\": { \"$ref\": \"<id>#/groups\", \"map\": { … } }。" +
          "要合计、平均、分组的数字一律用 aggregate 让数据库算，不要自己把行加起来。" +
          (tableUploads.length && (workspace || scopeHasTables) ? "也能查本会话里用户上传的表格附件（CSV / TSV / XLSX 第一个工作表 / JSON；id 填附件的 id），写法一样，列名就是附件的表头。" : ""),
        parameters: queryTableParams,
        executionMode: "sequential",
        async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
          await check(toolContext, context);
          // 会话里的表格附件：按同一套查询引擎查（server/engine/attachment-query.ts），打码与 read_attachment 一致
          const upload = await sentTableUpload(toolContext.ctx, toolContext.sessionId, params.id);
          if (upload) {
            const signal = context.abortSignal;
            const out = await queryAttachment(toolContext.ctx, toolContext.sessionId, upload, params, { masksOf: (sample) => readMasks({ ctx: toolContext.ctx, runId: toolContext.runId, ...(signal ? { signal } : {}) }, sample) });
            noteTableRead(toolContext.runId, out);
            return textResult(await maskTable(toolContext, out, signal));
          }
          // 附件 id 抄错了（实测：模型把 up_9a4e… 抄成更长的一串）：列出本会话的表格附件，不说「找不到这项内容」
          if (/^up_/.test(String(params.id ?? "").trim()) && tableUploads.length) {
            const sent = (await listUploads(toolContext.ctx, toolContext.sessionId).catch(() => [])).filter((u) => !u.pending && tableFormatOf(u));
            // i18n-ignore：给模型看的工具错误
            throw new Error(`本会话里没有这个附件：${String(params.id).slice(0, 60)}。本会话的表格附件：${sent.map((u) => `${u.name}（${u.id}）`).join("、") || "（没有）"}`);
          }
          const { a, h } = await openScoped(toolContext, params.id, "view");
          // 与应用的 kumi.assets.query 同一个函数（server/engine/workspace-assets.ts）
          const out = await queryTableOf(a, h, params);
          // 统计结果（groups）里的数：回答里的合计 / 平均写的是它们也算对（稳定性审查 I2）
          noteTableRead(toolContext.runId, out);
          return textResult(await maskTable(toolContext, out, context.abortSignal));
        },
      };
      tools.push(queryTableTool);

      if (scopeHasTables && (memoryCfg as AgentConfig).tableWrite === true) {
        const writeOn = async (t: ToolContext) => {
          const cfgNow = (await agentCfgOf(t));
          if (cfgNow.tableWrite !== true) fail(403, "当前 Agent 已关闭「数据表写入」");
        };
        for (const name of ["table_insert", "table_update"]) {
          tc.approvalPolicy.set(name, () => true);
          markIdempotent(tc, name, false);
        }
        tc.labels.set("table_insert", "往数据表里加一行");
        tc.labels.set("table_update", "修改数据表的一行");
        const actorOf = (t: ToolContext, permission: string) => ({ ctx: { ...t.ctx, trusted: false }, canEditAll: permission === "manage" || t.ctx.role === "owner" });
        // 撞了唯一约束：告诉模型下一步怎么做（查出已有的那一行、问用户），而不是换个写法再插一遍
        const explainUnique = (e: unknown): never => {
          if (e instanceof ApiError && e.code === "unique_violation") {
            const columns = (e.details?.columns as string[] | undefined) ?? [];
            throw new ApiError(409, msg("{reason}（unique_violation，唯一约束的列：{columns}）。不要用同样的值重试：先用 query_table 按这几列查出已有的那一行，再问用户是修改那一行还是放弃"), {
              params: { reason: e.message, columns: columns.join(" + ") },
              code: "unique_violation",
              details: e.details,
            });
          }
          throw e;
        };
        const tableInsertTool: KumiTool<ToolContext, typeof tableInsertParams, Record<string, never>> = {
          name: "table_insert",
          label: "往数据表里加一行",
          description:
            "往用户在本会话里引用的数据表加一行（按表结构校验，列名与类型先用 query_table 看清楚）。每次都要用户确认。" +
            "表有唯一约束（query_table 结果里列上的 unique: true、表上的 unique 组合）时，先按这几列查一下有没有已有的行；撞上了会报 unique_violation，不要换个写法重插。",
          parameters: tableInsertParams,
          executionMode: "sequential",
          async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
            await check(toolContext, context);
            await writeOn(toolContext);
            const { a, h } = await openScoped(toolContext, params.id, "edit");
            if (toolContext.ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
            const [row] = await insertRows(h, actorOf(toolContext, a.permission), [params.row]).catch(explainUnique);
            await audit(toolContext.ctx, "table.row.insert", a.id, { table: h.name, row: row._id, via: "agent", agentId: toolContext.agentId, sessionId: toolContext.sessionId });
            return textResult({ id: a.id, name: a.name, row });
          },
        };
        const tableUpdateTool: KumiTool<ToolContext, typeof tableUpdateParams, Record<string, never>> = {
          name: "table_update",
          label: "修改数据表的一行",
          description: "修改用户在本会话里引用的数据表里的一行（rowId 是 query_table 结果里的 _id；patch 只写要改的列，null 是清空）。每次都要用户确认。",
          parameters: tableUpdateParams,
          executionMode: "sequential",
          async execute(_toolCallId, params, _onUpdate, toolContext, _invocation, context) {
            await check(toolContext, context);
            await writeOn(toolContext);
            const { a, h } = await openScoped(toolContext, params.id, "edit");
            if (toolContext.ctx.role === "viewer") fail(403, "你是查看者，不能这样做；需要编辑权限请联系所有者。");
            const row = await updateRow(h, actorOf(toolContext, a.permission), params.rowId, params.patch).catch(explainUnique);
            await audit(toolContext.ctx, "table.row.update", a.id, { table: h.name, row: row._id, columns: Object.keys(params.patch).slice(0, 50), via: "agent", agentId: toolContext.agentId, sessionId: toolContext.sessionId });
            return textResult({ id: a.id, name: a.name, row });
          },
        };
        tools.push(tableInsertTool, tableUpdateTool);
      }
    }
  }

  // 任务标题（工作卡片的标题，server/engine/task-title.ts）：有取数类工具时才有（一个工具都没有、只能展示的不需要），放在最后；
  // 不需要确认、幂等、不碰数据（本体评估只留白名单里的工具，不含它）
  if (tools.some((x) => isFetchTool(x.name)) && !tools.some((x) => x.name === TASK_TITLE_TOOL)) {
    tc.labels.set(TASK_TITLE_TOOL, "任务标题");
    tc.approvalPolicy.set(TASK_TITLE_TOOL, () => false);
    markIdempotent(tc, TASK_TITLE_TOOL, true);
    tools.push(taskTitleTool() as unknown as KumiTool<ToolContext>);
  }

  tools.push(...historyTools);

  // 搭建模式下首轮工具 ≤ 40（Task 16 评审 I5）：与这种搭建无关的写入类工具按需——
  //   本体写入类（导入、提议变更、自动规则、背景信息写入、外部信号）在本体搭建以外记成 load_integration 目录里的「写入本体」一组
  //   （只读的 describe / query / compute / resolve / find_context 留首轮；放目录而不是挂 ontology-builder 技能：那份技能只在本体搭建里有，
  //   在别的搭建里列进技能目录会让每种搭建的系统提示词多约 250 tokens）。
  //   本体搭建：构建链留首轮，与搭本体无关、按意图才用的按需（deferred-tools.ts ONTOLOGY_BUILD_*）。
  if (kumiRun) {
    const build = activeBuild(tc.build);
    if (build && build.kind === "ontology") await deferOntologyBuildTools(tc, tools, integrationGroups);
    if (build && build.kind !== "ontology") {
      const { ONTOLOGY_WRITE_TOOLS } = await import("./deferred-tools.ts");
      const names = new Set([...ONTOLOGY_WRITE_TOOLS, "setup_external_signals"]);
      const writes = tools.filter((t) => names.has(t.name));
      if (writes.length)
        integrationGroups.push({
          family: "integration",
          key: "ontology_writes",
          // i18n-ignore：给模型看的目录项
          name: "写入本体",
          // i18n-ignore：给模型看的目录项
          description: "往本体里写：导入文件的数据、提议本体变更、建 / 改 / 停自动规则、录入背景信息、设置外部信号（读本体的工具首轮就有，不用加载）",
          tools: writes.map((t) => ({ name: t.name, title: String(t.label ?? t.name), description: String(t.description ?? "") })),
        });
    }
  }
  // 主助手 Kumi：集成动作改为按需加载（load_integration），首轮不激活；在这里做是为了搭建模式切换后重编译（applyBuildTools）时一并更新
  return kumiRun ? deferIntegrationTools(tc, tools, integrationGroups, check) : tools;
}

/**
 * 本体搭建模式的按需工具（deferred-tools.ts ONTOLOGY_BUILD_*）：接入工具记成跟着 integration-creator / mcp-creator 的技能组（这个技能没绑定、或这次就是用它开始的
 * 时候退回目录 / 不推迟），规则 / 背景信息 / 记忆 / 保存成资产 / 数据表与本体动作（onto_*）进 load_integration 目录。构建链本身（含评审 start_review）留在首轮。
 */
async function deferOntologyBuildTools(tc: ToolContext, tools: KumiTool<ToolContext>[], integrationGroups: DeferredGroup[]): Promise<void> {
  const D = await import("./deferred-tools.ts");
  const byName = new Map(tools.map((t) => [t.name, t]));
  const meta = (names: readonly string[]) => names.filter((n) => byName.has(n)).map((n) => ({ name: n, title: String(byName.get(n)!.label ?? n), description: String(byName.get(n)!.description ?? "") }));
  const skillGroups: DeferredGroup[] = [];
  const toCatalog: string[] = [];
  for (const [skill, names] of Object.entries(D.ONTOLOGY_BUILD_SKILL_TOOLS)) {
    const list = meta(names);
    if (!list.length || tc.invokedSkill === skill) continue;
    if (tc.skills.some((s) => s.name === skill)) skillGroups.push({ family: "skill", key: skill, name: skill, description: "", tools: list });
    else toCatalog.push(...list.map((x) => x.name));
  }
  for (const g of D.ONTOLOGY_BUILD_GROUPS) {
    const list = meta(g.tools);
    if (list.length) integrationGroups.push({ family: "integration", key: g.key, name: g.name, description: g.description, tools: list });
  }
  // 本体动作（改预算、暂停活动……，随本体增长）：搭本体时用不上，要用时加载
  const actions = tools.filter((t) => t.name.startsWith("onto_")).map((t) => t.name);
  if (actions.length)
    integrationGroups.push({
      family: "integration",
      key: "ontology_actions",
      // i18n-ignore：给模型看的目录项
      name: "本体动作",
      // i18n-ignore：给模型看的目录项
      description: "执行本体里的业务动作（改预算、暂停活动……，要用户确认）",
      tools: meta(actions),
    });
  if (toCatalog.length)
    integrationGroups.push({
      family: "integration",
      key: "ontology_connect",
      // i18n-ignore：给模型看的目录项
      name: "接入数据",
      // i18n-ignore：给模型看的目录项
      description: "建 / 补系统集成、接 MCP 服务（save_integration、test_integration、save_mcp…）",
      tools: meta(toCatalog),
    });
  tc.deferred = [...(tc.deferred ?? []).filter((g) => !(g.family === "skill" && g.key in D.ONTOLOGY_BUILD_SKILL_TOOLS)), ...skillGroups];
}

/**
 * Task 11：在 compileTools(tc) 的同步骨架之上，并入 tc.mcpServers 里每个 MCP 资源
 * 动态发现的远端工具。之所以单独提供这个异步函数而不是把 compileTools 本身改成
 * 异步：内置工具的编译纯粹是构造对象、不需要任何 I/O，MCP 工具需要先真的连上远端
 * 拿一次工具列表（`connectMcp` 是异步的）——见本文件对 compileTools 的注释。
 *
 * 业务逻辑照搬 server/runtime.ts:794-850（executeRun 里 `for (const mid of
 * cfg.mcpIds)` 这一段），行为上唯一的调整是把原来"整段跑在一次 executeRun 里、
 * 任何一步失败都会让整次运行连同内置工具一起崩掉"的隐式耦合拆开，显式处理三种
 * "不应让整个编译失败"的情况（brief 明确要求，不留给实现者临场发挥）：
 *
 *   1. 单个 MCP 服务器连接失败（网络不通/鉴权失败/协议握手失败……）：记一条可见
 *      警告，跳过这个服务器，其它 MCP 服务器与全部内置工具不受影响。
 *   2. `enabledTools` 为空：跳过，连接都不建立——这是最常见的情况（MCP 资源刚创建
 *      还没勾选任何工具），不值得为它建立一次连接，与旧 runtime.ts 的
 *      `if (!r.data.enabledTools?.length) continue` 完全一致。
 *   3. 远端工具名与已产出的工具（内置工具，或更早处理的另一个 MCP 服务器）冲突：
 *      内置工具优先，远端同名工具被丢弃并记一条可见警告；不做自动改名——改名会让
 *      模型拿到一个与 MCP 服务器自己文档不一致的工具名，调用时更容易出错。
 *
 * 三层权限检查全部保留在下面每个工具各自的 execute() 里（对照 runtime.ts 三处）：
 *   - 注册时（本函数）：`enabledTools` 非空才建立连接、才产出工具。
 *   - 调用时（execute 开头）：重新读一次 mcp 资源 + agent 资源，
 *     `enabledTools.includes(mt.name) && agent.mcpIds.includes(mid)`，否则
 *     `fail(403, "MCP 工具权限已撤销")`。
 *   - 执行时（真正调用 connection.client.callTool 之前）：再查一次，且额外比对
 *     `latest.updatedAt !== r.updatedAt`（r 是本函数注册这个工具时的资源快照）——
 *     哪怕 enabledTools/mcpIds 都没变，只要这个 MCP 资源本身被编辑过（url、headers、
 *     transport……），也应该强制重新发起任务，而不是静默复用一个可能已经指向旧
 *     配置的连接对象。否则 fail(403, "MCP 权限或配置已变更，请重新运行")。
 *   （这两层在旧架构里分别对应 perform() 调用前的检查、和 perform() 的 fn 内部
 *   "latest" 检查；本架构里 execute() 只在 before_tool 审批钩子放行之后才会被调用，
 *   所以两层检查在单次 execute() 内部紧挨着执行、之间通常没有实际的时间流逝——但
 *   仍然分别保留，因为第二层多比对的 updatedAt 是相对"注册时刻"的漂移，覆盖的是
 *   "compileAllTools 编译出的工具列表被沿用了很久（同一个会话的后续多轮对话）、
 *   期间这个 MCP 资源被编辑过"这种场景，不是单次 execute() 内部的竞态。）
 *
 * MCP 连接的生命周期与清理：见 ToolContext.mcpConnections 字段注释——本函数
 * 只负责把连接建立起来、注册进 tc.mcpConnections，不负责关闭；关闭的责任在调用方
 * （真正驱动这次运行的代码）。
 */
/** connectMcp + 截止信号：信号先到就当失败返回；之后才连上的连接立即关掉，不泄漏。 */
/**
 * 外部 MCP 服务的 elicitation（交互卡片 §5.7.1）走提问卡（与 ask_user 同一套等人机制）：表单模式、schema 能归一化才问，
 * 标明「来自 MCP 服务「X」」；回答 → accept + 值，跳过 → decline，超时 → cancel；没人能回答的运行、URL 模式一律 decline。
 */
async function mcpElicit(tc: ToolContext, r: { id: string; name: string }, callId: string, params: { mode?: string; message?: string; requestedSchema?: unknown }) {
  if (params.mode === "url") return { action: "decline" as const };
  const norm = normalizeFormSchema(params.requestedSchema);
  if (!norm.ok) return { action: "decline" as const };
  const message = String(params.message ?? "").trim();
  const title = (message.length > 80 ? message.slice(0, 79) + "…" : message) || "需要补充信息";
  const q = { title, ...(message.length > 80 ? { description: message.slice(0, 500) } : {}), form: norm.schema, allowSkip: true, from: { kind: "mcp" as const, name: r.name } };
  const aid = computeActionId(tc.runId, callId, `elicit:${r.id}`, params);
  const o = await askHuman(tc, aid, callId, q);
  if (o.kind === "answered") return { action: "accept" as const, content: o.values as Record<string, unknown> };
  if (o.kind === "timeout" || o.kind === "cancelled") return { action: "cancel" as const };
  return { action: "decline" as const };
}

function connectWithin(ctx: KumiContext, rid: string, signal: AbortSignal, opts: McpConnectOptions = {}) {
  const pending = connectMcp(ctx, rid, signal, opts);
  return new Promise<Awaited<typeof pending>>((resolve, reject) => {
    const onAbort = () => {
      reject(new Error("连接超时或运行已中止"));
      void pending.then((c) => c.close()).catch(() => {});
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (c) => {
        signal.removeEventListener("abort", onAbort);
        resolve(c);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
type McpConnection = Awaited<ReturnType<typeof connectMcp>>;

/** 已连上的 MCP 中途重连时要重新授权（server/mcp.ts openClient 的报错）：同样算「用到时连不上」 */
// i18n-ignore：认服务端自己的报错文字（结构：固定的内部报错；没命中只是按普通连不上提醒）
const MCP_REAUTH = /这个 MCP 连接需要重新授权/;

/** 按需连接时连不上（给模型的错误文字不变；raw 是脱敏后的原文，会话里的提醒按它分「重新授权」还是「去检查连接」） */
class McpUnavailableError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message);
  }
}

/** 连接上缓存的工具清单（discoverMcp 写的）覆盖了全部勾选的工具：不用先连上就能编译工具 */
function cachedMcpTools(r: Resource<McpConfig>): McpConnection["tools"] | null {
  const tools = (r.data.tools ?? []) as McpConnection["tools"];
  const names = new Set(tools.map((t) => t.name));
  return r.data.enabledTools.every((n: string) => names.has(n)) && tools.every((t) => t && t.inputSchema) ? tools : null;
}

/**
 * 用缓存的工具清单先编译、真正的连接按需建立（运行启动性能，docs/ARCHITECTURE.md「运行启动」）：
 * 远端 MCP 握手 + 列工具每个服务要一到几秒，原来每次运行开始（还要算上每个可委派子 Agent 的 MCP，逐个串行）都等它，
 * 第一条消息要好几秒才提交进会话。现在：
 *   - 工具定义用连接上缓存的清单（发现工具时写的；不全时调用方仍按原来的方式先连上再编译）；
 *   - 主运行（tc.runId 有值）编译时就在后台开始连（与原来同时发生，只是不挡运行开始）；失败时只记连接健康（server/mcp-health.ts，
 *     连接页卡片上显示），会话里不提醒——模型这次真的调用了它的工具、因连不上没做成时才提醒（server/engine/mcp-notice.ts）；
 *     子 Agent 的工具集（runId 为空）第一次调用它的 MCP 工具时才连；
 *   - 调用时等连接；连不上就把原因作为工具错误返回，下一次调用重新连；
 *   - close() 随运行收尾（tc.mcpConnections）：还没连上的，连上后立即关掉。
 */
function lazyMcpConnection(tc: ToolContext, r: Resource<McpConfig>, tools: McpConnection["tools"], opts: McpConnectOptions): McpConnection & { ready(): Promise<McpConnection> } {
  let pending: Promise<McpConnection> | undefined;
  let conn: McpConnection | undefined;
  let closed = false;
  /** close() 时中止还在进行的连接（connectWithin 会把之后才连上的关掉） */
  const stop = new AbortController();
  const deadlineMs = Number(process.env.MCP_CONNECT_DEADLINE_MS) > 0 ? Number(process.env.MCP_CONNECT_DEADLINE_MS) : 30_000;
  const ready = (): Promise<McpConnection> => {
    if (closed) return Promise.reject(new Error("MCP 连接已关闭"));
    if (pending) return pending;
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(deadlineMs), ...(tc.abortSignal ? [tc.abortSignal] : [])]);
    const p: Promise<McpConnection> = connectWithin(tc.ctx, r.id, signal, opts).then(
      (c) => {
        markMcpHealthy(tc.ctx.workspaceId, r.id);
        return (conn = c);
      },
      (e) => {
        // 失败不缓存：下一次调用重新连
        if (pending === p) pending = undefined;
        if (closed) throw new Error("MCP 连接已关闭");
        const reason = redactSecrets(e instanceof Error ? e.message : String(e));
        console.warn(`[mcp] 连接 MCP 服务器「${r.name}」失败：` + reason);
        // 只记连接健康（连接页卡片上显示）；会话里的提醒等模型真的调用它的工具时再发（execute 里的 noticeMcpUnavailable）
        // 运行被停止不算服务连不上（连接截止时间到算：那是「连接超时」）
        if (!tc.abortSignal?.aborted) markMcpFailed(tc.ctx.workspaceId, r.id, reason);
        // 给人看的原因是人话（shared/tool-error.ts connectionFailureView，稳定性反馈 M7）；原文只在日志与给模型的第二句里
        const human = connectionReason(reason);
        throw new McpUnavailableError(`MCP 服务「${r.name}」连接失败：${human}。原始信息：${reason.slice(0, 500)}`, reason);
      },
    );
    pending = p;
    return p;
  };
  return {
    ready,
    get client() {
      // 只给界面资源用（fetchUiResource 只调 readResource）：转给真正的连接
      return { readResource: async (uri: string, o?: { timeoutMs?: number }) => (await ready()).client.readResource(uri, o) } as unknown as McpConnection["client"];
    },
    tools,
    callTool: async (params, o, retry) => (await ready()).callTool(params, o, retry),
    // 不等还没连上的：中止它就返回（运行收尾不被挂住的服务拖住）
    close: async () => {
      closed = true;
      stop.abort();
      const c = conn;
      conn = undefined;
      if (c) await c.close();
    },
  };
}

export async function compileAllTools(
  tc: ToolContext,
): Promise<KumiTool<ToolContext>[]> {
  const tools = await startupStep(tc.runId ? "compileTools" : "sub.compileTools", () => compileTools(tc));
  tc.coreToolNames = tools.map((t) => t.name);
  const taken = new Set(tools.map((t) => t.name));
  // 每个 MCP 工具属于哪个服务：工具总数超过安全上限时按服务分组、改为按需加载（server/engine/deferred-tools.ts）
  const mcpMeta: McpToolMeta[] = [];

  // B3：多个 MCP 服务器并行连接，整体有一个截止时间（MCP_CONNECT_DEADLINE_MS，默认 30s），并跟随
  // 运行的中止信号——一个挂住的服务器不能把整次运行的启动拖到运行超时。结果仍按绑定顺序处理，
  // 工具名冲突时"先绑定的优先"不变。
  const wanted = tc.mcpServers.filter((r) => r.data.enabledTools?.length);
  const deadlineMs = Number(process.env.MCP_CONNECT_DEADLINE_MS) > 0 ? Number(process.env.MCP_CONNECT_DEADLINE_MS) : 30_000;
  const connectSignal = tc.abortSignal
    ? AbortSignal.any([tc.abortSignal, AbortSignal.timeout(deadlineMs)])
    : AbortSignal.timeout(deadlineMs);
  // 外部 MCP 的 elicitation（交互卡片 §5.7.1）：工具调用中服务要信息时走提问卡；同一个连接一次只跑一个工具（sequential），记下当前是哪次调用
  const currentCall = new Map<string, string>();
  const elicitFor = (r: (typeof wanted)[number]): McpConnectOptions => ({
    onElicit: (params) => mcpElicit(tc, r, currentCall.get(r.id) ?? "elicit", params),
  });
  // 有缓存工具清单的按需连接（lazyMcpConnection），没有的照旧先连上再编译
  const cached = wanted.map((r) => cachedMcpTools(r));
  const settled = await startupStep(tc.runId ? "mcpConnect" : "sub.mcpConnect", () =>
    Promise.allSettled(wanted.map((r, i) => (cached[i] ? Promise.resolve(null) : connectWithin(tc.ctx, r.id, connectSignal, r.data.uiEnabled ? elicitFor(r) : {})))),
  );

  for (const [i, r] of wanted.entries()) {
    const outcome = settled[i];
    let connection: McpConnection;
    const cachedTools = cached[i];
    const lazy = cachedTools ? lazyMcpConnection(tc, r, cachedTools, r.data.uiEnabled ? elicitFor(r) : {}) : undefined;
    try {
      if (outcome.status === "rejected") throw outcome.reason;
      connection = lazy ?? outcome.value!;
    } catch (e) {
      // Task 17c：与 Task 17a 的 P1 修复同一类缺口在第二个出口（服务器日志）上的
      // 表现——MCP 资源配置了 bearer 密钥时，远端认证失败若在响应体/异常信息里
      // 回显收到的 Authorization 头（真实场景，已用能复现的 fixture 服务器验证：
      // MCP 客户端（R10 起是 pi-mcp 的 streamable-http 传输）在非 2xx 响应上
      // 可能把响应体原文拼进抛出的异常 message），
      // 未脱敏的原文会直接进 console.warn -> 服务器日志。落库/emit 前已经统一
      // 经过 redactSecrets（见上面 driveKumiRun/call_agent 两处），这里同一套
      // 脱敏也要盖住，日志不该出现明文密钥。
      const reason = redactSecrets(e instanceof Error ? e.message : String(e));
      console.warn(`[mcp] 连接 MCP 服务器「${r.name}」失败，本次运行跳过它的全部工具：` + reason);
      // 只记连接健康（连接页卡片上显示），会话里不提醒：这种连接（没有缓存的工具清单）连不上时一个工具都编译不出来，
      // 模型这次不会调用它，提醒只会打扰和它无关的问题（「提醒只在需要时」，server/mcp-health.ts）
      if (!tc.abortSignal?.aborted) markMcpFailed(tc.ctx.workspaceId, r.id, reason);
      continue;
    }
    if (!lazy) markMcpHealthy(tc.ctx.workspaceId, r.id);
    (tc.mcpConnections ??= []).push(connection);
    // 主运行：后台先连上（不挡运行开始；失败只记连接健康，模型调用它的工具时才在会话里提醒）
    if (lazy && tc.runId) void lazy.ready().catch(() => undefined);

    const mid = r.id;
    // 带界面的工具（交互卡片 §5.7）：开了界面时在后台取界面资源并按 sha 缓存，工具结果出来时用
    const uiFetches = new Map<string, Promise<string | null>>();
    if (r.data.uiEnabled && (!lazy || tc.runId))
      for (const t of connection.tools.filter((x: any) => r.data.enabledTools.includes(x.name))) {
        const uri = toolUiMeta(t).resourceUri;
        if (uri && !uiFetches.has(uri)) uiFetches.set(uri, fetchUiResource(tc.ctx, mid, uri, connection.client));
      }
    for (const mt of connection.tools.filter((t: any) =>
      // 只给界面的工具（_meta.ui.visibility 没有 model）不给 Agent
      r.data.enabledTools.includes(t.name) && visibleToModel(t),
    )) {
      const name = "mcp_" + mid.slice(-8) + "_" + sha(mt.name).slice(0, 8);
      const label = `${r.name} / ${mt.name}`;
      if (taken.has(name)) {
        console.warn(
          `[mcp] MCP 工具「${label}」的工具名 ${name} 与已编译的工具冲突，` +
            "已丢弃这个远端工具，保留原有工具（内置工具优先，本任务不做自动改名）。",
        );
        continue;
      }
      taken.add(name);
      tc.labels.set(name, label);
      mcpMeta.push({ serverId: mid, serverName: r.name, serverDescription: r.data.description ?? "", tool: { name, title: mt.name, description: mt.description ?? "" } });
      // approval 按这个 MCP 资源自己的字段实时判定，不在编译期固化成快照——见
      // approvalPolicy 字段注释；与自定义工具 tool_* 用同一个模式，运行时改了这个
      // MCP 资源的 approval，下一次调用就该立即生效。
      // 只读的（服务声明 readOnlyHint 且不带 destructiveHint，或所有者按工具标了只读）免确认，与读数据的集成动作同一条规则
      //（server/engine/mcp-approval.ts，走查 2026-10-15 P3-2）。只看服务声明与所有者设置，不看调用参数
      tc.approvalPolicy.set(name, () => mcpToolNeedsApproval(tc, mid, mt));
      // MCP 工具的幂等性只能信远端自己的声明（tools/list 的 annotations）；
      // 两个提示都没有就按非幂等处理。
      markIdempotent(
        tc,
        name,
        !!(mt.annotations?.readOnlyHint || mt.annotations?.idempotentHint),
      );
      if (mt.annotations?.readOnlyHint) markReadOnly(tc, name, "remote");

      tools.push({
        name,
        label,
        description: `${mt.description || mt.name}\n\n【MCP「${r.name}」】`,
        parameters: Type.Unsafe(mt.inputSchema),
        executionMode: "sequential",
        async execute(
          _toolCallId,
          params,
          _onUpdate,
          toolContext: ToolContext,
          _invocation,
          context,
        ) {
          await check(toolContext, context);

          // 第二层：调用时权限复核（不比对注册时快照，只看"现在"）。
          const current = await resource(toolContext.ctx, mid, "mcp");
          const agentCfg = (await agentCfgOf(toolContext));
          if (
            !current.data.enabledTools.includes(mt.name) ||
            !agentCfg.mcpIds.includes(mid)
          )
            fail(403, "MCP 工具权限已撤销");

          // 第三层：执行前再查一次，且额外比对 updatedAt 相对注册时刻（r）的漂移。
          const latest = await resource(toolContext.ctx, mid, "mcp");
          const latestAgentCfg = (await agentCfgOf(toolContext));
          if (
            !latest.data.enabledTools.includes(mt.name) ||
            !latestAgentCfg.mcpIds.includes(mid) ||
            latest.updatedAt !== r.updatedAt
          )
            fail(403, "MCP 权限或配置已变更，请重新运行");

          // 连接断了会重连一次；只有请求没送达、或远端声明幂等的工具才会重发（见 connectMcp）
          currentCall.set(mid, _toolCallId);
          // 开了界面的服务可能在调用中向人要信息（elicitation），等人的时间不能被 45 秒的请求时限掐掉
          let result: any;
          try {
            result = await connection.callTool(
              { name: mt.name, arguments: params as Record<string, unknown> },
              { signal: context.abortSignal, timeout: latest.data.uiEnabled ? 30 * 60_000 : 45000 },
              { idempotent: !!(mt.annotations?.readOnlyHint || mt.annotations?.idempotentHint) },
            );
          } catch (e) {
            // 模型真的调用了它、因连不上没做成：会话里提醒一行（同一运行同一服务一次，server/engine/mcp-notice.ts）。
            // 给模型的错误照旧原样抛出
            const raw = e instanceof McpUnavailableError ? e.raw : e instanceof Error && MCP_REAUTH.test(e.message) ? redactSecrets(e.message) : null;
            if (raw !== null && !context.abortSignal?.aborted) {
              if (!(e instanceof McpUnavailableError)) markMcpFailed(toolContext.ctx.workspaceId, mid, raw);
              noticeMcpUnavailable(toolContext.ctx, toolContext.runId || tc.runId, { id: mid, name: latest.name, oauth: latest.data.auth === "oauth" }, raw);
            }
            throw e;
          }
          if (result.isError)
            throw new Error(JSON.stringify(result.content).slice(0, 2000));
          // 模型拿 content（没有文字拿 structuredContent），_meta 只给界面；开了界面且这次运行有交互卡片时 details 记 mcp_ui
          const uri = toolUiMeta(mt).resourceUri;
          // 按需连接的子 Agent 工具集编译时没预取界面：用到时再取
          if (latest.data.uiEnabled && uri && !uiFetches.has(uri)) uiFetches.set(uri, fetchUiResource(tc.ctx, mid, uri, connection.client));
          const sha = latest.data.uiEnabled && uri && toolContext.showCard !== false ? await (uiFetches.get(uri) ?? Promise.resolve(null)) : null;
          return mcpToolResult(
            result,
            sha && uri
              ? { kind: "mcp_ui", v: 1, mcpId: mid, resourceUri: uri, resourceSha: sha, result: { content: result.content ?? [], ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}), ...(result._meta ? { _meta: result._meta } : {}) } }
              : undefined,
          );
        },
      });
    }
  }
  // 工具总数超过安全上限（shared/mcp-tools.ts）时 MCP 工具改为按需加载：加 load_mcp_tools，MCP 工具留在工具表里但首轮不激活。
  // 主助手 Kumi 一律按需加载 MCP 工具与集成动作（单一主助手设计 §3.5）
  let out = deferMcpTools(tc, tools, mcpMeta, check, isKumiConfig(tc.effectiveCfg) ? { force: true } : {});
  // today_brief 一直提供（WP13），但首轮工具数有上限（单一主助手设计：Kumi 首轮 ≤ 40）：已经满了、这句话又不是「今天」的快路时这一次先撤出首轮，
  // 留在 tc.todayDeferred——意图判断判出「问今天」时隐藏提示那一步再装上（server/engine/intent-hints.ts，第一次请求之前，任何语言都一样）
  {
    const { TODAY_OPTIONAL } = await import("./today-answer.ts");
    const { initialActiveTools } = await import("./deferred-tools.ts");
    const { SUBTASK_PINNED } = await import("./subtasks.ts");
    const { SUBTASK_TOOL } = await import("../../shared/subtasks.ts");
    const today = out.find((t) => (t as unknown as Record<symbol, unknown>)[TODAY_OPTIONAL]);
    if (today && initialActiveTools(out, tc).length > firstRoundTools()) {
      // 有卡着的事（「等你处理」）时 today_brief 不让位：问「现在有什么要我决定」要用它（多一个工具，换来一句话就能看全要拍板的事）
      const keep = (today as unknown as Record<symbol, unknown>)[TODAY_OPTIONAL];
      if (!(typeof keep === "function" && (await (keep as () => Promise<boolean>)()))) {
        out = out.filter((t) => t !== today);
        tc.labels.delete("today_brief");
        tc.todayDeferred = withJsonArgs([today])[0];
      }
    }
    // 还满着时 run_subtasks 也让位（只是并行提速，不并行照样做得完）：留在 tc.subtaskDeferred，意图判断判出「几件相互独立的事」
    // （subtaskIntent 的固定说法或意图 parallel）时同一步装上（server/engine/intent-hints.ts）
    const sub = out.find((t) => t.name === SUBTASK_TOOL);
    if (sub && !(sub as unknown as Record<symbol, boolean>)[SUBTASK_PINNED] && initialActiveTools(out, tc).length > firstRoundTools()) {
      out = out.filter((t) => t !== sub);
      tc.labels.delete(SUBTASK_TOOL);
      tc.subtaskDeferred = withJsonArgs([sub])[0];
    }
    // 仍超上限时 read_help（帮助中心，server/engine/read-help.ts）最后让位：这次运行不带它，首轮上限不破；
    // 模型照提示词调到它时拿到「这次对话里没有」的说明（tool-unavailable.ts），照常回答
    const { READ_HELP } = await import("./read-help.ts");
    const helpTool = out.find((t) => t.name === READ_HELP);
    if (helpTool && initialActiveTools(out, tc).length > firstRoundTools()) {
      out = out.filter((t) => t !== helpTool);
      tc.labels.delete(READ_HELP);
    }
    // 还满着时学一下（server/learn/tool.ts）让位——只在这个对话里还没有可学的材料（附件、@ 资产、链接、一大段文字）时：
    // 用户贴了材料的那一轮照样有（设计 docs/superpowers/specs/2026-10-26-l-design.md §6）
    const { LEARN_TOOL } = await import("../../shared/learn.ts");
    const learnTool = out.find((t) => t.name === LEARN_TOOL);
    if (learnTool && initialActiveTools(out, tc).length > firstRoundTools() && !(await (await import("../learn/tool.ts")).learnMaterialPresent(tc))) {
      out = out.filter((t) => t !== learnTool);
      tc.labels.delete(LEARN_TOOL);
    }
  }
  // 运行保护：判定为重复的只读调用直接返回之前的结果（server/engine/loop-guard.ts）
  return withReusedResults(withJsonArgs(out));
}

/**
 * 搭建模式切换后（start_build / end_build，server/engine/build-modes.ts）：按这次运行现在的有效配置（搭建开关已改）重编译
 * compileTools 的工具，换进会话的 kumi-tools（同名替换：规则、导入等工具按开关编译出不同的行为），并改当前工具集——
 * 上一次编译有、这次没有的撤掉，新出现的（按需加载的除外）加上，下一次请求生效（durable configure({ tools })，与 load_mcp_tools
 * 同一机制）。新开关带来的内置技能（ontology-builder 等）一并加进这次运行可用的技能。没有 durable 把手（单测手搓的运行）时返回 false。
 */
/** Kumi 首轮工具数的上限（单一主助手设计 §10：40 个本体、10 个集成时首轮 ≤ 40） */
export const KUMI_FIRST_ROUND_TOOLS = 40;
let firstRoundLimit = KUMI_FIRST_ROUND_TOOLS;
const firstRoundTools = () => firstRoundLimit;
/** 测试用：改首轮上限（null 复原） */
export function _setFirstRoundToolsForTests(n: number | null): void {
  firstRoundLimit = n ?? KUMI_FIRST_ROUND_TOOLS;
}

export async function applyBuildTools(tc: ToolContext): Promise<boolean> {
  const d = runOf(tc.runId)?.durable;
  if (!d?.swapTools) return false;
  for (const b of await builtinSkillsFor(tc.ctx, await agentCfgOf(tc))) if (!tc.skills.some((s) => s.id === b.id)) tc.skills.push(b);
  const prev = new Set(tc.coreToolNames ?? []);
  const tools = withReusedResults(withJsonArgs(await compileTools(tc)));
  tc.coreToolNames = tools.map((t) => t.name);
  const deferred = deferredToolNames(tc);
  const next = new Set(tc.coreToolNames);
  await d.swapTools(tools, { add: tc.coreToolNames.filter((n) => !prev.has(n) && !deferred.has(n)), remove: [...prev].filter((n) => !next.has(n)) });
  return true;
}

/**
 * 所有工具共用的参数容错（shared/tool-args.ts）：没有自己 prepareArguments 的工具（内置、自定义、集成、应用、MCP）
 * 都套上——整份参数或对象 / 数组参数被写成 JSON 字符串时解析回来，不合法时报「<参数> 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」。
 */
export function withJsonArgs<T extends KumiTool<ToolContext>>(tools: T[]): T[] {
  for (const t of tools) if (!t.prepareArguments) t.prepareArguments = (raw: unknown) => prepareJsonArgs(t.parameters, raw) as any;
  return tools;
}

/** 连接失败的原因 → 人话（简体中文原文，前端 serverText 按语言出；认不出的给通用一句） */
function connectionReason(raw: string): string {
  const v = connectionFailureView(raw);
  return translate("zh", v.key, v.params);
}
