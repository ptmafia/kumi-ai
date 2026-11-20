// 运行（kumi:run，设计 §5.3、§7.7、§8）：ask_kumi 把整件事交给 Kumi 主助手，复用 Kumi 自己的运行入口（runWithHarness，与 POST /agents/:id/runs 同一个）。
// - 会话：每件新任务开一个新会话（source = mcp：确认方式固定「始终询问」，Solo 与免确认名单不放行；几件任务可以同时跑），或带来的 sessionId（必须是自己的 Kumi 会话）；
// - 运行以 grant 用户的身份（角色按 scope 收紧）跑；外部模型给的 input 当用户输入对待，写操作仍逐次要人确认；用量来源记 mcp；
// - 一次调用最多等 waitSeconds（默认 180，最多 200，留出 claude.ai 240 秒超时的余量）；没完返回 running，用 kumi_run_status 接着等；
//   关流（调用方断开）不停 Kumi 的运行；停止用 kumi_cancel_run；
// - 运行里要人确认（approval_required）/ 回答（input_required）：返回 needs_confirmation / needs_answer，并按 §7.6 同样的通道让人处理
//   （高风险只给 Kumi 页面）。外部模型不能替用户回答或批准：没有「回答」工具，回答只走界面 / elicitation / Kumi 页面。
// - 进度：订阅这次运行的事件（与 GET /runs/:id/events 同一来源），映射成 notifications/progress；不发文字增量。
import { In } from "typeorm";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs, Sessions, type ActionRow } from "../../db/entities.ts";
import { audit, fail, ownRun, ownSession, type Context } from "../../store.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import { followRunEvents } from "../../engine/run-follow.ts";
import { runFamily } from "../../engine/approval.ts";
import { confirmUrl, fence, kumiLink, result, type ToolResult } from "../format.ts";
import { giveRun, LIMITS, takeRun } from "../rate.ts";
import { consumeConfirmToken, decideAs, decisionForm, newMcpSession, mintConfirmToken, CONFIRM_META_KEY, CONFIRM_RESOURCE, WRITE_OUTPUT_SCHEMA, type Risk } from "../confirm.ts";
import { hashArgs, mintState } from "../state.ts";
import { progressText } from "./read.ts";
import type { InputRequiredOut, McpState, McpTool, ToolCall } from "../types.ts";

const T = (lang: Locale, s: string, p?: Record<string, string | number>) => translate(lang, s, p);
const DEFAULT_WAIT = 180;
const MAX_WAIT = 200;
const RUNNING = new Set(["running", "queued", "awaiting_approval", "awaiting_input", "suspended"]);

/** 每个 grant 正在进行的 ask_kumi 运行（同时最多 KUMI_MCP_RUNS_CONCURRENT 个） */
const active = new Map<string, Set<string>>();
async function activeCount(grantId: string, workspaceId: string): Promise<number> {
  const set = active.get(grantId);
  if (!set?.size) return 0;
  const rows = await repo(Runs).find({ where: { id: In([...set]), workspaceId }, select: { id: true, status: true } });
  for (const r of rows) if (!RUNNING.has(r.status)) set.delete(r.id);
  for (const id of [...set]) if (!rows.some((r) => r.id === id)) set.delete(id);
  return set.size;
}

/** 运行用的上下文：grant 用户本人（角色已按 scope 收紧），不是凭据（可以提问；写操作照样逐次确认） */
const runCtx = (ctx: Context): Context => ({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, agentScope: ctx.agentScope });

/**
 * 运行里的确认按什么风险处理：只有明确是低 / 中风险的（只出报告的自动化、不带自动执行的规则、记背景信息）才给卡片 / 表单，其余一律只在 Kumi 里确认。
 * 规则带自动执行的动作（以后不经确认就改平台）算高风险；args 是确认时改过的参数（规则的 /then 可改），按改后的判断。
 */
