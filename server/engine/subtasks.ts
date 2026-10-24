// 临时子 Agent：run_subtasks 工具（设计 docs/superpowers/specs/2026-10-15-temp-subagents-design.md）。
//
// Kumi 一次给出 2–N 件相互独立的子任务（每件：短标题、写全的目标、要用的工具、要交回的结构），系统为每件建一个临时子 conversation
// 并行去做（server/engine/durable/subtasks-run.ts：任务拥有、重跑安全、取消自下而上、按子任务计量），全部回来后把结构化结果交回 Kumi 汇总。
// 子任务不在资产库出现、用完即结束；只给 Kumi 自己回答的顶层运行（不给子任务、被 @ 的 Agent、普通 Agent、本体评估）。
//
// 这里是：工具定义、计划校验（planSubtasks，纯函数）、子任务的指令（subtaskPrompt）、给模型的结果（subtaskResultFor）。
import { Type, type Static } from "typebox";
import type { ChordContext, KumiTool } from "./agent-types.ts";
import type { ToolContext } from "./tools.ts";
import type { OntologyToolKit } from "../ontology/tools.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { fail } from "../store.ts";
import { toolJson } from "../../shared/tool-json.ts";
import { SUBTASK_PARALLEL, SUBTASK_TOOL, subtaskIntent, subtaskLimits, subtaskTitles, subtaskToolAllowed, type SubtaskDetails, type SubtaskInfo } from "../../shared/subtasks.ts";

export const SUBTASK_LABEL = "同时做几件事";

const taskParams = Type.Object({
  title: Type.String({ minLength: 1, maxLength: 40, description: "给人看的短标题（工作卡片上的一行，业务话），例如「Meta 上周表现」「会员模块起草」「Shopify 取样」" }),
  goal: Type.String({
    minLength: 1,
    maxLength: 4000,
    description: "写全的目标：要做什么、时间范围（写成具体日期）、口径、用哪个本体 / 数据来源。子任务看不到这次对话和用户，要用到的信息都写进来",
  }),
  tools: Type.Array(Type.String({ minLength: 1 }), {
    minItems: 1,
    maxItems: 40,
    description: "它要用的工具名，只从你现在能用的工具里选、只给需要的（例如 describe_ontology、compute_metric、sample_source）。提问、出卡片、保存、发布、进入或结束搭建、再拆子任务不能给",
  }),
  output: Type.Optional(Type.String({ maxLength: 1000, description: "要它交回什么结构，例如「结论一句 + 花费、ROAS、转化（带口径）+ 最大的一个问题」「对象类型与指标草稿（名字、显示名、口径），不保存」" })),
});
export const subtaskParams = Type.Object({ tasks: Type.Array(taskParams, { minItems: 2, maxItems: 12 }) });
export type SubtaskSpec = Static<typeof taskParams>;

/** 一件子任务的计划：去重后的标题、给它的工具、声明了但不给的工具 */
export type SubtaskPlan = { index: number; title: string; goal: string; output: string; tools: string[]; denied: string[] };

/**
 * 计划校验（纯函数）：件数在 2–maxTasks；每件的标题去重（「Meta」「Meta」→「Meta」「Meta 2」）；工具 = 声明的 ∩ Kumi 这次可用的 − 子任务不给的。
 * 一件都拿不到工具时拒绝（让 Kumi 改计划或自己做）。返回计划，或给模型的一句原因。
 */
export function planSubtasks(tasks: readonly SubtaskSpec[], available: ReadonlySet<string>, maxTasks: number): SubtaskPlan[] | string {
  if (!Array.isArray(tasks) || tasks.length < 2) return "至少要两件相互独立的子任务；只有一件就自己直接做。";
  if (tasks.length > maxTasks) return `一次最多 ${maxTasks} 件子任务：把相近的合并，或分两批。`;
  const titles = subtaskTitles(tasks.map((t) => t.title));
  const out: SubtaskPlan[] = [];
  for (const [i, t] of tasks.entries()) {
    const title = titles[i];
    const want: string[] = [...new Set(((t.tools ?? []) as unknown[]).map((x) => String(x).trim()).filter(Boolean))];
    const tools = want.filter((x) => available.has(x) && subtaskToolAllowed(x));
    const denied = want.filter((x) => !tools.includes(x));
    if (!tools.length)
      return `子任务「${title}」声明的工具这次都不能给它（${denied.join("、") || "没有声明"}）：只能从你现在能用的读取、分析类工具里选；提问、出卡片、保存、发布、搭建由你自己做。`;
    out.push({ index: i, title, goal: String(t.goal ?? "").trim(), output: String(t.output ?? "").trim(), tools, denied });
  }
  if (out.some((p) => !p.goal)) return "每件子任务都要写清目标（goal）。";
  return out;
}

