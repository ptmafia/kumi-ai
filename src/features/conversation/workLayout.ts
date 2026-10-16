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
 * - 中途失败不吓人（2026-10-14 用户反馈「失败样式渲染太重，总感觉在发生错误」）：失败的一步按这一轮后来怎样了分四种
 *   （failureOutcomes）——又做了一次（已重试）、换了做法、还在处理（运行中）、最终没做成。只有最终没做成的算失败
 *   （语义色、计入「N 个失败」）；目标类的工具（发布应用）最终没做成时，正文末尾给一条克制的说明（unresolved）。
 * - 相邻的同一种工具步骤（同工具、同人话标签，例如连续几次「构建应用」）合成一行「构建应用 ×3」，点开是每一次（mergeRows）；
 *   过程话的行不合并。
 */
import type { Step, StepStatus, Turn, TurnItem } from "./types";
import { isFetchTool } from "../../../shared/final-answer";
import { offLanguage, plainHumanText } from "../../../shared/human-text";
import { isInternalNotice } from "./serverText";
import { locale, t } from "@/lib/i18n";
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
  /** 相邻的同一种步骤合成的一行（text 为 null，steps 是每一次）：「构建应用 ×3」 */
  merged?: true;
};

/**
 * 失败的一步后来怎样了：retried 又做了一次（同一个工具、同一件事）· worked_around 换了做法（后面还有别的步骤）·
 * pending 运行还在继续、Kumi 正在处理 · final 运行结束时仍没做成（真正的失败）
 */
export type FailureOutcome = "retried" | "worked_around" | "pending" | "final";

/** 目标类的工具：它最终没做成，这次运行要交付的东西就没交付（发布应用）——即使后面还有别的步骤，也算最终没做成 */
export const GOAL_TOOLS: ReadonlySet<string> = new Set(["publish_app"]);
/** 标签带参数（提问的标题、卡片标题）的工具：被系统按规则退回后改了参数再调，标签变了也算「又做了一次」 */
const RETRY_BY_TOOL: ReadonlySet<string> = new Set([...GOAL_TOOLS, "ask_user", "show_card"]);

/**
 * running 进行中 · waiting 等你确认 / 回答 · done 完成 · failed 没做完（出错）· stopped 没做完（停止 / 中断）· limited 达到上限、给了总结 ·
 * unmet 运行正常结束、但主要目标没达成（最后一次发布仍没成功，workLayout.unresolved）：标题「没做完：发布「X」」、未完成标记，不是 ✓
 */
export type WorkState = "running" | "waiting" | "done" | "failed" | "stopped" | "limited" | "unmet";

export type WorkCardModel = {
  rows: WorkRow[];
  /** 当前这一步（进行中 / 等你确认）的下标；没有时 -1（两步之间在想下一步） */
  current: number;
  state: WorkState;
  /** 没做完的原因（失败的报错、停止的提示、中断说明）：标题「没做完：<原因>」 */
  reason: string | null;
  /** 失败的步骤（含子步骤）后来怎样了，按步骤 id */
  outcomes: ReadonlyMap<string, FailureOutcome>;
  /** 最终没做成的步骤数（收起时「N 个失败」只数这些） */
  failed: number;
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
  /** 运行结束时目标仍没达成的步骤（发布应用最后一次仍失败）：正文末尾一条克制的说明；运行中、运行出错 / 被停止时为空 */
  unresolved: Step[];
  /** 这一轮失败的步骤后来怎样了（没有卡片的轮次也给：被退回的提问 / 卡片按它决定显不显示） */
  outcomes: ReadonlyMap<string, FailureOutcome>;
};

/** 一句过程话：没有空行分段、没有列表 / 表格 / 标题 / 代码块，不太长 */
export function isProcessText(md: string): boolean {
  const s = md.trim();
  if (!s || s.length > 280) return false;
  if (/\n\s*\n/.test(s)) return false;
  return !/^\s*(?:[-*+]\s|\d+[.)]\s|#{1,6}\s|>\s|\||```)/m.test(s);
}

const isFetchSteps = (i: TurnItem): boolean => i.type === "steps" && i.steps.some((s) => isFetchTool(s.toolName));