export function runApprovalRisk(row: Pick<ActionRow, "preview" | "name">, args?: Record<string, unknown>): Risk {
  let p: { component?: string; data?: Record<string, any> } | null = null;
  try {
    p = row.preview ? JSON.parse(row.preview) : null;
  } catch {
    p = null;
  }
  if (!p) return "high";
  if (p.component === "automation") return p.data?.writes ? "high" : "medium";
  if (p.component === "ontology_rule") {
    const auto = (then: unknown) => Array.isArray(then) && then.some((t) => !!t && typeof t === "object" && (t as { mode?: unknown }).mode === "auto");
    return p.data?.auto || auto(args?.then) ? "high" : "medium";
  }
  if (p.component === "diff" && p.data?.ontologyAction?.name === "record_context") return "low";
  return "high";
}

type Pending = { kind: "approval" | "question"; row: ActionRow };
/** 这次运行（含子任务 / 子 Agent）在等人处理的那一步 */
async function pendingOf(workspaceId: string, runId: string): Promise<Pending | null> {
  const ids = await runFamily(workspaceId, runId).catch(() => [runId]);
  const rows = await repo(Actions).find({ where: { workspaceId, runId: In(ids), status: In(["awaiting_approval", "awaiting_input"]) }, order: { createdAt: "ASC" } });
  const live = rows.filter((r) => !r.detached);
  const q = live.find((r) => r.kind === "question" && r.status === "awaiting_input");
  if (q) return { kind: "question", row: q };
  const a = live.find((r) => r.kind === "approval" && r.status === "awaiting_approval");
  return a ? { kind: "approval", row: a } : null;
}

/** 运行的最终回答与卡片（与评估、自动化同一取法：最后一次取数之后的助手文字） */
async function answerOf(ctx: Context, sessionId: string, runId: string): Promise<{ answer: string; cards: { title: string; summary?: string }[] }> {
  try {
    const { readSessionDetail } = await import("../../engine/session-read.ts");
    const { answerTextOf } = await import("../../../shared/eval-gate.ts");
    const detail = await readSessionDetail(ctx, sessionId, { maskMemory: true });
    const mine = detail.messages.filter((m: { runId?: string }) => m.runId === runId);
    const cards: { title: string; summary?: string }[] = [];
    for (const m of mine as { role?: string; content?: unknown }[]) {
      if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
      for (const b of m.content as { type?: string; name?: string; arguments?: Record<string, unknown> }[])
        if (b?.type === "toolCall" && b.name === "show_card" && b.arguments) {
          const title = String(b.arguments.title ?? "").slice(0, 120);
          const sub = typeof b.arguments.subtitle === "string" ? b.arguments.subtitle.slice(0, 200) : undefined;
          if (title) cards.push({ title, ...(sub ? { summary: sub } : {}) });
        }
    }
    return { answer: answerTextOf(mine as never).trim(), cards };
  } catch {
    return { answer: "", cards: [] };
  }
}

type RunView = { status: string; runId: string; sessionId: string; sessionUrl: string };

/** 等这次运行：进度推给客户端；完成 / 等人 / 到时就停 */
async function waitRun(c: ToolCall, runId: string, sessionId: string, waitSeconds: number, startedAfter = 0): Promise<ToolResult | InputRequiredOut> {
  const ctx = runCtx(c.ctx);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(1, Math.min(MAX_WAIT, waitSeconds)) * 1000);
  const onClose = () => ac.abort();
  c.signal.addEventListener("abort", onClose, { once: true });
  let stop: "pending" | null = null;
  try {
    await followRunEvents(
      ctx,
      runId,
      (e) => {
        const d = (e.data ?? {}) as Record<string, unknown>;
        if (e.type === "run_started" || e.type === "run_phase") c.progress(T(c.lang, msg("Kumi 开始处理")));
        else if (e.type === "tool_started" && typeof d.name === "string") c.progress(T(c.lang, msg("正在：{step}"), { step: d.name.slice(0, 80) }));
        else if (e.type === "tool_progress" && Array.isArray(d.items)) c.progress(progressText(c.lang, d.items as never));
        else if (e.type === "approval_required" || e.type === "input_required") {
          // 事件从头重放：已经处理过的确认 / 提问不算，只有还在等的才停下来交给人
          const actionId = String(d.actionId ?? "");
          void repo(Actions)
            .findOne({ where: { id: actionId, workspaceId: c.ctx.workspaceId }, select: { id: true, status: true } })
            .then((row) => {
              if (row?.status !== "awaiting_approval" && row?.status !== "awaiting_input") return;
              c.progress(e.type === "approval_required" ? T(c.lang, msg("等你确认：{step}"), { step: String(d.name ?? "").slice(0, 80) }) : T(c.lang, msg("Kumi 有个问题要你回答")));
              stop = "pending";
              ac.abort();
            })
            .catch(() => undefined);
        }
      },
      { after: startedAfter, signal: ac.signal },
    );
  } finally {
    clearTimeout(timer);
    c.signal.removeEventListener("abort", onClose);
  }
  void stop;
  return runResult(c, runId, sessionId);
}

