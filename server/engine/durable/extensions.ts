// 适配层：Kumi 的工具体系与运行钩子在 pi-durable 下的扩展（迁移计划 docs/superpowers/plans/2026-10-13-pi-durable-migration.md §4、§5.1 B4）。
// 只提供构件，不接 wiring（运行批 R 接）。扩展按下面的顺序安装 / 选择（kumiExtensions 返回的就是这个顺序）：
//
//   kumi-tools     compileTools / compileAllTools 的结果整体转成一个扩展（tools.ts 的 toDurableTool，replay 按登记）。
//                  按需加载（deferred-tools）：会话的 pi.agent.tools 用 initialToolSelection 选出首轮可用的；
//                  load_mcp_tools 等在 execute 里经 toolContext.lane（tools.ts 的 durableLane）configure({ tools })，下一次请求生效。
//   kumi-approval  审批在 beforeTool：要确认的调用由 port 等人的决定；动作号用 api.memo（首写者胜，崩溃重跑拿到同一个）。
//                  拦截只靠返回 { block } 或抛错——pi-durable 里只有 beforeTool 的抛错等于拦截，其余钩子的抛错会被吞掉。
//                  修改后执行：改动说明存进同一个工具任务的 memo，afterTool 读出来写在结果前面（跨重启不丢）。
//   kumi-sources   出处：read_reference / query_table / search_memory 成功后在同一次调用里提交进会话文档 kumi.sources；
//                  afterTool 给成功的结果加 [step:<callId>]（show_card 除外）。排在 kumi-approval 之后，结果开头是 [step] → 改动说明 → 原内容。
//   kumi-prompt    section about-you（个人记忆「关于你」，只在记忆变化时变，缓存友好）；beforeRequest 追加运行中界面状态的尾巴（不入记录）。
//
// 一次性、要进记录的隐藏提示（资产提示 → 参考聊天记录 → 本体意图提示 → 出处 → 界面状态）不走钩子：
// submitKumiTurn 按这个顺序取，提示写成 kumi.hidden 条目（model 为 user 消息，前端不渲染），用 write 提交排在用户输入前面，
// 出处在同一处重置并记下 @ 的资产与注入的记忆。
import {
  defineDoc,
  defineEntry,
  defineExtension,
  hook,
  section,
  wrapTool,
  GenerationTask,
  ToolTask,
  type Conversation,
  type ConversationId,
  type Extension,
  type HookApi,
  type JsonObject,
  type Submission,
  type ToolExecutionResult,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord";
import type { AssistantMessage, ToolCall, UserMessage } from "@earendil-works/pi-ai";
import { toDurableTool, type DurableToolOptions, type KumiToolLike, type ReplayMarks } from "./tools";
import { deferredToolNames } from "../deferred-tools";
import type { DeferredGroup } from "../deferred-tools";
import { sourcesFromTool } from "../sources";
import { computeActionId } from "../approval";
import { MAX_SOURCES, type SourceRef } from "../../../shared/sources.ts";
import { stepMarker } from "../../../shared/step-marker.ts";
import { splitUserContent } from "../../../shared/references.ts";
import { HIDDEN_OWNER_FIELD } from "./hidden-owner.ts";
import { startupStep } from "../run-startup.ts";

export const KUMI_TOOLS = "kumi-tools";
export const KUMI_APPROVAL = "kumi-approval";
export const KUMI_SOURCES = "kumi-sources";
export const KUMI_PROMPT = "kumi-prompt";
export const KUMI_STOP_REASON = "kumi-stop-reason";

const warn = (what: string, e: unknown) => console.warn(`[durable] ${what}：` + (e instanceof Error ? e.message : String(e)));

// ---------------------------------------------------------------- kumi-stop-reason

/**
 * 带着工具调用却报 stop 的回答按调工具算（3008 上手「接上数据」，运行 run_1eab8ae3…）：Gemini 等 OpenAI 兼容服务会在
 * finish_reason 为 stop 时照样返回 tool_calls，pi-ai 原样映射成 stopReason stop，pi-durable 只在 toolUse 时执行工具——
 * 这一轮就被当成最终回答结束，工具一次都没跑（回答说「已经开始」，工作卡片挂着「未完成」）。
 * pi-durable 在 classify 里先跑 afterResponse、再用同一条消息判断 stopReason，所以在这里改写；记下来的这条回答也是 toolUse。
 * 装在每个会话扩展的最前面（kumi-run.ts sessionExtensions）：所有服务商、顶层与子 Agent 的每次生成都经过它，
 * 后面的钩子（运行追踪等）看到的已是改好的。只认 stop：length（被截断）的调用参数可能不完整，照旧不执行。
 */
export function toolUseStopReason(message: AssistantMessage): void {
  if (message.stopReason === "stop" && message.content.some((c) => c.type === "toolCall")) message.stopReason = "toolUse";
}

export function kumiStopReasonExtension(): Extension {
  return defineExtension({ name: KUMI_STOP_REASON, hooks: [hook(GenerationTask, { afterResponse: (message: AssistantMessage) => toolUseStopReason(message) })] });
}

// ---------------------------------------------------------------- kumi-tools

/**
 * 编译出的 Kumi 工具整体转成一个扩展；tc 是编译时的工具上下文（idempotent / readOnly 登记决定 replay）。
 * contextFor：按调用所在的 conversation 换工具上下文（子 Agent 的子 conversation 用子运行的 tc，恢复批 V3）。
 */
export function kumiToolsExtension<TC extends ReplayMarks>(tools: KumiToolLike<TC>[], tc: TC, options: Pick<DurableToolOptions<TC>, "contextFor" | "marks"> = {}): Extension {
  return defineExtension({ name: KUMI_TOOLS, tools: tools.map((t) => toDurableTool(t, tc, options)) });
}

/**
 * 会话首轮可用的工具：扩展里的全部工具去掉按需加载的（与 deferred-tools 的 initialActiveTools 同一挑法）。
 * 宿主在每次运行开始时 configure({ tools: initialToolSelection(...) + 之前加载过、这次仍可用的 })（host.ts resetTools）。
 */
export function initialToolSelection(ext: Extension, tc: { deferred?: DeferredGroup[] }): ToolRegistration[] {
  const deferred = deferredToolNames(tc);
  return (ext.tools ?? []).filter((t) => !deferred.has(t.name));
}

// ---------------------------------------------------------------- kumi-approval

/** 一次要确认的调用 */
export type ApprovalRequest = {
  /** 动作号：api.memo 首写者胜，重跑拿到同一个；也是 actions 表的主键 */
  actionId: string;
  call: ToolCall;
  conversationId: string;
  taskId: string;
};

/** 人的决定。approved 时可带修改后的参数与给模型看的改动说明（tool-hooks.ts 的 editNoteText） */
export type ApprovalDecision = { approved: true; arguments?: JsonObject; editNote?: string } | { approved: false; reason: string };

/**
 * 审批的业务端（运行批接 approval.ts / human-wait.ts）：
 *   needsApproval 返回 false = 这类工具不经审批，直接放行；
 *   decide 等人的决定（actions 表里已有决定就直接返回；等待要随 context.abortSignal 结束）。抛错 = 拦下这次调用。
 */
export type ApprovalPort = {
  /** conversationId：调用所在的 conversation（子 Agent 的子 conversation 按子运行判，恢复批 V3） */
  needsApproval(toolName: string, args: unknown, conversationId?: string): boolean | Promise<boolean>;
  /** 动作号的候选（api.memo 首个写入者生效）；不给时按任务号内容寻址。运行层给按运行号寻址的（与旧轨道 actions 主键同一公式） */
  actionIdFor?(call: ToolCall, taskId: string, conversationId?: string): string;
  decide(request: ApprovalRequest, context: Context): Promise<ApprovalDecision>;
};

const ACTION_MEMO = "kumi:approval-action";
const EDIT_NOTE_MEMO = "kumi:edit-note";

export function kumiApprovalExtension(port: ApprovalPort): Extension {
  return defineExtension({
    name: KUMI_APPROVAL,
    hooks: [
      hook(ToolTask, {
        async beforeTool(call: ToolCall, api: HookApi, context: Context) {
          if (!(await port.needsApproval(call.name, call.arguments, String(api.conversationId)))) return undefined;
          const candidate = port.actionIdFor?.(call, String(api.taskId), String(api.conversationId)) ?? computeActionId(String(api.taskId), call.id, call.name, call.arguments);
          const actionId = await api.memo<string>(ACTION_MEMO, candidate, context);
          const d = await port.decide({ actionId, call, conversationId: String(api.conversationId), taskId: String(api.taskId) }, context);
          if (!d.approved) return { block: d.reason };
          if (d.editNote) await api.memo<string>(EDIT_NOTE_MEMO, d.editNote, context);
          return d.arguments ? { arguments: d.arguments } : undefined;
        },
        async afterTool(_call: ToolCall, result: ToolExecutionResult, api: HookApi, context: Context) {
          const note = await api.memo<string>(EDIT_NOTE_MEMO, context);
          if (!note) return undefined;
          return { ...result, output: [{ type: "text" as const, text: note }, ...(result.output ?? [])] };
        },
      }),
    ],
  });
}

// ---------------------------------------------------------------- kumi-sources

/** 这次运行（一条用户消息）到目前为止的出处；每条消息开始时由 submitKumiTurn 重置 */
export const KumiSourcesDoc = defineDoc<{ items: SourceRef[] }>({
  kind: "kumi.sources",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: [] }),
  // 只记增量（1.1 时没写即不写基线；1.4 起必须显式给出）
  checkpointWhen: () => false,
});

