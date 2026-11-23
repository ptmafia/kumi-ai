import { EntitySchema, type EntitySchemaColumnOptions } from "typeorm";
import type { DbConfig } from "./config.ts";

// bigint 在 TypeORM 里映射到 JS 时是 string，不是 number（官方文档明确）。本仓库的
// 时间戳与自增列必须保持毫秒整数（shared/types.ts 全部声明为 number，存量数据也是
// 整数），所以每个 bigint 列都挂这个 transformer，把读回的字符串转回数字——否则
// `row.createdAt > Date.now()` 会退化成字典序比较，不报错、结果错。
const bigintToNumber = {
  to: (v: number | null) => v,
  from: (v: string | number | null) =>
    v === null || v === undefined ? null : Number(v),
};

export type UserRow = { id: string; email: string; name: string; password: string; createdAt: number; locale?: string | null; /** 外观（system / light / dark），空 = 按本机 / 系统（迁移 1758000079700-UserTheme） */ theme?: string | null; /** 邮箱验证时间（迁移 1758000050000-Billing；写入见 server/email-verify.ts）：PLATFORM_ADMIN_EMAILS 只认已验证的；改邮箱后清空 */ emailVerifiedAt?: number | null };
export type AuthSessionRow = { token: string; userId: string; expiresAt: number };
export type WorkspaceRow = { id: string; name: string; createdAt: number; settings: string };
/** ruleMail：自动规则的每日汇总邮件开关（1 = 收，默认），迁移 1758000040000-OntologyP1；
 * memoryOn / chatRefOn：个性化里的「记忆」「参考聊天记录」开关（1 = 开，默认），迁移 1758000056000-PersonalMemory */
export type MembershipRow = { workspaceId: string; userId: string; role: string; ruleMail?: number; memoryOn?: number; chatRefOn?: number };
/** 资产主表（docs/superpowers/specs/2026-10-07-asset-model-design.md §2.1）：所有类型共用，权限只看这一张 */
export type AssetRow = {
  id: string;
  workspaceId: string;
  kind: string;
  locatorId: string | null;
  parentId: string | null;
  name: string;
  description: string;
  ownerId: string;
  visibility: string;
  summary: string;
  size: number;
  hasSecret: boolean;
  version: number;
  createdBy: string;
  updatedBy: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
};
export type AssetGrantRow = { assetId: string; userId: string; permission: string; grantedBy: string; createdAt: number };
/** 目录闭包表（docs/superpowers/specs/2026-10-07-asset-governance-design.md §1）：每个资产到自己（depth 0）与每一级上级目录各一行 */
export type AssetPathRow = { ancestorId: string; assetId: string; depth: number };
/** 分享链接（§9.1）：令牌只存哈希；audience = workspace（本空间成员凭链接获得查看）或 public（任何人只读） */
export type AssetLinkRow = { id: string; tokenHash: string; secret: string; assetId: string; workspaceId: string; audience: string; createdBy: string; createdAt: number; expiresAt: number | null; revokedAt: number | null };
/** 站内通知（§9.5） */
/** 已读点（运行状态，迁移 1758000033000-RunStatus）：会话最近一次运行结束在 readAt 之后 = 对这个人未读 */
export type SessionReadRow = { userId: string; sessionId: string; workspaceId: string; readAt: number };
export type NotificationRow = { id: string; workspaceId: string; userId: string; kind: string; actorId: string; assetId: string | null; data: string; createdAt: number; readAt: number | null };
/** 配置类明细（agent / skill / tool / mcp / provider / memory）：config JSON + 加密密钥 */
export type ConfigDetailRow = { id: string; config: string; secret: string | null };
/** HTML 资产：正文在对象存储里（server/blobs/store.ts，迁移 1758000080800）；searchText 是正文转成的文字（截到 32k 字，库里按词搜索用） */
export type PageDetailRow = { id: string; contentSha: string; contentSize: number; searchText: string; agentId: string; sessionId: string };
export type FileDetailRow = { id: string; fileName: string; mimeType: string; size: number; sha: string; entries: string | null; agentId: string; sessionId: string; /** 图片资产的附加属性 JSON（shared/images.ts ImageMeta；迁移 1758000080600）；不是图片为 null */ image?: string | null; /** 字体资产的元信息 JSON { family, weight, style, glyphs, kind }（迁移 1758000081800）；不是字体为 null */ font?: string | null };
export type AppDetailRow = { id: string; nameKey: string; scriptName: string; data: string };
export type MessageDetailRow = { id: string; content: string; sessionId: string; entryId: string; agentId: string; card?: string | null };
/** 团队应用模板（docs/superpowers/specs/2026-10-07-app-creation-design.md §5）：起步说明 + 源码快照 */
export type TemplateDetailRow = { id: string; prompt: string; sourceSha: string; sourceAppId: string; sourceVersion: number; iconData: string };
/** 评估集（docs/superpowers/specs/2026-10-07-agent-eval-design.md §3）：用例 JSON */
export type EvalsetDetailRow = { id: string; cases: string };
/** 界面配置资产的明细（迁移 1758000076600）：scope = team（工作空间一份，userId 空串）/ personal（每人一份）；content 是团队默认的完整配置或个人补丁（JSON）；
 * noticeAck：已经提示过的失效项签名（「提示一次」，不进版本） */
export type UiConfigDetailRow = { id: string; workspaceId: string; scope: string; userId: string; content: string; noticeAck: string | null };
/** 评审单明细（迁移 1758000030000-Reviews，交互卡片 §6.1）：id 就是资产 id，由 server/engine/reviews.ts 读写 */
export type ReviewDetailRow = {
  id: string;
  workspaceId: string;
  sessionId: string;
  stepId: string;
  agentId: string;
  snapshot: string;
  items: string;
  instructions: string;
  status: string;
  dueAt: number;
  continueOnClose: boolean;
  closedAt: number | null;
  closedBy: string | null;
  summary: string | null;
  deliveredAt: number | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
};
export type ReviewReviewerRow = { reviewId: string; userId: string; required: boolean; respondedAt: number | null; reviewerKind: string };
export type ReviewResponseRow = { reviewId: string; userId: string; itemId: string; verdict: string; score: number | null; comment: string; updatedAt: number };
/** 一次评估任务：records（评估已有运行记录）/ dataset（评估集重跑）/ auto（自动评估，每个 Agent 每天一条） */
export type EvalRunRow = {
  id: string;
  workspaceId: string;
  kind: string;
  agentId: string;
  setId: string | null;
  day: string | null;
  config: string;
  status: string;
  total: number;
  done: number;
  passed: number;
  failed: number;
  summary: string;
  createdBy: string;
  createdAt: number;
  finishedAt: number | null;
  error: string | null;
  /** 评估对象是 Kumi 时的配置版本（settings.assistant.version；迁移 1758000057000） */
  targetVersion?: number | null;
};
/** Agent 的自动评估策略（每个 Agent 一行；不放进 Agent 配置，免得编辑器保存时覆盖） */
/** defaultSetId：这个 Agent 的默认评估集（起草生成的用例写在这里，质量页签一键评估） */
export type EvalPolicyRow = { agentId: string; workspaceId: string; enabled: boolean; samplePercent: number; metrics: string; judge: string; updatedBy: string; updatedAt: number; defaultSetId?: string | null };
/** 每条被评估的回答一行；也是评估队列（status = pending 的由运行器认领） */
export type EvalResultRow = {
  id: string;
  evalRunId: string;
  workspaceId: string;
  agentId: string;
  caseId: string | null;
  sourceRunId: string | null;
  sessionId: string | null;
  input: string;
  actualOutput: string;
  expectedOutput: string;
  data: string;
  scores: string;
  passed: boolean | null;
  status: string;
  error: string | null;
  attempts: number;
  heartbeatAt: number | null;
  instanceId: string | null;
  /** 这次运行实际出的界面（UiObserved 的 JSON：卡片类型、提问、预览、卡片数字核对计数）；见迁移 1758000031000-EvalUiStats */
  uiStats: string | null;
  createdAt: number;
  finishedAt: number | null;
};
/** 应用制作记录（§4）：一次「做应用 / 迭代应用」的会话；发布后记上应用 id */
export type AppBuildRow = { sessionId: string; workspaceId: string; userId: string; title: string; mode: string; appId: string | null; publishedAt: number | null; createdAt: number; updatedAt: number };
/** 数据表明细（迁移 1758000036000-AppTables 加 name / schema / schemaHash）：name 是 manifest 里的表名，'' 是应用的键值存储 */
export type TableDetailRow = { id: string; workspaceId: string; appRef: string; scope: string; userId: string; name: string; schema: string | null; schemaHash: string };
/** 数据表的一行：value 是这一行的 JSON；t1..t4 / n1..n4 / u1、u2 是索引列的槽位（docs/superpowers/specs/2026-10-09-app-tables-design.md §3.2） */
export type TableRowRow = {
  tableId: string;
  key: string;
  value: string;
  size: number;
  updatedAt: number;
  createdAt: number;
  createdBy: string;
  updatedBy: string;
  t1?: string | null;
  t2?: string | null;
  t3?: string | null;
  t4?: string | null;
  n1?: number | null;
  n2?: number | null;
  n3?: number | null;
  n4?: number | null;
  u1?: string | null;
  u2?: string | null;
};
/**
 * 本体（迁移 1758000039000-Ontology，docs/superpowers/specs/2026-10-10-ontology-design.md §1.7.1）。
 * 定义：asset_ontologies（id = 资产 locator）与不可变的发布快照 onto_versions；对象：onto_objects（槽位 t1..t6 / n1..n4 / d1、d2 / u1、u2）、
 * onto_links、onto_extensions、onto_object_versions、onto_violations；其余是 P1 的 ID 映射、同步与同意（P0 只建表）。JSON 列都是文本。
 */
export type OntologyDetailRow = {
  id: string;
  workspaceId: string;
  layer: string;
  slug: string;
  /** 公共本体 = 1，场景 = null；唯一索引保证每个工作空间一个公共本体 */
  coreMarker: number | null;
  /** 草稿 / 已发布定义的 JSON 在对象存储里（server/blobs/store.ts，迁移 1758000080900）；没发布过时 publishedSha 为 null */
  draftSha: string;
  draftSize: number;
  publishedSha: string | null;
  publishedSize: number | null;
  v: number;
  draftHash: string;
  publishedHash: string | null;
  settings: string;
  publishedAt: number | null;
};
export type OntoVersionRow = { id: string; workspaceId: string; ontologyId: string; v: number; /** 定义 JSON 在对象存储里（迁移 1758000080900） */ definitionSha: string; definitionSize: number; definitionHash: string; changes: string; metricVersions: string; kind: string; publishedBy: string; publishedAt: number; /** 多语言叫法（JSON，server/ontology/name-labels.ts；没生成过是 null） */ labels?: string | null };
export type OntoObjectRow = {
  id: string;
  workspaceId: string;
  ontologyId: string;
  type: string;
  key: string;
  value: string;
  sealed?: string | null;
  valueHash: string;
  origin: string;
  sources: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  sourceUpdatedAt?: number | null;
  syncedAt?: number | null;
  createdBy: string;
  updatedBy: string;
  deletedAt?: number | null;
  deletedReason?: string | null;
  expiresAt?: number | null;
  t1?: string | null;
  t2?: string | null;
  t3?: string | null;
  t4?: string | null;
  t5?: string | null;
  t6?: string | null;
  n1?: number | null;
  n2?: number | null;
  n3?: number | null;
  n4?: number | null;
  d1?: number | null;
  d2?: number | null;
  u1?: string | null;
  u2?: string | null;
};
export type OntoLinkRow = { id: string; workspaceId: string; ontologyId: string; link: string; fromId: string; toId: string; basis: string; evidence: string; createdAt: number; createdBy: string; deletedAt: number | null };
export type OntoExtensionRow = { id: string; workspaceId: string; ontologyId: string; objectId: string; value: string; version: number; updatedAt: number; updatedBy: string; t1?: string | null; t2?: string | null; t3?: string | null; n1?: number | null; n2?: number | null };
export type OntoObjectVersionRow = { id: number; workspaceId: string; objectId: string; version: number; diff: string; origin: string; by: string; at: number };
export type OntoViolationRow = { id: string; workspaceId: string; ontologyId: string; constraintName: string; objectId: string; detail: string; firstSeenAt: number; resolvedAt: number | null };
export type OntoIdentityRow = { id: string; workspaceId: string; type: string; namespace: string; value: string; objectId: string; rule: string; createdAt: number };
export type OntoSyncStateRow = { id: string; workspaceId: string; ontologyId: string; source: string; cursor: string | null; status: string; syncUserId: string | null; failures: number; lastRunAt: number | null; nextRunAt: number | null; pausedAt: number | null; lastError: string | null; updatedAt: number };
export type OntoSyncRunRow = { id: string; workspaceId: string; ontologyId: string; source: string; status: string; counts: string; calls: number; cursorBefore: string | null; cursorAfter: string | null; error: string | null; startedAt: number; finishedAt: number | null };
export type OntoQuarantineRow = { id: string; workspaceId: string; ontologyId: string; source: string; externalId: string | null; fragment: string; reason: string; createdAt: number };
export type OntoConsentRow = { id: string; workspaceId: string; version: number; scope: string; text: string; signedBy: string; signedAt: number; revokedAt: number | null };
export type OntoSuppressionRow = { id: string; workspaceId: string; namespace: string; value: string; createdAt: number; createdBy: string };
/**
 * 本体 P1（迁移 1758000040000-OntologyP1，计划 docs/superpowers/plans/2026-10-11-ontology-p1.md §A.9）。JSON 列都是文本。
 * scheduled_jobs 是通用定时任务（server/engine/scheduler.ts），status：idle / running。
 */
/** 跨节点共享的限流窗口（迁移 1758000081000，server/cluster/ratelimit.ts）：n = 窗口内次数，resetAt = 窗口结束（毫秒） */
/** 会话附件（迁移 1758000081100，server/engine/uploads.ts）：字节在对象存储（sha）；sessionId 为 null = 首页附件；pending 1 = 待发送；seq = 同一组里的上传顺序 */
export type SessionUploadRow = { id: string; workspaceId: string; sessionId: string | null; userId: string; name: string; sandboxName: string; mimeType: string; size: number; sha: string; pending: number; seq: number; createdAt: number };
export type RateWindowRow = { id: string; n: number; resetAt: number };
export type ScheduledJobRow = { id: string; workspaceId: string; kind: string; key: string; nextRunAt: number; status: string; instanceId: string | null; heartbeatAt: number | null; attempts: number; lastRunAt: number | null; lastError: string | null; payload: string };
export type OntoOwnerRow = { id: string; workspaceId: string; ontologyId: string; objectId: string; userId: string; by: string; at: number };
/** when / then / limits / pausedReason / followers / muted / snoozes 是 JSON（shared/ontology/rules.ts）；status：active / paused / snoozed / expired */
export type OntoRuleRow = {
  id: string;
  workspaceId: string;
  ontologyId: string;
  createdBy: string;
  title: string;
  when: string;
  check: string;
  then: string;
  limits: string;
  status: string;
  snoozedUntil: number | null;
  expiresAt: number | null;
  pausedReason: string | null;
  failures: number;
  followers: string;
  muted: string;
  snoozes: string;
  nextCheckAt: number;
  lastCheckAt: number | null;
  createdAt: number;
  updatedAt: number;
};
export type OntoRuleStateRow = { id: string; workspaceId: string; ruleId: string; objectId: string; inSince: number | null; leftAt: number | null; lastFiredAt: number | null };
/** status：ok / skipped / failed / paused / queued */
/**
 * 按时间的自动化（迁移 1758000060000-Automations，设计 docs/superpowers/specs/2026-10-15-automations-design.md）。
 * automations：定义（id = 资产 id，资产类型 automation；名字、所有者、可见范围在 assets 表）；schedule / recipients / pausedReason 是 JSON。
 * automation_runs：每次运行（slotAt = 应到时间；手动运行是点击时间），(automationId, slotAt) 唯一——同一次到点只跑一次。
 */
export type AutomationRow = { id: string; workspaceId: string; createdBy: string; instruction: string; schedule: string; timezone: string; recipients: string; saveToLibrary: number; writes: number; status: string; pausedReason: string | null; failures: number; startsAt: number | null; endsAt: number | null; nextRunAt: number | null; lastRunAt: number | null; createdAt: number; updatedAt: number };
export type AutomationRunRow = { id: string; workspaceId: string; automationId: string; slotAt: number; manual: number; status: string; startedAt: number | null; finishedAt: number | null; sessionId: string | null; runId: string | null; summary: string | null; recipients: string | null; assetId: string | null; note: string | null; missed: number; cost: number | null; createdAt: number };
export type OntoRuleRunRow = { id: string; workspaceId: string; ruleId: string; at: number; status: string; hits: number; fired: string; actions: string; sessionId: string | null; reviewIds: string | null; error: string | null; cost: number | null };
/** kind：shared/ontology/gaps.ts GapKind；status：open / proposed / applied / dismissed */
export type OntoGapRow = { id: string; workspaceId: string; ontologyId: string; kind: string; key: string; term: string; count: number; users: string; detail: string; status: string; firstSeenAt: number; lastSeenAt: number; processedAt: number | null; proposal: string | null; changeIds: string | null };
/** source：gap / user */
export type OntoAliasRow = { id: string; workspaceId: string; ontologyId: string; objectId: string; type: string; alias: string; aliasNorm: string; source: string; gapId: string | null; by: string; at: number };
/**
 * Kumi 作为 MCP 服务端的授权服务（迁移 1758000070000-McpServer，设计 docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md §4）。
 * oauth_clients：外部客户端。kind = dcr（POST /oauth/register 注册，id 是 kc_…）/ cimd（client_id 是 https 地址，id 是 cimd_ + 地址的 sha256 前 40 位，
 * clientUrl 是原地址，文档按缓存头最多缓存 24 小时）。redirectUris / metadata 是 JSON 文本。
 */