/** 运行现在的样子 → 工具结果（完成 / 失败 / 在等人 / 还在跑） */
async function runResult(c: ToolCall, runId: string, sessionId: string): Promise<ToolResult | InputRequiredOut> {
  const run = await repo(Runs).findOne({ where: { id: runId, workspaceId: c.ctx.workspaceId }, select: { id: true, status: true, error: true, cost: true } });
  if (!run) fail(404, "运行不存在");
  const view: RunView = { status: run!.status, runId, sessionId, sessionUrl: kumiLink(c.base, `#/c/${sessionId}`) };
  const pending = RUNNING.has(run!.status) ? await pendingOf(c.ctx.workspaceId, runId) : null;
  if (pending) return pendingResult(c, view, pending);
  if (RUNNING.has(run!.status)) {
    return result(c.lang, [T(c.lang, msg("Kumi 还在处理（运行 {runId}）：用 kumi_run_status 带这个 runId 接着等；也可以在 Kumi 里看：{link}"), { runId, link: view.sessionUrl })], { ...view, status: "running" });
  }
  if (run!.status === "completed") {
    const { answer, cards } = await answerOf(runCtx(c.ctx), sessionId, runId);
    const credits = Number(run!.cost ?? 0);
    return result(
      c.lang,
      [answer ? fence(c.lang, "Kumi · answer", answer) : T(c.lang, msg("Kumi 完成了，但没有写文字回答：在 Kumi 里看（{link}）"), { link: view.sessionUrl }), cards.length ? T(c.lang, msg("Kumi 在会话里出了这些卡片：")) + "\n" + cards.map((x) => `- ${x.title}${x.summary ? `: ${x.summary}` : ""}`).join("\n") : null, T(c.lang, msg("在 Kumi 里看：{link}"), { link: view.sessionUrl })],
      { ...view, status: "completed", credits, data: { answer, cards } },
      { untrusted: ["/data"] },
    );
  }
  const reason = run!.status === "cancelled" ? T(c.lang, msg("运行已停止。")) : T(c.lang, msg("Kumi 没能完成这次任务：{reason}"), { reason: String(run!.error ?? run!.status).slice(0, 300) });
  return result(c.lang, [reason, T(c.lang, msg("在 Kumi 里看：{link}"), { link: view.sessionUrl })], { ...view, status: run!.status === "cancelled" ? "cancelled" : "failed" });
}

/** 表单（form elicitation）能不能装下 ask_user 的问题：扁平、只有基本类型 */
function flatForm(form: unknown): Record<string, unknown> | null {
  const f = form as { type?: string; properties?: Record<string, Record<string, unknown>>; required?: string[] } | null;
  if (!f || f.type !== "object" || !f.properties) return null;
  const props: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(f.properties)) {
    const t = p?.type;
    if (!["string", "number", "integer", "boolean"].includes(String(t))) return null;
    const out: Record<string, unknown> = { type: t };
    for (const key of ["title", "description", "enum", "oneOf", "minimum", "maximum", "minLength", "maxLength", "default", "format"]) if (p[key] !== undefined) out[key] = p[key];
    if (Array.isArray(out.oneOf) && !(out.oneOf as unknown[]).every((o) => o && typeof o === "object" && "const" in (o as object))) return null;
    props[k] = out;
  }
  return { type: "object", properties: props, ...(f.required?.length ? { required: f.required } : {}) };
}