const keyOf = (s: Pick<SourceRef, "kind" | "id">) => `${s.kind}\0${s.id}`;

/** 合并出处（与 server/engine/sources.ts 同一规则：同一项明细取并集最多 6 条、版本取最新、总数不超过 MAX_SOURCES）；返回是否有变化 */
export function mergeSources(items: SourceRef[], refs: SourceRef[]): boolean {
  let changed = false;
  for (const r of refs) {
    if (!r.id || !r.name) continue;
    const i = items.findIndex((x) => keyOf(x) === keyOf(r));
    if (i < 0) {
      if (items.length >= MAX_SOURCES) continue;
      items.push(JSON.parse(JSON.stringify(r)));
      changed = true;
      continue;
    }
    const a = items[i];
    const detail = [...new Set([...(a.detail ?? []), ...(r.detail ?? [])])].slice(0, 6);
    const version = r.version ?? a.version;
    const next: SourceRef = JSON.parse(JSON.stringify({ ...a, ...r, ...(detail.length ? { detail } : {}), ...(version ? { version } : {}) }));
    if (JSON.stringify(a) !== JSON.stringify(next)) {
      items[i] = next;
      changed = true;
    }
  }
  return changed;
}

/** 在一个提交里记出处 */
export async function noteSourcesTx(tx: Tx, conversationId: ConversationId, refs: SourceRef[]): Promise<void> {
  if (!refs.length) return;
  const doc = await tx.doc(KumiSourcesDoc, conversationId);
  mergeSources(doc.items as SourceRef[], refs);
}

