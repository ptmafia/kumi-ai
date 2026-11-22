/**
 * 工作卡片（docs/ui-patterns.md「工作卡片」，效果图 worklog.html）：同一轮里最终回答之前的过程话（工具调用之间的那句）和工具步骤
 * 收进工作卡片（按先后分段，见下面「分段」），正文只留最终回答。卡片上下重复的结论只留后面那段（duplicateLead）。纯函数：只读 buildTurns 已经给出的 Turn（不改存储、不改 buildTurns 的输出），
 * Transcript 按这里给出的顺序渲染。
 *
 * 规则：
 * - 有取数类工具步骤（steps 项里有 PRESENT_TOOLS 以外的工具）的一轮才有卡片；只有文字、只出卡片的回答照旧。
 * - 最后一个取数步骤之后的文字是最终回答（与评估、记忆整理同一条规则，shared/final-answer.ts）；之前的文字是过程话。
 * - 过程话要像一句话（isProcessText）：长段落、列表、表格不是过程话，留在正文（模型先写了结论、再记偏好 / 结束搭建时不被藏起来）。
 * - 过程话开一行，后面的工具步骤（直到下一句过程话）都挂在这一行下面；没有过程话的工具步骤各自一行（用步骤的人话标签）。
 * - 运行中：最后一个步骤之后、还在写的短句（下一步之前的那句）先作为当前一行放进卡片；长了或运行结束就回到正文。
 * - 卡片（show_card）、应用界面、提问、确认、错误、警告提示留在正文，按原来的先后排；
 *   信息类的运行提示（整理了上下文、接着上次的搭建…）以小字附在当时那一步下面。
 * - 分段（2026-10-16 用户确认静态稿 kumi-mockups/process-order.html）：工作卡片按先后分段。每当正文里出了「分段块」——卡片（含还在生成的
 *   占位）、确认卡、提问、应用界面（breaksSegment）——之后的新过程（过程话、步骤、被退回的提问 / 卡片、运行中还在写的短句）另起一段，
 *   排在那个块下面；过程话也不跨段接步骤。没有分段块的一轮照旧只有一段。错误、提示、过程区里的长段落不分段。
 *   - 最终回答只在最后一段之后：新的一段如果开始时，分段块下面已经写出了最终回答的候选文字（最后一次取数之后的文字，例如卡片下面的结论、
 *     之后又记了偏好），这一段插在那段文字前面（它的步骤产出跟着它）。哪些文字是最终回答仍是 shared/final-answer.ts 那条规则，不变。
 *   - 每段各自是一个 WorkCardModel（segments）：「第 N 步」「N 步」「N 个失败」按段数；失败的结局（failureOutcomes）按全轮算——
 *     前一段失败、后一段又做成了仍是「已重试」。相邻同类步骤只在同一段里合并（mergeRows）。
 *   - 状态：最后一段是这一轮的状态（运行中 / 等你 / 完成 / 没做完…，没做完的原因也只写在它上面）；前面的段做完了是 done
 *    （界面上收成一行摘要：segmentSummary「这段做了什么」+ 步数 + 这段的步骤用时，可展开），仍有在跑 / 等你的步骤时照实写。
 *   - 被替换的卡片（model.ts markSupersededCards：同一轮后面又有同标题 / 同一批对象的卡片）不是分段块：不在原位置显示，
 *     替换它的那张卡片之前收成一条「已被下面的卡片取代」（几张被同一张替换时合成一条「之前的 N 张…」，superseded），它前后的过程
 *     并成同一段。理由：被替换的卡只是中间稿，留在原位会把一段过程切成「一段 + 一行已取代 + 只有一步『重发卡片』的一段」；
 *     卡片刚出来时还不知道会不会被替换，替换发生（后一张卡出来）的那一刻前一段并回去、已取代的那一条挪到新卡上面——
 *     这时过程已经做完，用户看的是新卡；运行中最后看到的排列与历史里打开的一致（同一个纯函数、同一份条目）。
 *   - 运行中还在写的短句（当前一行）是最后一段的一行；卡片之后写的就在卡片下面的那一段里。
 *   - 运行中卡片刚出来、下一段还没开始（pending）：最后一段也按做完了算、收成摘要；「正在思考…」写在卡片下面（Transcript），不回到上面那段里。
 *   - 确认卡只在等你的时候是条目（历史里没有）：确认之后的步骤在运行中排在确认卡下面，确认完、确认卡消失后与历史一致。
 * - card 是全轮的合计（所有段的行、全轮状态与失败数），旧调用方用；界面按 segments 画，顶部不再有一个跨段的汇总。
 * - 中途失败不吓人（2026-10-14 用户反馈「失败样式渲染太重，总感觉在发生错误」）：失败的一步按这一轮后来怎样了分四种
 *   （failureOutcomes）——又做了一次（已重试）、换了做法、还在处理（运行中）、最终没做成。只有最终没做成的算失败
 *   （语义色、计入「N 个失败」）；目标类的工具（发布应用）最终没做成时，正文末尾给一条克制的说明（unresolved）。
 * - 相邻的同一种工具步骤（同工具、同人话标签，例如连续几次「构建应用」）合成一行「构建应用 ×3」，点开是每一次（mergeRows）；
 *   过程话的行不合并。
 */
