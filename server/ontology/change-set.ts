/**
 * 变更集写入（计划 M2-5，设计 §3.3 / §3.8）：save_ontology（本体搭建（Kumi））与 propose_ontology_changes（绑定了本体的 Agent）共用。
 *
 * planChangeSet：在不写库的前提下算出这批变更会怎样——形状、能不能套到草稿上、缺不缺业务说明（本体也要给人看，缺了直接拒绝）、
 *   场景里夹带的公共本体变更拆出来（运行者要能编辑公共本体）、每条的分类（自动应用 / 必须评审 / 需要所有者同意）、前后对比与依据。
 *   不能保存时 refusal 写清原因与改法（给模型看的中文）。确认卡与执行用同一个函数。
 * saveChangeSet：写进草稿（场景部分、拆出的公共本体部分、设置），记下「Agent 提出的」（草稿 build.proposed，发布检查据此要求必须评审的条目通过），
 *   只新增的（本体已发布、自动应用开着）随即自动应用成一个新版本（auto-apply.ts）。返回结果卡（本体变更清单）的数据。
 */
import { ApiError, audit, type Context } from "../store";
import { interpolate, translate, type Locale } from "../../shared/i18n/index.ts";
import { changeOpSchema, measureSchema, metricDefSchema } from "../../shared/ontology/schema.ts";
import { applyChanges, ChangeApplyError, diffDefs, normalizeChange, parseOwner, splitCoreChanges } from "../../shared/ontology/diff.ts";
import { scopedLint } from "../../shared/ontology/lint.ts";
import { lintExpr } from "../../shared/ontology/expr.ts";
import { validateDef, type ExprCheck } from "../../shared/ontology/validate.ts";
import { type StructureProblem, completeChange, valueShapeProblem, valueTypeProblems, dimensionAccepted, dimensionsFor, entityDimensions, newStructureProblems, proposedTypesOf, shapeProblems, splitUsesLists, structureRefusalText, tidyChangeArg, withoutDuplicates, extensionShapeProblems } from "../../shared/ontology/structure-check.ts";
import {
  changeCounts,
  changeItem,
  groupItems,
  missingDescriptions,
  missingDescriptionsText,
  settingChangeWithBefore,
  touchedOpenChanges,
  withProposals,
  type ChangeItem,
  type OntologyChangesData,
  type Proposal,
} from "../../shared/ontology/changes.ts";
import { CHANGE_KINDS, emptyDef, isMetricReuse, type ChangeOp, type ConstraintDef, type MetricDef, type ObjectTypeDef, type OntologyDef } from "../../shared/ontology/types.ts";
import { coreMetricsInScope, coreTwinOf } from "../../shared/ontology/scope.ts";
import { coreEntryOf, mergeCoreEntries, mergeFields, type CoreMergeConflict } from "../../shared/ontology/core-merge.ts";
import { metricRefsIn, metricTitleRefs, missingCoreUses } from "../../shared/ontology/scenario-autofix.ts";
import { parseName, type NameScope } from "../../shared/ontology/names.ts";
import { unbackedExclusionClaim } from "../../shared/ontology/constraint-claims.ts";
import { canonicalizeChanges } from "../../shared/ontology/change-names.ts";
import { withCoreTitles } from "../../shared/ontology/core-titles.ts";
import { coreSettings, getOntology, listOntologies, ontologyData, saveDraft } from "./defs.ts";
import { consentCoverage } from "./consents.ts";
import { writeBuildMeta } from "./builder-tools.ts";
import { sessionExcludeChoices, sessionMetricChoices } from "./build/session-build.ts";
import { choiceMismatchText, choiceMismatches, periodRenameText, scratchPeriodsOf } from "../../shared/ontology/build/choice-check.ts";
import { hardcodedUnmatchedRefusal } from "./build/unmatched-filter.ts";
import { segmentPeriodRefusal } from "./build/segment-period.ts";
import { autoNames } from "./build/auto-names.ts";
import { autoApply } from "./auto-apply.ts";
import { askedBefore, clearAsked, describeHints, fillDescriptions, missingDescriptionsRefusal, noteAsked } from "./describe-fill.ts";
import { withPackSetting } from "./packs/index.ts";
import { resolveOwnerUsers } from "./owners.ts";
import type { LoadedAsset } from "../assets/repo";

export type ChangeSetArgs = { target?: string; changes: unknown[]; summary?: string; skip?: number[]; noAutoDimensions?: number[] };

type Side = { a: LoadedAsset; before: OntologyDef; after: OntologyDef; changes: ChangeOp[]; args: number[] };

export type ChangeSetPlan =
  /** unchanged：提交的内容和草稿（或公共本体）现在一样，没有要保存的——不是写错了，save_ontology 不当成错误（fix/build-from-pack） */
  | { ok: false; refusal: string; unchanged?: true }
  | {
      ok: true;
      target: Side & { settings: ChangeOp[]; settingArgs: number[] };
      core: Side | null;
      data: OntologyChangesData;
      /** lint 的 error（草稿可以暂时不合法，发布时拦；告诉模型） */
      lintErrors: string[];
      /** 提交的第 i 条补全后的样子（completeChange；保存时用它，不再重新解析原始参数） */
      byArg: Map<number, ChangeOp>;
      /** 自动补上的（给模型的话） */
      filled: string[];
      /** 自动补上、而且之后引用要照着写的（补进 uses 的类型、换成名字的指标、去掉的维度……）：保存成功的结果里告诉模型 */
      notes: string[];
      /** 场景保存时没随场景保存的公共本体条目（稳定性 S3） */
      heldCore?: HeldCore;
      /** 场景里提交、但属于公共本体来源的设置（数据包的广告账户等，演示主线缺陷 4）：写进公共本体的设置 */
      coreSettings?: { a: LoadedAsset; settings: ChangeOp[]; args: number[] };
    };

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (m: string, p?: Record<string, unknown>) => interpolate(m, p as never);

/** 提交的第 i 条 → 规范化的变更（补 id 与 group）；先整理能确定的写法（tidyChangeArg），形状仍不对返回每一处的原因 */
function parseArg(raw0: unknown, i: number, filled: string[] = []): ChangeOp | string {
  const tidy = tidyChangeArg(raw0, i);
  filled.push(...tidy.filled);
  const raw = tidy.value;
  const r = changeOpSchema.safeParse(raw);
  if (!r.success) {
    // 一条里的每一处都列出来（路径、要什么、现在是什么），不再只报第一处（稳定性 S2）
    const at = (path: (string | number)[]) => `changes[${i}]${path.map((x) => (typeof x === "number" ? `[${x}]` : `.${x}`)).join("")}`;
    const shown = (path: (string | number)[]) => {
      let cur: unknown = raw;
      for (const k of path) cur = cur && typeof cur === "object" ? (cur as Record<string | number, unknown>)[k] : undefined;
      return cur === undefined ? "没写" : JSON.stringify(cur).slice(0, 60);
    };
    const want: Record<string, string> = { op: "\"add\" / \"update\" / \"remove\"", kind: CHANGE_KINDS.join(" / "), name: "条目名（非空字符串）" };
    return r.error.issues.map((x) => `第 ${i + 1} 条（${at(x.path)}）：要求 ${want[String(x.path[0])] ?? x.message}，现在是 ${shown(x.path)}`).join("\n");
  }
  // id、group 一律由服务端按 kind / type / name / op 重算：调用方照搬上一步的条目时带着也行，但不能靠它改分组绕过评审
  const { id: _id, group: _group, ...rest } = r.data as ChangeOp;
  return normalizeChange(rest);
}

/** diff 出来的一条（保存后的实际变化）对应提交的哪一条：同 id → 同 kind/type/name → 说明 / 同义词挂在提交的那个条目上 */
function argOf(c: ChangeOp, submitted: { c: ChangeOp; i: number }[]): number | undefined {
  const same = submitted.find((x) => x.c.id === c.id) ?? submitted.find((x) => x.c.kind === c.kind && (x.c.type ?? "") === (c.type ?? "") && x.c.name === c.name);
  if (same) return same.i;
  if (c.kind === "description" || c.kind === "synonym") {
    const o = parseOwner(c.name);
    if (!o || o.kind === "def") return undefined;
    const hit = submitted.find((x) =>
      o.kind === "type" ? x.c.kind === "type" && x.c.name === o.type : o.kind === "property" ? (x.c.kind === "property" || x.c.kind === "type") && (x.c.kind === "type" ? x.c.name === o.type : x.c.type === o.type && x.c.name === o.property) : x.c.kind === "metric" && x.c.name === o.metric,
    );
    return hit?.i;
  }
  if (c.kind === "property" || c.kind === "source") return submitted.find((x) => x.c.kind === "type" && x.c.name === c.type)?.i;
  return undefined;
}

/** 确认卡上能改的文字：名称、业务说明（提交里是字符串的才给改） */
function editOf(c: ChangeOp, i: number): ChangeItem["edit"] | undefined {
  if (c.op === "remove") return undefined;
  if (c.kind === "description") return { description: `/changes/${i}/value` };
  const v = c.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: NonNullable<ChangeItem["edit"]> = {};
  // 验证规则的名字可以没写：确认卡上照样给改名入口（写进 value.title）
  if (typeof o.title === "string" || c.kind === "constraint") out.title = `/changes/${i}/value/title`;
  if (typeof o.description === "string") out.description = `/changes/${i}/value/description`;
  return out.title || out.description ? out : undefined;
}

