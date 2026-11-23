/**
 * 会话内容区（从 ConversationPage 抽出，spec §7.2–§7.5）：消息轮次、Agent 署名、步骤组、文本、审批卡、
 * 提示与错误、资产卡片、"正在思考"、空状态。页面（variant="page"）和 M2 编辑器的调试窄栏（"panel"）共用。
 * 两者只在两处不同：容器宽度与留白（variant），以及资产的打开方式（onOpenArtifact 由调用方决定）。
 * 滚动容器不在这里：调用方包一层可滚动的容器，贴底跟随（useStickToBottom）与运行状态条
 * 都挂在那一层上。数据由 useConversation 的 transcript 字段给出，原样展开即可。
 */
import { DecisionsInline } from "@/features/decisions/Lists";
import { McpNoticeLine } from "./McpNoticeLine";
import { ModelNoticeLine } from "./ModelNoticeLine";
import { SyncDoneNote } from "./SyncDoneNote";
import { SyncFollowLine } from "@/features/ontology/SyncFollowLine";
import { syncFollowTypes, syncSupersededTurns } from "@/features/ontology/syncModel";
import { SyncSupersededContext } from "@/features/cards/syncSuperseded";
import { Fragment, memo, useMemo, useRef } from "react";
import type { AgentAvatar as AvatarValue } from "../../../shared/agent-avatar.ts";
import type { AgentConfig, Resource, ArtifactConfig } from "../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import type { DetectedArtifact } from "@/lib/artifact";
import { cn } from "@/lib/utils";
import { ApprovalCard, ExpiredApprovalCard, reviseMode } from "./ApprovalCard";
import { connectionNeeds, integrationCards } from "./model";
import type { ApprovalSummary } from "./approvalSummary";
import { ArtifactCard } from "./ArtifactCard";
import { stepCards, type StepCardEnv } from "../cards/registry";
import { OntologyPublishedCard } from "../ontology/PublishInChat";
import { InlineAppView } from "../ui-host/InlineAppView";
import { appUiOf } from "../ui-host/inline";
import { CardView } from "../cards/CardView";
import { SupersededCard } from "../cards/SupersededCard";
import { QuestionCard, type AnswerOutcome, type Question, type QuestionResult } from "../cards/QuestionCard";
import { CardEnvContext, useCardEnv, type CardEnv } from "../cards/CardImage";
import { ReviewResultCard } from "../reviews/ReviewResultCard";
import { ReviewStatusLine } from "../reviews/ReviewStatusLine";
import type { SessionReview } from "../reviews/types";
import type { CardActionState } from "../../../shared/card-action";
import type { CardDetails } from "../../../shared/cards/types";
import { cardToMarkdown } from "../../../shared/cards/text";
import type { OpenArtifact } from "./ArtifactSplit";
import type { ApprovalDecision } from "./flows";
import type { ReferenceRef } from "./references";
import { AgentByline, AssistantText, UserMessage } from "./Messages";
import { SourcesLine } from "./SourcesLine";
import type { SourceRef } from "../../../shared/sources";
import { EndedStatus, LiveStatus, ReasoningLine } from "./RunStatus";
import { CardPlaceholder } from "../cards/CardPlaceholder";
import type { RunActivity } from "./runActivity";
import { isInternalNotice, serverText } from "./serverText";
import { InterruptedItem, NoticeLine, PublishFailedCard, ReconnectingLine, RuleNoteItem, RunErrorItem, SubagentReportItem } from "./Notices";
import { publishFailureReason } from "./publishFailure";
import { StepGroup } from "./Steps";
import { WorkCard, WorkThinking, workTitle } from "./WorkCard";
import { isExpiredStep, turnStepsInOrder, workLayout, type BodyItem } from "./workLayout";
import { answerUngrounded, poolsByTurn, type NumberPool } from "./answerGrounding";
import { Assumptions } from "./Assumptions";
import { sampleNextSteps, turnAssumptions, turnSteps } from "./assumptionView";
import type { PendingApproval, Step, Turn, TurnItem } from "./types";
import { MessageBoundary } from "@/components/Boundary";
// Turn 变量在这里惯用名 t，翻译函数改名 tr（静态检查同样认 tr）
import { joinList, t as tr } from "@/lib/i18n";
import { guardNotices as noticesOfGuard, limitedSummary } from "../../../shared/run-guard";
import type { RunGuard } from "../../../shared/types";
import { scrollMotion } from "@/lib/motion";
import type { FastAnswerInfo, FastNextStep } from "../../../shared/fast-answer";
import { NextSteps } from "./NextSteps";
import { ConnectOfferBar, OfferIntegrationCards } from "./ConnectOfferBar";
import { OnboardingNote } from "@/features/onboarding/OnboardingNote";
import { reaskedLater, SuggestionLine, visibleConnectOffers } from "./SuggestionLine";
import type { SuggestionLineView } from "../../../shared/suggestions";
import { CorrectionBar, correctionOffer, type CorrectionOffer } from "./CorrectionBar";
import { splitUserContent } from "../../../shared/references";
import { WriteGapBar, writeGapsOf } from "./WriteGapBar";
import { SkillEnvBar, skillEnvGapsOf } from "./SkillEnvBar";
import type { ConnectOffer } from "../../../shared/connect-first";

// 同一份 runs.guard 给同一个数组：TurnView 是 memo 的，每次渲染新建数组会让所有轮次重渲染
const noticeCache = new WeakMap<RunGuard, readonly string[]>();
const NO_NOTICES: readonly string[] = [];
function guardNotices(g: RunGuard | undefined): readonly string[] {
  if (!g) return NO_NOTICES;
  let v = noticeCache.get(g);
  if (!v) noticeCache.set(g, (v = noticesOfGuard(g)));
  return v;
}

/** 本会话的资产，按卡片位置分好（spec §7.5）：挂在步骤下的按 id 查；消息里识别出的按文本项 id 查；其余放末尾。 */
export type ConversationArtifacts = {
  sessionArtifacts: Resource[];
  byId: Map<string, Resource>;
  /** 已落库文本项 id → 从中识别出的资产（流式文本不参与识别） */
  inText: Map<string, DetectedArtifact>;
  /** 找不到归属消息的资产（旧数据），放在会话末尾 */
  orphans: Resource[];
  /** 页面正文还在按需加载：这期间不判断「已保存」，免得把已保存的页面又显示成可保存 */
  loading?: boolean;
};

/** 一轮所属运行的结果（GET /sessions/:id 的 runs[]） */
/** durationMs 不算等你的时间；waitedMs 是等你确认 / 回答的时间（「另等你 N」） */
export type TurnRunInfo = { status: string; durationMs: number | null; reasoningMs: number; waitedMs?: number; guard?: RunGuard; /** 用 Kumi 模型扣的毫积分（计费 B8：「约 X 积分」） */ credits?: number; /** 用到的本体、资产、记忆（回答上方「用到：」，SourcesLine） */ sources?: SourceRef[]; /** 单指标问数的快速通道：首张卡片的时间、回答下面的下一步（shared/fast-answer.ts） */ fast?: FastAnswerInfo; /** 问到没接的平台：回答下面的「连接 X」「上传表格」（shared/connect-first.ts） */ connectOffer?: { offers: ConnectOffer[] }; /** 这一轮碰到的「建议补上」的进展（缺什么自己提，shared/suggestions.ts） */ suggestions?: SuggestionLineView[] };