export type OAuthClientRow = { id: string; kind: string; clientUrl: string | null; name: string; redirectUris: string; applicationType: string; metadata: string; registrationIp: string | null; createdAt: number; fetchedAt: number | null; expiresAt: number | null; lastUsedAt: number | null };
/** 同意请求（/oauth/authorize 存下、同意页读取）：10 分钟、一次性；browserHash 是绑定浏览器的 Cookie 的 sha256 */
export type OAuthRequestRow = { id: string; clientId: string; redirectUri: string; state: string | null; codeChallenge: string; scope: string; resource: string; browserHash: string; createdAt: number; expiresAt: number; usedAt: number | null; userId: string | null };
/** 授权码：库里只存 sha256；60 秒、一次性（重放 → 撤销整个 grant） */
export type OAuthCodeRow = { hash: string; grantId: string; clientId: string; userId: string; workspaceId: string; redirectUri: string; codeChallenge: string; scope: string; resource: string; createdAt: number; expiresAt: number; usedAt: number | null };
/** 一次授权 = 用户 × 工作空间 × 客户端；scopes 空格分隔；180 天绝对寿命；revokedBy：user / owner / client / system */
export type OAuthGrantRow = { id: string; workspaceId: string; userId: string; clientId: string; clientName: string; scopes: string; createdAt: number; updatedAt: number; expiresAt: number; lastUsedAt: number | null; revokedAt: number | null; revokedBy: string | null };
/** 访问令牌 / 刷新令牌（kind = access / refresh）：库里只存 sha256；刷新令牌每次刷新轮换，usedAt 不为空的再被用 = 泄露 */
export type OAuthTokenRow = { hash: string; grantId: string; kind: string; clientId: string; resource: string; createdAt: number; expiresAt: number; usedAt: number | null; lastUsedAt: number | null; revokedAt: number | null };
/** MCP Apps 确认卡的一次性确认凭据（只存 sha256）：绑定 actionId + grantId + 参数哈希，10 分钟，用过即作废 */
export type McpConfirmationRow = { actionId: string; grantId: string; tokenHash: string; argsHash: string; createdAt: number; expiresAt: number; usedAt: number | null };
export type SessionRow = { id: string; workspaceId: string; agentId: string; name: string; archived: boolean; activeRun: string | null; createdAt: number; updatedAt: number; storagePath: string | null; activeBranch: string | null; lastPreview: string | null; needsResume: boolean; migratedAt: number | null; appRef: string | null; appUserId: string | null; kind: string; createdBy: string | null; approvalMode: string | null; /** 最近一次顶层运行结束的时间（未读判断用，不对外） */ lastFinishedAt: number | null; /** 搭建模式标记（JSON，shared/assistant.ts parseSessionBuild；迁移 1758000057000） */ build?: string | null; /** 会话从哪来（迁移 1758000070000）：mcp = 外部 AI 客户端经 Kumi 的 MCP 服务发起；NULL = Kumi 界面 / API */ source?: string | null };
/** lane / parentRunId / parentToolCallId：子 Agent 运行（跑在父会话 harness 的 `sub:<runId>` lane 上）才有值，顶层运行为 null。 */
export type RunRow = { id: string; workspaceId: string; sessionId: string; status: string; mode: string; snapshot: string; inputTokens: number; outputTokens: number; turns: number; toolCalls: number; error: string | null; createdAt: number; finishedAt: number | null; lane: string | null; parentRunId: string | null; parentToolCallId: string | null; cost: number; instanceId: string | null; heartbeatAt: number | null; /** 这次运行实际回答的 Agent（@ 点名时 ≠ sessions.agentId），迁移 1758000029100-RunAgent */ agentId: string; /** 模型推理累计时长（毫秒），迁移 1758000033000-RunStatus */ reasoningMs: number; /** 等人确认 / 回答的累计时长（毫秒，重叠只算一次），迁移 1758000034500-RunWait */ waitedMs: number; /** 运行保护摘要（JSON，shared/types.ts 的 RunGuard），迁移 1758000034700-RunGuard */ guard: string | null; /** 缓存读 / 写 tokens 与这次运行扣的毫积分，迁移 1758000050000-Billing */ cacheReadTokens: number; cacheWriteTokens: number; credits: number; /** 排队中的运行开始时要用的请求与发起人（JSON），开始时清空；迁移 1758000062000-RunQueue */ queued?: string | null };
/**
 * 计费（迁移 1758000050000-Billing、1758000077500-BillingGlobalOnly 删 region / previous，设计 docs/superpowers/specs/2026-10-11-billing-design.md 第 10 节）。
 * 积分列（credit_* 的数值列、usage_events.credits、runs.credits）是毫积分；costMicros 是微美元；账单金额是最小货币单位。全是整数。
 * JSON 列（price / overrides / scheduled / paymentMethod / billingDetails / notified / lines / applies / taxInvoice）存字符串。
 */
export type BillingSubscriptionRow = {
  id: string; workspaceId: string; plan: string; planVersion: string; status: string; interval: string; currency: string; seats: number;
  /** 下个周期起的编辑者席位数（B2：已安排减少额外席位；null = 没有安排）。seats 仍是本期能用的席位 */
  seatsNext?: number | null;
  price: string | null; overrides: string | null; periodStart: number; periodEnd: number | null; trialEndsAt: number | null; cancelAt: number | null;
  scheduled: string | null; channel: string; customerRef: string | null; subscriptionRef: string | null;
  paymentMethod: string | null; billingDetails: string | null; pastDueSince: number | null; freeMailTrial: number; createdAt: number; updatedAt: number;
};
export type CreditBalanceRow = {
  workspaceId: string; periodStart: number; periodEnd: number; monthly: number; included: number; purchased: number; overdraftLimit: number; usedThisPeriod: number;
  notified: string; pausedAt: number | null; pausedReason: string | null; version: number; updatedAt: number;
};
export type CreditGrantRow = { id: string; workspaceId: string; kind: string; amount: number; remaining: number; expiresAt: number | null; invoiceId: string | null; reason: string | null; by: string | null; createdAt: number };
export type CreditLedgerRow = { id: string; workspaceId: string; at: number; delta: number; bucket: string; reason: string; grantId: string | null; usageEventId: string | null; by: string | null; note: string | null; balanceAfter: number };
export type UsageEventRow = {
  id: string; workspaceId: string; at: number; userId: string; source: string; sourceRef: string | null; runId: string | null; agentId: string | null; kind: string;
  providerId: string | null; model: string | null; managed: number; inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number;
  minutes: number; costMicros: number; credits: number;
  /** 计费幂等键（迁移 1758000059050）：运行里正常结束的模型响应「<runId>:<会话轨道>:g|cmp:<记录里已定上下文的哈希>」（generation-params.ts meterKeyFor），运行外与出错 / 中止结束的为空 */
  meterKey?: string | null;
};
export type ModelPriceRow = { id: string; model: string; tier: string; input: number; cacheRead: number; cacheWrite: number; output: number; effectiveFrom: number; createdAt: number };
export type BillingInvoiceRow = {
  id: string; workspaceId: string; number: string; kind: string; channel: string; status: string; currency: string; subtotal: number; tax: number; total: number;
  lines: string; applies: string; reference: string | null; dueAt: number | null; paidAt: number | null; channelRef: string | null; hostedUrl: string | null;
  taxInvoice: string | null; note: string | null; createdBy: string; createdAt: number; updatedAt: number;
};
export type TrialClaimRow = { key: string; workspaceId: string; userId: string; at: number };
/** 价目表（2026-10-11 追加）：kind = plan / pack，key = 套餐 id / 积分包 id，status = draft / active / retired，data 是版本数据 JSON */
export type BillingCatalogRow = { id: string; kind: string; key: string; version: string; status: string; data: string; note: string | null; createdBy: string; createdAt: number; updatedAt: number; activatedAt: number | null };
export type MessageRow = { seq: number; id: string; workspaceId: string; sessionId: string; runId: string; role: string; content: string; data: string; createdAt: number };
export type EventRow = { id: number; workspaceId: string; runId: string; type: string; data: string; createdAt: number };
/** kind：approval（工具确认）/ question（ask_user）；preview / editedArgs / answer 见迁移 1758000029000-InteractiveUi */
/** detached / expiresAt：脱离会话、等人处理的动作（例如自动规则准备好的动作；1 = 脱离），迁移 1758000040000-OntologyP1 */
export type ActionRow = { id: string; workspaceId: string; runId: string; toolCallId: string; name: string; args: string; status: string; result: string | null; createdAt: number; updatedAt: number; decidedBy: string | null; reason: string | null; kind?: string; preview?: string | null; editedArgs?: string | null; answer?: string | null; detached?: number; expiresAt?: number | null };
export type ApiKeyRow = { id: string; workspaceId: string; userId: string; name: string; hash: string; role: string; agentIds: string; createdAt: number; lastUsedAt: number | null; expiresAt: number | null; revokedAt: number | null };
/** data：发起方自己的附加数据（JSON 文本，可空），例如系统集成的 OAuth 存 PKCE verifier 与授权范围 */
export type OAuthStateRow = { state: string; workspaceId: string; resourceId: string; userId: string; expiresAt: number; data?: string | null };
/** 系统集成的每个人凭据（credentialScope=user）：一人一份，secret 是加密后的凭据信封（server/integrations/schema.ts CredentialEnvelope） */
export type IntegrationCredentialRow = { integrationId: string; userId: string; workspaceId: string; secret: string; updatedAt: number };
export type AuditRow = { seq: number; id: string; workspaceId: string; userId: string; action: string; target: string; detail: string; createdAt: number };
/** 快照在对象存储里（迁移 1758000080800）；refs 是快照里出现的 sha（空格分隔，保留期回收按它算引用，不用逐份读快照） */
export type AssetVersionRow = { id: string; assetId: string; workspaceId: string; version: number; name: string; snapshotSha: string; snapshotSize: number; refs: string; createdAt: number; createdBy: string };
/** 文件正文的持有人（迁移 1758000064000-BlobHolders）：谁真的把这份内容存进过本空间的文件存储（storeAssetBytes）。
 * 登记 / 改写文件资产时新出现的 sha 必须是写入者持有的；读文件时这一版的作者里要有持有人（产品稳定性审查 C1） */
export type BlobHolderRow = { workspaceId: string; sha: string; userId: string; createdAt: number };
export type InviteRow = { id: string; workspaceId: string; email: string; role: string; tokenHash: string; invitedBy: string; createdAt: number; expiresAt: number; acceptedAt: number | null; acceptedBy: string | null; revokedAt: number | null };
/** 邮箱验证链接（迁移 1758000051000-EmailVerifications，server/email-verify.ts）：id 是链接里的查找键，tokenHash 是密文部分的 sha256；绑定发出时的邮箱，24 小时过期，用过即作废 */
export type EmailVerificationRow = { id: string; userId: string; email: string; tokenHash: string; createdAt: number; expiresAt: number; usedAt: number | null };
/**
 * 个人记忆「关于你」（迁移 1758000056000-PersonalMemory，设计 docs/superpowers/specs/2026-10-12-personal-memory-design.md）：
 * 一人一个工作空间一组，只给本人看。category：shared/personal-memory.ts MEMORY_CATEGORIES；origin：auto（后台整理）/ user（自己在设置里改的）/ agent（对话里说「记住」）；
 * sourceSessionId：来自哪段对话（对话删了保留记忆，界面显示「已删除的对话」）；confidence 0–100；confirmedAt：最后一次被对话确认的时间。
 */
export type UserMemoryRow = { id: string; workspaceId: string; userId: string; content: string; category: string; sourceSessionId: string | null; origin: string; confidence: number; createdAt: number; confirmedAt: number; updatedAt: number; /** 迁移 1758000074400：写入时声明的结构（shared/personal-memory.ts MemoryStructure）；没有结构为 null */ kind?: string | null; structure?: string | null };
/**
 * 对话摘要（同一迁移）：一段对话一行。upTo：整理到哪条消息（消息时间，毫秒）；version：条件更新的版本号（多实例只处理一次）；
 * noticeCount / noticeAt：这次整理改了几条记忆、还没在会话里提示过（用户下次打开这段对话时显示「已更新记忆」，看过清零）。
 */
export type SessionDigestRow = { sessionId: string; workspaceId: string; userId: string; agentId: string; summary: string; keywords: string; upTo: number; version: number; noticeCount: number; noticeAt: number | null; updatedAt: number };
export type SystemMetaRow = { key: string; value: string; updatedAt: number };
/**
 * 首页「今天」（迁移 1758000071500-HomeToday，server/today/service.ts）：一人一个工作空间一行。items 是后台检测出的候选（JSON，shared/today.ts TodayItem[]），
 * prefs 是降频与关掉的类（TodayPrefs）；computedAt 最近一次检测（整点增量也算）、fullAt 最近一次全量（含取平台数据的检测）；
 * seenAt 最近一次打开首页（14 天没打开就不再检测）；partial = 1 表示有的检测这次没取到数据。
 */
/**
 * 系统集成最近一次成功取数（迁移 1758000073200-IntegrationUsage，server/integrations/usage.ts；乔布斯评审 P2-9）：一个集成一行。
 * 连接页卡片写「最近一次取数 11:29」，取代按 Agent 绑定数算的「未使用」（Kumi 与本体取数从不绑定集成）。
 */
/**
 * 质量把关按天的命中计数（迁移 1758000075200-QualityDaily，server/engine/quality/telemetry.ts；设计 §3.7「记录」）：
 * 一天 × 一项检查 × 一种结果一行（checkId "*" 的 checked 是这天查过的回答数，做命中率的分母）。平台级，不分工作空间、不含任何原文。
 */
export type QualityDailyRow = { day: string; checkId: string; action: string; n: number };
export type IntegrationUsageRow = { integrationId: string; workspaceId: string; lastUsedAt: number };
/**
 * MCP 服务最近一次连不上（迁移 1758000073600-McpHealth，server/mcp-health.ts）：一个 MCP 连接一行，连上了就删。
 * problem：auth = 凭据无效或已过期（OAuth 型给「重新授权」）、unreachable = 其余连不上；reason 是给人看的那句原文（简体中文，前端翻译）。
 * 运行在后台预连失败时只记这里（连接页卡片上显示）；会话里只在模型真的调用了它的工具、因连不上没做成时才提醒（server/engine/mcp-notice.ts）。
 */
export type McpHealthRow = { mcpId: string; workspaceId: string; problem: string; reason: string; failedAt: number };
/**
 * 技能的环境变量（迁移 1758000076000-SkillEnv，server/skill-env.ts；feat/skill-env）：技能 × 变量名 × 范围一行，值加密。
 * userId 为空串 = 工作空间共用（所有者填）；否则是这个人自己的值（执行时优先于共用值）。updatedBy 是最后写入的人。
 */
export type SkillEnvValueRow = { skillId: string; name: string; userId: string; workspaceId: string; secret: string; updatedBy: string; updatedAt: number };
/** 某人同意过「这个技能的脚本拿到这组环境变量」（第一次带着环境变量执行时的确认）：一人一个技能一行，varsKey 是技能内容摘要 + 变量名的哈希 */
export type SkillEnvConsentRow = { skillId: string; userId: string; workspaceId: string; varsKey: string; createdAt: number };
/**
 * 「等你处理」的回执（迁移 1758000079000-DecisionReceipts，server/decisions/service.ts；契约 docs/superpowers/specs/2026-10-26-decision-contract.md）：
 * 一次拍板一行。title / done / result / link 是 shared/decisions.ts 的 DecisionText / DecisionRoute（JSON）；revert 是来源给的撤回数据 { label, data }（JSON，可空 = 不能撤回）。
 * actionId = "defer" 是「先不」：until 之前这件事不出现在清单里。
 */
export type DecisionReceiptRow = { id: string; workspaceId: string; userId: string; itemId: string; kind: string; actionId: string; title: string; done: string; revert: string | null; revertDelay: number; revertedAt: number | null; result: string | null; until: number | null; link: string | null; createdAt: number };
/**
 * Kumi 官方模块（迁移 1758000080000-OfficialModules，设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §5）。
 * 表单 / 落地页的资产行在 assets（明细为 null），业务数据在下面这些表；id 与资产 id 相同。毫秒列 bigint，JSON 列 text。
 * forms.code、landing_pages.slug 全局唯一（公开地址）；landing_page_stats.key 没有埋点名时为 ''（唯一键不放 NULL）。
 */
export type FormRow = { id: string; workspaceId: string; /** 草稿 JSON 在对象存储里（server/blobs/store.ts） */ draftSha: string; draftSize: number; draftRev: number; code: string; status: string; publishedVersion: number | null; settings: string; submitKeyHash: string | null; previewToken: string | null; updatedAt: number; /** 答卷补写进本体的进度 JSON { sig, after, at }（迁移 1758000081000，server/forms/ontology.ts） */ ontoSweep?: string | null };
export type FormVersionRow = { formId: string; version: number; workspaceId: string; /** 定义 JSON 在对象存储里 */ defSha: string; defSize: number; publishedBy: string; publishedAt: number; note: string | null };
export type FormResponseRow = { id: string; formId: string; workspaceId: string; version: number; answers: string; locale: string; status: string; endingId: string | null; durationMs: number; source: string; clientId: string; meta: string; objectId: string | null; createdAt: number; updatedAt: number; /** 已走完几步（完成 = 步数；迁移 1758000080100） */ step: number; /** 设备大类 desktop / mobile / tablet / unknown */ device: string };
/**
 * 表单「推送到 Shopify」的推送记录（迁移 1758000080200，server/forms/shopify.ts）：一份完整答卷一行。plan 是入队时算好的推送计划（shared/forms/shopifyPush.ts ShopifyPlan，JSON）；
 * state pending / sent / skipped / failed；nextAt = 最早再试的时刻，也是认领的租约；lastError 是跳过原因码或 Shopify 返回的原文（部分写入以 `partial: ` 开头）。
 */
export type FormShopifySyncRow = { id: string; workspaceId: string; formId: string; responseId: string; integrationId: string | null; email: string | null; plan: string; state: string; attempts: number; lastError: string | null; customerId: string | null; createdCustomer: boolean; test: boolean; nextAt: number | null; createdAt: number; updatedAt: number; sentAt: number | null };
export type FormReportRow = { id: string; formId: string; workspaceId: string; title: string; spec: string; result: string; markdown: string; createdAt: number };
export type LandingPageRow = { id: string; workspaceId: string; /** 草稿源在对象存储里 */ draftSha: string; draftSize: number; draftRev: number; slug: string; publishedVersion: number | null; publishedUrl: string | null; host: string; settings: string; /** 发到客户域名（迁移 1758000082000）：域名资产 id 与规范化后的路径（根路径 /）；null = Kumi 默认地址。(domainId, path) 唯一 */ domainId?: string | null; path?: string | null; updatedAt: number };
export type LandingPageVersionRow = { pageId: string; version: number; workspaceId: string; /** 源与成品在对象存储里 */ sourceSha: string; sourceSize: number; compiledSha: string | null; compiledSize: number | null; compilerVersion: string; issues: string; /** 信标收的 key 白名单 { click, submit }（迁移 1758000080300） */ trackKeys: string | null; /** SEO 与分享的快照（shared/landing-pages/seo.ts SeoSnapshot，JSON 在对象存储里；迁移 1758000081400）与网站图标两档（对象存储 sha） */ settingsSha?: string | null; settingsSize?: number | null; icon32Sha?: string | null; icon180Sha?: string | null; /** 发布产物带的字体清单 JSON（shared/fonts/files.ts PublishedFont[]；迁移 1758000081800）；没有字体或还没发布过为 null */ fonts?: string | null; /** 最近一次发布这一版的时间（迁移 1758000082000；之前发布的为 null）：「这一版上线以来」的数据从这里起算 */ publishedAt?: number | null; /** 这一版的 SEO 快照关闭了搜索引擎收录（1 / 0；迁移 1758000082300）：客户域名的 sitemap 跳过它 */ noIndex?: number; /** 这一版的区块清单 JSON（server/landing-pages/blocks.ts PageBlockList）在对象存储里的 sha；没有区块为 null（迁移 1758000082500） */ blocksSha?: string | null; /** 这一版的区块数据冻结在对象存储里的 sha（shared/landing-pages/block-metrics.ts FrozenBlockMetrics；改版写入新的区块配置前冻结，迁移 1758000082700）；没冻结为 null */ blockMetricsSha?: string | null; /** 这一版最近一次上线的地址（迁移 1758000082700；与 publishedAt 同时写，换地址重新发布时更新）：「与上一版对比」只比同一地址的 */ liveUrl?: string | null; note: string | null; createdBy: string; createdAt: number; published: number };
/**
 * 落地页的 Ptengine 区块配置（迁移 1758000082500，计划 2026-11-22-ptengine-native Task 12；server/landing-pages/blocks.ts）：一页一行，记最近一次算出 / 写进档案的区块配置。
 * inputSha：这次的输入（档案、地址、版本、区块清单、页面名）摘要，没变且已有结论时不重新测量；configSha：配置快照（对象存储，含档案 sid、页面地址、版本、各设备每块的 id / name / yStart / yEnd）；
 * status computed（开关关着只算了区块，不测坐标）/ written（Ptengine 的 page_block_config 里有这份区块配置）/ conflict（这个地址已有不是 Kumi 写的区块，等人选接管或保留）/
 * denied（发布的人不是编辑者或对档案没有 edit，reason 写原因）/ reconnect（档案要重新连接）/ failed（最终失败，reason 是错误码或 measure_unavailable）；
 * requestedBy：以谁的身份写；writtenAt：在当前档案 + 地址上写成的时间（换了档案 / 地址就清掉，旧地址排清理）；
 * writtenVersion / writtenConfigSha：Ptengine 里现在放着的是哪一版、哪份配置快照（之后的 denied / reconnect / conflict 等结论不动它们，覆盖前据此冻结上一版的区块数据）；
 * takeoverBy / takeoverAt：接管冲突配置的人与时间。
 * 页面不在绑了档案的客户域名上时没有这一行。
 */
