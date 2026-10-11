// ask_user：用表单向人提问（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.3）。
// 暂停与恢复复用确认的等人机制（server/engine/human-wait.ts）：问题写成 actions 行（kind=question，awaiting_input），
// 发 input_required，等人回答；回答经 POST /actions/:id/answer 写库后唤醒（别的实例在轮询里拿到）。
// 跳过、超时、运行被取消都不是工具错误：模型拿到「没人回答」并按最合理的假设继续。
// replay safe：崩溃重放时先查 actions 行，已回答 / 跳过 / 过期的直接返回，不重复问。
import { Type } from "typebox";
import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs } from "../../db/entities.ts";
import { audit, authorize, fail, now, requireRun, resource, type Context } from "../../store";
import { emit } from "../../runtime";
import { liveRedactor } from "../../redact.ts";
import { computeActionId } from "../approval";
import { openWait, takeWaiter, waitForHuman } from "../human-wait";
import { rootRunOf } from "../run-tree";
import { uiAvailability } from "../interactive";
import { coerceFormValues, normalizeFormSchema, splitPending, validateFormValues, withPending, type FormError, type FormSchema, type FormValues } from "../../../shared/schema-form.ts";
import { parseJsonString, prepareJsonArgs } from "../../../shared/tool-args.ts";
import { decisionFormProblems, decisionProblemsText, exampleDecisionForm, exampleText, repairDecisionForm } from "../../../shared/ontology/decisions.ts";
import { buildStepOf } from "../../ontology/build/session-step.ts";
import { translate } from "../../../shared/i18n/index.ts";
import type { AgentConfig } from "../../../shared/types";
import type { ToolContext } from "../tools";

export const ASK_USER = "ask_user";

/** from：问题不是 Agent 自己问的时写明来源（外部 MCP 服务的 elicitation），提问卡上显示「来自 MCP 服务「X」」 */
export type QuestionArgs = { title: string; description?: string; form: FormSchema; submitLabel?: string; allowSkip: boolean; from?: { kind: "mcp"; name: string } };
export type QuestionStatus = "awaiting_input" | "answered" | "skipped" | "expired";
/** ask_user 工具结果的 details（界面靠它在刷新后显示已回答的内容） */
export type QuestionDetails = QuestionArgs & {
  kind: "question";
  v: 1;
  actionId: string;
  status: QuestionStatus | "unavailable";
  values?: FormValues;
  /** 「先按推荐，之后再看」的题（选择题，计划 M2-6） */
  pending?: string[];
  answeredBy?: string;
  answeredAt?: number;
};
export type Outcome = { kind: "answered"; values: FormValues; pending?: string[]; by: string; at: number } | { kind: "skipped"; by: string; at: number } | { kind: "timeout" } | { kind: "cancelled" };

// i18n-ignore：给模型看的固定句子（中文，模型按用户语言回复）
const PENDING_NOTE = "pending 里的题用户选了「先按推荐，之后再看」：按推荐值继续，记为待定（update_build_progress 里 pending: true），基准问题评估时标出受影响的题";
// i18n-ignore：给模型看的固定句子（中文，模型按用户语言回复）
const NOBODY = "没人回答：按最合理的假设继续，并在最终回复里列出你做的假设";

const params = Type.Object({
  title: Type.String({ maxLength: 80, description: "问题本身，例如「这次活动更看重什么？」" }),
  description: Type.Optional(Type.String({ maxLength: 500, description: "为什么问、怎么填（可选）" })),
  form: Type.Record(Type.String(), Type.Unknown(), { description: "表单的 JSON Schema 子集，见工具说明" }),
  submitLabel: Type.Optional(Type.String({ maxLength: 20, description: "提交按钮的文字，默认「提交」" })),
  allowSkip: Type.Optional(Type.Boolean({ description: "默认 true：用户可以跳过，让你自己判断" })),
});

