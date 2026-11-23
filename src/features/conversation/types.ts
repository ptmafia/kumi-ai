import type { MentionRef } from "../../../shared/mention";
import type { McpNoticeServer } from "../../../shared/mcp-health";
import type { ModelNotice } from "../../../shared/model-hint";
import type { ReferenceRef } from "../../../shared/references";
import type { TextMsg } from "../../../shared/ontology/readable";
import type { LiveProgressItem } from "../../../shared/live-progress";

export type StepKind = "skill" | "tool" | "mcp" | "subagent" | "memory" | "artifact" | "script" | "reference" | "ontology";
/** running 进行中 · done 完成 · error 失败 · awaiting 等待人工确认 · stopped 运行已结束但这一步没有结果（被停止或中断） */
export type StepStatus = "running" | "done" | "error" | "awaiting" | "stopped";

export type Step = {
  id: string;
  kind: StepKind;
  kindLabel: string;
  name: string;
  toolName: string;
  args: Record<string, unknown>;
  argsSummary: string;
  result?: string;
  status: StepStatus;
  durationMs?: number;
  /** 发起这一步的那次模型回答用了多久（毫秒，durable 运行时的 message_saved.durationMs）：只挂在那次回答的第一个调用上，步骤列表里在它前面显示一行「思考」（不到 0.1 秒不显示） */
  modelMs?: number;
  /** 子 Agent 内部的步骤（来自转发事件，只在运行中可见） */
  children: Step[];
  /** create_artifact / save_asset / publish_app 成功时，结果 JSON 里的资源 id */
  artifactId?: string;
  /** publish_app：发布的版本号（重新发布也显示卡片，标出版本） */
  artifactVersion?: number;
  /** save_integration / test_integration 的结果里的集成（会话里挂集成卡片：「去连接」「打开集成」） */
  integration?: IntegrationRef;
  /** 系统集成动作的步骤：所属集成（labels.ts 按工具名还原） */
  integrationTool?: { id: string; name: string };
  /** 集成动作因为没连接（connect）/ 授权失效（reauth）失败：会话里挂「需要连接」卡片（K-13） */
  needsConnection?: "connect" | "reauth";
  /** preview_app 成功后的预览地址与标题（会话里挂预览卡片） */
  preview?: { url: string; title: string; appHandle?: string; statusHandle?: string };
  /** 工具结果的 details（只给界面：show_card 的卡片规格与核对结果等） */
  details?: unknown;
  /** 运行保护（server/engine/loop-guard.ts）：这次调用与第 N 步完全相同，没有再执行，直接复用了那一步的结果 */
  reused?: number;
  /** 工具结果在会话里的条目 id（已落库后才有）：卡片「存到资产库」按它存 */
  resultEntryId?: string;
  /** 失败了、但这一轮后面同一个工具又成功了（Kumi 自己改好重试）：不算进用户看到的失败数（UX 审查 #4） */
  retried?: boolean;
  /** 临时子任务还在排队（同时做的件数到了上限，轮到它才开始）：右侧写「排队中」 */
  queued?: boolean;
  /** 进行中这一步最近一次的取数进度（运行事件 tool_progress，只在运行中、这一步没结束时有；结束后换成结果） */
  progress?: StepProgress;
};

/** 一步的取数进度：items 各平台最新的状态，at 推送时刻，since 这一步开始的时刻（都是服务端时间） */
export type StepProgress = { items: LiveProgressItem[]; at: number; since: number };

/** 集成卡片要的信息：只取结果里的公开字段（不含凭据——工具本来也不返回） */
export type IntegrationRef = {
  id: string;
  name: string;
  status: "draft" | "ready";
  /** 当前用户是否已连接：save 的结果里有；test 的结果按是否 needsConnection 推断；不知道时不填 */
  connected?: boolean;
};

