/**
 * 把消息列表与实时运行状态归并成"轮"（spec §7.3）。纯函数，便于测试。
 * 一轮 = 一条用户消息 + 它之后、下一条用户消息之前的所有回复与工具结果。
 * 连续的工具调用合成一个 steps 项；文本回复是 text 项；待审批、提示、错误都挂在最后一轮。
 *
 * 耗时（fix F3）：工具按顺序执行，同一条 assistant 消息里的第 i 个工具调用，耗时起点是第
 * i-1 个调用的结果时间戳（第 0 个用这条消息自己的时间戳），避免耗时层层累加。
 * 子 Agent 归属（fix F1）：转发来的子步骤按"名称前缀匹配 + 时间区间包含 startedAt"挂到对应的
 * call_agent 顶层步骤下（区间取自 tools 里该步骤自己的实时条目，未结束视为 finishedAt=+∞；
 * 找不到就退回历史消息里的时间戳）。避免同一轮里两次调用同一个子 Agent 时，转发来的子步骤全部
 * 挂到最后一次调用下。找不到区间匹配的步骤时，退回"名称匹配的最后一个"；完全匹配不到顶层步骤
 * （孙 Agent 转发）时丢弃。
 */
import { humanText, readableKey } from "../../../shared/human-text.ts";
import { nextLabels } from "../../../shared/next-steps.ts";
import type { MentionRef } from "../../../shared/mention";
import { splitUserContent, type ReferenceRef } from "../../../shared/references";
import { appUiOf, viewKeyOf } from "../ui-host/inline";
import type { ChatMessage, SubRun } from "../../../shared/types";
import type { Labeler } from "./labels";
import { isBuiltinTool, splitForwardedName, stepNameSaysAll } from "./labels";
import { referenceStepName } from "./references";
import { firstSentence } from "./stepSummary";
import { interruptedText } from "./runState";
import type { ErrorKind, IntegrationRef, LiveNotice, LiveSubtask, LiveTool, PendingApproval, PendingQuestion, Step, Turn, TurnItem } from "./types";
import { attachSubtasks } from "./subtaskSteps";
import { SUBTASK_TOOL } from "../../../shared/subtasks";
import { joinList, locale, t } from "@/lib/i18n";
import { isOntologyActionTool, isOntologyStepTool, ontologyStepName } from "../../../shared/ontology/labels.ts";
import { isEditNote, isStepMarker } from "../../../shared/step-marker";
import { skeletonArgs, type CardSkeleton } from "../../../shared/cards/skeleton";
import { REVIEW_RESULT_TYPE, stripReviewResultBlock } from "../../../shared/reviews";
import { RULE_NOTE_TYPE, type RuleNoteDetails } from "../../../shared/ontology/rules";
import { ONBOARDING_NOTE_TYPE, isOnboardingNote } from "../../../shared/onboarding";
import { SUBAGENT_REPORT_TYPE, type SubagentReportDetails } from "../../../shared/subagent-report";
import { isOntologyPublishedData, ONTOLOGY_PUBLISHED_TYPE } from "../../../shared/ontology/build/published";
import { isFinalBlockText, reusedStepOf } from "../../../shared/run-guard";
import { isAbortedToolResult } from "../../../shared/harness-result.ts";
import { isHiddenMessage, messageDurationMs } from "./messageMeta";
import { TASK_TITLE_TOOL, taskTitleOf, type TaskTitle } from "../../../shared/final-answer";
import { supersededAborted } from "../../../shared/aborted-answer.ts";
import { toolFailure } from "../../../shared/tool-error";

export { INTERRUPTED_TEXT, interruptedText } from "./runState";

export type BuildInput = {
  messages: ChatMessage[];
  running: boolean;
  partial: string;
  tools: Record<string, LiveTool>;
  approvals: PendingApproval[];
  notices: LiveNotice[];
  error: string | null;
  errorKind?: ErrorKind | null;
  label: Labeler;
  /** 发送下一条消息后、后端确认（新一轮消息真正落到 messages 里）之前，先临时显示这一轮（fix F9）。 */
  pendingUser?: string | null;
  /** 随 pendingUser 一起发出的附件：乐观显示在那条用户消息里 */
  pendingAttachments?: { id: string; name: string; mimeType: string; size: number }[] | null;
  /** 随 pendingUser 一起发出的引用 */
  pendingReferences?: ReferenceRef[] | null;
  /** 随待发送输入一起的点名（会话里 @ 点名 Agent） */
  pendingMention?: MentionRef | null;
  /** 待发送的那条带的编辑器上下文是版本 B：乐观显示「在版本 B 里」 */
  pendingEditorB?: boolean;
  /**
   * 最后一次已结束的运行（I5，由 lastSettledRun 选出）：它的失败或停止原因只在 runs 表里，
   * 重新打开会话后没有任何事件会再带来它。failed + error → 补一个 kind:run 的错误项；
   * cancelled + error（达到运行时间上限、用户停止）→ 补一条提示。
   */
  lastRun?: { status: string; error?: string | null };
  /** 本页面实时收到的运行中断（F8，runState 的 interrupted） */
  interrupted?: string | null;
  /** 等你回答的提问（ask_user 的 input_required）：挂到对应的提问步骤上；子 Agent 转发来的没有步骤，放在最后一轮 */
  questions?: PendingQuestion[];
  /** 子 Agent 的运行（会话详情的 subRuns）：刷新后用它重建 call_agent 步骤下的子步骤（按 parentToolCallId 挂）。 */
  subRuns?: SubRun[];
  /** 本页面实时收到的临时子任务（run_subtasks）开始 / 结束（runState 的 subtasks） */
  subtasks?: Record<string, LiveSubtask>;
  /** 模型没调 set_task_title 的运行：服务端给的兜底标题（runId → 已按当前语言写好的标题，autoTask.ts）；模型给了的以模型为准 */
  autoTasks?: ReadonlyMap<string, TaskTitle>;
  /** 还在生成的卡片的骨架（runState 的 cardDrafts，card_partial 事件）：调用还没落库时，在最后一轮的流式文字后面先放一张骨架卡片 */
  cardDrafts?: Record<string, CardSkeleton>;
};

const SKIP_ARG_KEYS = new Set(["content", "draftId", "more"]);

/** harness 把显式调用的技能正文（formatSkillInvocation）写成用户消息；转录里显示成 `/名字 补充要求`，
 * 而不是几千字的 SKILL.md 全文（评审 I6）。 */