export type LandingPageBlockConfigRow = { pageId: string; workspaceId: string; version: number; profileAssetId: string; sid: string; url: string; inputSha: string; configSha: string; blocks: number; status: string; reason: string | null; requestedBy: string | null; writtenAt: number | null; writtenVersion: number | null; writtenConfigSha: string | null; takeoverBy: string | null; takeoverAt: number | null; /** 冲突时选了「保留」原有配置的人与时间（迁移 1758000082800；保留期间不写入） */ keptBy?: string | null; keptAt?: number | null; updatedAt: number };
export type LandingPageStatRow = { pageId: string; day: string; kind: string; key: string; workspaceId: string; count: number };
/** fileAssetId：这张图对应的图片资产（file 资产，迁移 1758000080500；旧行为空，图片资产化后由迁移脚本补上） */
export type ModuleMediaRow = { id: string; workspaceId: string; ownerAssetId: string; sha256: string; mime: string; bytes: number; fileAssetId: string | null; createdAt: number; /** 源里最后一次出现的时间（迁移 1758000080600；按源重算引用时的删除余地按它算），旧行为空 */ seenAt?: number | null };
/**
 * 企划（迁移 1758000080500 / 1758000081500，设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §5.1、§5.4）：资产类型 plan 的业务表（id = 资产 id）。
 * 草稿（shared/plans/schema.ts PlanDraft：intake / messaging / outline / wireframe / handoffs）的 JSON 在对象存储里（draftSha），draftRev 是乐观锁修订号，
 * stage 是列表的进度（messaging / outline / wireframe / done）。没有「存为版本」：修订都在 module_revisions。
 * plan_candidates：每一幕最多一份待采用候选（AI 的提案；正文在对象存储，baseKey 是生成时这一幕定稿 + 输入的摘要，hash 是正文哈希，采用要带它）。
 */
export type PlanRow = { id: string; workspaceId: string; draftSha: string; draftSize: number; draftRev: number; stage: string; updatedAt: number; handoffs?: string };
export type PlanCandidateRow = {
  planId: string;
  act: string;
  workspaceId: string;
  contentSha: string;
  contentSize: number;
  baseRev: number;
  baseKey: string;
  hash: string;
  inputDigest: string | null;
  label: string;
  trigger: string;
  prompt: string | null;
  sessionId: string | null;
  createdBy: string;
  createdAt: number;
};
/** 设计规范（同上 §4）：资产类型 design_spec 的明细（id = locatorId）。data 是规范字段（JSON），status：draft / generating / generated / failed */
export type DesignSpecDetailRow = { id: string; data: string; status: string; error: string | null; updatedAt: number };
/**
 * Ptengine 档案（迁移 1758000081900-PtengineProfiles，设计 2026-11-19 §14、§15）：资产类型 ptengine_profile 的明细（id = 资产 id），
 * 一个工作空间同一个 sid 只一行（唯一索引）。secret 是导入 / 重新连接时登录得到的档案连接凭证（JWT，主密钥加密），密码从不落库；
 * tokenVer 每换一次凭证加 1（续期、重新连接都按它条件更新，多节点只一个写进去）；renewingUntil 是续期认领的租约（同一时刻只一个节点去换）。
 * status：connected / reconnect（需要重新连接，statusReason 写原因代码）。domains 是 Ptengine 那边登记的采集域名（只读，导入 / 重新连接时刷新）。
 */
export type PtengineProfileRow = {
  id: string;
  workspaceId: string;
  sid: string;
  area: string;
  accountId: string;
  accountUid: string;
  accountEmail: string;
  timeZone: string;
  domains: string;
  status: string;
  statusReason: string | null;
  secret: string | null;
  tokenVer: number;
  tokenIssuedAt: number;
  tokenExpiresAt: number;
  renewingUntil: number | null;
  importedBy: string;
  importedAt: number;
  connectedBy: string;
  connectedAt: number;
  updatedAt: number;
  /** 新版分析开通情况（迁移 1758000082200，CP-5 只读探测）：enabled / not_enabled；null = 还没探测过 */
  v5Status?: string | null;
  v5CheckedAt?: number | null;
  /** 库里这份采集域名是什么时候开始从 Ptengine 读的（迁移 1758000082450；profiles.ts setProfileDomains 只收读得更晚的）；null = 导入后还没经写口写过 */
  domainsReadAt?: number | null;
};
/**
 * 客户自定义域名（迁移 1758000082000-Domains，设计 docs/superpowers/specs/2026-11-22-domains.md §3.2）：资产类型 domain 的明细（id = 资产 id，资产名 = 主机名）。
 * host 是小写 punycode（同一工作空间唯一）；profileAssetId 是所属 Ptengine 档案（最多一个，可空：用户确认 Q1）。
 * status：dns_pending / issuing / cert_ready / active / attention / expired（shared/domains/api.ts）；cfHostnameId / cfStatus / sslStatus 是自定义主机名的原样状态（排查用；cfHostnameId 只记在持有主机名认领的那一行）；
 * lastCheck* 是最近一次检测的结果码与细节；ptengineReg 是覆盖状态：none / covered / needs_action / failed，「是不是 Kumi 登记的」另记 ptengineRegisteredAt；
 * ptengineRegDomain 是要登记或已登记的主域（covered 时是命中的那条采集域名）；
 * ptengineRegAt 是 ptengineReg 最近一次变化的时间、ptengineRemindedAt 是 needs_action 的 24 小时提醒发过的时间（迁移 1758000082100）；
 * routesRev 是路径表版本（写 KV 的乐观锁，每次改这个域名下的页面路由 +1）。
 */
export type DomainRow = {
  id: string;
  workspaceId: string;
  host: string;
  profileAssetId: string | null;
  status: string;
  ownershipAt: number | null;
  cfHostnameId: string | null;
  cfStatus: string | null;
  sslStatus: string | null;
  lastCheckAt: number | null;
  lastCheckCode: string | null;
  lastCheckDetail: string | null;
  activeAt: number | null;
  ptengineReg: string;
  ptengineRegDomain: string | null;
  ptengineRegAt: number | null;
  ptengineRemindedAt: number | null;
  routesRev: number;
  /** 7 天验证窗口与检测节奏的起点（添加 / 恢复 / 重新开始 / 重新签发时重置） */
  verifySince: number;
  /** 所属档案最近一次是怎么定的：manual 人为选择（含解绑）/ auto_init 导入档案后初始化自动归属；null = 从没定过（自动归属只认这种） */
  profileAssignedVia: string | null;
  profileAssignedAt: number | null;
  profileAssignedBy: string | null;
  /** 初始化自动归属（只由 server/integrations/ptengine/init.ts 写，人为操作不清）：自动归到的档案与时间。清单的「自动归属 / 已改回 / 已改到别处 / 撤销」都按它判断 */
  autoProfileId: string | null;
  autoAssignedAt: number | null;
  /** Kumi 经 Ptengine 接口把主域登记进档案的时间（null = 不是 Kumi 登记的）：删除时能否「同时从档案移除」看它；覆盖状态在 ptengineReg */
  ptengineRegisteredAt: number | null;
  /** C2：整域 301 到同一工作空间里的另一个域名（主机名）；设了就不能再发页面 */
  redirectHost: string | null;
  /** C4：这个域名自己的 404 页（发布在本域名上的落地页 id；页面下线 / 换域名时自动清空） */
  notFoundPageId: string | null;
  /** C3：自定义主机名的验证方式与要客户加的记录（JSON DomainCfValidation；建主机名时写，读回时更新） */
  cfValidation: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
};
/**
 * 主机名认领（同一迁移）：只有通过所有权验证（TXT）的域名占用主机名——验证通过时插一行，主键冲突就说明被别的工作空间占了（HOSTNAME_TAKEN_KUMI）。
 * 谁先证明所有权谁得到，避免抢注；用认领表代替部分唯一索引，sqlite 与 pg 写法一致。过期、彻底删除时释放。
 */
export type DomainClaimRow = { host: string; domainId: string; workspaceId: string; createdAt: number };
/**
 * A/B 测试（迁移 1758000083500，计划 2026-11-22-ptengine-native Task 19，设计 §4.5）：资产类型 ab_test 的明细（id = 资产 id）。
 * activePageId 只在没结束、也不在回收站时等于 pageId（唯一：同一页同时只有一个，CP-11）；版本 B 草稿在对象存储（variantDraftSha），variantDraftRev 条件写；
 * profileAssetId / sid / engageVersion 建测试时定下、之后不变；settings 是 shared/abtests/schema.ts 的设置 JSON；stage / error 是进行中阶段与最近一次错误。
 */
export type AbTestRow = {
  id: string;
  workspaceId: string;
  pageId: string;
  activePageId: string | null;
  profileAssetId: string;
  sid: string;
  engageId: string | null;
  engageVersion: string;
  status: string;
  stage: string | null;
  error: string | null;
  variantDraftSha: string;
  variantDraftSize: number;
  variantDraftRev: number;
  baseVersion: number;
  settings: string;
  idemKey: string | null;
  planId: string | null;
  origin: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  endedAt: number | null;
  /** 测试结论 JSON（shared/abtests/report.ts AbConclusion；迁移 1758000083900） */
  conclusion?: string | null;
  /** 版本 B 在 Ptengine 里的区块配置快照（对象存储哈希；迁移 1758000083900） */
  variantBlocksSha?: string | null;
  /** 第一次判出胜者的时间（毫秒；迁移 1758000083900） */
  wonAt?: number | null;
  /** 测试期间原版发布过的新版本 JSON [{ from, to, at }]（迁移 1758000083900） */
  rebases?: string | null;
  /** 推全时版本 B 写成的页面版本（迁移 1758000084300） */
  promotedVersion?: number | null;
  /** 撤回推全完成的时间（毫秒；迁移 1758000084300） */
  undoneAt?: number | null;
};
/**
 * 站内触达（迁移 1758000085100，计划 2026-11-22-ptengine-native Task 26，设计 §9）：资产类型 onsite_message 的明细（id = 资产 id）。
 * profileAssetId / sid 建草稿时定下、之后不变（属于且只属于一个档案）；engageId / engageVersion 第一次发布时才有；status 条件写（shared/onsite/schema.ts）；
 * audience / personaRef / pageRefs / rules 是 JSON；创意在对象存储（creativeSha，Task 27）；siteCheck 由 Task 28 写；idemKey 唯一（Task 29）。
 */
export type OnsiteMessageRow = {
  id: string;
  workspaceId: string;
  profileAssetId: string;
  sid: string;
  engageId: string | null;
  engageVersion: string | null;
  form: string;
  status: string;
  stage: string | null;
  error: string | null;
  start: string;
  brief: string | null;
  audience: string;
  personaRef: string | null;
  pageRefs: string;
  siteUrl: string | null;
  siteCheck: string | null;
  siteCheckedAt: number | null;
  rules: string;
  creativeSha: string | null;
  creativeRev: number;
  publishedRev: number | null;
  idemKey: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  stoppedAt: number | null;
  /** 最近一次写进 Ptengine 并生效的投放内容（JSON，server/onsite/publish.ts PublishedSpec；迁移 1758000085500） */
  publishedSpec: string | null;
  /** 那一次写进 Ptengine 的完整内容在对象存储里的哈希（放弃更新时原样恢复；保留期登记） */
  publishedInputSha: string | null;
  /** 同步时发现 Ptengine 里被改过的字段（JSON { fields, at }） */
  drift: string | null;
  syncedAt: number | null;
  /** 记下的结论（JSON 数组，server/onsite/learning.ts；迁移 1758000085900） */
  learnings: string | null;
  /** 「24 小时没有曝光」第一次判出的时间（条件写只记一次；早于这一轮的 publishedAt 不算） */
  quietAt: number | null;
  /** 「近 7 天」三项（JSON，与数据页签近 7 天同一口径；日成绩同步时写，资产库专用列读） */
  recentStats: string | null;
  /** AI 解读的最近一次结果（JSON，server/onsite/insights.ts） */
  insights: string | null;
  /** 从哪来（JSON：「今天」方案卡建的记下卡与商品，商品卖完时提醒停掉；迁移 1758000085950） */
  origin: string | null;
  /** 这一轮 A/B 测试开始生效的时刻（Task 32，迁移 1758000086200；结束测试 / 停止后清空） */
  abStartedAt: number | null;
  /** 这一轮第一次判出胜者的时刻（条件写只记一次：「判出胜者」提醒只发一次） */
  abWonAt: number | null;
  /** 正在结束 A/B：人确认的留下哪一版与冻结的结论（JSON { keep, learning }；做完 / 放弃后清空） */
  abEnd: string | null;
};
/**
 * 落地页组件（迁移 1758000080300-LpComponents，设计 §16）：资产类型 lp_component 的明细表 lp_components（id = 资产 id = locatorId），
 * 存 v4 库组件的目录项（html / css / js、设置项 JSON、默认设置 JSON）；改组件按资产版本留历史。
 * landing_page_components 记落地页引用了哪些组件 / 表单（保存草稿、发布时按源里的库组件壳重算）。
 */
export type LpComponentDetailRow = { id: string; workspaceId: string; /** 代码在对象存储里 */ htmlSha: string; htmlSize: number; cssSha: string; cssSize: number; jsSha: string; jsSize: number; settingsSchema: string; defaultSettings: string; thumbnail: string | null; updatedAt: number };
export type LandingPageComponentRow = { pageId: string; componentId: string; workspaceId: string };
export type ModuleRevisionRow = { assetId: string; rev: number; workspaceId: string; label: string; source: string; /** 快照在对象存储里 */ snapshotSha: string; snapshotSize: number; sessionId: string | null; createdAt: number; /** 这一笔是「回到第 N 笔之前」写出来的（撤回 / 重做；迁移 1758000081600） */ restoredFrom?: number | null; /** 从哪条建议来的（区块数据建议的采用与撤回，迁移 1758000083100） */ origin?: string | null };
/**
 * 学一下（迁移 1758000079200-LearnItems，server/learn/）：学到的一条一行，同一次学一下同一个 batchId；idx 是确认卡上的序号。
 * input 是模型给的那一条（shared/learn.ts LearnItemInput，JSON）；target 是写进了哪（JSON，撤回按它）；personalId 是成员的团队条目先给他自己写的那条个人记忆。
 */
export type LearnItemRow = { id: string; workspaceId: string; batchId: string; idx: number; userId: string; sessionId: string | null; sourceName: string; sourceAssetId: string | null; kind: string; route: string; status: string; title: string; before: string | null; after: string; usage: string; quote: string; paragraph: number | null; input: string; target: string | null; personalId: string | null; error: string | null; decidedBy: string | null; decidedAt: number | null; createdAt: number };
/**
 * 缺什么自己提（迁移 1758000079400-Suggestions，server/suggestions/service.ts；设计 docs/superpowers/specs/2026-10-26-g-design.md §8）：
 * 一件 Kumi 补得上的事一行。detail 是 shared/suggestions.ts SuggestionDetail（JSON）；result 是补上 / 没建成的结果（JSON：建出来的东西、撤回要的快照、原因）。
 */
export type SuggestionRow = { id: string; workspaceId: string; kind: string; key: string; term: string; detail: string; wishedBy: string | null; status: string; until: number | null; since: number; fillSessionId: string | null; receiptId: string | null; decidedBy: string | null; decidedAt: number | null; doneAt: number | null; result: string | null; firstSeenAt: number; lastSeenAt: number };
/** 碰到一次（建议 + 运行唯一）：对话里那一行的出处、门槛的次数与人数 */
export type SuggestionHitRow = { id: string; workspaceId: string; suggestionId: string; sessionId: string; runId: string; userId: string; at: number };
export type HomeTodayRow = { workspaceId: string; userId: string; items: string; prefs: string; partial: number; /** 没取到的数据（JSON，shared/today.ts TodayGap[]；迁移 1758000072500-HomeTodayGaps） */ gaps?: string | null; /** 昨天的数（JSON，shared/today.ts TodayPulse[]；迁移 1758000078300-HomeTodayPulse） */ pulse?: string | null; computedAt: number | null; fullAt: number | null; seenAt: number; createdAt: number };
/**
 * 对话式上手（迁移 1758000077300-Onboarding，server/onboarding/service.ts）：一人一个工作空间一行。sessionId 为空 = 第一次进来时已经用过 Kumi，不出现上手。
 * state 是 shared/onboarding.ts OnboardingState（JSON）；locale 是建会话时的界面语言（Kumi 每一步的话按它写）。
 * 埋点：firstAnswerAt = 上手里第一个用自己数据算出的答案（所有者）；firstQuestionAt = 第一次在任何会话里提问；finishedAt = 走完或跳过整条线。
 */
export type OnboardingRow = { workspaceId: string; userId: string; sessionId: string | null; track: string; state: string; locale: string; createdAt: number; updatedAt: number; firstAnswerAt: number | null; firstQuestionAt: number | null; finishedAt: number | null };
export type IdempotencyRow = { key: string; workspaceId: string; runId: string | null; sessionId: string | null; createdAt: number };
/** 崩溃中断、外部结果未知的工具调用（限制 A 的 A-2）。announcedRunId：已在哪次新运行
 * 上向前端补发过提示；acknowledgedAt：人已就"要不要再执行一次"做过决定。 */
/** harness / AI 遥测 span（server/engine/telemetry.ts）。attributes 是脱敏后的 JSON。 */
export type SpanRow = { id: string; workspaceId: string; runId: string; parentId: string | null; name: string; attributes: string; startedAt: number; endedAt: number; status: string; error: string | null };
/** 跨实例的运行命令（server/engine/commands.ts）。payload 是 JSON；handledAt 为空表示还没被驱动实例处理。 */
export type RunCommandRow = { id: string; workspaceId: string; runId: string; kind: string; payload: string; createdAt: number; handledAt: number | null; result: string | null };
/** 会话正文入库（server/engine/db-session）：元数据行与提交日志行。 */
export type SessionMetaRow = { sessionId: string; workspaceId: string; createdAt: number; storageVersion: number; updatedAt: number };
export type SessionCommitRow = { sessionId: string; seq: number; workspaceId: string; writes: string; timestamp: number };
/** 会话所有权租约（pi-durable B1，迁移 1758000058000）：epoch 单调递增，提交按 (sessionId, ownerInstance, epoch) 条件更新做 fencing */
export type SessionOwnerRow = { sessionId: string; ownerInstance: string; epoch: number; leaseUntil: number; updatedAt: number };
/** 应用即扩展（spec 2026-10-06 §2.2 / §2.3）：安装记录与应用数据。JSON 列存文本。 */
export type AppInstallRow = {
  id: string;
  workspaceId: string;
  userId: string;
  appRef: string;
  pinned: boolean;
  position: number;
  grantedScopes: string;
  /** 用户在权限管理里主动撤销的权限：不再算作待确认，确认新版本时也不会被重新授予 */
  revokedScopes: string;
  grantedVersion: number;
  agentBindings: string;
  toolAgents: string;
  /** 确认时的「工具 + 出网主机」指纹（审查 I4） */
  toolsDigest: string | null;
  createdAt: number;
  updatedAt: number;
};
/** 应用商店的上架快照（spec 2026-10-06 §7）：平台级，不属于任何工作空间 */
export type StoreListingRow = {
  id: string;
  sourceAppId: string;
  sourceWorkspaceId: string;
  sourceVersion: number;
  name: string;
  description: string;
  manifest: string;
  iconData: string | null;
  bundleSha: string;
  scriptName: string;
  url: string;
  ownerId: string;
  ownerName: string;
  status: string;
  listedBy: string;
  listedAt: number;
  updatedAt: number;
};
export type AppTokenRow = { tokenHash: string; workspaceId: string; userId: string; appRef: string; scopes: string; readOnly: boolean; expiresAt: number; createdAt: number };
/** 会话的引用范围（用户在会话里 @ 的资产，server/engine/references.ts）：name / kind 是加入时的快照（资产被删或无权后仍能显示） */
export type SessionReferenceRow = { sessionId: string; assetId: string; workspaceId: string; kind: string; name: string; addedBy: string; createdAt: number };
export type SessionUiContextRow = { sessionId: string; viewId: string; workspaceId: string; userId: string; viewKind: string; source: string; label: string; content: string; updatedAt: number };
export type McpUiResourceRow = { workspaceId: string; sha: string; mcpId: string; uri: string; html: string; meta: string; createdAt: number };
export type PublishLockRow = { lockKey: string; holder: string; expiresAt: number };
export type InterruptedEffectRow = { id: string; workspaceId: string; sessionId: string; staleRunId: string; toolCallId: string; tool: string; label: string | null; argsHash: string; args: string; createdAt: number; announcedRunId: string | null; acknowledgedAt: number | null };

