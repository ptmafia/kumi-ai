import type { SessionKind } from "./session-kind.ts";
import { msg } from "./i18n/index.ts";
export type Kind =
  | "agent"
  | "skill"
  | "tool"
  | "mcp"
  | "memory"
  | "provider"
  | "artifact"
  | "folder"
  | "conversation"
  | "message"
  | "table"
  | "template"
  | "evalset"
  | "integration"
  | "review"
  | "ontology"
  | "automation"
  | "ui_config"
  | "form"
  | "landing_page"
  | "lp_component"
  | "plan"
  | "design_spec"
  | "ptengine_profile"
  | "domain"
  | "ab_test"
  | "onsite_message";
/** 资产类型（docs/superpowers/specs/2026-10-07-asset-model-design.md）：artifact 类型族细分为 page / file / app */
export type AssetKind = "folder" | "file" | "page" | "app" | "skill" | "agent" | "tool" | "mcp" | "provider" | "memory" | "conversation" | "message" | "table" | "template" | "evalset" | "integration" | "review" | "ontology" | "automation" | "ui_config" | "form" | "landing_page" | "lp_component" | "plan" | "design_spec" | "ptengine_profile" | "domain" | "ab_test" | "onsite_message";
export type AssetPermission = "none" | "view" | "edit" | "manage";
export type AssetVisibility = "private" | "view" | "edit";
export type Resource<T = any> = {
  id: string;
  workspaceId: string;
  kind: Kind;
  name: string;
  data: T;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
  /** 资产层的属性：具体类型、所有者、对全体成员的可见性、所在目录、当前用户的有效权限 */
  assetKind?: AssetKind;
  ownerId?: string;
  visibility?: AssetVisibility;
  parentId?: string | null;
  permission?: AssetPermission;
  /** Agent 绑定了、还存在、但当前用户看不到的配置 id（server/store.ts withHiddenRefs）：编辑时保留，不当作已删除 */
  hiddenRefs?: string[];
};
/**
 * GET /resources/:id/versions 的一项（server/store.ts 的 resourceVersions）：那次保存之前的配置，
 * createdAt 是它被替换掉的时间（m2-facts §2.1）。连接抽屉的「历史」和资产详情的版本下拉都用它。
 */
export type ResourceVersion<T = any> = { id: string; version: number; name: string; data: T; createdAt: number; createdBy: string };
/**
 * 系统集成的一个动作 = 一个 HTTP 接口（docs/superpowers/specs/2026-10-07-integrations-design.md §2）：
 * path 以 / 开头、{参数} 用输入替换；其余输入 GET / DELETE 进查询串，其他方法进 JSON 请求体。
 */
export type IntegrationAction = {
  name: string;
  title: string;
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  /** 参数的 JSON Schema（根类型 object） */
  input: Record<string, any>;
  effect: "read" | "write";
  /** 调用前要用户确认；不填时写操作需要、读操作不需要 */
  approval?: boolean;
  /** 不论方法都放进查询串的参数名（须在 input.properties 里声明、不能是路径参数）；其余参数 GET / DELETE 进查询串、其他方法进 JSON 请求体 */
  query?: string[];
  /** 写操作的预览（交互卡片 §3.7.1）：确认卡上显示「发出去的样子」与影响面，editable 里的参数允许改了再执行 */
  preview?: import("./cards/types.ts").PreviewSpec;
  /** 响应格式：不写 = JSON（解析不了按文字交回）；xml = RSS / Atom / XML 接口，引擎按 server/integrations/xml.ts 安全地转成 JSON（不支持 DTD） */
  responseFormat?: "json" | "xml";
};
export type IntegrationAuthType = "none" | "api_key" | "bearer" | "basic" | "oauth2" | "aws_sigv4";
export type IntegrationSecretHeader = { name: string; description?: string; required?: boolean; shared?: boolean };
/** 系统集成的定义（资产的 config）：不含任何密钥，凭据另存（CredentialEnvelope） */
export type IntegrationConfig = {
  slug: string;
  description: string;
  icon?: string;
  docsUrl?: string;
  baseUrl: string;
  auth: {
    type: IntegrationAuthType;
    in?: "header" | "query";
    name?: string;
    /**
     * grantType：authorization_code（默认，用户授权）或 client_credentials（Client ID + Secret 直接换 token，没有授权地址，只能全空间凭据）。
     * tokenHeader / tokenPrefix：access token 放进哪个请求头、带什么前缀；不填是 Authorization: Bearer，换了请求头没写前缀就不带前缀。
     */
    oauth?: {
      grantType?: "authorization_code" | "client_credentials";
      authorizeUrl: string;
      tokenUrl: string;
      scopes: string[];
      clientId: string;
      authParams?: Record<string, string>;
      tokenAuth: "body" | "basic";
      tokenHeader?: string;
      tokenPrefix?: string;
    };
    /** aws_sigv4：签名用的区域与服务名（不是密钥；Access Key 在凭据里） */
    aws?: { region: string; service: string };
  };
  /**
   * 额外的密钥请求头（例如 Google Ads 的 developer-token）：定义里只有名字与说明，值在凭据信封的 headers 里，每次调用都带上。
   * required 不填视为必填；shared 只对 credentialScope=user 有意义——属于集成本身、由所有者在工作空间凭据里填一份大家共用。
   */
  secretHeaders?: IntegrationSecretHeader[];
  /** workspace：全空间共用一份凭据（所有者设置）；user：每个人连自己的账号 */
  credentialScope: "workspace" | "user";
  headers: Record<string, string>;
  actions: IntegrationAction[];
  status: "draft" | "ready";
  /**
   * 只在服务端内存里出现、从不保存：平台走 MCP（Ptengine）时，MCP 连接被当作本体来源用（server/ontology/mcp-source.ts mcpAsIntegration），
   * actions 是它的工具清单。集成的校验（validateIntegration）不认这个字段，存不进去。
   */
  transport?: "mcp";
};
/**
 * 集成动作在 Agent 里的工具名：int_<集成 id 后 8 位>_<动作名>。资产 id 是 <前缀>_<32 位 hex>、动作名 ^[a-z][a-z0-9_]{0,39}$，
 * 所以最长 53 个字符、只有 [a-z0-9_]，满足各家模型的工具名约束（^[a-zA-Z0-9_-]{1,64}$）。
 * 服务端（server/engine/tools.ts）编译工具、前端（会话步骤的显示名）都按它算；同一个 Agent 里撞名时服务端改用更长的 id 后缀。
 */
