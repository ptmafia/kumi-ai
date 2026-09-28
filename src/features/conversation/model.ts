/**
 * 把消息列表与实时运行状态归并成"轮"（spec §7.3）。纯函数，便于测试。
 * 一轮 = 一条用户消息 + 它之后、下一条用户消息之前的所有回复与工具结果。
 * 连续的工具调用合成一个 steps 项；文本回复是 text 项；待审批、提示、错误都挂在最后一轮。
 */
import type { ChatMessage } from "../../../shared/types";
import type { Labeler } from "./labels";
import { splitForwardedName } from "./labels";
import type { ErrorKind, LiveNotice, LiveTool, PendingApproval, Step, Turn, TurnItem } from "./types";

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
};

const SKIP_ARG_KEYS = new Set(["content", "draftId", "more"]);

function short(v: unknown, max = 40): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function argsSummary(toolName: string, args: Record<string, unknown>): string {
  if (toolName === "call_agent" && typeof args?.input === "string") return `“${short(args.input)}”`;
  return Object.entries(args ?? {})
    .filter(([k]) => !SKIP_ARG_KEYS.has(k))
    .slice(0, 2)
    .map(([k, v]) => `${k}: ${short(v)}`)
    .join(", ");
}

function blocks(m: ChatMessage): any[] {
  const c = m.data?.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
}

function textOf(m: ChatMessage): string {
  return blocks(m)
    .filter((b) => b.type === "text")
    .map((b) => b.text as string)
    .join("\n\n")
    .trim();
}

function parseArtifactId(resultText: string): string | undefined {
  try {
    const v = JSON.parse(resultText);
    return v && v.created === true && typeof v.id === "string" ? v.id : undefined;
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
  const info = label(toolName, args);
  return { id, ...info, toolName, args, argsSummary: argsSummary(toolName, args), status: "running", children: [] };
}

export function buildTurns(input: BuildInput): Turn[] {
  const { messages, running, partial, tools, approvals, notices, error, errorKind, label } = input;
  const turns: Turn[] = [];
  const stepById = new Map<string, { step: Step; startedAt: number }>();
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

  for (const m of messages) {
    if (m.role === "user") {
      turns.push({ id: m.id, user: { id: m.id, text: m.content || textOf(m), createdAt: m.createdAt }, items: [], running: false });
      continue;
    }
    const t = current();
    if (m.role === "assistant") {
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      let text = "";
      for (const b of blocks(m)) {
        if (b.type === "text") text += (text ? "\n\n" : "") + b.text;
        else if (b.type === "toolCall") {
          if (text.trim()) {
            t.items.push({ type: "text", id: `${m.id}-t${t.items.length}`, markdown: text.trim(), streaming: false, createdAt: ts });
            text = "";
          }
          const step = makeStep(b.id, b.name, b.arguments ?? {}, label);
          stepById.set(b.id, { step, startedAt: ts });
          pushStep(t, step);
        }
      }
      if (text.trim()) {
        const tokens = m.data?.usage?.totalTokens;
        t.items.push({ type: "text", id: m.id, markdown: text.trim(), streaming: false, ...(tokens ? { tokens } : {}), createdAt: ts });
      }
      if (m.data?.stopReason === "error" && m.data?.errorMessage)
        t.items.push({ type: "error", id: `${m.id}-err`, message: String(m.data.errorMessage) });
    } else if (m.role === "toolResult") {
      const hit = stepById.get(m.data?.toolCallId);
      if (!hit) continue;
      const resultText = textOf(m);
      hit.step.result = resultText;
      hit.step.status = m.data?.isError ? "error" : "done";
      const ts = (m.data?.timestamp as number) ?? m.createdAt;
      hit.step.durationMs = Math.max(0, ts - hit.startedAt);
      if (hit.step.toolName === "create_artifact" && !m.data?.isError) hit.step.artifactId = parseArtifactId(resultText);
    }
  }

  // 实时状态合并（只影响最后一轮）
  const lastTurn = turns[turns.length - 1];
  for (const tool of Object.values(tools)) {
    const hit = stepById.get(tool.callId);
    if (hit) {
      if (hit.step.result === undefined && tool.status !== "running") {
        hit.step.status = tool.status;
        hit.step.result = typeof tool.result === "string" ? tool.result : JSON.stringify(tool.result ?? "");
        if (tool.finishedAt) hit.step.durationMs = tool.finishedAt - tool.startedAt;
      }
      continue;
    }
    const fwd = splitForwardedName(tool.name);
    if (!fwd || !lastTurn) continue;
    const parent = lastTurn.items
      .flatMap((i) => (i.type === "steps" ? i.steps : []))
      .filter((s) => s.kind === "subagent" && s.name === fwd.agent)
      .at(-1);
    if (!parent) continue;
    const args = (tool.args ?? {}) as Record<string, unknown>;
    parent.children.push({
      id: tool.callId,
      kind: fwd.name.includes(" / ") ? "mcp" : "tool",
      kindLabel: fwd.name.includes(" / ") ? "MCP" : "工具",
      name: fwd.name,
      toolName: fwd.name,
      args,
      argsSummary: argsSummary("", args),
      status: tool.status,
      durationMs: tool.finishedAt ? tool.finishedAt - tool.startedAt : undefined,
      result: tool.result === undefined ? undefined : typeof tool.result === "string" ? tool.result : JSON.stringify(tool.result),
      children: [],
    });
  }

  // 没有结果的步骤：运行中、且在最后一轮里 → running（与待审批项匹配的 → awaiting）；否则 → stopped
  for (const t of turns) {
    const live = running && t === lastTurn;
    for (const item of t.items) {
      if (item.type !== "steps") continue;
      for (const s of item.steps) {
        if (s.result !== undefined || s.status === "done" || s.status === "error") continue;
        if (!live) s.status = "stopped";
        else if (approvals.some((a) => a.tool === s.toolName && sameArgs(a.args, s.args))) s.status = "awaiting";
        else s.status = "running";
      }
    }
  }

  if (approvals.length || partial || notices.length || error) {
    const t = current();
    if (approvals.length) {
      const lastSteps = t.items.map((i) => i.type).lastIndexOf("steps");
      const item: TurnItem = { type: "approvals", id: nextId("approvals"), approvals };
      if (lastSteps >= 0) t.items.splice(lastSteps + 1, 0, item);
      else t.items.push(item);
    }
    for (const nt of notices) t.items.push({ type: "notice", id: nt.id, tone: nt.tone, text: nt.text });
    if (partial) t.items.push({ type: "text", id: "partial", markdown: partial, streaming: true, createdAt: Date.now() });
    if (error) t.items.push({ type: "error", id: nextId("error"), message: error, ...(errorKind ? { kind: errorKind } : {}) });
  }
  if (running) current().running = true;
  return turns;
}

export function summarizeSteps(steps: Step[]) {
  const durations = steps.map((s) => s.durationMs).filter((d): d is number => typeof d === "number");
  return {
    count: steps.length,
    names: steps
      .slice(0, 2)
      .map((s) => `${s.kindLabel} ${s.name}`)
      .join("、"),
    durationMs: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
    failed: steps.filter((s) => s.status === "error").length,
  };
}

export function stepArtifactIds(turns: Turn[]): Set<string> {
  const ids = new Set<string>();
  for (const t of turns)
    for (const i of t.items)
      if (i.type === "steps") for (const s of i.steps) if (s.artifactId) ids.add(s.artifactId);
  return ids;
}