function applyOrRefuse(def: OntologyDef, cs: ChangeOp[], name: string): OntologyDef | string {
  try {
    return applyChanges(def, cs);
  } catch (e) {
    if (e instanceof ChangeApplyError) return `「${name}」的草稿套不上这些变更：${zh(e.message, e.params)}。先 get_ontology 读最新的草稿，按里面的名字改。`;
    throw e;
  }
}

/** 结构问题标上是第几条变更（changes[i]）：按问题里「……「名字」」对上提交的条目 */
function locate(problems: StructureProblem[], submitted: { c: ChangeOp; i: number }[]): StructureProblem[] {
  return problems.map((p) => {
    const name = /「([^」]+)」/.exec(p.what)?.[1];
    const hit = name ? submitted.find((x) => x.c.name === name || x.c.name.endsWith(`.${name}`) || name.endsWith(`.${x.c.name}`)) : undefined;
    return hit ? { ...p, what: `第 ${hit.i + 1} 条（changes[${hit.i}]）${p.what}` } : p;
  });
}

/** 一次退回列全：格式 / 名字问题、结构问题（每条：是哪条、什么问题、现在是什么、怎么改）、缺业务说明的条目（给模型看的中文） */
function combinedRefusal(early: string[], structure: StructureProblem[], missing: ReturnType<typeof missingDescriptions>, filled: string[], describe = ""): string {
  const problems: StructureProblem[] = [...early.flatMap((t) => t.split("\n")).map((t) => ({ what: t, problem: "", fix: "" })), ...structure];
  // i18n-ignore：给模型看的工具错误
  const head = "这批变更还不能保存（没写进草稿，也没给用户出确认卡）。下面是这一批的全部问题，一次改完再用 save_ontology 整批重新提交：";
  // 缺说明：写到条目与字段、附草稿（describe-fill.ts）；直接调用没给时用旧的通用说法
  const desc = describe || (missing.length ? missingDescriptionsText(missing) : "");
  if (!problems.length) return [desc, ...(filled.length ? [`（这些已自动补上，不用改：${filled.join("；")}）`] : [])].join("\n");
  const text = structureRefusalText(problems, filled, head);
  return missing.length ? `${text}\n另外：${desc}` : text;
}

/** 退回里字段的叫法 */
// i18n-ignore：给模型看的词
const FIELD_WORDS: Record<string, string> = { title: "名称", description: "业务说明", synonyms: "同义词", measure: "度量", numerator: "分子", denominator: "分母", expr: "公式", dimensions: "维度", filter: "筛选", format: "显示格式", currency: "币种" };

/** op: add 撞上公共本体已有、内容又不同（走查 12 N4）：给模型的退回 */
function coreConflictText(conflicts: CoreMergeConflict[]): string {
  const lines = conflicts.map((c) => `- 「${c.title}」（${c.name}）：和公共本体不同的是 ${c.fields.map((f) => FIELD_WORDS[f] ?? f).join("、")}`);
  // i18n-ignore：给模型看的工具错误
  return [
    "这批里有公共本体已经有的条目，写成了新增（op: \"add\"）——保存的话会改公共本体，影响所有场景：",
    ...lines,
    "场景直接能用公共本体里的这些条目，不用再存：从这批里去掉它们再提交。",
    `这个场景要不同的算法（用户在口径题里选了别的）：换一个名字新建（例如「${conflicts[0]?.name ?? "x"}_scene」，title 写清口径），指标里引用新名字，公共本体不变。`,
    "只有用户明确要改公共本体里的定义时，才写 { \"op\": \"update\", ... }，value 只写要改的字段（没写的字段保持原样），并在 reason 里写用户为什么要改。",
  ].join("\n");
}

/** 验证规则说「不算进统计」、度量却没有筛选（走查 12 N15）：给模型的退回 */
function exclusionClaimText(cs: ConstraintDef[]): string {
  // i18n-ignore：给模型看的工具错误
  return [
    `验证规则 ${cs.map((c) => `「${c.title || c.name}」`).join("、")} 声明了 excludeFromStats（这些数据不算进统计），但验证规则只在录入、导入数据时检查（拦下或提醒），不会把数据排除出统计——作用类型上没有带筛选的度量，这些数据现在仍算进指标。`,
    "二选一：① 用户要的是统计时排除：给要用到的度量写 filter（例如 \"!(display_name in ['路人甲', '小白测试号'])\"），和这条一起提交，先用 preview_metric 对比排除前后的数字；",
    "② 只是录入时提醒：去掉 excludeFromStats，把说明和提示改成实际行为，例如「录入时提醒你这是测试单；它仍算进统计，需要排除时请让助手给度量加筛选」。",
  ].join("\n");
}

const hasFilter = (c: ChangeOp) => c.kind === "measure" && c.op !== "remove" && !!c.value && typeof (c.value as { filter?: unknown }).filter === "string" && !!(c.value as { filter: string }).filter.trim();

/** 这个会话里用户选了「排除 X」之后，有没有保存过带 filter 的度量（草稿 build.filtersSaved，按会话记时间） */
const filtersSavedAt = (build: unknown, sessionId: string): number => Number(((build as { filtersSaved?: Record<string, unknown> } | undefined)?.filtersSaved ?? {})[sessionId] ?? 0) || 0;

/**
 * 用户选了「排除 X」（「不算进效果统计」「排除测试单」）之后，改口径的这批变更（度量、指标、验证规则）里要有带 filter 的度量；
 * 没有就退回并写明改法：验证规则只在写入时检查，不会把数据排除出统计。
 */
/**
 * 这批的指标用到的度量（这批里的、草稿里的、场景能用的公共本体里的）有没有带筛选：公共本体的数据包度量本来就排除了测试单、已取消的单，
 * 场景直接用它们时排除已经生效（fix/build-from-pack：只认「这批里有带 filter 的度量」时，复用公共度量的保存被误退）。
 */
export function batchUsesFilteredMeasure(changes: ChangeOp[], after: OntologyDef, core: OntologyDef | null): boolean {
  const all = [...(after.measures ?? []), ...(core?.measures ?? [])];
  const metricsOf = (d: OntologyDef | null) => ((d?.metrics ?? []).filter((m) => !isMetricReuse(m)) as MetricDef[]);
  const filtered = (n: string | undefined) => !!n && all.some((m) => (m.name === n || parseName(m.name).local === parseName(n).local) && typeof m.filter === "string" && !!m.filter.trim());
  for (const c of changes) {
    if (c.kind !== "metric" || c.op === "remove" || !c.value || typeof c.value !== "object") continue;
    const v = c.value as Partial<MetricDef> & { reuse?: string };
    const def = v.reuse ? metricsOf(core).find((m) => m.name === v.reuse) : v.overrides && !v.measure && !v.numerator ? metricsOf(core).find((m) => m.name === v.overrides) : v;
    if (def && [def.measure, def.numerator, def.denominator].some((n) => filtered(n))) return true;
  }
  return false;
}

async function exclusionRefusal(ctx: Context, sessionId: string, draft: OntologyDef, changes: ChangeOp[], after?: OntologyDef, core?: OntologyDef | null): Promise<string | null> {
  if (!changes.some((c) => c.kind === "measure" || c.kind === "metric" || c.kind === "constraint")) return null;
  if (changes.some(hasFilter)) return null;
  if (after && batchUsesFilteredMeasure(changes, after, core ?? null)) return null;
  const done = filtersSavedAt(draft.build, sessionId);
  const pending = (await sessionExcludeChoices(ctx, sessionId)).filter((x) => x.at > done);
  if (!pending.length) return null;
  const measures = (draft.measures ?? []).map((m) => `${m.name}（${m.title}）`).slice(0, 12).join("、") || "（还没有）";
  const picked = pending.map((x) => `在「${x.question}」里选了「${x.option}」`).join("；");
  // i18n-ignore：给模型看的工具错误
  return [
    `这批变更还不能保存：用户${picked}，但这批里没有带 filter 的度量——数字里不会真的排除，告诉用户「已排除」就是错的。`,
    "验证规则只在录入数据时检查（提醒或拒绝），不会把已有的数据排除出统计。要让这个决定生效：给要用到的度量写 filter，和指标放在同一批里提交，例如",
    `{ "op": "update", "kind": "measure", "name": "collab_cost", "value": { …原来的定义, "filter": "!(display_name in ['路人甲', '小白测试号'])" } }（filter 用这个度量所在类型的属性；现有度量：${measures}）。`,
    "提交前先用 preview_metric 对比包含 / 不包含时的数字（同一期间各算一次），把对比写进这条的 evidence.preview（例如「9 月含测试单 ¥41,000 → 不含 ¥40,500」），再向用户描述效果。",
  ].join("\n");
}