/** 一轮里的全部步骤，按出现的先后（步骤组、卡片 / 提问 / 应用界面的那一步；子步骤跟在父步骤后面） */
export function turnStepsInOrder(turn: Pick<Turn, "items">): Step[] {
  const out: Step[] = [];
  const walk = (list: readonly Step[]) => {
    for (const s of list) {
      out.push(s);
      walk(s.children);
    }
  };
  for (const i of turn.items) walk(i.type === "steps" ? i.steps : (i.type === "card" || i.type === "question" || i.type === "app") && i.step ? [i.step] : []);
  return out;
}

/**
 * 失败的步骤后来怎样了（steps 按先后）。规则：
 * - 后面又做了同一件事、而且没再失败（同一个工具、同一个人话标签；目标类工具只看同一个工具）→ retried；
 * - 运行还在继续：目标类工具、或后面还没有没失败的步骤 → pending（Kumi 正在处理）；否则 worked_around；
 * - 运行结束了：目标类工具 → final（它没做成，要交付的就没交付）；后面还有没失败的别的步骤 → worked_around；否则 → final
 *   （后面几次也都失败了，每一次都算失败）。
 */
export function failureOutcomes(steps: readonly Step[], running: boolean): Map<string, FailureOutcome> {
  const out = new Map<string, FailureOutcome>();
  steps.forEach((s, k) => {
    if (s.status !== "error") return;
    const later = steps.slice(k + 1);
    const goal = GOAL_TOOLS.has(s.toolName);
    // 目标类工具（发布这类要交付的东西）、提问、卡片：后面又做了一次就是重试，结果看最后那次。别的工具：后面失败的步骤不算「重试过 /
    // 换了做法」，重试或换的做法做成了（或还在做）才算；后面几次也都失败了，每一次都如实算失败
    //（真实复测 r4 q4b：换参数试了 6 次都报错、之后没有做成的步骤，卡片只写「1 个失败」）
    const whole = RETRY_BY_TOOL.has(s.toolName);
    const after = whole ? later : later.filter((x) => x.status !== "error");
    if (after.some((x) => x.toolName === s.toolName && (whole || x.name === s.name))) out.set(s.id, "retried");
    else if (running) out.set(s.id, goal || !after.length ? "pending" : "worked_around");
    else out.set(s.id, !goal && after.length ? "worked_around" : "final");
  });
  return out;
}

/** 最终没做成的步骤（含子步骤）有几个 */
const finalCount = (steps: readonly Step[], outcomes: ReadonlyMap<string, FailureOutcome>): number =>
  steps.reduce((n, s) => n + (s.status === "error" && outcomes.get(s.id) === "final" ? 1 : 0) + finalCount(s.children, outcomes), 0);

function rowStatus(steps: Step[], outcomes: ReadonlyMap<string, FailureOutcome>): StepStatus {
  if (steps.some((s) => s.status === "running" || s.children.some((c) => c.status === "running"))) return "running";
  if (steps.some((s) => s.status === "awaiting" || s.children.some((c) => c.status === "awaiting"))) return "awaiting";
  // 只有最终没做成的才让这一行算失败；中途失败、Kumi 已经处理了的照常是完成
  if (finalCount(steps, outcomes) > 0) return "error";
  if (steps.some((s) => s.status === "stopped")) return "stopped";
  return "done";
}

/** 合并的键：同一个工具、同一个人话标签；子 Agent（有子步骤）、等你确认的不合并 */
const mergeKey = (r: WorkRow): string | null => {
  if (r.steps.length !== 1 || (r.text !== null && !(r.raw && r.text === r.steps[0].name))) return null;
  const s = r.steps[0];
  return s.children.length || s.status === "awaiting" ? null : `${s.toolName}\u0000${s.name}`;
};

/** 相邻的同一种步骤（mergeKey 相同）合成一行；过程话的行不合并。露了实现细节被改写的过程话按步骤合并，原话一并收进详情 */
export function mergeRows(rows: readonly WorkRow[]): WorkRow[] {
  const out: WorkRow[] = [];
  for (const r of rows) {
    const prev = out.at(-1);
    const key = mergeKey(r);
    if (prev && key !== null && (prev.merged ? `${prev.steps[0].toolName}\u0000${prev.steps[0].name}` === key : mergeKey(prev) === key)) {
      const raws = [prev.raw, r.raw].filter((x): x is string => !!x);
      out[out.length - 1] = {
        id: prev.id,
        text: null,
        steps: [...prev.steps, ...r.steps],
        status: prev.status,
        notes: [...prev.notes, ...r.notes],
        merged: true,
        ...(raws.length ? { raw: raws.join("\n") } : {}),
      };
    } else out.push(r);
  }
  return out;
}

