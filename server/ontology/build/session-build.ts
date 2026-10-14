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
import { decisionKindOf } from "../../../shared/ontology/decisions.ts";
import { listAssets } from "../../assets/repo";
import { ontologyData } from "../defs.ts";
import { sessionToolResults } from "../../engine/cards/sources.ts";
import { collectNumbers, stripThresholds, unbackedCounts, unbackedNumbers } from "../../../shared/ontology/build/number-provenance.ts";
import { backedFormulas, type PreviewShape } from "../../../shared/ontology/build/choice-check.ts";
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

/** 一张提问表单里某一种题（口径题 metric、范围题 scope）的选项说明文字；结构题、处理方式题、认不出种类的不核数字（真实模型走查 10 严重 2） */
function optionTexts(form: Obj, kind: "metric" | "scope"): string[] {
  const out: string[] = [];
  for (const [key, f] of Object.entries(isObj(form.properties) ? form.properties : {})) {
    if (!isObj(f)) continue;
    if (decisionKindOf(form as unknown as FormSchema, key) !== kind) continue;
    const holder = f.type === "array" && isObj(f.items) ? f.items : f;
    for (const o of Array.isArray(holder.oneOf) ? holder.oneOf : []) if (isObj(o) && typeof o.description === "string") out.push(o.description);
  }
  return out;
}

/**
 * 搭建模式的口径题（第 1 步定范围以外）里的数字核对（给模型的退回说明；没问题时 null）。结构题、处理方式题、范围题不核：
 * 两条规则（口径题要数字、数据没导入不能出带数字的题）只对口径题，不会互相把出路堵死。
 * - 这个会话从文件长出的类型还没导入数据：不能出带数字的口径题，先请用户发布、导入；
 * - 选项说明里的数字在本会话的试算结果里找不到：退回，写明是哪几个数、怎么改。
 */
export async function decisionNumberRefusal(tc: ToolContext, context: ChordContext | undefined, form: Obj): Promise<string | null> {
  const scope = await scopeNumberRefusal(tc, context, form);
  if (scope) return scope;
  if (form["x-kumi-step"] === 1) return null;
  // 用户可调的阈值（「低于 1.5 的活动」）是参数、不是试算结果，不核（真实模型走查 12 N11）
  const texts = optionTexts(form, "metric").map(stripThresholds);
  const values = await sessionNumbers(tc, context);
  const bad = unbackedNumbers(texts, values);
  const pending = await sessionPendingImports(tc.ctx, tc.sessionId);
  // i18n-ignore：以下是给模型看的工具错误
  // 有还没导入的数据：选项里的数对不上试算、或者这个会话还没试算过（数只能是心算的），就先发布、导入
  if (pending.length && (bad.length || (!values.length && texts.some((t) => /\d/.test(t)))))
    return [
      `「${[...new Set(pending.map((p) => p.title))].join("」「")}」的数据还没导入：现在还不能出带数字的口径题，选项里的数要等数据导入后用 preview_metric 算。`,
      "先请用户发布（发布由用户在本体页点）、再按 get_ontology 的 pendingImports 导入数据（用原来的文件，不用重新上传），然后 preview_metric 算出每个选项的数，再出这道题。",
      "不要自己读文件心算，也不要先出一道没有数字的口径题让用户凭感觉选。",
    ].join("\n");
  if (!bad.length) return null;
  return [
    `选项里这些数字在本会话的试算结果里找不到：${bad.slice(0, 10).join("、")}。选择题里的数字只能出自 preview_metric（用户靠它们做决定，算错了会选错口径）。`,
    "改法：按每个选项的口径调一次 preview_metric（要按销售、门店拆就带 groupBy，要排除某些行就在度量里写 filter），把结果里的数原样写进选项说明（可以四舍五入，但不要自己加减）；",
    "现在算不出来的选项就写明原因、不写数字。",
  ].join("\n");
}

/**
 * 第 1 步定范围（范围题）的选项里写的数：不要求出自试算（数据多半还没导入），但要出自读文件的结果——附件贴在消息里，
 * 模型自己数行数、心算单客成本会数错（真实模型走查 12 N12：「16 场活动」实际 20 场）。条数（「20 场」「8 家」）也核。
 */