/** 这批动到的指标（直接改的，和用到这批改过的度量的）里，和用户在口径题里选的对不上的：退回说明；对得上返回 null */
async function choiceRefusal(ctx: Context, sessionId: string, after: OntologyDef, changes: ChangeOp[]): Promise<string | null> {
  const measures = new Set(changes.filter((c) => c.kind === "measure").map((c) => c.name));
  const names = new Set(changes.filter((c) => c.kind === "metric" && c.op !== "remove").map((c) => c.name));
  for (const m of after.metrics) if (!("reuse" in m) && [m.measure, m.numerator, m.denominator].some((n) => n && measures.has(n))) names.add(m.name);
  if (!names.size) return null;
  const choices = await sessionMetricChoices(ctx, sessionId);
  if (!choices.length) return null;
  const bad = choiceMismatches(choices, after, [...names]);
  return bad.length ? choiceMismatchText(bad) : null;
}

/** 只是给人看的字段：和公共本体只差这些时，场景按公共本体的用（fix/build-from-pack） */
const PRESENTATION_FIELDS = new Set(["title", "description", "synonyms", "evidence", "reason"]);

/**
 * 这批指标的维度（只影响「能按什么拆」，不影响数字）：对不上属性或关系的去掉；分群用到这批里的指标、指标还不能按分群的类型拆时加上
 * （校验认才加）。直接改 part 里的变更，返回给模型的话。
 */
function fixBatchDimensions(def: OntologyDef, scope: NameScope, part: { c: ChangeOp; i: number }[]): { notes: string[] } {
  const notes: string[] = [];
  const local = (n: string) => parseName(n).local;
  const metricOf = (n: string) => part.find((x) => x.c.kind === "metric" && x.c.op !== "remove" && !!x.c.value && typeof x.c.value === "object" && !("reuse" in (x.c.value as object)) && (x.c.name === n || local(x.c.name) === local(n)));
  if (!part.some((x) => x.c.kind === "metric" && x.c.op !== "remove")) return { notes };
  const dimsOf = (x: { c: ChangeOp }) => ((x.c.value as { dimensions?: unknown }).dimensions as unknown[] | undefined)?.filter((d): d is string => typeof d === "string") ?? [];
  const setDims = (x: { c: ChangeOp }, dims: string[]) => (x.c = { ...x.c, value: { ...(x.c.value as object), dimensions: dims } });
  let issues: { code: string; params?: Record<string, unknown> }[] = [];
  try {
    issues = validateDef(def, { layer: scope.layer, slug: scope.slug, core: scope.core ?? null, piiConsented: () => true });
  } catch {
    issues = [];
  }
  const bad = new Map<{ c: ChangeOp }, string[]>();
  for (const i of issues) {
    if (i.code !== "unknown_dimension") continue;
    const x = metricOf(String(i.params?.name ?? ""));
    const d = String(i.params?.dim ?? "");
    if (x && d && dimsOf(x).includes(d)) bad.set(x, [...(bad.get(x) ?? []), d]);
  }
  for (const [x, ds] of bad) {
    const m = def.metrics.find((y) => "name" in y && (y.name === x.c.name || local(y.name) === local(x.c.name))) as MetricDef | undefined;
    const base = m ? def.measures.find((y) => y.name === (m.measure ?? m.numerator)) : undefined;
    const can = base ? dimensionsFor(def, scope, base.on) : [];
    setDims(x, dimsOf(x).filter((d) => !ds.includes(d)));
    const title = String((x.c.value as { title?: unknown }).title ?? x.c.name);
    // i18n-ignore：给模型看的话
    notes.push(`指标「${title}」的维度 ${ds.map((d) => `「${d}」`).join("、")} 对不上属性或关系，已去掉（不影响怎么算）${can.length ? `；这个指标能按：${can.slice(0, 20).join("、")}` : ""}`);
  }
  for (const s of part) {
    const v = s.c.value as { on?: unknown; where?: unknown } | undefined;
    if (s.c.kind !== "segment" || s.c.op === "remove" || typeof v?.on !== "string" || typeof v.where !== "string") continue;
    const on = v.on;
    for (const r of new Set(metricRefsIn(v.where))) {
      const x = metricOf(r);
      if (!x || dimsOf(x).some((d) => d === on || local(d) === local(on))) continue;
      const m = def.metrics.find((y) => "name" in y && (y.name === x.c.name || local(y.name) === local(x.c.name))) as MetricDef | undefined;
      if (!m || !dimensionAccepted(def, scope, m, on)) continue;
      setDims(x, [...dimsOf(x), on]);
      // i18n-ignore：给模型看的话
      notes.push(`分群「${s.c.name}」按「${on}」逐个看，用到的指标「${String((x.c.value as { title?: unknown }).title ?? x.c.name)}」的维度加上了「${on}」`);
    }
  }
  return { notes };
}

/** 同一个退回连续出现几次，就告诉模型这是系统问题、停下来（真实模型走查 10 阻断 1：同样的两条退回交替出现 147 次） */
export const SAME_REFUSAL_LIMIT = 3;
const refusalCounts = new Map<string, { at: number; counts: Map<string, number> }>();
/** 退回文案里每次都会变的部分（序号、数字）不算区别 */
const refusalKey = (text: string) => text.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
/** 记下这个会话的一次退回；同样的退回到了 SAME_REFUSAL_LIMIT 次，在后面写明「这是系统问题，停止重试并告诉用户」 */
export function noteRefusal(sessionId: string | undefined, text: string): string {
  if (!sessionId) return text;
  const now = Date.now();
  for (const [k, v] of refusalCounts) if (now - v.at > 3_600_000) refusalCounts.delete(k);
  const entry = refusalCounts.get(sessionId) ?? { at: now, counts: new Map<string, number>() };
  entry.at = now;
  const key = refusalKey(text);
  const n = (entry.counts.get(key) ?? 0) + 1;
  entry.counts.set(key, n);
  refusalCounts.set(sessionId, entry);
  if (n < SAME_REFUSAL_LIMIT) return text;
  // i18n-ignore：给模型看的工具错误
  return `${text}\n\n【这是系统问题，停止重试】同样的退回已经出现 ${n} 次：照着改法改了还被退回，说明是系统这边的问题，不是你的写法。不要再调 save_ontology 重试这一处：先跳过它，继续其他不受影响的步骤；收尾时用一句业务话说明哪一项没保存上、对用户有什么影响（例如「Meta 按天分段取数的设置没保存上，长时间段的取数可能会慢一些」）。不要贴这段原文，不要说「系统问题」「反馈给管理员」。`;
}
/** 这批保存成功了：清掉这个会话记下的退回 */
export function clearRefusals(sessionId: string | undefined): void {
  if (sessionId) refusalCounts.delete(sessionId);
  clearAsked(sessionId);
}

/** 这批变更有没防住的写法、算的时候出错了：给模型的英文退回（逐条列出 value 不是对象的条目，再给通用写法） */
function unreadableBatchText(args: ChangeSetArgs, e: Error): string {
  const changes = Array.isArray(args.changes) ? args.changes : [];
  const odd = changes.flatMap((c, i) => {
    if (!c || typeof c !== "object") return [`changes[${i}]: expected an object { "op", "kind", "name", "value" }, got ${JSON.stringify(c)?.slice(0, 40)}`];
    const v = (c as { value?: unknown }).value;
    return (c as { op?: unknown }).op !== "remove" && (v === undefined || v === null) ? [`changes[${i}] (${String((c as { kind?: unknown }).kind)} "${String((c as { name?: unknown }).name)}"): no "value" object`] : [];
  });
  // i18n-ignore：给模型看的工具错误
  return [
    `This batch could not be read, so nothing was saved and no confirmation card was shown (${e.message.slice(0, 120)}).`,
    ...odd,
    "Check every change: { \"op\": \"add\" | \"update\" | \"remove\", \"kind\": …, \"name\": …, \"value\": { the definition as one object } }. Text fields (title, description) are strings; properties is an array of { name, title, type, description }. Then resubmit the whole batch.",
  ].join("\n");
}

/** 算一批变更会怎样（不写库）。args.target 不传 = 公共本体。同样的退回反复出现时，文案里写明这是系统问题 */
/**
 * 场景里提交分组规则时给模型的退回说明：分组规则只在公共本体里生效（把对象按规则归到团队维护的目标对象上，要一条手动关联）；
 * 用的关系在公共本体里时说清是外键 / 不在场景里，而不是「找不到」；按名称规律分类改用分群；不要换成改公共本体的写法绕过。
 */