/** 读过资产 / 检索到记忆的工具：结果成功时记下出处（sources.ts 的 sourcesFromTool） */
export const SOURCE_TOOLS = ["read_reference", "query_table", "search_memory"] as const;

function withSources(tool: ToolRegistration): ToolRegistration {
  return {
    ...tool,
    async execute(args, api, context) {
      const result = await tool.execute(args, api, context);
      if (result.isError) return result;
      try {
        const refs = sourcesFromTool(tool.name, (args ?? {}) as Record<string, unknown>, result.output);
        if (refs.length) await api.commit((tx) => noteSourcesTx(tx, api.conversationId, refs), context);
      } catch (e) {
        warn("记出处失败", e);
      }
      return result;
    },
  };
}

/**
 * 短步骤编号（server/engine/step-ids.ts）：给了就用 [step:s<N>]，结果正文里的真实调用号换成短编号；
 * 不给（测试里单独装扩展时）照旧用真实调用号
 */
export type StepIdPort = {
  /** 这次调用的短编号；memo 是同一工具任务的首写者胜 */
  assign(callId: string, memo: (candidate: string) => Promise<string>): Promise<string>;
  /** 给模型看的文字里的真实调用号换成短编号 */
  shorten(text: string): string;
  /** 编号表就绪（本进程还没分配过时先从会话记录还原） */
  ready(): Promise<void>;
};