/** 子任务的指令（子 conversation 的 agent-instructions 一节；目标本身作为第一条用户消息交给它） */
export function subtaskPrompt(p: Pick<SubtaskPlan, "title" | "output">, o: { total: number }): string {
  // i18n-ignore：给模型看的指令（回复语言由 language-reminder 按目标的语言提醒）
  return [
    `你是 Kumi 临时派出的子任务助手，负责「${p.title}」这一件事（同时一共 ${o.total} 件，其他几件由别的助手做）。做完把结果交回 Kumi，Kumi 会把几件的结果汇总后回答用户。`,
    "",
    "- 只做交给你的这一件，不做别的子任务的事；你看不到用户和 Kumi 的对话，需要的信息都在交给你的目标里。",
    "- 不能向用户提问、不能出卡片、不能保存或发布；缺信息就按最合理的假设做并写明假设，做不了就直说缺什么、卡在哪一步。",
    "- 数字只能来自工具结果（compute_metric、query_objects、取样等），不要自己加减乘除或估算；每个数字紧跟指标名和口径（「ROAS（平台口径）2.26」），写明时间范围。",
    "- 写操作（改预算、暂停广告、发消息）照常直接调用对应工具，系统会请用户确认；被拒绝就不要用同样的参数再试，在结果里写明被拒绝。",
    "- 要快：互不依赖的几次取数（几个指标、几个时间段）放在同一次回复里一起调用，不要一次只调一个；只做目标里写的那些，不自己扩大范围（目标没要求就不逐个活动、逐个商品往下挖），够回答就停。",
    "- 工具之间不写过程话。最后一次回复就是交回给 Kumi 的结果：不寒暄、不复述目标，按下面的结构写，越短越好。",
    "",
    `交回的结构：${p.output || "第一句是结论；然后列要点（每个数字带指标名、口径、时间范围）；最后一行写没做成或拿不准的地方（没有就不写）。"}`,
  ].join("\n");
}

/** 子任务算出的一个指标（compute_metric 的结果压缩成卡片能 $ref 的样子） */
export type SubtaskNumber = { metric: string; period?: unknown; groupBy?: unknown; filters?: unknown; rows?: { group?: unknown; value?: unknown; previous?: unknown }[]; total?: { value?: unknown; previous?: unknown } };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const blockText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("\n") : "");

/**
 * 子 conversation 里 compute_metric 成功的结果（按先后，最多 limit 个；每个最多 20 行）：交回给 Kumi，卡片用 $ref 引用这次 run_subtasks 的结果，
 * 不用为了出卡片再算一遍。认不出 JSON 的结果跳过。
 */
export function metricNumbersOf(messages: readonly { role?: string; toolName?: string; isError?: boolean; content?: unknown }[], limit = 12): SubtaskNumber[] {
  const out: SubtaskNumber[] = [];
  for (const m of messages) {
    if (out.length >= limit) break;
    if (m.role !== "toolResult" || m.toolName !== "compute_metric" || m.isError) continue;
    const text = blockText(m.content);
    const at = text.indexOf("{");
    if (at < 0) continue;
    let r: unknown;
    try {
      r = JSON.parse(text.slice(at, text.lastIndexOf("}") + 1));
    } catch {
      continue;
    }
    if (!isObj(r) || !isObj(r.metric)) continue;
    const pick = (x: unknown) => (isObj(x) ? { ...(x.group !== undefined ? { group: x.group } : {}), ...(x.value !== undefined ? { value: x.value } : {}), ...(x.previous !== undefined ? { previous: x.previous } : {}) } : {});
    out.push({
      metric: String(r.metric.title ?? r.metric.name ?? ""),
      ...(r.period !== undefined ? { period: r.period } : {}),
      ...(r.groupBy !== undefined ? { groupBy: r.groupBy } : {}),
      ...(r.filters !== undefined ? { filters: r.filters } : {}),
      ...(Array.isArray(r.rows) ? { rows: r.rows.slice(0, 20).map(pick) } : {}),
      ...(isObj(r.total) ? { total: pick(r.total) } : {}),
    });
  }
  return out;
}

/** 给模型的结果：每件的状态与交回的内容（没做成的写原因）、算出的指标数，加一句怎么汇总 */
export function subtaskResultFor(details: SubtaskDetails, answers: ReadonlyMap<number, string>, numbers: ReadonlyMap<number, SubtaskNumber[]> = new Map()): string {
  const n = details.subtasks.length;
  const done = details.subtasks.filter((x) => x.status === "completed").length;
  const items = details.subtasks.map((x: SubtaskInfo) => ({
    title: x.title,
    status: x.status,
    ...(x.status === "completed" ? { result: cut(answers.get(x.index) ?? "", 12_000) } : { reason: x.error ?? "" }),
    ...(numbers.get(x.index)?.length ? { numbers: numbers.get(x.index) } : {}),
  }));
  // i18n-ignore：给模型看的工具结果
  const note =
    done === n
      ? "全部做完。把几件的结果汇总成一个回答给用户：第一句是总结论，再按件写要点；数字照各件结果原样引用，不要重新加减，也不要为了出卡片再算一遍——卡片里的数用 $ref 引用这次结果里 subtasks[序号].numbers 的值（sources 写这次结果的 [step:…] id）。要保存、发布、确认的由你来做。"
      : done === 0
        ? "一件都没有做成：按原因判断——能自己做的就自己按顺序做，做不了的如实告诉用户缺什么。"
        : `${n} 件里做完 ${done} 件：先用做完的汇总回答；没做成的如实说明原因，能自己补做的就自己补，不要编没拿到的数。`;
  return toolJson({ summary: `${done}/${n}`, parallel: details.parallel, ...(details.degraded ? { degraded: details.degraded } : {}), subtasks: items, next: note });
}