/** 一组步骤里相邻的同一种（同工具、同人话标签）合成一组：工作卡片里过程话下面的步骤列表用 */
export function groupSteps(steps: readonly Step[]): Step[][] {
  const out: Step[][] = [];
  for (const s of steps) {
    const prev = out.at(-1);
    const p = prev?.[0];
    if (p && !s.children.length && !p.children.length && s.status !== "awaiting" && p.status !== "awaiting" && p.toolName === s.toolName && p.name === s.name) prev.push(s);
    else out.push([s]);
  }
  return out;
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
  const outcomes = failureOutcomes(turnStepsInOrder(turn), turn.running);
  // 运行结束、没有出错也没被停止（那两种的原因已经写在卡片标题与正文里），目标类的步骤最终没做成：正文末尾给一条说明
  const runBroke = ended === "failed" || ended === "stopped" || items.some((i) => (i.type === "error" && i.kind !== "stream") || i.type === "interrupted");
  const unresolved = turn.running || runBroke ? [] : turnStepsInOrder(turn).filter((s) => GOAL_TOOLS.has(s.toolName) && outcomes.get(s.id) === "final");
  const plainAnswer = (): WorkLayout => {
    // 没有取数：全部文字都是回答（卡片前的结论 + 卡片后的说明），操作行挂在最后一段
    const texts = turn.running ? [] : items.filter((i): i is Extract<TurnItem, { type: "text" }> => i.type === "text" && !i.streaming);
    return { card: null, body: items, answerIds: texts.map((i) => i.id), answerMarkdown: texts.map((i) => i.markdown).join("\n\n"), unresolved, outcomes };
  };
  if (lastFetch < 0) return plainAnswer();

  const running = turn.running;
  // 运行中、最后一个取数之后还在写的短句：下一步之前的那句话，先放进卡片当作当前一行
  const trailingRow = (k: number, i: TurnItem) => running && k > lastFetch && i.type === "text" && isProcessText(i.markdown) && !items.slice(k + 1).some((x) => x.type === "text" || x.type === "card" || x.type === "app");
  // 取数之后、出卡片之前的一句引子（「数据齐了，出一张对照表。」，真实复测 r6 q4b）：短、没有数字、后面先是卡片再是回答——是过程话，收进卡片
  const cardLead = (k: number, i: TurnItem) => {
    if (k <= lastFetch || i.type !== "text" || i.streaming) return false;
    const s = i.markdown.trim();
    if (!s || s.length > 40 || /\d/.test(s) || !isProcessText(s)) return false;
    const rest = items.slice(k + 1);
    const card = rest.findIndex((x) => x.type === "card" || x.type === "app");
    return card >= 0 && rest.slice(card + 1).some((x) => x.type === "text");
  };
  const rows: WorkRow[] = [];
  let body: BodyItem[] = [];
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
    if (i.type === "text" && ((inProcess && isProcessText(i.markdown)) || trailingRow(k, i) || cardLead(k, i))) {
      place();
      // 过程话一行是纯文字（卡片里不渲染 Markdown）：去掉 **粗体**、`代码`、[链接](…) 这类标记，免得露出星号（用户截图 2026-10-14）
      // 多行、调用标记、步骤标记也一并处理：shared/human-text.ts plainHumanText（稳定性反馈 I5）
      open = { id: i.id, text: plainHumanText(i.markdown), steps: [], status: "done", notes: [], ...(i.streaming ? { streaming: true } : {}) };
      rows.push(open);
      return;
    }
    // 被系统按规则退回的提问 / 卡片（参数不合规、没有执行）：是过程里的一步，收进卡片，不在正文里单独挂一个失败的步骤
    if ((i.type === "question" || i.type === "card") && i.step?.status === "error" && !(i.type === "question" && i.pending)) {
      place();
      if (open) open.steps.push(i.step);
      else rows.push({ id: i.step.id, text: null, steps: [i.step], status: "done", notes: [] });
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
    // 还在写的一句也查（写到一半就露了的不先闪出来，稳定性反馈 I5）：还没有步骤时先写「正在处理」，写完、步骤到了再换成步骤名
    // 过程话的语言和界面语言不一致（中文界面里的英文句子，演示主线缺陷 7）：同样改写步骤的人话标签
    if (r.text !== null && (r.steps.length || r.streaming) && (offLanguage(r.text, locale()) || implementationLeaks(r.text, { tools: r.steps.map((x) => x.toolName), question: turn.user?.text ?? "", process: true }).length)) {
      r.raw = r.text;
      r.text = r.steps[0]?.name ?? t("正在处理");
    }
  }
  // 相邻的同一种步骤合成一行（在改写过程话之后：改写成步骤标签的那一行也能并进去）
  const merged = mergeRows(rows);
  rows.length = 0;
  rows.push(...merged);
  for (const r of rows) {
    if (r.steps.length) {
      r.status = rowStatus(r.steps, outcomes);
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
  // 主要目标的判断：这一轮里有目标类工具（发布应用）时，它就是这次要交付的东西——最后一次没做成就是没做完，即使别的步骤都成功了
  //（写好了文件、构建过、前几次发布过也一样：要的是这一版上线）；没有目标类工具的轮次按运行本身的结果，个别步骤最终失败只计入「N 个失败」
  const state: WorkState = running ? (waiting ? "waiting" : "running") : failed ? "failed" : stopped ? "stopped" : unresolved.length ? "unmet" : ended === "limited" ? "limited" : "done";
  if (state === "unmet") reason = unresolved.at(-1)!.name;

  // 最终回答：正文里的文字项（不在写的）。取数之后的那些优先；没有时退回正文里最后一段
  const bodyTexts = body.filter((i): i is Extract<TurnItem, { type: "text" }> => i.type === "text" && !i.streaming);
  const afterIdx = new Set(items.slice(lastFetch + 1).map((i) => i.id));
  const after = bodyTexts.filter((i) => afterIdx.has(i.id));
  let answer = after.length ? after : bodyTexts.slice(-1);
  // 卡片前面那句和后面最终回答的第一段几乎一样（真实复测 r2 q5：同一句结论在卡片上下各写了一遍）：只留后面那段
  if (!running && answer.length > 1) {
    const drop = new Set(answer.filter((a, k) => answer.slice(k + 1).some((b) => duplicateLead(a.markdown, b.markdown))).map((a) => a.id));
    if (drop.size) {
      answer = answer.filter((a) => !drop.has(a.id));
      body = body.filter((i) => !drop.has(i.id));
    }
  }
  return {
    card: { rows, current, state, reason: state === "failed" || state === "stopped" || state === "unmet" ? reason : null, outcomes, failed: rows.reduce((n, r) => n + finalCount(r.steps, outcomes), 0) },
    body,
    answerIds: running ? [] : answer.map((i) => i.id),
    answerMarkdown: running ? "" : answer.map((i) => i.markdown).join("\n\n"),
    unresolved,
    outcomes,
  };
}

/** 卡片上的第几步：当前那一步；两步之间按已有的步数算 */
export const workStepNumber = (c: WorkCardModel): number => (c.current >= 0 ? c.current + 1 : c.rows.length);

/** 去掉空白与标点后的字对（中文按字、英文按字母） */
function bigrams(s: string): Map<string, number> {
  const t = s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
  const out = new Map<string, number>();
  for (let i = 0; i < t.length - 1; i++) out.set(t.slice(i, i + 2), (out.get(t.slice(i, i + 2)) ?? 0) + 1);
  return out;
}

/**
 * a 是 b 前面重复的那段：
 * - a 只有一段：和 b 的第一段说的是同一句（字对重合度 ≥ 0.7，长短相差不到一倍）；
 * - a 有好几段：整段几乎都被 b 包含（a 的字对有 ≥ 80% 出现在 b 里，b 不比 a 短太多）——卡片被退回、重发后模型把整段回答又写了一遍（真实复测 r3 q4c）
 */
export function duplicateLead(a: string, b: string): boolean {
  const multi = a.trim().includes("\n\n");
  const x = bigrams(a);
  const y = bigrams(multi ? b : (b.trim().split(/\n\s*\n/)[0] ?? ""));
  const nx = [...x.values()].reduce((s, v) => s + v, 0);
  const ny = [...y.values()].reduce((s, v) => s + v, 0);
  let common = 0;
  for (const [k, v] of x) common += Math.min(v, y.get(k) ?? 0);
  if (multi) return nx >= 24 && ny >= nx * 0.8 && common / nx >= 0.8;
  if (nx < 8 || ny < 8 || nx > ny * 2 || ny > nx * 2) return false;
  return (2 * common) / (nx + ny) >= 0.7;
}