export function scenarioGroupingRefusal(rules: ChangeOp[], core: Pick<OntologyDef, "links"> | null): string {
  const names = rules.map((c) => {
    const v = (c.value ?? {}) as { title?: unknown };
    return `「${typeof v.title === "string" && v.title.trim() ? v.title.trim() : c.name}」`;
  });
  const linkNotes = rules.flatMap((c) => {
    const ln = String(((c.value ?? {}) as { link?: unknown }).link ?? "");
    const l = ln ? (core?.links ?? []).find((x) => x.name === ln || x.name.endsWith("." + ln)) : undefined;
    if (!l) return [];
    // i18n-ignore：给模型看的工具错误
    return [l.basis === "manual" ? `关系「${l.title || l.name}」在公共本体里，不在这个场景里。` : `关系「${l.title || l.name}」在公共本体里，是按编号自动对应的（外键），不是手动关联，分组规则用不了它。`];
  });
  // i18n-ignore：给模型看的工具错误
  return [
    `场景里不能存分组规则${names.join("")}（没写进草稿，也没给用户出确认卡）：分组规则只在公共本体里生效，作用是把对象按规则归到团队维护的目标对象上（要一条手动关联）。${[...new Set(linkNotes)].join("")}`,
    "按名称里的规律给对象分类（例如按活动名里的「投放目的」分：销量-合创 / 销量-图文 / 大组），在场景里用分群：每一类建一个分群，" +
      `{ "kind": "segment", "op": "add", "name": "goal_sales_cocreate", "value": { "title": "销量-合创", "on": "campaign", "where": "contains(name, '销量-合创')", "description": "活动名里带「销量-合创」的活动" } }，` +
      "on 写要分类的类型（场景引用的公共类型也行），where 用 contains / startsWith 写名称规律；一批最多写常见的几类，其余归「其他」或先不分。",
    "不要换成改公共本体的写法绕过（不要往公共本体草稿写分组规则、负责人规则，也不要提议这样做）。分群也存不进去时，用一道选择题问用户（按分群分类 / 先跳过这一步），或者跳过这一步继续往下做。",
  ].join("\n");
}

/**
 * 来源（kind: source）写的集成：标识（slug）、id、显示名都认，统一换成标识；对不上时退回并列出工作空间里的集成——不把不存在的集成写进来源。
 * 只查明确改来源的条目（新增类型时带的来源照旧：数据包在还没接入时按建议标识先搭，接入后就能用）。
 */
async function resolveSourceIntegrations(ctx: Context, submitted: { c: ChangeOp; i: number }[]): Promise<string | null> {
  const targets = submitted.filter((x) => x.c.kind === "source" && x.c.op !== "remove" && x.c.value && typeof x.c.value === "object" && typeof (x.c.value as { integration?: unknown }).integration === "string");
  if (!targets.length) return null;
  const { resources } = await import("../store");
  const list = ((await resources(ctx, "integration")) as { id: string; name: string; data?: { slug?: string } }[]).filter((r) => typeof r.data?.slug === "string");
  // 按显示名找与取样（sample_source）同一套：唯一匹配才用，同名多个报歧义（server/ontology/build/custom-sources.ts）
  const { integrationByName } = await import("./build/custom-sources.ts");
  const bad: string[] = [];
  for (const x of targets) {
    const ref = String((x.c.value as { integration: string }).integration).trim();
    let hit: (typeof list)[number] | null | undefined = list.find((r) => r.data!.slug === ref) ?? list.find((r) => r.id === ref);
    if (!hit)
      try {
        hit = integrationByName(list as never, ref, () => true, (r) => r as never) as never;
      } catch (e) {
        if (e instanceof ApiError) return translate("zh", e.message, e.params);
        throw e;
      }
    if (!hit) bad.push(ref);
    else if (hit.data!.slug !== ref) x.c = { ...x.c, value: { ...(x.c.value as object), integration: hit.data!.slug } };
  }
  if (!bad.length) return null;
  // i18n-ignore：给模型看的工具错误
  return `来源要用的集成${[...new Set(bad)].map((b) => `「${b}」`).join("、")}在工作空间里不存在，没有保存（不把不存在的集成写进来源）。${list.length ? `工作空间里的集成：${list.map((r) => `「${r.name}」（标识 ${r.data!.slug}）`).join("、")}；integration 写其中一个的标识（复制来的集成标识可能不是标准的 meta-ads）。` : "工作空间里还没有集成：先接入数据（start_build，kind: \"integration\"）。"}`;
}

export async function planChangeSet(ctx: Context, args: ChangeSetArgs, o: { locale?: Locale; sessionId?: string; quiet?: boolean } = {}): Promise<ChangeSetPlan> {
  let plan: ChangeSetPlan;
  try {
    plan = await planChangeSetOnce(ctx, args, o);
  } catch (e) {
    // 预览永不抛错（fix/save-ontology-robust）：模型交的变更有没防住的写法时，退回给模型（它能改），不让确认卡生成失败、也不把内部报错当工具错误
    // 只接住读坏数据的那类错（读 undefined 的字段、对非字符串调字符串方法）；库、网络这类错照常抛
    if (!(e instanceof TypeError || e instanceof RangeError)) throw e;
    console.warn("[save_ontology] 变更集预览出错：" + (e.stack ?? e.message));
    plan = { ok: false, refusal: unreadableBatchText(args, e) };
  }
  // quiet：只是先看一眼（审批策略判断要不要出卡），不算一次退回
  return plan.ok || plan.unchanged || o.quiet ? plan : { ...plan, refusal: noteRefusal(o.sessionId, plan.refusal) };
}