// 各 EntitySchema 由 buildEntities 内部构造后赋给这些导出，供 store.ts 取 Repository。
export let Users: EntitySchema<UserRow>;
export let AuthSessions: EntitySchema<AuthSessionRow>;
export let Workspaces: EntitySchema<WorkspaceRow>;
export let Memberships: EntitySchema<MembershipRow>;
export let Assets: EntitySchema<AssetRow>;
export let AssetGrants: EntitySchema<AssetGrantRow>;
export let AssetPaths: EntitySchema<AssetPathRow>;
export let AssetLinks: EntitySchema<AssetLinkRow>;
export let Notifications: EntitySchema<NotificationRow>;
export let AssetAgents: EntitySchema<ConfigDetailRow>;
export let AssetSkills: EntitySchema<ConfigDetailRow>;
export let AssetTools: EntitySchema<ConfigDetailRow>;
export let AssetMcps: EntitySchema<ConfigDetailRow>;
export let AssetProviders: EntitySchema<ConfigDetailRow>;
export let AssetMemories: EntitySchema<ConfigDetailRow>;
export let AssetIntegrations: EntitySchema<ConfigDetailRow>;
export let IntegrationCredentials: EntitySchema<IntegrationCredentialRow>;
export let SessionReads: EntitySchema<SessionReadRow>;
export let AssetPages: EntitySchema<PageDetailRow>;
export let AssetFiles: EntitySchema<FileDetailRow>;
export let AssetApps: EntitySchema<AppDetailRow>;
export let AssetMessages: EntitySchema<MessageDetailRow>;
export let AssetTemplates: EntitySchema<TemplateDetailRow>;
export let AppBuilds: EntitySchema<AppBuildRow>;
export let AssetEvalsets: EntitySchema<EvalsetDetailRow>;
export let AssetUiConfigs: EntitySchema<UiConfigDetailRow>;
export let AssetReviews: EntitySchema<ReviewDetailRow>;
export let ReviewReviewers: EntitySchema<ReviewReviewerRow>;
export let ReviewResponses: EntitySchema<ReviewResponseRow>;
export let EvalRuns: EntitySchema<EvalRunRow>;
export let EvalResults: EntitySchema<EvalResultRow>;
export let EvalPolicies: EntitySchema<EvalPolicyRow>;
export let AssetTables: EntitySchema<TableDetailRow>;
export let TableRows: EntitySchema<TableRowRow>;
export let AssetOntologies: EntitySchema<OntologyDetailRow>;
export let OntoVersions: EntitySchema<OntoVersionRow>;
export let OntoObjects: EntitySchema<OntoObjectRow>;
export let OntoLinks: EntitySchema<OntoLinkRow>;
export let OntoExtensions: EntitySchema<OntoExtensionRow>;
export let OntoObjectVersions: EntitySchema<OntoObjectVersionRow>;
export let OntoViolations: EntitySchema<OntoViolationRow>;
export let OntoIdentities: EntitySchema<OntoIdentityRow>;
export let OntoSyncStates: EntitySchema<OntoSyncStateRow>;
export let OntoSyncRuns: EntitySchema<OntoSyncRunRow>;
export let OntoQuarantine: EntitySchema<OntoQuarantineRow>;
export let OntoConsents: EntitySchema<OntoConsentRow>;
export let OntoSuppressions: EntitySchema<OntoSuppressionRow>;
export let BillingSubscriptions: EntitySchema<BillingSubscriptionRow>;
export let CreditBalances: EntitySchema<CreditBalanceRow>;
export let CreditGrants: EntitySchema<CreditGrantRow>;
export let CreditLedger: EntitySchema<CreditLedgerRow>;
export let UsageEvents: EntitySchema<UsageEventRow>;
export let ModelPrices: EntitySchema<ModelPriceRow>;
export let BillingInvoices: EntitySchema<BillingInvoiceRow>;
export let TrialClaims: EntitySchema<TrialClaimRow>;
export let BillingCatalog: EntitySchema<BillingCatalogRow>;
export let ScheduledJobs: EntitySchema<ScheduledJobRow>;
export let OntoOwners: EntitySchema<OntoOwnerRow>;
export let OntoRules: EntitySchema<OntoRuleRow>;
export let OntoRuleStates: EntitySchema<OntoRuleStateRow>;
export let OntoRuleRuns: EntitySchema<OntoRuleRunRow>;
export let Automations: EntitySchema<AutomationRow>;
export let AutomationRuns: EntitySchema<AutomationRunRow>;
export let OntoGaps: EntitySchema<OntoGapRow>;
export let OntoAliases: EntitySchema<OntoAliasRow>;
export let OAuthClients: EntitySchema<OAuthClientRow>;
export let OAuthRequests: EntitySchema<OAuthRequestRow>;
export let OAuthCodes: EntitySchema<OAuthCodeRow>;
export let OAuthGrants: EntitySchema<OAuthGrantRow>;
export let OAuthTokens: EntitySchema<OAuthTokenRow>;
export let McpConfirmations: EntitySchema<McpConfirmationRow>;
export let Sessions: EntitySchema<SessionRow>;
export let Runs: EntitySchema<RunRow>;
export let Messages: EntitySchema<MessageRow>;
export let Events: EntitySchema<EventRow>;
export let Actions: EntitySchema<ActionRow>;
export let ApiKeys: EntitySchema<ApiKeyRow>;
export let OAuthStates: EntitySchema<OAuthStateRow>;
export let Audit: EntitySchema<AuditRow>;
export let AssetVersions: EntitySchema<AssetVersionRow>;
export let BlobHolders: EntitySchema<BlobHolderRow>;
export let Idempotency: EntitySchema<IdempotencyRow>;
export let InterruptedEffects: EntitySchema<InterruptedEffectRow>;
export let Spans: EntitySchema<SpanRow>;
export let RunCommands: EntitySchema<RunCommandRow>;
export let SessionMeta: EntitySchema<SessionMetaRow>;
export let SessionCommits: EntitySchema<SessionCommitRow>;
export let SessionOwners: EntitySchema<SessionOwnerRow>;
export let AppInstalls: EntitySchema<AppInstallRow>;
export let StoreListings: EntitySchema<StoreListingRow>;
export let AppTokens: EntitySchema<AppTokenRow>;
export let SessionReferences: EntitySchema<SessionReferenceRow>;
export let SessionUiContext: EntitySchema<SessionUiContextRow>;
export let McpUiResources: EntitySchema<McpUiResourceRow>;
export let PublishLocks: EntitySchema<PublishLockRow>;
export let Invites: EntitySchema<InviteRow>;
export let EmailVerifications: EntitySchema<EmailVerificationRow>;
export let UserMemories: EntitySchema<UserMemoryRow>;
export let SessionDigests: EntitySchema<SessionDigestRow>;
export let HomeToday: EntitySchema<HomeTodayRow>;
export let DecisionReceipts: EntitySchema<DecisionReceiptRow>;
export let Forms: EntitySchema<FormRow>;
export let RateWindows: EntitySchema<RateWindowRow>;
export let SessionUploads: EntitySchema<SessionUploadRow>;
export let FormVersions: EntitySchema<FormVersionRow>;
export let FormResponses: EntitySchema<FormResponseRow>;
export let FormReports: EntitySchema<FormReportRow>;
export let FormShopifySync: EntitySchema<FormShopifySyncRow>;
export let LandingPages: EntitySchema<LandingPageRow>;
export let LandingPageVersions: EntitySchema<LandingPageVersionRow>;
export let LandingPageStats: EntitySchema<LandingPageStatRow>;
export let LandingPageBlockConfigs: EntitySchema<LandingPageBlockConfigRow>;
export let ModuleMedia: EntitySchema<ModuleMediaRow>;
export let ModuleRevisions: EntitySchema<ModuleRevisionRow>;
export let LpComponents: EntitySchema<LpComponentDetailRow>;
export let LandingPageComponents: EntitySchema<LandingPageComponentRow>;
export let Plans: EntitySchema<PlanRow>;
export let PlanCandidates: EntitySchema<PlanCandidateRow>;
export let AssetDesignSpecs: EntitySchema<DesignSpecDetailRow>;
export let PtengineProfiles: EntitySchema<PtengineProfileRow>;
export let Domains: EntitySchema<DomainRow>;
export let DomainClaims: EntitySchema<DomainClaimRow>;
export let AbTests: EntitySchema<AbTestRow>;
export let OnsiteMessages: EntitySchema<OnsiteMessageRow>;
export let LearnItems: EntitySchema<LearnItemRow>;
export let Suggestions: EntitySchema<SuggestionRow>;
export let SuggestionHits: EntitySchema<SuggestionHitRow>;
export let Onboarding: EntitySchema<OnboardingRow>;
export let IntegrationUsage: EntitySchema<IntegrationUsageRow>;
export let QualityDaily: EntitySchema<QualityDailyRow>;
export let McpHealth: EntitySchema<McpHealthRow>;
export let SkillEnvValues: EntitySchema<SkillEnvValueRow>;
export let SkillEnvConsents: EntitySchema<SkillEnvConsentRow>;
export let SystemMeta: EntitySchema<SystemMetaRow>;

/**
 * 一份实体定义，两种方言共用。dialect 参数只用来区分自增主键与金额列的底层类型，
 * 不是为每种方言建一套 schema。
 */
