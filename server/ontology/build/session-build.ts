/**
 * 一个构建会话在搭的东西（真实模型走查 9）：
 * - 这个会话建的场景（create_scenario 记在场景草稿的 build.createdInSession）：进度、基准问题、从文件长出的类型默认写进它，不写进公共本体；
 * - 这个会话从文件长出、还没导入的类型：数据没导入时不能出带数字的口径题（先发布、导入）；
 * - 本会话算出来的数（preview_metric、compute_metric、周报核对）：选项与确认卡依据里的数字要能在里面找到。
 * 只读，按运行者本人的权限。
 */
import { type ChordContext } from "../../engine/agent-types.ts";
import { In } from "typeorm";
import type { Context } from "../../store";
import { repo } from "../../db/data-source.ts";
import { Actions, Runs } from "../../db/entities.ts";
import { splitPending, type FormSchema } from "../../../shared/schema-form.ts";
import { decisionKindOf, excludePicks, isComboOption, UNCOMPUTABLE_FIX } from "../../../shared/ontology/decisions.ts";
import type { OptionBinds } from "../../../shared/schema-form.ts";
import { listAssets } from "../../assets/repo";
import { ontologyData } from "../defs.ts";
import { sessionToolResults } from "../../engine/cards/sources.ts";
import { collectNumbers, declaredThresholds, optionNumberIssues, unbackedNumbers, type OptionFacts, type OptionNumberIssue } from "../../../shared/ontology/build/number-provenance.ts";
import { resolveOptionFormulas, type ChoiceOption, type MetricChoiceLike, type PreviewShape } from "../../../shared/ontology/build/choice-check.ts";
import { msg, translate, type Locale } from "../../../shared/i18n/index.ts";
import type { ToolContext } from "../../engine/tools.ts";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });

type Row = { id: string; name: string; layer: "core" | "scenario"; slug: string; updatedAt: number; build: Record<string, unknown> };

async function ontologies(ctx: Context): Promise<Row[]> {
  const list = await listAssets(asUser(ctx), { kinds: ["ontology"], withData: true }).catch(() => []);
  return list
    .filter((a) => a.data)
    .map((a) => {
      const d = ontologyData(a as never);
      return { id: a.id, name: a.name, layer: d.layer, slug: d.slug, updatedAt: Number(a.updatedAt), build: ((d.draft?.build as Record<string, unknown> | undefined) ?? {}) };
    });
}

/**
 * 公共本体的时区、币种已经定了（门槛 A09）：公共本体里已经有类型（用模板起步、或之前搭过）。这时再问时区、币种是重复问——
 * 起步对话框已经定了，改要去公共本体的设置；只有从零搭、公共本体还是空的时候才在第 1 步问。
 */
export async function coreSettingsSettled(ctx: Context): Promise<boolean> {
  const list = await listAssets(asUser(ctx), { kinds: ["ontology"], withData: true }).catch(() => []);
  const core = list.map((a) => (a.data ? ontologyData(a as never) : null)).find((d) => d?.layer === "core");
  return !!core && ((core.draft?.types?.length ?? 0) > 0 || (core.published?.types?.length ?? 0) > 0);
}

