/**
 * 工作卡片（docs/ui-patterns.md「工作卡片」，效果图 worklog.html）：同一轮里最终回答之前的过程话（工具调用之间的那句）和工具步骤
 * 合并成一张卡片，正文只留最终回答。纯函数：只读 buildTurns 已经给出的 Turn（不改存储、不改 buildTurns 的输出），
 * Transcript 按这里给出的顺序渲染。
 *
 * 规则：
 * - 有取数类工具步骤（steps 项里有 PRESENT_TOOLS 以外的工具）的一轮才有卡片；只有文字、只出卡片的回答照旧。
 * - 最后一个取数步骤之后的文字是最终回答（与评估、记忆整理同一条规则，shared/final-answer.ts）；之前的文字是过程话。
 * - 过程话要像一句话（isProcessText）：长段落、列表、表格不是过程话，留在正文（模型先写了结论、再记偏好 / 结束搭建时不被藏起来）。
 * - 过程话开一行，后面的工具步骤（直到下一句过程话）都挂在这一行下面；没有过程话的工具步骤各自一行（用步骤的人话标签）。
 * - 运行中：最后一个步骤之后、还在写的短句（下一步之前的那句）先作为当前一行放进卡片；长了或运行结束就回到正文。
 * - 卡片（show_card）、应用界面、提问、确认、错误、警告提示留在正文，按原来的先后排在卡片后面；
 *   信息类的运行提示（整理了上下文、接着上次的搭建…）以小字附在当时那一步下面。
 */
import type { Step, StepStatus, Turn, TurnItem } from "./types";
import { isFetchTool } from "../../../shared/final-answer";
import { plainTitle } from "../../../shared/session-title";
import { isInternalNotice } from "./serverText";
import { implementationLeaks } from "../../../shared/implementation-leak";

export type WorkRow = {
  id: string;
  /** 过程话（一句）；null：这一行就是工具步骤本身（显示步骤的人话标签） */
  text: string | null;
  steps: Step[];
  status: StepStatus;
  /** 这一行的步骤合计耗时 */
  durationMs?: number;
  /** 系统事件（信息类运行提示）：小字附在这一行下面 */
  notes: string[];
  /** 这句过程话还在写 */
  streaming?: boolean;
  /** 过程话露了实现细节（工具名、字段名、路径、端口…，shared/implementation-leak.ts）：这一行改写步骤的人话标签，原话放在展开后的详情里 */
  raw?: string;
};

/** running 进行中 · waiting 等你确认 / 回答 · done 完成 · failed 没做完（出错）· stopped 没做完（停止 / 中断）· limited 达到上限、给了总结 */
export type WorkState = "running" | "waiting" | "done" | "failed" | "stopped" | "limited";

export type WorkCardModel = {
  rows: WorkRow[];
  /** 当前这一步（进行中 / 等你确认）的下标；没有时 -1（两步之间在想下一步） */
  current: number;
  state: WorkState;
  /** 没做完的原因（失败的报错、停止的提示、中断说明）：标题「没做完：<原因>」 */
  reason: string | null;
};

/** 正文里卡片之外的条目；work 是卡片的位置，step_outputs 是收进卡片的步骤组产出的资产 / 预览 / 集成卡片（原位置） */
export type BodyItem = TurnItem | { type: "work"; id: string } | { type: "step_outputs"; id: string; steps: Step[] };

export type WorkLayout = {
  card: WorkCardModel | null;
  body: BodyItem[];
  /** 最终回答的文字项（正文里、不在写的）：操作行只挂在最后一个上 */
  answerIds: string[];
  /** 最终回答的全文（复制、加入评估集用） */
  answerMarkdown: string;
};