const SKILL_INVOCATION = /^<skill name="([^"]+)"[^>]*>[\s\S]*?<\/skill>\s*(?:\n\n([\s\S]*))?$/;
/** 用户消息里的图片块（服务端已脱去 base64，只剩 mimeType / size / index）。 */
function userImages(m: ChatMessage): { index: number; mimeType: string }[] {
  const c = m.data?.content;
  if (!Array.isArray(c)) return [];
  return c
    .map((b: any, i: number) => (b && b.type === "image" ? { index: typeof b.index === "number" ? b.index : i, mimeType: String(b.mimeType ?? "") } : null))
    .filter((x: any): x is { index: number; mimeType: string } => !!x);
}

export function displayUserText(text: string): string {
  const m = SKILL_INVOCATION.exec(text);
  if (!m) return text;
  const rest = (m[2] ?? "").trim();
  return rest ? `/${m[1]} ${rest}` : `/${m[1]}`;
}
/** harness 中止运行时补写的 toolResult 文本（fix F6）：这类"失败"其实是被取消，不算 error。 */
const CANCELLED_TEXT = "Tool execution was cancelled before completion.";

function short(v: unknown, max = 40): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function argsSummary(toolName: string, args: Record<string, unknown>): string {
  // 引用工具的步骤名已经写明读的是什么、搜的是什么（referenceStepName），参数里只有内部 id
  if (toolName === "read_reference" || toolName === "search_references" || toolName === "search_assets" || toolName === "read_attachment" || toolName === "query_table") return "";
  // 加载技能的步骤名已经是技能名；导入工具的参数只有附件 id 与类型的内部名，对人没用（M2-9 逐页阅读）
  if (toolName === "load_skill" || toolName === "load_mcp_tools" || toolName === "load_integration" || toolName === "start_build" || toolName === "end_build" || toolName === "list_import_files" || toolName === "preview_import" || toolName === "import_objects") return "";
  // 本体工具的步骤名已经写明查了什么、算了什么（ontologyStepName）
  if (isOntologyStepTool(toolName) || isOntologyActionTool(toolName)) return "";
  // 自动规则（P1 N7）：步骤名已经写了规则名，参数里是条件表达式，主视图不出现
  if (toolName === "create_rule" || toolName === "update_rule" || toolName === "pause_rule" || toolName === "list_rules") return "";
  // 本体构建、变更清单、检查等：步骤名已经是人话（「保存本体变更（3 条）」），不跟原始参数（「changes: [{"op":…」）
  if (stepNameSaysAll(toolName)) return "";
  if (toolName === "call_agent") return typeof args?.input === "string" ? `“${short(args.input)}”` : "";
  // 内置工具的步骤名已经是人话（「执行命令」「预览应用」「提问：…」）：原始参数只在展开后的「查看原始数据」里（UX 审查 #5）
  if (isBuiltinTool(toolName)) return "";
  // 别的工具（MCP、系统集成、自定义）：摘前两个文字 / 数字参数，键名转成可读文字、不摊 JSON（稳定性反馈 M7；原始参数在「查看原始数据」）
  return Object.entries(args ?? {})
    .filter(([k, v]) => !SKIP_ARG_KEYS.has(k) && ((typeof v === "string" && v.trim()) || typeof v === "number" || typeof v === "boolean"))
    .slice(0, 2)
    .map(([k, v]) => t("{label}：{value}", { label: readableKey(k), value: short(String(v)) }))
    .join(t("；"));
}

function blocks(m: ChatMessage): any[] {
  const c = m.data?.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
}

/** 内容块里的文本：只取 text 块，用空行拼起来再 trim。历史消息与实时工具结果共用这一条规则（M8）。 */
function blocksText(content: unknown[]): string {
  return content
    // 步骤标记 [step:id] 与修改后执行的说明是给模型的约定（shared/step-marker.ts），界面不显示
    .filter((b: any) => b && b.type === "text" && !isStepMarker(b.text) && !isEditNote(b.text))
    .map((b: any) => b.text as string)
    .join("\n\n")
    .trim();
}

const textOf = (m: ChatMessage): string => blocksText(blocks(m));

/**
 * 实时 tool_finished.result 形如 `{ content: [{type:"text", text}], details }`（fix F5）：
 * 按 content 提取文本（与历史 toolResult 同一条规则）；本身是字符串就原样用；其余情况才整体 JSON 化。
 * undefined/null 时返回 undefined（不要写成 '""'，会被当成"有结果但是空字符串"）。
 */
function liveResultText(result: unknown): string | undefined {
  if (result === undefined || result === null) return undefined;
  if (typeof result === "string") return result;
  const content = (result as { content?: unknown }).content;
  return Array.isArray(content) ? blocksText(content) : JSON.stringify(result);
}

/** details.appPreview.handle：Kumi 应用的预览凭据（server/engine/apps/preview-app.ts），分栏里拿它换令牌、起宿主 */
function parsePreview(resultText: string, details?: unknown): { url: string; title: string; appHandle?: string; statusHandle?: string } | undefined {
  try {
    const v = JSON.parse(resultText);
    const d = details as { appPreview?: { handle?: unknown }; previewStatus?: { handle?: unknown } } | undefined;
    const handle = d?.appPreview?.handle;
    // 预览的状态凭据（心跳保活、预览没了时换成 Kumi 的说明页）；老结果没有时用应用预览的凭据
    const status = d?.previewStatus?.handle ?? handle;
    return v && v.preview === true && typeof v.url === "string"
      ? { url: v.url, title: String(v.title ?? v.url), ...(typeof handle === "string" ? { appHandle: handle } : {}), ...(typeof status === "string" ? { statusHandle: status } : {}) }
      : undefined;
  } catch {
    return undefined;
  }
}