/** waitingFor：这一步只有发起人能确认、而我不是他时，他的名字（卡片上写「等待 <名字> 确认」，不给按钮） */
export type ApprovalView = { source: string | null; label: string; timeoutSeconds: number; summary?: ApprovalSummary | null; waitingFor?: string | null };

/** useConversation 给出的内容区数据 */
export type TranscriptData = {
  turns: Turn[];
  agent?: Resource<AgentConfig>;
  /** 每一轮由谁回答（会话里 @ 点名时按运行的 Agent，见 mentionAgents.ts 的 responderOf）；不给时用 agent */
  bylineOf?: (turn: Turn) => { name: string; color?: string; avatar?: AvatarValue; kumi?: boolean; mentioned: boolean } | null;
  /** 用户气泡上「@ Y」的显示：Agent 现在的名字与颜色、是否已经看不到 */
  mentionView?: (m: { id: string; name: string }) => { name: string; color?: string; avatar?: AvatarValue; gone?: boolean };
  canEdit: boolean;
  /** 能改 Agent 配置（审批卡的「以后自动允许」）；成员能运行但不能改配置（K-23） */
  canConfigure?: boolean;
  /** 能管理连接（工作空间所有者）：MCP 用到时连不上的提醒里给「重新授权」 */
  canManageConnections?: boolean;
  /** 审批卡的「以后自动执行」：不给 = canConfigure。Kumi 会话按人生效，成员以上都有（UX 审查 #17） */
  canAutoApprove?: boolean;
  running: boolean;
  /**
   * 正在进行的这次运行（最后一轮）：当前阶段（署名后面的状态行、计时、说明）与推理累计时长。
   * 发送的瞬间就有（activity 是「正在思考…」），运行结束后为 null。docs/ui-patterns.md「运行中与等待」
   */
  liveRun?: { activity: RunActivity | null; reasoningMs: number; /** 运行开始时刻与等你的时间（工作卡片右上角的用时，不算等你的时间） */ startedAt?: number | null; waitedMs?: number; waitingSince?: number | null } | null;
  /** 每一轮所属运行的结果：失败 / 停止写在署名后面，完成的总用时写在最后一段回复的操作行，推理时长写在署名下面 */
  runInfo?: (turn: Turn) => TurnRunInfo | undefined;
  artifacts: ConversationArtifacts;
  /** 本页面这次订阅里实时见过的步骤 id：它们产出的资产可能还没随 bootstrap 刷新回来（M5） */
  liveStepIds: ReadonlySet<string>;
  /** 审批卡的来源、标题里的工具名、超时（I1：来源按 agentId 判断） */
  approvalView: (a: PendingApproval) => ApprovalView;
  /** 提问卡在等别人回答（只有运行发起人能回答）：他的名字；我自己的为 null */
  questionWaitingFor?: (q: { requestedBy?: { id: string; name: string } }) => string | null;
  onDecide: (a: PendingApproval, d: ApprovalDecision) => Promise<void>;
  /** 自动规则会话里「撤回」一次自动执行（本体 P1 N6）；undefined：不给按钮（查看者、已归档） */
  onUndoRule?: (ruleId: string, runId: string, objectId: string) => Promise<void>;
  /** 用同一段输入重新发起一次运行；只挂在最后一轮的运行错误上。undefined：不能重试 */
  onRetry?: () => void;
  /** 事件连接中断后重新连接 */
  onReconnect: () => void;
  /** 被中断的运行上的「继续」（F8）；undefined：不给按钮（查看者、运行中、发送中） */
  onContinue?: () => void;
  /** 「需要连接」卡片连上后的「重试这一步」：让 Agent 重新执行刚才因为没连接而失败的那一步（K-13） */
  onRetryConnected?: (integrationName: string) => void;
  /** 发布应用失败卡片的「重试」（K-37）：让 Agent 检查原因、修正后重新发布 */
  onRetryPublish?: () => void;
  /** 把一句话作为下一条消息发出（「已发布，现在就可以问」卡上的建议问题）；undefined：现在不能发 */
  onAsk?: (text: string) => void;
  /** 建议问题现在不能点的原因（正在运行时「这一轮做完后就能点」） */
  askBlocked?: string;
  /** 事件连接正在自动重连（F1）：显示一行安静的"重新连接中…" */
  reconnecting?: boolean;
  /** 已归档的会话不能发起运行，也就不显示分支操作（评审 I1） */
  archived?: boolean;
  /** 分支操作（spec Phase 5）。undefined：不显示对应控件（查看者、调试窄栏） */
  onRegenerate?: (turn: Turn) => void;
  onEditResend?: (turn: Turn) => void;
  onSwitchBranch?: (targetId: string) => void;
  onLabel?: (turn: Turn) => void;
  /** 用户消息里图片的可显示地址（按条目 id + 内容块 index），没有则显示占位 */
  imageSrc?: (entryId: string, index: number) => string | undefined;
  /** 用户消息里图片附件的可显示地址（按 upload id），没有则显示占位 */
  fileSrc?: (uploadId: string) => string | undefined;
  /** 下载用户消息里的附件 */
  onDownloadFile?: (uploadId: string, name: string) => void;
  /** 用户消息里引用的资产还看不看得到：false = 已删除或无权（灰色、不可打开）；undefined = 还不知道 */
  referenceAvailable?: (assetId: string) => boolean | undefined;
  /** 打开用户消息里引用的资产 */
  onOpenReference?: (r: ReferenceRef) => void;
  /** 下载保存到资产库的文件资产 */
  onDownloadAsset?: (assetId: string, name: string) => void;
  /** 把一条 Agent 回复存成资产（entryId = 会话条目 id）；undefined 时不显示 */
  onSaveMessage?: (entryId: string, name?: string) => void;
  /** 回答下面的「这条回答不对」（试点的反馈通道，会话页才给） */
  answerFeedback?: boolean;
  /** 评估这次回答 / 加入评估集（有编辑权限、会话页才给） */
  onEvalRun?: (runId: string, answer: string, mode: "evaluate" | "addToSet") => void;
  /** 已经存进资产库的消息：entryId → assetId（存过的显示「已保存」，点了打开它） */
  savedMessages?: ReadonlyMap<string, string>;
  /** 卡片上的 reply 按钮（交互卡片 §3.6）：把卡片状态连同按钮发给 Agent；undefined 时卡片只读 */
  onCardAction?: (stepId: string, actionId: string, state: CardActionState) => Promise<boolean>;
  /** 回答 Agent 的提问（ask_user）；undefined 时提问卡只读 */
  onAnswer?: (actionId: string, body: { values: Record<string, unknown>; pending?: string[] } | { skipped: true }) => Promise<AnswerOutcome>;
  /** 卡片里外链图片经服务端代取要用会话 id */
  sessionId?: string;
  /** 各张卡片的评审状态（卡片下方「评审中 · n/total」），按 stepId */
  reviews?: ReadonlyMap<string, SessionReview>;
  /** 卡片的「发起评审」（review 按钮与 ⋯ 菜单）；undefined 时不显示 */
  onRequestReview?: (stepId: string, title: string) => void;
};

export type TranscriptProps = TranscriptData & {
  /** page：会话页，居中限宽 720px；panel：M2 编辑器的调试窄栏，随父容器宽度 */
  variant: "page" | "panel";
  /** 正在查看的资产内容（它的卡片标"正在查看"） */
  activeArtifact?: string | null;
  onOpenArtifact: (a: OpenArtifact) => void;
  /** 关掉分栏（预览卡在打开时的「关闭预览」，UX 审查 #21） */
  onCloseArtifact?: () => void;
  /** 空会话里显示的开场问题（走查 K-17）：点了填进输入框；不传就不显示 */
  starters?: string[];
  onStarter?: (text: string) => void;
};