export type PendingApproval = {
  actionId: string;
  /** 标签；子 Agent 转发来的审批形如「投放执行员 · ads / update_bid」 */
  name: string;
  /** 原始工具名；"以后自动允许"写入的就是它 */
  tool?: string;
  agentId: string;
  /** 来自临时子任务（run_subtasks）：子任务标题（名字前缀就是它） */
  subtask?: string;
  args: unknown;
  /** "retry_after_interrupt"：上次执行到一半服务中断、结果未知的重试确认（并行分支 feat/orm-multi-database 引入） */
  reason?: string;
  interruptedAt?: number;
  /** 写操作的预览（交互卡片 §3.7）：发出去的样子、影响面、允许修改的参数 */
  preview?: import("../../../shared/cards/types").PreviewView;
  /** 挂起的确认（自动规则准备好的动作，本体 P1 N6）：过期时间；没有运行在等，处理后重新读会话 */
  expiresAt?: number;
  /** 为什么要你确认（服务端给代码，卡片出文案）：team_memory 改团队共享的记忆；external_content 这次对话读到过外部内容后写记忆；web_unlisted_url 读过外部内容后要打开没出现过的网址 */
  notice?: "team_memory" | "external_content" | "web_unlisted_url" | "skill_env";
  /** notice 为 skill_env 时：这个技能的脚本将拿到的环境变量名（第一次带着环境变量执行，feat/skill-env） */
  noticeVars?: string[];
  /** 这次调用永远要人确认（强制确认、自动规则会话、团队记忆等）：不给「以后自动执行」 */
  alwaysAsk?: boolean;
  /** 应用搭建里的沙箱构建操作：确认卡给「这次搭建里不再询问构建命令」（走查 s4b，默认勾上） */
  buildScope?: "app";
  /** 发起这次运行的人：只有他能确认（别人看到「等待 <名字> 确认」） */
  requestedBy?: { id: string; name: string };
  /** 多久没人处理会自动拒绝（服务端这次等待用的时限；老事件没有） */
  timeoutSeconds?: number;
  /** 卡片出现的时间（approval_required 事件的时间）：和 timeoutSeconds 一起算出几点过期 */
  createdAt?: number;
  /** 等到时限也没人点（approval_decided 带 expired）：卡片换成「已过期、没有执行」，可以重新发起 */
  expired?: true;
};

/** Agent 用表单在等你回答（ask_user 的 input_required 事件；子 Agent 的提问转发到顶层时 name 带前缀、带 source） */
export type PendingQuestion = {
  actionId: string;
  toolCallId?: string;
  name: string;
  agentId: string;
  title: string;
  description?: string;
  form: import("../../../shared/schema-form").FormSchema;
  submitLabel?: string;
  allowSkip: boolean;
  /** 子 Agent 的名字（转发来的提问） */
  source?: string;
  /** 问题来自外部 MCP 服务（elicitation） */
  from?: { kind: "mcp"; name: string };
  /** 发起这次运行的人：只有他能回答（别人看到「等待 <名字> 回答」） */
  requestedBy?: { id: string; name: string };
};

export type LiveTool = {
  callId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  result?: unknown;
  startedAt: number;
  finishedAt?: number;
  /** 工具执行耗时（毫秒，tool_finished.durationMs）：有就用它，不再用事件时间相减 */
  durationMs?: number;
  /** 最近一次取数进度（tool_progress 事件；at 是事件时刻）：只在 running 时有，tool_finished 整条替换后就没了 */
  progress?: { items: LiveProgressItem[]; at: number };
};

/** 临时子任务（run_subtasks）的实时状态：subagent_started / subagent_finished 带的 subtask，按子运行号 */
export type LiveSubtask = {
  runId: string;
  callId: string;
  index: number;
  title: string;
  total: number;
  parallel: number;
  status: "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  durationMs?: number;
};

/** mcp：MCP 服务用到时连不上（run_notice 的 data.mcp，同一运行的几条合成一行；src/features/conversation/McpNoticeLine.tsx） */
/** model：Kumi 的模型低于推荐水平时关键环节的提示（run_notice 的 data.model；src/features/conversation/ModelNoticeLine.tsx） */
export type LiveNotice = { id: string; tone: "info" | "warn"; text: string; mcp?: McpNoticeServer[]; model?: ModelNotice };

/** 运行中排队的插话（harness 的 steer / followUp / nextRun 队列），来自 queue_updated 事件 */
export type QueuedKind = "steer" | "followUp" | "nextRun";
export type QueuedItem = { entryId: string; kind: QueuedKind; text: string };