import type { Step, StepProgress, StepStatus, Turn, TurnItem } from "./types";
import { isFetchTool } from "../../../shared/final-answer";
import { toolFailure } from "../../../shared/tool-error";
import { offLanguage, plainHumanText } from "../../../shared/human-text";
import { isInternalNotice } from "./serverText";
import { joinList, locale, t } from "@/lib/i18n";
import { implementationLeaks } from "../../../shared/implementation-leak";
import { AGENT_CREATOR_NAME, APP_CREATOR_NAME, INTEGRATION_CREATOR_NAME, MCP_CREATOR_NAME, ONTOLOGY_BUILDER_NAME, SKILL_CREATOR_NAME } from "../../../shared/builtin-skills";

/** 搭建用的内置技能：步骤名就是在做的事（「接入数据」「新建本体」），照常列出 */
const BUILD_SKILLS = new Set([SKILL_CREATOR_NAME, APP_CREATOR_NAME, INTEGRATION_CREATOR_NAME, MCP_CREATOR_NAME, AGENT_CREATOR_NAME, ONTOLOGY_BUILDER_NAME]);
/**
 * 读技能说明（load_skill / read_skill_file）是准备，不是在做的事：过程里不列成一行（乔布斯评审 P0-5：问「今天要注意什么」，
 * 过程里出现「Marketing dashboard」「落地页诊断」，让人怀疑它在乱跑）。没成功的照常列出；搭建用的内置技能照常列出。
 * 原始记录仍在运行详情（StepGroup、会话 JSON）里。
 */
export const quietStep = (s: Pick<Step, "toolName" | "args" | "status">): boolean =>
  (s.toolName === "load_skill" || s.toolName === "read_skill_file") && s.status !== "error" && !BUILD_SKILLS.has(String((s.args as { name?: unknown } | undefined)?.name ?? ""));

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
export type FailureOutcome = "retried" | "worked_around" | "pending" | "final" | "needs_sync";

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
  /** 最终没做成的步骤数（收起时「N 个失败」只数这些；人拒绝的不算） */
  failed: number;
  /** 人在确认卡上拒绝、后来也没再做的步骤数（收起时「你拒绝了 N 步」） */
  declined?: number;
  /** 确认卡过期、后来也没再做的步骤数（收起时「N 步确认过期」） */
  expired?: number;
};

/** 一段工作卡片（按先后分段，见头部「分段」） */
export type WorkSegment = WorkCardModel & {
  id: string;
  /** 这一段做了什么（多段时收起那一行的标题，segmentSummary） */
  summary: string;
  /** 这一段的步骤合计用时 */
  durationMs?: number;
};

/**
 * 正文里卡片之外的条目；work 是第 segment 段工作卡片的位置，step_outputs 是收进卡片的步骤组产出的资产 / 预览 / 集成卡片（原位置），
 * superseded 是被同一张卡片替换掉的几张（收成一条，放在替换它们的卡片前面）
 */
export type BodyItem =
  | TurnItem
  | { type: "work"; id: string; segment: number }
  | { type: "step_outputs"; id: string; steps: Step[] }
  | { type: "superseded"; id: string; cards: Extract<TurnItem, { type: "card" }>[] };