type Msg = { role?: string; content?: unknown };
/**
 * 历史里的调用参数换成短编号（每次请求现算，不改记录）：系统代写的卡片（快速通道）、以前用真实调用号写的卡片 / 评审，参数里的
 * 「call_…#/rows」在模型看来和结果开头的 [step:s3] 是两套编号——混着看会自己拼出一个不存在的长编号（稳定性对照 S-next-click）。
 * 换法每次相同，前缀稳定
 */
export function shortenHistoryArgs<M extends Msg>(messages: readonly M[], shorten: (text: string) => string): readonly M[] | null {
  let changed = false;
  const out = messages.map((m) => {
    if (m.role !== "assistant" || !Array.isArray(m.content)) return m;
    let touched = false;
    const content = (m.content as { type?: string; arguments?: unknown }[]).map((b) => {
      if (b?.type !== "toolCall" || !b.arguments || typeof b.arguments !== "object") return b;
      const raw = JSON.stringify(b.arguments);
      const next = shorten(raw);
      if (next === raw) return b;
      touched = true;
      return { ...b, arguments: JSON.parse(next) };
    });
    if (!touched) return m;
    changed = true;
    return { ...m, content };
  });
  return changed ? out : null;
}

/** 结果里的文本块逐个换编号；没有变化时原样返回 */
function shortenContent(result: ToolExecutionResult, shorten: (text: string) => string): ToolExecutionResult {
  let changed = false;
  const content = (result.output ?? []).map((b) => {
    if (b?.type !== "text" || typeof b.text !== "string" || b.text.length > 200_000) return b;
    const text = shorten(b.text);
    if (text === b.text) return b;
    changed = true;
    return { ...b, text };
  });
  return changed ? { ...result, output: content } : result;
}

export function kumiSourcesExtension(steps?: StepIdPort): Extension {
  return defineExtension({
    name: KUMI_SOURCES,
    wraps: SOURCE_TOOLS.map((name) => wrapTool({ name } as ToolRegistration, withSources)),
    hooks: [
      hook(ToolTask, {
        async afterTool(call: ToolCall, result: ToolExecutionResult, api: HookApi, context: Context) {
          if (!steps) {
            if (result.isError || call.name === "show_card") return undefined;
            return { ...result, output: [{ type: "text" as const, text: stepMarker(call.id) }, ...(result.output ?? [])] };
          }
          // 出错的结果没有编号；退回原因里提到的调用号换成模型认识的短编号
          if (result.isError) {
            const out = shortenContent(result, steps.shorten);
            return out === result ? undefined : out;
          }
          const id = await steps.assign(call.id, (candidate) => api.memo<string>("kumi.step-id", candidate, context));
          // show_card 的结果自己写了 [step:<调用号>]（评审要用），对正说明里也写着调用号：换成短编号（这次的编号刚登记过）。
          // 取数这类工具的结果是数据，不改（数据里的文字可能碰巧和某个调用号一样）
          if (call.name === "show_card") return shortenContent(result, (t) => steps.shorten(t).split(stepMarker(call.id)).join(stepMarker(id)));
          return { ...result, output: [{ type: "text" as const, text: stepMarker(id) }, ...(result.output ?? [])] };
        },
      }),
      ...(steps
        ? [
            hook(GenerationTask, {
              async beforeRequest(request: { readonly messages: readonly Msg[] }) {
                try {
                  await steps.ready();
                  const messages = shortenHistoryArgs(request.messages, steps.shorten);
                  return messages ? ({ messages } as never) : undefined;
                } catch (e) {
                  warn("历史调用参数换短编号失败", e);
                  return undefined;
                }
              },
            }),
          ]
        : []),
    ],
  });
}