export type TurnItem =
  | { type: "steps"; id: string; steps: Step[] }
  /** runId：这段回复属于哪次运行（评估这次回答、加入评估集用） */
  /** next：这段回答里声明的下一步按钮（{{next:…}}，shared/next-steps.ts；正文里的记号已去掉） */
  | { type: "text"; id: string; markdown: string; streaming: boolean; tokens?: number; createdAt: number; runId?: string; next?: string[] }
  | { type: "approvals"; id: string; approvals: PendingApproval[] }
  | { type: "notice"; id: string; tone: "info" | "warn"; text: string; mcp?: McpNoticeServer[]; model?: ModelNotice }
  /** kind：send 发送失败 · run 运行失败（可用同一段输入重试）· stream 事件连接中断（应"重新连接"，不能重发输入） */
  | { type: "error"; id: string; message: string; kind?: ErrorKind }
  /** 运行被服务升级 / 重启中断（F8）：提示 + 「继续」 */
  | { type: "interrupted"; id: string; text: string }
  /** 交互卡片（show_card）：作为独立块出现在这一轮回复里它所在的位置，不收进步骤列表 */
  | { type: "card"; id: string; step: Step; superseded?: boolean }
  /** 应用工具的界面（交互卡片 §5.5）：autoLoad = 同一应用同一工具最新的那次结果（之前的点了才加载） */
  | { type: "app"; id: string; step: Step; autoLoad: boolean }
  /** 提问（ask_user）：等你回答的表单，或回答后收起的「你的回答」。转发来的子 Agent 提问没有 step */
  | { type: "question"; id: string; step?: Step; pending?: PendingQuestion }
  /** 写回会话的评审结论（评审单 §6.4）：不接着运行时是一条可见的 custom 消息 */
  | { type: "review_result"; id: string; result: import("../../../shared/reviews").ReviewResultBlock }
  /** 自动规则写进 automation 会话的说明（本体 P1 N6）：这次做了什么；自动执行过的对象各有「撤回」 */
  /** 后台子 Agent 做完后写回会话的结果（call_agent background，shared/subagent-report.ts） */
  | { type: "subagent_report"; id: string; agent: string; status: "completed" | "failed" | "cancelled"; text: string }
  | { type: "rule_note"; id: string; text: string; /** 结构化的说明（按界面语言显示）；没有时显示 text */ msg?: TextMsg; ruleId: string; runId: string; undo?: { oid: string; title: string; actionTitle: string }[] }
  /** 从本体页发布后写进搭建会话的「已发布，现在就可以问」卡（shared/ontology/build/published.ts，效果图 05） */
  | { type: "ontology_published"; id: string; data: import("../../../shared/ontology/build/published").OntologyPublishedData }
  /** 对话式上手里 Kumi 的一步（kumi.onboarding，server/onboarding/service.ts）：话、快捷回复、卡片按 details 画（src/features/onboarding） */
  | { type: "onboarding"; id: string; data: import("../../../shared/onboarding").OnboardingNoteDetails };

export type ErrorKind = "send" | "run" | "stream";

export type Turn = {
  id: string;
  /** null：这一轮不是以用户消息开头（例如历史数据以回复开头，或第一次发送就失败了） */
  user: {
    id: string;
    text: string;
    /** 这条消息显式调用的技能（/名字）：气泡里显示成标签，text 仍是「/名字 补充要求」 */
    skill?: string;
    createdAt: number;
    /** 主分支上同一位置的兄弟分支（spec Phase 5）：total>1 时显示 ‹ i/n › 切换器 */
    siblings?: { index: number; total: number; targets: string[] };
    /** 条目标签 */
    label?: string;
    /** 应用工具界面发来的消息（交互卡片 §5.6）：气泡上标「来自「应用名」」 */
    fromApp?: string;
    /** 随消息发送的图片（详情里 image 块脱去 base64 后的形状），原图按 index 另取 */
    images?: { index: number; mimeType: string }[];
    /** 随消息上传的文件（附件清单块解析而来），按 id 下载 */
    files?: { id: string; name: string; mimeType: string; size: number }[];
    /** 这条消息 @ 的资产（引用块解析而来，刷新后也在） */
    references?: ReferenceRef[];
    /** 评审结束后以发起人身份接着运行时，这条消息带着评审结论（<review_result> 块解析而来） */
    reviewResult?: import("../../../shared/reviews").ReviewResultBlock;
    /** 这条消息点名由谁回答（点名块解析而来，shared/mention.ts）：气泡上方的「@ Y」 */
    mention?: MentionRef;
    /** 这条消息是在落地页编辑器看 A/B 测试的版本 B 时发的（编辑器上下文块解析而来，shared/editor-context.ts）：气泡上方的「在版本 B 里」 */
    editorB?: boolean;
    /** 回填完以后 Kumi 接着回答（<sync_done> 块解析而来，shared/sync-done.ts）：画成居中的系统提示，不画成用户气泡 */
    syncDone?: import("../../../shared/sync-done").SyncDoneInfo;
  } | null;
  items: TurnItem[];
  running: boolean;
  /** 这一轮属于哪次运行（用户消息或回复上的 runId）：署名按运行的 Agent */
  runId?: string;
  /** 任务标题（Kumi 调用 set_task_title 给出，取最后一次）：工作卡片的标题与输入框下的状态行（WorkCard.tsx） */
  task?: import("../../../shared/final-answer").TaskTitle;
};