// i18n-ignore：给模型看的工具说明
const DESCRIPTION = [
  "用一张表单向用户提问，等用户填完再继续。只在缺的信息会明显改变结果、而且你没法合理假设时才问；能从对话、引用的资产、工具结果里推出来的不要问。",
  "把要问的放进一张表单，不要连续问；预填你最有把握的值（default），但预算、目标值这类关键数字不预填、留空让用户填；字段 ≤ 7 个，选项 ≤ 6 个时用 choice。",
  "用户已经说过的信息（例如消息里的「预算 5 万元」「11 月上旬」「目标拉新」），作为字段默认值（default）预填，并在这个字段的 description 里标「来自你的消息」（用用户的语言写，英文 From your message、日文 メッセージより）——关键数字也一样：这是用户自己给的，不是你猜的。不要让用户再填一遍他说过的话。",
  "form 是扁平的 JSON Schema：{ \"type\": \"object\", \"properties\": { 字段: … }, \"required\": [...] }，最多 12 个字段、8 KB。字段类型：",
  "string（title / description / default / minLength / maxLength / pattern / format: date|date-time|email|uri；x-kumi-widget: textarea 多行）；",
  "string + enum 或 oneOf: [{ const, title }]（单选；x-kumi-widget: choice 按钮组）；number / integer（minimum / maximum / multipleOf；x-kumi-unit: currency:CNY|percent|文字；x-kumi-widget: slider 要有 min / max）；",
  "boolean（开关）；array + items.enum / items.oneOf（多选，minItems / maxItems）。不支持嵌套 object、$ref、anyOf。",
  "字段的 title 只写字段名，title 里不要写「可选」「选填」「(optional)」：没放进 required 的字段，界面会自己标出可选。",
  "返回 { answered: true, values } 或 { answered: false, reason: skipped|timeout|eval|unavailable }。没人回答不是错误：按最合理的假设继续，并在最终回复里列出你做的假设。用户填的数字可以在 show_card 里用 { \"$ref\": \"<这次的 id>#/values/<字段>\" } 引用。",
].join("\n");

const tryJson = (v: unknown) => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

function resultOf(actionId: string, q: QuestionArgs, o: Outcome | { kind: "eval" } | { kind: "unavailable" }) {
  const answered = o.kind === "answered";
  const reason = o.kind === "skipped" ? "skipped" : o.kind === "timeout" || o.kind === "cancelled" ? "timeout" : o.kind === "eval" ? "eval" : o.kind === "unavailable" ? "unavailable" : undefined;
  const pending = answered ? ((o as { pending?: string[] }).pending ?? []) : [];
  const content = answered
    ? { answered: true, values: (o as { values: FormValues }).values, ...(pending.length ? { pending, pendingNote: PENDING_NOTE } : {}) }
    : { answered: false, reason, note: NOBODY };
  const status: QuestionDetails["status"] = answered ? "answered" : o.kind === "skipped" ? "skipped" : o.kind === "timeout" || o.kind === "cancelled" ? "expired" : o.kind === "unavailable" ? "unavailable" : "expired";
  const details: QuestionDetails = {
    kind: "question",
    v: 1,
    actionId,
    ...q,
    status,
    ...(answered ? { values: (o as { values: FormValues }).values } : {}),
    ...(pending.length ? { pending } : {}),
    ...("by" in o ? { answeredBy: o.by, answeredAt: o.at } : {}),
  };
  return { content: [{ type: "text" as const, text: JSON.stringify(content) }], details };
}

function outcomeOfRow(row: { status: string; answer?: string | null; decidedBy?: string | null; updatedAt: number }): Outcome | undefined {
  if (row.status === "answered") {
    const { values, pending } = splitPending(JSON.parse(row.answer || "{}"));
    return { kind: "answered", values, ...(pending.length ? { pending } : {}), by: row.decidedBy ?? "", at: row.updatedAt };
  }
  if (row.status === "skipped") return { kind: "skipped", by: row.decidedBy ?? "", at: row.updatedAt };
  if (row.status === "expired") return { kind: "timeout" };
  return undefined;
}

/** 这次运行里每道题（按标题）被退回了几次：第 2 次起附上改好的示例（进程内，有上限） */
const rejections = new Map<string, number>();
/** 记一次退回，返回这道题是不是已经被退回过（这是第 2 次及以后） */
function rejected(runId: string, title: string): boolean {
  const k = `${runId}\u0000${title}`;
  const n = (rejections.get(k) ?? 0) + 1;
  rejections.delete(k);
  rejections.set(k, n);
  if (rejections.size > 2000) rejections.delete(rejections.keys().next().value!);
  return n >= 2;
}