/** 一条内容渲染不出来时（MessageBoundary 的兜底）给用户看的原文 */
export function rawTextOf(i: TurnItem): string {
  switch (i.type) {
    case "text":
      return i.markdown;
    case "notice":
    case "interrupted":
    case "rule_note":
    case "subagent_report":
      return i.text;
    case "error":
      return i.message;
    case "steps":
      return i.steps.map((s) => `${s.name}${s.argsSummary ? ` · ${s.argsSummary}` : ""}`).join("\n");
    case "approvals":
      return i.approvals.map((a) => `${a.name} ${JSON.stringify(a.args ?? {})}`).join("\n");
    case "card": {
      const d = cardDetailsOf(i.step);
      return d ? cardToMarkdown(d.card) : i.step.name;
    }
    case "question":
      return i.pending?.title ?? i.step?.name ?? "";
    case "app":
      return i.step.result ?? i.step.name;
    case "review_result":
      return i.result.card;
    case "ontology_published":
      return [i.data.name, ...i.data.questions].join("\n");
    case "onboarding":
      return i.data.text;
  }
}

/** show_card 步骤的卡片（details.kind=card 且没出错）；没有就返回 null */
export function cardDetailsOf(s: { status: string; details?: unknown }): CardDetails | null {
  const d = s.details as CardDetails | undefined;
  return s.status === "done" && d && d.kind === "card" && d.card ? d : null;
}

const bytesOf = (s: string) => new Blob([s]).size;
const contentOf = (r: Resource) => (r.data as { content: string }).content;

const LAYOUT = {
  page: "mx-auto w-full max-w-[720px] gap-6 px-6 py-6",
  panel: "w-full gap-5 px-4 py-4",
} as const;

/** TurnView 调用的回调：Transcript 里包成引用稳定、总是调用最新 props 的版本，memo 才不会被每次渲染新建的闭包打破 */
type TurnCallbacks = {
  openArtifact: (a: OpenArtifact) => void;
  closeArtifact: () => void;
  approvalView: (a: PendingApproval) => ApprovalView;
  questionWaitingFor: (q: { requestedBy?: { id: string; name: string } }) => string | null;
  decide: (a: PendingApproval, d: ApprovalDecision) => Promise<void>;
  retry: () => void;
  reconnect: () => void;
  regenerate: (t: Turn) => void;
  editResend: (t: Turn) => void;
  switchBranch: (targetId: string) => void;
  label: (t: Turn) => void;
  downloadFile: (uploadId: string, name: string) => void;
  openReference: (r: ReferenceRef) => void;
  downloadAsset: (assetId: string, name: string) => void;
  continueRun: () => void;
  retryConnected: (integrationName: string) => void;
  retryPublish: () => void;
  ask: (text: string) => void;
  undoRule?: (ruleId: string, runId: string, objectId: string) => Promise<void>;
  saveMessage?: (entryId: string, name?: string) => void;
  evalRun?: (runId: string, answer: string, mode: "evaluate" | "addToSet") => void;
  /** 回答下面给「这条回答不对」 */
  feedback?: boolean;
  cardAction?: (stepId: string, actionId: string, state: CardActionState) => Promise<boolean>;
  answer?: (actionId: string, body: { values: Record<string, unknown>; pending?: string[] } | { skipped: true }) => Promise<AnswerOutcome>;
  requestReview?: (stepId: string, title: string) => void;
};

type TurnViewProps = {
  turn: Turn;
  isLast: boolean;
  /** 到这一轮为止的出处池（回答里的数有没有出处，answerGrounding.ts） */
  numbers?: NumberPool;
  agent?: Resource<AgentConfig>;
  /** 这一轮的署名（基本类型，保持 memo 有效） */
  bylineName?: string;
  bylineColor?: string;
  /** 头像对象来自资源表，资源不变时引用不变，不破坏 memo */
  bylineAvatar?: AvatarValue;
  bylineKumi?: boolean;
  bylineMentioned?: boolean;
  /** 用户气泡上「@ Y」 */
  mentionName?: string;
  mentionColor?: string;
  mentionAvatar?: AvatarValue;
  mentionGone?: boolean;
  canEdit: boolean;
  canConfigure: boolean;
  /** 这一轮纠正了口径 / 叫法：回答下面问「下次也按这个算？」（只给最后一轮，CorrectionBar） */
  correction?: CorrectionOffer | null;
  canManageConnections?: boolean;
  canAutoApprove?: boolean;
  branchOps: boolean;
  running: boolean;
  artifacts: ConversationArtifacts;
  liveStepIds: ReadonlySet<string>;
  activeArtifact?: string | null;
  imageSrc?: TranscriptData["imageSrc"];
  fileSrc?: TranscriptData["fileSrc"];
  referenceAvailable?: TranscriptData["referenceAvailable"];
  canOpenReference: boolean;
  /** 对应回调是否存在（存在与否决定控件显不显示；调用走 cb） */
  canSwitch: boolean;
  canEditResend: boolean;
  canLabel: boolean;
  canRegenerate: boolean;
  canRetry: boolean;
  canDownloadFile: boolean;
  canContinue: boolean;
  canRetryConnected: boolean;
  /** 能把建议问题作为下一条消息发出；不能时的原因 */
  canAsk: boolean;
  askBlocked?: string;
  savedMessages?: ReadonlyMap<string, string>;
  /** 最后一轮正在进行的运行的当前阶段（其余轮次不给，保持 memo） */
  activity?: RunActivity | null;
  /** 推理累计时长：实时的与落库的取大的 */
  reasoningMs?: number;
  /** 正在进行的运行从什么时候开始、等了你多久（工作卡片的用时；只给最后一轮） */
  liveStartedAt?: number | null;
  liveWaitedMs?: number;
  liveWaitingSince?: number | null;
  /** 这一轮的运行结束了但没完成：failed 没能完成 · stopped 已停止 · limited 达到上限、收尾轮给出了总结（运行保护） */
  ended?: "failed" | "stopped" | "limited";
  /** 运行保护的提示（runs.guard，重新打开会话时补上；这一轮已经有同样的提示时不重复） */
  guardNotices?: readonly string[];
  /** 这一轮运行的总用时（运行结束后；不算等你的时间） */
  durationMs?: number | null;
  /** 这一轮运行里等你确认 / 回答的时间：「用时」的悬停提示写「另等你 N」 */
  waitedMs?: number;
  /** 这一轮运行用 Kumi 模型扣的毫积分：最后一段回复旁写「约 X 积分」（计费 B8） */
  credits?: number;
  /** 这一轮用到的出处（回答上方「用到：」）：同一份数组（运行结束前每次事件换一份，结束后来自会话详情） */
  sources?: SourceRef[];
  /** 快速通道给的下一步（同一份数组：来自会话详情或运行事件） */
  nextSteps?: readonly FastNextStep[];
  /** 问到没接的平台时给的「连接 X」「上传表格」（同一份数组：来自会话详情或运行事件） */
  connectOffers?: readonly ConnectOffer[];
  /** 这一轮碰到的「建议补上」的进展（同一份数组：来自会话详情） */
  suggestions?: readonly SuggestionLineView[];
  /** 这一轮的原问题后面已经又问过一次（点过「重新回答」）：不再给「重新回答」 */
  reasked?: boolean;
  /** 这一轮走的是单指标问数的快速通道：工作卡片做完后只留一个小勾（WorkCard compact） */
  fast?: boolean;
  reviews?: ReadonlyMap<string, SessionReview>;
  cb: TurnCallbacks;
};