/** 在等人的那一步 → needs_confirmation / needs_answer，并按通道让人处理 */
async function pendingResult(c: ToolCall, view: RunView, p: Pending): Promise<ToolResult | InputRequiredOut> {
  const state = (m: McpState["m"]): string => mintState({ g: c.ctx.mcp!.grantId, t: c.tool, h: hashArgs(c.args), k: "run", r: view.runId, p: p.row.id, m });
  if (p.kind === "question") {
    const q = JSON.parse(p.row.args || "{}") as { title?: string; description?: string; form?: unknown };
    const form = flatForm(q.form);
    const title = String(q.title ?? p.row.name ?? "");
    if (form && c.client.elicitation.form)
      return { resultType: "input_required", inputRequests: { answer: { method: "elicitation/create", params: { mode: "form", message: T(c.lang, msg("Kumi 问你：{question}"), { question: title }), requestedSchema: form } } }, requestState: state("answer") };
    return result(c.lang, [T(c.lang, msg("Kumi 有个问题要用户回答：「{question}」。请用户在 Kumi 里回答（{link}），回答后用 kumi_run_status 接着等。不要替用户回答。"), { question: title, link: view.sessionUrl })], { ...view, status: "needs_answer", pending: { actionId: p.row.id, question: title } });
  }
  const risk = runApprovalRisk(p.row);
  const link = confirmUrl(c.base, p.row.id);
  const summary = String(p.row.name ?? "");
  const pending = { actionId: p.row.id, title: summary, risk };
  if (risk !== "high" && c.client.ui && c.client.verifiedHost && c.settings.inlineConfirm) {
    const token = await mintConfirmToken(c.ctx, p.row.id, JSON.parse(p.row.args || "{}"));
    return result(c.lang, [T(c.lang, msg("Kumi 要做一件需要你确认的事：{step}。请在下方的卡片里确认，也可以在 Kumi 里确认（{link}）。"), { step: summary, link })], { ...view, status: "needs_confirmation", pending, data: { preview: { title: summary, risk } } }, { untrusted: ["/data"], meta: { ui: { resourceUri: CONFIRM_RESOURCE }, [CONFIRM_META_KEY]: { actionId: p.row.id, confirmToken: token } } });
  }
  if (risk !== "high" && c.client.elicitation.form)
    return { resultType: "input_required", inputRequests: { confirm: { method: "elicitation/create", params: { mode: "form", message: T(c.lang, msg("Kumi 要确认一个改动：{summary}。选「允许执行」后立即执行；24 小时内不处理会作废。"), { summary }), requestedSchema: decisionForm(c.lang) } } }, requestState: state("form") };
  if (c.client.elicitation.url)
    return { resultType: "input_required", inputRequests: { confirm: { method: "elicitation/create", params: { mode: "url", message: T(c.lang, msg("Kumi：这一步要在 Kumi 里由你本人确认：{summary}"), { summary }), url: link } } }, requestState: state("url") };
  return result(c.lang, [T(c.lang, msg("Kumi 要做一件需要用户确认的事：{step}。请用户在 Kumi 里确认（{link}），确认后用 kumi_run_status 接着等。不要说已经做了。"), { step: summary, link })], { ...view, status: "needs_confirmation", pending, confirmUrl: link });
}

/**
 * MCP 工具只碰外部客户端交给 Kumi 的运行（会话 source = mcp，与 ask_kumi 接着会话同一口径，G0）：
 * 在 Kumi 里发起的运行看不到、等不了、停不了，里面的确认也不能经客户端处理。
 */