export function buildEntities(dialect: DbConfig["type"]): EntitySchema<any>[] {
  // 键列（主键/唯一/外键/索引）。
  const key = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: String, length: 255, ...o }) as EntitySchemaColumnOptions;
  const text = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "text", ...o }) as EntitySchemaColumnOptions;
  // 毫秒时间戳保持整数，不转 Date：存量数据与 shared/types.ts 都是 number。
  // bigint 在 TypeORM 里运行时读回是 string，挂 transformer 转回 number（见上方注释）。
  const ms = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "bigint", transformer: bigintToNumber, ...o }) as EntitySchemaColumnOptions;
  const int = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: "int", ...o }) as EntitySchemaColumnOptions;
  const bool = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: Boolean, ...o }) as EntitySchemaColumnOptions;
  // messages.seq / audit.seq / events.id 是自增主键，语义上同样是 bigint（同样需要
  // transformer 把读回的字符串转回 number）。但 sqlite 的 AUTOINCREMENT 要求声明类型
  // 逐字是 INTEGER（仅有 INTEGER 亲和性不够，SQLite 会拒绝 "bigint PRIMARY KEY
  // AUTOINCREMENT"），所以底层 SQL 类型按方言区分：sqlite 用 integer，postgres
  // 用 bigint（bigserial）。这不是又建了
  // 一套 schema——列名、可空性、transformer 两种方言完全一致，唯一差异是这一个类型字符串。
  const seqType = dialect === "better-sqlite3" ? "integer" : "bigint";
  // 金额：sqlite REAL / pg DOUBLE PRECISION（与 1758000004000-RunCost 一致）
  const moneyType = dialect === "postgres" ? "double precision" : "real";
  const money = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: moneyType, default: 0, ...o }) as EntitySchemaColumnOptions;
  const seqPk = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions =>
    ({ type: seqType, primary: true, generated: "increment", transformer: bigintToNumber, ...o }) as EntitySchemaColumnOptions;

  Users = new EntitySchema<UserRow>({
    name: "users",
    columns: {
      id: key({ primary: true }),
      email: key({ unique: true, nullable: false }),
      name: text({ nullable: false }),
      password: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      // 界面语言（zh / en / ja），空 = 跟随浏览器
      locale: key({ nullable: true, length: 16 }),
      // 外观（system / light / dark），空 = 按本机 / 系统（docs/superpowers/specs/2026-10-26-dk-design.md）
      theme: key({ nullable: true, length: 16 }),
      // 邮箱验证时间（迁移 1758000050000-Billing）：平台管理员按邮箱识别时只认已验证的
      emailVerifiedAt: ms({ nullable: true }),
    },
  });

  AuthSessions = new EntitySchema<AuthSessionRow>({
    name: "auth_sessions",
    columns: {
      token: key({ primary: true }),
      userId: key({ nullable: false }),
      expiresAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_auth_sessions_user", columns: ["userId"] },
      { name: "idx_auth_sessions_expires", columns: ["expiresAt"] },
    ],
  });

  Workspaces = new EntitySchema<WorkspaceRow>({
    name: "workspaces",
    columns: {
      id: key({ primary: true }),
      name: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      settings: text({ nullable: false, default: "{}" }),
    },
  });

  Memberships = new EntitySchema<MembershipRow>({
    name: "memberships",
    columns: {
      workspaceId: key({ primary: true }),
      userId: key({ primary: true }),
      role: key({ nullable: false }),
      ruleMail: int({ nullable: false, default: 1 }),
      memoryOn: int({ nullable: false, default: 1 }),
      chatRefOn: int({ nullable: false, default: 1 }),
    },
  });

  Assets = new EntitySchema<AssetRow>({
    name: "assets",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 32 }),
      locatorId: key({ nullable: true, length: 64 }),
      parentId: key({ nullable: true, length: 64 }),
      name: text({ nullable: false }),
      description: text({ nullable: false }),
      ownerId: key({ nullable: false, length: 64 }),
      visibility: key({ nullable: false, length: 16 }),
      summary: text({ nullable: false }),
      size: ms({ nullable: false, default: 0 }),
      hasSecret: bool({ nullable: false, default: false }),
      version: int({ nullable: false, default: 0 }),
      createdBy: key({ nullable: false, length: 64 }),
      updatedBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      deletedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_assets_workspace_kind", columns: ["workspaceId", "kind", "deletedAt"] },
      { name: "idx_assets_parent", columns: ["workspaceId", "parentId"] },
      { name: "idx_assets_locator", columns: ["locatorId"] },
      { name: "idx_assets_owner", columns: ["workspaceId", "ownerId"] },
      // 资产库翻页：按空间、回收站状态、目录过滤，按更新时间倒序
      { name: "idx_assets_browse", columns: ["workspaceId", "deletedAt", "parentId", "updatedAt"] },
    ],
  });
  AssetGrants = new EntitySchema<AssetGrantRow>({
    name: "asset_grants",
    columns: {
      assetId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      permission: key({ nullable: false, length: 16 }),
      grantedBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_asset_grants_user", columns: ["userId"] }],
  });
  AssetPaths = new EntitySchema<AssetPathRow>({
    name: "asset_paths",
    columns: {
      ancestorId: key({ primary: true, length: 64 }),
      assetId: key({ primary: true, length: 64 }),
      depth: int({ nullable: false }),
    },
    indices: [{ name: "idx_asset_paths_asset", columns: ["assetId"] }],
  });
  AssetLinks = new EntitySchema<AssetLinkRow>({
    name: "asset_links",
    columns: {
      id: key({ primary: true, length: 64 }),
      tokenHash: key({ nullable: false, length: 64 }),
      // 令牌本身加密存放（主密钥），管理者可以再次复制链接；查找只用哈希
      secret: text({ nullable: false }),
      assetId: key({ nullable: false, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      audience: key({ nullable: false, length: 16 }),
      createdBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: true }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "uq_asset_links_token", columns: ["tokenHash"], unique: true },
      { name: "idx_asset_links_asset", columns: ["assetId"] },
    ],
  });
  Notifications = new EntitySchema<NotificationRow>({
    name: "notifications",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 32 }),
      actorId: key({ nullable: false, length: 64 }),
      assetId: key({ nullable: true, length: 64 }),
      data: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      readAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_notifications_user", columns: ["userId", "workspaceId", "createdAt"] },
      { name: "idx_notifications_unread", columns: ["userId", "workspaceId", "readAt"] },
    ],
  });
  const configDetail = (name: string) =>
    new EntitySchema<ConfigDetailRow>({
      name,
      columns: { id: key({ primary: true, length: 64 }), config: text({ nullable: false }), secret: text({ nullable: true }) },
    });
  AssetAgents = configDetail("asset_agents");
  AssetSkills = configDetail("asset_skills");
  AssetTools = configDetail("asset_tools");
  AssetMcps = configDetail("asset_mcps");
  AssetProviders = configDetail("asset_providers");
  AssetMemories = configDetail("asset_memories");
  AssetIntegrations = configDetail("asset_integrations");
  IntegrationCredentials = new EntitySchema<IntegrationCredentialRow>({
    name: "integration_credentials",
    columns: {
      integrationId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      secret: text({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_integration_credentials_ws", columns: ["workspaceId"] }],
  });
  SessionReads = new EntitySchema<SessionReadRow>({
    name: "session_reads",
    columns: {
      userId: key({ primary: true, length: 64 }),
      sessionId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      readAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_session_reads_ws", columns: ["workspaceId", "userId"] }],
  });
  AssetPages = new EntitySchema<PageDetailRow>({
    name: "asset_pages",
    columns: {
      id: key({ primary: true, length: 64 }),
      contentSha: key({ length: 64, default: "" }),
      contentSize: int({ nullable: false, default: 0 }),
      searchText: text({ nullable: false, default: "" }),
      agentId: key({ nullable: false, length: 64 }),
      sessionId: key({ nullable: false, length: 64 }),
    },
  });
  AssetFiles = new EntitySchema<FileDetailRow>({
    name: "asset_files",
    columns: {
      id: key({ primary: true, length: 64 }),
      fileName: text({ nullable: false }),
      mimeType: key({ nullable: false, length: 200 }),
      size: ms({ nullable: false }),
      sha: key({ nullable: false, length: 64 }),
      entries: text({ nullable: true }),
      agentId: key({ nullable: false, length: 64 }),
      sessionId: key({ nullable: false, length: 64 }),
      image: text({ nullable: true }),
      font: text({ nullable: true }),
    },
    indices: [{ name: "idx_asset_files_sha", columns: ["sha"] }],
  });
  AssetApps = new EntitySchema<AppDetailRow>({
    name: "asset_apps",
    columns: { id: key({ primary: true, length: 64 }), nameKey: key({ nullable: false, length: 200 }), scriptName: key({ nullable: false, length: 128 }), data: text({ nullable: false }) },
    indices: [{ name: "idx_asset_apps_name", columns: ["nameKey"] }, { name: "idx_asset_apps_script", columns: ["scriptName"] }],
  });
  AssetMessages = new EntitySchema<MessageDetailRow>({
    name: "asset_messages",
    columns: { id: key({ primary: true, length: 64 }), content: text({ nullable: false }), sessionId: key({ nullable: false, length: 64 }), entryId: key({ nullable: false, length: 64 }), agentId: key({ nullable: false, length: 64 }), card: text({ nullable: true }) },
  });
  AssetTemplates = new EntitySchema<TemplateDetailRow>({
    name: "asset_templates",
    columns: {
      id: key({ primary: true, length: 64 }),
      prompt: text({ nullable: false }),
      sourceSha: key({ nullable: false, length: 64 }),
      sourceAppId: key({ nullable: false, length: 64 }),
      sourceVersion: int({ nullable: false, default: 0 }),
      iconData: text({ nullable: false }),
    },
  });
  AssetEvalsets = new EntitySchema<EvalsetDetailRow>({
    name: "asset_evalsets",
    columns: { id: key({ primary: true, length: 64 }), cases: text({ nullable: false }) },
  });
  // 界面配置（迁移 1758000076600）
  AssetUiConfigs = new EntitySchema<UiConfigDetailRow>({
    name: "asset_ui_configs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      scope: key({ nullable: false, length: 16 }),
      userId: key({ nullable: false, length: 64 }),
      content: text({ nullable: false }),
      noticeAck: text({ nullable: true }),
    },
  });
  // 评审单（迁移 1758000030000）
  AssetReviews = new EntitySchema<ReviewDetailRow>({
    name: "asset_reviews",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      sessionId: key({ nullable: false, length: 64 }),
      stepId: key({ nullable: false, length: 128 }),
      agentId: key({ nullable: false, length: 64 }),
      snapshot: text({ nullable: false }),
      items: text({ nullable: false }),
      instructions: text({ nullable: false }),
      status: key({ nullable: false, length: 16, default: "open" }),
      dueAt: ms({ nullable: false }),
      continueOnClose: bool({ nullable: false, default: false }),
      closedAt: ms({ nullable: true }),
      closedBy: key({ nullable: true, length: 64 }),
      summary: text({ nullable: true }),
      deliveredAt: ms({ nullable: true }),
      createdBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_asset_reviews_session", columns: ["sessionId"] },
      { name: "idx_asset_reviews_due", columns: ["status", "dueAt"] },
    ],
  });
  ReviewReviewers = new EntitySchema<ReviewReviewerRow>({
    name: "review_reviewers",
    columns: {
      reviewId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      required: bool({ nullable: false, default: false }),
      respondedAt: ms({ nullable: true }),
      reviewerKind: key({ nullable: false, length: 16, default: "member" }),
    },
    indices: [{ name: "idx_review_reviewers_user", columns: ["userId", "reviewId"] }],
  });
  ReviewResponses = new EntitySchema<ReviewResponseRow>({
    name: "review_responses",
    columns: {
      reviewId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      itemId: key({ primary: true, length: 64 }),
      verdict: key({ nullable: false, length: 16 }),
      score: int({ nullable: true }),
      comment: text({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
  });
  EvalRuns = new EntitySchema<EvalRunRow>({
    name: "eval_runs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 16 }),
      agentId: key({ nullable: false, length: 64 }),
      setId: key({ nullable: true, length: 64 }),
      day: key({ nullable: true, length: 10 }),
      config: text({ nullable: false }),
      status: key({ nullable: false, length: 16 }),
      total: int({ nullable: false, default: 0 }),
      done: int({ nullable: false, default: 0 }),
      passed: int({ nullable: false, default: 0 }),
      failed: int({ nullable: false, default: 0 }),
      summary: text({ nullable: false }),
      createdBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      finishedAt: ms({ nullable: true }),
      error: text({ nullable: true }),
      /** 评估对象是 Kumi 时的配置版本（settings.assistant.version） */
      targetVersion: int({ nullable: true }),
    },
    indices: [
      { name: "idx_eval_runs_agent", columns: ["workspaceId", "agentId", "createdAt"] },
      { name: "idx_eval_runs_ws_created", columns: ["workspaceId", "createdAt"] },
      { name: "uq_eval_runs_auto_day", columns: ["agentId", "day"], unique: true },
    ],
  });
  EvalResults = new EntitySchema<EvalResultRow>({
    name: "eval_results",
    columns: {
      id: key({ primary: true, length: 64 }),
      evalRunId: key({ nullable: false, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      agentId: key({ nullable: false, length: 64 }),
      caseId: key({ nullable: true, length: 64 }),
      sourceRunId: key({ nullable: true, length: 64 }),
      sessionId: key({ nullable: true, length: 64 }),
      input: text({ nullable: false }),
      actualOutput: text({ nullable: false }),
      expectedOutput: text({ nullable: false }),
      data: text({ nullable: false }),
      scores: text({ nullable: false }),
      passed: bool({ nullable: true }),
      status: key({ nullable: false, length: 16 }),
      error: text({ nullable: true }),
      attempts: int({ nullable: false, default: 0 }),
      heartbeatAt: ms({ nullable: true }),
      instanceId: key({ nullable: true, length: 128 }),
      uiStats: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      finishedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_eval_results_run", columns: ["evalRunId", "createdAt"] },
      { name: "idx_eval_results_queue", columns: ["status", "heartbeatAt"] },
      { name: "idx_eval_results_agent", columns: ["workspaceId", "agentId", "createdAt"] },
      { name: "idx_eval_results_source", columns: ["sourceRunId"] },
    ],
  });
  EvalPolicies = new EntitySchema<EvalPolicyRow>({
    name: "eval_policies",
    columns: {
      agentId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      enabled: bool({ nullable: false, default: false }),
      samplePercent: int({ nullable: false, default: 20 }),
      metrics: text({ nullable: false }),
      judge: text({ nullable: false }),
      updatedBy: key({ nullable: false, length: 64 }),
      updatedAt: ms({ nullable: false }),
      defaultSetId: key({ nullable: true, length: 64 }),
    },
  });
  AppBuilds = new EntitySchema<AppBuildRow>({
    name: "app_builds",
    columns: {
      sessionId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      title: text({ nullable: false }),
      mode: key({ nullable: false, length: 16 }),
      appId: key({ nullable: true, length: 64 }),
      publishedAt: ms({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_app_builds_user", columns: ["workspaceId", "userId", "updatedAt"] }],
  });
  AssetTables = new EntitySchema<TableDetailRow>({
    name: "asset_tables",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      appRef: key({ nullable: false, length: 128 }),
      scope: key({ nullable: false, length: 16 }),
      userId: key({ nullable: false, length: 64 }),
      name: key({ nullable: false, length: 64, default: "" }),
      schema: text({ nullable: true }),
      schemaHash: key({ nullable: false, length: 64, default: "" }),
    },
    indices: [{ name: "uq_asset_tables_name", columns: ["workspaceId", "appRef", "name", "userId"], unique: true }],
  });
  TableRows = new EntitySchema<TableRowRow>({
    name: "table_rows",
    columns: {
      tableId: key({ primary: true, length: 64 }),
      key: key({ primary: true, length: 200 }),
      value: text({ nullable: false }),
      size: int({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      createdAt: ms({ nullable: false, default: 0 }),
      createdBy: key({ nullable: false, length: 64, default: "" }),
      updatedBy: key({ nullable: false, length: 64, default: "" }),
      t1: key({ nullable: true, length: 255 }),
      t2: key({ nullable: true, length: 255 }),
      t3: key({ nullable: true, length: 255 }),
      t4: key({ nullable: true, length: 255 }),
      n1: { type: moneyType, nullable: true } as EntitySchemaColumnOptions,
      n2: { type: moneyType, nullable: true } as EntitySchemaColumnOptions,
      n3: { type: moneyType, nullable: true } as EntitySchemaColumnOptions,
      n4: { type: moneyType, nullable: true } as EntitySchemaColumnOptions,
      u1: key({ nullable: true, length: 255 }),
      u2: key({ nullable: true, length: 255 }),
    },
    indices: [
      ...["t1", "t2", "t3", "t4", "n1", "n2", "n3", "n4"].map((s) => ({ name: `idx_table_rows_${s}`, columns: ["tableId", s] })),
      { name: "idx_table_rows_created", columns: ["tableId", "createdAt"] },
      { name: "uq_table_rows_u1", columns: ["tableId", "u1"], unique: true },
      { name: "uq_table_rows_u2", columns: ["tableId", "u2"], unique: true },
    ],
  });

  // 本体（迁移 1758000039000-Ontology）。key / 文本槽 / 唯一槽 / 身份值在迁移里是二进制排序（pg COLLATE "C"）
  const dbl = (o: Partial<EntitySchemaColumnOptions> = {}): EntitySchemaColumnOptions => ({ type: moneyType, nullable: true, ...o }) as EntitySchemaColumnOptions;
  const slot = () => key({ nullable: true, length: 255 });
  AssetOntologies = new EntitySchema<OntologyDetailRow>({
    name: "asset_ontologies",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      layer: key({ nullable: false, length: 16 }),
      slug: key({ nullable: false, length: 40 }),
      coreMarker: int({ nullable: true }),
      draftSha: key({ length: 64, default: "" }),
      draftSize: int({ nullable: false, default: 0 }),
      publishedSha: key({ length: 64, nullable: true }),
      publishedSize: int({ nullable: true }),
      v: int({ nullable: false, default: 0 }),
      draftHash: key({ nullable: false, length: 32 }),
      publishedHash: key({ nullable: true, length: 32 }),
      settings: text({ nullable: false }),
      publishedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "uq_asset_ontologies_slug", columns: ["workspaceId", "slug"], unique: true },
      { name: "uq_asset_ontologies_core", columns: ["workspaceId", "coreMarker"], unique: true },
    ],
  });
  OntoVersions = new EntitySchema<OntoVersionRow>({
    name: "onto_versions",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      v: int({ nullable: false }),
      definitionSha: key({ length: 64, default: "" }),
      definitionSize: int({ nullable: false, default: 0 }),
      definitionHash: key({ nullable: false, length: 32 }),
      changes: text({ nullable: false }),
      metricVersions: text({ nullable: false }),
      kind: key({ nullable: false, length: 16 }),
      publishedBy: key({ nullable: false, length: 64 }),
      publishedAt: ms({ nullable: false }),
      labels: text({ nullable: true }),
    },
    indices: [{ name: "uq_onto_versions_v", columns: ["workspaceId", "ontologyId", "v"], unique: true }],
  });
  const OBJECT_SLOTS = ["t1", "t2", "t3", "t4", "t5", "t6", "n1", "n2", "n3", "n4", "d1", "d2"];
  OntoObjects = new EntitySchema<OntoObjectRow>({
    name: "onto_objects",
    columns: {
      id: key({ primary: true, length: 24 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      type: key({ nullable: false, length: 80 }),
      key: key({ nullable: false, length: 255 }),
      value: text({ nullable: false }),
      sealed: text({ nullable: true }),
      valueHash: key({ nullable: false, length: 64 }),
      origin: key({ nullable: false, length: 16 }),
      sources: text({ nullable: false }),
      version: int({ nullable: false, default: 1 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      sourceUpdatedAt: ms({ nullable: true }),
      syncedAt: ms({ nullable: true }),
      createdBy: key({ nullable: false, length: 64 }),
      updatedBy: key({ nullable: false, length: 64 }),
      deletedAt: ms({ nullable: true }),
      deletedReason: key({ nullable: true, length: 40 }),
      expiresAt: ms({ nullable: true }),
      t1: slot(),
      t2: slot(),
      t3: slot(),
      t4: slot(),
      t5: slot(),
      t6: slot(),
      n1: dbl(),
      n2: dbl(),
      n3: dbl(),
      n4: dbl(),
      d1: ms({ nullable: true }),
      d2: ms({ nullable: true }),
      u1: slot(),
      u2: slot(),
    },
    indices: [
      { name: "uq_onto_objects_key", columns: ["workspaceId", "type", "key"], unique: true },
      ...OBJECT_SLOTS.map((s) => ({ name: `idx_onto_objects_${s}`, columns: ["workspaceId", "type", s] })),
      { name: "idx_onto_objects_updated", columns: ["workspaceId", "type", "updatedAt"] },
      { name: "uq_onto_objects_u1", columns: ["workspaceId", "type", "u1"], unique: true },
      { name: "uq_onto_objects_u2", columns: ["workspaceId", "type", "u2"], unique: true },
      { name: "idx_onto_objects_expires", columns: ["workspaceId", "expiresAt"] },
      { name: "idx_onto_objects_ontology", columns: ["workspaceId", "ontologyId"] },
    ],
  });
  OntoLinks = new EntitySchema<OntoLinkRow>({
    name: "onto_links",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      link: key({ nullable: false, length: 120 }),
      fromId: key({ nullable: false, length: 24 }),
      toId: key({ nullable: false, length: 24 }),
      basis: key({ nullable: false, length: 16 }),
      evidence: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      createdBy: key({ nullable: false, length: 64 }),
      deletedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "uq_onto_links_pair", columns: ["workspaceId", "link", "fromId", "toId"], unique: true },
      { name: "idx_onto_links_to", columns: ["workspaceId", "link", "toId"] },
    ],
  });
  OntoExtensions = new EntitySchema<OntoExtensionRow>({
    name: "onto_extensions",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      objectId: key({ nullable: false, length: 24 }),
      value: text({ nullable: false }),
      version: int({ nullable: false, default: 1 }),
      updatedAt: ms({ nullable: false }),
      updatedBy: key({ nullable: false, length: 64 }),
      t1: slot(),
      t2: slot(),
      t3: slot(),
      n1: dbl(),
      n2: dbl(),
    },
    indices: [
      { name: "uq_onto_extensions_object", columns: ["workspaceId", "ontologyId", "objectId"], unique: true },
      ...["t1", "t2", "t3", "n1", "n2"].map((s) => ({ name: `idx_onto_extensions_${s}`, columns: ["workspaceId", "ontologyId", s] })),
    ],
  });
  OntoObjectVersions = new EntitySchema<OntoObjectVersionRow>({
    name: "onto_object_versions",
    columns: {
      id: seqPk(),
      workspaceId: key({ nullable: false, length: 64 }),
      objectId: key({ nullable: false, length: 24 }),
      version: int({ nullable: false }),
      diff: text({ nullable: false }),
      origin: key({ nullable: false, length: 16 }),
      by: key({ nullable: false, length: 64 }),
      at: ms({ nullable: false }),
    },
    indices: [{ name: "idx_onto_object_versions_object", columns: ["workspaceId", "objectId", "version"] }],
  });
  OntoViolations = new EntitySchema<OntoViolationRow>({
    name: "onto_violations",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      constraintName: key({ nullable: false, length: 120 }),
      objectId: key({ nullable: false, length: 24 }),
      detail: text({ nullable: false }),
      firstSeenAt: ms({ nullable: false }),
      resolvedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_onto_violations_constraint", columns: ["workspaceId", "constraintName", "resolvedAt"] },
      { name: "idx_onto_violations_object", columns: ["workspaceId", "objectId"] },
    ],
  });
  OntoIdentities = new EntitySchema<OntoIdentityRow>({
    name: "onto_identities",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      type: key({ nullable: false, length: 80 }),
      namespace: key({ nullable: false, length: 80 }),
      value: key({ nullable: false, length: 255 }),
      objectId: key({ nullable: false, length: 24 }),
      rule: key({ nullable: false, length: 120 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_onto_identities_value", columns: ["workspaceId", "type", "namespace", "value"], unique: true },
      { name: "idx_onto_identities_object", columns: ["workspaceId", "objectId"] },
    ],
  });
  OntoSyncStates = new EntitySchema<OntoSyncStateRow>({
    name: "onto_sync_states",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      source: key({ nullable: false, length: 120 }),
      cursor: text({ nullable: true }),
      status: key({ nullable: false, length: 16 }),
      syncUserId: key({ nullable: true, length: 64 }),
      failures: int({ nullable: false, default: 0 }),
      lastRunAt: ms({ nullable: true }),
      nextRunAt: ms({ nullable: true }),
      pausedAt: ms({ nullable: true }),
      lastError: text({ nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "uq_onto_sync_states_source", columns: ["workspaceId", "ontologyId", "source"], unique: true }],
  });
  OntoSyncRuns = new EntitySchema<OntoSyncRunRow>({
    name: "onto_sync_runs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      source: key({ nullable: false, length: 120 }),
      status: key({ nullable: false, length: 16 }),
      counts: text({ nullable: false }),
      calls: int({ nullable: false, default: 0 }),
      cursorBefore: text({ nullable: true }),
      cursorAfter: text({ nullable: true }),
      error: text({ nullable: true }),
      startedAt: ms({ nullable: false }),
      finishedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_onto_sync_runs_source", columns: ["workspaceId", "source", "startedAt"] }],
  });
  OntoQuarantine = new EntitySchema<OntoQuarantineRow>({
    name: "onto_quarantine",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      source: key({ nullable: false, length: 120 }),
      externalId: key({ nullable: true, length: 255 }),
      fragment: text({ nullable: false }),
      reason: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_onto_quarantine_source", columns: ["workspaceId", "source", "createdAt"] }],
  });
  OntoConsents = new EntitySchema<OntoConsentRow>({
    name: "onto_consents",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      version: int({ nullable: false }),
      scope: text({ nullable: false }),
      text: text({ nullable: false }),
      signedBy: key({ nullable: false, length: 64 }),
      signedAt: ms({ nullable: false }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [{ name: "uq_onto_consents_version", columns: ["workspaceId", "version"], unique: true }],
  });
  OntoSuppressions = new EntitySchema<OntoSuppressionRow>({
    name: "onto_suppressions",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      namespace: key({ nullable: false, length: 80 }),
      value: key({ nullable: false, length: 255 }),
      createdAt: ms({ nullable: false }),
      createdBy: key({ nullable: false, length: 64 }),
    },
    indices: [{ name: "uq_onto_suppressions_value", columns: ["workspaceId", "namespace", "value"], unique: true }],
  });

  // 本体 P1（迁移 1758000040000-OntologyP1）。when / check / key 是保留字：实体照写列名，TypeORM 生成的 SQL 自带转义
  ScheduledJobs = new EntitySchema<ScheduledJobRow>({
    name: "scheduled_jobs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 32 }),
      key: key({ nullable: false, length: 120 }),
      nextRunAt: ms({ nullable: false }),
      status: key({ nullable: false, length: 16 }),
      instanceId: key({ nullable: true, length: 64 }),
      heartbeatAt: ms({ nullable: true }),
      attempts: int({ nullable: false, default: 0 }),
      lastRunAt: ms({ nullable: true }),
      lastError: text({ nullable: true }),
      payload: text({ nullable: false }),
    },
    indices: [
      { name: "uq_scheduled_jobs_key", columns: ["workspaceId", "kind", "key"], unique: true },
      { name: "idx_scheduled_jobs_claim", columns: ["status", "nextRunAt"] },
    ],
  });
  OntoOwners = new EntitySchema<OntoOwnerRow>({
    name: "onto_owners",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      objectId: key({ nullable: false, length: 24 }),
      userId: key({ nullable: false, length: 64 }),
      by: key({ nullable: false, length: 64 }),
      at: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_onto_owners_object", columns: ["workspaceId", "objectId"], unique: true },
      { name: "idx_onto_owners_user", columns: ["workspaceId", "userId"] },
    ],
  });
  OntoRules = new EntitySchema<OntoRuleRow>({
    name: "onto_rules",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      createdBy: key({ nullable: false, length: 64 }),
      title: key({ nullable: false, length: 200 }),
      when: text({ nullable: false }),
      check: key({ nullable: false, length: 32 }),
      then: text({ nullable: false }),
      limits: text({ nullable: false }),
      status: key({ nullable: false, length: 16 }),
      snoozedUntil: ms({ nullable: true }),
      expiresAt: ms({ nullable: true }),
      pausedReason: text({ nullable: true }),
      failures: int({ nullable: false, default: 0 }),
      followers: text({ nullable: false }),
      muted: text({ nullable: false }),
      snoozes: text({ nullable: false }),
      nextCheckAt: ms({ nullable: false }),
      lastCheckAt: ms({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_onto_rules_status", columns: ["workspaceId", "ontologyId", "status"] },
      { name: "idx_onto_rules_creator", columns: ["workspaceId", "createdBy"] },
      { name: "idx_onto_rules_next", columns: ["workspaceId", "nextCheckAt"] },
    ],
  });
  OntoRuleStates = new EntitySchema<OntoRuleStateRow>({
    name: "onto_rule_states",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ruleId: key({ nullable: false, length: 64 }),
      objectId: key({ nullable: false, length: 64 }),
      inSince: ms({ nullable: true }),
      leftAt: ms({ nullable: true }),
      lastFiredAt: ms({ nullable: true }),
    },
    indices: [{ name: "uq_onto_rule_states_object", columns: ["workspaceId", "ruleId", "objectId"], unique: true }],
  });
  OntoRuleRuns = new EntitySchema<OntoRuleRunRow>({
    name: "onto_rule_runs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ruleId: key({ nullable: false, length: 64 }),
      at: ms({ nullable: false }),
      status: key({ nullable: false, length: 16 }),
      hits: int({ nullable: false, default: 0 }),
      fired: text({ nullable: false }),
      actions: text({ nullable: false }),
      sessionId: key({ nullable: true, length: 64 }),
      reviewIds: text({ nullable: true }),
      error: text({ nullable: true }),
      cost: money({ nullable: true, default: undefined }),
    },
    indices: [{ name: "idx_onto_rule_runs_rule", columns: ["workspaceId", "ruleId", "at"] }],
  });
  // 按时间的自动化（迁移 1758000060000-Automations）
  Automations = new EntitySchema<AutomationRow>({
    name: "automations",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      createdBy: key({ nullable: false, length: 64 }),
      instruction: text({ nullable: false }),
      schedule: text({ nullable: false }),
      timezone: key({ nullable: false, length: 64 }),
      recipients: text({ nullable: false }),
      saveToLibrary: int({ nullable: false, default: 0 }),
      writes: int({ nullable: false, default: 0 }),
      status: key({ nullable: false, length: 16 }),
      pausedReason: text({ nullable: true }),
      failures: int({ nullable: false, default: 0 }),
      startsAt: ms({ nullable: true }),
      endsAt: ms({ nullable: true }),
      nextRunAt: ms({ nullable: true }),
      lastRunAt: ms({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_automations_ws", columns: ["workspaceId", "createdBy"] }],
  });
  AutomationRuns = new EntitySchema<AutomationRunRow>({
    name: "automation_runs",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      automationId: key({ nullable: false, length: 64 }),
      slotAt: ms({ nullable: false }),
      manual: int({ nullable: false, default: 0 }),
      status: key({ nullable: false, length: 16 }),
      startedAt: ms({ nullable: true }),
      finishedAt: ms({ nullable: true }),
      sessionId: key({ nullable: true, length: 64 }),
      runId: key({ nullable: true, length: 64 }),
      summary: text({ nullable: true }),
      recipients: text({ nullable: true }),
      assetId: key({ nullable: true, length: 64 }),
      note: text({ nullable: true }),
      missed: int({ nullable: false, default: 0 }),
      cost: money({ nullable: true, default: undefined }),
      createdAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_automation_runs_slot", columns: ["automationId", "slotAt"], unique: true },
      { name: "idx_automation_runs_list", columns: ["workspaceId", "automationId", "slotAt"] },
      { name: "idx_automation_runs_run", columns: ["workspaceId", "runId"] },
    ],
  });
  OntoGaps = new EntitySchema<OntoGapRow>({
    name: "onto_gaps",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 24 }),
      key: key({ nullable: false, length: 255 }),
      term: key({ nullable: false, length: 255 }),
      count: int({ nullable: false, default: 0 }),
      users: text({ nullable: false }),
      detail: text({ nullable: false }),
      status: key({ nullable: false, length: 16 }),
      firstSeenAt: ms({ nullable: false }),
      lastSeenAt: ms({ nullable: false }),
      processedAt: ms({ nullable: true }),
      proposal: text({ nullable: true }),
      changeIds: text({ nullable: true }),
    },
    indices: [
      { name: "uq_onto_gaps_key", columns: ["workspaceId", "ontologyId", "kind", "key"], unique: true },
      { name: "idx_onto_gaps_status", columns: ["workspaceId", "ontologyId", "status", "lastSeenAt"] },
    ],
  });
  OntoAliases = new EntitySchema<OntoAliasRow>({
    name: "onto_aliases",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      ontologyId: key({ nullable: false, length: 64 }),
      objectId: key({ nullable: false, length: 24 }),
      type: key({ nullable: false, length: 80 }),
      alias: key({ nullable: false, length: 120 }),
      aliasNorm: key({ nullable: false, length: 120 }),
      source: key({ nullable: false, length: 16 }),
      gapId: key({ nullable: true, length: 64 }),
      by: key({ nullable: false, length: 64 }),
      at: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_onto_aliases_norm", columns: ["workspaceId", "ontologyId", "aliasNorm"], unique: true },
      { name: "idx_onto_aliases_object", columns: ["workspaceId", "objectId"] },
    ],
  });

  // Kumi 作为 MCP 服务端（迁移 1758000070000-McpServer）：列定义与迁移必须一致，改列时两处同改
  OAuthClients = new EntitySchema<OAuthClientRow>({
    name: "oauth_clients",
    columns: {
      id: key({ primary: true, length: 64 }),
      kind: key({ nullable: false, length: 8 }),
      clientUrl: text({ nullable: true }),
      name: text({ nullable: false }),
      redirectUris: text({ nullable: false }),
      applicationType: key({ nullable: false, length: 8 }),
      metadata: text({ nullable: false }),
      registrationIp: key({ nullable: true, length: 64 }),
      createdAt: ms({ nullable: false }),
      fetchedAt: ms({ nullable: true }),
      expiresAt: ms({ nullable: true }),
      lastUsedAt: ms({ nullable: true }),
    },
  });
  OAuthRequests = new EntitySchema<OAuthRequestRow>({
    name: "oauth_requests",
    columns: {
      id: key({ primary: true, length: 64 }),
      clientId: key({ nullable: false, length: 64 }),
      redirectUri: text({ nullable: false }),
      state: text({ nullable: true }),
      codeChallenge: key({ nullable: false, length: 128 }),
      scope: text({ nullable: false }),
      resource: text({ nullable: false }),
      browserHash: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      usedAt: ms({ nullable: true }),
      userId: key({ nullable: true, length: 64 }),
    },
    indices: [{ name: "idx_oauth_requests_expires", columns: ["expiresAt"] }],
  });
  OAuthCodes = new EntitySchema<OAuthCodeRow>({
    name: "oauth_codes",
    columns: {
      hash: key({ primary: true, length: 64 }),
      grantId: key({ nullable: false, length: 64 }),
      clientId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      redirectUri: text({ nullable: false }),
      codeChallenge: key({ nullable: false, length: 128 }),
      scope: text({ nullable: false }),
      resource: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      usedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_oauth_codes_expires", columns: ["expiresAt"] }],
  });
  OAuthGrants = new EntitySchema<OAuthGrantRow>({
    name: "oauth_grants",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      clientId: key({ nullable: false, length: 64 }),
      clientName: text({ nullable: false }),
      scopes: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      lastUsedAt: ms({ nullable: true }),
      revokedAt: ms({ nullable: true }),
      revokedBy: key({ nullable: true, length: 16 }),
    },
    indices: [
      { name: "uq_oauth_grants_user_ws_client", columns: ["userId", "workspaceId", "clientId"], unique: true },
      { name: "idx_oauth_grants_ws", columns: ["workspaceId"] },
    ],
  });
  OAuthTokens = new EntitySchema<OAuthTokenRow>({
    name: "oauth_tokens",
    columns: {
      hash: key({ primary: true, length: 64 }),
      grantId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 8 }),
      clientId: key({ nullable: false, length: 64 }),
      resource: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      usedAt: ms({ nullable: true }),
      lastUsedAt: ms({ nullable: true }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_oauth_tokens_grant", columns: ["grantId"] },
      { name: "idx_oauth_tokens_expires", columns: ["expiresAt"] },
    ],
  });
  McpConfirmations = new EntitySchema<McpConfirmationRow>({
    name: "mcp_confirmations",
    columns: {
      actionId: key({ primary: true, length: 64 }),
      grantId: key({ nullable: false, length: 64 }),
      tokenHash: key({ nullable: false, length: 64 }),
      argsHash: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      usedAt: ms({ nullable: true }),
    },
  });

  Sessions = new EntitySchema<SessionRow>({
    name: "sessions",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      agentId: key({ nullable: false }),
      name: text({ nullable: false }),
      archived: bool({ nullable: false, default: false }),
      activeRun: key({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      // 以下四列是 harness 迁移引入的派生数据/索引列，语义见
      // docs/superpowers/specs/2026-09-21-harness-migration-design.md §4.1
      storagePath: text({ nullable: true }),
      activeBranch: text({ nullable: true }),
      lastPreview: text({ nullable: true }),
      needsResume: bool({ nullable: false, default: false }),
      // migratedAt 不是派生数据，是权威标记，不要动它的语义
      migratedAt: ms({ nullable: true }),
      /** 由应用发起的会话：res:<应用资产 id>（spec 2026-10-06 §4.2 agents.chat） */
      appRef: key({ nullable: true }),
      /** 由应用发起的会话属于哪个用户（续聊只能续自己的） */
      appUserId: key({ nullable: true }),
      /** 会话类型（shared/session-kind.ts）：conversation / debug / eval / app / api，建会话时写入，名称不再作为依据 */
      kind: key({ length: 16, nullable: false, default: "conversation" }),
      /** 发起人（不随资产转移变化；可见性仍以会话资产的权限为准）。迁移前的旧行为空，迁移回填 */
      createdBy: key({ length: 64, nullable: true }),
      /** 会话的确认方式（shared/approval-mode.ts）：ask / sandbox / solo；NULL = 跟随 Agent */
      approvalMode: key({ length: 16, nullable: true }),
      /** 最近一次顶层运行结束的时间：结束在某人的已读点之后 = 对他未读（session_reads） */
      lastFinishedAt: ms({ nullable: true }),
      /** 搭建模式标记（JSON，shared/assistant.ts parseSessionBuild）：NULL = 日常问答（单一主助手设计 §3.3） */
      build: text({ nullable: true }),
      /** 会话从哪来：mcp = 外部 AI 客户端经 Kumi 的 MCP 服务发起（确认方式固定「始终询问」）；NULL = Kumi 界面 / API（迁移 1758000070000） */
      source: key({ length: 16, nullable: true }),
    },
    indices: [
      { name: "idx_sessions_workspace", columns: ["workspaceId", "updatedAt"] },
      { name: "idx_sessions_active_run", columns: ["activeRun"] },
      { name: "idx_sessions_kind", columns: ["workspaceId", "kind", "archived", "updatedAt"] },
      { name: "idx_sessions_creator", columns: ["workspaceId", "createdBy", "kind", "updatedAt"] },
    ],
  });

  Runs = new EntitySchema<RunRow>({
    name: "runs",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      status: key({ nullable: false }),
      mode: key({ nullable: false }),
      snapshot: text({ nullable: false }),
      inputTokens: int({ nullable: false, default: 0 }),
      outputTokens: int({ nullable: false, default: 0 }),
      turns: int({ nullable: false, default: 0 }),
      toolCalls: int({ nullable: false, default: 0 }),
      error: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      finishedAt: ms({ nullable: true }),
      lane: key({ nullable: true }),
      parentRunId: key({ nullable: true }),
      parentToolCallId: key({ nullable: true }),
      cost: money({ nullable: false }),
      instanceId: key({ nullable: true }),
      heartbeatAt: ms({ nullable: true }),
      // 这次运行实际回答的 Agent（会话里 @ 点名时不是会话的主 Agent）；所有插入点都写，默认值只兜旧数据与测试夹具
      agentId: key({ nullable: false, length: 64, default: "" }),
      // 模型推理累计时长（毫秒）：thinking 块开始到正文 / 工具调用开始（server/engine/events.ts）
      reasoningMs: int({ nullable: false, default: 0 }),
      // 等人确认 / 回答的累计时长（毫秒，重叠只算一次；server/engine/human-wait.ts 每次等待结束时写）：用时 = 结束 − 开始 − 它
      waitedMs: int({ nullable: false, default: 0 }),
      // 运行保护摘要（server/engine/loop-guard.ts 的 summarizeGuard，JSON）：重复调用、复用结果、提醒收尾、收尾轮
      guard: text({ nullable: true }),
      // 计费（迁移 1758000050000-Billing）：缓存读 / 写 tokens、这次运行扣的毫积分（只算 Kumi 模型与平台托管沙箱）
      cacheReadTokens: int({ nullable: false, default: 0 }),
      cacheWriteTokens: int({ nullable: false, default: 0 }),
      credits: ms({ nullable: false, default: 0 }),
      // 排队（迁移 1758000062000-RunQueue，server/engine/run-queue.ts）：status = queued 时开始要用的请求与发起人（JSON），开始时清空
      queued: text({ nullable: true }),
    },
    indices: [
      { name: "idx_runs_workspace", columns: ["workspaceId", "createdAt"] },
      { name: "idx_runs_status_created", columns: ["status", "createdAt"] },
      { name: "idx_runs_agent", columns: ["workspaceId", "agentId", "createdAt"] },
      { name: "idx_runs_parent", columns: ["parentRunId"] },
      { name: "idx_runs_status_heartbeat", columns: ["status", "heartbeatAt"] },
      { name: "idx_runs_instance_status", columns: ["instanceId", "status"] },
      { name: "idx_runs_session", columns: ["sessionId", "createdAt"] },
    ],
  });

  // seq 当主键、id 降为唯一列：sqlite 的自增必须是 INTEGER PRIMARY KEY（spec §5.2）。
  // 没有任何外键引用 messages.id / audit.id，改主键不波及其他表。
  Messages = new EntitySchema<MessageRow>({
    name: "messages",
    columns: {
      seq: seqPk(),
      id: key({ unique: true, nullable: false }),
      workspaceId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      runId: key({ nullable: false }),
      role: key({ nullable: false }),
      content: text({ nullable: false }),
      data: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_messages_session", columns: ["sessionId", "createdAt"] }],
  });

  Events = new EntitySchema<EventRow>({
    name: "events",
    columns: {
      id: seqPk(),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      type: key({ nullable: false }),
      data: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_events_run", columns: ["runId", "id"] }],
  });

  Actions = new EntitySchema<ActionRow>({
    name: "actions",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      toolCallId: key({ nullable: false }),
      name: text({ nullable: false }),
      args: text({ nullable: false }),
      status: key({ nullable: false }),
      result: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      decidedBy: text({ nullable: true }),
      reason: text({ nullable: true }),
      kind: key({ nullable: false, length: 16, default: "approval" }),
      preview: text({ nullable: true }),
      editedArgs: text({ nullable: true }),
      answer: text({ nullable: true }),
      detached: int({ nullable: false, default: 0 }),
      expiresAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_actions_run", columns: ["runId"] },
      { name: "idx_actions_detached", columns: ["workspaceId", "detached", "expiresAt"] },
    ],
  });

  ApiKeys = new EntitySchema<ApiKeyRow>({
    name: "api_keys",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      name: text({ nullable: false }),
      hash: key({ unique: true, nullable: false }),
      role: key({ nullable: false }),
      agentIds: text({ nullable: false, default: "[]" }),
      createdAt: ms({ nullable: false }),
      lastUsedAt: ms({ nullable: true }),
      expiresAt: ms({ nullable: true }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_api_keys_workspace", columns: ["workspaceId"] }],
  });

  OAuthStates = new EntitySchema<OAuthStateRow>({
    name: "oauth_states",
    columns: {
      state: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      resourceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      data: text({ nullable: true }),
    },
    indices: [{ name: "idx_oauth_states_expires", columns: ["expiresAt"] }],
  });

  Audit = new EntitySchema<AuditRow>({
    name: "audit",
    columns: {
      seq: seqPk(),
      id: key({ unique: true, nullable: false }),
      workspaceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      action: key({ nullable: false }),
      target: key({ nullable: false }),
      detail: text({ nullable: false, default: "{}" }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_audit_workspace", columns: ["workspaceId", "seq"] }],
  });

  AssetVersions = new EntitySchema<AssetVersionRow>({
    name: "asset_versions",
    columns: {
      id: key({ primary: true, length: 64 }),
      assetId: key({ nullable: false, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      version: int({ nullable: false }),
      name: text({ nullable: false }),
      snapshotSha: key({ length: 64, default: "" }),
      snapshotSize: int({ nullable: false, default: 0 }),
      refs: text({ nullable: false, default: "" }),
      createdAt: ms({ nullable: false }),
      createdBy: key({ nullable: false, length: 64 }),
    },
    indices: [{ name: "uq_asset_versions", columns: ["assetId", "version"], unique: true }],
  });
  BlobHolders = new EntitySchema<BlobHolderRow>({
    name: "blob_holders",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      sha: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      createdAt: ms({ nullable: false }),
    },
  });

  Idempotency = new EntitySchema<IdempotencyRow>({
    name: "idempotency",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      key: key({ primary: true }),
      runId: key({ nullable: true, length: 64 }),
      sessionId: key({ nullable: true, length: 64 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_idempotency_run", columns: ["runId"] }],
  });

  // 列定义与 migrations/1758000002000-InterruptedEffects.ts 必须一致，改列时两处同改。
  InterruptedEffects = new EntitySchema<InterruptedEffectRow>({
    name: "interrupted_effects",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      sessionId: key({ nullable: false }),
      staleRunId: key({ nullable: false }),
      toolCallId: key({ nullable: false }),
      tool: key({ nullable: false }),
      label: text({ nullable: true }),
      argsHash: key({ nullable: false }),
      args: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      announcedRunId: key({ nullable: true }),
      acknowledgedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_interrupted_effects_session", columns: ["sessionId"] }],
  });

  Spans = new EntitySchema<SpanRow>({
    name: "spans",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      parentId: key({ nullable: true }),
      name: key({ nullable: false }),
      attributes: text({ nullable: false }),
      startedAt: ms({ nullable: false }),
      endedAt: ms({ nullable: false }),
      status: key({ nullable: false }),
      error: text({ nullable: true }),
    },
    indices: [{ name: "idx_spans_run", columns: ["runId", "startedAt"] }],
  });

  RunCommands = new EntitySchema<RunCommandRow>({
    name: "run_commands",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      runId: key({ nullable: false }),
      kind: key({ nullable: false }),
      payload: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
      handledAt: ms({ nullable: true }),
      result: text({ nullable: true }),
    },
    indices: [{ name: "idx_run_commands_run", columns: ["runId", "handledAt"] }],
  });

  SessionMeta = new EntitySchema<SessionMetaRow>({
    name: "session_meta",
    columns: {
      sessionId: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      createdAt: ms({ nullable: false }),
      storageVersion: { type: "integer", nullable: false },
      updatedAt: ms({ nullable: false }),
    },
  });
  SessionCommits = new EntitySchema<SessionCommitRow>({
    name: "session_commits",
    columns: {
      sessionId: key({ primary: true }),
      seq: ms({ primary: true }),
      workspaceId: key({ nullable: false }),
      writes: text({ nullable: false }),
      timestamp: ms({ nullable: false }),
    },
  });
  SessionOwners = new EntitySchema<SessionOwnerRow>({
    name: "session_owners",
    columns: {
      sessionId: key({ primary: true }),
      ownerInstance: key({ nullable: false }),
      epoch: ms({ nullable: false }),
      leaseUntil: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
  });

  AppInstalls = new EntitySchema<AppInstallRow>({
    name: "app_installs",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      appRef: key({ nullable: false, length: 128 }),
      pinned: bool({ nullable: false, default: false }),
      position: int({ nullable: false, default: 0 }),
      grantedScopes: text({ nullable: false }),
      revokedScopes: text({ nullable: false }),
      grantedVersion: int({ nullable: false, default: 0 }),
      agentBindings: text({ nullable: false }),
      toolAgents: text({ nullable: false }),
      toolsDigest: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_app_installs_user_app", columns: ["workspaceId", "userId", "appRef"], unique: true },
      { name: "idx_app_installs_app", columns: ["appRef"] },
    ],
  });

  StoreListings = new EntitySchema<StoreListingRow>({
    name: "store_listings",
    columns: {
      id: key({ primary: true }),
      sourceAppId: key({ nullable: false }),
      sourceWorkspaceId: key({ nullable: false }),
      sourceVersion: int({ nullable: false }),
      name: text({ nullable: false }),
      description: text({ nullable: false }),
      manifest: text({ nullable: false }),
      iconData: text({ nullable: true }),
      bundleSha: key({ nullable: false }),
      scriptName: key({ nullable: false }),
      url: text({ nullable: false }),
      ownerId: key({ nullable: false }),
      ownerName: text({ nullable: false }),
      status: key({ nullable: false }),
      listedBy: key({ nullable: false }),
      listedAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_store_listings_status", columns: ["status"] },
      { name: "uq_store_listings_source", columns: ["sourceAppId"], unique: true },
    ],
  });

  AppTokens = new EntitySchema<AppTokenRow>({
    name: "app_tokens",
    columns: {
      tokenHash: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false }),
      userId: key({ nullable: false }),
      appRef: key({ nullable: false }),
      scopes: text({ nullable: false }),
      readOnly: bool({ nullable: false, default: false }),
      expiresAt: ms({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_app_tokens_expires", columns: ["expiresAt"] }],
  });

  // 会话的引用范围（迁移 1758000028000）
  SessionReferences = new EntitySchema<SessionReferenceRow>({
    name: "session_references",
    columns: {
      sessionId: key({ primary: true, length: 64 }),
      assetId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      kind: key({ nullable: false, length: 32 }),
      name: text({ nullable: false }),
      addedBy: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_session_references_ws", columns: ["workspaceId"] }],
  });

  // 界面告诉 Agent 的最新状态（迁移 1758000032000，交互卡片 §5.6）
  SessionUiContext = new EntitySchema<SessionUiContextRow>({
    name: "session_ui_context",
    columns: {
      sessionId: key({ primary: true, length: 64 }),
      viewId: key({ primary: true, length: 200 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      viewKind: key({ nullable: false, length: 16 }),
      source: key({ nullable: false, length: 200 }),
      label: text({ nullable: false }),
      content: text({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_session_ui_context_ws", columns: ["workspaceId"] }],
  });

  // 外部 MCP 界面的 HTML（迁移 1758000032000，交互卡片 §5.7）
  McpUiResources = new EntitySchema<McpUiResourceRow>({
    name: "mcp_ui_resources",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      sha: key({ primary: true, length: 64 }),
      mcpId: key({ nullable: false, length: 64 }),
      uri: key({ nullable: false, length: 500 }),
      html: text({ nullable: false }),
      meta: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_mcp_ui_resources_uri", columns: ["workspaceId", "mcpId", "uri"] }],
  });

  // 应用发布的跨实例互斥锁（迁移 1758000015100）：lockKey 是 sha256(空间 + 作者 + 规范化应用名)
  PublishLocks = new EntitySchema<PublishLockRow>({
    name: "publish_locks",
    columns: {
      lockKey: key({ primary: true, length: 64 }),
      holder: key({ nullable: false }),
      expiresAt: ms({ nullable: false }),
    },
  });

  Invites = new EntitySchema<InviteRow>({
    name: "invites",
    columns: {
      id: key({ primary: true }),
      workspaceId: key({ nullable: false }),
      email: key({ nullable: false }),
      role: key({ nullable: false }),
      tokenHash: key({ nullable: false, length: 64 }),
      invitedBy: key({ nullable: false }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      acceptedAt: ms({ nullable: true }),
      acceptedBy: key({ nullable: true }),
      revokedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_invites_workspace_email", columns: ["workspaceId", "email"] }],
  });

  EmailVerifications = new EntitySchema<EmailVerificationRow>({
    name: "email_verifications",
    columns: {
      id: key({ primary: true }),
      userId: key({ nullable: false }),
      email: key({ nullable: false }),
      tokenHash: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
      expiresAt: ms({ nullable: false }),
      usedAt: ms({ nullable: true }),
    },
    indices: [{ name: "idx_email_verifications_user", columns: ["userId", "createdAt"] }],
  });

  // 个人记忆（迁移 1758000056000-PersonalMemory）
  UserMemories = new EntitySchema<UserMemoryRow>({
    name: "user_memories",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      content: text({ nullable: false }),
      category: key({ nullable: false, length: 16 }),
      sourceSessionId: key({ nullable: true, length: 64 }),
      origin: key({ nullable: false, length: 16 }),
      confidence: int({ nullable: false, default: 70 }),
      createdAt: ms({ nullable: false }),
      confirmedAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      kind: key({ nullable: true, length: 16 }),
      structure: text({ nullable: true }),
    },
    indices: [{ name: "idx_user_memories_owner", columns: ["workspaceId", "userId", "confirmedAt"] }],
  });
  SessionDigests = new EntitySchema<SessionDigestRow>({
    name: "session_digests",
    columns: {
      sessionId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      userId: key({ nullable: false, length: 64 }),
      agentId: key({ nullable: false, length: 64 }),
      summary: text({ nullable: false }),
      keywords: text({ nullable: false }),
      upTo: ms({ nullable: false, default: 0 }),
      version: int({ nullable: false, default: 0 }),
      noticeCount: int({ nullable: false, default: 0 }),
      noticeAt: ms({ nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_session_digests_owner", columns: ["workspaceId", "userId", "updatedAt"] }],
  });
  McpHealth = new EntitySchema<McpHealthRow>({
    name: "mcp_health",
    columns: {
      mcpId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      problem: key({ nullable: false, length: 32 }),
      reason: text({ nullable: false }),
      failedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_mcp_health_ws", columns: ["workspaceId"] }],
  });
  QualityDaily = new EntitySchema<QualityDailyRow>({
    name: "quality_daily",
    columns: {
      day: key({ primary: true, length: 10 }),
      checkId: key({ primary: true, length: 64 }),
      action: key({ primary: true, length: 16 }),
      n: int({ nullable: false, default: 0 }),
    },
  });
  SkillEnvValues = new EntitySchema<SkillEnvValueRow>({
    name: "skill_env_values",
    columns: {
      skillId: key({ primary: true, length: 64 }),
      name: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      secret: text({ nullable: false }),
      updatedBy: key({ nullable: false, length: 64 }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_skill_env_values_ws", columns: ["workspaceId"] }],
  });
  SkillEnvConsents = new EntitySchema<SkillEnvConsentRow>({
    name: "skill_env_consents",
    columns: {
      skillId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      varsKey: key({ nullable: false, length: 64 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_skill_env_consents_ws", columns: ["workspaceId"] }],
  });
  IntegrationUsage = new EntitySchema<IntegrationUsageRow>({
    name: "integration_usage",
    columns: {
      integrationId: key({ primary: true, length: 64 }),
      workspaceId: key({ nullable: false, length: 64 }),
      lastUsedAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_integration_usage_ws", columns: ["workspaceId"] }],
  });
  HomeToday = new EntitySchema<HomeTodayRow>({
    name: "home_today",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      items: text({ nullable: false }),
      prefs: text({ nullable: false }),
      partial: int({ nullable: false, default: 0 }),
      gaps: text({ nullable: true }),
      pulse: text({ nullable: true }),
      computedAt: ms({ nullable: true }),
      fullAt: ms({ nullable: true }),
      seenAt: ms({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_home_today_seen", columns: ["workspaceId", "seenAt"] }],
  });

  DecisionReceipts = new EntitySchema<DecisionReceiptRow>({
    name: "decision_receipts",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      userId: key({ length: 64 }),
      itemId: key(),
      kind: key({ length: 64 }),
      actionId: key({ length: 128 }),
      title: text({ nullable: false }),
      done: text({ nullable: false }),
      revert: text({ nullable: true }),
      revertDelay: int({ nullable: false, default: 0 }),
      revertedAt: ms({ nullable: true }),
      result: text({ nullable: true }),
      until: ms({ nullable: true }),
      link: text({ nullable: true }),
      createdAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_decision_receipts_user", columns: ["workspaceId", "userId", "createdAt"] },
      { name: "idx_decision_receipts_item", columns: ["workspaceId", "userId", "itemId"] },
    ],
  });

  // 跨节点共享的限流窗口（迁移 1758000081000-ClusterState）
  RateWindows = new EntitySchema<RateWindowRow>({
    name: "rate_windows",
    columns: {
      id: key({ primary: true }),
      n: int({ nullable: false, default: 0 }),
      resetAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_rate_windows_reset", columns: ["resetAt"] }],
  });

  // 会话附件（迁移 1758000081100-SessionUploads）
  SessionUploads = new EntitySchema<SessionUploadRow>({
    name: "session_uploads",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 128 }),
      sessionId: key({ nullable: true, length: 128 }),
      userId: key(),
      name: text({ nullable: false }),
      sandboxName: text({ nullable: false }),
      mimeType: key(),
      size: int({ nullable: false }),
      sha: key({ length: 64 }),
      pending: int({ nullable: false, default: 0 }),
      seq: int({ nullable: false, default: 0 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_session_uploads_session", columns: ["workspaceId", "sessionId", "seq"] },
      { name: "idx_session_uploads_home", columns: ["workspaceId", "userId", "createdAt"] },
    ],
  });

  // Kumi 官方模块（迁移 1758000080000-OfficialModules）
  Forms = new EntitySchema<FormRow>({
    name: "forms",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      draftSha: key({ length: 64, default: "" }),
      draftSize: int({ nullable: false, default: 0 }),
      draftRev: int({ nullable: false, default: 0 }),
      code: key({ length: 64 }),
      status: key({ length: 16 }),
      publishedVersion: int({ nullable: true }),
      settings: text({ nullable: false }),
      submitKeyHash: text({ nullable: true }),
      previewToken: key({ nullable: true, length: 64 }),
      updatedAt: ms({ nullable: false }),
      ontoSweep: text({ nullable: true }),
    },
    indices: [
      { name: "uq_forms_code", columns: ["code"], unique: true },
      { name: "idx_forms_ws", columns: ["workspaceId"] },
    ],
  });
  FormVersions = new EntitySchema<FormVersionRow>({
    name: "form_versions",
    columns: {
      formId: key({ primary: true, length: 64 }),
      version: int({ primary: true }),
      workspaceId: key({ length: 64 }),
      defSha: key({ length: 64, default: "" }),
      defSize: int({ nullable: false, default: 0 }),
      publishedBy: key({ length: 64 }),
      publishedAt: ms({ nullable: false }),
      note: text({ nullable: true }),
    },
  });
  FormShopifySync = new EntitySchema<FormShopifySyncRow>({
    name: "form_shopify_sync",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      formId: key({ length: 64 }),
      responseId: key({ length: 64, unique: true }),
      integrationId: key({ nullable: true, length: 64 }),
      email: text({ nullable: true }),
      plan: text({ nullable: false }),
      state: key({ length: 16 }),
      attempts: int({ nullable: false, default: 0 }),
      lastError: text({ nullable: true }),
      customerId: key({ nullable: true }),
      createdCustomer: bool({ nullable: false, default: false }),
      test: bool({ nullable: false, default: false }),
      nextAt: ms({ nullable: true }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      sentAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_form_shopify_sync_form", columns: ["formId", "createdAt"] },
      { name: "idx_form_shopify_sync_due", columns: ["workspaceId", "state", "nextAt"] },
    ],
  });
  FormResponses = new EntitySchema<FormResponseRow>({
    name: "form_responses",
    columns: {
      id: key({ primary: true, length: 64 }),
      formId: key({ length: 64 }),
      workspaceId: key({ length: 64 }),
      version: int({ nullable: false }),
      answers: text({ nullable: false }),
      locale: key({ length: 16 }),
      status: key({ length: 16 }),
      endingId: key({ nullable: true, length: 64 }),
      durationMs: ms({ nullable: false, default: 0 }),
      source: key({ length: 16 }),
      clientId: key({ length: 128 }),
      meta: text({ nullable: false }),
      objectId: key({ nullable: true, length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      step: int({ nullable: false, default: 0 }),
      device: key({ length: 16, default: "unknown" }),
    },
    indices: [
      { name: "idx_form_responses_form", columns: ["formId", "createdAt"] },
      { name: "idx_form_responses_updated", columns: ["formId", "updatedAt"] },
      { name: "idx_form_responses_client", columns: ["formId", "clientId"] },
    ],
  });
  FormReports = new EntitySchema<FormReportRow>({
    name: "form_reports",
    columns: {
      id: key({ primary: true, length: 64 }),
      formId: key({ length: 64 }),
      workspaceId: key({ length: 64 }),
      title: text({ nullable: false }),
      spec: text({ nullable: false }),
      result: text({ nullable: false }),
      markdown: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_form_reports_form", columns: ["formId", "createdAt"] }],
  });
  LandingPages = new EntitySchema<LandingPageRow>({
    name: "landing_pages",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      draftSha: key({ length: 64, default: "" }),
      draftSize: int({ nullable: false, default: 0 }),
      draftRev: int({ nullable: false, default: 0 }),
      slug: key({ length: 128 }),
      publishedVersion: int({ nullable: true }),
      publishedUrl: text({ nullable: true }),
      host: key({ length: 16 }),
      settings: text({ nullable: false }),
      domainId: key({ length: 64, nullable: true }),
      path: key({ length: 255, nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_landing_pages_slug", columns: ["slug"], unique: true },
      { name: "idx_landing_pages_ws", columns: ["workspaceId"] },
      { name: "uq_landing_pages_domain_path", columns: ["domainId", "path"], unique: true },
    ],
  });
  LandingPageVersions = new EntitySchema<LandingPageVersionRow>({
    name: "landing_page_versions",
    columns: {
      pageId: key({ primary: true, length: 64 }),
      version: int({ primary: true }),
      workspaceId: key({ length: 64 }),
      sourceSha: key({ length: 64, default: "" }),
      sourceSize: int({ nullable: false, default: 0 }),
      compiledSha: key({ length: 64, nullable: true }),
      compiledSize: int({ nullable: true }),
      compilerVersion: key({ length: 32 }),
      issues: text({ nullable: false }),
      trackKeys: text({ nullable: true }),
      settingsSha: key({ length: 64, nullable: true }),
      settingsSize: int({ nullable: true }),
      icon32Sha: key({ length: 64, nullable: true }),
      icon180Sha: key({ length: 64, nullable: true }),
      fonts: text({ nullable: true }),
      publishedAt: ms({ nullable: true }),
      noIndex: int({ nullable: false, default: 0 }),
      blocksSha: key({ length: 64, nullable: true }),
      blockMetricsSha: key({ length: 64, nullable: true }),
      liveUrl: text({ nullable: true }),
      note: text({ nullable: true }),
      createdBy: key({ length: 64 }),
      createdAt: ms({ nullable: false }),
      published: int({ nullable: false, default: 0 }),
    },
  });
  LandingPageBlockConfigs = new EntitySchema<LandingPageBlockConfigRow>({
    name: "landing_page_block_configs",
    columns: {
      pageId: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      version: int({ nullable: false }),
      profileAssetId: key({ length: 64 }),
      sid: key({ length: 32 }),
      url: text({ nullable: false }),
      inputSha: key({ length: 64 }),
      configSha: key({ length: 64 }),
      blocks: int({ nullable: false, default: 0 }),
      status: key({ length: 16 }),
      reason: key({ length: 64, nullable: true }),
      requestedBy: key({ length: 64, nullable: true }),
      writtenAt: ms({ nullable: true }),
      writtenVersion: int({ nullable: true }),
      writtenConfigSha: key({ length: 64, nullable: true }),
      takeoverBy: key({ length: 64, nullable: true }),
      takeoverAt: ms({ nullable: true }),
      keptBy: key({ length: 64, nullable: true }),
      keptAt: ms({ nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
  });
  LandingPageStats = new EntitySchema<LandingPageStatRow>({
    name: "landing_page_stats",
    columns: {
      pageId: key({ primary: true, length: 64 }),
      day: key({ primary: true, length: 10 }),
      kind: key({ primary: true, length: 16 }),
      key: key({ primary: true, length: 128 }),
      workspaceId: key({ length: 64 }),
      count: int({ nullable: false, default: 0 }),
    },
  });
  ModuleMedia = new EntitySchema<ModuleMediaRow>({
    name: "module_media",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      ownerAssetId: key({ length: 64 }),
      sha256: key({ length: 64 }),
      mime: key({ length: 128 }),
      bytes: int({ nullable: false }),
      fileAssetId: key({ nullable: true, length: 64 }),
      createdAt: ms({ nullable: false }),
      seenAt: ms({ nullable: true }),
    },
    indices: [
      { name: "idx_module_media_owner", columns: ["ownerAssetId"] },
      { name: "idx_module_media_file", columns: ["fileAssetId"] },
      // 每份页面的每张图只登记一行（迁移 1758000080400；storeMedia 插入冲突时忽略）
      { name: "uq_module_media_owner_sha", columns: ["ownerAssetId", "sha256"], unique: true },
    ],
  });
  ModuleRevisions = new EntitySchema<ModuleRevisionRow>({
    name: "module_revisions",
    columns: {
      assetId: key({ primary: true, length: 64 }),
      rev: int({ primary: true }),
      workspaceId: key({ length: 64 }),
      label: text({ nullable: false }),
      source: key({ length: 16 }),
      snapshotSha: key({ length: 64, default: "" }),
      snapshotSize: int({ nullable: false, default: 0 }),
      sessionId: key({ nullable: true, length: 64 }),
      createdAt: ms({ nullable: false }),
      restoredFrom: int({ nullable: true }),
      origin: key({ nullable: true, length: 160 }),
    },
  });
  LpComponents = new EntitySchema<LpComponentDetailRow>({
    name: "lp_components",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      htmlSha: key({ length: 64, default: "" }),
      htmlSize: int({ nullable: false, default: 0 }),
      cssSha: key({ length: 64, default: "" }),
      cssSize: int({ nullable: false, default: 0 }),
      jsSha: key({ length: 64, default: "" }),
      jsSize: int({ nullable: false, default: 0 }),
      settingsSchema: text({ nullable: false }),
      defaultSettings: text({ nullable: false }),
      thumbnail: text({ nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
  });
  LandingPageComponents = new EntitySchema<LandingPageComponentRow>({
    name: "landing_page_components",
    columns: {
      pageId: key({ primary: true, length: 64 }),
      componentId: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
    },
    indices: [{ name: "idx_landing_page_components_component", columns: ["componentId"] }],
  });
  Plans = new EntitySchema<PlanRow>({
    name: "plans",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      draftSha: text({ nullable: false, default: "" }),
      draftSize: int({ nullable: false, default: 0 }),
      draftRev: int({ nullable: false, default: 0 }),
      stage: key({ length: 32 }),
      updatedAt: ms({ nullable: false }),
      // 做过的页面（迁移 1758000081700）：小 JSON，单独条件更新，不动 draftRev
      handoffs: text({ nullable: false, default: "[]" }),
    },
    indices: [{ name: "idx_plans_ws", columns: ["workspaceId"] }],
  });
  PlanCandidates = new EntitySchema<PlanCandidateRow>({
    name: "plan_candidates",
    columns: {
      planId: key({ primary: true, length: 64 }),
      act: key({ primary: true, length: 32 }),
      workspaceId: key({ length: 64 }),
      contentSha: text({ nullable: false }),
      contentSize: int({ nullable: false, default: 0 }),
      baseRev: int({ nullable: false }),
      baseKey: text({ nullable: false }),
      hash: text({ nullable: false }),
      inputDigest: text({ nullable: true }),
      label: text({ nullable: false }),
      trigger: text({ nullable: false }),
      prompt: text({ nullable: true }),
      sessionId: text({ nullable: true }),
      createdBy: text({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_plan_candidates_ws", columns: ["workspaceId"] }],
  });
  AssetDesignSpecs = new EntitySchema<DesignSpecDetailRow>({
    name: "asset_design_specs",
    columns: {
      id: key({ primary: true, length: 64 }),
      data: text({ nullable: false }),
      status: key({ length: 16 }),
      error: text({ nullable: true }),
      updatedAt: ms({ nullable: false }),
    },
  });
  PtengineProfiles = new EntitySchema<PtengineProfileRow>({
    name: "ptengine_profiles",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      sid: key({ length: 32 }),
      area: key({ length: 8 }),
      accountId: key({ length: 64 }),
      accountUid: key({ length: 64 }),
      accountEmail: text({ nullable: false }),
      timeZone: key({ length: 64 }),
      domains: text({ nullable: false }),
      status: key({ length: 16 }),
      statusReason: key({ nullable: true, length: 64 }),
      secret: text({ nullable: true }),
      tokenVer: int({ nullable: false, default: 0 }),
      tokenIssuedAt: ms({ nullable: false }),
      tokenExpiresAt: ms({ nullable: false }),
      renewingUntil: ms({ nullable: true }),
      importedBy: key({ length: 64 }),
      importedAt: ms({ nullable: false }),
      connectedBy: key({ length: 64 }),
      connectedAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      v5Status: key({ length: 16, nullable: true }),
      v5CheckedAt: ms({ nullable: true }),
      domainsReadAt: ms({ nullable: true }),
    },
    indices: [
      { name: "uq_ptengine_profiles_sid", columns: ["workspaceId", "sid"], unique: true },
      { name: "idx_ptengine_profiles_renew", columns: ["status", "tokenExpiresAt"] },
    ],
  });
  Domains = new EntitySchema<DomainRow>({
    name: "domains",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      host: key({ length: 253 }),
      profileAssetId: key({ length: 64, nullable: true }),
      status: key({ length: 16 }),
      ownershipAt: ms({ nullable: true }),
      cfHostnameId: key({ length: 64, nullable: true }),
      cfStatus: key({ length: 32, nullable: true }),
      sslStatus: key({ length: 32, nullable: true }),
      lastCheckAt: ms({ nullable: true }),
      lastCheckCode: key({ length: 32, nullable: true }),
      lastCheckDetail: text({ nullable: true }),
      activeAt: ms({ nullable: true }),
      ptengineReg: key({ length: 16, default: "none" }),
      ptengineRegDomain: key({ length: 253, nullable: true }),
      ptengineRegAt: ms({ nullable: true }),
      ptengineRemindedAt: ms({ nullable: true }),
      routesRev: int({ nullable: false, default: 0 }),
      verifySince: ms({ nullable: false }),
      profileAssignedVia: key({ length: 16, nullable: true }),
      profileAssignedAt: ms({ nullable: true }),
      profileAssignedBy: key({ length: 64, nullable: true }),
      autoProfileId: key({ length: 64, nullable: true }),
      autoAssignedAt: ms({ nullable: true }),
      ptengineRegisteredAt: ms({ nullable: true }),
      redirectHost: key({ length: 253, nullable: true }),
      notFoundPageId: key({ length: 64, nullable: true }),
      cfValidation: text({ nullable: true }),
      createdBy: key({ length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_domains_host", columns: ["workspaceId", "host"], unique: true },
      { name: "idx_domains_profile", columns: ["workspaceId", "profileAssetId"] },
    ],
  });
  DomainClaims = new EntitySchema<DomainClaimRow>({
    name: "domain_claims",
    columns: {
      host: key({ primary: true, length: 253 }),
      domainId: key({ length: 64 }),
      workspaceId: key({ length: 64 }),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_domain_claims_domain", columns: ["domainId"] }],
  });

  LearnItems = new EntitySchema<LearnItemRow>({
    name: "learn_items",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      batchId: key({ length: 64 }),
      idx: int({ nullable: false }),
      userId: key({ length: 64 }),
      sessionId: text({ nullable: true }),
      sourceName: text({ nullable: false }),
      sourceAssetId: text({ nullable: true }),
      kind: key({ length: 32 }),
      route: key({ length: 32 }),
      status: key({ length: 32 }),
      title: text({ nullable: false }),
      before: text({ nullable: true }),
      after: text({ nullable: false }),
      usage: text({ nullable: false }),
      quote: text({ nullable: false }),
      paragraph: int({ nullable: true }),
      input: text({ nullable: false }),
      target: text({ nullable: true }),
      personalId: text({ nullable: true }),
      error: text({ nullable: true }),
      decidedBy: text({ nullable: true }),
      decidedAt: ms({ nullable: true }),
      createdAt: ms({ nullable: false }),
    },
    indices: [
      { name: "idx_learn_items_batch", columns: ["workspaceId", "batchId"] },
      { name: "idx_learn_items_status", columns: ["workspaceId", "status"] },
    ],
  });

  Suggestions = new EntitySchema<SuggestionRow>({
    name: "suggestions",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      kind: key({ length: 32 }),
      key: key(),
      term: text({ nullable: false }),
      detail: text({ nullable: false }),
      wishedBy: key({ nullable: true, length: 64 }),
      status: key({ length: 16 }),
      until: ms({ nullable: true }),
      since: ms({ nullable: false }),
      fillSessionId: key({ nullable: true, length: 64 }),
      receiptId: key({ nullable: true, length: 64 }),
      decidedBy: key({ nullable: true, length: 64 }),
      decidedAt: ms({ nullable: true }),
      doneAt: ms({ nullable: true }),
      result: text({ nullable: true }),
      firstSeenAt: ms({ nullable: false }),
      lastSeenAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_suggestions_key", columns: ["workspaceId", "kind", "key"], unique: true },
      { name: "idx_suggestions_status", columns: ["workspaceId", "status"] },
    ],
  });

  SuggestionHits = new EntitySchema<SuggestionHitRow>({
    name: "suggestion_hits",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      suggestionId: key({ length: 64 }),
      sessionId: key({ length: 64 }),
      runId: key({ length: 64 }),
      userId: key({ length: 64 }),
      at: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_suggestion_hits_run", columns: ["suggestionId", "runId"], unique: true },
      { name: "idx_suggestion_hits_session", columns: ["workspaceId", "sessionId"] },
    ],
  });

  Onboarding = new EntitySchema<OnboardingRow>({
    name: "onboarding",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      userId: key({ primary: true, length: 64 }),
      sessionId: key({ nullable: true, length: 64 }),
      track: key({ nullable: false, length: 16 }),
      state: text({ nullable: false }),
      locale: key({ nullable: false, length: 8 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      firstAnswerAt: ms({ nullable: true }),
      firstQuestionAt: ms({ nullable: true }),
      finishedAt: ms({ nullable: true }),
    },
  });

  // 计费（迁移 1758000050000-Billing）。I64 = ms()（bigint + 转回 number 的 transformer）：毫积分、微美元、最小货币单位与毫秒时间戳都是整数
  const vc = (length: number, nullable = false) => key({ nullable, length });
  const i64 = (o: Partial<EntitySchemaColumnOptions> = {}) => ms({ nullable: false, ...o });
  BillingSubscriptions = new EntitySchema<BillingSubscriptionRow>({
    name: "billing_subscriptions",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: vc(64),
      plan: vc(32),
      planVersion: vc(16),
      status: vc(16),
      interval: vc(8),
      currency: vc(3),
      seats: int({ nullable: false, default: 0 }),
      seatsNext: int({ nullable: true }),
      price: text({ nullable: true }),
      overrides: text({ nullable: true }),
      periodStart: ms({ nullable: false }),
      periodEnd: ms({ nullable: true }),
      trialEndsAt: ms({ nullable: true }),
      cancelAt: ms({ nullable: true }),
      scheduled: text({ nullable: true }),
      channel: vc(16),
      customerRef: vc(64, true),
      subscriptionRef: vc(64, true),
      paymentMethod: text({ nullable: true }),
      billingDetails: text({ nullable: true }),
      pastDueSince: ms({ nullable: true }),
      freeMailTrial: int({ nullable: false, default: 0 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      { name: "uq_billing_subscriptions_ws", columns: ["workspaceId"], unique: true },
      // 全局（例外）：billingTick 按状态与到期时间扫；webhook 按 Stripe 订阅 id 查
      { name: "idx_billing_subscriptions_status", columns: ["status", "periodEnd"] },
      { name: "idx_billing_subscriptions_ref", columns: ["subscriptionRef"] },
    ],
  });
  CreditBalances = new EntitySchema<CreditBalanceRow>({
    name: "credit_balances",
    columns: {
      workspaceId: key({ primary: true, length: 64 }),
      periodStart: ms({ nullable: false }),
      periodEnd: ms({ nullable: false }),
      monthly: i64({ default: 0 }),
      included: i64({ default: 0 }),
      purchased: i64({ default: 0 }),
      overdraftLimit: i64({ default: 0 }),
      usedThisPeriod: i64({ default: 0 }),
      notified: text({ nullable: false }),
      pausedAt: ms({ nullable: true }),
      pausedReason: vc(16, true),
      version: int({ nullable: false, default: 0 }),
      updatedAt: ms({ nullable: false }),
    },
  });
  CreditGrants = new EntitySchema<CreditGrantRow>({
    name: "credit_grants",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: vc(64),
      kind: vc(16),
      amount: i64(),
      remaining: i64(),
      expiresAt: ms({ nullable: true }),
      invoiceId: vc(64, true),
      reason: vc(200, true),
      by: vc(64, true),
      createdAt: ms({ nullable: false }),
    },
    indices: [{ name: "idx_credit_grants_kind", columns: ["workspaceId", "kind", "expiresAt"] }],
  });
  CreditLedger = new EntitySchema<CreditLedgerRow>({
    name: "credit_ledger",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: vc(64),
      at: ms({ nullable: false }),
      delta: i64(),
      bucket: vc(16),
      reason: vc(24),
      grantId: vc(64, true),
      usageEventId: vc(64, true),
      by: vc(64, true),
      note: vc(200, true),
      balanceAfter: i64(),
    },
    indices: [{ name: "idx_credit_ledger_at", columns: ["workspaceId", "at"] }],
  });
  UsageEvents = new EntitySchema<UsageEventRow>({
    name: "usage_events",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: vc(64),
      at: ms({ nullable: false }),
      userId: vc(64),
      source: vc(16),
      sourceRef: vc(64, true),
      runId: vc(64, true),
      agentId: vc(64, true),
      kind: vc(16),
      providerId: vc(64, true),
      model: vc(120, true),
      managed: int({ nullable: false, default: 0 }),
      inputTokens: int({ nullable: false, default: 0 }),
      cacheReadTokens: int({ nullable: false, default: 0 }),
      cacheWriteTokens: int({ nullable: false, default: 0 }),
      outputTokens: int({ nullable: false, default: 0 }),
      minutes: int({ nullable: false, default: 0 }),
      costMicros: i64({ default: 0 }),
      credits: i64({ default: 0 }),
      meterKey: vc(200, true),
    },
    indices: [
      { name: "uq_usage_events_meter_key", columns: ["meterKey"], unique: true },
      { name: "idx_usage_events_at", columns: ["workspaceId", "at"] },
      { name: "idx_usage_events_user", columns: ["workspaceId", "userId", "at"] },
      { name: "idx_usage_events_source", columns: ["workspaceId", "source", "at"] },
      { name: "idx_usage_events_run", columns: ["workspaceId", "runId"] },
    ],
  });
  ModelPrices = new EntitySchema<ModelPriceRow>({
    name: "model_prices",
    columns: {
      id: key({ primary: true, length: 64 }),
      model: vc(120),
      tier: vc(16),
      input: i64(),
      cacheRead: i64(),
      cacheWrite: i64(),
      output: i64(),
      effectiveFrom: ms({ nullable: false }),
      createdAt: ms({ nullable: false }),
    },
    // 全局表（例外）
    indices: [{ name: "uq_model_prices_effective", columns: ["model", "effectiveFrom"], unique: true }],
  });
  BillingInvoices = new EntitySchema<BillingInvoiceRow>({
    name: "billing_invoices",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: vc(64),
      number: vc(32),
      kind: vc(16),
      channel: vc(16),
      status: vc(16),
      currency: vc(3),
      subtotal: i64(),
      tax: i64({ default: 0 }),
      total: i64(),
      lines: text({ nullable: false }),
      applies: text({ nullable: false }),
      reference: vc(32, true),
      dueAt: ms({ nullable: true }),
      paidAt: ms({ nullable: true }),
      channelRef: vc(120, true),
      hostedUrl: text({ nullable: true }),
      taxInvoice: text({ nullable: true }),
      note: vc(200, true),
      createdBy: vc(64),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
    indices: [
      // 编号全局唯一（例外）；到期扫描、Stripe 回调按渠道 id 查也是全局
      { name: "uq_billing_invoices_number", columns: ["number"], unique: true },
      { name: "idx_billing_invoices_created", columns: ["workspaceId", "createdAt"] },
      { name: "idx_billing_invoices_due", columns: ["status", "dueAt"] },
      { name: "idx_billing_invoices_channel_ref", columns: ["channelRef"] },
    ],
  });
  TrialClaims = new EntitySchema<TrialClaimRow>({
    name: "trial_claims",
    columns: {
      key: key({ primary: true, length: 255 }),
      workspaceId: vc(64),
      userId: vc(64),
      at: ms({ nullable: false }),
    },
  });
  BillingCatalog = new EntitySchema<BillingCatalogRow>({
    name: "billing_catalog",
    columns: {
      id: key({ primary: true, length: 64 }),
      kind: vc(8),
      key: vc(40),
      version: vc(32),
      status: vc(16),
      data: text({ nullable: false }),
      note: vc(200, true),
      createdBy: vc(64),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      activatedAt: ms({ nullable: true }),
    },
    // 全局表（例外）
    indices: [
      { name: "uq_billing_catalog_version", columns: ["kind", "key", "version"], unique: true },
      { name: "idx_billing_catalog_status", columns: ["kind", "status"] },
    ],
  });

  SystemMeta = new EntitySchema<SystemMetaRow>({
    name: "system_meta",
    columns: {
      key: key({ primary: true, length: 128 }),
      value: text({ nullable: false }),
      updatedAt: ms({ nullable: false }),
    },
  });

  AbTests = new EntitySchema<AbTestRow>({
    name: "ab_tests",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      pageId: key({ length: 64 }),
      activePageId: key({ length: 64, nullable: true }),
      profileAssetId: key({ length: 64 }),
      sid: key({ length: 32 }),
      engageId: key({ length: 64, nullable: true }),
      engageVersion: key({ length: 8 }),
      status: key({ length: 16 }),
      stage: key({ length: 32, nullable: true }),
      error: text({ nullable: true }),
      variantDraftSha: key({ length: 64 }),
      variantDraftSize: int({ nullable: false, default: 0 }),
      variantDraftRev: int({ nullable: false, default: 1 }),
      baseVersion: int({ nullable: false }),
      settings: text({ nullable: false }),
      idemKey: key({ length: 128, nullable: true }),
      planId: key({ length: 64, nullable: true }),
      origin: key({ length: 160, nullable: true }),
      createdBy: key({ length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      publishedAt: ms({ nullable: true }),
      endedAt: ms({ nullable: true }),
      conclusion: text({ nullable: true }),
      variantBlocksSha: key({ length: 64, nullable: true }),
      wonAt: ms({ nullable: true }),
      rebases: text({ nullable: true }),
      promotedVersion: int({ nullable: true }),
      undoneAt: ms({ nullable: true }),
    },
    indices: [
      { name: "uq_ab_tests_active", columns: ["activePageId"], unique: true },
      { name: "uq_ab_tests_idem", columns: ["idemKey"], unique: true },
      { name: "idx_ab_tests_page", columns: ["workspaceId", "pageId"] },
    ],
  });
  OnsiteMessages = new EntitySchema<OnsiteMessageRow>({
    name: "onsite_messages",
    columns: {
      id: key({ primary: true, length: 64 }),
      workspaceId: key({ length: 64 }),
      profileAssetId: key({ length: 64 }),
      sid: key({ length: 32 }),
      engageId: key({ length: 64, nullable: true }),
      engageVersion: key({ length: 8, nullable: true }),
      form: key({ length: 16 }),
      status: key({ length: 16 }),
      stage: key({ length: 32, nullable: true }),
      error: text({ nullable: true }),
      start: key({ length: 16 }),
      brief: text({ nullable: true }),
      audience: text({ nullable: false }),
      personaRef: text({ nullable: true }),
      pageRefs: text({ nullable: false }),
      siteUrl: key({ length: 2048, nullable: true }),
      siteCheck: key({ length: 16, nullable: true }),
      siteCheckedAt: ms({ nullable: true }),
      rules: text({ nullable: false }),
      creativeSha: key({ length: 64, nullable: true }),
      creativeRev: int({ nullable: false, default: 0 }),
      publishedRev: int({ nullable: true }),
      idemKey: key({ length: 128, nullable: true }),
      createdBy: key({ length: 64 }),
      createdAt: ms({ nullable: false }),
      updatedAt: ms({ nullable: false }),
      publishedAt: ms({ nullable: true }),
      stoppedAt: ms({ nullable: true }),
      publishedSpec: text({ nullable: true }),
      publishedInputSha: key({ length: 64, nullable: true }),
      drift: text({ nullable: true }),
      syncedAt: ms({ nullable: true }),
      learnings: text({ nullable: true }),
      quietAt: ms({ nullable: true }),
      recentStats: text({ nullable: true }),
      insights: text({ nullable: true }),
      origin: text({ nullable: true }),
      abStartedAt: ms({ nullable: true }),
      abWonAt: ms({ nullable: true }),
      abEnd: text({ nullable: true }),
    },
    indices: [
      { name: "uq_onsite_messages_idem", columns: ["idemKey"], unique: true },
      { name: "idx_onsite_messages_profile", columns: ["workspaceId", "profileAssetId"] },
      { name: "idx_onsite_messages_status", columns: ["workspaceId", "status"] },
    ],
  });


  return [Users, AuthSessions, Workspaces, Memberships, Sessions, Runs,
    Messages, Events, Actions, ApiKeys, OAuthStates, Audit, Idempotency,
    InterruptedEffects, Spans, RunCommands, SessionMeta, SessionCommits, SessionOwners, AppInstalls, StoreListings, AppTokens, SessionReferences, SessionUiContext, McpUiResources, PublishLocks, Invites, EmailVerifications, SystemMeta, UserMemories, SessionDigests, HomeToday, DecisionReceipts, LearnItems, Suggestions, SuggestionHits, Onboarding, IntegrationUsage, QualityDaily, McpHealth, SkillEnvValues, SkillEnvConsents,
    Assets, AssetGrants, AssetPaths, AssetLinks, Notifications, AssetVersions, BlobHolders, AssetAgents, AssetSkills, AssetTools, AssetMcps, AssetProviders, AssetMemories,
    AssetPages, AssetFiles, AssetApps, AssetMessages, AssetTables, TableRows, AssetTemplates, AppBuilds, AssetEvalsets, AssetUiConfigs, EvalRuns, EvalResults, EvalPolicies, AssetIntegrations, IntegrationCredentials, AssetReviews, ReviewReviewers, ReviewResponses, SessionReads,
    AssetOntologies, OntoVersions, OntoObjects, OntoLinks, OntoExtensions, OntoObjectVersions, OntoViolations,
    OntoIdentities, OntoSyncStates, OntoSyncRuns, OntoQuarantine, OntoConsents, OntoSuppressions,
    ScheduledJobs, OntoOwners, OntoRules, OntoRuleStates, OntoRuleRuns, OntoGaps, OntoAliases, Automations, AutomationRuns,
    Forms, FormVersions, FormResponses, FormReports, FormShopifySync, LandingPages, LandingPageVersions, LandingPageStats, LandingPageBlockConfigs, ModuleMedia, ModuleRevisions, LpComponents, LandingPageComponents, Plans, PlanCandidates, AssetDesignSpecs, PtengineProfiles, Domains, DomainClaims, AbTests, OnsiteMessages,
    OAuthClients, OAuthRequests, OAuthCodes, OAuthGrants, OAuthTokens, McpConfirmations,
    BillingSubscriptions, CreditBalances, CreditGrants, CreditLedger, UsageEvents, ModelPrices, BillingInvoices, TrialClaims, BillingCatalog, RateWindows, SessionUploads];
}