/**
 * 一轮对话（F6：React.memo）。turn 来自 stabilizeTurns，内容没变时是同一个对象；其余 props 都是基本类型或稳定引用。
 * 流式输出时只有最后一轮重新渲染，更早的轮次（以及它们的 Markdown）不再每个 token 都重算一遍。
 */
const TurnView = memo(function TurnView(v: TurnViewProps) {
  const { turn: t, agent, canEdit, artifacts, cb, branchOps } = v;
  const { sessionId } = useCardEnv();
  // 「重新生成」放在最后一段回复的操作行里（日文评审 #13）；这一轮没有文字回复（只有步骤）时单独一行
  const canRegen = v.isLast && !!t.user && branchOps && v.canRegenerate && t.items.some((i) => i.type === "text" || i.type === "steps");
  const needs = connectionNeeds(t);
  const writeGaps = useMemo(() => writeGapsOf(t), [t]);
  // 已经补上的平台（缺什么自己提）：回答下面不再写「X 的数据还没接入」
  const connectOffers = useMemo(() => visibleConnectOffers(v.connectOffers, v.suggestions), [v.connectOffers, v.suggestions]);
  const skillEnvGaps = useMemo(() => skillEnvGapsOf(t), [t]);
  const cards = integrationCards(t);
  // 工作卡片（workLayout.ts）：最终回答之前的过程话与工具步骤合成一张卡片；正文按 layout.body 的顺序渲染
  const layout = useMemo(() => workLayout(t, v.ended), [t, v.ended]);
  const syncFollow = useMemo(() => syncFollowTypes(turnStepsInOrder(t)), [t]);
  const work = layout.card;
  // 按先后分的段（workLayout「分段」）：多段时每段的标题是这段做了什么、用时是这段的；活动、计时、运行详情只给最后一段
  const segments = layout.segments;
  const multi = segments.length > 1 || !!layout.pending;
  // 最终回答的最后一段：操作行（时间、复制、存到资产库、重新生成、加入评估集）只挂在它上面，一轮一次
  const lastTextId = layout.answerIds.at(-1);
  // 「我替你做了这些选择」（feat/trust-explain）：这一轮 compute_metric / resolve_entity 替用户做的选择，放在最终回答（没有文字时第一张卡片）上面；
  // 只在最后一轮、运行结束、能发消息时给「改」（替用户发一句「按 xx 重算」）
  const assumptions = useMemo(() => turnAssumptions(turnSteps(t.items)), [t.items]);
  // 卡片先出（单指标问数的快速通道）时，选择块跟卡片一起出现、挂在卡片上面：等运行结束才插进去，卡片会在说明写完的那一刻往下跳。
  // 运行中只挂在卡片上；没有卡片时照旧等回答写完再挂在回答上面
  const assumeAt = assumptions.length ? layout.body.find((i) => i.type === "card" || (!t.running && layout.answerIds.includes(i.id)))?.id : undefined;
  const assumeAsk = v.isLast && !t.running && !v.running && v.canAsk ? cb.ask : undefined;
  // 下一步：快速通道给的，加上排名只比了有意义的样本时「看 N 个没有转化的」（UX 北极星 ⑤：排除之后不静默，给出看它们的那一步）
  const nextSteps = useMemo(() => {
    const extra = sampleNextSteps(assumptions);
    const base = v.nextSteps ?? [];
    // 确认卡过期、后来也没再提交的那一步：给「重新提交」（与过期卡上的「重新发起」同一句话；过期卡还在这一轮里时不重复给）
    const expired = layout.card?.expired ? layout.card.rows.flatMap((r) => r.steps).filter(isExpiredStep).at(-1) : undefined;
    const liveExpired = t.items.some((i) => i.type === "approvals" && i.approvals.some((a) => a.expired));
    const resubmit: FastNextStep[] = expired && !liveExpired ? [{ label: tr("重新提交"), prompt: tr("确认过期了：请用刚才的内容重新提交「{name}」，我来确认。", { name: expired.name }) }] : [];
    // 回答里声明的下一步（{{next:…}}，乔布斯评审 P1-7）：按钮由结构声明，点了就是用户说这句话；和系统给的按名字去重，合计最多 3 个
    // 这一轮的改动因为能读不能改被拦（WriteGapBar）：唯一能走的下一步是「开启写权限」——模型自己写的下一步（「开启写入权限」「先只暂停其中一个」）不是重复就是走不通，不显示
    const declared: FastNextStep[] = writeGaps.length ? [] : layout.answerNext.map((label) => ({ label, prompt: label }));
    const steps: FastNextStep[] = [];
    for (const x of [...declared, ...base, ...extra]) if (!steps.some((y) => y.label === x.label)) steps.push(x);
    return [...resubmit, ...steps.slice(0, 3)];
  }, [assumptions, v.nextSteps, layout.card, layout.answerNext, t.items, writeGaps]);
  // 回答里在取到的结果里找不到出处的数（自己加总、估算、沿用往期对话的数；真实复测 r5 q4b）：回答下面一行提醒
  const ungrounded = useMemo(() => (t.running ? [] : answerUngrounded(layout.answerMarkdown, v.numbers)), [t.running, layout.answerMarkdown, v.numbers]);
  // 这一轮的回答者：运行保护提示的主语（UX 审查 #7）
  const who = v.bylineName ?? agent?.name ?? "Kumi";
  // 运行保护的提示（重新打开会话时按 runs.guard 补上；事件流里已经有同一句时不重复）。
  // 纯内部机制的（提醒 Kumi 提问、收尾…）不进转录，只在最后一组步骤的运行详情里（展开后）列出
  const guardTexts = (v.guardNotices ?? []).filter((text) => !t.items.some((i) => i.type === "notice" && i.text === text));
  const guardLines = guardTexts.filter((text) => !isInternalNotice(text)).map((text) => <NoticeLine key={"guard-" + text} tone="info" text={text} who={who} />);
  const internalNotes = [...t.items.flatMap((i) => (i.type === "notice" && isInternalNotice(i.text) ? [i.text] : [])), ...guardTexts.filter(isInternalNotice)].map((text) => serverText(text, who));
  const lastStepsId = [...t.items].reverse().find((i) => i.type === "steps")?.id;
  const isSaved = (content: string) => !!artifacts.loading || artifacts.sessionArtifacts.some((r) => contentOf(r) === content);
  const card = (title: string, content: string, key: string) => (
    <ArtifactCard
      key={key}
      title={title}
      bytes={bytesOf(content)}
      saved={isSaved(content)}
      active={v.activeArtifact === content}
      onOpen={() => cb.openArtifact({ title, content })}
    />
  );
  const stepEnv: StepCardEnv = {
    isLast: v.isLast,
    turnRunning: t.running,
    running: v.running,
    canEdit,
    canConfigure: v.canConfigure,
    canRetry: v.canRetryConnected,
    activeArtifact: v.activeArtifact,
    artifacts,
    liveStepIds: v.liveStepIds,
    integrations: cards,
    needs,
    openArtifact: cb.openArtifact,
    closeArtifact: cb.closeArtifact,
    downloadAsset: cb.downloadAsset,
    retryConnected: cb.retryConnected,
    retryPublish: cb.retryPublish,
    ...(v.canAsk ? { ask: cb.ask } : {}),
    ...(v.askBlocked ? { askBlocked: v.askBlocked } : {}),
  };
  const cardView = (s: Step, details: CardDetails) => {
    const review = v.reviews?.get(s.id);
    return (
      <CardView
        details={details}
        onAction={canEdit && cb.cardAction ? (actionId, state) => cb.cardAction!(s.id, actionId, state) : undefined}
        onSave={cb.saveMessage && s.resultEntryId ? (name) => cb.saveMessage!(s.resultEntryId!, name) : undefined}
        saved={!!(s.resultEntryId && v.savedMessages?.has(s.resultEntryId))}
        // 同一张卡片同时只有一张进行中的评审单
        onRequestReview={canEdit && cb.requestReview && review?.status !== "open" ? () => cb.requestReview!(s.id, details.card.title) : undefined}
        question={canEdit && t.user ? splitUserContent(t.user.text).text.trim() || undefined : undefined}
      />
    );
  };
  // 步骤组在这一轮结束、或者后面已经有内容（开始出文字、卡片）时收起
  const settledAt = (id: string) => !t.running || t.items.findIndex((x) => x.id === id) < t.items.length - 1;
  const renderItem = (i: BodyItem) => {
    switch (i.type) {
      case "work": {
        const seg = segments[i.segment];
        const last = i.segment === segments.length - 1;
        return (
          <WorkCard
            key={i.id}
            card={seg}
            task={t.task}
            who={who}
            summary={multi ? seg.summary : undefined}
            durationMs={multi ? (seg.durationMs ?? null) : v.durationMs}
            activity={last ? v.activity : null}
            liveStartedAt={last ? v.liveStartedAt : null}
            liveWaitedMs={last ? v.liveWaitedMs : 0}
            liveWaitingSince={last ? v.liveWaitingSince : null}
            notes={last && internalNotes.length ? internalNotes : undefined}
            compact={v.fast && !multi}
          />
        );
      }
      case "superseded": {
        // 被同一张卡片替换掉的几张：一条「已被下面的卡片取代」，点开是每一张（不删除，审计要看得到）
        const titles = [...new Set(i.cards.map((c) => cardDetailsOf(c.step)?.card.title ?? ""))];
        return (
          <div key={i.id} data-step-ids={i.cards.map((c) => c.step.id).join(" ")}>
            <SupersededCard title={titles.length === 1 ? titles[0] : ""} count={i.cards.length}>
              {i.cards.map((c) => (
                <div key={c.id} data-step-id={c.step.id}>
                  {cardView(c.step, cardDetailsOf(c.step)!)}
                </div>
              ))}
            </SupersededCard>
          </div>
        );
      }
      case "step_outputs":
        // 收进卡片的步骤产出的资产、预览、集成卡片：留在正文原来的位置
        return <Fragment key={i.id}>{stepCards(i.steps, stepEnv)}</Fragment>;
      case "steps":
        return (
          <Fragment key={i.id}>
            <StepGroup steps={i.steps} settled={settledAt(i.id)} notes={!work && i.id === lastStepsId && internalNotes.length ? internalNotes : undefined} />
            {stepCards(i.steps, stepEnv)}
          </Fragment>
        );
      case "app": {
        // 应用工具的界面（交互卡片 §5.5）
        const d = appUiOf(i.step);
        if (!d) return <StepGroup key={i.id} steps={[i.step]} settled={settledAt(i.id)} />;
        return (
          <div key={i.id} data-step-id={i.step.id}>
            <InlineAppView stepId={i.step.id} details={d} args={i.step.args} autoLoad={i.autoLoad} />
          </div>
        );
      }
      case "card": {
        const s = i.step;
        const details = cardDetailsOf(s);
        // 卡片还在生成：先占好卡片的位置（标题 + 按类型的固定高度），出来后原地换成卡片，下面的内容不被推开
        if (!details && s.status === "running") return <CardPlaceholder key={i.id} stepId={s.id} args={s.args} />;
        // 被退回、Kumi 随后又做了一次（或还在处理）：中途失败不单独挂出来（没有工作卡片的轮次；有卡片时已收进卡片）
        if (!details && s.status === "error" && layout.outcomes.get(s.id) !== "final") return null;
        // 出错或被停止：按普通步骤显示（失败原因在步骤里）
        if (!details) return <StepGroup key={i.id} steps={[s]} settled={settledAt(i.id)} />;
        const review = v.reviews?.get(s.id);
        const view = cardView(s, details);
        return (
          <div key={i.id} data-step-id={s.id}>
            {i.superseded ? <SupersededCard title={details.card.title}>{view}</SupersededCard> : view}
            {review && <ReviewStatusLine review={review} />}
          </div>
        );
      }
      case "question": {
        // 提问：等回答时是表单（pending 来自 input_required），回答后从工具结果的 details 收起成「你的回答」
        const d = i.step?.details as { kind?: string; status?: QuestionResult["status"]; values?: Record<string, unknown>; pending?: string[]; replied?: boolean } | undefined;
        const args = (i.step?.args ?? {}) as Partial<Question>;
        const q: Question = i.pending
          ? { actionId: i.pending.actionId, title: i.pending.title, description: i.pending.description, form: i.pending.form, submitLabel: i.pending.submitLabel, allowSkip: i.pending.allowSkip, source: i.pending.source, ...(i.pending.from ? { from: i.pending.from } : {}) }
          : { title: String((d as any)?.title ?? args.title ?? ""), description: (d as any)?.description ?? args.description, form: ((d as any)?.form ?? args.form ?? { type: "object", properties: {} }) as Question["form"], allowSkip: true, ...((d as any)?.from ? { from: (d as any).from } : {}) };
        const result: QuestionResult | undefined = !i.pending && d?.kind === "question" && d.status && d.status !== ("awaiting_input" as never) ? { status: d.status, values: d.values as never, ...(d.pending?.length ? { pending: d.pending } : {}), ...(d.replied ? { replied: true } : {}) } : undefined;
        // 被系统按规则退回、Kumi 随后改好又问了一次（或还在处理）：中途失败不单独挂出来
        if (!i.pending && !result && i.step?.status === "error" && layout.outcomes.get(i.step.id) !== "final") return null;
        // 运行已结束、又没有结果（被中断）：按普通步骤显示
        if (!i.pending && !result && i.step && i.step.status !== "running") return <StepGroup key={i.id} steps={[i.step]} settled={settledAt(i.id)} />;
        // 只有运行发起人能回答（服务端 answerQuestion 同一条）：别人看到「等待 <名字> 回答」
        const waitingFor = i.pending ? cb.questionWaitingFor(i.pending) : null;
        return (
          <div key={i.id} {...(i.step ? { "data-step-id": i.step.id } : {})}>
            <QuestionCard question={q} result={result} canAnswer={canEdit && !!cb.answer && !waitingFor} waitingFor={waitingFor} onAnswer={cb.answer && q.actionId && !waitingFor ? (body) => cb.answer!(q.actionId!, body) : undefined} answerer={q.source ? undefined : (v.bylineName ?? v.agent?.name)} />
          </div>
        );
      }
      case "text": {
        const art = i.streaming ? null : (artifacts.inText.get(i.id) ?? null);
        const isAnswer = i.id === lastTextId;
        return (
          <Fragment key={i.id}>
            <AssistantText
              markdown={i.markdown}
              streaming={i.streaming}
              // 流式文字后面已经有卡片骨架（feat/card-speed）：这段不是最后一段，不给操作行占位——否则调用落库、文字定稿时卡片往上跳一行
              reserveActions={!(i.streaming && t.items.some((x) => x.type === "card" && t.items.indexOf(x) > t.items.indexOf(i)))}
              tokens={i.tokens}
              createdAt={i.createdAt}
              showTokens={canEdit}
              actions={isAnswer}
              copyText={isAnswer ? layout.answerMarkdown : undefined}
              // 有工作卡片时总用时写在卡片上（「6 步 · 2 分 40 秒」），回答下面不重复
              durationMs={isAnswer && !work && !t.running && v.durationMs != null && !v.ended ? v.durationMs : undefined}
              waitedMs={v.waitedMs}
              credits={i.id === lastTextId && !t.running ? v.credits : undefined}
              // 一条消息被工具调用分成几段时，文本项 id 是「条目 id-t序号」；存的是整条消息
              onSave={cb.saveMessage && !i.streaming && isAnswer ? () => cb.saveMessage!(i.id.replace(/-t\d+$/, "")) : undefined}
              saved={!!v.savedMessages?.has(i.id.replace(/-t\d+$/, ""))}
              onRegenerate={canRegen && i.id === lastTextId ? () => cb.regenerate(t) : undefined}
              // 只给每轮的最终回答（运行结束后）；评估的是整次运行（输入、回答、工具调用）
              onAddToEvalSet={cb.evalRun && i.runId && isAnswer && !(t.running) ? () => cb.evalRun!(i.runId!, layout.answerMarkdown, "addToSet") : undefined}
              // 试点的反馈通道：每轮的最终回答（运行结束后），附上回答的开头
              feedback={cb.feedback && i.runId && isAnswer && !t.running ? { runId: i.runId, answer: layout.answerMarkdown } : undefined}
            />
            {/* 问「现在有什么要我决定」：today_brief 带回了「等你处理」→ 回答下面是同一份清单（同一组按钮，拍板后页面与侧栏同步） */}
            {isAnswer && !t.running && turnHasDecisions(t) && <DecisionsInline />}
            {isAnswer && ungrounded.length > 0 && (
              <p data-ungrounded className="m-0 text-caption text-warn-fg">
                {tr("回答里的 {numbers} 在取到的结果里找不到出处，以卡片和「怎么算的」里的数为准", { numbers: joinList(ungrounded) })}
              </p>
            )}
            {art && card(art.title, art.content, `${i.id}-art`)}
          </Fragment>
        );
      }
      case "approvals":
        // M6：外面包一层带 key 的 Fragment——嵌套数组按位置隐式定 key，前面的项增减会让卡片重新挂载、丢掉填了一半的理由
        return (
          <Fragment key={i.id}>
            {i.approvals.map((a) => {
              const view = cb.approvalView(a);
              if (a.expired)
                return (
                  <ExpiredApprovalCard
                    key={a.actionId}
                    label={view.label}
                    onResubmit={v.canAsk && !v.running ? () => cb.ask(tr("确认过期了：请用刚才的内容重新提交「{name}」，我来确认。", { name: view.label })) : undefined}
                  />
                );
              return (
                <ApprovalCard
                  key={a.actionId}
                  approval={a}
                  source={view.source}
                  label={view.label}
                  summary={view.summary}
                  timeoutSeconds={view.timeoutSeconds}
                  canEdit={canEdit}
                  waitingFor={view.waitingFor ?? null}
                  canAutoApprove={v.canAutoApprove ?? v.canConfigure}
                  // Kumi 会话：「以后自动执行」只对自己生效（UX 审查 #17）
                  autoApproveNote={agent?.data.system === "kumi" ? tr("只对你自己的会话生效") : undefined}
                  answerer={who}
                  // 「不，改成…」：挂起的确认（没有运行在等）要能替用户说一句才给（reviseMode）
                  canRevise={reviseMode(a, v.canAsk) !== null}
                  onDecide={(d) => cb.decide(a, d)}
                />
              );
            })}
          </Fragment>
        );
      case "review_result":
        return <ReviewResultCard key={i.id} result={i.result} />;
      case "subagent_report":
        return <SubagentReportItem key={i.id} agent={i.agent} status={i.status} text={i.text} />;
      case "ontology_published":
        return <OntologyPublishedCard key={i.id} data={i.data} onAsk={v.canAsk ? cb.ask : undefined} askBlocked={v.askBlocked} />;
      case "onboarding":
        return <OnboardingNote key={i.id} id={i.id} data={i.data} onAsk={v.canAsk && !v.running ? cb.ask : undefined} />;
      case "rule_note":
        return <RuleNoteItem key={i.id} text={i.text} msg={i.msg} undo={i.undo} onUndo={cb.undoRule && i.ruleId && i.runId ? (oid) => cb.undoRule!(i.ruleId, i.runId, oid) : undefined} />;
      case "notice":
        // MCP 用到时连不上：一行带「重新授权」/「去检查连接」；授权好后可以「重新回答」这一轮
        if (i.mcp) return <McpNoticeLine key={i.id} servers={i.mcp} canAuthorize={!!v.canManageConnections} onReanswer={canRegen && !v.running ? () => cb.regenerate(t) : undefined} />;
        // Kumi 的模型低于推荐水平、这一轮是改口径 / 分析表格 / 跨层级问数：换模型的入口给所有者（改 Kumi 设置的人）
        if (i.model) return <ModelNoticeLine key={i.id} notice={i.model} canChange={!!v.canManageConnections} />;
        return isInternalNotice(i.text) ? null : <NoticeLine key={i.id} tone={i.tone} text={i.text} who={who} />;
      case "interrupted":
        return <InterruptedItem key={i.id} text={i.text} onContinue={v.isLast && v.canContinue ? cb.continueRun : undefined} />;
      case "error":
        return i.kind === "stream" ? (
          <RunErrorItem key={i.id} message={i.message} retryLabel={tr("重新连接")} onRetry={cb.reconnect} />
        ) : (
          // 重试重发的是最近一次的输入，只挂在最后一轮的错误上：更早的轮次重发它是错的
          <RunErrorItem key={i.id} message={i.message} who={who} onRetry={v.isLast && v.canRetry ? cb.retry : undefined} />
        );
    }
  };
  return (
    <section className="flex flex-col gap-3">
      {t.user?.syncDone && <SyncDoneNote info={t.user.syncDone} />}
      {t.user && !t.user.syncDone && (
        <MessageBoundary raw={t.user.text}>
          <UserMessage
            text={t.user.text}
            skill={t.user.skill}
            createdAt={t.user.createdAt}
            siblings={t.user.siblings}
            label={t.user.label}
            fromApp={t.user.fromApp}
            onSwitch={branchOps && v.canSwitch ? cb.switchBranch : undefined}
            onEdit={branchOps && v.canEditResend ? () => cb.editResend(t) : undefined}
            onLabel={branchOps && v.canLabel ? () => cb.label(t) : undefined}
            images={t.user.images}
            imageSrc={v.imageSrc ? (i) => v.imageSrc!(t.user!.id, i) : undefined}
            files={t.user.files}
            fileSrc={v.fileSrc}
            onDownloadFile={v.canDownloadFile ? cb.downloadFile : undefined}
            references={t.user.references}
            referenceAvailable={v.referenceAvailable}
            onOpenReference={v.canOpenReference ? cb.openReference : undefined}
            editorB={t.user.editorB}
            mention={v.mentionName ? { name: v.mentionName, ...(v.mentionColor ? { color: v.mentionColor } : {}), ...(v.mentionAvatar ? { avatar: v.mentionAvatar } : {}), ...(v.mentionGone ? { gone: true } : {}) } : undefined}
          />
        </MessageBoundary>
      )}
      {t.user?.reviewResult && <ReviewResultCard result={t.user.reviewResult} />}
      {(t.items.length > 0 || !!v.activity || !!v.ended) && (v.bylineName || agent) && (
        <AgentByline
          name={v.bylineName ?? agent!.name}
          color={v.bylineName ? v.bylineColor : agent!.data.color}
          avatar={v.bylineName ? v.bylineAvatar : agent!.data.avatar}
          kumi={v.bylineName ? v.bylineKumi : agent!.data.system === "kumi"}
          mentioned={v.bylineName ? v.bylineMentioned : undefined}
          live={!!v.activity && !v.activity.waiting && v.activity.kind !== "answer"}
          // 有工作卡片时，在做什么、没做完写在卡片上，署名后面不重复
          status={work ? undefined : v.activity ? <LiveStatus activity={v.activity} /> : v.ended ? <EndedStatus kind={v.ended} ms={v.durationMs ?? null} waitedMs={v.waitedMs} /> : undefined}
        />
      )}
      {/* 出处（效果图 03a / 03b）：署名下、步骤与正文之上 */}
      {(t.items.length > 0 || !!v.activity || !!v.ended) && <SourcesLine sources={v.sources} />}
      {!!v.reasoningMs && <ReasoningLine ms={v.reasoningMs} />}
      {layout.body.map((i) => (
        <Fragment key={i.id}>
          {/* 运行保护的提示排在停止原因前面（发生的先后），没有停止原因时排在最后 */}
          {i.id === "last-run-notice" && guardLines}
          {i.id === assumeAt && <Assumptions items={assumptions} onAsk={assumeAsk} />}
          <MessageBoundary raw={i.type === "work" ? workTitle(segments[i.segment], t.task, who) : i.type === "step_outputs" || i.type === "superseded" ? "" : rawTextOf(i)}>{renderItem(i)}</MessageBoundary>
        </Fragment>
      ))}
      {/* 这一轮确认过同步、还在回填：回答下面挂一条回填状态（S 按需同步），回填完自己消失 */}
      {!t.running && syncFollow && <SyncFollowLine types={syncFollow.types} group={syncFollow.group} />}
      {/* 卡片刚出来、下一段还没开始：在想下一步写在卡片下面（不回到上面那段里） */}
      {layout.pending && v.activity && (v.activity.kind === "think" || v.activity.kind === "reason" || v.activity.kind === "prepare") && <WorkThinking activity={v.activity} />}
      {!layout.body.some((i) => i.id === "last-run-notice") && guardLines}
      {/* 本体动作因为集成里没有写动作被拦（能读不能改，fix/pause-readonly）：紧跟回答、在下一步之前：一句话 +「开启写权限」（在这个对话里补上，保存时照旧要人确认） */}
      {v.isLast && !t.running && !v.running && <WriteGapBar gaps={writeGaps} {...(v.canAsk && !v.ended ? { onAsk: cb.ask } : {})} />}
      {v.isLast && !t.running && !v.running && v.canAsk && !v.ended && v.correction && <CorrectionBar offer={v.correction} sessionId={sessionId} onAsk={cb.ask} answerer={who} />}
      {/* 技能脚本缺环境变量（feat/skill-env）：「「技能」需要环境变量 X」+ 就地填写，填好后「继续」 */}
      {v.isLast && !t.running && !v.running && <SkillEnvBar gaps={skillEnvGaps} {...(v.canAsk && !v.ended ? { onAsk: cb.ask } : {})} />}
      {/* 顺手的下一步（快速通道）：最后一轮、运行结束、能发消息时，挂在回答下面；点一下就是一句普通消息 */}
      {v.isLast && !t.running && !v.running && v.canAsk && !v.ended && !!nextSteps.length && <NextSteps steps={nextSteps} onAsk={cb.ask} />}
      {/* 问到没接的平台（乔布斯评审 P1-3）：回答下面两个按钮——「连接 X」替你说「帮我接入 X 的数据」，「上传表格」打开输入框的选文件 */}
      {v.isLast && !t.running && !v.running && v.canAsk && !v.ended && !!connectOffers.length && <ConnectOfferBar offers={connectOffers} onAsk={cb.ask} />}
      {/* 缺什么自己提（流 g）：这一轮碰到的「建议补上」——已提给谁 / 正在补 / 已补上 · 重新回答（每一轮都挂，运行结束后） */}
      {!t.running && !!v.suggestions?.length && <SuggestionLine items={v.suggestions} question={t.user?.text} offered={v.isLast && !v.running && v.canAsk && !v.ended ? connectOffers.map((o) => o.key) : undefined} {...(v.canAsk && !v.ended && !v.running && !v.reasked ? { onAsk: cb.ask } : {})} />}
      {/* 点过「连接 X」、服务端建好 / 复用的集成（这一轮里没有它的集成卡片时）：同一张集成卡片——去连接、接好后替用户接着答（最后一轮、能发消息时） */}
      {!!v.connectOffers?.length && (
        <OfferIntegrationCards
          offers={v.connectOffers}
          shownIds={cards.map((c) => c.integration.id)}
          canPublish={canEdit && v.canConfigure}
          onContinue={v.isLast && !t.running && !v.running && v.canAsk ? cb.ask : undefined}
        />
      )}
      {/* 运行结束时仍没发布成功（最后一次发布失败）：最终回答后面一条轻量说明 + 让 Kumi 再试一次；中途失败不出现 */}
      {layout.unresolved.slice(-1).map((s) => (
        <PublishFailedCard
          key={`${s.id}-publish-failed`}
          reason={publishFailureReason(s.result)}
          version={typeof s.args.appId === "string" && !!s.args.appId}
          who={(v.bylineName ? v.bylineKumi : !agent || agent.data.system === "kumi") ? "Kumi" : who}
          onRetry={v.isLast && v.canRetryConnected && !t.running ? () => cb.retryPublish() : undefined}
        />
      ))}
      {canRegen && !lastTextId && (
        <div className="flex justify-start">
          <button type="button" className="relative hit-area rounded-xs px-1 text-caption text-ink-3 hover:bg-surface-2 hover:text-ink-2" onClick={() => cb.regenerate(t)}>
            {tr("重新生成")}
          </button>
        </div>
      )}
    </section>
  );
});