async function planChangeSetOnce(ctx: Context, args: ChangeSetArgs, o: { locale?: Locale; sessionId?: string; quiet?: boolean } = {}): Promise<ChangeSetPlan> {
  const user = asUser(ctx);
  const ref = args.target || "core";
  let a: LoadedAsset;
  try {
    a = await getOntology(user, ref, { need: "edit", locale: o.locale });
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return { ok: false, refusal: `不能改本体「${ref}」：${translate("zh", e.message, e.params)}。` };
    throw e;
  }
  if (!Array.isArray(args.changes) || !args.changes.length) return { ok: false, refusal: "changes 是空的：至少给一条变更。" };
  // 一条引用里写了一组类型：拆开（工具参数在 prepareChangeSetArgs 已拆过；直接调用时同样处理）
  if (Array.isArray(args.changes) && args.changes.some((c) => !!c && typeof c === "object" && (c as { kind?: unknown }).kind === "uses" && Array.isArray((c as { value?: unknown }).value))) args = { ...args, changes: splitUsesLists(args.changes) };
  const skip = new Set(args.skip ?? []);
  const submitted: { c: ChangeOp; i: number }[] = [];
  // 能确定的先补上（propose_type_from_data 给过的类型、指标的时区 / 币种……），不退回（真实模型走查 8）
  const filled: string[] = [];
  // 稳定性 S2：一批里的问题一次列全——格式、名字、业务说明、结构问题攒在一起退回，不再改完一层撞下一层
  const early: string[] = [];
  for (const [i, raw] of args.changes.entries()) {
    if (skip.has(i)) continue;
    const c = parseArg(raw, i, filled);
    if (typeof c === "string") early.push(c);
    else submitted.push({ c, i });
  }
  if (!submitted.length) return { ok: false, refusal: early.length ? combinedRefusal(early, [], [], filled) : "所有变更都被取消勾选了，没有要保存的。" };
  // 改来源绑定的集成（演示主线缺陷 2：来源绑到了不存在的标准标识 meta-ads，要改回复制来的集成）：写的集成要存在，id、显示名换成标识
  const sourceRefusal = await resolveSourceIntegrations(ctx, submitted);
  if (sourceRefusal) return { ok: false, refusal: sourceRefusal };
  // 负责人规则里的成员可以写名字或邮箱（P1 N2）：换成成员 id；对不上时拒绝并列出成员
  const ownerRefusal = await resolveOwnerUsers(ctx, submitted.map((x) => x.c));
  if (ownerRefusal) return { ok: false, refusal: ownerRefusal };

  const data = ontologyData(a!);
  const layer = data.layer;
  const draft = data.draft ?? emptyDef();
  // 场景读公共本体（已发布版本）：名字解析、公共类型拆分都用它
  let coreAsset: LoadedAsset | null = null;
  if (layer === "scenario") {
    try {
      coreAsset = await getOntology(user, "core", { need: "view" });
    } catch {
      coreAsset = null;
    }
  }
  const corePublished: OntologyDef | null = coreAsset ? ontologyData(coreAsset).published : null;
  // 场景里的分组规则（走查 10/14 第 5 条：连续 5 次「找不到关系」后转去改公共本体）：先退回并给改法，不进结构校验
  if (layer === "scenario") {
    const rules = submitted.map((x) => x.c).filter((c) => c.kind === "groupingRule" && c.op !== "remove");
    if (rules.length) return { ok: false, refusal: scenarioGroupingRefusal(rules, coreAsset ? (ontologyData(coreAsset).draft ?? emptyDef()) : corePublished) };
  }
  // 中文写成名字的度量 / 指标 / AI 指令 / 验证规则 / 分群（稳定性复测 ds）：换成英文 / 拼音名，同一批里的引用一起改，中文留作标题；
  // 新名字避开草稿和公共本体里已有的名字
  {
    const coreDef = coreAsset ? (ontologyData(coreAsset).draft ?? corePublished) : null;
    const taken = [draft, coreDef].flatMap((d) => (d ? [...d.measures, ...d.metrics, ...d.guidance, ...d.constraints, ...(d.segments ?? [])].map((x) => ("name" in x ? String(x.name) : "")) : []));
    const auto = autoNames(submitted.map((x) => x.c), taken);
    if (auto.renamed.length) {
      auto.changes.forEach((c, k) => {
        const { id: _i, group: _g, ...rest } = c as ChangeOp;
        submitted[k].c = normalizeChange(rest);
      });
      filled.push(`中文写成了名字，换成了英文名（中文留作标题，之后引用写新名字）：${auto.renamed.map(([a, b]) => `「${a}」→ ${b}`).join("、")}`);
    }
  }
  // 能按结构确定的引用直接改对（fix/build-from-pack：退回里最多的是「要先在 uses 里引用」「metric() 里写了标题」）：
  // 分群条件里写成标题的指标换成名字；用到、还没引用的公共类型补进 uses（排在这批最前面，后面的条目才解析得到）
  const notes: string[] = [];
  let nameDraft = draft;
  if (layer === "scenario" && corePublished) {
    const metricChoices = [
      ...(draft.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => ({ name: (m as MetricDef).name, title: (m as MetricDef).title })),
      ...submitted.filter((x) => x.c.kind === "metric" && x.c.op !== "remove" && x.c.value && typeof x.c.value === "object").map((x) => ({ name: x.c.name, title: String((x.c.value as { title?: unknown }).title ?? "") })),
      ...(corePublished.metrics ?? []).filter((m) => !isMetricReuse(m)).map((m) => ({ name: (m as MetricDef).name, title: (m as MetricDef).title })),
    ];
    for (const x of submitted) {
      const v = x.c.value as { where?: unknown } | undefined;
      if (x.c.kind !== "segment" || x.c.op === "remove" || typeof v?.where !== "string") continue;
      const r = metricTitleRefs(v.where, metricChoices);
      if (!r.replaced.length) continue;
      x.c = { ...x.c, value: { ...(x.c.value as object), where: r.expr } };
      // i18n-ignore：给模型看的话
      notes.push(`分群「${x.c.name}」条件里 metric() 写的是标题，已换成指标名：${r.replaced.map(([a, b]) => `「${a}」→ ${b}`).join("、")}（metric() 里写指标名）`);
    }
    const missing = missingCoreUses(
      submitted.map((x) => x.c),
      draft,
      corePublished,
      data.slug,
    ).filter((_, k) => !skip.has(args.changes.length + k));
    if (missing.length) {
      submitted.unshift(...missing.map((t, k) => ({ c: normalizeChange({ op: "add", kind: "uses", name: t, value: t } as never), i: args.changes.length + k })));
      nameDraft = { ...draft, uses: [...(draft.uses ?? []), ...missing] };
      // i18n-ignore：给模型看的话
      notes.push(`这批用到的公共类型 ${missing.map((t) => `「${(corePublished.types.find((x) => x.name === t)?.title || t)}」（${t}）`).join("、")} 已自动引用进场景（uses）`);
    }
  }
  filled.push(...notes);
  // 名字统一换成草稿里存的写法（走查 11 X2：describe_ontology 给的全名、短名、引用的公共本体类型名都认；对不上的列出能写的名字）
  {
    const named = canonicalizeChanges(
      submitted.map((x) => x.c),
      nameDraft,
      { layer, slug: layer === "core" ? "core" : data.slug, core: corePublished },
    );
    // i18n-ignore：给模型看的工具错误
    early.push(...named.problems.map((p) => `名字对不上草稿：${p}`));
    submitted.forEach((x, i) => (x.c = named.changes[i]));
  }
  // 场景里夹带的公共本体条目（走查 12 N4）：按字段合并（没写 = 不改），和公共本体一样的丢掉，add 撞上不一样的退回
  if (layer === "scenario" && coreAsset) {
    const coreDraft = ontologyData(coreAsset).draft ?? emptyDef();
    const coreIds = new Set(splitCoreChanges(submitted.map((x) => x.c), coreDraft).core);
    const merged = mergeCoreEntries(submitted.map((x) => x.c), coreDraft, (c) => coreIds.has(c));
    // op: add 撞上公共本体已有（fix/build-from-pack：退回里第三多）：只差说明、同义词、名称或不认识的字段（不影响怎么算）——按公共本体的用、丢掉这一条；
    // 指标的算法不一样——这个场景要自己的口径：存成场景口径（overrides + reason），不改公共本体；度量等算法不一样的仍退回
    const conflicts: CoreMergeConflict[] = [];
    for (const k of merged.conflicts) {
      const known = new Set(Object.keys(k.kind === "metric" ? metricDefSchema.shape : k.kind === "measure" ? measureSchema.shape : {}));
      const semantic = k.fields.filter((f) => !PRESENTATION_FIELDS.has(f) && (!known.size || known.has(f)));
      if (!semantic.length) {
        merged.dropped.push(k.index);
        continue;
      }
      const c = submitted[k.index].c;
      const reason = [(c.value as { reason?: unknown }).reason, c.reason, (c.value as { description?: unknown }).description].find((x): x is string => typeof x === "string" && !!x.trim());
      if (k.kind === "metric" && reason) {
        const existing = coreEntryOf(coreDraft, c) ?? {};
        const v = mergeFields(existing as Record<string, unknown>, c.value as Record<string, unknown>);
        submitted[k.index].c = normalizeChange({ op: "add", kind: "metric", name: c.name, value: { ...v, overrides: c.name, reason }, ...(c.reason ? { reason: c.reason } : {}), ...(c.evidence ? { evidence: c.evidence } : {}) } as never);
        merged.changes[k.index] = submitted[k.index].c;
        // i18n-ignore：给模型看的话
        notes.push(`「${k.title}」（${k.name}）和公共本体的算法不一样（${k.fields.map((f) => FIELD_WORDS[f] ?? f).join("、")}）：存成这个场景自己的口径（只在这个场景里用，公共本体不变）`);
        filled.push(notes.at(-1)!);
        continue;
      }
      conflicts.push(k);
    }
    if (conflicts.length) return { ok: false, refusal: coreConflictText(conflicts) };
    if (merged.dropped.length) {
      const dropped = new Set(merged.dropped);
      const titles = merged.dropped.map((k) => `「${String(coreEntryOf(coreDraft, submitted[k].c)?.title || submitted[k].c.name)}」`).join("、");
      // 场景还看不到的公共指标（度量不在场景引用的类型上）：换成复用（{ reuse }），场景里才查得到
      const inScope = coreMetricsInScope(nameDraft, corePublished);
      const reuse = merged.dropped
        .map((k) => submitted[k])
        .filter((x) => x.c.kind === "metric" && !inScope.has(x.c.name) && (corePublished?.metrics ?? []).some((m) => "name" in m && m.name === x.c.name))
        .map((x) => ({ c: normalizeChange({ op: "add", kind: "metric", name: x.c.name, value: { reuse: x.c.name } } as never), i: x.i }));
      const kept = submitted.map((x, k) => ({ ...x, c: merged.changes[k] })).filter((_, k) => !dropped.has(k));
      submitted.splice(0, submitted.length, ...kept, ...reuse);
      // i18n-ignore：给模型看的话
      if (!submitted.length) return { ok: false, unchanged: true, refusal: `公共本体里已经有${titles}，场景直接能用（compute_metric / preview_metric 写这些名字），不用再存，也不会改公共本体。这批没有要保存的，继续下一步。` };
      // i18n-ignore：给模型看的话
      notes.push(`${titles}公共本体里已经有，场景直接用公共本体的定义，没有重复保存（只改说明、同义词的不随场景保存）`);
      filled.push(notes.at(-1)!);
    } else merged.changes.forEach((c, k) => (submitted[k].c = c));
  }
  // 场景的时区、币种跟公共本体（场景建的时候抄过来，公共本体改了会同步）
  const cs = layer === "scenario" ? await coreSettings(ctx) : null;
  const cctx = { draft: nameDraft, proposed: proposedTypesOf(draft.build), timezone: cs?.timezone ?? data.settings?.timezone, currency: cs?.currency ?? data.settings?.currency, batch: submitted.map((x) => x.c), core: layer === "scenario" ? corePublished : null };
  for (const x of submitted) {
    const r = completeChange(x.c, cctx);
    // 短名换成了提议的全名：id 按新名字重算
    x.c = r.change.name === x.c.name ? r.change : normalizeChange((({ id: _i, group: _g, ...rest }) => rest)(r.change) as never);
    filled.push(...r.filled);
  }
  // 补全之后仍没有 value 对象的（缺 value、null、数字……）：不往下套，写清路径与写法退回（fix/save-ontology-robust：以前确认卡预览崩在 'retired' / 'reuse'）
  for (const x of [...submitted]) {
    const bad = valueShapeProblem(x.c, x.i);
    const wrong = bad ? [] : valueTypeProblems(x.c, x.i);
    if (!bad && !wrong.length) continue;
    early.push(...(bad ? [bad] : wrong));
    submitted.splice(submitted.indexOf(x), 1);
  }
  if (!submitted.length) return { ok: false, refusal: combinedRefusal(early, [], [], filled) };
  const settings = submitted.filter((x) => x.c.kind === "setting");
  if (settings.some((x) => x.c.name === "piiAccess") && (ctx.role !== "owner" || ctx.apiKeyId))
    return { ok: false, refusal: "能查看个人信息的人（piiAccess）只有工作空间所有者能改：请用户让所有者在本体设置里改，这批变更里去掉这一条。" };
  // 场景用公共本体的时区、币种（真实模型走查 10 严重 7）：场景里改不了
  if (layer === "scenario" && settings.some((x) => x.c.name === "timezone" || x.c.name === "currency"))
    return { ok: false, refusal: "场景用公共本体的时区、币种，场景里改不了：这批变更里去掉 timezone / currency。确实要改，就改公共本体的设置（target 不传，kind: \"setting\"），所有场景跟着变。" };
  const defs = submitted.filter((x) => x.c.kind !== "setting");
  // 数据包 / 公共本体来源要用的设置（values.meta_account_id 这类）属于公共本体：类型在公共本体，设置就写公共本体（演示主线缺陷 4：
  // 账户写进了场景设置，运行时与发布检查都看公共本体）。场景自己的来源也用到的照旧写场景
  let ownSettings = settings;
  let coreSettingPart: { c: ChangeOp; i: number }[] = [];
  if (layer === "scenario" && coreAsset) {
    const { settingRefs } = await import("./publish.ts");
    const { packSettingOf } = await import("./packs/index.ts");
    const coreDraft = ontologyData(coreAsset).draft ?? emptyDef();
    const coreKeys = settingRefs(coreDraft.types.map((t) => t.sources ?? []));
    const ownKeys = settingRefs(draft.types.map((t) => t.sources ?? []));
    const keyOf = (c: ChangeOp) => (c.name.startsWith("values.") ? c.name.slice(7) : "");
    const belongsToCore = (c: ChangeOp) => {
      const k = keyOf(c);
      return !!k && (coreKeys.has(k) || !!packSettingOf(k)) && !ownKeys.has(k);
    };
    coreSettingPart = settings.filter((x) => belongsToCore(x.c));
    ownSettings = settings.filter((x) => !belongsToCore(x.c));
    if (coreSettingPart.length) filled.push(`${coreSettingPart.map((x) => `「${x.c.name}」`).join("、")}是公共本体里的数据来源要用的设置：写进公共本体的设置（场景查询时也用它）`);
  }

  // 场景里夹带的公共本体变更拆出来，另存进公共本体草稿（运行者要能编辑公共本体）
  // 公共本体那一侧（plan.core / data.split）保留给数据结构与已存的卡片；场景保存不再拆进公共本体（稳定性 S3），这里恒为空
  const corePart: { c: ChangeOp; i: number }[] = [];
  let held: { c: ChangeOp; i: number }[] = [];
  let ownPart = defs;
  const core = null as Side | null;
  if (layer === "scenario") {
    const coreDraft = coreAsset ? (ontologyData(coreAsset).draft ?? emptyDef()) : emptyDef();
    // 公共本体里已经有的类型，场景里不再建一份（走查 10 严重 4：引用了公共本体的门店活动，又从同一份表建了 store_event.store_event 并导入）
    for (const x of defs) {
      if (x.c.kind !== "type" || x.c.op !== "add" || !x.c.value || typeof x.c.value !== "object") continue;
      const v = x.c.value as ObjectTypeDef;
      const twin = coreTwinOf(corePublished, { name: x.c.name, title: v.title, primaryKey: v.primaryKey ?? [], properties: v.properties ?? [] });
      if (!twin) continue;
      const used = (draft.uses ?? []).includes(twin.name);
      return {
        ok: false,
        refusal:
          `公共本体里已经有「${twin.title || twin.name}」（${twin.name}，主键 ${twin.primaryKey.join(" + ")}）：场景里不要再建一份「${v.title || x.c.name}」，数据会分成两份、指标也会对不上。` +
          (used ? `这个场景已经引用了它，` : `改为引用公共类型：这批里换成 { "op": "add", "kind": "uses", "name": "${twin.name}" }，`) +
          `数据直接导入公共类型（preview_import / import_objects 的 type 写 "${twin.name}"，preview_import 会给出列和属性的对应）；指标的度量 on 写 "${twin.name}"。` +
          `要给它加场景专用的列，用 kind: "extension"。用户明确要在场景里另建一份、和公共本体分开时，换一个名字和标题再提交。`,
      };
    }
    const split = splitCoreChanges(
      defs.map((x) => x.c),
      coreDraft,
    );
    const coreIds = new Set(split.core);
    // 稳定性 S3：场景保存时改到公共本体的条目不再并进场景的确认卡一起批（用户在「新建场景」里点批准，其实也批准了改公共本体）。
    // 这些条目这次不保存，告诉模型：用户明确要改公共本体时单独提交（target 不传），会单独出一张「改公共本体（会影响所有场景）」的确认卡、
    // 审计记在公共本体名下；用户拒绝那张卡时场景的改动照常保存。
    held = defs.filter((x) => coreIds.has(x.c));
    ownPart = defs.filter((x) => !coreIds.has(x.c));
    // 给引用的公共类型加新列（kind: property, op: add）：场景要的是这一列，不是改公共本体——换成只在这个场景里的扩展（kind: extension），
    // 不进公共本体（稳定性复测 ds O1：想给「合作」加成交金额，被当成改公共本体扣下，模型反复撞）
    const asExt = held.filter((x) => x.c.kind === "property" && x.c.op === "add" && !!x.c.type && (draft.uses ?? []).includes(x.c.type));
    if (asExt.length) {
      for (const x of asExt) {
        const { id: _i, group: _g, kind: _k, ...rest } = x.c;
        x.c = normalizeChange({ ...rest, kind: "extension" } as never);
      }
      held = held.filter((x) => !asExt.includes(x));
      ownPart = [...ownPart, ...asExt].sort((a, b) => a.i - b.i);
      filled.push(`${asExt.map((x) => `「${x.c.type}.${x.c.name}」`).join("、")}是给公共类型加的列：只加在这个场景里（场景扩展），不改公共本体`);
    }
  }

  let first = applyOrRefuse(draft, ownPart.map((x) => x.c), a!.name);
  if (typeof first === "string") return { ok: false, refusal: early.length ? combinedRefusal([...early, first], [], [], filled) : first };
  const dimScope0 = { layer, slug: layer === "core" ? "core" : data.slug, core: corePublished };
  // 维度：只影响「能按什么拆」，不影响数字（fix/build-from-pack）——这批指标里对不上属性或关系的维度去掉并告知；
  // 分群用到这批里的指标、指标还不能按分群的类型拆：加上这个维度（校验认才加）
  {
    const fixed = fixBatchDimensions(first, dimScope0, ownPart);
    if (fixed.notes.length) {
      notes.push(...fixed.notes);
      filled.push(...fixed.notes);
      const again = applyOrRefuse(draft, ownPart.map((x) => x.c), a!.name);
      if (typeof again === "string") return { ok: false, refusal: again };
      first = again;
    }
  }
  // 按单个对象拆的维度由服务端兜底：指标的度量所在类型多对一指向实体类型（合作 → 达人），维度里没有它就加上，
  // 确认卡上写明，用户可以取消（参数 noAutoDimensions，按提交的序号）
  const offDims = new Set(args.noAutoDimensions ?? []);
  const autoDims = new Map<number, { name: string; title: string; off?: true }[]>();
  const dimScope = { layer, slug: layer === "core" ? "core" : data.slug, core: corePublished };
  for (const x of ownPart) {
    if (x.c.kind !== "metric" || x.c.op === "remove" || !x.c.value || typeof x.c.value !== "object" || "reuse" in (x.c.value as object)) continue;
    const m = first.metrics.find((y) => "name" in y && y.name === x.c.name) as MetricDef | undefined;
    const add = m ? entityDimensions(first, dimScope, m) : [];
    if (!add.length) continue;
    if (offDims.has(x.i)) {
      autoDims.set(x.i, add.map((d) => ({ ...d, off: true as const })));
      continue;
    }
    autoDims.set(x.i, add);
    const v = x.c.value as { dimensions?: string[] };
    x.c = { ...x.c, value: { ...v, dimensions: [...(Array.isArray(v.dimensions) ? v.dimensions : []), ...add.map((d) => d.name)] } };
    filled.push(`指标「${x.c.name}」的维度加上了 ${add.map((d) => `「${d.name}」（按单个${d.title}拆）`).join("、")}`);
  }
  const after0 = autoDims.size ? applyOrRefuse(draft, ownPart.map((x) => x.c), a!.name) : first;
  if (typeof after0 === "string") return { ok: false, refusal: after0 };
  let after: OntologyDef = after0;

  // 本体也要给人看：这批带来的类型、属性、关系、指标、验证规则都要有业务说明
  const missingOf = () => [...missingDescriptions(draft, after, ownPart.map((x) => x.c)), ...(core ? missingDescriptions(core.before, core.after, corePart.map((x) => x.c)) : [])];
  let missing = missingOf();
  // 同一个会话里同样的条目第二次还缺（fix/save-ontology-robust：以前同一句退回循环到轮数用完）：按定义写一句草稿进说明，确认卡上标「自动写的」，用户可以改
  const autoDescribed = new Set<number>();
  const coreForHints = layer === "scenario" ? corePublished : null;
  const again = askedBefore(o.sessionId, missing);
  if (again.length) {
    const filledArgs = fillDescriptions(again, ownPart, describeHints(after, coreForHints, o.locale));
    if (filledArgs.size) {
      const re = applyOrRefuse(draft, ownPart.map((x) => x.c), a!.name);
      if (typeof re === "string") return { ok: false, refusal: re };
      after = re;
      for (const k of filledArgs) autoDescribed.add(k);
      const names = again.filter((u) => !missingOf().some((m) => m.kind === u.kind && m.name === u.name)).map((u) => `${u.kind} "${u.name}"`);
      // i18n-ignore：给模型看的话
      const note = `Business descriptions were auto-written from the definitions for ${names.join(", ")} (marked "to refine" on the confirmation card; the user can edit them there). Tell the user in one line that these sentences are drafts they can refine.`;
      notes.push(note);
      filled.push(note);
      missing = missingOf();
    }
  }

  // 写入前跑和发布检查同一套结构校验：这批新带来的问题带改法退回，不出确认卡、不写草稿（真实模型走查 8）
  // 缺业务说明、格式、名字和结构问题一次列全（稳定性 S2）
  const checkExpr = lintExpr as unknown as ExprCheck;
  const structure = locate(
    [
      ...extensionShapeProblems(draft, after),
      ...withoutDuplicates(shapeProblems(draft, after), newStructureProblems(draft, after, { layer, slug: layer === "core" ? "core" : data.slug, core: corePublished, checkExpr })),
      ...(core ? withoutDuplicates(shapeProblems(core.before, core.after), newStructureProblems(core.before, core.after, { layer: "core", slug: "core", checkExpr })) : []),
    ],
    submitted,
  );
  if (early.length || missing.length || structure.length) {
    if (!o.quiet) noteAsked(o.sessionId, missing);
    // 缺说明的条目在下面按条目与字段单独列（带草稿），结构问题里同一处「缺 description」不再重复
    if (missing.length) structure.splice(0, structure.length, ...structure.filter((p) => !p.problem.startsWith("缺 description")));
    const describe = missing.length ? missingDescriptionsRefusal(missing, ownPart, describeHints(after, coreForHints, o.locale), again.length > 0) : "";
    return { ok: false, refusal: combinedRefusal(early, structure, missing, filled, describe) };
  }

  // 验证规则声明了「不算进统计」（excludeFromStats，审计 #41）而度量没有筛选（走查 12 N15）：验证规则只在录入时检查，说法做不到
  const claimed = (part: { c: ChangeOp }[], def: OntologyDef, coreDef: OntologyDef | null) =>
    part
      .filter((x) => x.c.kind === "constraint" && x.c.op !== "remove")
      .map((x) => def.constraints.find((k) => k.name === x.c.name))
      .filter((k): k is ConstraintDef => !!k && unbackedExclusionClaim(k, def, coreDef));
  const claims = [...claimed(ownPart, after, layer === "scenario" ? corePublished : null), ...(core ? claimed(corePart, core.after, null) : [])];
  if (claims.length) return { ok: false, refusal: exclusionClaimText(claims) };

  // 用户在选择题里选了「排除 X」：这批改口径的变更里要有带 filter 的度量，决定才真的生效（真实模型走查 9 严重 2）
  if (o.sessionId) {
    const exclusion = await exclusionRefusal(ctx, o.sessionId, draft, submitted.map((x) => x.c), after, layer === "scenario" ? corePublished : null);
    if (exclusion) return { ok: false, refusal: exclusion };
    // 用户在口径题里选的项要和这批的指标定义对得上（真实模型走查 10 严重 3）
    const mismatch = await choiceRefusal(ctx, o.sessionId, after, ownPart.map((x) => x.c));
    if (mismatch) return { ok: false, refusal: mismatch };
  }
  // 「本周新增关注」这类列不能静默改名去掉周期（真实模型走查 10）
  const renamed = periodRenameText(proposedTypesOf(draft.build), ownPart.map((x) => x.c), scratchPeriodsOf(draft.build));
  if (renamed) return { ok: false, refusal: renamed };
  // 「排除对不上的」不能把当前对不上的编号写死（真实模型走查 11 严重 6）：要写成「没有关联到 X」的筛选
  const hardcoded = await hardcodedUnmatchedRefusal(ctx, after, dimScope, ownPart.map((x) => x.c));
  if (hardcoded) return { ok: false, refusal: hardcoded };
  // 分群的说法写了期间、条件却是全部时间（真实模型走查 11 严重 4）
  const periodless = segmentPeriodRefusal(after, ownPart.map((x) => x.c));
  if (periodless) return { ok: false, refusal: periodless };

  const consents = await consentCoverage(ctx.workspaceId);
  const autoApplyOn = !!data.published && data.settings?.autoApply !== false;
  const itemsOf = (side: { a: LoadedAsset; before: OntologyDef; after: OntologyDef }, part: { c: ChangeOp; i: number }[], auto: boolean) => {
    const sd = ontologyData(side.a);
    const changes = diffDefs(side.before, side.after);
    const items = changes.map((c) => {
      const i = argOf(c, part);
      const src = i !== undefined ? part.find((x) => x.i === i)?.c : undefined;
      const enriched: ChangeOp = src && src.id === c.id ? { ...c, ...(src.reason ? { reason: src.reason } : {}), ...(src.evidence ? { evidence: src.evidence } : {}) } : src ? { ...c, ...(src.reason ? { reason: src.reason } : {}), ...(src.evidence ? { evidence: src.evidence } : {}) } : c;
      const it = changeItem(enriched, { published: sd.published, before: side.before, after: side.after, layer: sd.layer, piiConsented: (t, p) => consents.covers(side.a.id, t, p), autoApplyOn: auto });
      const edit = i !== undefined && src ? editOf(src, i) : undefined;
      const dims = i !== undefined && c.kind === "metric" ? autoDims.get(i) : undefined;
      return { ...it, ...(i !== undefined ? { arg: i } : {}), ...(edit && (src!.id === c.id || src!.kind === c.kind) ? { edit } : {}), ...(dims ? { autoDimensions: dims } : {}), ...(i !== undefined && autoDescribed.has(i) ? { autoDescribed: true as const } : {}) };
    });
    return { changes, items };
  };
  const own = itemsOf({ a: a!, before: draft, after }, ownPart, autoApplyOn);
  // 「会自动应用」只标真能套到已发布版本上的（例如给还没发布的类型加属性，要等类型发布）
  if (autoApplyOn) {
    const fits = (cs: ChangeOp[]) => {
      try {
        applyChanges(data.published!, cs);
        return true;
      } catch {
        return false;
      }
    };
    const cand = own.changes.filter((c) => own.items.find((i) => i.id === c.id)?.autoApply);
    const ok = new Set((fits(cand) ? cand : cand.filter((c) => fits([c]))).map((c) => c.id));
    own.items = own.items.map((i) => (i.autoApply && !ok.has(i.id) ? (({ autoApply: _a, ...rest }) => rest)(i) : i));
  }
  const settingItems = ownSettings.map((x) => {
    const c = settingChangeWithBefore(x.c, data.settings);
    return { ...withPackSetting(changeItem(c, { published: data.published, before: draft, after, layer }), o.locale), arg: x.i };
  });
  const coreSettingItems = coreSettingPart.length && coreAsset
    ? coreSettingPart.map((x) => {
        const cd = ontologyData(coreAsset!);
        const c = settingChangeWithBefore(x.c, cd.settings);
        return { ...withPackSetting(changeItem(c, { published: cd.published, before: cd.draft ?? emptyDef(), after: cd.draft ?? emptyDef(), layer: "core" }), o.locale), arg: x.i };
      })
    : [];
  const coreItems = core ? itemsOf(core, corePart, false) : null;
  if (core) core.changes = coreItems!.changes;
  const heldCore = held.length && coreAsset ? heldCoreOf(coreAsset, held.map((x) => x.c)) : null;
  if (!own.items.length && !settingItems.length && !coreItems?.items.length && !coreSettingItems.length)
    return heldCore ? { ok: false, refusal: heldOnlyText(heldCore) } : { ok: false, unchanged: true, refusal: "这些变更和草稿现在的内容一样，草稿里已经是这样了，不用再保存。继续下一步（要确认草稿里有什么就 get_ontology）。" };
  // 场景里引用的公共类型、公共类型的负责人：用公共本体里的标题（走查 11 G6）
  const items = [...withCoreTitles(own.items, layer === "scenario" ? corePublished : null), ...settingItems];
  const lintErrors = scopedLint(after, layer)
    .filter((i) => i.severity === "error")
    .map((i) => zh(i.message, i.params));
  return {
    ok: true,
    target: { a: a!, before: draft, after, changes: own.changes, args: ownPart.map((x) => x.i), settings: ownSettings.map((x) => x.c), settingArgs: ownSettings.map((x) => x.i) },
    core,
    ...(coreSettingPart.length && coreAsset ? { coreSettings: { a: coreAsset, settings: coreSettingPart.map((x) => x.c), args: coreSettingPart.map((x) => x.i) } } : {}),
    lintErrors,
    byArg: new Map(submitted.map((x) => [x.i, x.c])),
    filled,
    notes,
    ...(heldCore ? { heldCore } : {}),
    data: {
      ontologyId: a!.id,
      ontologyName: a!.name,
      layer,
      target: layer === "core" ? "core" : data.slug,
      ...(args.summary ? { summary: args.summary } : {}),
      groups: groupItems(items),
      counts: changeCounts([...items, ...(coreItems?.items ?? []), ...coreSettingItems]),
      ...(core && coreItems ? { split: { coreId: core.a.id, coreName: core.a.name, groups: groupItems([...coreItems.items, ...coreSettingItems]) } } : coreSettingItems.length && coreAsset ? { split: { coreId: coreAsset.id, coreName: coreAsset.name, groups: groupItems(coreSettingItems) } } : {}),
      ...(skip.size ? { skipped: [...skip].sort((x, y) => x - y) } : {}),
      ...(heldCore ? { heldCore: { coreId: heldCore.coreId, coreName: heldCore.coreName, titles: heldCore.titles } } : {}),
      ...(layer === "core" ? await scenarioCount(user).then((n) => (n ? { affectsScenarios: n } : {})) : {}),
    },
  };
}