/** 这个会话建的场景（最近的那个）；没有时 null */
export async function sessionScenario(ctx: Context, sessionId: string): Promise<{ id: string; name: string; slug: string } | null> {
  const hit = (await ontologies(ctx)).filter((o) => o.layer === "scenario" && o.build.createdInSession === sessionId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return hit ? { id: hit.id, name: hit.name, slug: hit.slug } : null;
}

/** 这个会话从文件长出、还没导入数据的类型（标题） */
export async function sessionPendingImports(ctx: Context, sessionId: string): Promise<{ ontologyId: string; title: string }[]> {
  const out: { ontologyId: string; title: string }[] = [];
  for (const o of await ontologies(ctx)) {
    const imports = ((o.build.scratch as { imports?: unknown } | undefined)?.imports ?? []) as { title?: string; sessionId?: string; importedAt?: number }[];
    for (const x of Array.isArray(imports) ? imports : []) if (x && x.sessionId === sessionId && !x.importedAt && typeof x.title === "string") out.push({ ontologyId: o.id, title: x.title });
  }
  return out;
}

/** 数字的出处：这些工具算出来的数 */
export const NUMBER_SOURCES = ["preview_metric", "compute_metric", "propose_mapping", "read_weekly_report"];

/** 读文件的工具（行数、列的值）：第 1 步定范围的选项里写「20 场活动」这类数时，要出自这些结果（真实模型走查 12 N12） */
export const FILE_SOURCES = ["read_attachment", "list_import_files", "preview_import", "propose_type_from_data", "read_reference"];

/** 本会话算出来的数（tools 不给时用 NUMBER_SOURCES） */
export async function sessionNumbers(tc: ToolContext, context?: ChordContext, tools: string[] = NUMBER_SOURCES): Promise<number[]> {
  const out: number[] = [];
  for (const r of await sessionToolResults(tc, tools, context).catch(() => [])) collectNumbers(r.value, out);
  return out;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** 一张提问表单里某一种题（口径题 metric、范围题 scope）的选项；结构题、处理方式题等不核数字（真实模型走查 10 严重 2） */
function optionsOfKind(form: Obj, kind: "metric" | "scope"): Obj[] {
  const out: Obj[] = [];
  for (const [key, f] of Object.entries(isObj(form.properties) ? form.properties : {})) {
    if (!isObj(f)) continue;
    if (decisionKindOf(form as unknown as FormSchema, key) !== kind) continue;
    const holder = f.type === "array" && isObj(f.items) ? f.items : f;
    for (const o of Array.isArray(holder.oneOf) ? holder.oneOf : []) if (isObj(o)) out.push(o);
  }
  return out;
}

/** 选项核对要用的本会话事实：试算类、读文件类工具的数，和按调用 id 查的结果（previewRef、x-kumi-count.ref） */
async function optionFacts(tc: ToolContext, context: ChordContext | undefined, withFiles: boolean): Promise<OptionFacts> {
  const tools = [...NUMBER_SOURCES, ...FILE_SOURCES, "preview_metric"];
  const rows = await sessionToolResults(tc, tools, context).catch(() => []);
  const values: number[] = [];
  const fileValues: number[] = [];
  const results = new Map<string, { tool: string; value: unknown }>();
  for (const r of rows) {
    results.set(r.toolCallId, { tool: r.tool, value: r.value });
    if (NUMBER_SOURCES.includes(r.tool)) collectNumbers(r.value, values);
    else if (withFiles && FILE_SOURCES.includes(r.tool)) collectNumbers(r.value, fileValues);
  }
  return { values, fileValues, results, fileTools: FILE_SOURCES };
}

/** 选项核对的问题 → 给模型的话（一条一行） */
function issueLines(issues: OptionNumberIssue[]): string[] {
  // i18n-ignore：以下是给模型看的工具错误
  return issues.map((x) => {
    switch (x.kind) {
      case "unbacked":
        return `选项「${x.option}」里的 ${x.numbers.slice(0, 6).join("、")} 在本会话的结果里找不到出处`;
      case "ref_unresolved":
        return `选项「${x.option}」的 ${x.field} 写的 ${JSON.stringify(x.ref)} 不是本会话里${x.field === "x-kumi-count.ref" ? "读文件（read_attachment 等）" : " preview_metric"}的调用 id`;
      case "uncomputable_recommended":
        return `推荐项「${x.option}」引用的那次 preview_metric（${x.ref}）算不出来：${UNCOMPUTABLE_FIX}`;
      case "count_not_in_result":
        return `选项「${x.option}」声明的条数 ${x.value} 不在那次读文件的结果（${x.ref}）里：用结果里的 totalRows（或某一列不同取值的个数）`;
      case "count_not_in_text":
        return `选项「${x.option}」声明了条数 ${x.value}，说明里却没写这个数：说明里写的条数要和声明的一样`;
    }
  });
}

/**
 * 搭建模式的口径题（第 1 步定范围以外）里的数字核对（给模型的退回说明；没问题时 null）。结构题、处理方式题、范围题不核：
 * 两条规则（口径题要数字、数据没导入不能出带数字的题）只对口径题，不会互相把出路堵死。
 * - 这个会话从文件长出的类型还没导入数据：不能出带数字的口径题，先请用户发布、导入；
 * - 选项说明里的数字在本会话的试算结果里找不到、x-kumi-binds 引用的试算不存在或算不出来却被推荐：退回，写明是哪几处、怎么改。
 * 用户可调的阈值（「ROAS 低于 1.5」）声明在 x-kumi-threshold，不核（真实模型走查 12 N11，审计 #16）。
 */
export async function decisionNumberRefusal(tc: ToolContext, context: ChordContext | undefined, form: Obj): Promise<string | null> {
  const scope = await scopeNumberRefusal(tc, context, form);
  if (scope) return scope;
  if (form["x-kumi-step"] === 1) return null;
  const options = optionsOfKind(form, "metric");
  if (!options.length) return null;
  const facts = await optionFacts(tc, context, false);
  const issues = options.flatMap((o) => optionNumberIssues(o, "metric", facts));
  const pending = await sessionPendingImports(tc.ctx, tc.sessionId);
  const texts = options.map((o) => (typeof o.description === "string" ? o.description : ""));
  // i18n-ignore：以下是给模型看的工具错误
  // 有还没导入的数据：选项里的数对不上试算、或者这个会话还没试算过（数只能是心算的），就先发布、导入
  if (pending.length && (issues.some((x) => x.kind === "unbacked") || (!facts.values.length && texts.some((t) => /\d/.test(t)))))
    return [
      `「${[...new Set(pending.map((p) => p.title))].join("」「")}」的数据还没导入：现在还不能出带数字的口径题，选项里的数要等数据导入后用 preview_metric 算。`,
      "先请用户发布（发布由用户在本体页点）、再按 get_ontology 的 pendingImports 导入数据（用原来的文件，不用重新上传），然后 preview_metric 算出每个选项的数，再出这道题。",
      "不要自己读文件心算，也不要先出一道没有数字的口径题让用户凭感觉选。",
    ].join("\n");
  if (!issues.length) return null;
  return [
    "选择题里的数字只能出自 preview_metric（用户靠它们做决定，算错了会选错口径）。这张卡还不行：",
    ...issueLines(issues).map((l) => `- ${l}`),
    "改法：按每个选项的口径调一次 preview_metric（要按销售、门店拆就带 groupBy，要排除某些行就在度量里写 filter），把结果里的数原样写进选项说明（可以四舍五入，但不要自己加减），并在选项上写 \"x-kumi-binds\": { \"previewRef\": \"那次 preview_metric 的调用 id\" }；",
    "选项里用户可调的阈值（「ROAS 低于 1.5」「订单金额超过 1000」）不是算出来的数：在那个选项上声明 \"x-kumi-threshold\": { \"cmp\": \"lt\", \"value\": 1.5 }；现在算不出来的选项写明原因、不写数字，并声明 \"x-kumi-computable\": false。",
  ].join("\n");
}

/**
 * 第 1 步定范围（范围题）的选项里写的数：不要求出自试算（数据多半还没导入），但要出自读文件的结果——附件贴在消息里，
 * 模型自己数行数、心算单客成本会数错（真实模型走查 12 N12：「16 场活动」实际 20 场）。条数声明在 x-kumi-count（审计 #28）。
 */
async function scopeNumberRefusal(tc: ToolContext, context: ChordContext | undefined, form: Obj): Promise<string | null> {
  const options = optionsOfKind(form, "scope");
  const declared = options.some((o) => o["x-kumi-count"] !== undefined);
  if (!declared && !options.some((o) => typeof o.description === "string" && /\d/.test(o.description))) return null;
  const facts = await optionFacts(tc, context, true);
  const issues = options.flatMap((o) => optionNumberIssues(o, "scope", facts));
  if (!issues.length) return null;
  // i18n-ignore：给模型看的工具错误
  return [
    "定范围的选项里这些数没有出处——附件虽然贴在消息里，也不要自己数行数、自己算，数错了用户会按错的范围做决定：",
    ...issueLines(issues).map((l) => `- ${l}`),
    "改法：要写有多少行（多少场活动、多少家门店），先调 read_attachment 读那份附件，用结果里的 totalRows，并在选项上声明 \"x-kumi-count\": { \"ref\": \"那次 read_attachment 的调用 id\", \"value\": 条数 }；单客成本、转化率这类要算的数等数据导入后用 preview_metric 算，放到后面的口径题里。定范围的选项也可以不写数字。",
  ].join("\n");
}

/**
 * 确认卡依据里的预览数字（evidence.preview）核对：找不到出处的标「未核对」（评审人靠它判断），并告诉模型。
 * 返回改好的 changes 与给模型的话。
 */
/** 确认卡上预览数字后面的标注（按界面语言） */
export const UNVERIFIED_MARK = msg("（未核对）");

export async function markUnverifiedPreviews(tc: ToolContext, changes: unknown[], o: { context?: ChordContext; locale?: Locale } = {}): Promise<{ changes: unknown[]; notes: string[] }> {
  const withPreview = changes.some((c) => isObj(c) && isObj(c.evidence) && c.evidence.preview !== undefined);
  if (!withPreview) return { changes, notes: [] };
  const values = await sessionNumbers(tc, o.context);
  const mark = translate(o.locale ?? "zh", UNVERIFIED_MARK);
  const notes: string[] = [];
  const out = changes.map((c) => {
    if (!isObj(c) || !isObj(c.evidence) || c.evidence.preview === undefined) return c;
    const text = typeof c.evidence.preview === "string" ? c.evidence.preview : JSON.stringify(c.evidence.preview);
    if (text.includes(mark) || text.includes("（未核对）")) return c;
    // 这一条自己定义里写的数（分群的门槛 1000、筛选里的值）不是算出来的，不用核（走查 11 一般 4）
    const own = [...JSON.stringify(c.value ?? {}).matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    const bad = unbackedNumbers([text], [...values, ...own]);
    if (!bad.length) return c;
    // i18n-ignore：给模型看的话；预览文字是模型写的内容，标注跟着它的语言（中文）
    notes.push(`「${String(c.name ?? "")}」的预览数字 ${bad.join("、")} 在本会话的试算结果里找不到，确认卡上标了「未核对」：用 preview_metric 算出来再写进 evidence.preview`);
    return { ...c, evidence: { ...c.evidence, preview: `${text}${mark}` } };
  });
  return { changes: out, notes };
}

// ---------------------------------------------------------------- 用户选了「排除 X」

export type ExcludeChoice = { question: string; option: string; at: number };

/** 这个会话里回答过的提问（表单 + 回答 + 时间） */
async function answeredQuestions(ctx: Context, sessionId: string): Promise<{ form: Obj; values: Record<string, unknown>; at: number }[]> {
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId }, select: { id: true } });
  if (!runs.length) return [];
  const rows = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), kind: "question", status: "answered" }, select: { id: true, args: true, answer: true, updatedAt: true } });
  const out: { form: Obj; values: Record<string, unknown>; at: number }[] = [];
  for (const r of rows) {
    try {
      const form = (JSON.parse(r.args || "{}") as { form?: Obj }).form ?? {};
      if (isObj(form.properties)) out.push({ form, values: splitPending(JSON.parse(r.answer || "{}")).values, at: Number(r.updatedAt) });
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * 这个会话里用户在搭建模式的选择题里选了「排除 X」的（真实模型走查 9 严重 2：用户选「不算进效果统计」，模型却写成录入时提醒的验证规则，
 * 度量没加 filter，决定没生效）。按选项声明的角色认（x-kumi-option-role: "exclude"，审计 #63：不按选项文字认）。按回答时间先后。
 */
export async function sessionExcludeChoices(ctx: Context, sessionId: string): Promise<ExcludeChoice[]> {
  const out: ExcludeChoice[] = [];
  for (const q of await answeredQuestions(ctx, sessionId)) for (const x of excludePicks(q.form, q.values)) out.push({ ...x, at: q.at });
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- 用户在口径题里选了哪一项

export type MetricChoice = MetricChoiceLike & { at: number };

/** 本会话 preview_metric 的调用 id、算法（结果里的 formula）和算出来的数 */
export async function sessionPreviewShapes(ctx: Context, sessionId: string): Promise<PreviewShape[]> {
  const results = await sessionToolResults({ ctx, sessionId } as ToolContext, ["preview_metric"]).catch(() => []);
  return results.flatMap((r) => {
    const v = r.value as { formula?: unknown } | null;
    return v && typeof v.formula === "string" ? [{ id: r.toolCallId, formula: v.formula, numbers: collectNumbers(v) }] : [];
  });
}

/**
 * 这个会话里用户在搭建模式的口径题（x-kumi-kind: metric）里选的项（真实模型走查 10 严重 3：
 * 用户选了「按会员人数算」，保存的指标仍按笔数，理由栏写「用户选的口径：订单金额 ÷ 流水笔数」）。同一题答过多次只留最后一次。
 * 每个选项带上它对应的算法（x-kumi-binds，或算出了它的数的那次试算，resolveOptionFormulas），保存时按算法比。
 */
export async function sessionMetricChoices(ctx: Context, sessionId: string): Promise<MetricChoice[]> {
  const byQuestion = new Map<string, MetricChoice>();
  for (const { form, values, at } of await answeredQuestions(ctx, sessionId)) {
    for (const [key, f] of Object.entries(form.properties as Obj)) {
      if (!isObj(f) || f.type === "array" || !Array.isArray(f.oneOf)) continue;
      if (decisionKindOf(form as unknown as FormSchema, key) !== "metric") continue;
      const opts: ChoiceOption[] = (f.oneOf as unknown[]).filter(isObj).map((o) => ({
        const: String(o.const),
        title: String(o.title ?? o.const),
        description: typeof o.description === "string" ? o.description : "",
        ...(isObj(o["x-kumi-binds"]) ? { binds: o["x-kumi-binds"] as OptionBinds } : {}),
        thresholds: declaredThresholds(o),
        // 组合 / 兜底选项（两个都要……）、算不出来的：没有一个算法可比
        ...(isComboOption(o as never) || o["x-kumi-computable"] === false ? { formulas: [] as string[] } : {}),
      }));
      const picked = opts.find((o) => o.const === values[key]);
      if (!picked) continue;
      const question = String(f.title ?? key);
      const prev = byQuestion.get(question);
      if (!prev || prev.at <= at) byQuestion.set(question, { question, picked, others: opts.filter((o) => o !== picked), at });
    }
  }
  const out = [...byQuestion.values()].sort((a, b) => a.at - b.at);
  if (out.length) {
    const previews = await sessionPreviewShapes(ctx, sessionId);
    for (const c of out)
      for (const o of [c.picked, ...c.others]) {
        if (o.formulas) {
          delete o.binds;
          continue;
        }
        o.formulas = resolveOptionFormulas(o, previews);
      }
  }
  return out;
}