export function Transcript(p: TranscriptProps) {
  const { turns, agent, canEdit, artifacts } = p;
  const last = turns.at(-1);
  const latest = useRef(p);
  latest.current = p;
  const cb = useMemo<TurnCallbacks>(
    () => ({
      openArtifact: (a) => latest.current.onOpenArtifact(a),
      closeArtifact: () => latest.current.onCloseArtifact?.(),
      approvalView: (a) => latest.current.approvalView(a),
      questionWaitingFor: (q) => latest.current.questionWaitingFor?.(q) ?? null,
      decide: (a, d) => latest.current.onDecide(a, d),
      retry: () => latest.current.onRetry?.(),
      reconnect: () => latest.current.onReconnect(),
      regenerate: (t) => latest.current.onRegenerate?.(t),
      editResend: (t) => latest.current.onEditResend?.(t),
      switchBranch: (id) => latest.current.onSwitchBranch?.(id),
      label: (t) => latest.current.onLabel?.(t),
      downloadFile: (id, name) => latest.current.onDownloadFile?.(id, name),
      openReference: (r) => latest.current.onOpenReference?.(r),
      downloadAsset: (id, name) => latest.current.onDownloadAsset?.(id, name),
      continueRun: () => latest.current.onContinue?.(),
      retryConnected: (name) => latest.current.onRetryConnected?.(name),
      retryPublish: () => latest.current.onRetryPublish?.(),
      ask: (text) => latest.current.onAsk?.(text),
      undoRule: p.onUndoRule ? (ruleId, runId, oid) => latest.current.onUndoRule?.(ruleId, runId, oid) ?? Promise.resolve() : undefined,
      saveMessage: p.onSaveMessage ? (id, name) => latest.current.onSaveMessage?.(id, name) : undefined,
      evalRun: p.onEvalRun ? (runId, answer, mode) => latest.current.onEvalRun?.(runId, answer, mode) : undefined,
      feedback: !!p.answerFeedback,
      answer: p.onAnswer ? (actionId, body) => latest.current.onAnswer?.(actionId, body) ?? Promise.resolve({ ok: false } as AnswerOutcome) : undefined,
      cardAction: p.onCardAction ? (stepId, actionId, state) => latest.current.onCardAction?.(stepId, actionId, state) ?? Promise.resolve(false) : undefined,
      requestReview: p.onRequestReview ? (stepId, title) => latest.current.onRequestReview?.(stepId, title) : undefined,
    }),
    [],
  );
  const isSaved = (content: string) => !!artifacts.loading || artifacts.sessionArtifacts.some((r) => contentOf(r) === content);
  const branchOps = canEdit && !p.running && !p.archived;

  const pools = useMemo(() => poolsByTurn(turns), [turns]);
  // 纠正即沉淀（T 可信与可控）：只看最后一轮——用户接着说下一句，这一行就随那一轮留在历史里、不再显示
  const correction = useMemo(() => (turns.length ? correctionOffer(turns, turns.length - 1) : null), [turns]);
  // 回填完接着回答之前的那些轮：卡片是部分结果，不再写「回填中」（S 按需同步，复评 I5）
  const syncSuperseded = useMemo(() => syncSupersededTurns(turns), [turns]);
  const cardEnv = useMemo<CardEnv>(() => ({ sessionId: p.sessionId, readOnly: !canEdit || !!p.archived, onOpenStep: openStep }), [p.sessionId, canEdit, p.archived]);
  return (
    <CardEnvContext.Provider value={cardEnv}>
    <div className={cn("flex flex-col", LAYOUT[p.variant])} data-transcript={p.variant}>
      {turns.map((t, ti) => {
        const superseded = syncSuperseded.has(t.id);
        const by = p.bylineOf?.(t);
        const numbers = pools.get(t.id);
        const isLast = t === last;
        const info = p.runInfo?.(t);
        const live = isLast ? p.liveRun : null;
        const ended = !live?.activity && info ? (info.status === "failed" ? "failed" : info.status === "cancelled" ? "stopped" : info.status === "completed" && limitedSummary(info.guard) ? "limited" : undefined) : undefined;
        const mv = t.user?.mention ? (p.mentionView?.(t.user.mention) ?? { name: t.user.mention.name }) : null;
        return (
        <SyncSupersededContext.Provider key={t.id} value={superseded}>
        <TurnView
          turn={t}
          numbers={numbers}
          isLast={isLast}
          activity={live?.activity ?? null}
          reasoningMs={Math.max(live?.reasoningMs ?? 0, info?.reasoningMs ?? 0)}
          liveStartedAt={live?.startedAt ?? null}
          liveWaitedMs={live?.waitedMs ?? 0}
          liveWaitingSince={live?.waitingSince ?? null}
          ended={ended}
          guardNotices={info && !live?.activity ? guardNotices(info.guard) : undefined}
          durationMs={info?.durationMs ?? null}
          waitedMs={info?.waitedMs ?? 0}
          credits={info?.credits}
          sources={info?.sources}
          nextSteps={info?.fast?.nextSteps}
          connectOffers={info?.connectOffer?.offers}
          suggestions={info?.suggestions}
          reasked={!!info?.suggestions?.length && reaskedLater(turns, ti)}
          fast={!!info?.fast}
          agent={agent}
          bylineName={by?.name}
          bylineColor={by?.color}
          bylineAvatar={by?.avatar}
          bylineKumi={by?.kumi}
          bylineMentioned={by?.mentioned}
          mentionName={mv?.name}
          mentionColor={mv?.color}
          mentionAvatar={mv?.avatar}
          mentionGone={mv?.gone}
          canEdit={canEdit}
          canConfigure={p.canConfigure ?? canEdit}
          canAutoApprove={p.canAutoApprove}
          canManageConnections={p.canManageConnections}
          branchOps={branchOps}
          running={p.running}
          artifacts={artifacts}
          liveStepIds={p.liveStepIds}
          activeArtifact={p.activeArtifact}
          imageSrc={p.imageSrc}
          fileSrc={p.fileSrc}
          referenceAvailable={p.referenceAvailable}
          canOpenReference={!!p.onOpenReference}
          canSwitch={!!p.onSwitchBranch}
          canEditResend={!!p.onEditResend}
          canLabel={!!p.onLabel}
          canRegenerate={!!p.onRegenerate}
          canRetry={!!p.onRetry}
          canDownloadFile={!!p.onDownloadFile}
          canContinue={!!p.onContinue}
          canRetryConnected={!!p.onRetryConnected}
          canAsk={!!p.onAsk}
          askBlocked={p.askBlocked}
          savedMessages={p.savedMessages}
          reviews={p.reviews}
          correction={isLast ? correction : null}
          cb={cb}
        />
        </SyncSupersededContext.Provider>
        );
      })}
      {artifacts.orphans.map((r) => (
        <ArtifactCard
          key={r.id}
          title={r.name}
          bytes={bytesOf(contentOf(r))}
          saved={isSaved(contentOf(r))}
          active={p.activeArtifact === contentOf(r)}
          onOpen={() => p.onOpenArtifact({ title: r.name, content: contentOf(r) })}
        />
      ))}
      {p.running && p.reconnecting && <ReconnectingLine />}
      {!turns.length && !p.running && (
        <div className="flex flex-col gap-4">
          <EmptyState compact title={agent ? tr("和 {name} 开始会话", { name: agent.name }) : tr("开始会话")} description={agent?.data.description || undefined} />
          {p.onStarter && !!p.starters?.length && (
            <ul aria-label={tr("开场问题")} className="mx-auto my-0 grid w-full max-w-[640px] list-none grid-cols-2 gap-2 p-0">
              {p.starters.map((s) => (
                <li key={s} className="flex">
                  <button
                    type="button"
                    onClick={() => p.onStarter?.(s)}
                    className="w-full rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
                  >
                    <span className="line-clamp-2 text-ui text-ink-2">{s}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
    </CardEnvContext.Provider>
  );
}

/** 卡片底部的出处：滚到会话里那一步（步骤在折叠的步骤组里时滚到这一组） */
function openStep(stepId: string) {
  const el = document.querySelector(`[data-step-id="${CSS.escape(stepId)}"]`) ?? document.querySelector(`[data-step-group-ids~="${CSS.escape(stepId)}"]`);
  el?.scrollIntoView({ behavior: scrollMotion(), block: "center" });
}


/** 这一轮有没有带回「等你处理」的 today_brief（details.kind = decisions，server/engine/today-answer.ts） */
export function turnHasDecisions(turn: { items: readonly { type: string; steps?: readonly { toolName?: string; details?: unknown }[] }[] }): boolean {
  return turn.items.some((x) => x.type === "steps" && (x.steps ?? []).some((s) => s.toolName === "today_brief" && (s.details as { kind?: string } | undefined)?.kind === "decisions"));
}