/** 场景保存时没随场景保存的公共本体条目（稳定性 S3）：标题给人看，changes 是按字段合并后的完整写法（单独提交时照抄） */
export type HeldCore = { coreId: string; coreName: string; titles: string[]; changes: ChangeOp[] };
function heldCoreOf(coreAsset: LoadedAsset, cs: ChangeOp[]): HeldCore {
  const coreDraft = ontologyData(coreAsset).draft ?? emptyDef();
  const titles = cs.map((c) => {
    const e = coreEntryOf(coreDraft, c) as { title?: unknown } | undefined;
    const t = typeof e?.title === "string" && e.title ? e.title : c.type ? `${c.type}.${c.name}` : c.name;
    return t;
  });
  // id / group 服务端会重算，不给模型
  return { coreId: coreAsset.id, coreName: coreAsset.name, titles, changes: cs.map(({ id: _i, group: _g, ...rest }) => rest as ChangeOp) };
}

/** 给模型的话：这几条改公共本体、没随场景保存，用户明确要改时怎么单独提交 */
export function heldCoreNote(h: HeldCore): string {
  // 来自集成的新类型、数据源、ID 映射规则只能放公共本体（场景里放不了）：不是「顺手改」，是这条路本来的走法——单独提交、发布后场景引用
  const integration = h.changes.filter((c) => c.kind === "source" || c.kind === "identityRule" || (c.kind === "type" && c.op === "add" && (c.value as { origin?: unknown } | undefined)?.origin === "source"));
  if (integration.length === h.changes.length)
    // i18n-ignore：给模型看的话
    return (
      `这批里 ${h.changes.length} 条是来自集成的类型 / 数据源（${h.titles.map((t) => `「${t}」`).join("、")}），只能放在公共本体里，场景里放不了：没有随场景保存。` +
      "单独调 save_ontology（不传 target）提交它们，changes 照抄：" +
      JSON.stringify(h.changes) +
      "——系统会单独出一张「改公共本体（会影响所有场景）」的确认卡；用户确认后用 publish_ontology 发布公共本体，再在场景里用 { \"op\": \"add\", \"kind\": \"uses\", \"name\": 类型名 } 引用它，场景的度量、指标的 on 写这个类型名。（被拦下、说要先切到公共本体时，先 start_build（kind: \"ontology\", layer: \"core\"）再提交。）"
    );
  // i18n-ignore：给模型看的话
  return (
    `这批里 ${h.changes.length} 条改的是公共本体（${h.titles.map((t) => `「${t}」`).join("、")}），会影响所有场景：没有随场景保存，也不在这张卡上。` +
    "场景直接用公共本体现有的定义；不要因为搭场景顺手改公共本体。只有用户明确要改公共本体里的这些定义时，才单独调 save_ontology（不传 target），changes 照抄：" +
    JSON.stringify(h.changes) +
    "——系统会单独出一张「改公共本体（会影响所有场景）」的确认卡，用户拒绝的话场景照常可用（被拦下、说要先切到公共本体时，先 start_build（kind: \"ontology\", layer: \"core\"）再提交）。"
  );
}
function heldOnlyText(h: HeldCore): string {
  // i18n-ignore：给模型看的工具错误
  return `这批要保存的全是公共本体里已有的条目，场景这边没有要保存的。${heldCoreNote(h)}`;
}