/** 一句过程话：没有空行分段、没有列表 / 表格 / 标题 / 代码块，不太长 */
export function isProcessText(md: string): boolean {
  const s = md.trim();
  if (!s || s.length > 280) return false;
  if (/\n\s*\n/.test(s)) return false;
  return !/^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>\s|\||```)/m.test(s);
}

const isFetchSteps = (i: TurnItem): boolean => i.type === "steps" && i.steps.some((s) => isFetchTool(s.toolName));

function rowStatus(steps: Step[]): StepStatus {
  if (steps.some((s) => s.status === "running" || s.children.some((c) => c.status === "running"))) return "running";
  if (steps.some((s) => s.status === "awaiting" || s.children.some((c) => c.status === "awaiting"))) return "awaiting";
  if (steps.some((s) => s.status === "error" && !s.retried)) return "error";
  if (steps.some((s) => s.status === "stopped")) return "stopped";
  return "done";
}

function sumDuration(steps: Step[]): number | undefined {
  const d = steps.map((s) => s.durationMs).filter((x): x is number => typeof x === "number");
  return d.length ? d.reduce((a, b) => a + b, 0) : undefined;
}

/**
 * 一轮的布局。ended：这一轮所属的运行已经结束但没正常完成（Transcript 按 runs 给出）；interrupted / 错误项 / 停止提示从条目里找。
 */
export function workLayout(turn: Turn, ended?: "failed" | "stopped" | "limited"): WorkLayout {
  const items = turn.items;
  const lastFetch = items.reduce((at, i, k) => (isFetchSteps(i) ? k : at), -1);
  const plainAnswer = (): WorkLayout => {
    // 没有取数：全部文字都是回答（卡片前的结论 + 卡片后的说明），操作行挂在最后一段
    const texts = turn.running ? [] : items.filter((i): i is Extract<TurnItem, { type: "text" }> => i.type === "text" && !i.streaming);
    return { card: null, body: items, answerIds: texts.map((i) => i.id), answerMarkdown: texts.map((i) => i.markdown).join("\n\n") };
  };
  if (lastFetch < 0) return plainAnswer();

  const running = turn.running;
  // 运行中、最后一个取数之后还在写的短句：下一步之前的那句话，先放进卡片当作当前一行
  const trailingRow = (k: number, i: TurnItem) => running && k > lastFetch && i.type === "text" && isProcessText(i.markdown) && !items.slice(k + 1).some((x) => x.type === "text" || x.type === "card" || x.type === "app");
  const rows: WorkRow[] = [];
  const body: BodyItem[] = [];
  let placed = false;
  const place = () => {
    if (placed) return;
    placed = true;
    body.push({ type: "work", id: `work-${turn.id}` });
  };
  /** 过程话开的那一行，后面的步骤挂上来；遇到下一句过程话为止 */
  let open: WorkRow | null = null;
  let reason: string | null = null;

  items.forEach((i, k) => {
    const inProcess = k <= lastFetch;
    if (i.type === "text" && ((inProcess && isProcessText(i.markdown)) || trailingRow(k, i))) {
      place();
      // 过程话一行是纯文字（卡片里不渲染 Markdown）：去掉 **粗体**、`代码`、[链接](…) 这类标记，免得露出星号（用户截图 2026-10-14）
      open = { id: i.id, text: plainTitle(i.markdown.trim()), steps: [], status: "done", notes: [], ...(i.streaming ? { streaming: true } : {}) };
      rows.push(open);
      return;
    }
    if (i.type === "steps" && (inProcess || !i.steps.some((s) => isFetchTool(s.toolName)))) {
      // 取数之后的展示 / 收尾步骤（记住偏好、结束搭建）也收进卡片，但不把它前面的回答变成过程话
      place();
      if (open) open.steps.push(...i.steps);
      else for (const s of i.steps) rows.push({ id: s.id, text: null, steps: [s], status: "done", notes: [] });
      body.push({ type: "step_outputs", id: `${i.id}-out`, steps: i.steps });
      return;
    }
    if (i.type === "notice" && i.tone === "info" && !isInternalNotice(i.text) && placed) {
      // 运行停止的提示是卡片标题里的原因
      if (ended === "stopped" && (i.id === "last-run-notice" || !items.slice(k + 1).some((x) => x.type === "steps" || x.type === "text"))) {
        reason = i.text;
        return;
      }
      (rows.at(-1) ?? null)?.notes.push(i.text);
      return;
    }
    if (i.type === "interrupted") reason = i.text;
    if (i.type === "error" && i.kind !== "stream") reason = i.message;
    // 其余照原来的先后留在正文（回答、卡片、提问、确认、错误……；过程区里的长段落也留在正文）
    body.push(i);
    // 正文里出现了别的内容：之后的步骤不再挂到前一句过程话下面
    if (i.type === "text") open = null;
  });

  for (const r of rows) {
    // 过程话露了实现细节：卡片上写步骤的人话标签（「执行命令」「搜索资产」），原话收进这一行的详情
    if (r.text !== null && r.steps.length && !r.streaming && implementationLeaks(r.text, { tools: r.steps.map((x) => x.toolName), question: turn.user?.text ?? "", process: true }).length) {
      r.raw = r.text;
      r.text = r.steps[0].name;
    }
    if (r.steps.length) {
      r.status = rowStatus(r.steps);
      const d = sumDuration(r.steps);
      if (d !== undefined) r.durationMs = d;
    } else r.status = running && r === rows.at(-1) ? "running" : "done";
  }
  let current = -1;
  rows.forEach((r, k) => {
    if (r.status === "running" || r.status === "awaiting") current = k;
  });

  const waiting = rows.some((r) => r.status === "awaiting") || items.some((i) => i.type === "approvals" || (i.type === "question" && !!i.pending));
  const failed = ended === "failed" || items.some((i) => i.type === "error" && i.kind !== "stream");
  const stopped = ended === "stopped" || items.some((i) => i.type === "interrupted");
  const state: WorkState = running ? (waiting ? "waiting" : "running") : failed ? "failed" : stopped ? "stopped" : ended === "limited" ? "limited" : "done";

  // 最终回答：正文里的文字项（不在写的）。取数之后的那些优先；没有时退回正文里最后一段
  const bodyTexts = body.filter((i): i is Extract<TurnItem, { type: "text" }> => i.type === "text" && !i.streaming);
  const afterIdx = new Set(items.slice(lastFetch + 1).map((i) => i.id));
  const after = bodyTexts.filter((i) => afterIdx.has(i.id));
  const answer = after.length ? after : bodyTexts.slice(-1);
  return {
    card: { rows, current, state, reason: state === "failed" || state === "stopped" ? reason : null },
    body,
    answerIds: running ? [] : answer.map((i) => i.id),
    answerMarkdown: running ? "" : answer.map((i) => i.markdown).join("\n\n"),
  };
}

/** 卡片上的第几步：当前那一步；两步之间按已有的步数算 */
export const workStepNumber = (c: WorkCardModel): number => (c.current >= 0 ? c.current + 1 : c.rows.length);