export type WorkLayout = {
  /** 全轮的合计（所有段的行连起来、全轮的状态与失败数）：旧调用方用；界面按 segments 画 */
  card: WorkCardModel | null;
  /** 按先后分的段（没有取数的一轮为空；没有卡片 / 确认 / 提问 / 应用界面的一轮只有一段） */
  segments: WorkSegment[];
  /** 运行中、最后一段之后已经出了分段块、下一段还没开始：最后一段按做完了算（收成摘要），「在想下一步」写在那个块下面 */
  pending?: boolean;
  body: BodyItem[];
  /** 最终回答的文字项（正文里、不在写的）：操作行只挂在最后一个上 */
  answerIds: string[];
  /** 最终回答的全文（复制、加入评估集用） */
  answerMarkdown: string;
  /** 最终回答里声明的下一步按钮（{{next:…}}，按顺序去重，最多 3 个） */
  answerNext: string[];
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
    // 指标要先同步到 Kumi、Kumi 接着出了同步确认卡（S 按需同步）：预期内的分支，不是失败
    if (s.toolName === "compute_metric" && later.some((x) => x.toolName === "sync_data")) return void out.set(s.id, "needs_sync");
    const whole = RETRY_BY_TOOL.has(s.toolName);
    const after = whole ? later : later.filter((x) => x.status !== "error");
    if (after.some((x) => x.toolName === s.toolName && (whole || x.name === s.name))) out.set(s.id, "retried");
    else if (running) out.set(s.id, goal || !after.length ? "pending" : "worked_around");
    else out.set(s.id, !goal && after.length ? "worked_around" : "final");
  });
  return out;
}

/** 这一步是人在确认卡上拒绝的（不是出错）：不算失败，单独数「你拒绝了 N 步」（乔布斯评审 P0-6 收尾） */
export const isDeclinedStep = (s: Pick<Step, "status" | "result">): boolean => s.status === "error" && toolFailure(s.result).kind === "denied";
/** 这一步是人在确认卡上点了「不，改成…」（T 可信与可控）：不是失败，也不算「你拒绝了」——Kumi 会按意见重新准备 */
export const isRevisedStep = (s: Pick<Step, "status" | "result">): boolean => {
  if (s.status !== "error") return false;
  const f = toolFailure(s.result);
  return f.kind === "denied" && !!f.revise;
};
/** 这一步的确认卡等到时限没人点（没有执行）：同样不算失败，单独数「N 步确认过期」，并给「重新提交」 */
export const isExpiredStep = (s: Pick<Step, "status" | "result">): boolean => s.status === "error" && toolFailure(s.result).kind === "expired";
/** 没有执行（拒绝 / 确认过期）：不是出错 */
const notRun = (s: Pick<Step, "status" | "result">) => isDeclinedStep(s) || isExpiredStep(s);

/** 最终没做成的步骤（含子步骤）有几个；拒绝的不算 */
const finalCount = (steps: readonly Step[], outcomes: ReadonlyMap<string, FailureOutcome>): number =>
  steps.reduce((n, s) => n + (s.status === "error" && !notRun(s) && outcomes.get(s.id) === "final" ? 1 : 0) + finalCount(s.children, outcomes), 0);
/** 最终被拒绝、后来也没再做成的步骤（含子步骤）有几个 */
const declinedCount = (steps: readonly Step[], outcomes: ReadonlyMap<string, FailureOutcome>): number =>
  steps.reduce((n, s) => n + (isDeclinedStep(s) && !isRevisedStep(s) && outcomes.get(s.id) !== "retried" ? 1 : 0) + declinedCount(s.children, outcomes), 0);
/** 确认过期、后来也没再做成的步骤（含子步骤）有几个 */
const expiredCount = (steps: readonly Step[], outcomes: ReadonlyMap<string, FailureOutcome>): number =>
  steps.reduce((n, s) => n + (isExpiredStep(s) && outcomes.get(s.id) !== "retried" ? 1 : 0) + expiredCount(s.children, outcomes), 0);