export const integrationToolName = (integrationId: string, action: string, idChars = 8): string => `int_${integrationId.slice(-idChars)}_${action}`;
/** 凭据信封（加密存储；全空间在资产的密钥列，每个人在 integration_credentials） */
export type CredentialEnvelope = {
  apiKey?: string;
  token?: string;
  username?: string;
  password?: string;
  clientSecret?: string;
  oauth?: { accessToken: string; refreshToken?: string; expiresAt?: number; scope?: string };
  /** aws_sigv4 认证的 AWS 凭据 */
  aws?: { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
  /** 额外密钥请求头的值：键是小写的头名（定义 secretHeaders 里声明过的） */
  headers?: Record<string, string>;
  /** OAuth 刷新失败、需要重新授权（服务端写入） */
  needsReauth?: boolean;
  /** 用 Kumi 的 Shopify 应用授权成功时记下的店铺（服务端写入；webhook 只认它） */
  hostedShop?: string;
};
/** 模板参数的说明（按位置对应正文里的 $1、$2…）：输入框选中模板时据此弹出参数表单。required 不填视为必填 */
export type PromptTemplateParam = { name: string; description?: string; required?: boolean; options?: string[] };
export type PromptTemplateConfig = { name: string; description?: string; content: string; params?: PromptTemplateParam[] };
export type EvalMetricKey = "answer_relevancy" | "task_completion" | "correctness" | "faithfulness" | "hallucination" | "tool_correctness" | "ui_choice" | "card_grounding" | "metric_consistency" | "expected_metrics" | "expected_action" | "asked_first" | "sources_cited" | "no_fabrication" | "build_entry" | "write_gate" | "reply_language" | "custom";
export type EvalMetricSpec = { id: string; key: EvalMetricKey; threshold: number; name?: string; criteria?: string };
/** Agent 绑定的本体（AgentConfig.ontology） */
export type AgentOntologyBinding = { ids: string[]; actions: string[] };
export type AgentConfig = {
  description: string;
  prompt: string;
  /** 底色：默认头像（首字）、表情与图标头像的底色（blue / violet / teal） */
  color: string;
  /** 头像（docs/superpowers/specs/2026-10-09-agent-create-design.md §5）：没有 = 默认（底色 + 名称首字）。
   * 图片是浏览器裁好的 256px 与 64px 两份 data URL；bootstrap / 列表的摘要只带 64px 的 thumb。 */
  avatar?: import("./agent-avatar.ts").AgentAvatar;
  providerId: string;
  model: string;
  skillIds: string[];
  toolIds: string[];
  mcpIds: string[];
  /** 绑定的系统集成：每个 status=ready 的集成、每个动作是一个工具（int_<集成 id 后 8 位>_<动作名>），最多 10 个 */
  integrationIds: string[];
  memoryEnabled: boolean;
  memoryWrite: boolean;
  /** 是否给这个 Agent 装上 create_artifact 平台工具。默认开。
   * 注意读取方式：切换上线之前保存过的 Agent，data 里根本没有这个键，读出来是
   * undefined。所以门控必须写成 `!== false` 而不是直接取真值，否则所有存量
   * Agent 会静默失去这个工具——「默认开」就名存实亡了。 */
  artifactEnabled: boolean;
  /** Phase 9：是否装上 harness 内置的 bash / read / write / edit 工具（在工作空间配置的执行服务沙箱里执行）。
   * 默认关；老数据没有这个键，读取时按 `=== true` 判定。 */
  sandboxTools: boolean;
  /** 沙箱里的执行命令、写入 / 编辑文件也逐次确认（K-08）。默认关（沙箱是隔离的）；老数据按 `=== true` 判定。 */
  sandboxConfirm?: boolean;
  /** 允许 Agent 自己创建技能：带上内置 skill-creator 技能与 create_skill 工具（需确认）。
   * 默认关；老数据没有这个键，读取时按 `=== true` 判定。 */
  skillCreator?: boolean;
  /** 能做应用：带上内置 app-creator 技能与发布应用的工具（工作空间配好执行环境、开通应用发布时才生效）。要沙箱：
   * 打开时一并打开 sandboxTools，关掉沙箱时跟着关（shared/agent-sandbox.ts）。默认关；老数据按 `=== true` 判定。 */
  appCreator?: boolean;
  /** 允许 Agent 创建系统集成：带上内置 integration-creator 技能与集成工具（docs/superpowers/plans/2026-10-07-integrations.md Task 5）。默认关。 */
  integrationCreator?: boolean;
  /** 允许接入 MCP 服务：带上内置 mcp-creator 技能与建 MCP 连接的工具（找地址 → 建连接 → 授权 → 选工具 → 确认保存）。默认关。 */
  mcpCreator?: boolean;
  /** 新建 / 修改 Agent（Kumi 的「新建 Agent」搭建模式打开，Agent 没有这个开关）：带上内置 agent-creator 技能与 list_agent_options / get_agent / save_agent。默认关。 */
  agentCreator?: boolean;
  /** 改官方模块的表单（Kumi 的「表单」搭建模式打开，Agent 没有这个开关）：带上内置 form-designer 技能；模块工具按工作空间的模块开关挂（server/modules/tools.ts）。默认关。 */
  formEditor?: boolean;
  /** 改官方模块的落地页（Kumi 的「落地页」搭建模式打开）：带上内置 lp-generation 技能；模块工具同上。默认关。 */
  landingPageEditor?: boolean;
  /** 改官方模块的企划（Kumi 的「企划」搭建模式打开）：带上企划的内置技能；模块工具同上。默认关。 */
  planEditor?: boolean;
  /** 本体构建（计划 2026-10-10-ontology-p0 M2-4）：带上内置 ontology-builder 技能与构建用的只读分析工具（盘点来源、取样画像、套数据包、
   * 对字段、覆盖率、试算、对账、读周报、构建进度）。原本体搭建 Agent默认开着，同时开着 integrationCreator（缺平台数据在同一个对话里接）。默认关。 */
  ontologyCreator?: boolean;
  /** 允许写数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §7）：带上 table_insert / table_update，只能写会话里 @ 过的表，每次确认。
   * 默认关；老数据按 `=== true` 判定。 */
  tableWrite?: boolean;
  /** 可以读取工作空间资产（docs/ARCHITECTURE.md「工作空间资产：按意图检索与读取」）：按用户说的话检索并读取当前用户有权查看的
   * 页面、文件、数据表、应用、本体（元信息）、对话、目录（search_assets / read_reference / query_table），每轮附上「可能相关的资产」提示。
   * 关掉后只能读用户 @ 的内容。默认开；老数据没有这个键时按开（`!== false`）。 */
  workspaceAssets?: boolean;
  /** Solo 模式：独立跑完整个任务，工具调用不等人确认（每次都留审计记录）。默认关；老数据按 `=== true` 判定。 */
  soloMode?: boolean;
  /** 绑定的本体（docs/superpowers/specs/2026-10-10-ontology-design.md §4.1；「资产只通过 @ 给 Agent」的唯一例外）：
   * ids 是本体资产 id（公共本体或场景，最多 5 个）；actions 是允许执行的动作全名（默认空，要逐个选）。
   * 系统提示词里有一节 <ontology> 摘要，工具有 describe_ontology / resolve_entity / query_objects / compute_metric。
   * 老数据没有这个键，读取时写 `ontology ?? { ids: [], actions: [] }`。 */
  ontology?: AgentOntologyBinding;
  /** 交互卡片（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.1）：Agent 能用卡片展示数据和选项、用表单提问，
   * 并带上配套的内置技能。默认开；老数据没有这个键，读取时按 `!== false` 判定。写操作的预览不受它影响。 */
  interactiveUi?: boolean;
  maxTurns: number;
  maxTokens: number;
  timeoutSeconds: number;
  approvalTimeoutSeconds: number;
  autoApprove: string[];
  subAgentIds: string[];
  /** Kumi 的思考等级是「自动」（WP21；只由 server/engine/kumi.ts 写进有效配置，不存库）：reasoningLevel 为 off，决策服务判成 deep 的运行升一档 */
  reasoningAuto?: boolean;
  reasoningLevel:
    | "off"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";
  /** 温度：null = 不设，请求里不带，模型用自己的默认值（默认；新一代 Claude 只接受默认值，走查 11 X1） */
  temperature: number | null;
  /** 首页显示的开场问题（spec §15.1），最多 4 条，每条 ≤120 字。老数据没有这个键，读取时写 `starters ?? []`。 */
  starters: string[];
  /** 提示词模板（harness resources.promptTemplates）：在会话里用 `/name 参数…` 调用，content 支持 $1 … $ARGUMENTS。
   * 老数据没有这个键，读取时写 `promptTemplates ?? []`。 */
  promptTemplates: PromptTemplateConfig[];
  status: "draft" | "ready";
  /** 系统 Agent（docs/superpowers/specs/2026-10-12-single-assistant-design.md §3.1）：kumi = 工作空间自带的主助手 Kumi。
   * 一个工作空间一行，id 记在工作空间设置 assistant.agentId；不能删、改名、改权限、改配置。
   * 行上只存不随用户变化的部分，运行时的工具与范围由 server/engine/kumi.ts resolveKumiConfig 按发起人权限算出。 */
  system?: "kumi";
  /** Agent 的来源（设计 §6.1）：自动规则 / 应用 / 对话里存成 / 迁移；ref 是规则 id、应用 id 或会话 id */
  origin?: AgentOrigin;
  /** 「范围」页签（设计 §6.2，批 3）：assets 是资产或文件夹 id；reviewLines 是评审线（只能比本体的更严） */
  scope?: AgentScope;
};
/** Agent 的来源（AgentConfig.origin） */
export type AgentOrigin = { kind: "rule" | "app" | "conversation" | "migrated"; ref?: string };
/** Agent 范围里的一条评审线：调用 action 时 field op value 成立就先请 reviewer 评审 */
export type AgentReviewLine = { action: string; field: string; op: ">" | ">=" | "<" | "<=" | "=" | "!="; value: number | string; reviewer: string };
export type AgentScope = { assets?: string[]; reviewLines?: AgentReviewLine[] };
/** 搭建模式（设计 §3.3）：会话级标记 sessions.build（JSON）。active=false 后保留，会话列表显示「搭建 · X」 */
export type SessionBuildKind = "ontology" | "app" | "integration" | "mcp" | "skill" | "agent" | "form" | "landing_page" | "plan";
export type SessionBuild = {
  kind: SessionBuildKind;
  /** 搭建的对象（本体、应用、集成、Agent）；layer 只对本体有意义（新建场景本体时是 scenario） */
  target?: { id?: string; name?: string; layer?: "core" | "scenario" };
  step?: number;
  total?: number;
  active: boolean;
  startedAt?: number;
  /** 怎么退出的（active=false 时）：published = 发布收尾，ended = 结束搭建（用户点或模型调 end_build），idle = 空闲 24 小时 */
  outcome?: "published" | "ended" | "idle";
  /** 用户自己改过会话名：会话名不再跟着搭建对象的名字改（server/engine/build-modes.ts nameBuildSession） */
  keepName?: boolean;
  /** 运行被停止或失败时搭建还没完：暂停（侧栏「可继续」，页头「已暂停」）；下一次运行开始或记进度时清掉。不结束搭建，用户发消息就接着搭 */
  paused?: boolean;
  /** 新建场景本体、场景还没建（target.layer = scenario 且没有 id）时的构建进度（update_build_progress 先记在会话上，create_scenario 后并进场景草稿） */
  pendingProgress?: Record<string, unknown>;
  /** 什么时候退出的（active=false 时）；endedBy = user：用户自己在页头点了「结束搭建」（这次运行里不再自己重新进入） */
  endedAt?: number;
  endedBy?: "user";
  /** start_build 已经把这种搭建的技能做法整篇给过模型（重新进入时不再附上） */
  skillGiven?: boolean;
  /** 新建落地页时选的设计规范（资产 id，或 "none" = 不用，例如照 Figma 还原）；没有 = 工作空间最近的一套（server/design-spec/landing.ts） */
  designSpecId?: string;
  /**
   * 「这次搭建里不再询问构建命令」（应用搭建，走查 s4b）：谁、什么时候在确认卡上勾的。本次搭建内同一沙箱的构建 / 预览命令与文件读写
   * 不再逐条确认；访问外部、发布仍逐次确认。新的搭建（start_build 新开）不带它。
   */
  sandboxGrant?: { by: string; at: number };
};
/**
 * 工作空间设置里的 Kumi 助手（workspaces.settings 的 assistant 键，设计 §4.7 / §7）。读取用 shared/assistant.ts assistantSettingsOf。
 * version 每次保存 +1（评估记录写这个版本号）。disabled 里是设置里关掉的技能 / MCP / 集成 / 工具 id（默认全开）。
 */
export type AssistantSettings = {
  agentId: string;
  /** 团队说明：每次对话 Kumi 都先读（≤ ASSISTANT_TEAM_NOTE_MAX 字） */
  teamNote: string;
  /** 默认模型；不填跟工作空间默认模型 */
  providerId?: string;
  model?: string;
  /**
   * 默认模型是建空间时自动选的推荐模型（server/engine/kumi.ts pinRecommendedKumiModel），不是人选的：套餐后来不含这一档（试用结束、降级）时
   * 读设置按「跟工作空间默认」算，Kumi 不会因为一个没人选过的模型停摆；人在设置里改过模型就去掉
   */
  modelAuto?: true;
  /** tools：自定义工具（S1-5「工具 · 逐个设置」） */
  disabled: { skills: string[]; mcps: string[]; integrations: string[]; tools: string[] };
  version: number;
  /** 权限与执行（2026-10-13 更正：Kumi 的权限与能力可设置）；没有 = 默认（shared/assistant.ts DEFAULT_KUMI_PERMISSIONS） */
  permissions?: KumiPermissions;
  /**
   * 按人的「以后自动执行」（UX 审查 #17，用户拍板「授权按人生效」）：用户 id → 他在确认卡上勾过的工具名。
   * 只对他自己发起的 Kumi 运行生效（shared/assistant.ts userAutoApproveOf）；permissions.autoApprove 不再用于 Kumi。
   */
  userAutoApprove?: Record<string, string[]>;
};
/**
 * 「Kumi 助手 → 权限与执行」（与 Agent 编辑器「高级」同一套字段与文案）：
 *   approval     默认确认方式：ask 始终询问 / sandbox 重要操作时询问（沙箱内自动）/ solo 自动运行（自动放行、每步审计）
 *   autoApprove  免确认的工具名（旧的工作空间级名单，Kumi 不再用；免确认按人，见 AssistantSettings.userAutoApprove）
 *   memberAutoApprove  允许成员设置自动执行（默认开）：关掉时所有人（含所有者）的「以后自动执行」都不放行，名单照存，重新打开恢复
 *   运行代码是内置能力（平台开通了执行服务就开），不在这里；执行前确认由 approval 推出（ask = 执行前确认）
 *   delegate     委派：all = 全部已发布 Agent，some = 只给 agentIds，none = 不委派
 *   limits       最大轮数 / 超时（秒）/ 等待确认超时（秒）/ 默认思考深度
 */
export type KumiPermissions = {
  approval: "ask" | "sandbox" | "solo";
  autoApprove: string[];
  memberAutoApprove: boolean;
  tableWrite: boolean;
  artifactEnabled: boolean;
  interactiveUi: boolean;
  workspaceAssets: boolean;
  memoryWrite: boolean;
  delegate: { mode: "all" | "some" | "none"; agentIds: string[] };
  limits: { maxTurns: number; timeoutSeconds: number; approvalTimeoutSeconds: number; reasoningLevel: string; /** 同时做几件子任务（run_subtasks，shared/subtasks.ts）；1 = 不并行 */ parallelSubtasks: number };
};
export type SkillConfig = {
  description: string;
  body: string;
  frontmatter: Record<string, any>;
  /** sha：文件内容在对象存储里的哈希（server/skills.ts；内置技能没有，用内嵌的一份） */
  files: { path: string; size: number; type: string; sha?: string }[];
  version: string;
  digest: string;
};
/**
 * 资产：Agent 在会话里产出、可以被留存复用的成品（目前只有 HTML）。
 *
 * 与其它 kind 的区别在于它不是"配置"而是"产物"——由 Agent 生成而非用户填写，
 * 因此带上来源（哪个 Agent、哪次会话）以便回溯。format 预留给将来的 markdown /
 * svg 等类型，现在只接受 html。
 */
export type ArtifactConfig = {
  /** html：正文在 content；file：任意文件，正文存在服务端，按 /assets/:id/file 下载 */
  format: "html" | "file" | "app";
  /** html 资产的页面正文；file 资产为空串 */
  content: string;
  fileName?: string;
  mimeType?: string;
  size?: number;
  sha?: string;
  /** 项目 zip 的文件清单 */
  entries?: { path: string; size: number }[];
  /** app：已发布应用的访问地址、Workers for Platforms 脚本名与发布信息 */
  url?: string;
  scriptName?: string;
  provider?: "cloudflare-wfp";
  namespace?: string;
  fileCount?: number;
  publishedAt?: number;
  sourceAssetId?: string;
  unpublishedAt?: number;
  /** app：应用即扩展（spec 2026-10-06 §2.1） */
  manifest?: AppManifest;
  ownerId?: string;
  visibility?: "private" | "workspace" | "folder";
  version?: number;
  iconData?: string;
  bundleSha?: string;
  description: string;
  /** 产出它的 Agent；手工创建或来源已删除时为空 */
  agentId: string;
  /** 产出它的会话；同上 */
  sessionId: string;
};
export type Session = {
  id: string;
  agentId: string;
  name: string;
  archived: number;
  createdAt: number;
  updatedAt: number;
  activeRun: string | null;
  /** 由应用发起的会话：res:<应用资产 id> */
  appRef?: string | null;
  /** 会话类型（shared/session-kind.ts），建会话时写入 */
  kind: SessionKind;
  /** 最后一次提问的摘要（会话列表、搜索用） */
  lastPreview?: string | null;
  /** 运行中的会话：当前运行的状态（awaiting_approval = 等人确认）；列表接口与 bootstrap 给出 */
  activeRunStatus?: string | null;
  /** 运行中的会话：等你处理的确认与提问数（含子 Agent 的），侧栏「等你处理 N」按它加总 */
  pendingCount?: number;
  /** 有新结果（只出现 true）：最近一次运行在你上次打开这个会话之后结束（session_reads，docs/ui-patterns.md「运行中与等待」） */
  unread?: boolean;
  /** 确认方式（shared/approval-mode.ts）：会话自己的设置（null = 跟随 Agent）与实际生效的；只在会话详情、新建与修改的响应里有 */
  approvalMode?: "ask" | "sandbox" | "solo" | null;
  effectiveApprovalMode?: "ask" | "sandbox" | "solo";
  /** 搭建模式标记（sessions.build，设计 §3.3）：没有 = 日常问答 */
  build?: SessionBuild | null;
};
/** GET /sessions 的一页 */
export type SessionPage = { items: Session[]; nextCursor: string | null; total?: number };
export type ChatMessage = {
  id: string;
  role: string;
  content: string;
  data: any;
  runId: string;
  createdAt: number;
  /** 主分支上的用户消息：同一位置有几个兄弟分支、当前是第几个、切换到各分支要导航到的叶子条目 */
  siblings?: { index: number; total: number; targets: string[] };
  /** 条目标签（PATCH /sessions/:id/entries/:entryId） */
  label?: string;
};
/** 子 Agent 的一次运行（跑在父会话 harness 的 sub lane 上）：会话详情的 subRuns，前端据 parentToolCallId 把它的步骤挂回 call_agent 步骤下。 */
export type SubRun = {
  runId: string;
  lane: string;
  parentRunId: string | null;
  parentToolCallId: string | null;
  agentId: string;
  agentName: string;
  status: string;
  error: string | null;
  messages: ChatMessage[];
  /** 子运行开始 / 结束的时间（临时子任务的每一行写用时） */
  startedAt?: number;
  finishedAt?: number | null;
};
export type Run = {
  id: string;
  sessionId: string;
  status: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  toolCalls: number;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  /** 模型费用（美元），按连接单价与 usage 累计；老数据没有这个键 */
  cost?: number;
  /** 这次运行实际回答的 Agent（会话里 @ 点名时不是会话的主 Agent）与它在运行快照里的名字 */
  agentId?: string;
  agentName?: string;
  /** 这次运行里模型推理（thinking）的总时长（毫秒），服务端按推理开始 / 结束事件算；没有推理是 0 或没有这个键 */
  reasoningMs?: number;
  /** 这次运行里等你确认 / 回答的总时长（毫秒，重叠只算一次；运行中时只算已经结束的等待）。用时 = finishedAt − createdAt − waitedMs */
  waitedMs?: number;
  /** 平台对这次运行的保护动作（server/engine/loop-guard.ts）；什么都没发生时没有这个键 */
  guard?: RunGuard;
  /** 计费计量（server/billing/meter.ts）：缓存命中 / 缓存写入的输入 tokens（inputTokens 不含这两项），与这次运行扣的毫积分（自带 Key 为 0） */
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  credits?: number;
  /** durable 轨道：这次运行下面全部子 Agent 运行（call_agent，含多层委派）的用量合计；子 Agent 的用量不上卷进上面几个数（shared/run-usage.ts） */
  subagents?: import("./run-usage.ts").SubagentUsage;
};
/**
 * 运行保护的摘要（runs.guard）：repeats = 重复调用次数，reused = 其中直接复用之前结果的次数，reminded = 提醒过收尾；
 * wrapUp = 进过收尾轮（达到最大轮数 / 运行时间上限 / 一直重复 / 积分用完——计费设计 3.4），summarized = 收尾轮给出了总结；
 * askNudged = 说要提问却没调 ask_user，补过一轮提醒；toolNudged = 补过一轮调用工具的提醒：intent = 说要出卡片 / 调工具却没调，
 * swallowed = 模型生成的工具调用没有送达（输出 tokens 远多于送回的内容）。每次运行最多补一次提醒（两种共用）。
 */
export type RunGuard = {
  repeats: number;
  reused: number;
  reminded: boolean;
  /** 因同一个工具反复出同样的错提醒过换做法（真实模型走查 10） */
  remindedFail?: boolean;
  wrapUp?: "max_turns" | "timeout" | "loop" | "credits";
  summarized?: boolean;
  askNudged?: boolean;
  /** count = 计数对不上分组结果；total = 合计 / 平均对不上读表的全表统计（稳定性审查 I2） */
  toolNudged?: "intent" | "swallowed" | "confirm" | "grounding" | "copyRule" | "count" | "total" | "fetch" | "markup" | "cardText" | "leak" | "phantomCard" | "confirmedCard";
};
export type Workspace = {
  id: string;
  name: string;
  role: "owner" | "editor" | "member" | "viewer";
};
export type Bootstrap = {
  /** locale：账号上存的界面语言（zh / en / ja），空 = 跟随浏览器 */
  /** emailVerified：邮箱是否已验证（server/email-verify.ts）；账号设置的邮箱旁据此显示「未验证 · 重新发送」 */
  /** theme：账号上存的外观（system / light / dark），空 = 按本机 / 系统 */
  user: { id: string; name: string; email: string; locale?: string | null; theme?: "system" | "light" | "dark" | null; emailVerified?: boolean };
  workspaces: Workspace[];
  workspace: Workspace;
  resources: Resource[];
  /**
   * 侧边栏「最近」：真实会话（kind = conversation）、未归档、按最近活动取 30 个（规模化审查 S-04）。
   * 会话不再全量下发：全部会话、⌘K 走 GET /sessions（服务端分页、筛选、搜索）。
   */
  recentSessions: Session[];
  /** 正在运行的会话（任何类型，自己看得到的），带 activeRunStatus：待确认数、轮询、Agent 能否删除据此判断 */
  activeSessions: Session[];
  /** 近 7 天每个 Agent 的顶层运行次数（只数自己看得到的会话）：Agent 列表的「近 7 天 n 次运行」 */
  agentRuns7d: Record<string, number>;
  /** 每个 Agent 最近一次真实会话的活动时间（只数自己看得到的）：Agent 列表「最近使用」排序 */
  agentLastUsed: Record<string, number>;
  settings: {
    /** 平台开通了执行服务没有（服务端 CF_SANDBOX_URL / CF_SANDBOX_TOKEN 配好；所有工作空间继承，工作空间不能改）：
     * 设置里的只读状态，也是内置技能「应用构建」的条件（shared/builtin-skills.ts builtinEnvOf） */
    sandboxReady: boolean;
    /** 应用发布（平台托管）：available = 服务端配好了；enabled = 本工作空间开启 */
    publish: { available: boolean; enabled: boolean; urlTemplate: string };
    /** 预览窗口可以嵌入的平台主机（执行服务的预览域名、发布地址的主机）。凭据只在服务端 */
    platformHosts: string[];
    /** 帮助站地址（服务端 KUMI_HELP_URL，去掉末尾的 /）；没配时 null。界面里按原因跳帮助站锚点用（src/lib/help.ts） */
    helpUrl: string | null;
    allowPrivateIntegrations: boolean;
    /** 哪些平台能用 Kumi 的平台应用授权（托管，server/integrations/hosted.ts）：「连接 X」点了直接开授权页。只有平台名，没有凭据 */
    hostedOAuth?: string[];
    /** 分享设置（工作空间所有者在「设置 · 分享」里改）：是否允许公开链接 */
    sharing?: { publicLinks?: boolean };
    /** 工作空间默认模型（所有者在「工作空间设置 → 模型连接」里设；为空时按 shared/default-model.ts 取第一个有密钥的连接） */
    defaultProviderId?: string | null;
  };
  /** 应用即扩展：侧边栏固定的应用（按顺序） */
  apps: { pinned: PinnedApp[] };
  /** 平台管理员（.env 的 PLATFORM_ADMIN_USER_IDS 与已验证的 PLATFORM_ADMIN_EMAILS，server/platform-admin.ts）：可以管理应用商店、订阅与价目 */
  isPlatformAdmin: boolean;
  /** 平台管理员身份来源（账号设置里显示）：via = 按用户 ID / 按已验证的邮箱；pendingEmail = 邮箱在 PLATFORM_ADMIN_EMAILS 里但还没验证。不相干的人没有 */
  platformAdmin?: { via: "userId" | "email" | null; pendingEmail: boolean };
  /** 未读的站内通知数 */
  unreadNotifications?: number;
  /** 侧栏「自动化」的数量：看得到的按时间的自动化 + 和自己有关的本体自动规则（server/automations/routes.ts automationsTotal） */
  automations?: number;
  /** 有新结果的会话数（真实会话、未归档、你看得到的）：浏览器标签标题「（M 个新结果）」 */
  unreadSessions?: number;
  /** 自动规则的提醒同时发邮件（每天一封）：只在部署配了邮件服务、且这个工作空间有通知别人的规则时有，值是自己的开关（本体 P1 N5） */
  ruleMail?: boolean;
  /** 主助手 Kumi（设计 §7）：agentId 是本工作空间的 Kumi 系统 Agent；canEdit = 能改「工作空间设置 → Kumi 助手」（编辑者及以上，S1-5）；
   * version 是 Kumi 配置的当前版本（settings.assistant.version）；
   * approval 是 Kumi 会话的默认确认方式（「Kumi 助手 → 权限与执行」，没有 = ask） */
  assistant?: { agentId: string; canEdit: boolean; version: number; approval?: KumiPermissions["approval"]; /** 自己的「以后自动执行」（UX 审查 #17） */ autoApprove?: string[]; /** 所有者是否允许成员设置自动执行（「权限与执行」，没有 = 允许） */ memberAutoApprove?: boolean; /** Kumi 现在会落到演示模型（工作空间还没有能用的模型；server/engine/kumi.ts kumiUsesDemoModel） */ demoModel?: boolean; /** 还没有模型、而当前所有者管着的别的空间有在用的模型时：那个空间的名称（「一键沿用」，server/provider-inherit.ts） */ inheritFrom?: string };
  /** @ 选择器「交给 Agent 回答」组的团队常用：最近 30 天 @ 它回答的人最多的已发布 Agent（≤5，server/recommend.ts） */
  popularAgentIds?: string[];
  /** 界面配置资产（shared/ui-config.ts）：侧栏提上来的入口与应用、首页「今天」的板块；生效 = 团队默认 ⊕ 个人改动。API Key 没有 */
  ui?: import("./ui-config.ts").UiState;
  /** 孵化你的 Kumi（所有者、新工作空间）：侧栏名字与进度、首页空白画布 / 格子；不在孵化里时 null 或没有 */
  hatch?: import("./hatch.ts").HatchView | null;
};
/**
 * 运行限制的范围（服务端 agentSchema、编辑器数字框、起草共用）。2026-10-09 用户裁定：长任务多，新建 Agent 默认取上限——
 * 最多 200 轮、运行时间 6 小时（21600 秒，之前上限 7200）。运行时间只算 Agent 实际在干活的时间，等你确认 / 回答不算
 * （等待有自己的「单次审批等待上限」）。重复调用、到上限时的收尾由运行保护（server/engine/loop-guard.ts）兜着。
 * 旧默认值（12 轮、180 秒）由迁移 1758000034600-RunLimitDefaults 改成新默认值。
 */
export const RUN_LIMITS = {
  maxTurns: { min: 1, max: 200, oldDefault: 12 },
  timeoutSeconds: { min: 15, max: 21_600, oldDefault: 180 },
} as const;
/**
 * 评估集任务里每条用例的时限（分钟，2026-10-09 用户裁定）：与 Agent 自己的运行时间上限分开，只算 Agent 干活的时间；
 * 工作空间所有者在评估设置里改（PUT /evals/settings 的 caseTimeoutMinutes）。最大轮数仍用 Agent 自己的。
 */
export const EVAL_CASE_LIMIT_MINUTES = { min: 1, max: 120, default: 30 } as const;
export const defaultAgent: AgentConfig = {
  description: "",
  // 中文源文案；新建 Agent 按界面语言换成译文（src/features/agents/model.ts）。示例 Agent 有自己的提示词（server/seed.ts）
  prompt: msg(
    "你是团队的助手。\n\n先弄清用户要什么，再选技能和工具。\n结论要有依据，分清事实、推测和建议；缺信息就直说，不编数据。\n写外部系统前先说明影响。",
  ),
  color: "blue",
  providerId: "demo",
  model: "",
  skillIds: [],
  toolIds: [],
  mcpIds: [],
  integrationIds: [],
  memoryEnabled: true,
  memoryWrite: false,
  artifactEnabled: true,
  sandboxTools: false,
  sandboxConfirm: false,
  skillCreator: false,
  appCreator: false,
  integrationCreator: false,
  ontologyCreator: false,
  tableWrite: false,
  workspaceAssets: true,
  soloMode: false,
  ontology: { ids: [], actions: [] },
  interactiveUi: true,
  maxTurns: RUN_LIMITS.maxTurns.max,
  maxTokens: 4096,
  timeoutSeconds: RUN_LIMITS.timeoutSeconds.max,
  approvalTimeoutSeconds: 1800,
  autoApprove: [],
  subAgentIds: [],
  reasoningLevel: "off" as const,
  temperature: null,
  starters: [],
  promptTemplates: [],
  status: "draft",
};
export type OpenRouterModel = {
  id: string;
  name: string;
  contextWindow: number;
};
/** pi-ai 内置目录（GET /providers/catalog），protocol=builtin 的连接从这里选模型。 */
export type CatalogModel = {
  id: string;
  name: string;
  api: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  input: string[];
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
};
export type CatalogProvider = { id: string; name: string; models: CatalogModel[] };

/** 应用 manifest（kumi-app.json），与 server/engine/apps/manifest.ts 的 AppManifest 同形 */
export type AppManifest = {
  manifestVersion: 2;
  name: string;
  description: string;
  icon?: string;
  entry: string;
  agents: Record<string, { description: string }>;
  permissions: string[];
  tools: AppToolSpec[];
  network: string[];
  backend: null;
  /** 结构化数据表（docs/superpowers/specs/2026-10-09-app-tables-design.md §2）；老的应用没有这个键 */
  tables?: import("./tables.ts").TableSpec[];
  /** 用本体取数（P1 N8）：use 本体标识（core / 场景标识）→ 权限 ontology.read:<标识>；actions 动作全名 → ontology.action:<动作>；segments 用到的分群名 */
  ontology?: { use: string[]; actions?: string[]; segments?: string[] };
};

/** 应用工具的界面（manifest v2，交互卡片 §5.3）：构建产物里的页面；会话里调用这个工具后在原位置显示 */
export type AppToolUi = { entry: string; prefersBorder?: boolean; height?: number };
/** 工具给谁用（MCP Apps 的 visibility）：model = Agent 能调；app = 应用自己的界面能调。缺省两者都可 */
export type AppToolVisibility = "model" | "app";
/** 应用声明的工具（spec 2026-10-06 §8.1；v2 加 ui / visibility / preview） */
export type AppToolSpec = {
  name: string;
  description: string;
  /** JSON Schema，type 必须是 object */
  parameters: Record<string, unknown>;
  /** write = 有副作用，一律需要用户确认 */
  effect: "read" | "write";
  /** 只读工具也要确认时写 true */
  approval?: boolean;
  ui?: AppToolUi;
  visibility?: AppToolVisibility[];
  /** 写工具的预览（与集成动作同一格式，lookups 只能调本应用的读工具） */
  preview?: import("./cards/types.ts").PreviewSpec;
};

/** 应用标识：res:<应用资产 id>（空间内应用）或 store:<商店上架 id> */
export type AppRef = `res:${string}` | `store:${string}`;
/** 侧边栏固定的应用：名字与图标，外加 ⋯ 菜单要的来源、版本、可见范围与权限（docs/ui-patterns.md「应用页与应用菜单」） */
export type PinnedApp = {
  ref: AppRef;
  name: string;
  iconUrl?: string;
  position: number;
  available: boolean;
  source: "workspace" | "store";
  version: number;
  visibility: "private" | "workspace" | "folder" | "store";
  /** 对应用资产有编辑权（edit / manage） */
  canEdit: boolean;
  /** 自己做的空间应用 */
  mine: boolean;
  /** 不可用时：作者下线了（offline）还是不再分享 / 下架（gone） */
  unavailable?: "offline" | "gone";
};
export type AppSummary = {
  ref: AppRef;
  /** 来源：本空间的应用，或应用商店 */
  source: "workspace" | "store";
  name: string;
  description: string;
  iconUrl?: string;
  url: string;
  ownerId: string;
  ownerName: string;
  version: number;
  visibility: "private" | "workspace" | "folder" | "store";
  installs: number;
  installed: boolean;
  pinned: boolean;
  mine: boolean;
  available: boolean;
  unavailableReason?: string;
  /** 不可用时：作者下线了（offline）还是不再分享 / 下架（gone） */
  unavailable?: "offline" | "gone";
  /** 持续迭代与阶段（docs/superpowers/specs/2026-10-07-app-creation-design.md §4）：能不能发布新版本、有没有源码快照、
   * 已上架商店、版本数、最近一次发布所在的会话（自己看得到时才有） */
  canEdit: boolean;
  hasSource: boolean;
  listed: boolean;
  versions: number;
  buildSessionId?: string;
  /** 地址标识（K-14）：访问地址里的英文标识；只给能编辑的人 */
  address?: string;
  /** 当前版本的发布时间（空间应用才有）：应用页回前台换新版本时，刚发布的先等线上生效（稳定性走查 P2-4） */
  publishedAt?: number;
};
/** 做应用的前置条件（GET /apps/create/readiness） */
export type AppCreateReadiness = {
  canCreate: boolean;
  missing: ("viewer" | "member" | "publish_unavailable" | "publish_disabled" | "sandbox_missing")[];
  isOwner: boolean;
  agents: { id: string; name: string }[];
  noProvider: boolean;
};
/** 制作中（GET /apps/builds）：还没发布的「做应用 / 迭代应用」会话 */
export type AppBuild = { sessionId: string; title: string; mode: "describe" | "template" | "iterate"; appId: string | null; running: boolean; createdAt: number; updatedAt: number };
/** 应用的一个发布版本（GET /apps/:ref/versions，新的在前） */
/** restorable：这一版的构建产物还在，可以「回到这个版本」 */
export type AppVersion = { version: number; publishedAt: number; publishedBy: string; publishedByName: string; hasSource: boolean; restorable: boolean; note?: string; changes?: string; current: boolean };
/** 应用设置的「谁能用」：仅自己 / 工作空间所有人 / 指定的人 */
export type AppAccessMode = "private" | "workspace" | "people";
/** 在应用设置里换的图标：内置图标或表情（带底色）、上传的图片 */
export type AppCustomIcon = { kind: "glyph"; glyph: string; color: string } | { kind: "emoji"; emoji: string; color: string } | { kind: "image" };
/** 应用设置页（GET /apps/:ref/settings） */
export type AppSettings = {
  detail: AppDetail;
  /** 应用资产的更新时间：保存时带回来（baseUpdatedAt），别处改过就 409 */
  updatedAt: number;
  icon: AppCustomIcon | null;
  /** 作者（工作空间角色不是查看者）：能改基本信息、谁能用，能停用 / 删除 */
  canManage: boolean;
  /** 已停用（下线） */
  disabled: boolean;
  /** 谁能用；作者才有 people（授权给了谁）与 folder（所在目录的分享也会生效） */
  access: { mode: AppAccessMode; visibility: "private" | "view" | "edit"; people: { userId: string; name: string; email: string; permission: "view" | "edit" | "manage" }[]; folder: { name: string; visibility: string } | null } | null;
  /** 应用在这个工作空间里的数据表（含键值存储）个数：删除时一起删 */
  dataTables: number;
};
export type AppInstallState = {
  installed: boolean;
  pinned: boolean;
  position: number;
  grantedScopes: string[];
  pendingScopes: string[];
  revokedScopes: string[];
  agentBindings: Record<string, string>;
  unboundSlots: string[];
  /** 可以调用这个应用的工具的 Agent */
  toolAgents: string[];
  /** 新版本的工具或出网主机变了：工具暂停，等重新确认 */
  toolsChanged: boolean;
};
export type AppDetail = AppSummary & {
  manifest: AppManifest;
  permissions: { scope: string; label: string }[];
  install: AppInstallState;
  /** 授权页给插槽选 Agent 的列表（Kumi 在最前：插槽默认由 Kumi 回答） */
  agents: { id: string; name: string }[];
  /** 「可以调用这个应用的工具的 Agent」的可选项：Kumi 在首位 */
  toolAgentChoices?: { id: string; name: string }[];
};
/** 应用商店的上架项（spec 2026-10-06 §7） */
export type StoreListing = {
  id: string;
  sourceAppId: string;
  sourceWorkspaceId: string;
  sourceVersion: number;
  name: string;
  description: string;
  manifest: AppManifest;
  iconData?: string;
  scriptName: string;
  url: string;
  ownerId: string;
  ownerName: string;
  status: "listed" | "delisted" | "pending";
  listedBy: string;
  listedAt: number;
  updatedAt: number;
};