async function mcpRun(ctx: Context, runId: string, notFound = "运行不存在") {
  const run = await ownRun(runCtx(ctx), runId, "view").catch(() => fail(404, notFound));
  const s = await repo(Sessions).findOne({ where: { id: run.sessionId, workspaceId: ctx.workspaceId }, select: { id: true, source: true } });
  if (s?.source !== "mcp") fail(404, notFound);
  return run;
}

/** 带着 requestState 重发：先处理人的回答，再接着等同一个运行 */
async function resumeRun(c: ToolCall, s: McpState): Promise<ToolResult | InputRequiredOut> {
  const runId = s.r ?? "";
  const run = await mcpRun(c.ctx, runId);
  const row = s.p ? await repo(Actions).findOne({ where: { id: s.p, workspaceId: c.ctx.workspaceId } }) : null;
  const ans = c.inputResponses?.[s.m === "answer" ? "answer" : "confirm"] as { action?: string; content?: Record<string, unknown> } | undefined;
  if (row && s.m === "form" && row.status === "awaiting_approval" && ans && ans.action !== "cancel") {
    if (runApprovalRisk(row) === "high") fail(403, "这是高风险操作，只能在 Kumi 里确认", undefined, { code: "high_risk_kumi_only" });
    const allow = ans.action === "accept" && ans.content?.decision === "allow";
    await decideAs(c.ctx, row.id, allow, typeof ans.content?.reason === "string" ? ans.content.reason.slice(0, 500) : "", "elicitation_form");
  }
  if (row && s.m === "answer" && row.status === "awaiting_input" && ans?.action === "accept" && ans.content) {
    const { answerQuestion } = await import("../../engine/cards/ask-user.ts");
    await answerQuestion({ ...runCtx(c.ctx), mcp: { ...c.ctx.mcp!, channel: "elicitation_form" } }, row.id, { values: ans.content as never });
  }
  return waitRun(c, runId, run.sessionId, Number(c.args.waitSeconds) || DEFAULT_WAIT);
}

const askKumi: McpTool = {
  name: "ask_kumi",
  title: "Hand a task to Kumi",
  description:
    "Hand a whole task to the Kumi assistant: multi-step analysis, reports with charts, cross-platform comparisons, building the ontology or connecting data. Write the task with every detail you know. " +
    "Waits up to waitSeconds (default 180); if Kumi is still working you get status running and a runId—call kumi_run_status to keep waiting. " +
    "If Kumi needs the user to confirm something or answer a question you get needs_confirmation / needs_answer; the user handles it (card, form or Kumi link)—never answer or approve for them. Uses the user's Kumi credits.",
  inputSchema: {
    type: "object",
    properties: {
      input: { type: "string", minLength: 1, maxLength: 8000, description: "The task, in the user's words plus the details you know" },
      sessionId: { type: "string", maxLength: 80, description: "Continue an earlier Kumi conversation (from a previous result)" },
      waitSeconds: { type: "integer", minimum: 1, maximum: MAX_WAIT },
    },
    required: ["input"],
    additionalProperties: false,
  },
  outputSchema: { type: "object", properties: { status: { type: "string" }, runId: { type: "string" }, sessionId: { type: "string" } }, required: ["status"], additionalProperties: true },
  // 新开会话是新增；但运行里经你确认后可能改平台（预算、开停）——按「确认后会发生什么」标破坏性（设计 2026-10-25-m §3）
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  scope: "kumi:run",
  async run(c) {
    if (c.state?.k === "run") return resumeRun(c, c.state);
    const grantId = c.ctx.mcp!.grantId;
    if ((await activeCount(grantId, c.ctx.workspaceId)) >= LIMITS.runsConcurrent()) fail(429, "这个连接同时最多进行 {n} 个 Kumi 任务：等前面的完成，或用 kumi_cancel_run 停掉一个", { n: LIMITS.runsConcurrent() }, { code: "mcp_rate_limited" });
    const over = await takeRun(grantId);
    if (over) fail(429, "这个连接每小时最多交给 Kumi {n} 个任务，请稍后再试", { n: over.limit }, { code: "mcp_rate_limited" });
    const agentId = c.ctx.agentScope?.[0] ?? "";
    let sessionId: string;
    if (c.args.sessionId) {
      const s = await ownSession(runCtx(c.ctx), String(c.args.sessionId), "edit");
      // 只能接着外部客户端交给 Kumi 的会话（source = mcp）：这样运行里的确认都按外部来的处理（高风险只在 Kumi 里确认、始终询问，G0）
      if (s.agentId !== agentId || s.createdBy !== c.ctx.userId || (s as { source?: string | null }).source !== "mcp") fail(403, "只能接着你自己和 Kumi 的会话");
      sessionId = s.id;
    } else sessionId = await newMcpSession(c.ctx, c.lang, String(c.args.input ?? ""));
    const { runWithHarness } = await import("../../engine/wiring.ts");
    let runId: string;
    try {
      runId = (await runWithHarness(runCtx(c.ctx), agentId, sessionId, String(c.args.input))).runId;
    } catch (e) {
      await giveRun(grantId).catch(() => undefined);
      throw e;
    }
    (active.get(grantId) ?? active.set(grantId, new Set()).get(grantId)!).add(runId);
    await audit(c.ctx, "mcp.ask.start", runId, { sessionId, clientId: c.ctx.mcp!.clientId, clientName: c.ctx.mcp!.clientName, via: "mcp" });
    c.progress(T(c.lang, msg("Kumi 开始处理")));
    return waitRun(c, runId, sessionId, Number(c.args.waitSeconds) || DEFAULT_WAIT);
  },
};