// ---------------------------------------------------------------- kumi-prompt

export type PromptPort = {
  /** 个人记忆「关于你」（memory/inject.ts 的 aboutYouSection；不该带时返回空串） */
  aboutYou?: () => Promise<string>;
  /** 运行中界面又更新了的状态（ui/context.ts 的 uiContextFor）：每次请求追加在末尾，不入记录 */
  uiTail?: (conversationId: string) => Promise<string | null | undefined>;
};

export function kumiPromptExtension(port: PromptPort): Extension {
  return defineExtension({
    name: KUMI_PROMPT,
    // 只在给了 aboutYou 时才声明这一节：pi-durable 按 section key 合并，空的同名节会吞掉别的扩展的同名节
    sections: !port.aboutYou ? [] : [
      section(
        "about-you",
        async () => {
          try {
            return (await port.aboutYou?.())?.trim() || undefined;
          } catch (e) {
            warn("关于你读取失败，本轮不注入", e);
            return undefined;
          }
        },
        { tag: false },
      ),
    ],
    hooks: port.uiTail
      ? [
          hook(GenerationTask, {
            async beforeRequest(request, api: HookApi) {
              const text = (await port.uiTail!(String(api.conversationId)).catch((e) => (warn("界面状态读取失败", e), null)))?.trim();
              if (!text) return undefined;
              const tail: UserMessage = { role: "user", content: [{ type: "text", text }], timestamp: Date.now() };
              return { messages: [...request.messages, tail] };
            },
          }),
        ]
      : [],
  });
}

// ---------------------------------------------------------------- 隐藏提示 + 一条用户消息

/** 只给模型看的提示（会话里不显示）；data.type 是原来的 customType（kumi.asset_hints / kumi.chat_history / kumi.ontology_hint / kumi.ui_context） */
export const KumiHiddenEntry = defineEntry<{ type: string }>("kumi.hidden");

export type HiddenType = "kumi.asset_hints" | "kumi.chat_history" | "kumi.ontology_hint" | "kumi.ui_context";

type Hint = (text: string) => string | null | undefined | Promise<string | null | undefined>;

/** 一条用户消息开始时要取的东西，按这个顺序：资产提示 → 参考聊天记录 → 本体意图提示 → 出处 → 界面状态 */
export type TurnPrelude = {
  assetHints?: Hint;
  chatHistory?: Hint;
  ontologyHint?: Hint;
  /** 这条消息 @ 的资产（mentionedAssetSources）、注入的个人记忆等 */
  sources?: (text: string) => SourceRef[] | Promise<SourceRef[]>;
  uiContext?: Hint;
  /** 插话（steer / followUp 并进当前运行）：不清零本次运行的出处 */
  keepSources?: boolean;
  /** 发起人的用户号：隐藏条目记在它名下，别人接着这个会话发消息时请求里不带（hidden-owner.ts） */
  owner?: string;
};

/** 用户消息里 @ 的资产 → 出处 */
export function mentionedAssetSources(text: string): SourceRef[] {
  return splitUserContent(text).refs.map((r) => ({ kind: "asset" as const, id: r.id, name: r.name, ...(r.kind ? { assetKind: r.kind } : {}), detail: ["mention"] }));
}