const cut = (s: string, max: number) => (s.length > max ? s.slice(0, max) + " …" : s);

/** 并行子任务数（「Kumi 助手 → 权限与执行 → 运行上限」）：1 = 不给这个工具 */
async function parallelSetting(workspaceId: string): Promise<number> {
  const { kumiPermissions } = await import("./kumi.ts");
  return (await kumiPermissions(workspaceId)).limits.parallelSubtasks ?? SUBTASK_PARALLEL.default;
}

/** 这句话按固定说法就是几件相互独立的事（subtaskIntent）：首轮工具满了时也不让位（server/engine/tools.ts compileTools） */
export const SUBTASK_PINNED = Symbol("subtask_pinned");

/** 编译 run_subtasks：只给 Kumi 自己回答的顶层运行，且设置里允许并行（≥ 2） */
export async function compileSubtaskTools(tc: ToolContext, kit: OntologyToolKit): Promise<KumiTool<ToolContext>[]> {
  if (tc.ontologyEval || tc.depth > 0 || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg)) return [];
  if ((await parallelSetting(tc.ctx.workspaceId).catch(() => SUBTASK_PARALLEL.default)) < 2) return [];
  const limits = subtaskLimits(process.env);
  tc.labels.set(SUBTASK_TOOL, SUBTASK_LABEL);
  // 本身不需要确认（子任务里的写操作各自出确认卡）；重跑按任务拥有的子会话与 requestId 找回同一批，不会再派一次
  tc.approvalPolicy.set(SUBTASK_TOOL, () => false);
  kit.markIdempotent(tc, SUBTASK_TOOL, false);
  const tool: KumiTool<ToolContext> & { durableReplay?: "safe" | "unsafe" } = {
    name: SUBTASK_TOOL,
    label: SUBTASK_LABEL,
    // i18n-ignore：给模型看的工具说明
    description:
      "把一件事拆成 2–" +
      limits.maxTasks +
      " 件相互独立的子任务同时做（每件交给一个临时助手），全部做完后把每件的结果交回给你汇总。" +
      "只在这几件互不依赖、而且每件都要多次调用工具时用：例如 Meta / Google / Shopify 分别分析上周表现再出总复盘、几个数据来源分别取样与核对、几个业务模块分别起草对象与指标、发布前几组基准问题分别试算。" +
      "简单问题不用（一次 compute_metric 按维度分组就能答的「各渠道花费分别是多少」、只有一件事、后一件要用前一件的结果）；每件只要一两次取数时，在同一轮里一起调用几个工具比拆子任务快。" +
      "标题显示在工作卡片上：用业务话写，不写工具名、字段名、内部编号。" +
      "每件写一个短标题、写全的目标（子任务看不到这次对话：时间范围写成具体日期、口径、用哪个本体或来源、要算哪几个指标——子任务只做目标里写的）、它要的工具（只从你现在能用的里选）、要交回的结构。" +
      "派之前不用替子任务先查定义或取数，它们自己会查；需要的定义你已经知道就直接写进目标。" +
      "子任务不能提问、出卡片、保存、发布、进入或结束搭建；这些在汇总后由你来做。子任务里的写操作照常出确认卡。",
    parameters: subtaskParams,
    executionMode: "sequential",
    durableReplay: "safe",
    async execute(toolCallId: string, params: Static<typeof subtaskParams>, _u: unknown, t: ToolContext, _inv: unknown, context: ChordContext) {
      await kit.check(t, context);
      if (t.depth > 0) fail(409, "子任务里不能再拆子任务");
      // 标题显示在工作卡片上（转发的确认卡名字也前缀标题）：露了实现细节就退回改写（text-guard，与 show_card / ask_user 同一口径）。
      // 目标不核对：它是给子任务的指令，常要带集成编号、工具名才做得了（「sample_source：integration=…」）；界面上按纯文字显示
      const { refuseLeaks } = await import("./text-guard.ts");
      refuseLeaks(t, SUBTASK_TOOL, "子任务的标题", params.tasks.map((x) => ({ text: x.title })));
      const { runSubtasks } = await import("./durable/subtasks-run.ts");
      const out = await runSubtasks({ toolCallId, toolContext: t, tasks: params.tasks, parallel: await parallelSetting(t.ctx.workspaceId), limits });
      // 计划不合规（件数、工具）：不派，原因交给模型改好再调或自己做
      if (typeof out === "string") return { content: [{ type: "text" as const, text: out }], isError: true };
      return { content: [{ type: "text" as const, text: out.text }], details: out.details as never };
    },
  } as unknown as KumiTool<ToolContext> & { durableReplay?: "safe" | "unsafe" };
  if (subtaskIntent(String(tc.userText ?? ""))) (tool as unknown as Record<symbol, boolean>)[SUBTASK_PINNED] = true;
  return [tool];
}

export type { ChordContext };