/** 工作空间里的场景本体数（公共本体的确认卡写「会影响所有场景」） */
async function scenarioCount(ctx: Context): Promise<number> {
  try {
    return (await listOntologies(ctx)).scenarios.length;
  } catch {
    return 0;
  }
}

export type SaveResult = { data: OntologyChangesData; autoApplied: { v: number; count: number } | null; autoApplyError?: string; lintErrors: string[]; heldCore?: HeldCore; renamed?: string; notes?: string[] };

/** 提交的内容和草稿现在一样（没有要保存的）：不是错误，save_ontology 照常返回、不出确认卡（fix/build-from-pack） */
export class UnchangedChangeSet extends Error {}

/** 写进草稿（要先 planChangeSet 通过）。meta：谁提出的（搭建模式 / Agent）、在哪个会话 */
export async function saveChangeSet(ctx: Context, args: ChangeSetArgs, meta: Omit<Proposal, "hash" | "at">, o: { locale?: Locale } = {}): Promise<SaveResult> {
  const user = asUser(ctx);
  const plan = await planChangeSetOnce(user, args, { ...o, sessionId: meta.sessionId });
  if (!plan.ok && plan.unchanged) throw new UnchangedChangeSet(plan.refusal);
  // i18n-ignore：给模型看的工具错误
  if (!plan.ok) throw new Error(plan.refusal);
  clearRefusals(meta.sessionId);
  const { target, core } = plan;
  const submitted = (idx: number[]) => idx.map((i) => plan.byArg.get(i) ?? normalizeChange(changeOpSchema.parse(args.changes[i]) as ChangeOp));
  // 记下 Agent 提出的：按保存后「草稿 vs 已发布」差异里这次动到的条目记哈希（和待处理、发布门槛同一个口径）；
  // 动到的条目旧的评审结论哈希对不上，自然作废，回到待处理
  const record = async (id: string, before: OntologyDef, changes: ChangeOp[]) => {
    if (!changes.length) return;
    await writeBuildMeta(user, id, (d) => {
      const pub = ontologyData(id === target.a.id ? target.a : core!.a).published;
      const open = new Set(diffDefs(pub, d).map((c) => c.id));
      return { build: withProposals(d.build, touchedOpenChanges(pub, before, d), { ...meta, at: Date.now() }, open) as OntologyDef["build"] };
    });
  };
  // 场景（或公共本体）自己的部分 + 设置
  const saved = await saveDraft(user, target.a.id, { changes: submitted([...target.args, ...target.settingArgs]) });
  await record(target.a.id, target.before, saved.changes);
  if (core) {
    const c = await saveDraft(user, core.a.id, { changes: submitted(core.args) });
    await record(core.a.id, core.before, c.changes);
  }
  // 属于公共本体来源的设置：写进公共本体的设置（设置保存即生效，不用发布）
  if (plan.coreSettings) await saveDraft(user, plan.coreSettings.a.id, { changes: submitted(plan.coreSettings.args) });
  // 这个会话保存过带 filter 的度量：之前选的「排除 X」已经落到数字上
  if (meta.sessionId && [...plan.byArg.values()].some(hasFilter)) {
    const sid = meta.sessionId;
    await writeBuildMeta(user, target.a.id, (d) => ({ build: { ...((d.build as Record<string, unknown>) ?? {}), filtersSaved: { ...(((d.build as { filtersSaved?: Record<string, number> }) ?? {}).filtersSaved ?? {}), [sid]: Date.now() } } as OntologyDef["build"] }));
  }
  // 口径 / 动作改动进了草稿：后台排一次变更前后（P1 E2）
  const { scheduleCompareQuietly } = await import("./compare.ts");
  await scheduleCompareQuietly(user, target.a.id);
  if (core) await scheduleCompareQuietly(user, core.a.id);
  await audit(user, "ontology.changes.save", target.a.id, { name: target.a.name, changes: saved.changes.length + target.settings.length, core: core?.changes.length ?? 0, via: meta.via });

  // 只新增的：随即自动应用（本体已发布、自动应用开着；发布检查不过就留在草稿里）
  let autoApplied: SaveResult["autoApplied"] = null;
  let autoApplyError: string | undefined;
  const autoIds = new Set(plan.data.groups.flatMap((g) => g.items).filter((i) => i.autoApply).map((i) => i.id));
  const autoChanges = target.changes.filter((c) => autoIds.has(c.id));
  if (autoChanges.length) {
    try {
      const r = await autoApply(user, target.a.id, autoChanges);
      if (r.status === "applied") autoApplied = { v: r.v, count: autoChanges.length };
    } catch (e) {
      autoApplyError = e instanceof ApiError ? translate("zh", e.message, e.params) : e instanceof Error ? e.message : String(e);
    }
  }
  const groups = plan.data.groups.map((g) => ({ ...g, items: g.items.map((i) => (i.autoApply && !autoApplied ? (({ autoApply: _a, ...rest }) => rest)(i) : i)) }));
  const data: OntologyChangesData = { ...plan.data, groups, counts: changeCounts([...groups.flatMap((g) => g.items), ...(plan.data.split?.groups.flatMap((g) => g.items) ?? [])]), saved: autoApplied ? { autoApplied } : {} };
  delete data.skipped;
  const renamed = plan.filled.find((f) => f.startsWith("中文写成了名字"));
  return { data, autoApplied, ...(autoApplyError ? { autoApplyError } : {}), lintErrors: plan.lintErrors, ...(plan.heldCore ? { heldCore: plan.heldCore } : {}), ...(renamed ? { renamed } : {}), ...(plan.notes.length ? { notes: plan.notes } : {}) };
}