function rowStatus(steps: Step[], outcomes: ReadonlyMap<string, FailureOutcome>): StepStatus {
  if (steps.some((s) => s.status === "running" || s.children.some((c) => c.status === "running"))) return "running";
  if (steps.some((s) => s.status === "awaiting" || s.children.some((c) => c.status === "awaiting"))) return "awaiting";
  // 只有最终没做成的才让这一行算失败；中途失败、Kumi 已经处理了的照常是完成
  if (finalCount(steps, outcomes) > 0) return "error";
  // 拒绝了的：中性的「没有执行」，不用错误色
  if (steps.some((s) => s.status === "stopped") || declinedCount(steps, outcomes) > 0 || expiredCount(steps, outcomes) > 0) return "stopped";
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

/** 分段的那些正文块：卡片（还在生成的占位也算）、确认卡、提问、应用界面。被替换的卡片不算（见头部「被替换的卡片」） */
function breaksSegment(i: TurnItem): boolean {
  if (i.type === "card") return !i.superseded && (i.step.status === "running" || !!cardOf(i.step));
  return i.type === "approvals" || i.type === "question" || i.type === "app";
}
const cardOf = (s: Step) => {
  const d = s.details as { kind?: string; card?: unknown } | undefined;
  return s.status === "done" && d?.kind === "card" && d.card ? d : null;
};

/** 一行写的是什么：过程话，或步骤的人话标签（去掉句末标点） */
/** 一行在做什么（纯文本：细条、摘要里不渲染 Markdown，去掉行内代码的反引号与加粗记号——流式输出到一半时只剩半个 ` 也不露出来） */
export const rowLabel = (r: WorkRow): string =>
  (r.text ?? r.steps[0]?.name ?? "")
    .replace(/`+|\*\*/g, "")
    .trim()
    .replace(/[。．.！!…]+$/u, "");

/** 一段做了什么（多段时收起那一行的标题）：前两行写的事，更多时加「等」 */
export function segmentSummary(rows: readonly WorkRow[]): string {
  const labels = [...new Set(rows.map(rowLabel).filter(Boolean))];
  const list = joinList(labels.slice(0, 2));
  return labels.length > 2 ? t("{items} 等", { items: list }) : list;
}

/**
 * 一轮的布局。ended：这一轮所属的运行已经结束但没正常完成（Transcript 按 runs 给出）；interrupted / 错误项 / 停止提示从条目里找。
 */
const nextOf = (texts: readonly TurnItem[]): string[] => [...new Set(texts.flatMap((i) => (i.type === "text" ? (i.next ?? []) : [])))].slice(0, 3);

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
    return { card: null, segments: [], pending: false, body: groupSuperseded(items), answerIds: texts.map((i) => i.id), answerMarkdown: texts.map((i) => i.markdown).join("\n\n"), answerNext: nextOf(texts), unresolved, outcomes };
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
  /** 最后一次取数之后的文字（最终回答的候选）：新的一段排在它们前面 */
  const afterIds = new Set(items.slice(lastFetch + 1).map((i) => i.id));
  /** 每一段的行（按先后） */
  const segRows: WorkRow[][] = [];
  let body: BodyItem[] = [];
  /** 上一段开始之后出过分段的块（卡片 / 确认卡 / 提问 / 应用界面）：下一行另起一段 */
  let broke = false;
  /** 最近一个分段块之后的正文位置 */
  let afterBreak = 0;
  /** 新的一段插在回答前面时，它的步骤产出跟着插在它后面（null：照常排在末尾） */
  let cursor: number | null = null;
  /** 被替换的卡片：攒起来，放在替换它的卡片前面，收成一条 */
  let superseded: Extract<TurnItem, { type: "card" }>[] = [];
  const put = (i: BodyItem) => {
    if (cursor === null) body.push(i);
    else body.splice(cursor++, 0, i);
  };
  /** 要往卡片里加一行或一步：没有段、或上一段之后出过分段的块时，另起一段 */
  const segment = () => {
    if (segRows.length && !broke) return;
    const work: BodyItem = { type: "work", id: segRows.length ? `work-${turn.id}-${segRows.length}` : `work-${turn.id}`, segment: segRows.length };
    segRows.push([]);
    broke = false;
    // 分段块之后已经写出的回答（例如卡片下面的结论，之后又记了偏好）：新的一段排在它前面，最终回答始终在最后一段之后
    const p = segRows.length > 1 ? body.findIndex((x, k) => k >= afterBreak && x.type === "text" && afterIds.has(x.id)) : -1;
    if (p >= 0) {
      body.splice(p, 0, work);
      cursor = p + 1;
    } else {
      body.push(work);
      cursor = null;
    }
  };
  const rows = () => segRows[segRows.length - 1];
  /** 过程话开的那一行，后面的步骤挂上来；遇到下一句过程话、或分段的块为止 */
  let open: WorkRow | null = null;
  let reason: string | null = null;

  items.forEach((i, k) => {
    const inProcess = k <= lastFetch;
    if (i.type === "text" && ((inProcess && isProcessText(i.markdown)) || trailingRow(k, i) || cardLead(k, i))) {
      segment();
      // 过程话一行是纯文字（卡片里不渲染 Markdown）：去掉 **粗体**、`代码`、[链接](…) 这类标记，免得露出星号（用户截图 2026-10-14）
      // 多行、调用标记、步骤标记也一并处理：shared/human-text.ts plainHumanText（稳定性反馈 I5）
      open = { id: i.id, text: plainHumanText(i.markdown), steps: [], status: "done", notes: [], ...(i.streaming ? { streaming: true } : {}) };
      rows().push(open);
      return;
    }
    // 被系统按规则退回的提问 / 卡片（参数不合规、没有执行）：是过程里的一步，收进卡片，不在正文里单独挂一个失败的步骤
    if ((i.type === "question" || i.type === "card") && i.step?.status === "error" && !(i.type === "question" && i.pending)) {
      segment();
      if (open) open.steps.push(i.step);
      else rows().push({ id: i.step.id, text: null, steps: [i.step], status: "done", notes: [] });
      return;
    }
    if (i.type === "steps" && (inProcess || !i.steps.some((s) => isFetchTool(s.toolName)))) {
      // 取数之后的展示 / 收尾步骤（记住偏好、结束搭建）也收进卡片，但不把它前面的回答变成过程话
      segment();
      if (open) open.steps.push(...i.steps);
      else for (const s of i.steps) rows().push({ id: s.id, text: null, steps: [s], status: "done", notes: [] });
      put({ type: "step_outputs", id: `${i.id}-out`, steps: i.steps });
      return;
    }
    if (i.type === "notice" && i.tone === "info" && !isInternalNotice(i.text) && segRows.length) {
      // 运行停止的提示是卡片标题里的原因
      if (ended === "stopped" && (i.id === "last-run-notice" || !items.slice(k + 1).some((x) => x.type === "steps" || x.type === "text"))) {
        reason = i.text;
        return;
      }
      (rows().at(-1) ?? null)?.notes.push(i.text);
      return;
    }
    if (i.type === "interrupted") reason = i.text;
    if (i.type === "error" && i.kind !== "stream") reason = i.message;
    // 被替换的卡片：不在原位置、不分段，攒到替换它的卡片前面
    if (i.type === "card" && i.superseded && cardOf(i.step)) {
      superseded.push(i);
      return;
    }
    // 其余照原来的先后留在正文（回答、卡片、提问、确认、错误……；过程区里的长段落也留在正文）
    if (i.type === "card" && superseded.length) {
      body.push({ type: "superseded", id: `superseded-${superseded[0].id}`, cards: superseded });
      superseded = [];
    }
    body.push(i);
    if (breaksSegment(i)) {
      broke = true;
      afterBreak = body.length;
      cursor = null;
      open = null;
    }
    // 正文里出现了别的内容：之后的步骤不再挂到前一句过程话下面
    if (i.type === "text") open = null;
  });
  if (superseded.length) body.push({ type: "superseded", id: `superseded-${superseded[0].id}`, cards: superseded });

  const finish = (all: WorkRow[], last: boolean): WorkRow[] => {
    // 只有读技能说明的行不列（quietStep）；过程话下面挂着的也去掉
    const list = all.flatMap((r) => {
      if (!r.steps.some(quietStep)) return [r];
      const steps = r.steps.filter((x) => !quietStep(x));
      return r.text === null && !steps.length ? [] : [{ ...r, steps }];
    });
    for (const r of list) {
      // 过程话露了实现细节：卡片上写步骤的人话标签（「执行命令」「搜索资产」），原话收进这一行的详情
      // 还在写的一句也查（写到一半就露了的不先闪出来，稳定性反馈 I5）：还没有步骤时先写「正在处理」，写完、步骤到了再换成步骤名
      // 过程话的语言和界面语言不一致（中文界面里的英文句子，演示主线缺陷 7）：同样改写步骤的人话标签
      if (r.text !== null && (r.steps.length || r.streaming) && (offLanguage(r.text, locale()) || implementationLeaks(r.text, { tools: r.steps.map((x) => x.toolName), question: turn.user?.text ?? "", process: true }).length)) {
        r.raw = r.text;
        r.text = r.steps[0]?.name ?? t("正在处理");
      }
    }
    // 相邻的同一种步骤合成一行（在改写过程话之后：改写成步骤标签的那一行也能并进去）；只在同一段里合并
    const merged = mergeRows(list);
    for (const r of merged) {
      if (r.steps.length) {
        r.status = rowStatus(r.steps, outcomes);
        const d = sumDuration(r.steps);
        if (d !== undefined) r.durationMs = d;
      } else r.status = running && last && r === merged.at(-1) ? "running" : "done";
    }
    return merged;
  };
  const segs = segRows.map((list, k) => finish(list, k === segRows.length - 1));
  const allRows = segs.flat();
  const currentOf = (list: WorkRow[]) => list.reduce((c, r, k) => (r.status === "running" || r.status === "awaiting" ? k : c), -1);

  const waiting = allRows.some((r) => r.status === "awaiting") || items.some((i) => i.type === "approvals" || (i.type === "question" && !!i.pending));
  const failed = ended === "failed" || items.some((i) => i.type === "error" && i.kind !== "stream");
  const stopped = ended === "stopped" || items.some((i) => i.type === "interrupted");
  // 主要目标的判断：这一轮里有目标类工具（发布应用）时，它就是这次要交付的东西——最后一次没做成就是没做完，即使别的步骤都成功了
  //（写好了文件、构建过、前几次发布过也一样：要的是这一版上线）；没有目标类工具的轮次按运行本身的结果，个别步骤最终失败只计入「N 个失败」
  const state: WorkState = running ? (waiting ? "waiting" : "running") : failed ? "failed" : stopped ? "stopped" : unresolved.length ? "unmet" : ended === "limited" ? "limited" : "done";
  if (state === "unmet") reason = unresolved.at(-1)!.name;
  const shownReason = state === "failed" || state === "stopped" || state === "unmet" ? reason : null;
  const failedIn = (list: WorkRow[]) => list.reduce((n, r) => n + finalCount(r.steps, outcomes), 0);
  const declinedIn = (list: WorkRow[]) => list.reduce((n, r) => n + declinedCount(r.steps, outcomes), 0);
  const expiredIn = (list: WorkRow[]) => list.reduce((n, r) => n + expiredCount(r.steps, outcomes), 0);
  // 运行中、最后一段之后已经出了分段块、下一段还没开始（卡片刚出来，Kumi 在想下一步）：最后一段也算做完了，在想下一步写在那个块下面（Transcript）
  const pending = running && broke;
  const segments: WorkSegment[] = segs.map((list, k) => {
    const last = k === segs.length - 1 && !pending;
    // 前面的段：下一段开始时就做完了（收成一行摘要）；还有在跑 / 等你的步骤时照实写
    const st: WorkState = last ? state : list.some((r) => r.status === "running") ? "running" : list.some((r) => r.status === "awaiting") ? "waiting" : "done";
    const d = sumDuration(list.flatMap((r) => r.steps));
    return { id: k ? `work-${turn.id}-${k}` : `work-${turn.id}`, rows: list, current: currentOf(list), state: st, reason: last ? shownReason : null, outcomes, failed: failedIn(list), declined: declinedIn(list), expired: expiredIn(list), summary: segmentSummary(list), ...(d !== undefined ? { durationMs: d } : {}) };
  });

  // 最终回答：正文里的文字项（不在写的）。取数之后的那些优先；没有时退回正文里最后一段
  const bodyTexts = body.filter((i): i is Extract<TurnItem, { type: "text" }> => i.type === "text" && !i.streaming);
  const after = bodyTexts.filter((i) => afterIds.has(i.id));
  let answer = after.length ? after : bodyTexts.slice(-1);
  // 卡片前面那句和后面最终回答的第一段几乎一样（真实复测 r2 q5：同一句结论在卡片上下各写了一遍）：只留后面那段
  if (!running && answer.length > 1) {
    const drop = new Set(answer.filter((a, k) => answer.slice(k + 1).some((b) => duplicateLead(a.markdown, b.markdown))).map((a) => a.id));
    if (drop.size) {
      answer = answer.filter((a) => !drop.has(a.id));
      body = body.filter((i) => !drop.has(i.id));
    }
  }
  const lastSeg = segments.at(-1)!;
  const offset = allRows.length - lastSeg.rows.length;
  return {
    // 全轮的合计（旧调用方、MessageBoundary 的原文）；界面按 segments 一段一段画
    card: { rows: allRows, current: lastSeg.current >= 0 ? offset + lastSeg.current : currentOf(allRows), state, reason: shownReason, outcomes, failed: failedIn(allRows), declined: declinedIn(allRows), expired: expiredIn(allRows) },
    segments,
    pending,
    body,
    answerIds: running ? [] : answer.map((i) => i.id),
    answerMarkdown: running ? "" : answer.map((i) => i.markdown).join("\n\n"),
    answerNext: running ? [] : nextOf(answer),
    unresolved,
    outcomes,
  };
}

/** 没有工作卡片的一轮（只出卡片的回答）：被替换的卡片同样收成一条、放在替换它的卡片前面 */
function groupSuperseded(items: readonly TurnItem[]): BodyItem[] {
  if (!items.some((i) => i.type === "card" && i.superseded)) return items as BodyItem[];
  const out: BodyItem[] = [];
  let pending: Extract<TurnItem, { type: "card" }>[] = [];
  for (const i of items) {
    if (i.type === "card" && i.superseded && cardOf(i.step)) {
      pending.push(i);
      continue;
    }
    if (i.type === "card" && pending.length) {
      out.push({ type: "superseded", id: `superseded-${pending[0].id}`, cards: pending });
      pending = [];
    }
    out.push(i);
  }
  if (pending.length) out.push({ type: "superseded", id: `superseded-${pending[0].id}`, cards: pending });
  return out;
}

/** 底部「正在做」细条的内容：最后一轮运行中、最后一段有一步正在跑时，是哪一行、写什么、取数进度；其余（等你确认、两步之间、运行结束）为 null */
export type LiveNow = { turnId: string; rowId: string; label: string; progress?: StepProgress };
export function liveNow(turns: readonly Turn[]): LiveNow | null {
  const last = turns.at(-1);
  if (!last?.running) return null;
  const seg = workLayout(last).segments.at(-1);
  if (!seg || seg.state !== "running" || seg.current < 0) return null;
  const row = seg.rows[seg.current];
  if (row.status !== "running") return null;
  const progress = row.steps.find((s) => s.status === "running" && s.progress)?.progress;
  return { turnId: last.id, rowId: row.id, label: rowLabel(row), ...(progress ? { progress } : {}) };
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
 * - a 只有一段：和 b 的第一段说的是同一句（字对重合度 ≥ 0.7，长短相差不到一倍），或整段几乎都被 b 包含（同下一条）；
 * - a 有好几段：整段几乎都被 b 包含（a 的字对有 ≥ 80% 出现在 b 里，b 不比 a 短太多）——卡片被退回、重发后模型把整段回答又写了一遍（真实复测 r3 q4c）
 */
export function duplicateLead(a: string, b: string): boolean {
  const x = bigrams(a);
  const nx = [...x.values()].reduce((s, v) => s + v, 0);
  const overlap = (y: Map<string, number>) => {
    let common = 0;
    for (const [k, v] of x) common += Math.min(v, y.get(k) ?? 0);
    return { common, ny: [...y.values()].reduce((s, v) => s + v, 0) };
  };
  // 整段几乎都被 b 包含：好几段的 a；或一段的 a 把 b 里分在几段的内容压成了一段（真实复测 r7 q7：卡片连发三次，
  // 中间那句「本周明显在收量：…周三…周四…周五…」把最终回答第一、二段的内容写在一段里）
  const whole = overlap(bigrams(b));
  const contained = nx >= 24 && whole.ny >= nx * 0.8 && whole.common / nx >= 0.8;
  if (a.trim().includes("\n\n")) return contained;
  if (contained) return true;
  const { common, ny } = overlap(bigrams(b.trim().split(/\n\s*\n/)[0] ?? ""));
  if (nx < 8 || ny < 8 || nx > ny * 2 || ny > nx * 2) return false;
  return (2 * common) / (nx + ny) >= 0.7;
}