export function askUserTool(): AgentHarnessTool<ToolContext, typeof params, QuestionDetails> {
  return {
    name: ASK_USER,
    label: "提问",
    description: DESCRIPTION,
    parameters: params,
    executionMode: "sequential",
    replay: "safe",
    // 与 show_card 同一套：整份参数或 form 写成字符串时解析，不合法时说清在第几个字符附近；多包了一层的拆掉
    prepareArguments: (raw: unknown) => {
      let v = typeof raw === "string" ? parseJsonString("参数", raw) : (raw as any);
      if (v && typeof v === "object" && !Array.isArray(v) && !("form" in v) && Object.keys(v).length === 1) {
        const inner = Object.values(v)[0];
        const parsed = typeof inner === "string" ? tryJson(inner) : inner;
        if (parsed && typeof parsed === "object" && "form" in (parsed as object)) v = parsed;
      }
      return prepareJsonArgs(params, v) as any;
    },
    async execute(toolCallId, p, _onUpdate, tc, _invocation, context) {
      context.abortSignal?.throwIfAborted();
      // 本体构建助手：提问一律是带数字和推荐项的选择题（计划 M2-6）；能确定的先机械修补（false 当没写、default 就是推荐项……），
      // 不合规退回并写清改法；同一题第 2 次被退回起附上按当前内容改好的完整表单（真实模型走查 8）
      const cfg = (await resource(tc.ctx, tc.agentId, "agent")).data as AgentConfig;
      const builder = cfg.ontologyCreator === true;
      const step = builder ? buildStepOf(tc.sessionId) : undefined;
      const form = builder ? repairDecisionForm(p.form, { step }).form : p.form;
      const norm = normalizeFormSchema(form);
      if (!norm.ok) {
        const text = `表单不对：${translate("zh", norm.error.message, norm.error.params)}`;
        const ex = builder && rejected(tc.runId, p.title) ? exampleDecisionForm(p.form, { step }) : null;
        throw new Error(ex ? `${text}\n${exampleText(ex)}` : text);
      }
      if (builder) {
        const problems = decisionFormProblems(norm.schema);
        if (problems.length) {
          const ex = rejected(tc.runId, p.title) ? exampleDecisionForm(p.form, { step }) : null;
          throw new Error(decisionProblemsText(problems, ex ? { example: ex } : {}));
        }
      }
      const q: QuestionArgs = { title: p.title, ...(p.description ? { description: p.description } : {}), form: norm.schema, ...(p.submitLabel ? { submitLabel: p.submitLabel } : {}), allowSkip: p.allowSkip !== false };
      const aid = computeActionId(tc.runId, toolCallId, ASK_USER, p);
      return resultOf(aid, q, await askHuman(tc, aid, toolCallId, q));
    },
  };
}


/**
 * 向人要信息、等回答（ask_user 与外部 MCP 的 elicitation 共用）：插一条 kind=question 的操作记录、发 input_required（子 Agent 的转发到顶层）、
 * 用等人机制等（跨实例轮询、超时、提醒、取消解除），超时落 expired。评估运行返回 eval，没人能回答返回 unavailable。重放时库里已有结果直接返回。
 */
export async function askHuman(tc: ToolContext, aid: string, toolCallId: string, q: QuestionArgs): Promise<Outcome | { kind: "eval" } | { kind: "unavailable" }> {
    const ctx = tc.ctx;
    const cfg = (await resource(ctx, tc.agentId, "agent")).data as AgentConfig;
    // 每次调用时现判一次：运行中切到了全自动（Solo）就不再等人
    const avail = await uiAvailability(tc, cfg, { runId: tc.runId });
    if (avail.askUser === "record") return { kind: "eval" };
    if (avail.askUser !== "on") return { kind: "unavailable" };

    const old = await repo(Actions).findOneBy({ id: aid });
    const done = old ? outcomeOfRow(old) : undefined;
    if (done) return done;
    const wait = openWait<Outcome>({ actionId: aid, runId: tc.runId, onRelease: () => ({ kind: "cancelled" }) });
    if (!old) {
      try {
        await repo(Actions).insert({
          id: aid,
          workspaceId: ctx.workspaceId,
          runId: tc.runId,
          toolCallId,
          name: q.title,
          args: JSON.stringify(q),
          status: "awaiting_input",
          result: null,
          kind: "question",
          createdAt: now(),
          updatedAt: now(),
        });
      } catch (e) {
        wait.unregister();
        throw e;
      }
    }
    const rid = tc.runId;
    const agent = await resource(ctx, tc.agentId, "agent");
    const required = { actionId: aid, toolCallId, name: q.title, agentId: tc.agentId, ...liveRedactor(ctx.workspaceId)(q) };
    if (!wait.settled) {
      emit(ctx, rid, "input_required", required);
      // 子 Agent 的提问与确认一样转发到顶层运行（前端只订阅顶层），名字加子 Agent 前缀
      const root = rootRunOf(rid);
      if (root !== rid) emit(ctx, root, "input_required", { ...required, name: `${agent.name} · ${q.title}`, source: agent.name });
    }
    const outcome: Outcome = await waitForHuman<Outcome>(wait, {
      runId: rid,
      timeoutMs: (cfg.approvalTimeoutSeconds || 1800) * 1000,
      onTimeout: () => ({ kind: "timeout" }),
      poll: async () => {
        const row = await repo(Actions).findOneBy({ id: aid });
        return row ? outcomeOfRow(row) : undefined;
      },
      remind: async (stillWaiting) => {
        const run = await repo(Runs).findOne({ where: { id: rootRunOf(rid) }, select: { id: true, sessionId: true } });
        if (!run || !stillWaiting()) return;
        const { notify } = await import("../../assets/notifications");
        if (!stillWaiting()) return;
        await notify({ workspaceId: ctx.workspaceId, userId: ctx.userId, actorId: "", kind: "question_pending", assetId: run.sessionId, data: { name: q.title, assetKind: "conversation" } });
      },
    });
    if (outcome.kind === "timeout" || outcome.kind === "cancelled") {
      // 超时不是拒绝：落 expired，模型按假设继续
      const changed = await repo(Actions).update({ id: aid, status: "awaiting_input" }, { status: "expired", updatedAt: now() });
      if (changed.affected) {
        const ev = { actionId: aid, skipped: true, expired: true };
        emit(ctx, rid, "input_answered", ev);
        if (rootRunOf(rid) !== rid) emit(ctx, rootRunOf(rid), "input_answered", ev);
      } else {
        // 刚好有人回答了：以库里的为准
        const row = await repo(Actions).findOneBy({ id: aid });
        const late = row ? outcomeOfRow(row) : undefined;
        if (late && late.kind !== "timeout") return late as Outcome;
      }
    }
    return outcome;
}

