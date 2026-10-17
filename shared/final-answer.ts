/**
 * 一次运行的「最终回答」（工作卡片，docs/ui-patterns.md「工作卡片」）：最后一次取数（展示 / 收尾以外的工具调用）之后的助手文字。
 * 取数之间的过程话（「我先看一下文档」「执行环境被回收了，我恢复源码」）不是回答——界面收进工作卡片，记忆整理、读会话资产、
 * 子 Agent 的结果、应用 SDK 的回答也都只取最终回答。评估的 answerTextOf（shared/eval-gate.ts）用同一份 PRESENT_TOOLS。
 */
import { plainTitle } from "./session-title.ts";
import { humanText } from "./human-text.ts";

/** 任务标题（运行开始时 Kumi 给出的「正在做什么 / 做完了什么」）：不是步骤，界面拿它当工作卡片的标题 */
export const TASK_TITLE_TOOL = "set_task_title";

/**
 * 展示、提问与收尾的工具：不算「取数」——卡片前后、提问卡之前、记住偏好前后、结束搭建前的文字都属于回答。
 * set_task_title 只是给工作卡片起标题。
 */
export const PRESENT_TOOLS: ReadonlySet<string> = new Set([
  "show_card",
  "ask_user",
  "start_build",
  "end_build",
  "remember",
  "forget_memory",
  "update_memory",
  "report_ontology_gap",
  TASK_TITLE_TOOL,
]);

/** 这个调用之后的文字才可能是回答（取数类工具）；展示 / 收尾类不算 */
export const isFetchTool = (name: string): boolean => !PRESENT_TOOLS.has(name);

/** 任务标题的参数：doing「正在修「图谱浏览器」」、done「修好了「图谱浏览器」」 */
/**
 * declined / undone：接入类兜底标题在「这件事没做成」时的说法（乔布斯评审 P0-6：拒绝了接入，标题却写「接入了『Meta』」并打勾）——
 * 有步骤被拒绝时用 declined（「先不接「X」」），有最终没做成的步骤时用 undone（「没接上「X」」），标记换成中性
 */
/** declined / undone / waiting：接入类任务没接成时的照实说法（拒绝了 / 没接上 / 建好了但还等人填凭据），见 src/features/conversation/WorkCard.tsx notDoneOf */
export type TaskTitle = { doing: string; done?: string; declined?: string; undone?: string; waiting?: string };

const clip = (s: string, max = 60) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

/** set_task_title 的参数 → 标题（缺 doing、不是字符串时 null） */
export function taskTitleOf(args: unknown): TaskTitle | null {
  const a = (args ?? {}) as { doing?: unknown; done?: unknown };
  // 标题是纯文字：模型偶尔写成「正在做 **X**」，去掉 Markdown 标记（shared/session-title.ts plainTitle）
  const doing = typeof a.doing === "string" ? plainTitle(humanText(a.doing, { plain: true }).replace(/\s+/g, " ")) : "";
  if (!doing) return null;
  const done = typeof a.done === "string" ? plainTitle(humanText(a.done, { plain: true }).replace(/\s+/g, " ")) : "";
  return { doing: clip(doing), ...(done ? { done: clip(done) } : {}) };
}

type Msg = { role: string; content?: unknown; data?: { content?: unknown } | null };

function blocksOf(m: Msg): any[] {
  const c = m.data?.content ?? m.content;
  return Array.isArray(c) ? c : typeof c === "string" ? [{ type: "text", text: c }] : [];
}

/**
 * 一次运行（同一 runId 的消息，按顺序）的最终回答：最后一次取数调用之后的全部助手文字，用空行连起来；一次取数都没有时是全部文字。
 * 只看文字块（提问卡的说明由评估另算，shared/eval-gate.ts answerTextOf）；文字先过 humanText（去调用标记、思考、步骤标记）。
 */
export function finalAnswerText(messages: readonly Msg[]): string {
  const segs: { text: string; at: number }[] = [];
  let pos = 0;
  let lastFetch = -1;
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    for (const b of blocksOf(m)) {
      pos++;
      // 给人看的文字（shared/human-text.ts）：当文字写出的调用标记、思考过程、步骤标记不算回答
      const text = b?.type === "text" && typeof b.text === "string" ? humanText(b.text).trim() : "";
      if (text) segs.push({ text, at: pos });
      else if (b?.type === "toolCall" && typeof b.name === "string" && isFetchTool(b.name)) lastFetch = pos;
    }
  }
  return segs
    .filter((x) => x.at > lastFetch)
    .map((x) => x.text)
    .join("\n\n");
}

/**
 * 一串消息（可能跨多次运行）里每次运行的最终回答所在的助手消息 id → 这条消息里属于最终回答的文字。
 * 没有 runId 的旧消息按「下一条用户消息之前」算一次运行。记忆整理、读会话资产按它逐条取（过程话的消息得到空串）。
 */
export function finalAnswerByMessage<M extends Msg & { id: string; runId?: string | null }>(messages: readonly M[]): Map<string, string> {
  const out = new Map<string, string>();
  const groups: M[][] = [];
  let cur: M[] = [];
  let curRun: string | null = null;
  for (const m of messages) {
    const run = m.runId ?? null;
    // 新一轮：用户消息，或换了一次运行（两边都有 runId 且不同）
    if (cur.length && (m.role === "user" || (run && curRun && run !== curRun))) {
      groups.push(cur);
      cur = [];
      curRun = null;
    }
    cur.push(m);
    if (run) curRun = run;
  }
  if (cur.length) groups.push(cur);
  for (const g of groups) {
    let pos = 0;
    let lastFetch = -1;
    const segs: { id: string; text: string; at: number }[] = [];
    for (const m of g) {
      if (m.role !== "assistant") continue;
      for (const b of blocksOf(m)) {
        pos++;
        const text = b?.type === "text" && typeof b.text === "string" ? humanText(b.text).trim() : "";
        if (text) segs.push({ id: m.id, text, at: pos });
        else if (b?.type === "toolCall" && typeof b.name === "string" && isFetchTool(b.name)) lastFetch = pos;
      }
    }
    for (const m of g) if (m.role === "assistant") out.set(m.id, "");
    for (const s of segs) if (s.at > lastFetch) out.set(s.id, out.get(s.id) ? `${out.get(s.id)}\n\n${s.text}` : s.text);
  }
  return out;
}