/** 产出的资源：create_artifact / save_asset 的 created、publish_app 的 published（重新发布 created 为 false，也要显示卡片） */
function parseArtifact(resultText: string): { id: string; version?: number } | undefined {
  try {
    const v = JSON.parse(resultText);
    if (!v || typeof v.id !== "string" || (v.created !== true && v.published !== true)) return undefined;
    return { id: v.id, ...(typeof v.version === "number" ? { version: v.version } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * save_integration / test_integration 的结果 → 集成卡片（docs/superpowers/specs/2026-10-07-integrations-design.md §4）。
 * save 的结果是平铺的 { saved, id, name, status, connected }；test 的结果把集成放在 integration 里，needsConnection 表示还没连接。
 */
export function parseIntegration(resultText: string): IntegrationRef | undefined {
  try {
    const v = JSON.parse(resultText);
    if (!v || typeof v !== "object") return undefined;
    const src = v.saved === true ? v : v.integration;
    if (!src || typeof src.id !== "string" || !src.id) return undefined;
    const status = src.status === "ready" ? "ready" : "draft";
    const connected = typeof v.connected === "boolean" ? v.connected : v.needsConnection === true ? false : v.tested === true ? true : undefined;
    return { id: src.id, name: typeof src.name === "string" && src.name ? src.name : src.id, status, ...(connected !== undefined ? { connected } : {}) };
  } catch {
    return undefined;
  }
}

function sameArgs(a: unknown, b: unknown) {
  try {
    return JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
  } catch {
    return false;
  }
}

function makeStep(id: string, toolName: string, args: Record<string, unknown>, label: Labeler): Step {
  const { integration, ...info } = label(toolName, args);
  return { id, ...info, ...(integration ? { integrationTool: integration } : {}), toolName, args, argsSummary: argsSummary(toolName, args), status: "running", children: [] };
}

type StepMeta = { step: Step; msgId: string; index: number; startedAt: number };

/** call_agent 顶层步骤自己的时间区间：优先用 tools 里的实时条目，没有就退回历史消息时间戳。 */
function stepInterval(
  step: Step,
  tools: Record<string, LiveTool>,
  stepById: Map<string, StepMeta>,
  resultTsByStep: Map<string, number>,
): { start: number; end: number } {
  const live = tools[step.id];
  if (live) return { start: live.startedAt, end: live.finishedAt ?? Infinity };
  const meta = stepById.get(step.id);
  return { start: meta?.startedAt ?? 0, end: resultTsByStep.get(step.id) ?? Infinity };
}

export function buildTurns(input: BuildInput): Turn[] {
  const { messages, running, partial, tools, approvals, notices, error, errorKind, label, pendingUser, pendingAttachments, pendingReferences, pendingMention, pendingEditorB, lastRun } = input;
  const turns: Turn[] = [];
  const stepById = new Map<string, StepMeta>();
  /** 同一条 assistant 消息里，各 toolCall 的 id 按出现顺序排列（fix F3 算耗时用）。 */
  const callIdsByMsg = new Map<string, string[]>();
  /** 每个 step 的结果到达时间（fix F3 给后一个 step 当起点用）。 */
  const resultTsByStep = new Map<string, number>();
  let n = 0;
  const nextId = (p: string) => `${p}-${++n}`;
  const current = (): Turn => {
    if (!turns.length) turns.push({ id: nextId("turn"), user: null, items: [], running: false });
    return turns[turns.length - 1];
  };
  const pushStep = (t: Turn, step: Step) => {
    const last = t.items[t.items.length - 1];
    if (last?.type === "steps") last.steps.push(step);
    else t.items.push({ type: "steps", id: nextId("steps"), steps: [step] });
  };

  // 运行被接管 / 重试后重新生成了回答：同一运行里中断的半截收起（稳定性审查 I3；会话详情 session-read.ts 用同一个函数，运行中也一致）
  const abortedHidden = supersededAborted(messages);
  for (const m of messages) {
    // 只给模型看的条目（kumi.hidden、display:false 的说明）不渲染（服务端读详情时已过滤，这里兜底）
    if (isHiddenMessage(m) || abortedHidden.get(m.id) === "all") continue;
    if (m.role === "user") {
      const parts = splitUserContent(m.content || textOf(m));
      turns.push({
        id: m.id,
        user: {
          id: m.id,
          text: displayUserText(parts.text),
          ...(SKILL_INVOCATION.exec(m.content || textOf(m)) ? { skill: SKILL_INVOCATION.exec(m.content || textOf(m))![1] } : {}),
          ...(parts.files.length ? { files: parts.files } : {}),
          ...(parts.refs.length ? { references: parts.refs } : {}),
          ...(parts.reviewResult ? { reviewResult: parts.reviewResult } : {}),
          ...(parts.mention ? { mention: parts.mention } : {}),
          ...(parts.editor?.view === "b" ? { editorB: true } : {}),
          ...(parts.syncDone ? { syncDone: parts.syncDone } : {}),
          createdAt: m.createdAt,
          ...(m.siblings ? { siblings: m.siblings } : {}),
          ...(m.label ? { label: m.label } : {}),
          ...(parts.appMessage ? { fromApp: parts.appMessage.name } : {}),
          ...(userImages(m).length ? { images: userImages(m) } : {}),
        },
        items: [],
        running: false,
        ...(m.runId ? { runId: m.runId } : {}),
      });
      continue;
    }
    // 写回会话的评审结论（role: custom, display: true，server/engine/reviews.ts）：挂在当前这一轮的末尾
    if (m.role === "custom") {
      const r = m.data?.customType === REVIEW_RESULT_TYPE ? stripReviewResultBlock(m.content || textOf(m)).result : undefined;
      if (r) current().items.push({ type: "review_result", id: m.id, result: r });
      // 自动规则写进会话的说明（本体 P1 N6）：这次做了什么；自动执行过的对象可以撤回
      // 后台子 Agent 的结果（call_agent background）：挂在当前这一轮的末尾
      if (m.data?.customType === SUBAGENT_REPORT_TYPE) {
        const d = (m.data?.details ?? {}) as Partial<SubagentReportDetails>;
        const status = d.status === "failed" || d.status === "cancelled" ? d.status : "completed";
        current().items.push({ type: "subagent_report", id: m.id, agent: String(d.agent ?? ""), status, text: String(d.text ?? "") });
      }
      // 从本体页发布后写进搭建会话的「已发布，现在就可以问」卡（server/ontology/build/published.ts）
      if (m.data?.customType === ONTOLOGY_PUBLISHED_TYPE && isOntologyPublishedData(m.data?.details)) current().items.push({ type: "ontology_published", id: m.id, data: m.data.details });
      if (m.data?.customType === ONBOARDING_NOTE_TYPE && isOnboardingNote(m.data?.details)) current().items.push({ type: "onboarding", id: m.id, data: m.data.details });
      if (m.data?.customType === RULE_NOTE_TYPE) {
        const d = (m.data?.details ?? {}) as Partial<RuleNoteDetails>;
        const text = (m.content || textOf(m)).trim();
        if (text) current().items.push({ type: "rule_note", id: m.id, text, ...(d.text && typeof d.text.message === "string" ? { msg: d.text } : {}), ruleId: String(d.ruleId ?? ""), runId: String(d.runId ?? ""), ...(Array.isArray(d.undo) && d.undo.length ? { undo: d.undo } : {}) });
      }
      continue;
    }
    const t = current();
    if (!t.runId && m.runId) t.runId = m.runId;
    if (m.role === "assistant") {
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      const msgBlocks = abortedHidden.get(m.id) === "text" ? blocks(m).filter((b) => b.type !== "text") : blocks(m);
      // fix F8：这条消息的 tokens 挂在它产出的最后一个文本项上，不管这段文本在 toolCall 前面还是后面。
      let lastTextIdx = -1;
      for (let i = 0; i < msgBlocks.length; i++) if (msgBlocks[i].type === "text") lastTextIdx = i;
      const tokens = m.data?.usage?.totalTokens;
      // 模型这次回答用了多久（durable 才有）：挂在它发起的第一个调用上
      let modelMs = messageDurationMs(m);
      let text = "";
      let next: string[] = [];
      let lastTextBlockSeen = -1;
      for (let i = 0; i < msgBlocks.length; i++) {
        const b = msgBlocks[i];
        if (b.type === "text") {
          // 给人看的文字（shared/human-text.ts）：当文字写进来的调用标记（DeepSeek 类模型）、思考过程、步骤标记不显示
          // 下一步按钮（{{next:…}}）先收出来，正文里的记号由 humanText 去掉
          for (const l of nextLabels(String(b.text ?? ""))) if (!next.includes(l)) next.push(l);
          const visible = humanText(String(b.text ?? ""));
          if (visible) text += (text ? "\n\n" : "") + visible;
          lastTextBlockSeen = i;
        } else if (b.type === "toolCall" && b.name === TASK_TITLE_TOOL) {
          // 任务标题不是步骤：记在这一轮上（工作卡片的标题），前后的文字照常连起来
          const task = taskTitleOf(b.arguments);
          if (task) t.task = task;
        } else if (b.type === "toolCall") {
          if (text.trim()) {
            const isLastText = lastTextBlockSeen === lastTextIdx;
            t.items.push({
              type: "text",
              id: `${m.id}-t${t.items.length}`,
              markdown: text.trim(),
              streaming: false,
              ...(m.runId ? { runId: m.runId } : {}),
              ...(isLastText && tokens ? { tokens } : {}),
              ...(next.length ? { next } : {}),
              createdAt: ts,
            });
            text = "";
            next = [];
          }
          const step = makeStep(b.id, b.name, b.arguments ?? {}, label);
          if (modelMs !== undefined) {
            step.modelMs = modelMs;
            modelMs = undefined;
          }
          const index = (callIdsByMsg.get(m.id) ?? []).length;
          stepById.set(b.id, { step, msgId: m.id, index, startedAt: ts });
          const arr = callIdsByMsg.get(m.id) ?? [];
          arr.push(b.id);
          callIdsByMsg.set(m.id, arr);
          pushStep(t, step);
        }
      }
      if (text.trim()) {
        t.items.push({ type: "text", id: m.id, markdown: text.trim(), streaming: false, ...(m.runId ? { runId: m.runId } : {}), ...(tokens ? { tokens } : {}), ...(next.length ? { next } : {}), createdAt: ts });
      }
      if (m.data?.stopReason === "error" && m.data?.errorMessage)
        t.items.push({ type: "error", id: `${m.id}-err`, message: String(m.data.errorMessage) });
    } else if (m.role === "toolResult") {
      const callId = m.data?.toolCallId;
      const meta = stepById.get(callId);
      if (!meta) continue;
      const resultText = textOf(m);
      meta.step.result = resultText;
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      resultTsByStep.set(callId, ts);
      // fix F3：起点是同一条消息里前一个调用的结果时间；没有前一个，或前一个还没结果，就退回消息自己的时间戳。
      const siblingIds = callIdsByMsg.get(meta.msgId) ?? [];
      const prevId = meta.index > 0 ? siblingIds[meta.index - 1] : undefined;
      const start = prevId !== undefined ? (resultTsByStep.get(prevId) ?? meta.startedAt) : meta.startedAt;
      // durable 运行时给出了工具耗时就直接用；旧数据才按时间戳相减
      meta.step.durationMs = messageDurationMs(m) ?? Math.max(0, ts - start);
      if (m.data?.details !== undefined) meta.step.details = m.data.details;
      const reused = reusedStepOf(m.data?.details);
      if (reused !== undefined) meta.step.reused = reused;
      meta.step.resultEntryId = m.id;
      // fix F6：运行中止时补写的取消文本不算失败，标记为 stopped；被拒绝的审批仍然是 error。
      // 收尾轮里被平台拦下的调用（运行保护）同样只是没执行，不算失败
      const isError = Boolean(m.data?.isError);
      meta.step.status = isError && (resultText.includes(CANCELLED_TEXT) || isAbortedToolResult(resultText) || isFinalBlockText(resultText)) ? "stopped" : isError ? "error" : "done";
      if ((meta.step.toolName === "create_artifact" || meta.step.toolName === "save_asset" || meta.step.toolName === "publish_app") && !isError) {
        const a = parseArtifact(resultText);
        meta.step.artifactId = a?.id;
        if (a?.version !== undefined) meta.step.artifactVersion = a.version;
      }
      if (meta.step.toolName === "preview_app" && !isError) meta.step.preview = parsePreview(resultText, m.data?.details);
      if (!isError) {
        const refName = referenceStepName(meta.step.toolName, meta.step.args, resultText) ?? ontologyStepName(meta.step.toolName, meta.step.args, resultText, locale());
        if (refName) meta.step.name = refName;
      }
      if ((meta.step.toolName === "save_integration" || meta.step.toolName === "test_integration") && !isError) meta.step.integration = parseIntegration(resultText);
    }
  }

  // fix F9：已经发出下一条消息、后端还没确认时，先追加一轮 pending 用户消息；后面所有"最后一轮"相关的
  // 逻辑（运行中标记、awaiting、流式文本、提示、错误）都落在这一轮上，上一轮不再被当成运行中。
  if (pendingUser) {
    turns.push({
      id: "pending-user",
      user: {
        id: "pending-user",
        text: pendingUser,
        createdAt: Date.now(),
        ...(pendingAttachments?.length ? { files: pendingAttachments } : {}),
        ...(pendingReferences?.length ? { references: pendingReferences } : {}),
        ...(pendingMention ? { mention: pendingMention } : {}),
        ...(pendingEditorB ? { editorB: true } : {}),
      },
      items: [],
      running: false,
    });
  }

  // 实时状态合并（只影响最后一轮）
  const lastTurn = turns[turns.length - 1];
  const subagentSteps = (): Step[] =>
    lastTurn ? lastTurn.items.flatMap((i) => (i.type === "steps" ? i.steps : [])).filter((s) => s.kind === "subagent") : [];

  for (const tool of Object.values(tools)) {
    const meta = stepById.get(tool.callId);
    if (meta) {
      if (meta.step.result === undefined && tool.status !== "running") {
        meta.step.result = liveResultText(tool.result);
        meta.step.status = tool.status === "error" && (isFinalBlockText(meta.step.result) || isAbortedToolResult(meta.step.result)) ? "stopped" : tool.status;
        const details = (tool.result as { details?: unknown } | undefined)?.details;
        if (details !== undefined) meta.step.details = details;
        const reused = reusedStepOf(details);
        if (reused !== undefined) meta.step.reused = reused;
        if (tool.status === "done") {
          const refName = referenceStepName(meta.step.toolName, meta.step.args, meta.step.result) ?? ontologyStepName(meta.step.toolName, meta.step.args, meta.step.result, locale());
          if (refName) meta.step.name = refName;
        }
        if (tool.durationMs !== undefined) meta.step.durationMs = tool.durationMs;
        else if (tool.finishedAt) meta.step.durationMs = tool.finishedAt - meta.startedAt;
      }
      // 还在跑的这一步：最近一次取数进度（结束后 tool 整条换成结果，不再带）
      if (tool.status === "running" && tool.progress && meta.step.result === undefined) meta.step.progress = { ...tool.progress, since: tool.startedAt };
      continue;
    }
    if (!lastTurn) continue;
    // fix F1：名称匹配规则改成前缀匹配（forwardedName.startsWith(step.name + " · ")），
    // 这样 Agent 名字本身含 " · " 时也能正确识别；候选里按时间区间选归属，找不到就退回最后一个。
    const candidates = subagentSteps().filter((s) => tool.name.startsWith(s.name + " · "));
    if (!candidates.length) continue;
    const within = candidates.find((s) => {
      const iv = stepInterval(s, tools, stepById, resultTsByStep);
      return tool.startedAt >= iv.start && tool.startedAt <= iv.end;
    });
    const parent = within ?? candidates[candidates.length - 1];
    const childName = tool.name.slice(parent.name.length + 3);
    // 子 Agent 自己的任务标题不是步骤
    if (childName === TASK_TITLE_TOOL) continue;
    const args = (tool.args ?? {}) as Record<string, unknown>;
    parent.children.push({
      id: tool.callId,
      kind: childName.includes(" / ") ? "mcp" : "tool",
      kindLabel: childName.includes(" / ") ? "MCP" : t("kind::工具"),
      name: childName,
      toolName: childName,
      args,
      argsSummary: argsSummary(childName, args),
      status: tool.status,
      durationMs: tool.durationMs ?? (tool.finishedAt ? tool.finishedAt - tool.startedAt : undefined),
      result: liveResultText(tool.result),
      children: [],
    });
  }

  // 刷新后子 Agent 的步骤（Phase 4）：转发事件只在运行中可见；会话详情带回的 subRuns 是持久化的
  // 子 lane 转录，按 parentToolCallId 精确挂到 call_agent 步骤下。运行中已经有转发来的子步骤时
  // 不重复挂。子转录本身递归用 buildTurns 归并，取其中全部步骤作为 children。
  for (const sub of input.subRuns ?? []) {
    const meta = sub.parentToolCallId ? stepById.get(sub.parentToolCallId) : undefined;
    // 临时子任务（run_subtasks）一次调用下有几个子运行：按件挂（attachSubtasks）
    if (!meta || meta.step.children.length || meta.step.toolName === SUBTASK_TOOL) continue;
    // 递归时带上 subRuns：孙级子 Agent 的步骤也能挂回去（评审 M9）
    const childTurns = buildTurns({ messages: sub.messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, subRuns: input.subRuns });
    meta.step.children = childTurns.flatMap((t) => t.items.flatMap((i) => (i.type === "steps" ? i.steps : [])));
  }

  // 没有结果的步骤：运行中、且在最后一轮里 → running；否则 → stopped。
  for (const t of turns) {
    const live = running && t === lastTurn;
    for (const item of t.items) {
      if (item.type !== "steps") continue;
      for (const s of item.steps) {
        if (s.result !== undefined || s.status === "done" || s.status === "error") continue;
        s.status = live ? "running" : "stopped";
      }
    }
  }

  // 临时子任务（run_subtasks）：「同时做 N 件事」下面挂每件一行，每行挂它自己的步骤（subtaskSteps.ts）
  for (const t of turns) {
    const live = running && t === lastTurn;
    for (const item of t.items) {
      if (item.type !== "steps") continue;
      for (const s of item.steps)
        attachSubtasks(s, {
          running: live,
          tools: live ? tools : {},
          subtasks: live ? input.subtasks : undefined,
          subRuns: input.subRuns,
          approvals: live ? approvals : [],
          childSteps: (sub) => buildTurns({ messages: sub.messages, running: false, partial: "", tools: {}, approvals: [], notices: [], error: null, label, subRuns: input.subRuns }).flatMap((x) => x.items.flatMap((i) => (i.type === "steps" ? i.steps : []))),
          forwardedStep: (tool, childName) => {
            if (childName === TASK_TITLE_TOOL) return null;
            const args = (tool.args ?? {}) as Record<string, unknown>;
            const info = label(childName, args);
            return {
              id: tool.callId,
              kind: info.kind,
              kindLabel: info.kindLabel,
              name: info.name,
              toolName: childName,
              args,
              argsSummary: argsSummary(childName, args),
              status: tool.status,
              durationMs: tool.durationMs ?? (tool.finishedAt ? tool.finishedAt - tool.startedAt : undefined),
              result: liveResultText(tool.result),
              children: [],
            };
          },
        });
    }
  }

  // fix F2：待审批项按顺序找目标步骤（只在运行中的最后一轮里做），找到一个就停：
  // 1. toolName 与参数都完全一致；2. 找不到就退回 toolName 一致的第一个（后端规范化过参数）；
  // 3. 都找不到，且能从审批名里拆出子 Agent 前缀，就挂到匹配的最后一个 subagent 步骤上。
  if (running && lastTurn) {
    const unresolved = () =>
      lastTurn.items.flatMap((i) => (i.type === "steps" ? i.steps : [])).filter((s) => s.status === "running");
    for (const a of approvals) {
      const byTool = a.tool ? unresolved().filter((s) => s.toolName === a.tool) : [];
      let target: Step | undefined = byTool.find((s) => sameArgs(a.args, s.args)) ?? byTool[0];
      if (!target) {
        const fwd = splitForwardedName(a.name);
        if (fwd) {
          const subCandidates = unresolved().filter((s) => s.kind === "subagent" && a.name.startsWith(s.name + " · "));
          target = subCandidates.at(-1);
        }
      }
      if (target) target.status = "awaiting";
    }
  }

  // I5：运行中、或者已经发出下一条（pending 轮）时，最后一轮不是这次运行的，不补
  const settled = !running && !pendingUser ? lastRun : undefined;
  // cancelled：超时或用户停止 → 提示；interrupted：服务升级 / 重启时把在途运行标成这个状态 → 中断项（F8，可继续）
  const runNotice = settled?.status === "cancelled" && settled.error ? settled.error : null;
  const interrupted = input.interrupted ?? (settled?.status === "interrupted" ? interruptedText(settled.error) : null);
  const runError = settled?.status === "failed" && settled.error ? settled.error : null;

  if (approvals.length || partial || notices.length || error || runNotice || runError || interrupted) {
    const t = current();
    if (approvals.length) {
      const lastSteps = t.items.map((i) => i.type).lastIndexOf("steps");
      const item: TurnItem = { type: "approvals", id: nextId("approvals"), approvals };
      if (lastSteps >= 0) t.items.splice(lastSteps + 1, 0, item);
      else t.items.push(item);
    }
    for (const nt of notices) t.items.push({ type: "notice", id: nt.id, tone: nt.tone, text: nt.text, ...(nt.mcp ? { mcp: nt.mcp } : {}), ...(nt.model ? { model: nt.model } : {}) });
    // 实时 run_finished 已经加过同一条提示（runState 的 cancelled 分支）时不重复
    if (runNotice && !t.items.some((i) => i.type === "notice" && i.text === runNotice))
      t.items.push({ type: "notice", id: "last-run-notice", tone: "info", text: runNotice });
    if (interrupted) t.items.push({ type: "interrupted", id: "interrupted", text: interrupted });
    if (partial) t.items.push({ type: "text", id: "partial", markdown: partial, streaming: true, createdAt: Date.now() });
    if (error) {
      // fix F7：这一轮已经有一条 message 完全相同的 error 项（多半来自 assistant 消息的
      // stopReason:"error"）就不再追加实时错误，避免同一个错误显示两遍。
      const dup = t.items.some((i) => i.type === "error" && i.message === error);
      if (!dup) t.items.push({ type: "error", id: nextId("error"), message: error, ...(errorKind ? { kind: errorKind } : {}) });
    }
    // 最后一轮已经有错误项（assistant 的 stopReason:error，或者刚才的实时错误）时不补
    if (runError && !t.items.some((i) => i.type === "error")) t.items.push({ type: "error", id: "last-run-error", message: runError, kind: "run" });
  }
  // 还在生成的卡片（调用还没落库）：在流式文字后面放一个在跑的 show_card 步骤，参数是骨架；落库后消息里的同一个调用接手（同一个 key，位置不跳）
  if (running)
    for (const [callId, sk] of Object.entries(input.cardDrafts ?? {})) {
      if (stepById.has(callId)) continue;
      current().items.push({ type: "card", id: `card-${callId}`, step: makeStep(callId, SHOW_CARD, skeletonArgs(sk), label) });
    }
  if (running) current().running = true;
  markRetried(turns);
  splitCardSteps(turns);
  markSupersededCards(turns);
  attachQuestions(turns, input.questions ?? [], running);
  for (const turn of turns)
    for (const item of turn.items) {
      if (item.type !== "steps") continue;
      for (const st of item.steps) {
        const kind = st.integrationTool && st.status === "error" ? notConnectedKind(st.result) : null;
        if (kind) st.needsConnection = kind;
      }
    }
  // 模型没给任务标题的运行：用服务端的兜底标题（shared/auto-task-title.ts），不回落到「正在处理」
  if (input.autoTasks?.size)
    for (const turn of turns) {
      const auto = !turn.task && turn.runId ? input.autoTasks.get(turn.runId) : undefined;
      if (auto) turn.task = auto;
    }
  return turns;
}

export const SHOW_CARD = "show_card";
export const ASK_USER = "ask_user";
/** 不收进步骤列表、作为独立块出现在原位置的工具 */
const STANDALONE = new Set([SHOW_CARD, ASK_USER]);
/** 结果里带卡片的工具（服务端生成的本体变更清单，计划 M2-5）：完成且有卡片时作为卡片显示，否则是普通步骤 */
export const CARD_RESULT_TOOLS = new Set(["save_ontology", "propose_ontology_changes", "show_ontology_changes"]);
/** 结果里可能带卡片的工具：上面这些，加上本体动作（onto_*：提交主管评审时结果是 ontology_action 卡片，计划 P1 N4） */
export const isCardResultTool = (name: string) => CARD_RESULT_TOOLS.has(name) || name.startsWith("onto_");

/**
 * 交互卡片（spec §3.8）：show_card 的步骤从步骤列表里拿出来，作为独立的 card 项放在它原来的位置，
 * 前后的步骤各自成组。步骤对象不变（结果、状态照常由上面的逻辑填好）。
 */
/**
 * 内部重试（UX 审查 #4）：失败的一步之后，这一轮里同一个工具又成功了——多半是参数被退回、Kumi 照着改好再调——
 * 标 retried，摘要不算它的失败、写「N 个已自行处理」（与底栏 RunStatus 同一条规则）。展开后那一步仍在，写明「已自行处理」。
 */
function markRetried(turns: Turn[]) {
  for (const t of turns) {
    const all = t.items.flatMap((i) => (i.type === "steps" ? i.steps : i.type === "card" || i.type === "question" || i.type === "app" ? (i.step ? [i.step] : []) : []));
    all.forEach((s, k) => {
      if (s.status === "error" && all.slice(k + 1).some((x) => x.toolName === s.toolName && x.status === "done")) s.retried = true;
    });
  }
}

function splitCardSteps(turns: Turn[]) {
  // 应用工具的界面（交互卡片 §5.5）同样从步骤列表里拿出来
  const standalone = (s: Step) => STANDALONE.has(s.toolName) || !!appUiOf(s) || (isCardResultTool(s.toolName) && !!cardOf(s));
  for (const t of turns) {
    if (!t.items.some((i) => i.type === "steps" && i.steps.some(standalone))) continue;
    const out: TurnItem[] = [];
    for (const item of t.items) {
      if (item.type !== "steps" || !item.steps.some(standalone)) {
        out.push(item);
        continue;
      }
      let group: Step[] = [];
      let k = 0;
      const flush = () => {
        if (group.length) out.push({ type: "steps", id: k++ === 0 ? item.id : `${item.id}-${k}`, steps: group });
        group = [];
      };
      for (const s of item.steps) {
        if (!standalone(s)) group.push(s);
        else {
          flush();
          if (appUiOf(s)) out.push({ type: "app", id: `app-${s.id}`, step: s, autoLoad: false });
          else out.push(s.toolName === SHOW_CARD || isCardResultTool(s.toolName) ? { type: "card", id: `card-${s.id}`, step: s } : { type: "question", id: `question-${s.id}`, step: s });
        }
      }
      flush();
    }
    t.items = out;
  }
  // 同一会话里同一应用、同一工具的多次结果：只有最新的一个自动加载
  const latest = new Map<string, Extract<TurnItem, { type: "app" }>>();
  for (const t of turns)
    for (const i of t.items)
      if (i.type === "app") {
        latest.set(viewKeyOf(appUiOf(i.step)!), i);
      }
  for (const i of latest.values()) i.autoLoad = true;
}

type CardLike = { status: string; details?: unknown };

/** 卡片上的对象：表格每行第一个文字格、图表的横轴值、指标卡 / 对比卡的项名 */
function cardObjects(card: unknown): Set<string> {
  const d = ((card as { data?: unknown })?.data ?? {}) as { rows?: unknown[]; items?: { label?: unknown }[]; columns?: { key: string; type?: string }[]; x?: { key?: string } };
  const out = new Set<string>();
  const textKey = d.columns?.find((c) => c.type === "text")?.key ?? d.x?.key;
  for (const r of Array.isArray(d.rows) ? d.rows : []) {
    const v = r && typeof r === "object" && textKey ? (r as Record<string, unknown>)[textKey] : undefined;
    if (typeof v === "string" && v.trim()) out.add(v.trim());
  }
  for (const it of Array.isArray(d.items) ? d.items : []) if (typeof it?.label === "string" && it.label.trim()) out.add(it.label.trim());
  return out;
}
/** 两张卡片讲的是同一批对象：对象名有一半以上（按少的那张算）相同 */
function sameObjects(a: unknown, b: unknown): boolean {
  const x = cardObjects(a);
  const y = cardObjects(b);
  if (!x.size || !y.size) return false;
  const common = [...x].filter((v) => y.has(v)).length;
  return common >= 1 && common * 2 >= Math.min(x.size, y.size);
}
const cardOf = (s: CardLike) => {
  const d = s.details as { kind?: string; card?: { title?: string; type?: string }; verification?: { status?: string } } | undefined;
  return s.status === "done" && d?.kind === "card" && d.card ? d : null;
};

/**
 * 同一轮里，后面又有一张同标题的卡片（不论核对结果），或数字没核对上的卡片后面有讲同一批对象的卡片（不论标题、类型）时，前一张就是被它取代的：
 * 收起成一行「已被下面的卡片取代」（可以展开，不删除——审计要看得到）。
 */
function markSupersededCards(turns: Turn[]) {
  for (const t of turns) {
    const cards = t.items.filter((i): i is Extract<TurnItem, { type: "card" }> => i.type === "card");
    cards.forEach((item, k) => {
      const d = cardOf(item.step);
      if (!d) return;
      const degraded = d.verification?.status === "degraded";
      const later = cards.slice(k + 1).some((x) => {
        const o = cardOf(x.step);
        // 同标题的重新展示（模型按核对结果改了再出一张、补了一列再出一张）不论核对结果都算替换——包括数字都有出处、只是口径核对没过的
        // （2026-10-14 走查：英文回答同一张卡片出现 3 次；复测：同一卡片发两次，第一张缺 ROAS 列）；
        // 前一张没核对上（有没出处的数）：同一轮后面讲同一批对象的卡片（行名 / 项名有一半以上相同）不论标题、类型都替换它——
        // 不能留着带错数的旧卡（真实复测 r5 q4b：换了个标题重发一张删掉数字列的卡，带警示的错数旧卡仍然显示）；讲别的东西的卡片不收
        // 不同标题、同类型、后一张核对通过的照旧也算（走查 8：同一张卡出现两次）
        return !!o && (o.card!.title === d.card!.title || (degraded && (sameObjects(d.card, o.card) || (o.verification?.status === "verified" && o.card!.type === d.card!.type))));
      });
      if (later) item.superseded = true;
    });
  }
}

/**
 * 等你回答的提问挂到对应的 ask_user 步骤上（按 toolCallId）；找不到步骤的（子 Agent 转发来的）作为独立的提问项放在最后一轮末尾。
 * 运行结束后没有待回答的提问（服务端已按超时 / 取消落定）。
 */
function attachQuestions(turns: Turn[], questions: PendingQuestion[], running: boolean) {
  if (!questions.length || !running) return;
  const items = turns.flatMap((t) => t.items);
  const rest: PendingQuestion[] = [];
  for (const q of questions) {
    const item = items.find((i) => i.type === "question" && i.step && i.step.id === q.toolCallId) as Extract<TurnItem, { type: "question" }> | undefined;
    if (item && !q.source) item.pending = q;
    else rest.push(q);
  }
  const last = turns.at(-1);
  if (last) for (const q of rest) last.items.push({ type: "question", id: `question-${q.actionId}`, pending: q });
}

/**
 * 系统集成动作因为「没连接 / 授权失效」而失败（K-13）：认服务端写给模型的报错（server/engine/tools.ts 的集成动作工具，
 * 写进会话的总是中文源文案）。返回 connect（还没连接）/ reauth（授权已失效），其余错误 null。
 */
export function notConnectedKind(resultText: string | undefined): "connect" | "reauth" | null {
  if (!resultText) return null;
  // i18n-ignore：匹配服务端固定输出的报错，不是界面文案
  if (/^还没有连接「[^」]*」：/.test(resultText)) return "connect";
  // i18n-ignore：同上
  if (/^「[^」]*」的授权已失效：/.test(resultText)) return "reauth";
  return null;
}

/**
 * 这一轮要挂的集成卡片（K-36）：save / test_integration 每次都带回集成，同一个集成只显示一张——挂在它最后出现的那一步后面，
 * 用那一步的状态（最新的）。
 */
export function integrationCards(turn: Turn): { stepId: string; integration: IntegrationRef }[] {
  const last = new Map<string, { stepId: string; integration: IntegrationRef }>();
  for (const i of turn.items) if (i.type === "steps") for (const s of i.steps) if (s.integration) {
    last.delete(s.integration.id);
    last.set(s.integration.id, { stepId: s.id, integration: s.integration });
  }
  return [...last.values()];
}

export type ConnectionNeed = { stepId: string; integration: { id: string; name: string }; kind: "connect" | "reauth" };

/**
 * 这一轮要挂的「需要连接」卡片：每个集成一张（挂在它第一次失败的步骤后面）；同一轮里这个集成之后又调用成功了就不挂。
 */
export function connectionNeeds(turn: Turn): ConnectionNeed[] {
  const steps = turn.items.flatMap((i) => (i.type === "steps" ? i.steps : []));
  const out: ConnectionNeed[] = [];
  for (const [index, s] of steps.entries()) {
    if (!s.needsConnection || !s.integrationTool) continue;
    const id = s.integrationTool.id;
    if (out.some((x) => x.integration.id === id)) continue;
    if (steps.slice(index + 1).some((x) => x.integrationTool?.id === id && x.status === "done")) continue;
    out.push({ stepId: s.id, integration: s.integrationTool, kind: s.needsConnection });
  }
  return out;
}

/**
 * buildTurns 的 lastRun 输入（I5）：最后一次运行已经结束（不在 running / awaiting_approval / queued），
 * 并且就是页面当前这一代的运行（liveRunId 为空——刚加载的页面——或者与它相同）时才返回。
 * 页面上刚结束的新运行还没重新拉取到 runs 时，runs 里最后一条还是上一次的：不能把它的结果挂到新一轮上。
 */
export function lastSettledRun<R extends { id: string; status: string }>(runs: R[], liveRunId: string | null): R | undefined {
  const last = runs.at(-1);
  // 排队中（server/engine/run-queue.ts）也还没结束
  if (!last || last.status === "running" || last.status === "awaiting_approval" || last.status === "queued") return undefined;
  return liveRunId === null || liveRunId === last.id ? last : undefined;
}

/** 结构相等（只含普通对象、数组与基本类型，buildTurns 的输出就是这样） */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => deepEqual(x, bb[i]));
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * 结构共享（F6）：buildTurns 每次都产出全新对象；流式输出时只有最后一轮在变。这里把内容没变的条目、用户消息、
 * 整轮都换回上一次的对象，React.memo（TurnView、AssistantText、StepGroup）才能跳过它们，不用每个 token 都重新解析
 * 整个会话的 Markdown。条目按 id 对应。
 */
export function stabilizeTurns(prev: Turn[] | undefined, next: Turn[]): Turn[] {
  if (!prev?.length) return next;
  const prevTurns = new Map(prev.map((t) => [t.id, t]));
  let allSame = prev.length === next.length;
  const out = next.map((t, idx) => {
    const old = prevTurns.get(t.id);
    if (!old) {
      allSame = false;
      return t;
    }
    const oldItems = new Map(old.items.map((i) => [i.id, i]));
    const items = t.items.map((i) => {
      const o = oldItems.get(i.id);
      return o && deepEqual(o, i) ? o : i;
    });
    const user = old.user && t.user && deepEqual(old.user, t.user) ? old.user : t.user;
    const task = old.task && t.task && deepEqual(old.task, t.task) ? old.task : t.task;
    const same = user === old.user && task === old.task && old.running === t.running && old.runId === t.runId && items.length === old.items.length && items.every((i, k) => i === old.items[k]);
    if (!same || prev[idx] !== old) allSame = false;
    return same ? old : { ...t, user, items, ...(task ? { task } : {}) };
  });
  return allSame ? prev : out;
}

/** 失败原因的第一句（K-37）：到第一个句号 / 换行为止，最多 120 个字 */
/** 第一句：定义在 stepSummary.ts（步骤摘要也用），这里转出给原来的调用方 */
export { firstSentence };

export function summarizeSteps(steps: Step[]) {
  const durations = steps.map((s) => s.durationMs).filter((d): d is number => typeof d === "number");
  return {
    count: steps.length,
    names: joinList(steps.slice(0, 2).map((s) => [s.kindLabel, s.name].filter(Boolean).join(" "))),
    durationMs: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
    // Kumi 自己改好重试过的失败不算（retried，UX 审查 #4）：用户看到的失败只是真没做成的
    // 人在确认卡上拒绝的不算失败（乔布斯评审 P0-6 收尾）
    failed: steps.filter((s) => s.status === "error" && !s.retried && toolFailure(s.result).kind !== "denied" && toolFailure(s.result).kind !== "expired").length,
    /** 失败后 Kumi 自己处理了的（与底栏「N 个已自行处理」同一条规则，RunStatus.runStatusCounts） */
    recovered: steps.filter((s) => s.status === "error" && s.retried).length,
    /** 重复调用、平台直接复用了之前结果的步骤数（运行保护） */
    reused: steps.filter((s) => s.reused !== undefined).length,
  };
}

const turnSteps = (turn: Turn) => turn.items.flatMap((i) => (i.type === "steps" ? i.steps : []));

/** 发布应用失败的步骤（K-37）：会话里给失败卡片（原因 + 重试），不显示发布卡片 */
export const failedPublishes = (turn: Turn): Step[] => turnSteps(turn).filter((s) => s.toolName === "publish_app" && s.status === "error");

export function stepArtifactIds(turns: Turn[]): Set<string> {
  const ids = new Set<string>();
  for (const t of turns)
    for (const i of t.items)
      if (i.type === "steps") for (const s of i.steps) if (s.artifactId) ids.add(s.artifactId);
  return ids;
}

/** 确认卡上「N 分钟内未处理将自动拒绝」的 N：优先用服务端这次等待的时限（事件带的），老事件按 Agent 的设置，都没有时 1800 秒 */
export function approvalTimeoutOf(a: { timeoutSeconds?: number }, agent: { approvalTimeoutSeconds?: number } | undefined | null): number {
  return typeof a.timeoutSeconds === "number" && a.timeoutSeconds > 0 ? a.timeoutSeconds : (agent?.approvalTimeoutSeconds ?? 1800);
}