const runStatus: McpTool = {
  name: "kumi_run_status",
  title: "Wait for a Kumi task",
  description: "Keep waiting for a task started with ask_kumi and get its result (same result shape as ask_kumi). Use the runId it returned.",
  inputSchema: { type: "object", properties: { runId: { type: "string", maxLength: 80 }, waitSeconds: { type: "integer", minimum: 1, maximum: MAX_WAIT } }, required: ["runId"], additionalProperties: false },
  outputSchema: askKumi.outputSchema,
  // 带着表单回答重发时，会把你的决定（允许 / 拒绝 / 回答）交给 Kumi 执行：不算只读
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: true },
  scope: "kumi:run",
  async run(c) {
    if (c.state?.k === "run") return resumeRun(c, c.state);
    const run = await mcpRun(c.ctx, String(c.args.runId ?? ""));
    return waitRun(c, run.id, run.sessionId, Number(c.args.waitSeconds) || DEFAULT_WAIT);
  },
};

const cancelRun: McpTool = {
  name: "kumi_cancel_run",
  title: "Stop a Kumi task",
  description: "Stop a task started with ask_kumi.",
  inputSchema: { type: "object", properties: { runId: { type: "string", maxLength: 80 } }, required: ["runId"], additionalProperties: false },
  outputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
  // 停了不能接着跑：按 ChatGPT 的口径「取消」算破坏性
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  scope: "kumi:run",
  async run(c) {
    const { cancelKumiRun } = await import("../../engine/wiring.ts");
    await mcpRun(c.ctx, String(c.args.runId ?? ""));
    await cancelKumiRun(runCtx(c.ctx), String(c.args.runId ?? ""));
    return result(c.lang, [T(c.lang, msg("已停止。"))], { ok: true });
  },
};

export const RUN_TOOLS: McpTool[] = [askKumi, runStatus, cancelRun];

// ---------------------------------------------------------------- 只给界面的工具（MCP Apps 确认卡）