async function scopeNumberRefusal(tc: ToolContext, context: ChordContext | undefined, form: Obj): Promise<string | null> {
  const texts = optionTexts(form, "scope").map(stripThresholds);
  if (!texts.some((t) => /\d/.test(t))) return null;
  const values = await sessionNumbers(tc, context, [...NUMBER_SOURCES, ...FILE_SOURCES]);
  const bad = [...unbackedCounts(texts, values), ...unbackedNumbers(texts, values)];
  if (!bad.length) return null;
  // i18n-ignore：给模型看的工具错误
  return [
    `定范围的选项里这些数没有出处：${[...new Set(bad)].slice(0, 10).join("、")}。附件虽然贴在消息里，也不要自己数行数、自己算——数错了用户会按错的范围做决定。`,
    "改法：要写有多少行（多少场活动、多少家门店），先调 read_attachment 读那份附件，用结果里的 totalRows；单客成本、转化率这类要算的数等数据导入后用 preview_metric 算，放到后面的口径题里。定范围的选项也可以不写数字。",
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

/** 选项像「排除 / 不算进统计」（不含「不排除」「都算」） */
// i18n-ignore：用来匹配的词表，不是界面文案
const EXCLUDE = /(排除|剔除|去掉|不算进|不计入|不算在|不纳入|除外|exclude|leave out|除く|除外)/i;
// i18n-ignore：用来匹配的词表
const NOT_EXCLUDE = /(不排除|不剔除|不去掉|都算|全部算|都计入|include (them|all)|含める)/i;
export const isExcludeChoice = (text: string): boolean => EXCLUDE.test(text) && !NOT_EXCLUDE.test(text);

export type ExcludeChoice = { question: string; option: string; at: number };

/**
 * 这个会话里用户在搭建模式的选择题里选了「排除 X」的（真实模型走查 9 严重 2：用户选「不算进效果统计」，模型却写成录入时提醒的验证规则，
 * 度量没加 filter，决定没生效）。按回答时间先后。
 */
export async function sessionExcludeChoices(ctx: Context, sessionId: string): Promise<ExcludeChoice[]> {
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId }, select: { id: true } });
  if (!runs.length) return [];
  const rows = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), kind: "question", status: "answered" }, select: { id: true, args: true, answer: true, updatedAt: true } });
  const out: ExcludeChoice[] = [];
  for (const r of rows) {
    let q: { form?: { properties?: Record<string, Record<string, unknown>> } };
    let values: Record<string, unknown>;
    try {
      q = JSON.parse(r.args || "{}");
      values = splitPending(JSON.parse(r.answer || "{}")).values;
    } catch {
      continue;
    }
    for (const [key, f] of Object.entries(q.form?.properties ?? {})) {
      const holder = (f.type === "array" && f.items && typeof f.items === "object" ? f.items : f) as { oneOf?: { const: string; title?: string; description?: string }[] };
      const picked = ([] as unknown[]).concat(values[key] ?? []);
      for (const o of holder.oneOf ?? [])
        if (picked.includes(o.const) && isExcludeChoice(`${o.title ?? ""} ${o.const}`)) out.push({ question: String(f.title ?? key), option: String(o.title ?? o.const), at: Number(r.updatedAt) });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- 用户在口径题里选了哪一项

export type MetricChoice = {
  question: string;
  picked: { const: string; title: string; description: string };
  others: { const: string; title: string; description: string }[];
  at: number;
  /** 本会话里算出了所选那一项数字的 preview_metric 的算法（保存时算法一样就是一致的，真实模型走查 12 N1） */
  backedFormulas: string[];
};

/** 本会话 preview_metric 的算法（结果里的 formula）和算出来的数 */
export async function sessionPreviewShapes(ctx: Context, sessionId: string): Promise<PreviewShape[]> {
  const results = await sessionToolResults({ ctx, sessionId } as ToolContext, ["preview_metric"]).catch(() => []);
  return results.flatMap((r) => {
    const v = r.value as { formula?: unknown } | null;
    return v && typeof v.formula === "string" ? [{ formula: v.formula, numbers: collectNumbers(v) }] : [];
  });
}

/**
 * 这个会话里用户在搭建模式的口径题（x-kumi-kind: metric，或按题目内容认出的）里选的项（真实模型走查 10 严重 3：
 * 用户选了「按会员人数算」，保存的指标仍按笔数，理由栏写「用户选的口径：订单金额 ÷ 流水笔数」）。同一题答过多次只留最后一次。
 */
export async function sessionMetricChoices(ctx: Context, sessionId: string): Promise<MetricChoice[]> {
  const runs = await repo(Runs).find({ where: { workspaceId: ctx.workspaceId, sessionId }, select: { id: true } });
  if (!runs.length) return [];
  const rows = await repo(Actions).find({ where: { workspaceId: ctx.workspaceId, runId: In(runs.map((r) => r.id)), kind: "question", status: "answered" }, select: { id: true, args: true, answer: true, updatedAt: true } });
  const byQuestion = new Map<string, MetricChoice>();
  for (const r of rows) {
    let form: Obj;
    let values: Record<string, unknown>;
    try {
      form = (JSON.parse(r.args || "{}") as { form?: Obj }).form ?? {};
      values = splitPending(JSON.parse(r.answer || "{}")).values;
    } catch {
      continue;
    }
    if (!isObj(form.properties)) continue;
    for (const [key, f] of Object.entries(form.properties)) {
      if (!isObj(f) || f.type === "array" || !Array.isArray(f.oneOf)) continue;
      if (decisionKindOf(form as unknown as FormSchema, key) !== "metric") continue;
      const opts = (f.oneOf as unknown[]).filter(isObj).map((o) => ({ const: String(o.const), title: String(o.title ?? o.const), description: typeof o.description === "string" ? o.description : "" }));
      const picked = opts.find((o) => o.const === values[key]);
      if (!picked) continue;
      const question = String(f.title ?? key);
      const at = Number(r.updatedAt);
      const prev = byQuestion.get(question);
      if (!prev || prev.at <= at) byQuestion.set(question, { question, picked, others: opts.filter((o) => o !== picked), at, backedFormulas: [] });
    }
  }
  const out = [...byQuestion.values()].sort((a, b) => a.at - b.at);
  if (out.length) {
    const previews = await sessionPreviewShapes(ctx, sessionId);
    for (const c of out) c.backedFormulas = backedFormulas(c.picked, previews);
  }
  return out;
}