const inputText = (content: UserMessage["content"]) =>
  typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("\n");

export type TurnInput = {
  content: UserMessage["content"];
  requestId?: string;
  whenBusy?: "steer" | "followUp" | "reject";
};

/**
 * 提交一条用户消息，前面带上隐藏提示。任何一步失败只跳过那一步（提示不影响回答）。
 * 提示用 write 提交：空闲时立即落进记录、排在用户输入前面；忙时与输入一起排队，在边界处先放 write 再放输入
 * （followUp 的输入要等到运行结束才放，提示会在更早的边界落进记录，模型看到的先后不变）。
 * whenBusy: "reject" 不带提示：输入被拒时已提交的 write 撤不回。
 */
export async function submitKumiTurn(conversation: Conversation, input: TurnInput, prelude: TurnPrelude, context: Context): Promise<Submission> {
  const text = inputText(input.content);
  const hidden: { type: HiddenType; text: string }[] = [];
  let sources: SourceRef[] | null = null;
  const steps: [string, () => Promise<void>][] = [
    ["kumi.asset_hints", async () => void (await take("kumi.asset_hints", prelude.assetHints))],
    ["kumi.chat_history", async () => void (await take("kumi.chat_history", prelude.chatHistory))],
    ["kumi.ontology_hint", async () => void (await take("kumi.ontology_hint", prelude.ontologyHint))],
    ["sources", async () => void (sources = prelude.sources ? await prelude.sources(text) : [])],
    ["kumi.ui_context", async () => void (await take("kumi.ui_context", prelude.uiContext))],
  ];
  async function take(type: HiddenType, fn: Hint | undefined) {
    const t = fn ? (await fn(text))?.trim() : null;
    if (t) hidden.push({ type, text: t });
  }
  for (const [what, run] of steps) {
    try {
      await startupStep(what, run);
    } catch (e) {
      warn(`${what} 失败，本轮不带`, e);
    }
  }
  // 出处按消息算：新消息开始时清零，再记下 @ 的资产与注入的记忆（插话并进当前运行时不清零）
  if (!prelude.keepSources) try {
    const refs: SourceRef[] = sources ?? [];
    await conversation.commit(async (tx) => {
      const doc = await tx.doc(KumiSourcesDoc, conversation.id);
      doc.items.splice(0, doc.items.length);
      mergeSources(doc.items as SourceRef[], refs);
    }, context);
  } catch (e) {
    warn("记出处失败", e);
  }
  if (input.whenBusy !== "reject")
    for (const h of hidden)
      await conversation.submit(
        {
          type: "write",
          entry: {
            kind: KumiHiddenEntry.kind,
            // kumiOwner：这条隐藏提示属于谁（server/engine/durable/hidden-owner.ts 按它过滤别人的运行）
            model: [{ role: "user", content: [{ type: "text", text: h.text }], timestamp: Date.now(), ...(prelude.owner ? { [HIDDEN_OWNER_FIELD]: prelude.owner } : {}) } as UserMessage],
            data: { type: h.type, ...(prelude.owner ? { owner: prelude.owner } : {}) },
          },
        },
        context,
      );
  return conversation.submit(
    { type: "input", content: input.content, ...(input.requestId ? { requestId: input.requestId } : {}), ...(input.whenBusy ? { whenBusy: input.whenBusy } : {}) },
    context,
  );
}

// ---------------------------------------------------------------- 组装

/** Kumi 的扩展，按安装 / 选择顺序 */
export function kumiExtensions<TC extends ReplayMarks>(o: { tools: KumiToolLike<TC>[]; toolContext: TC; approval: ApprovalPort; prompt?: PromptPort }): Extension[] {
  return [kumiToolsExtension(o.tools, o.toolContext), kumiApprovalExtension(o.approval), kumiSourcesExtension(), kumiPromptExtension(o.prompt ?? {})];
}