/** 确认卡取预览（不含凭据） */
const confirmView: McpTool = {
  name: "kumi_confirm_view",
  title: "Confirmation card data",
  description: "Used by Kumi's confirmation card UI only.",
  inputSchema: { type: "object", properties: { actionId: { type: "string", maxLength: 80 } }, required: ["actionId"], additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: { actionId: { type: "string" }, status: { type: "string" }, name: { type: "string" }, risk: { type: "string" }, args: {}, preview: {}, expiresAt: { type: ["number", "null"] }, outcome: {}, confirmUrl: { type: "string" }, inline: { type: "boolean" } },
    required: ["actionId", "status"],
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  scope: "kumi:read",
  appOnly: true,
  _meta: { ui: { visibility: ["app"] } },
  available: ({ client }) => client.ui,
  async run(c) {
    const row = await repo(Actions).findOne({ where: { id: String(c.args.actionId ?? ""), workspaceId: c.ctx.workspaceId } });
    if (!row) fail(404, "找不到这个确认请求");
    await mcpRun(c.ctx, row!.runId, "找不到这个确认请求");
    const { externalStatus } = await import("./read.ts");
    const { liveRedactor } = await import("../../redact.ts");
    const { metaOf, outcomeOf } = await import("../confirm.ts");
    const meta = metaOf(row!);
    const risk = meta?.risk ?? runApprovalRisk(row!);
    let preview: unknown = null;
    try {
      preview = row!.preview ? JSON.parse(row!.preview) : null;
    } catch {
      preview = null;
    }
    const view = {
      actionId: row!.id,
      status: externalStatus(row!.status),
      name: row!.name,
      risk,
      args: liveRedactor(c.ctx.workspaceId)(JSON.parse(row!.args || "{}")),
      preview,
      expiresAt: row!.expiresAt == null ? null : Number(row!.expiresAt),
      outcome: outcomeOf(row!),
      confirmUrl: confirmUrl(c.base, row!.id),
      // 能不能在卡片里直接确认：只看服务端条件，不含凭据
      inline: risk !== "high" && c.client.verifiedHost && c.settings.inlineConfirm,
    };
    return result(c.lang, [T(c.lang, msg("确认卡的数据。"))], view);
  },
};

/** 确认卡上人点了「允许」/「拒绝」：必须带对一次性凭据 */
const confirmDecide: McpTool = {
  name: "kumi_confirm_decide",
  title: "Confirmation card decision",
  description: "Used by Kumi's confirmation card UI only.",
  inputSchema: {
    type: "object",
    properties: { actionId: { type: "string", maxLength: 80 }, confirmToken: { type: "string", maxLength: 200 }, approved: { type: "boolean" }, reason: { type: "string", maxLength: 500 }, args: { type: "object", additionalProperties: true } },
    required: ["actionId", "confirmToken", "approved"],
    additionalProperties: false,
  },
  outputSchema: WRITE_OUTPUT_SCHEMA,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  scope: "kumi:read",
  appOnly: true,
  _meta: { ui: { visibility: ["app"] } },
  // 第 4 层：白名单宿主 + 声明 UI 扩展 + 工作空间允许，才登记
  available: ({ client, settings }) => client.ui && client.verifiedHost && settings.inlineConfirm,
  async run(c) {
    const actionId = String(c.args.actionId ?? "");
    await consumeConfirmToken(c.ctx, actionId, c.args.confirmToken);
    const row = await repo(Actions).findOne({ where: { id: actionId, workspaceId: c.ctx.workspaceId } });
    if (!row) fail(404, "找不到这个确认请求");
    const { metaOf, statusResult } = await import("../confirm.ts");
    const edited = c.args.approved === true && c.args.args && typeof c.args.args === "object" ? (c.args.args as Record<string, unknown>) : undefined;
    const risk = metaOf(row!)?.risk ?? runApprovalRisk(row!, edited);
    if (risk === "high") fail(403, "这是高风险操作，只能在 Kumi 里确认", undefined, { code: "high_risk_kumi_only" });
    await decideAs(c.ctx, actionId, c.args.approved === true, typeof c.args.reason === "string" ? c.args.reason : "", "mcp_app", edited);
    return statusResult(c, (await repo(Actions).findOne({ where: { id: actionId } }))!);
  },
};

export const APP_TOOLS: McpTool[] = [confirmView, confirmDecide];