/** 回答里有字段不合规：接口返回 400 与逐字段错误 */
export class FormAnswerError extends Error {
  constructor(public fields: Record<string, FormError>) {
    super("form");
  }
}

const answering = new Set<string>();

/**
 * 回答一个问题（POST /actions/:id/answer）。调用方已校验对会话有编辑权限。服务端用存下的表单校验；
 * 条件更新 awaiting_input → answered / skipped，受影响 0 行返回 409；本进程有等待方就唤醒，否则驱动实例在轮询里拿到。
 */
export async function answerQuestion(ctx: Context, actionId: string, body: { values?: FormValues; pending?: string[]; skipped?: boolean }) {
  if (ctx.apiKeyId) fail(403, "回答问题需要登录 Kumi");
  requireRun(await authorize(ctx.userId, ctx.workspaceId));
  const a = await repo(Actions).findOneBy({ id: actionId, workspaceId: ctx.workspaceId });
  if (!a || a.kind !== "question") fail(404, "这个问题不存在");
  if (a!.status !== "awaiting_input" || answering.has(actionId)) fail(409, "这个问题已经回答过或已过期");
  const q = JSON.parse(a!.args) as QuestionArgs;
  let values: FormValues | undefined;
  let pending: string[] = [];
  if (body.skipped) {
    if (!q.allowSkip) fail(400, "这个问题不能跳过");
  } else {
    // 「先按推荐，之后再看」：值换成推荐值（只认有推荐项的题）
    const stored = splitPending(withPending(q.form, body.values ?? {}, body.pending));
    pending = stored.pending;
    values = coerceFormValues(q.form, stored.values);
    const errors = validateFormValues(q.form, values);
    if (Object.keys(errors).length) throw new FormAnswerError(errors);
  }
  answering.add(actionId);
  const resolve = takeWaiter<Outcome>(actionId);
  const at = now();
  try {
    const changed = await repo(Actions).update(
      { id: actionId, status: "awaiting_input" },
      { status: body.skipped ? "skipped" : "answered", answer: values ? JSON.stringify(withPending(q.form, values, pending)) : null, decidedBy: ctx.userId, updatedAt: at },
    );
    if (!changed.affected) {
      resolve?.({ kind: "timeout" });
      fail(409, "这个问题已经回答过或已过期");
    }
  } catch (e) {
    resolve?.({ kind: "timeout" });
    throw e;
  } finally {
    answering.delete(actionId);
  }
  resolve?.(body.skipped ? { kind: "skipped", by: ctx.userId, at } : { kind: "answered", values: values!, ...(pending.length ? { pending } : {}), by: ctx.userId, at });
  const ev = { actionId, skipped: !!body.skipped };
  emit(ctx, a!.runId, "input_answered", ev);
  const root = rootRunOf(a!.runId);
  if (root !== a!.runId) emit(ctx, root, "input_answered", ev);
  await audit(ctx, "question.answer", actionId, { actionId, title: q.title, skipped: !!body.skipped, ...(values ? { values: liveRedactor(ctx.workspaceId)(values) } : {}), ...(pending.length ? { pending } : {}) });
  return { ok: true, resumed: !!resolve };
}
