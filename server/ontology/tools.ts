// Agent 的本体读工具（设计 §4.3；计划 M1-7）：describe_ontology / resolve_entity / query_objects / compute_metric。
// - 绑定：Agent 配置 ontology.ids；运行开始时按**运行者本人**（非 trusted）的查看权限装运行时（loadAgentOntology）——本体是配置类资产，
//   运行内部的 trusted ctx 读它会跳过权限，所以这里必须去掉 trusted。看不到 / 没发布的本体既不编进工具，也不写进摘要。
// - 版本：运行开始时固定（一次运行内不变）；结果里带所属本体与 v。
// - 每次执行：check（中断、成员资格、会话、Agent 还在）→ 重读 Agent 配置确认绑定还在 → 运行者仍看得到这个本体。
// - 只读：describe_ontology 登记 local；其余三个 remote（数据会变）。全部免确认、幂等。结果是 JSON 文本，卡片可以 $ref。
// - 指标暂不可算、截断、币种分行、集成缺失 / 没连接：结果或错误里写明怎么如实告诉用户、下一步做什么（缺集成 → 集成构建；没连接 → 去连接）。
import { type KumiTool, type AgentToolResult, type ChordContext } from "../engine/agent-types.ts";
import { agentCfgOf } from "../engine/agent-cfg.ts";
import { Type } from "typebox";
import { childSpan } from "../engine/telemetry.ts";
import { ApiError, fail, resource, type Context } from "../store";
import { pickName } from "./rt-names.ts";
import { interpolate, translate, type Locale, type Params } from "../../shared/i18n/index.ts";
import { metricSourceLabel, perspectiveLabel, platformLabel } from "../../shared/ontology/labels.ts";
import { addDays, rangeDays, resolvePeriod, type DateRange, type Period } from "../../shared/ontology/time.ts";
import { dateInZone } from "../../shared/ontology/expr.ts";
import { ExprError } from "../../shared/ontology/expr.ts";
import type { AgentConfig } from "../../shared/types.ts";
import { emptyDef, type ObjectTypeDef } from "../../shared/ontology/types.ts";
import { getOntology } from "./defs.ts";
import { loadRuntime, measureOf, type OntologyRuntime, type RuntimeMeasure, type RuntimeMetric, type RuntimeSegment, type RuntimeType } from "./runtime.ts";
import { firstSentence } from "./summary.ts";
import { normalizeText } from "../../shared/ontology/normalize-text.ts";
import { inLocale, ownerSentences, say, segmentSentence } from "../../shared/ontology/readable.ts";
import { catalogOf } from "./catalog.ts";
import { metricTrustOf, newMetricTrace, periodApplies, resolveTrustOf, type MetricResultTrace } from "./trust.ts";
import { certificationOf, certificationView } from "./certification.ts";
import type { ResolveTrustDetails } from "../../shared/ontology/trust.ts";
import { computeMetric, contextFilters, declaredDimension, dimensionHow, dimensionTitle, findMetric, isUnnamedTitle, meaningfulSample, metricCostLimited, metricSourceTypes, rankOptions, syncNeeds, rankRows, resolveDimension, type MetricResult, type MetricRow, type MetricTotal, type RankTies, type SampleRule } from "./metrics.ts";
import { LONG_PERIOD_DAYS } from "../../shared/ontology/sync.ts";
import { STORAGE_REASON } from "./publish.ts";
import { findSegment, segmentMembers } from "./segments.ts";
import { resolveEntity, RESOLVE_CONTEXT_MAX, type ResolveResult } from "./resolve.ts";
import { noteMetricComputed, recordGap } from "./gaps.ts";
import { withLiveProgress } from "./live-progress.ts";
import { withLiveOrigin } from "./live-cache.ts";
import { TOOL_PROGRESS_EVENT, type LiveProgressItem } from "../../shared/live-progress.ts";
import { fetchLive, keysOfOids, LIVE_MAX_ROWS, LIVE_PARTIAL_WARNINGS, LIVE_SLOW_WARNING, partialWarning, type LiveFailed, type LiveNext, type LiveSourceReport, type LiveStop } from "./live.ts";
import { attachOwners, memberNames, ownerNameText, ownerWhereByName } from "./owners.ts";
import { countObjects, queryObjects } from "./objects.ts";
import { traverse } from "./traverse.ts";
import { metricNotes, metricPremises, periodMismatchNote, queryNotes } from "./notes.ts";
import { namesWith, optionLabels, scenarioLabels, termDict } from "./name-labels.ts";
import { nameIn } from "../../shared/ontology/name-labels.ts";
import { basisGate, basisInputs, basisLang, familyOf } from "./basis.ts";
import { relativePeriod, sceneGate } from "./scene-ask.ts";
import { noteComputed } from "./grounding.ts";
import { noteFastResult } from "../engine/fast-answer.ts";
import { addAmountTexts, isCurrencyMeasure, onlyBasisTrust, plainMeasureTitle, plainMetricTitle, plainTitleNote, sampleNote, sampleSentence, type SampleInfo } from "./answer-text.ts";
import { valueRanking } from "../../shared/ontology/count-claims.ts";
import { fold } from "../../shared/text/fold.ts";
import { checkBasisAsset, fetchDeclaredErrors, heard, heardPeriod, meetsThreshold, periodSourceOf, splitFeatured, type FetchDeclared } from "./fetch-declared.ts";
import { DeclaredRefusal, declaredError, SCOPES, METRIC_PARTS, THRESHOLD_CMPS, type DeclaredError } from "../../shared/declared/index.ts";
import { displayName, foreignReplyNamesNote, glossaryFor, translateTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { MetricVocab } from "../../shared/ontology/metric-consistency.ts";
import { nextTrailer, uniqueNexts } from "../../shared/ontology/step-next.ts";
import { STANDARD_WRITE_ACTIONS } from "../../shared/ontology/standard-actions.ts";
import { CATALOG_QUERY_DESCRIPTION, entryView, noteOntologyUse, ontologySummaryForScope, pickScope, searchCatalog, useScope, type KumiOntologyCatalog } from "./kumi-scope.ts";

/** compileTools 里的私有工具函数（避免 server/engine/tools.ts ↔ 本文件循环引用） */
export type OntologyToolKit = {
  check(tc: ToolContext, context: ChordContext): Promise<void>;
  markReadOnly(tc: ToolContext, name: string, kind: "local" | "remote"): void;
  markIdempotent(tc: ToolContext, name: string, value: boolean): void;
  textResult(value: unknown): AgentToolResult<Record<string, never>>;
};

export const ONTOLOGY_READ_TOOLS = ["describe_ontology", "resolve_entity", "query_objects", "compute_metric"] as const;
/** 服务端步骤名（审批、事件、卡片「来源：」用；会话里的步骤名由前端 conversation/labels.ts 按参数生成） */
export const ONTOLOGY_TOOL_LABELS: Record<(typeof ONTOLOGY_READ_TOOLS)[number], string> = {
  describe_ontology: "查看本体定义",
  resolve_entity: "查找对象",
  query_objects: "查询对象",
  compute_metric: "计算指标",
};
/** query_objects 一页默认 / 最多几行 */
export const QUERY_DEFAULT_LIMIT = 50;
export const QUERY_MAX_LIMIT = 200;
/** 记改进建议的出口（P1 E4 → E1：resolve_entity、没有这个指标、report_ontology_gap）：默认是 gaps.ts 的 recordGap；测试可以换掉 */
export const resolveGaps: { record: typeof recordGap } = { record: recordGap };
/** 缺口记在哪个本体：给了的就用它，否则绑定的公共本体，再否则第一个场景 */
const gapUnit = (rt: OntologyRuntime, ontologyId?: string) => ontologyId ?? (rt.core && rt.coreBound ? rt.core.id : (rt.scenarios[0]?.id ?? rt.core?.id));
/**
 * describe_ontology 的结果附上「中文名 → 译名」对照（同一部术语词典），写明回答不是中文时给用户看的文字——回答、取数前的说明、卡片——
 * 不引用中文原名（门槛 K05-3：两个模型都在取数前写「指標「花费」」）。不猜用户的语言（fix/reply-language）：界面语言是英文 / 日文时附上，
 * 说明本身语言无关；中文界面（每条消息的隐藏提示里已有一句说明）、评估的记录模式不附。
 */
async function withGlossary(tc: ToolContext, out: unknown): Promise<unknown> {
  if (tc.ontologyEval) return out;
  const lang = await basisLang(tc);
  if (lang === "zh") return out;
  const g = glossaryFor([typeof out === "string" ? out : JSON.stringify(out)], lang, tc.ontology ? termDict(tc.ontology, lang) : undefined).slice(0, 40);
  if (!g.length) return out;
  const note = foreignReplyNamesNote(g, lang);
  return typeof out === "string" ? `${out}\n\n${note}` : out && typeof out === "object" && !Array.isArray(out) ? { ...(out as Record<string, unknown>), languageNote: note } : out;
}

/** 「没有这个指标」记缺口（compute_metric / describe_ontology） */
async function recordMissingMetric(tc: ToolContext, rt: OntologyRuntime, e: unknown, metric: string | undefined): Promise<void> {
  if (!(e instanceof ApiError) || e.code !== "unknown_metric" || !metric) return;
  const ontologyId = gapUnit(rt);
  if (ontologyId) await resolveGaps.record(tc, { ontologyId, kind: "metric_missing", term: metric, detail: { metric: metric.slice(0, 120) } }).catch((x) => console.warn("[ontology] recordGap failed", x));
}

/** 改进建议的工具（P1 E1）：Agent 记用户的纠正、问到本体里没有的概念。免确认、不只读（写缺口表）、不幂等 */
export const REPORT_GAP_TOOL = "report_ontology_gap";
/** 步骤名（界面不出现「缺口」这个词） */
export const REPORT_GAP_LABEL = "记下本体要改进的地方";
const reportGapParams = Type.Object({
  kind: Type.Union(
    [Type.Literal("correction"), Type.Literal("missing_concept"), Type.Literal("connection"), Type.Literal("action"), Type.Literal("dashboard"), Type.Literal("report"), Type.Literal("skill")],
    {
      description:
        "correction：用户纠正了你对本体数据的理解（叫法、口径、范围）；missing_concept：用户问到本体里没有的概念。" +
        "以下是这次做不成、但 Kumi 能自己补上的（记下后所有者在「等你处理」点「补上」，Kumi 去建）：connection 缺某个平台的数据（term 写平台名）；action 平台上能看不能改（term 写平台和操作，如「Meta 改预算」）；" +
        "dashboard 想要一个固定看的看板；report 想定期收到的报告；skill 想以后都按同一串步骤做",
    },
  ),
  term: Type.String({ minLength: 1, maxLength: 200, description: "用户说的叫法（概括成一个词或短语，不要整句话），例如「双 11」「复购率」「各渠道周对比」" }),
  expected: Type.Optional(Type.String({ maxLength: 400, description: "correction 时写用户期望的意思（一句话），例如「还要算上预热期」；dashboard / report / skill 写要做成什么样（一句话）" })),
  wish: Type.Optional(Type.Boolean({ description: "用户明确说想要（「要是能…就好了」「以后每周都发我」）时为 true" })),
});
/** report_ontology_gap 里 Kumi 能自己补上的种类（缺什么自己提，流 g；记进 server/suggestions/，不进本体改进建议） */
const SUGGEST_GAP_KINDS = new Set(["connection", "action", "dashboard", "report", "skill"]);
/**
 * 缺什么自己提（流 g）：report_ontology_gap 的新种类记进 server/suggestions/。连接：认出标准平台、且这个空间还没接好才记；
 * 动作：只认有标准写动作的平台（Meta、Google Ads）。种类由模型声明，这里只做语言无关的确定性校验。
 */
async function recordSuggestGap(tc: ToolContext, params: { kind: string; term: string; expected?: string; wish?: boolean }): Promise<void> {
  const { recordFromRun } = await import("../suggestions/record.ts");
  const { standardPlatformOf } = await import("../suggestions/service.ts");
  const kind = params.kind as "connection" | "action" | "dashboard" | "report" | "skill";
  const term = params.term.trim();
  let platform: string | undefined;
  let integrationId: string | undefined;
  let integrationName: string | undefined;
  if (kind === "connection" || kind === "action") {
    platform = standardPlatformOf(term) ?? undefined;
    if (!platform) return;
    if (kind === "action" && !STANDARD_WRITE_ACTIONS.some((w) => w.platform === platform)) return;
    if (kind === "action") {
      // 要补到哪个集成：这个平台在空间里已有的集成（没有就不记——那是缺连接，回答下面已有「X 的数据还没接入」）
      const { platformCandidates } = await import("./packs/sources.ts");
      const { byPlatform, integrations } = await platformCandidates(asUser(tc.ctx));
      const pick = ((byPlatform as Record<string, { id: string; name?: string }[]>)[platform] ?? [])[0];
      if (!pick) return;
      const integ = integrations.get(pick.id) as { name?: string } | undefined;
      integrationId = pick.id;
      integrationName = integ?.name ?? pick.name;
    }
    if (kind === "connection") {
      const { platformStatus } = await import("../engine/platform-status.ts");
      const st = await platformStatus(tc);
      if (st.connected.some((p) => p.standard === platform)) return;
    }
  }
  await recordFromRun(tc, { kind, term, ...(platform ? { platform } : {}), ...(integrationId ? { integrationId, ...(integrationName ? { integrationName } : {}) } : {}), ...(params.expected?.trim() && kind !== "connection" ? { need: params.expected } : {}), ...(params.wish ? { wished: true } : {}) });
}

/** 纠正的 details（只给界面）：能改团队口径 = 发起人能编辑这套本体；记忆开着 = 能存成个人记忆 */
async function correctionDetails(tc: ToolContext, rt: OntologyRuntime, ontologyId: string, term: string, expected: string) {
  const user = asUser(tc.ctx);
  if (!user.userId) return null;
  const { getOntology } = await import("./defs.ts");
  const { memoryActive } = await import("../memory/store.ts");
  const canTeam = await getOntology(user, ontologyId, { need: "edit" }).then(() => true, () => false);
  // 存成个人记忆要真的能改变下次的算法才给（记忆只能在现有口径里选；要新口径只能改本体）
  const { memoryCanApply } = await import("./basis.ts");
  const applies = memoryCanApply(rt, term.trim(), expected.trim());
  const canMemory = applies && (await memoryActive({ workspaceId: user.workspaceId, userId: user.userId }).catch(() => ({ memory: false }))).memory;
  // choose：这次已按现有的某种口径 / 说法算，问「下次也按这个算？」；define：要新口径，只能加进本体
  return { kind: "correction" as const, v: 1 as const, term: term.trim(), expected: expected.trim(), ontologyId, canTeam, canMemory, mode: applies ? ("choose" as const) : ("define" as const) };
}

/** partial 时最多给几个候选让用户选（ask_user） */
const ASK_CHOICES_MAX = 4;

/** resolve_entity 收到系统占位名时的 note（给模型看） */
const UNNAMED_RESOLVE_NOTE =
  "「{text}」不是名字：是系统没取到这个对象的名字时写的占位（未命名 + 编号尾号），本体里不会有叫这个名字的对象，不要按名字再找、也不用问用户。" +
  "要接着算这一个时，直接用上一步分组结果里这一行的 id（就是 _oid）作筛选；回答里照写这个占位名，并说明平台这次没返回它的名字";
/** resolve_entity 三档对应的 note（设计 §12.4）；结果是给模型看的中文 */
export function resolveNote(res: Pick<ResolveResult, "candidates" | "coverage" | "words" | "sameName">): string {
  const first = res.candidates[0];
  // 整句没对上、只按其中几个词对上的（resolve.ts wordMatches）：是「像」不是「是」
  if (res.coverage === "partial" && res.words?.length) {
    // 对上的是同一个名字的几件（同一款的几个颜色，resolve.ts sameName；原话里带编号、第几个的不算）：要认的是「这一款」对不对，不是哪一件——
    // 按整组一起算、第一句写明认成了谁、不对请用户指出（真实模型对照：Sonnet 修后在「Regina Pro 短靴」上多问了一句「哪个颜色」，修前它自己把 4 个颜色都算了）
    const g = res.sameName;
    if (g)
      return zh("没有叫这个名字的对象；按其中的部分字词对上最多的是「{title}」（{type}，同名的 {n} 件，候选里列了前几件、detail 写着各自的区别）。用户问的是这一款整体时，按这 {n} 件一起算（compute_metric 的 filters 写这些 _oid：{oids}，按「{type}」分组、合计用 total），回答第一句写明是按「{title}」算的、不是的话请用户指出；用户只问其中一件时再用 ask_user 问是哪一件", {
        title: g.title.slice(0, 80),
        type: g.typeTitle,
        n: g.oids.length,
        oids: g.oids.slice(0, 50).join("、"),
      });
    return zh("没有叫这个名字的对象；按其中的部分字词找到 {n} 个相近的（不一定是用户说的那个）：用 ask_user 问用户指的是哪个（选项照写候选的名字和 detail，最多 {max} 个，另加「都不是」），用户选了再算；不要直接拿第一个算", {
      n: res.candidates.length,
      max: Math.min(ASK_CHOICES_MAX, res.candidates.length),
    });
  }
  // 门槛 C04：没对上的叫法不要自己换成别的叫法（「光棍节」→「双 11」）再查再给数
  if (res.coverage === "none")
    return zh("没有找到：照实告诉用户没找到，这次已经记下，之后本体会补上。不要自己把它换成别的叫法再查、再给数（例如把「光棍节」当成「双 11」）：觉得可能是某个对象时，先用 ask_user 问用户是不是指它（选项写候选，另有「都不是」），用户确认了再算；也可以请用户换个叫法。本体里根本没有这类数据时按缺数据处理：先说缺什么、怎么补（接入数据或上传表格），再问要不要补");
  if (res.coverage === "full")
    return res.candidates.length > 1
      ? zh("\"{title}\" ({type}) is the one: use its _oid directly, and say in your answer that you picked it; ignore the other {rest}", { title: first.title, type: first.typeTitle, rest: res.candidates.length - 1 })
      : zh("\"{title}\" ({type}) is the one: use its _oid directly, and say in your answer that you picked it", { title: first.title, type: first.typeTitle });
  return zh("有 {n} 个候选分不出是哪个：用 ask_user 让用户从前 {max} 个里选一个，不要猜", { n: res.candidates.length, max: Math.min(ASK_CHOICES_MAX, res.candidates.length) });
}

/** 单个结果最多给模型多少字节（与集成工具一致） */
export const ONTOLOGY_RESULT_BYTES = 64 * 1024;

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false });
const zh = (message: string, params?: Params) => interpolate(message, params);
/** 指标结果里一个数都没有（全是空或 0） */
const emptyResult = (r: { rows?: { value: number | null }[]; total?: { value: number | null } }): boolean => !(r.rows ?? []).some((x) => x.value !== null && x.value !== 0) && (r.total?.value == null || r.total.value === 0);
/** report_ontology_gap 的结果说明（给模型看）：不用特意提「记下了」；本体里确实没有的先说缺什么、怎么补（门槛 C05） */
/** 新种类（缺什么自己提）的结果说明：回答下面系统会写进展，模型不要承诺 */
export const REPORT_SUGGEST_NOTE = zh("已记下。照常回答用户；不要说会补上或已经提给谁——回答下面系统会写这一行");
export const REPORT_GAP_NOTE = zh("已记下。照常回答用户，不用特意提「记下了」这件事；问到的东西本体里确实没有（不只是叫法不同）时，回答或提问之前先说缺什么、怎么补（接入数据或上传表格）");

/**
 * 按 Agent 的绑定装这次运行的本体运行时。没有绑定、全部看不到或都没发布、或者装出来没有任何类型时返回 null（不产生工具、不写摘要）。
 * ctx 是运行内部的 ctx：这里一律去掉 trusted，按运行者本人的权限判断可见性。
 */
export async function loadAgentOntology(ctx: Context, cfg: Pick<AgentConfig, "ontology">): Promise<OntologyRuntime | null> {
  const ids = cfg.ontology?.ids ?? [];
  if (!ids.length) return null;
  const rt = await loadRuntime(asUser(ctx), { ids, actions: cfg.ontology?.actions ?? [] });
  if ((!rt.core && !rt.scenarios.length) || !rt.types.size) return null;
  return rt;
}

/** 指标的叫法（指标口径一致的核对用，shared/ontology/metric-consistency.ts）：全名、标题、同义词、口径；对照口径与变体换成全名 */
export function metricVocab(rt: OntologyRuntime): MetricVocab[] {
  const measureFull = (m: { scope: string }, name: string) => (rt.measures.has(name) ? name : m.scope !== "core" && rt.measures.has(`${m.scope}.${name}`) ? `${m.scope}.${name}` : name);
  const full = (m: { scope: string }, name: string | undefined) => (!name ? undefined : rt.metrics.has(name) ? name : m.scope !== "core" && rt.metrics.has(`${m.scope}.${name}`) ? `${m.scope}.${name}` : name);
  return [...rt.metrics.values()].map((m) => ({
    name: m.name,
    title: m.def.title,
    ...(m.def.synonyms?.length ? { synonyms: m.def.synonyms } : {}),
    perspective: m.def.perspective,
    ...(m.def.counterpart ? { counterpart: full(m, m.def.counterpart) } : {}),
    ...(m.def.variantOf ? { variantOf: full(m, m.def.variantOf) } : {}),
    // 用到的度量（全名）：比率结果里的分子分母和同一度量的简单指标对得上（度量和指标同名，走查 9）
    ...(m.def.measure ? { measure: measureFull(m, m.def.measure) } : {}),
    ...(m.def.numerator ? { numerator: measureFull(m, m.def.numerator) } : {}),
    ...(m.def.denominator ? { denominator: measureFull(m, m.def.denominator) } : {}),
    // 分子分母度量的显示名：卡片标签写度量本身时认它（门槛复跑 H01）
    ...(m.def.numerator && rt.measures.get(measureFull(m, m.def.numerator))?.title ? { numeratorTitle: rt.measures.get(measureFull(m, m.def.numerator))!.title } : {}),
    ...(m.def.denominator && rt.measures.get(measureFull(m, m.def.denominator))?.title ? { denominatorTitle: rt.measures.get(measureFull(m, m.def.denominator))!.title } : {}),
  }));
}

/** 给出访问权的单元：公共本体只按场景依赖装进来时，是绑定的场景；否则就是它自己 */
function grantingUnits(rt: OntologyRuntime, ontologyId?: string): { id: string; title: string }[] {
  const bound = [...(rt.core && rt.coreBound ? [rt.core] : []), ...rt.scenarios];
  if (!ontologyId) return bound;
  if (rt.core && ontologyId === rt.core.id && !rt.coreBound) return rt.scenarios;
  return bound.filter((u) => u.id === ontologyId);
}

/** 执行前：check + 绑定还在 + 运行者还看得到（至少一个给出访问权的单元） */
export async function guard(kit: OntologyToolKit, tc: ToolContext, context: ChordContext, ontologyId?: string, scoped?: OntologyRuntime): Promise<OntologyRuntime> {
  await kit.check(tc, context);
  // 主助手 Kumi 的目录模式（server/ontology/kumi-scope.ts）：这次调用用的是按需装的那一套
  const rt = scoped ?? tc.ontology;
  if (!rt) fail(403, "这个 Agent 没有绑定本体");
  const cfg = (await agentCfgOf(tc));
  // 基准题评估（变更前后对比）用搭建模式跑、不绑定本体：评估配置里的本体就是这次运行的绑定（走查 11 严重 6：两边的 compute_metric 都报「不再绑定」）
  const bound = new Set([...(cfg.ontology?.ids ?? []), ...(tc.ontologyEval ? [tc.ontologyEval.id] : [])]);
  const units = grantingUnits(rt!, ontologyId);
  const stillBound = units.filter((u) => bound.has(u.id));
  if (!stillBound.length) fail(403, "这个 Agent 已经不再绑定本体「{name}」，请重新运行", { name: units[0]?.title ?? "" });
  for (const u of stillBound) {
    try {
      await getOntology(asUser(tc.ctx), u.id);
      return rt!;
    } catch {
      /* 看不到了：试下一个 */
    }
  }
  fail(403, "你已经看不到本体「{name}」了", { name: stillBound[0].title });
}

function typeOrFail(rt: OntologyRuntime, name: string) {
  // 全名、短名、标题、同义词都认；有歧义时报错并列出全名（走查 11 X2）
  const k = pickName(rt.types, name, (x) => [x.title, ...(x.synonyms ?? [])]);
  const t = k ? rt.types.get(k) : undefined;
  if (!t) fail(400, "没有对象类型「{type}」（可以用：{types}）", { type: String(name).slice(0, 80), types: [...rt.types.keys()].join(", ") }, { code: "unknown_type" });
  return t!;
}

/**
 * 这次工具调用的分步进度往哪推：运行事件 tool_progress { callId, items }（只给界面，不进模型上下文、不进工具结果）。
 * 没有运行号（基准评估、单测直接调）时不推
 */
async function progressSend(tc: ToolContext, callId: string): Promise<((items: LiveProgressItem[]) => void) | null> {
  if (!tc.runId || !tc.ctx?.workspaceId || !callId) return null;
  const { emit } = await import("../runtime.ts");
  return (items) => emit(tc.ctx, tc.runId, TOOL_PROGRESS_EVENT, { callId, items });
}

const modeOf = (t: ObjectTypeDef) => (t.origin === "source" ? "live" : "stored");

/** 把字节数超出的结果截短：从 rows 末尾去掉，直到放得下 */
function fitRows<T extends { rows: unknown[] }>(out: T & { truncated?: boolean; note?: string }, note: string): T {
  let text = JSON.stringify(out);
  if (Buffer.byteLength(text) <= ONTOLOGY_RESULT_BYTES) return out;
  const rows = [...out.rows];
  while (rows.length > 1 && Buffer.byteLength(text) > ONTOLOGY_RESULT_BYTES) {
    rows.splice(Math.max(1, Math.floor(rows.length * 0.8)));
    text = JSON.stringify({ ...out, rows });
  }
  return { ...out, rows, truncated: true, note };
}

// ---------------------------------------------------------------- 错误：怎么如实告诉用户、下一步

export function nextText(next: LiveNext | undefined): string {
  if (!next) return "";
  switch (next.kind) {
    case "build_integration":
      return zh("请用户让 Kumi 接入「{platform}」（说「帮我接入 {platform}」即可进入接入数据的搭建，集成标识 {integration}），连接账号后再问", { platform: platformLabel(next.platform, next.integration), integration: next.integration });
    case "build_mcp":
      return zh("请用户让 Kumi 接入「{platform}」（说「接上 {platform}」即可：接的是它官方的 MCP 服务，所有者登录授权一次），接好后再问", { platform: platformLabel(next.platform, next.integration) });
    case "connect":
      if (next.integrationId.startsWith("mcp_")) return zh("把这个 Markdown 链接原样写给用户：[去授权]({url})（不要放进反引号），请工作空间所有者在 MCP 连接页授权后再问", { url: next.connectUrl });
      return zh("把这个 Markdown 链接原样写给用户：[去连接账号]({url})（不要放进反引号），请用户连接自己的账号后再问", { url: next.connectUrl });
    case "add_actions":
      return zh("请用户让 Kumi 给集成「{integration}」补上标准读动作 {actions}（在这个集成上补，不另建）", { integration: next.name || next.integration, actions: next.actions.join(", ") });
    case "fix_integration":
      if (next.integrationId.startsWith("mcp_")) return zh("请工作空间所有者在 MCP 连接页对「{integration}」点「连接测试」刷新工具清单（要用「{action}」），再问", { integration: next.integration, action: next.action });
      return zh("请用户让 Kumi 检查集成「{integration}」的动作「{action}」", { integration: next.integration, action: next.action });
    case "settings":
      return zh("请有编辑权限的人在本体设置里填上「{setting}」", { setting: next.setting });
    case "retry":
      return zh("稍后再试");
  }
}

/**
 * 把本体层的 ApiError 换成给模型的说明（code 不变）。有下一步（缺集成、没连接、缺设置……）时，文字末尾另起一行
 * 「[next] [...]」放结构化的下一步（shared/ontology/step-next.ts）：会话步骤的「去填写」「去连接」按 kind 出按钮，不匹配句子。
 */
export function explain(e: unknown): never {
  if (e instanceof ExprError) fail(400, e.message, e.params, { code: "bad_query" });
  if (!(e instanceof ApiError)) throw e;
  const d = (e.details ?? {}) as Record<string, any>;
  const nexts = uniqueNexts([d.next, ...((d.sources as LiveSourceReport[] | undefined) ?? []).map((s) => s.error?.next)]);
  try {
    explainText(e, d);
  } catch (x) {
    if (x instanceof ApiError) x.message += nextTrailer(nexts);
    throw x;
  }
}

function explainText(e: ApiError, d: Record<string, any>): never {
  const reason = e.message;
  switch (e.code) {
    case "metric_unavailable": {
      const cp = d.counterpart as { name: string; title: string; available?: boolean } | undefined;
      // 要先同步到 Kumi（S 按需同步）：出同步确认卡（sync_data），或改用能算的对照口径并告诉用户可以同步
      const sync = d.sync as { types: { name: string; title: string; status: string }[] } | undefined;
      if (sync?.types?.length) {
        const types = sync.types.map((x) => `「${x.title}」`).join("");
        const call = zh("调用 sync_data（metric 写「{metric}」，question 照抄用户原来的问题）出确认卡，用户确认后才开始同步", { metric: String(d.metric ?? "") });
        if (sync.types.some((x) => x.status === "backfilling") && sync.types.every((x) => x.status === "backfilling" || x.status === "ready"))
          fail(400, "{reason}。告诉用户{types}正在同步、第一段还没好，过一两分钟再问；不要再调 sync_data，也不要用别的数字冒充它", { reason, types }, { code: e.code, details: d });
        if (cp && cp.available !== false)
          fail(400, "{reason}（要同步：{types}）。现在可以改用「{title}」（{name}）算，并在回答里写明那是另一个口径；同时用一句话告诉用户这个口径要先把这些数据同步到 Kumi，用户要的话{call}", { reason, types, title: cp.title, name: cp.name, call }, { code: e.code, details: d });
        fail(400, "{reason}（要同步：{types}）。不要用别的数字冒充它：{call}；同时用一句话告诉用户为什么要先同步", { reason, types, call }, { code: e.code, details: d });
      }
      if (cp && cp.available !== false)
        fail(400, "{reason}。如实告诉用户这个指标现在算不了和原因，不要用别的数字冒充它；可以改用「{title}」（{name}）算，并在回答里写明那是另一个口径", { reason, title: cp.title, name: cp.name }, { code: e.code, details: d });
      fail(400, "{reason}。如实告诉用户这个指标现在算不了和原因，不要用别的数字冒充它", { reason }, { code: e.code, details: d });
    }
    case "unknown_metric":
      fail(400, "{reason}。可以用的指标：{list}", { reason, list: ((d.available as string[]) ?? []).join(", ") }, { code: e.code, details: d });
    case "integration_missing":
      fail(409, "{reason}。告诉用户这份数据的来源还没有接入，现在查不了。下一步：{next}", { reason, next: nextText(d.next) }, { code: e.code, details: d });
    case "integration_not_connected":
      fail(409, "{reason}。告诉用户还没有连接这个来源的账号，现在查不了。下一步：{next}", { reason, next: nextText(d.next) || zh("请用户到「连接与能力 → 系统集成」里连接，然后再问") }, { code: e.code, details: d });
    case "setup_required":
      // 连接是好的，卡在平台那边的权限 / 开通（修法原文给模型照说，代码复核 Important 1）
      fail(409, "连接是好的，但现在查不了：{reason}。把这条修法原样告诉用户（谁去哪里改什么），改好后再问；不要说「还没连接」，也不要编数字", { reason: zh(reason, e.params) }, { code: e.code, details: d });
    case "live_failed": {
      const sources = ((d.sources as LiveSourceReport[]) ?? []).filter((s) => s.error).map((s) => `${s.label || s.integration}：${zh(s.error!.message, s.error!.params)}${s.error!.next ? "（" + nextText(s.error!.next) + "）" : ""}`);
      fail(502, "实时查询失败：{sources}。如实告诉用户这次没取到数据和原因，不要编数字", { sources: sources.join("；") || reason }, { code: e.code, details: d });
    }
  }
  throw e;
}

// ---------------------------------------------------------------- 结果里的说明

function liveNotes(r: {
  truncated: boolean;
  rows: number;
  through?: string;
  reason?: LiveStop;
  ratio?: number | null;
  failed?: LiveFailed[];
  /** 不完整时叫模型自己再取一次用哪个工具 */
  tool: "compute_metric" | "query_objects";
  sourceErrors?: { label: string; message: string; next?: LiveNext }[];
}): string[] {
  const out: string[] = [];
  // 有块重试后仍没取到（平台超时 / 报错）：如实说不全、不当完整数据，模型可以自己再取一次补齐；不叫用户缩小范围、分账户或去改集成
  if (r.truncated && r.reason === "partial") {
    const w = r.failed?.length ? partialWarning(r.failed) : null;
    out.push(
      zh("{partial}. Say plainly in your answer that the result is incomplete (only the fetched part is counted); don't answer as if the data were complete. The platform times out now and then: you can call {tool} once more yourself to fill the gap. Don't suggest the user narrow the date range, fetch per account or change the integration", {
        partial: w ? zh(w.message, w.params) : zh("结果不完整：有一部分数据这次没取到，数字偏小"),
        tool: r.tool,
      }),
    );
  } else if (r.truncated) {
    // 按停下的原因写：到时限是平台响应慢（系统已经按天并行取、放宽了时限），缩小范围不一定更快，不要叫用户缩小日期范围或加筛选
    if (r.reason === "deadline")
      out.push(
        r.ratio
          ? zh("Incomplete result: the platform was slow and only about {percent} of the data ({rows} rows) came back in time. In your answer, say the numbers are understated (only the fetched part is counted) because the platform was slow; don't suggest narrowing the date range or adding filters; you can suggest asking again later", { percent: `${Math.round(r.ratio * 100)}%`, rows: r.rows })
          : zh("Incomplete result: the platform was slow and only {rows} rows came back in time. In your answer, say the numbers are understated (only the fetched part is counted) because the platform was slow; don't suggest narrowing the date range or adding filters; you can suggest asking again later", { rows: r.rows }),
      );
    else
      out.push(
        r.through
          ? zh("Truncated result: the data exceeds the live query limit and only covers up to {through}. In your answer, say the numbers are understated (only the fetched part is counted), and suggest narrowing the date range or adding filters", { through: r.through })
          : zh("Truncated result: the data exceeds the live query limit and only {rows} rows were fetched. In your answer, say the numbers are understated (only the fetched part is counted), and suggest narrowing the date range or adding filters", { rows: r.rows }),
      );
  }
  for (const s of r.sourceErrors ?? []) out.push(zh("Source \"{source}\" failed this time ({reason}); the result doesn't include it. Say so in your answer.{next}", { source: s.label, reason: s.message, next: s.next ? " Next step: " + nextText(s.next) : "" }).trim());
  return out;
}

/** 排名结果给模型的说明：照 rows 的顺序与 rank 写，卡片 $ref 引用排好序的行，合计用 topTotal、不要自己加 */
function rankingNotes(r: { order: "asc" | "desc"; limit?: number; of: number; unranked: number; ties?: RankTies }, n: number, total: boolean, sampled = false): string[] {
  const out = [
    r.order === "asc"
      ? zh("rows are already sorted from lowest to highest (rank is the position, 1 = lowest); {of} groups in total, {n} listed here. Answer in the order of rows and their rank; in the card, $ref the sorted rows. Don't re-sort or pick rows yourself", { of: r.of, n })
      : zh("rows are already sorted from highest to lowest (rank is the position, 1 = highest); {of} groups in total, {n} listed here. Answer in the order of rows and their rank; in the card, $ref the sorted rows. Don't re-sort or pick rows yourself", { of: r.of, n }),
  ];
  // 给模型的说明用中性英文（真实复测 r14：西语卡片的合计行照抄成「合计 de las 3」）
  if (total) out.push(zh("The total of these {n} is in topTotal (numerators and denominators summed, then divided): in the card use { \"$ref\": \"<this call's id>#/topTotal/value\" }; don't add them up yourself", { n }));
  if (r.ties)
    out.push(
      zh("Tie: {total} groups have the value {value} (every rank from {rank} on), and only {shown} of them are listed here (ties are taken by volume, largest first). Your answer must mention the tie, e.g. \"{total} have {value}; these are the {shown} with the most spend\"; don't imply these are the only ones", {
        value: r.ties.value,
        total: r.ties.total,
        rank: r.ties.firstRank,
        shown: r.ties.shown,
      }),
    );
  // 只比了有意义的样本时，没有值的（没有花费）已经写进 sample.say 那一句，不再单说一遍（三处数字对不上，评审 P1-6）
  if (r.unranked && !sampled) out.push(zh("{k} groups have no value (e.g. no spend, or a zero denominator) and are not ranked{tail}; mention this in one sentence in your answer", { k: r.unranked, tail: r.limit ? "" : zh(" (they are listed last)") }));
  return out;
}

export function metricAnswerNotes(r: MetricResult): string[] {
  const out: string[] = [];
  // 比率、派生指标（ROAS、CPA）取不全时不一定偏小：只是按取到的部分算的（真实模型走查 10-16）；合计类才是偏小
  const share = r.metric.type !== "simple";
  // 平台报的提醒原文（{partial}）是中文，要求回答里说明的那句是中性英文（WP19）
  // i18n-ignore：给模型看的说明；两个正则只认服务端自己写的固定说法（结构：不看用户的话；没命中只会让比率照合计类说「偏小」，测试 lang-wp19-answer-notes 锁住）
  const shareText = (x: string) =>
    share
      ? x
          .replace(/数字偏小/g, "比率只按取到的部分算、可能和全量有出入（不一定偏小，不要说偏小）")
          .replace(/the numbers are understated/g, "the ratio only covers the fetched part and may differ from the full data (not necessarily lower; don't call it understated)")
      : x;
  out.push(
    ...liveNotes({
      truncated: r.truncated,
      rows: r.coverage?.rows ?? 0,
      through: r.coverage?.through,
      reason: r.coverage?.reason,
      ratio: r.coverage?.ratio,
      failed: r.coverage?.failed,
      tool: "compute_metric",
      sourceErrors: (r.sourceErrors ?? []).map((s) => ({ label: s.source, message: zh(s.message, s.params), next: s.next })),
    }).map(shareText),
  );
  // 读的是同步数据、还没覆盖整段（S 按需同步）：期间已收到都覆盖的那段，如实说只算了哪天起、预计多久回填完
  if (r.sync) {
    const minutes = r.sync.etaSeconds ? Math.max(1, Math.round(r.sync.etaSeconds / 60)) : null;
    out.push(
      r.sync.status === "backfilling"
        ? zh("{types} is still being backfilled into Kumi, so only {from}–{to} was computed (period in the result), not the whole period the user asked for. Say so plainly and give the numbers as covering {from}–{to} only{eta}; don't present them as the full period", {
            types: r.sync.types.join(", "),
            from: r.sync.coveredFrom,
            to: r.period.to,
            eta: minutes ? `; the backfill should finish in about ${minutes} minutes` : "",
          })
        : zh("Only data from {from} on is synced into Kumi ({types}), so only {from}–{to} was computed. Say so in your answer; to cover the earlier part, call sync_data with since set to the start of the period the user asked for", { types: r.sync.types.join(", "), from: r.sync.coveredFrom, to: r.period.to }),
    );
  }
  if (r.totals?.length) out.push(zh("数据里有多个币种，已按币种分行（totals），没有跨币种合计：按币种分别报，不要自己相加或换算"));
  if (r.counterpart?.unavailable) out.push(zh("对照指标「{title}」算不了：{reason}", { title: r.counterpart.title, reason: zh(r.counterpart.unavailable.message, r.counterpart.unavailable.params) }));
  return out;
}

// ---------------------------------------------------------------- 参数

const periodSchema = Type.Unsafe<Period>({
  description: '期间：{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" }（含两端，按本体时区），或预设 today / yesterday / last_7_days / last_14_days / last_30_days / last_90_days / this_week / last_week / this_month / last_month。用户说「上周」用 last_week（上一个自然周，按本体的一周起始日），说「最近 7 天」才用 last_7_days',
  anyOf: [{ type: "string" }, { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] }],
});
/**
 * 期间的声明（WP8）：预设期间的性质（自然周 / 滚动）与「用户说没说时间」都由服务端从预设推出，模型不写。
 * 模型只在传具体日期时写 periodQuote（用户原话里说那段时间的字），自己补默认期间时写 defaultPeriod（取数为 0 时才提醒「多半是时段不对」）。
 */
const enumOf = <T extends string>(values: readonly T[], description?: string) => Type.Unsafe<T>({ type: "string", enum: [...values], ...(description ? { description } : {}) });
const periodQuoteSchema = Type.String({ description: "With {from,to}: user's words for it" });
const defaultPeriodSchema = Type.Boolean({ description: "User named no time" });
const whereSchema = Type.Unsafe<Record<string, unknown>>({
  type: "object",
  description: '条件，全部是「且」：{ "属性": 值 }（等于）或 { "属性": { "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "contains" | "in" | "empty": 值 } }。类型有负责人时可以按负责人筛：{ "owner": "me" }（用户自己负责的，同 owner == me()）、{ "owner": "成员名字或邮箱" }、{ "owner": null }（还没有负责人）',
  additionalProperties: true,
});
const describeParams = Type.Object({
  type: Type.Optional(Type.String({ description: "对象类型名（看属性、关系、验证规则、业务说明与 AI 指令、来源）" })),
  metric: Type.Optional(Type.String({ description: "指标名（看完整口径、度量、可按的维度、版本、能不能算）" })),
  link: Type.Optional(Type.String({ description: "关系名" })),
  action: Type.Optional(Type.String({ description: "动作名" })),
  q: Type.Optional(Type.String({ maxLength: 80, description: "不带 type / metric / link / action 时按关键词筛概览（名字、标题、同义词、说明）" })),
  page: Type.Optional(Type.Integer({ minimum: 1, maximum: 50, description: "概览只列名字时翻第几页" })),
});
const resolveParams = Type.Object({
  text: Type.String({ description: "用户说的叫法，例如「双 11」「订单 #1001」" }),
  type: Type.Optional(Type.String({ description: "限定对象类型（不写时按文字里的类型词或全部类型找）" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "最多几个候选，默认 5" })),
  context: Type.Optional(Type.String({ description: `用户的原话（最多 ${RESOLVE_CONTEXT_MAX} 字），用来分辨同名对象，例如「Meta 上的品牌词花了多少」` })),
  featured: Type.Optional(Type.Boolean({ description: "User means the featured item" })),
  scope: Type.Optional(enumOf(SCOPES, "all_variants: all same-name items")),
});
const queryParams = Type.Object({
  type: Type.String({ description: "对象类型名" }),
  where: Type.Optional(whereSchema),
  period: Type.Optional(periodSchema),
  sort: Type.Optional(Type.String({ description: "排序属性，降序在前面加 -" })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: QUERY_MAX_LIMIT, description: `一页几行，默认 ${QUERY_DEFAULT_LIMIT}` })),
  cursor: Type.Optional(Type.String({ description: "上一页结果里的 nextCursor（只有团队维护的类型能翻页）" })),
  select: Type.Optional(Type.Array(Type.String(), { maxItems: 40, description: "只返回这些属性（_oid 总会带上）" })),
  segment: Type.Optional(Type.String({ description: "只查这个分群里的对象（分群名；resolve_entity 命中分群时给的 _oid 去掉「segment:」前缀就是它）" })),
  include: Type.Optional(
    Type.Array(Type.Object({ link: Type.String({ description: "关系名" }), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 50 })) }), { maxItems: 3, description: "沿关系带出相连的对象（一跳）" }),
  ),
});
const metricParams = Type.Object({
  metric: Type.String({ description: "指标名（也可以写标题或同义词）" }),
  period: periodSchema,
  periodQuote: Type.Optional(periodQuoteSchema),
  defaultPeriod: Type.Optional(defaultPeriodSchema),
  groupBy: Type.Optional(Type.Array(Type.String(), { maxItems: 3, description: "按哪些维度分组（指标的「可按」里列出的，例如 platform、campaign、marketing_initiative、date）" })),
  grain: Type.Optional(Type.Union([Type.Literal("day"), Type.Literal("week"), Type.Literal("month")], { description: "按 date 分组时的粒度" })),
  filters: Type.Optional(
    Type.Unsafe<Record<string, unknown>>({ type: "object", additionalProperties: true, description: '筛选：{ "platform": "meta" }，{ "marketing_initiative": "<resolve_entity 给的 _oid>" }，{ "segment": "<分群名>" }（只算这个分群里的对象），或对度量类型属性的条件；{ "featured": true } = 主推那件（任何语言）' }),
  ),
  compare: Type.Optional(
    Type.Union([Type.Literal("previous_period"), Type.Literal("counterpart")], {
      description:
        "previous_period 和上一期比：上一期的日期由服务端换算（last_week 的上一期就是上上周），每行带 previous、diff、direction（按天时第 i 天对上一期第 i 天，带 previousDate）。两期对比（某一期和它的上一期）写这一期的 period + compare: previous_period（this_week 对上周的同几天），不要自己换算上一期的日期再算一次；counterpart 和对照口径比",
    }),
  ),
  having: Type.Optional(
    Type.Object(
      { op: Type.Union([Type.Literal(">"), Type.Literal(">="), Type.Literal("<"), Type.Literal("<=")]), value: Type.Number() },
      { description: "只留下值满足条件的分组（「上个月买超过 1000 的会员」写 groupBy 会员 + { op: \">\", value: 1000 }），按值从高到低排；列名单用它，不要自己从 rows 里挑" },
    ),
  ),
  order: Type.Optional(
    Type.Union([Type.Literal("asc"), Type.Literal("desc")], {
      description: "排名问题按值排序（要 groupBy）：asc 从低到高（要值最小的几个），desc 从高到低（要值最大的几个）。值为空（例如没有花费）的分组不参与排名、排在最后",
    }),
  ),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, description: "排名只要前几个（配合 order；要前 N 个写 N）：rows 只留前 N 个、带名次 rank，并给这 N 个的合计 topTotal" })),
  sample: Type.Optional(Type.Literal("all", { description: "比率指标排名 / 筛选时默认只比较有意义的分组（分子不为 0、分母够量，结果的 sample 写明排除了什么）；只有用户明确要求把排除的也算进来（包括没有转化的）时写 \"all\"，同时写 sampleQuote" })),
  sampleQuote: Type.Optional(Type.String({ description: "With sample \"all\": the user's words asking to include them, copied exactly from their message" })),
  scope: Type.Optional(enumOf(SCOPES, "all_variants: all same-name items")),
  part: Type.Optional(enumOf(METRIC_PARTS, "Ratio part → part.value")),
  threshold: Type.Optional(
    Type.Object({ cmp: enumOf(THRESHOLD_CMPS), value: Type.Number() }, { description: "Count groups meeting it" }),
  ),
  basis: Type.Optional(
    // 只用最简单的 schema 形状（字符串数组）：模型服务商按 schema 约束生成时，anyOf（字符串或数组）会让一些上游直接报 500
    Type.Array(Type.String(), { description: "Only if user named it: basis full names" }),
  ),
  basisQuote: Type.Optional(Type.String({ description: "User's words naming basis" })),
  basisAsset: Type.Optional(Type.String({ description: "User asks for a standard written in this asset (id, read it this run)" })),
  rememberQuote: Type.Optional(Type.String({ description: "User's words asking to keep it from now on" })),
});

// ---------------------------------------------------------------- describe_ontology

export type DescribeArgs = { type?: string; metric?: string; link?: string; action?: string; q?: string; page?: number };

/** 测试用：describe_ontology 的细节（不经过工具外壳） */
export const describeForTests = (ctx: Context, rt: OntologyRuntime, p: DescribeArgs) => describe(ctx, rt, p);

/**
 * 指标能不能算（describe 的细节）：要先同步的指标按同步状态说（S 按需同步）——都同步了就能算、读同步数据；
 * 还没同步时告诉模型怎么走（照样调 compute_metric 看要同步什么，再用 sync_data 出确认卡），不要拆开自己算
 */
async function syncAvailability(ctx: Context, rt: OntologyRuntime, m: RuntimeMetric): Promise<{ available: boolean; reason?: string; howToCompute?: string }> {
  const d = m.def;
  const needs = syncNeeds(rt, m);
  if (!needs.length) return { available: d.availability?.live !== false && !d.attribution, ...(d.availability?.reason ? { reason: zh(d.availability.reason) } : {}) };
  const { syncCoverage } = await import("./sync.ts");
  const covs = ctx.workspaceId ? await Promise.all(needs.map((n) => syncCoverage(ctx.workspaceId, n))) : needs.map(() => null);
  if (covs.every((c) => c?.coveredFrom)) return { available: true, howToCompute: zh("Computed from data synced to Kumi ({types}); call compute_metric as usual", { types: needs.map((n) => rt.types.get(n)?.title || n).join(", ") }) };
  return {
    available: false,
    reason: zh(STORAGE_REASON),
    howToCompute: zh("Needs {types} synced to Kumi first. Call compute_metric for \"{name}\" anyway (it says what needs syncing), then call sync_data (metric \"{name}\", question = the user's own question) to show the sync confirmation card. Don't compute its parts separately and combine them yourself", { types: needs.map((n) => rt.types.get(n)?.title || n).join(", "), name: m.name }),
  };
}

async function describe(ctx: Context, rt: OntologyRuntime, p: DescribeArgs) {
  const ontologyOf = (id: string) => {
    const u = id === rt.core?.id ? rt.core : rt.scenarios.find((s) => s.id === id);
    return u ? { id: u.id, title: u.title, layer: u.layer, v: u.v } : { id };
  };
  if (p.type) {
    const t = typeOrFail(rt, p.type);
    const cat = catalogOf(rt);
    const links = [...rt.links.values()].filter((l) => l.fromType === t.name || l.toType === t.name);
    const extensions = rt.scenarios.flatMap((s) => (cat.extensions.get(s.id)?.get(t.name) ?? []).filter((x) => !x.retired).map((x) => ({ scenario: s.slug, name: x.name, title: x.title, type: x.type })));
    return {
      ontology: ontologyOf(t.ontologyId),
      type: {
        name: t.name,
        title: t.title,
        ...(t.synonyms?.length ? { synonyms: t.synonyms } : {}),
        ...(t.description ? { description: t.description } : {}),
        kind: t.kind,
        mode: modeOf(t),
        primaryKey: t.primaryKey,
        titleProperty: t.titleProperty,
        ...(t.timeProperty ? { timeProperty: t.timeProperty } : {}),
        properties: t.properties
          .filter((x) => !x.retired)
          .map((x) => ({
            name: x.name,
            title: x.title,
            type: x.type,
            ...(x.description ? { description: x.description } : {}),
            ...(x.synonyms?.length ? { synonyms: x.synonyms } : {}),
            ...(x.options?.length ? { options: x.options.map((o) => o.value) } : {}),
            ...(x.required ? { required: true } : {}),
            ...(x.currency ? { currency: x.currency } : {}),
            ...(x.pii && x.pii !== "none" ? { pii: x.pii } : {}),
          })),
        ...(t.sources?.length ? { sources: [...new Set(t.sources.map((s) => platformLabel(s.pack?.platform, s.integration)))] } : {}),
        // 负责人（P1 N2）：怎么定的（句子）；按负责人筛用 where: { owner: "me" }
        ...(t.owner ? { owner: await ownerText(ctx, rt, t) } : {}),
      },
      links: links.map((l) => ({ name: l.name, title: l.title, inverseTitle: l.inverseTitle, from: l.fromType, to: l.toType, cardinality: l.cardinality, basis: l.basis })),
      constraints: cat.rules.filter((r) => r.on === t.name).map((r) => ({ name: r.name, kind: r.kind, severity: r.severity, message: r.message, ...(r.def?.check ? { check: r.def.check } : {}) })),
      guidance: guidanceOn(rt, t.name),
      ...(extensions.length ? { extensions } : {}),
      metrics: [...rt.measures.values()].filter((m) => m.onType === t.name).map((m) => m.fullName),
    };
  }
  if (p.metric) {
    let m;
    try {
      m = findMetric(rt, p.metric);
    } catch (e) {
      explain(e);
    }
    const d = m!.def;
    const measures = [d.measure, d.numerator, d.denominator].filter((x): x is string => !!x);
    const ms = measures.map((n) => [...rt.measures.values()].find((x) => x.name === n || x.fullName === n)).filter((x): x is RuntimeMeasure => !!x);
    const base = ms[0];
    /** 度量带上标题：作用于的类型、属性、按哪个时间归属（回答里用标题，不用英文名） */
    const withTitles = (x: RuntimeMeasure) => {
      const ty = rt.types.get(x.onType);
      const propTitle = (p: string | null | undefined) => (p ? (ty?.properties.find((q) => q.name === p)?.title ?? p) : undefined);
      const time = x.time ?? ty?.timeProperty ?? null;
      return { ...x, onTitle: ty?.title ?? x.onType, ...(x.property ? { propertyTitle: propTitle(x.property) } : {}), ...(time ? { timeTitle: propTitle(time) } : {}) };
    };
    return {
      ontology: ontologyOf(m!.ontologyId),
      metric: {
        ...d,
        name: m!.name,
        version: d.version ?? m!.v,
        perspectiveLabel: perspectiveLabel({ perspective: d.perspective, scope: m!.scope, scenarioTitle: m!.scenarioTitle, variantLabel: d.variantLabel }),
        scope: m!.scope,
        ...(m!.scenarioTitle ? { scenarioTitle: m!.scenarioTitle } : {}),
        ...(await syncAvailability(ctx, rt, m!)),
        // 维度的标题：回答里写标题，不写英文名（走查 8：回答里出现 publish_date）
        ...(d.dimensions?.length && base ? { dimensionTitles: Object.fromEntries(d.dimensions.map((x) => [x, dimensionTitle(rt, base.onType, x)])) } : {}),
        // 每个维度按什么拆（「商品」每件一行、同名的也分开；「商品名称」同名的合成一行）：问「各颜色 / 每件」时选对维度（真实复测 r5 q4b）
        ...(d.dimensions?.length && base ? { dimensionGuide: Object.fromEntries(d.dimensions.flatMap((x) => { const how = dimensionHow(rt, base.onType, x); return how ? [[x, how]] : []; })) } : {}),
      },
      measures: ms.map(withTitles),
    };
  }
  if (p.link) {
    const lk = pickName(rt.links, p.link, (x) => [x.title]);
    const l = lk ? rt.links.get(lk) : undefined;
    if (!l) fail(400, "没有关系「{name}」", { name: p.link.slice(0, 80) }, { code: "unknown_link" });
    return { ontology: ontologyOf(l!.ontologyId), link: { ...l, ontologyId: undefined } };
  }
  if (p.action) {
    // 也认工具名（onto_pause_campaign）与标题：模型常照工具名来查（门槛 E01：查不到就说「没有绑定」而放弃）
    const want = p.action.replace(/^onto_/, "");
    const a =
      rt.actions.get(p.action) ??
      rt.actions.get(want) ??
      [...rt.actions.values()].find((x) => x.name.endsWith("." + want) || x.name.replace(/\./g, "_") === want || x.title === p.action);
    if (!a)
      fail(400, "这套本体里没有动作「{name}」。可以用的动作：{list}", { name: p.action.slice(0, 80), list: [...rt.actions.values()].map((x) => `${x.title}（${x.name}）`).slice(0, 12).join("、") || "无" }, { code: "unknown_action" });
    return { ontology: ontologyOf(a!.ontologyId), action: { ...a, ontologyId: undefined } };
  }
  // 概览：有体积上限（按需加载：目录常驻，细节按需）
  return describeOverview(ctx, rt, { q: p.q, page: p.page });
}

function guidanceOn(rt: OntologyRuntime, type: string) {
  const out: { name: string; text: string }[] = [];
  for (const u of [...(rt.core ? [rt.core] : []), ...rt.scenarios])
    for (const g of u.def.guidance ?? []) {
      const on = g.on ? (u.layer === "core" ? g.on : rt.types.has(`${u.slug}.${g.on}`) ? `${u.slug}.${g.on}` : g.on) : null;
      if (on === type) out.push({ name: g.name, text: g.text });
    }
  return out;
}

/** 概览里条目合计不超过这个数时，每条带一句话（类型带对象数）；超过时只列名字与每类数量、翻页 */
export const OVERVIEW_FULL_MAX = 60;
/** 只列名字时每页最多几条（各类合计） */
export const OVERVIEW_PAGE_SIZE = 150;
/** 概览（JSON）的体积上限（字符） */
export const OVERVIEW_MAX_CHARS = 16_000;

type OverviewItem = { kind: "types" | "links" | "metrics" | "segments" | "actions"; name: string; title: string; hay: string[]; full: () => Promise<Record<string, unknown>> | Record<string, unknown> };

/**
 * describe 不带 type / metric / link / action 时的概览（Agent 的 describe_ontology、应用搭建（Kumi）、kumi.ontology.describe() 共用）。
 * 按需加载（用户 2026-10-11）：像 skill 一样目录常驻、细节按需——
 * - 条目合计 ≤ OVERVIEW_FULL_MAX：每条是名字、标题 + 一句话（说明的第一句；类型带方式与对象数，指标带版本、能不能算）；
 * - 更多：只列名字与标题，counts 是每类数量，按 OVERVIEW_PAGE_SIZE 翻页（page），note 写明怎么筛、怎么看细节；
 * - q：按名字、标题、同义词、说明（规范化后包含）筛，筛完再按上面两档。可按的维度、属性、口径都在带参数的 describe 里。
 */
export async function describeOverview(ctx: Context, rt: OntologyRuntime, p: { q?: string; page?: number } = {}) {
  const sentence = (d?: string) => firstSentence(d);
  const one = (d?: string) => (sentence(d) ? { summary: sentence(d) } : {});
  const items: OverviewItem[] = [];
  const byName = <T extends { name: string }>(xs: Iterable<T>) => [...xs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const t of byName(rt.types.values()))
    items.push({
      kind: "types",
      name: t.name,
      title: t.title,
      hay: [t.name, t.title, ...(t.synonyms ?? []), t.description ?? ""],
      full: async () => {
        const count = t.origin === "native" ? await countObjects(asUser(ctx), rt, t.name).catch(() => undefined) : undefined;
        return { name: t.name, title: t.title, mode: modeOf(t), ...one(t.description), ...(count !== undefined ? { count } : {}) };
      },
    });
  for (const m of byName(rt.metrics.values()))
    items.push({
      kind: "metrics",
      name: m.name,
      title: m.def.title,
      hay: [m.name, m.def.title, ...(m.def.synonyms ?? []), m.def.description ?? ""],
      full: () => ({ name: m.name, title: m.def.title, version: m.def.version ?? m.v, ...one(m.def.description), ...(m.def.availability?.live === false || m.def.attribution ? { available: false } : {}) }),
    });
  for (const g of byName(rt.segments?.values() ?? []))
    items.push({ kind: "segments", name: g.name, title: g.def.title, hay: [g.name, g.def.title, ...(g.def.synonyms ?? []), g.def.description ?? ""], full: () => ({ name: g.name, title: g.def.title, on: g.on, summary: segmentText(rt, g), ...(g.def.availability?.live === false ? { available: false } : {}) }) });
  for (const l of byName(rt.links.values())) items.push({ kind: "links", name: l.name, title: l.title, hay: [l.name, l.title, l.inverseTitle ?? "", l.description ?? ""], full: () => ({ name: l.name, title: l.title, from: l.fromType, to: l.toType }) });
  for (const a of byName(rt.actions.values())) items.push({ kind: "actions", name: a.name, title: a.title, hay: [a.name, a.title, a.description ?? ""], full: () => ({ name: a.name, title: a.title, ...one(a.description) }) });

  const q = normalizeText(p.q ?? "");
  const hits = q ? items.filter((i) => i.hay.some((h) => h && normalizeText(h).includes(q))) : items;
  const kinds = ["types", "links", "metrics", "segments", "actions"] as const;
  const counts = Object.fromEntries(kinds.map((k) => [k, hits.filter((i) => i.kind === k).length])) as Record<(typeof kinds)[number], number>;
  const full = hits.length <= OVERVIEW_FULL_MAX;
  const pages = full ? 1 : Math.max(1, Math.ceil(hits.length / OVERVIEW_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(p.page ?? 1)), pages);
  const shown = full ? hits : hits.slice((page - 1) * OVERVIEW_PAGE_SIZE, page * OVERVIEW_PAGE_SIZE);
  const lists: Record<string, Record<string, unknown>[]> = Object.fromEntries(kinds.map((k) => [k, []]));
  for (const i of shown) lists[i.kind].push(full ? await i.full() : { name: i.name, title: i.title });
  const out = {
    ontology: {
      ...(rt.core ? { core: { id: rt.core.id, title: rt.core.title, v: rt.core.v, bound: rt.coreBound, ...one(rt.core.def.description) } } : {}),
      scenarios: rt.scenarios.map((s) => ({ id: s.id, slug: s.slug, title: s.title, v: s.v, ...one(s.def.description) })),
      timezone: rt.settings.timezone,
      currency: rt.settings.currency,
    },
    detail: full ? ("summary" as const) : ("names" as const),
    counts,
    page,
    pages,
    ...(q ? { q: p.q } : {}),
    ...lists,
    note: full
      ? zh("细节按需看：带 type / metric / link / action 之一看那一项（属性、口径、可按的维度、参数）。")
      : zh("本体较大，这里只列名字（第 {page} / {pages} 页，共 {n} 条）：带 q 按关键词筛（命中少时每条带一句话），带 type / metric / link / action 看细节，page 翻页。", { page, pages, n: hits.length }),
  };
  return out;
}

/** 分群的一句话（中文，给模型看） */
function segmentText(rt: OntologyRuntime, g: RuntimeSegment): string {
  const u = g.ontologyId === rt.core?.id ? rt.core : rt.scenarios.find((x) => x.id === g.ontologyId);
  return segmentSentence(g.def, { def: u?.def ?? { types: [], links: [], constraints: [], guidance: [], measures: [], metrics: [], actions: [] }, core: u?.layer === "scenario" ? (rt.core?.def ?? null) : null }, "zh");
}

// ---------------------------------------------------------------- query_objects

type QueryArgs = { type: string; where?: Record<string, unknown>; period?: Period; periodKind?: FetchDeclared["periodKind"]; sort?: string; limit?: number; cursor?: string; select?: string[]; include?: { link: string; limit?: number }[]; segment?: string };

/** where 只按编号筛（{ _oid: "<编号>" } 或 { _oid: { in: [...] } }）时的编号；别的写法 null */
function oidsIn(where: unknown): string[] | null {
  const v = where && typeof where === "object" && !Array.isArray(where) ? (where as Record<string, unknown>)._oid : undefined;
  const list = typeof v === "string" ? [v] : v && typeof v === "object" && Array.isArray((v as { in?: unknown }).in) ? (v as { in: unknown[] }).in : null;
  return list?.length && list.every((x): x is string => typeof x === "string") ? [...new Set(list)] : null;
}
/** 主键各属性取 in（组合主键各自 in，再按 _oid 精确匹配；与 objectsByIds 同一写法） */
function pkIn(primaryKey: string[], keys: Record<string, unknown>[]): Record<string, unknown> {
  const where: Record<string, unknown> = {};
  for (const k of primaryKey) {
    const vals = [...new Set(keys.map((x) => x[k]).filter((v) => v !== undefined && v !== null && v !== ""))];
    if (vals.length) where[k] = { in: vals.slice(0, 500) };
  }
  return where;
}

async function query(ctx: Context, rt: OntologyRuntime, p: QueryArgs, signal?: AbortSignal, userText?: string) {
  // 期间声明和预设一致（审计 #59：用户说「上周」就是 last_week，不由服务端从原话改期间）
  const bad = fetchDeclaredErrors({ period: p.period, periodKind: p.periodKind });
  if (bad.length) throw new DeclaredRefusal(bad);
  const t = typeOrFail(rt, p.type);
  p = { ...p, type: t.name };
  const limit = Math.max(1, Math.min(QUERY_MAX_LIMIT, Math.floor(p.limit ?? QUERY_DEFAULT_LIMIT)));
  const user = asUser(ctx);
  // 负责人（P1 N2）：where 里的 owner 可以写成员名字或邮箱
  if (p.where) p = { ...p, where: await ownerWhereByName(user, p.where) };
  const ontology = { id: t.ontologyId, v: (t.ontologyId === rt.core?.id ? rt.core?.v : rt.scenarios.find((s) => s.id === t.ontologyId)?.v) ?? 0 };
  const notes: string[] = [];
  const liveNexts: unknown[] = [];
  let rows: Record<string, unknown>[];
  let out: Record<string, unknown>;
  // 分群（P1 N1）：先算出命中的对象，团队维护的按 _oid 筛，实时的取回来后再筛
  let seg: { name: string; title: string; v: number; count: number; truncated: boolean; ids: Set<string> } | null = null;
  if (p.segment) {
    const def = findSegment(rt, p.segment);
    if (def.on !== t.name) fail(400, "分群「{segment}」圈的是{on}，不能用来查{type}", { segment: def.def.title, on: rt.types.get(def.on)?.title ?? def.on, type: t.title }, { code: "bad_segment" });
    const r = await segmentMembers(user, rt, def.name, { userId: ctx.userId, signal });
    seg = { name: def.name, title: def.def.title, v: def.v, count: r.count, truncated: r.truncated, ids: new Set(r.oids) };
    notes.push(zh("Only the {type} in the segment \"{segment}\" are listed ({count} now); say in your answer that the list is filtered by this segment", { segment: def.def.title, type: t.title, count: r.count }));
    if (r.truncated) notes.push(zh("分群只看了花费最高的 500 个对象，可能有漏掉的"));
  }
  if (t.origin === "native") {
    const where: Record<string, unknown> = { ...(p.where ?? {}), ...(seg ? { _oid: { in: seg.ids.size ? [...seg.ids] : ["\u0000none"] } } : {}) };
    if (p.period && t.timeProperty) {
      const r = resolvePeriod(p.period, rt.settings.timezone || "UTC", Date.now(), { weekStart: rt.settings.weekStart });
      where[t.timeProperty] = { gte: r.from, lte: r.to };
    }
    const page = await queryObjects(user, rt, t.name, { where, sort: p.sort, limit, cursor: p.cursor ?? null });
    rows = page.rows;
    const total = await countObjects(user, rt, t.name, where).catch(() => undefined);
    out = { type: t.name, typeTitle: t.title, mode: "stored", asOf: Date.now(), ontology, ...(total !== undefined ? { total } : {}), nextCursor: page.nextCursor, truncated: false };
    if (page.nextCursor) notes.push(zh("还有更多，用 nextCursor 继续读"));
  } else {
    const range = p.period ? resolvePeriod(p.period, rt.settings.timezone || "UTC", Date.now(), { weekStart: rt.settings.weekStart }) : undefined;
    // 按编号读（where 的 _oid 是一个或一组编号，pause-no-action / r14）：最近取到过这些对象时按主键下推（与动作、按编号取对象同一做法，
    // traverse.ts objectsByIds），不整页翻；要的都取回来了就不算不全
    const ids = oidsIn(p.where);
    const keys = ids && !seg ? keysOfOids(user.workspaceId, t.name, ids) : null;
    const where = keys ? { ...pkIn(t.primaryKey, keys), ...(p.where as Record<string, unknown>) } : p.where;
    const live = await fetchLive(user, rt, t.name, { where, range, limit: seg ? LIVE_MAX_ROWS : limit, signal });
    rows = seg ? live.rows.filter((r) => seg!.ids.has(String(r._oid))) : live.rows;
    const complete = !!ids && ids.every((id) => rows.some((r) => r._oid === id));
    const truncated = live.truncated && !complete;
    if (p.sort) {
      const desc = p.sort.startsWith("-");
      const key = desc ? p.sort.slice(1) : p.sort;
      rows = [...rows].sort((a, b) => {
        const x = a[key] as never;
        const y = b[key] as never;
        const c = x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : x < y ? -1 : 1;
        return desc ? -c : c;
      });
    }
    out = {
      type: t.name,
      typeTitle: t.title,
      mode: "live",
      fetchedAt: live.fetchedAt,
      ontology,
      sources: live.platforms,
      ...(live.range ? { range: live.range } : {}),
      nextCursor: null,
      truncated,
      ...(live.coverage.through ? { coverage: live.coverage } : {}),
    };
    notes.push(...live.warnings.filter((w) => !complete || (w.message !== LIVE_SLOW_WARNING && !LIVE_PARTIAL_WARNINGS.includes(w.message))).map((w) => zh(w.message, w.params)));
    notes.push(
      ...liveNotes({
        truncated,
        rows: live.rows.length,
        through: live.coverage.through,
        reason: live.coverage.reason,
        ratio: live.coverage.ratio,
        failed: live.coverage.failed,
        tool: "query_objects",
        sourceErrors: live.sources.filter((s) => s.error && s.rows === 0).map((s) => ({ label: s.label, message: zh(s.error!.message, s.error!.params), next: s.error!.next })),
      }),
    );
    liveNexts.push(...live.sources.filter((s) => s.error && s.rows === 0).map((s) => s.error!.next));
    if (rows.length >= limit) notes.push(zh("实时查询不翻页：要更多或更准的结果，加 where / period 缩小范围"));
  }
  // include：沿关系走一跳
  const linked: Record<string, Map<string, Record<string, unknown>[]>> = {};
  for (const inc of p.include ?? []) {
    const tr = await traverse(user, rt, inc.link, rows, { from: t.name, signal, limit: QUERY_MAX_LIMIT });
    const peerTitle = tr.peerType.titleProperty;
    const per = inc.limit ?? 20;
    linked[inc.link] = new Map([...tr.peers].map(([k, list]) => [k, list.slice(0, per).map((o) => ({ _oid: o._oid, [peerTitle]: o[peerTitle] }))]));
    if (tr.truncated) notes.push(zh("沿「{link}」带出的对象不完整（实时查询有上限）", { link: inc.link }));
    for (const e of tr.errors ?? []) notes.push(zh(e.message, e.params));
  }
  // 负责人（P1 N2）：每行带 owner（成员 id）与 ownerName（名字；离开的成员标「（已离开）」）
  const owners = await attachOwners(user, rt, t.name, rows.slice(0, limit));
  const names = owners.size ? await memberNames(user, [...owners.values()].map((i) => i.userId)) : new Map();
  const keep = p.select?.length ? new Set(["_oid", t.titleProperty, ...p.select, ...(owners.size ? ["owner"] : [])]) : null;
  const shaped = rows.slice(0, limit).map((r) => {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (!keep ? !["_source", "_type", "_ownerVia"].includes(k) : keep.has(k)) o[k] = v;
    if (owners.size) {
      const id = owners.get(String(r._oid))?.userId ?? null;
      o.owner = id;
      o.ownerName = ownerNameText(names.get(id ?? ""), id);
    }
    for (const [ln, m] of Object.entries(linked)) o[ln] = m.get(String(r._oid)) ?? [];
    return o;
  });
  const nexts = uniqueNexts(liveNexts);
  // answerNotes：这次查询本身的情况（翻页、截断、来源失败）；notes：本体里这个类型的注意事项（P1 E3，按触发词挑）
  const related = queryNotes(rt, t.name, { userText, where: p.where });
  const result = { ...out, ...(seg ? { segment: { name: seg.name, title: seg.title, v: seg.v, count: seg.count, truncated: seg.truncated } } : {}), rows: shaped, ...(notes.length ? { answerNotes: notes } : {}), ...(related.length ? { notes: related } : {}), ...(nexts.length ? { next: nexts } : {}) };
  return fitRows(result as typeof result & { rows: unknown[] }, zh("结果超过 64 KB 已截断：用 select 只取需要的属性，或缩小范围 / 翻页"));
}

/** 类型的负责人怎么定（中文句子，给模型看；成员写名字） */
async function ownerText(ctx: Context, rt: OntologyRuntime, t: RuntimeType): Promise<string> {
  const u = t.ontologyId === rt.core?.id ? rt.core : rt.scenarios.find((x) => x.id === t.ontologyId);
  const names = await memberNames(ctx, (t.owner?.rules ?? []).map((r) => r.user));
  const local = { ...t, name: u?.layer === "scenario" ? t.name.slice(t.name.indexOf(".") + 1) : t.name };
  const parts = inLocale("zh", () => ownerSentences(local, { def: u?.def ?? emptyDef(), core: u?.layer === "scenario" ? (rt.core?.def ?? null) : null }, (id) => ownerNameText(names.get(id), id) ?? id).map(say));
  return `${parts.join("；")}。单个对象可以手动改。按负责人筛：where { "owner": "me" }。`;
}

/** 测试用：直接调 query_objects 的实现 */
export const queryObjectsTool = query;

// ---------------------------------------------------------------- 同一组读函数（P1 N8：Agent 工具与应用 kumi.ontology 共用）

export type MetricArgs = {
  metric: string;
  period: Period;
  groupBy?: string[];
  grain?: "day" | "week" | "month";
  filters?: Record<string, unknown>;
  compare?: "previous_period" | "counterpart";
  having?: { op: ">" | ">=" | "<" | "<="; value: number };
  /** 排名：按值排序（asc 最差 / 最少在前）；limit 只留前 N 个并给合计 topTotal */
  order?: "asc" | "desc";
  limit?: number;
  /** 排名 / 筛选时比率指标默认只比较有意义的样本（分子不为 0、分母够量）；"all" = 全部都比（用户要看没有转化的） */
  sample?: "all";
} & FetchDeclared;

const HAVING: Record<string, (a: number, b: number) => boolean> = { ">": (a, b) => a > b, ">=": (a, b) => a >= b, "<": (a, b) => a < b, "<=": (a, b) => a <= b };

/**
 * compute_metric 的结果：数字、口径、出处（source = metricSourceLabel(provenance, locale)）与回答说明。
 * Agent 的 compute_metric 与应用的 kumi.ontology.metric 都调它：同参数的数字与出处逐字相同。错误原样抛（Agent 工具再换成给模型的说明）。
 */
/**
 * 本周 / 本月只算到今天：自然周（月）后面那几天还没到，不是没取到（真实复测 r7 q7：卡片和回答写「本周六、周日这次没取到数据」）。
 * 结果里没有这几天的行，卡片对位时那几格是空的——让模型写「还没到」。
 */
function futureDaysNote(period: unknown, range: DateRange): string[] {
  if (period !== "this_week" && period !== "this_month") return [];
  const natural = period === "this_week" ? addDays(range.from, 6) : lastDayOfMonth(range.from);
  if (natural <= range.to) return [];
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const next = addDays(range.to, 1);
  return [zh("{word} isn't over yet: counted only up to {to}; {from}–{end} haven't come yet (not missing). In the card, mark those days as not yet come, and say the same in your answer; don't call them missing or not fetched", { word: period === "this_week" ? "This week" : "This month", to: md(range.to), from: md(next), end: md(natural) })];
}
/** 和上一期比（r14）：上一期的日期、每行的涨跌由服务端给，模型照着写，不自己换算日期、逐行口算 */
function previousNote(res: MetricResult): string {
  const p = res.previous!;
  const base = zh(
    "Compared with the previous period {from} to {to} (dates worked out by the server; state them in your answer and card subtitle). Each row has previous{day}, diff and direction (up / down / flat; flat = within 5%); for the total: previous.total, previous.diff, previous.direction. Say what went up or down only from direction, don't compare the numbers yourself. In the card, reference value and previous of the same row (#/rows/N/value, #/rows/N/previous)",
    { from: p.period.from, to: p.period.to, day: res.grain === "day" ? " (the matching day: previousDate)" : "" },
  );
  if (!p.incomplete) return base;
  // 任一期没取全（真实复测 r15 tw1）：整期不比，回答要说比较不完整
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const days = [...(p.coverage?.partialDays ?? []), ...(p.coverage?.missingDays ?? [])].sort().map(md);
  return (
    base +
    ". " +
    zh(
      "This comparison is incomplete: {which} fully fetched{days}, so there is no overall comparison (previous.diff / previous.direction are left out) and previous.total {understated}. Don't say which period was higher overall or by how much; say in your answer that the comparison is incomplete and which part is missing. Rows with previousIncomplete have no previous value and no direction: don't compare those days",
      {
        which: p.truncated && res.truncated ? "neither period was" : p.truncated ? "the previous period was not" : "this period was not",
        days: days.length ? ` (previous period: ${days.join(", ")})` : "",
        understated: p.truncated ? "only covers what was fetched" : "is complete but this period's total is not",
      },
    )
  );
}
/** 测试用 */
export const previousNoteForTests = previousNote;
const lastDayOfMonth = (ymd: string): string => {
  const [y, m] = ymd.split("-").map(Number);
  return addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`, -1);
};

/** 截断时只取到一部分 / 没取到的日期（coverage.partialDays / missingDays）：给模型写明，这几天不给数、不能拿来说事 */
function incompleteDayNotes(res: MetricResult): string[] {
  const c = res.truncated ? res.coverage : undefined;
  if (!c?.partialDays?.length && !c?.missingDays?.length) return [];
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const list = (ds: string[]) => (ds.length > 8 ? `${ds.slice(0, 8).map(md).join(", ")} … (${ds.length} days)` : ds.map(md).join(", "));
  const byDate = res.groupBy.includes("date");
  const out: string[] = [];
  if (c.partialDays?.length)
    out.push(
      zh(byDate ? "{days}: only partly fetched (the platform didn't return everything in time). These rows have no value (incomplete: partial); that is not 0 and not a full day. Don't give numbers for these days in your answer; say they are incomplete" : "{days}: only partly fetched (the platform didn't return everything in time), so the total is understated; say so in your answer", { days: list(c.partialDays) }),
    );
  if (c.missingDays?.length) out.push(zh(byDate ? "{days}: not fetched. These days have no value (incomplete: missing), which is not 0; say so in your answer" : "{days}: not fetched, so the total doesn't include these days; say so in your answer", { days: list(c.missingDays) }));
  // 只算取全的日子的合计（真实复测 r8 q3b：「6 天合计 ROAS 2.73」用的是含只取到一部分的日子的 total）
  if (res.completeTotal)
    out.push(
      zh("total 是整段的合计，含只取到一部分的日子；要说取全的那 {days} 天的合计，用 completeTotal（卡片 $ref 写 #/completeTotal/value），不要把 total 说成这几天的", { days: res.completeTotal.days }),
    );
  return out;
}

/**
 * 筛选声明了 featured: true（审计 #10）：按今天生效的主推记录换成那件（几件）对象；scope: all_variants 时同名的几件都算上（审计 #29）。
 * 本体里没有主推记录、或记录对不上这个指标的对象时退回（不悄悄算全店）。返回换好的筛选与替换记录。
 */
async function featuredFilters(ctx: Context, rt: OntologyRuntime, params: MetricArgs, signal?: AbortSignal): Promise<{ filters: Record<string, unknown>; featured?: { record: import("../../shared/ontology/trust.ts").TrustRecord; picked: import("../../shared/ontology/trust.ts").TrustObject[] }; sameName: number } | null> {
  const onType = (() => {
    try {
      const m = findMetric(rt, params.metric);
      return measureOf(rt, m, (m.def.measure ?? m.def.numerator)!)?.onType;
    } catch {
      return undefined;
    }
  })();
  if (!onType) return null;
  const real = (k: string) => !!resolveDimension(rt, onType, k) || !!rt.types.get(onType)?.properties.some((p) => p.name === k);
  const { featured, rest } = splitFeatured(params.filters, real);
  if (!featured) return null;
  const { featuredTypes } = await import("./context/retrieve.ts");
  for (const ft of featuredTypes(rt)) {
    const swap = await contextFilters(asUser(ctx), rt, onType, { ...(rest ?? {}), [ft.name]: true }, signal).catch(() => null);
    if (!swap) continue;
    let sameName = 0;
    if (params.scope === "all_variants" && swap.featured?.picked.length) {
      // 同名的几件（各颜色、各款）：按主推那件的名字精确找同类型的对象（真实复测 r6 / r8 q9：「主推那款每个颜色的库存加起来」只算了黑色一件）
      const first = swap.featured.picked[0];
      const found = await resolveEntity(asUser(ctx), rt, { text: first.title, type: first.type, limit: 30, signal }).catch(() => null);
      const oids = [...new Set([...swap.featured.picked.map((p) => p.oid), ...(found?.candidates ?? []).filter((c) => c.exact && c.type === first.type && c.title === first.title).map((c) => c._oid)])];
      const key = Object.keys(swap.filters).find((k) => !(k in (rest ?? {})));
      if (key && oids.length > swap.featured.picked.length) {
        swap.filters[key] = oids;
        sameName = oids.length;
      }
    }
    return { filters: swap.filters, ...(swap.featured ? { featured: swap.featured } : {}), sameName };
  }
  throw new DeclaredRefusal([declaredError("ref_unresolved", "filters.featured", "This ontology has no featured-item record in effect today for this metric's objects. Remove featured and say so, or resolve the item with resolve_entity and filter by its _oid.")]);
}

/**
 * 模型写的 compute_metric 参数先规整（真正的调用与同一轮的提前取数用同一套，两边算的是同一个数，server/engine/prefetch.ts）：
 * 期间写成 JSON 串的解析、结束日在今天之后的截到今天（返回截掉前的结束日）、basis 写了一个口径全名时按它算。原地改 params
 */
export function normalizeMetricArgs(r: OntologyRuntime, params: MetricArgs & { basis?: unknown }): { clippedFrom?: string } {
  // 期间写成了 JSON 字符串（"{\"from\": …}"）：解析后再用（门槛 A03：deepseek 常这样写，整轮取数失败）
  if (typeof params.period === "string" && params.period.trim().startsWith("{")) {
    try {
      params.period = JSON.parse(params.period) as never;
    } catch {
      /* 原样交给期间解析报错 */
    }
  }
  // 具体日期的结束日在今天之后（真实复测 r11 q7：「本周」传成 10/12–10/18，选择写「10/12–10/18（7 天），含今天」）：还没到的日子没有数，
  // 截到今天，结果说明与「我替你做了这些选择」都写明
  let clippedFrom: string | undefined;
  {
    const p = params.period as unknown;
    if (p && typeof p === "object" && typeof (p as DateRange).from === "string" && typeof (p as DateRange).to === "string") {
      let tz = r.settings.timezone || "UTC";
      try {
        tz = r.metrics.get(findMetric(r, params.metric).name)?.def.timezone || tz;
      } catch {
        /* 指标名认不出：后面照常报错 */
      }
      const today = resolvePeriod("today", tz).to;
      const { from, to } = p as DateRange;
      if (/^\d{4}-\d{2}-\d{2}$/.test(to) && to > today && from <= today) {
        clippedFrom = to;
        params.period = { from, to: today } as never;
      }
    }
  }
  // 声明了一个口径（basis 写的是全名）：按它算——metric 写的是族的叫法、或族里别的口径时也一样（审计 #80）
  const one = typeof params.basis === "string" ? params.basis : Array.isArray(params.basis) && params.basis.length === 1 && typeof params.basis[0] === "string" ? params.basis[0] : undefined;
  if (one) {
    try {
      const b = findMetric(r, one).name;
      let m: string | undefined;
      try {
        m = findMetric(r, params.metric).name;
      } catch {
        m = undefined;
      }
      if (!m || m === b || familyOf(r, m)?.variants.some((v) => v.name === b)) params.metric = b;
    } catch {
      /* 不是全名（口径名、perspective）：口径闸按族核对 */
    }
  }
  return clippedFrom ? { clippedFrom } : {};
}

export async function metricResult(ctx: Context, rt: OntologyRuntime, params: MetricArgs, o: { signal?: AbortSignal; userText?: string; locale?: Locale; /** 记下替用户做的选择（只给界面，不进结果） */ trace?: MetricResultTrace } = {}) {
  // 声明的取值先核对（periodKind 和预设一致、scope / part / threshold 的取值）：不对就退回原因码，不按原话猜（审计 #59）
  const bad = fetchDeclaredErrors(params);
  if (params.scope === "all_variants" && params.filters?.featured !== true)
    bad.push(declaredError("mismatch", "scope", "scope all_variants works with filters.featured. For other items, get every same-name item from resolve_entity (scope: all_variants) and pass their _oid list in filters."));
  if (bad.length) throw new DeclaredRefusal(bad);
  // 主推那件（filters.featured: true，任何语言由模型声明）：按今天生效的主推记录换成那件商品；不再从用户原话里认「主推」（审计 #10）
  const swapped = await featuredFilters(ctx, rt, params, o.signal);
  if (swapped) {
    params = { ...params, filters: swapped.filters };
    if (swapped.featured && o.trace) o.trace.featured = { via: "filter", record: swapped.featured.record, picked: swapped.featured.picked, alternatives: [] };
  }
  const res = await computeMetric(asUser(ctx), rt, {
    metric: params.metric,
    period: params.period,
    ...(params.groupBy ? { groupBy: params.groupBy } : {}),
    ...(params.grain ? { grain: params.grain } : {}),
    ...(params.filters ? { filters: params.filters } : {}),
    ...(params.compare ? { compare: params.compare } : {}),
    signal: o.signal,
    // 同名对象的后缀、取不到名字的对象名是给人看的（模型照抄进卡片）：按界面语言写（真实复测 r14：英文界面也写「同名 · 第 3 个」）
    locale: o.locale ?? "zh",
    ...(o.trace ? { trace: o.trace.compute } : {}),
  });
  if (o.trace?.compute.featured && !o.trace.featured) o.trace.featured = { via: "filter", ...o.trace.compute.featured, alternatives: [] };
  // 列名单（谁超过 1000）：服务端按值筛、从高到低排，模型照着列（走查 11 严重 4：从 20 行里自己挑，漏了 M1014 ¥1,009）
  const having = params.having && HAVING[params.having.op] && Number.isFinite(params.having.value) && params.groupBy?.length ? params.having : null;
  const order = params.groupBy?.length ? (params.order ?? (params.limit ? "desc" : undefined)) : undefined;
  const limit = order && params.limit && Number.isFinite(params.limit) ? Math.min(100, Math.max(1, Math.floor(params.limit))) : undefined;
  // 排名 / 筛选：比率指标只比较有意义的样本（UX 北极星 ⑤：「ROAS 最差的 3 个」给的是 39 个零转化活动里花费最多的 3 个）。
  // 分子为 0 的、分母不到中位数 20% 的不比，排除了什么写进结果、选择块（可改成「包括没有转化的」）；普通合计不受影响
  const sampled = order || having ? sampleOf(rt, res, params.groupBy ?? [], limit ?? 1) : null;
  const sample = params.sample !== "all" ? sampled : null;
  if (sample) {
    res.rows = sample.rows;
    if (o.trace) o.trace.sample = sample.info;
  }
  // 用户要求全比：「我替你做了这些选择」照样写「比哪些」（比的是全部，可一键改回默认；真实复测 r14 P0-2）
  else if (sampled && o.trace) o.trace.sample = { ...sampled.info, all: true };
  if (having) {
    const all = res.rows.length;
    res.rows = res.rows.filter((r) => r.value !== null && HAVING[having.op](r.value, having.value)).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    (res as MetricResult & { having?: unknown }).having = { op: having.op, value: having.value, matched: res.rows.length, of: all };
  }
  // 分组结果按值从高到低的名单、问题里的阈值上下各几个（门槛 H01-2：模型自己数「几个在 2 以上」数错）；按时间拆的不排
  const valueRanks = params.groupBy?.length && !params.grain ? valueRanking(res.rows, params.threshold ? [params.threshold] : []) : null;
  // 排名（「上周 ROAS 最差的 3 个活动」）：服务端排好、给名次与前 N 个的合计，模型不用自己挑、自己加
  let ranking: { order: "asc" | "desc"; limit?: number; of: number; unranked: number; ties?: RankTies } | null = null;
  let topTotal: MetricTotal | undefined;
  if (order) {
    const ranked = rankRows(res.rows, { order, ...(limit ? { limit } : {}), ...rankOptions(rt, res.metric.name) });
    res.rows = ranked.rows;
    topTotal = ranked.topTotal;
    ranking = { order, ...(limit ? { limit } : {}), of: ranked.of, unranked: ranked.unranked, ...(ranked.ties ? { ties: ranked.ties } : {}) };
  }
  // 全都比（sample: "all"）时，没有分子的那几个（值为 0）排在最后、被 limit 截掉了（真实复测 r15「看 44 个没有转化价值的」：
  // 按值从高到低取前 100，44 个里只剩几个，再拿另一次花费排名拼卡，花费列大多是「—」）：写明怎么一次取到它们
  const zero = params.sample === "all" && order && sampled?.info.zeroNumerator ? sampled.info : null;
  const zeroLeft = zero ? zero.zeroNumerator - res.rows.filter((r) => r.numerator === 0).length : 0;
  const zeroNote =
    zero && zeroLeft > 0 && zero.zeroNumerator <= 100
      ? zh("{k} {dimension} have {denominator} but no {numerator} (value 0), and {left} of them are not in these rows. To list exactly those {k}, call compute_metric again with the same arguments plus order \"asc\" and limit {k}: they come first, and each row's numerator / denominator is its {numerator} / {denominator} (use them in the card instead of another computation)", { k: zero.zeroNumerator, left: zeroLeft, dimension: zero.dimension, numerator: zero.numerator, denominator: zero.denominator })
      : null;
  // 只要比率的分子 / 分母（part，审计 #81）：结果给出那一项本身（名字、值、币种），卡片 $ref 引用 #/part/value
  const part = params.part ? metricPart(rt, res, params.part) : null;
  const { warnings, currencyWarning, sourceErrors, ...rest } = res;
  // 同义词：评估「指标口径一致」认回答里的叫法用
  const synonyms = rt.metrics.get(res.metric.name)?.def.synonyms ?? [];
  const used = rt.metrics.get(res.metric.name);
  const notes = used ? metricNotes(rt, used, { userText: o.userText, groupBy: params.groupBy, filters: params.filters, period: res.period }) : [];
  // 必述前提（本体实测 2026-10-27 P0-3：没扣退款的 1.66 被说成「扣除退款后」）：挂在指标上的说明 + 这次没取全的提醒。
  // 结构化给模型（mustState），界面常显（details.premises，经 trace）
  const premiseNotes = used ? metricPremises(rt, used) : [];
  const partial = warnings.filter((w) => (LIVE_PARTIAL_WARNINGS as readonly string[]).includes(w.message) || w.message === LIVE_SLOW_WARNING);
  const mustState = [...premiseNotes, ...partial.map((w) => zh(w.message, w.params))];
  if (o.trace && (premiseNotes.length || partial.length)) o.trace.premises = [...premiseNotes.map((text) => ({ text })), ...partial.map((w) => ({ message: w.message, ...(w.params ? { params: w.params as Record<string, string | number> } : {}) }))];
  // 提醒按调用方的语言写（应用按界面语言；Agent 不传，给模型的中文）
  const inLang = (m: string, p?: Params) => (o.locale ? translate(o.locale, m, p) : zh(m, p));
  // 正文、卡片里的叫法（没有别的口径时去掉「（平台口径）」）；英文、日文提问按 display 的译名，不另说
  const plain = o.locale ? null : plainMetricTitle(rt, res.metric.name);
  // 金额给现成的写法 text（和卡片同一个函数；就地改，rest 里引用的是同一批对象）
  addAmountTexts({ ...res, ...(topTotal ? { topTotal } : {}) } as unknown as Record<string, unknown>, res.metric.format, o.locale ?? "zh");
  return {
    ...rest,
    metric: { ...rest.metric, ...(synonyms.length ? { synonyms } : {}) },
    source: metricSourceLabel(res.provenance, o.locale ?? "zh"),
    ...(valueRanks ?? {}),
    ...(part ? { part } : {}),
    ...(sample ? { sample: { ...sample.info, say: sampleSentence(sample.info) } } : {}),
    ...(mustState.length ? { mustState } : {}),
    answerNotes: [
      ...(mustState.length ? [zh("mustState 是这个数的前提（界面上会一直显示在回答下面）：回答里说到这个数时照实写出来，不能说成相反的意思（没扣退款的不能说成扣了退款，只取到一部分的不能说成完整）")] : []),
      ...(plain && plain !== res.metric.title ? [plainTitleNote(res.metric.title, plain)] : []),
      ...(sample ? [sampleNote(sample.info)] : []),
      ...(swapped ? [swapped.sameName ? zh("Switched to the {n} same-name items of the featured product in today's featured record (all colors / variants; the filters are explained in warnings), not the whole store; say in your answer which item is featured and that the total covers these {n} items", { n: swapped.sameName }) : zh("Counted only the featured item in today's featured record (the filters are explained in warnings), not the whole store; say in your answer which item it is and which record it is based on")] : []),
      ...metricAnswerNotes(res),
      ...incompleteDayNotes(res),
      ...(params.period === "last_week" || params.period === "this_week"
        ? [
            zh("\"{word}\" is the calendar week ({first} to {last}): {from} to {to}. State these dates in your answer and in the card subtitle", {
              word: params.period === "last_week" ? "Last week" : "This week",
              first: rt.settings.weekStart === "sunday" ? "Sunday" : "Monday",
              last: rt.settings.weekStart === "sunday" ? "Saturday" : "Sunday",
              from: res.period.from,
              to: res.period.to,
            }),
          ]
        : []),
      ...futureDaysNote(params.period, res.period),
      ...(params.compare === "previous_period" && res.previous ? [previousNote(res)] : []),
      ...[unscopedOptionNote(rt, res.metric.name, params, o.userText), used && periodApplies(rt, used) ? periodMismatchNote(rt, used, res, periodSourceOf(params.defaultPeriod)) : null].filter((x): x is string => !!x),
      ...(valueRanks ? [zh(valueRanks.thresholdCounts ? "要说「几个满足阈值」、谁最高谁最低时，照 thresholdCounts（matching 是满足声明阈值的个数）和 byValue（已按值从高到低排）数，不要自己估" : "要说「几个在 X 以上 / 以下」、谁最高谁最低时，照 byValue（已按值从高到低排）数，不要自己估")] : []),
      ...(part ? [zh("用户问的是「{metric}」的{which}「{title}」本身：用 part.value（卡片 $ref 写 #/part/value）回答，不要用比率的值，也不要自己去查明细加总", { metric: res.metric.title ?? res.metric.name, which: part.name === "numerator" ? "分子" : "分母", title: part.title })] : []),
      ...(having
        ? [zh("rows 只留了值 {op} {value} 的 {n} 个分组（共 {of} 个），已按值从高到低排：名单照 rows 原样列全，一个都不要漏；用 show_card 表格列出（每行用 $ref 引用 rows 里的值），来源写 source", { op: having.op, value: having.value, n: res.rows.length, of: (res as MetricResult & { having?: { of: number } }).having!.of })]
        : []),
      ...(ranking ? rankingNotes(ranking, res.rows.length, !!topTotal, !!sample) : []),
      ...(zeroNote ? [zeroNote] : []),
    ],
    ...(ranking ? { ranking } : {}),
    ...(topTotal ? { topTotal } : {}),
    ...(notes.length ? { notes } : {}),
    ...(warnings.length ? { warnings: warnings.map((w) => inLang(w.message, w.params)) } : {}),
    ...(currencyWarning ? { currencyWarning: inLang(currencyWarning.message, currencyWarning.params) } : {}),
    ...(sourceErrors?.length ? { sourceErrors: sourceErrors.map((x) => ({ source: x.source, code: x.code, message: inLang(x.message, x.params), ...(x.next ? { next: x.next } : {}) })) } : {}),
  };
}

export type { SampleInfo } from "./answer-text.ts";

/** 比率指标的分子 / 分母那一项：度量的叫法（正文叫法，不带口径括注）、合计的值与币种；不是比率时退回 */
function metricPart(rt: OntologyRuntime, res: MetricResult, which: "numerator" | "denominator"): { name: "numerator" | "denominator"; title: string; value: number | null; currency?: string } {
  const m = rt.metrics.get(res.metric.name);
  const def = m?.def as { type?: string; numerator?: string; denominator?: string } | undefined;
  const measureName = def?.type === "ratio" ? def[which] : undefined;
  if (!m || !measureName) throw new DeclaredRefusal([declaredError("mismatch", "part", `${res.metric.name} is not a ratio metric, so it has no ${which}: omit part and compute the metric that is that number.`)]);
  const ms = measureOf(rt, m, measureName);
  const value = res.total?.[which] ?? null;
  const currency = isCurrencyMeasure(rt, ms) ? (res.total?.currency ?? res.currency) : undefined;
  return { name: which, title: ms?.title ? plainMeasureTitle(rt, ms.title) : measureName, value: typeof value === "number" ? value : null, ...(currency ? { currency } : {}) };
}

function sampleOf(rt: OntologyRuntime, res: MetricResult, groupBy: string[], need: number): { rows: MetricRow[]; info: SampleInfo } | null {
  const m = rt.metrics.get(res.metric.name);
  const def = m?.def as { type?: string; numerator?: string; denominator?: string } | undefined;
  if (!m || def?.type !== "ratio" || !def.numerator || !def.denominator || !groupBy.length || groupBy.includes("date")) return null;
  const s = meaningfulSample(res.rows, need);
  if (!s) return null;
  const num = measureOf(rt, m, def.numerator);
  const den = measureOf(rt, m, def.denominator);
  const dimension = num ? dimensionTitle(rt, num.onType, groupBy[0]) : groupBy[0];
  // 分子、分母用正文里的叫法（「转化价值」不带「（平台自报）」，评审 P2-1）；分母是金额时门槛带币种（P1-6）
  const currency = isCurrencyMeasure(rt, den) ? (res.currency ?? res.rows.find((r) => r.currency)?.currency) : undefined;
  return {
    rows: s.rows,
    info: { ...s.rule, numerator: num?.title ? plainMeasureTitle(rt, num.title) : def.numerator, denominator: den?.title ? plainMeasureTitle(rt, den.title) : def.denominator, dimension, ...(currency ? { currency } : {}) },
  };
}

/**
 * 问的是某个维度选项（「Meta」「金卡」），这次却没按那个维度筛选或分组：数字是全部的合计（门槛重跑 ds H01-3：「双 11 Meta 表现如何」
 * 只算了全部 20 个活动，回答当成了 Meta 的数）。返回给模型的说明；没有这种情况返回 null。
 * 选项按原名和本体保存后生成的多语言叫法认（「골드 회원」「miembros oro」之于「金卡」，审计 #61；server/ontology/name-labels.ts）。
 */
export function unscopedOptionNote(rt: OntologyRuntime, metricName: string, params: Pick<MetricArgs, "groupBy" | "filters">, userText: string | undefined): string | null {
  const m = rt.metrics.get(metricName);
  const text = (userText ?? "").normalize("NFKC");
  if (!m || !text.trim()) return null;
  const def = m.def as { measure?: string; numerator?: string; dimensions?: string[] };
  const measure = def.measure ?? def.numerator;
  const typeName = measure ? measureOf(rt, m, measure)?.onType : undefined;
  if (!typeName) return null;
  const declared = def.dimensions ?? [];
  const used = new Set([...(params.groupBy ?? []), ...Object.keys(params.filters ?? {})].map((k) => declaredDimension(rt, typeName, declared, k) ?? k));
  for (const dim of declared) {
    if (used.has(dim)) continue;
    const d = resolveDimension(rt, typeName, dim);
    const prop = d && (d.kind === "prop" || d.kind === "path") ? d.prop : null;
    const options = (prop as { options?: { value: string; label?: string }[] } | null)?.options ?? [];
    const owner = d?.kind === "path" ? d.target.name : typeName;
    // 选项的叫法在这句话里出现了没有：拉丁字母的按整词（「Meta」不认「Metadata」），其余按子串；至少两个字
    const hit = options.find((o) => namesWith([o.label ?? o.value, o.value], prop ? optionLabels(rt, owner, prop.name, o.value) : undefined).some((w) => nameIn(w, text, { whole: true })));
    if (hit)
      return zh("用户问的是「{label}」（{dim}），这次没有按它筛选或分组，数字是全部的合计：要「{label}」的数就加 filters（{\"{dim}\": \"{value}\"}）或按它 groupBy 重算，不要把全部的合计当成「{label}」的", {
        label: hit.label ?? hit.value,
        dim,
        value: hit.value,
      });
  }
  return null;
}

export type ResolveArgs = { text: string; type?: string; limit?: number; context?: string; /** 用户说的是主推那件（任何语言由模型声明，审计 #10） */ featured?: boolean; /** 同名的几件都要（审计 #29） */ scope?: "single" | "all_variants" };

/** 只是泛称、不算场景名 */
const GENERIC_SCENE_WORDS = /^(投放|大促|活动|复盘|促销|营销|场景|本体)$/;

/**
 * 没找到对象、说的却是某个场景本体自己的名字（「双 11」之于「双 11 投放」、场景标识 double11）：不是缺对象，不该叫模型去问用户（门槛 A03）。
 * 名字（原名或本体保存后生成的多语言叫法：「광군제」之于「双 11 投放」，审计 #114）相同，或场景名去掉「投放 / 大促 / 活动 / 复盘 / 促销」这类后缀后相同。
 */
export function scenarioNamed(rt: OntologyRuntime, text: string): { slug: string; title: string } | null {
  const t = normalizeText(text);
  if (t.length < 2 || GENERIC_SCENE_WORDS.test(t)) return null;
  const hit = rt.scenarios.find((s) => {
    const title = normalizeText(s.title);
    if (namesWith([], scenarioLabels(s)).some((x) => normalizeText(x) === t)) return true;
    return title === t || normalizeText(s.slug) === t || (title.startsWith(t) && /^(投放|大促|活动|复盘|促销|营销|campaign|promo)$/.test(title.slice(t.length)));
  });
  return hit ? { slug: hit.slug, title: hit.title } : null;
}

/**
 * 声明了 featured: true（「主推商品」「producto estrella」「주력 상품」……任何语言，由模型声明）、或限定的类型就是主推记录：
 * 取今天还在生效的主推记录，返回记录关联的对象（商品）作候选。没有主推记录、也没对上任何对象时返回 null（照常按名称找）。
 * scope: all_variants（「每个颜色 / 所有颜色 / 加起来」，任何语言由模型声明）时同名的几件都作为范围给出。
 */
async function featuredResolve(ctx: Context, rt: OntologyRuntime, params: ResolveArgs, signal?: AbortSignal) {
  const { featuredObjects, featuredTypes } = await import("./context/retrieve.ts");
  const fts = featuredTypes(rt);
  if (!fts.length) return null;
  const asked = params.type ? rt.types.get(params.type) : undefined;
  const isFeaturedType = !!asked && fts.some((t) => t.name === asked.name);
  if (params.featured !== true && !isFeaturedType) return null;
  const relatedTarget = !!asked && fts.some((t) => (t.context?.relates ?? []).some((r) => !r.match && r.type === asked.name));
  if (params.type && !isFeaturedType && !relatedTarget) return null;
  const objs = await featuredObjects(asUser(ctx), rt, { ...(isFeaturedType ? { contextType: asked!.name } : {}), ...(relatedTarget ? { targetType: asked!.name } : {}), signal });
  // 主推的对象优先给商品这类实体（不是背景记录、不是广告活动），同一类型的放一起
  const entities = objs.filter((x) => rt.types.get(x.type)?.kind === "entity");
  const list = (entities.length ? entities : objs).slice(0, Math.max(1, Math.min(20, params.limit ?? 5)));
  if (!list.length) return null;
  // text 写的就是那件商品的名字（「主推的「Regina…」」）：照常按名称找、同名几件里按主推记录选（结果带其余同名几件，可换），不在这里直接给
  const said = fold(params.text ?? "");
  if (!isFeaturedType && said.length >= 2 && list.some((x) => fold(String(x.row[rt.types.get(x.type)?.titleProperty ?? ""] ?? "")) === said)) return null;
  const { detailOf } = await import("./resolve.ts");
  const candidates = list.map((x) => {
    const t = rt.types.get(x.type)!;
    return { _oid: String(x.row._oid), type: t.name, typeTitle: t.title, title: String(x.row[t.titleProperty] ?? x.row._key ?? ""), score: 1, matchedBy: "context" as const, mode: (t.origin === "native" ? "stored" : "live") as "stored" | "live", exact: true, detail: detailOf(t, x.row) };
  });
  const one = candidates.length === 1;
  const first = list[0];
  // 用户要同名几件合起来 / 逐个（scope: all_variants）：直接把同名的几件都作为范围给出（不靠说明文字让模型自己去找）。按名称找时已经看到同名几件就用它们，
  // 记录里写了链接名、按主键直接取的（没看到）按名称找一次——只在声明了时才找
  if (one && params.scope === "all_variants") {
    let others = (first.sameName ?? []).map((o) => ({ ...o, type: candidates[0].type }));
    if (!others.length && candidates[0].title) {
      const found = await resolveEntity(asUser(ctx), rt, { text: candidates[0].title, type: candidates[0].type, limit: 30, signal }).catch(() => null);
      others = (found?.candidates ?? []).filter((c) => c.exact && c._oid !== candidates[0]._oid && c.type === candidates[0].type && c.title === candidates[0].title).map((c) => ({ _oid: c._oid, title: c.title, type: c.type, ...(c.detail ? { detail: c.detail } : {}) }));
    }
    if (others.length) {
      const t = rt.types.get(candidates[0].type);
      const all = [candidates[0], ...others.map((o) => ({ _oid: o._oid, type: o.type, typeTitle: t?.title ?? o.type, title: o.title, score: 1, matchedBy: "name" as const, mode: candidates[0].mode, exact: true, detail: o.detail ?? {} }))];
      const label = (d?: Record<string, unknown>) => Object.values(d ?? {}).slice(0, 3).join(" · ");
      const res: ResolveResult = { candidates: all, confident: true, coverage: "full", ambiguous: false, warnings: [] };
      return {
        res,
        scenario: null,
        trust: resolveTrustOf(rt, "record", first.parts, candidates),
        out: {
          text: params.text,
          candidates: all,
          coverage: res.coverage,
          ambiguous: false,
          confident: true,
          featured: { record: first.record, cite: first.cite },
          scope: "same_name",
          note: zh("The user is asking about the same-name items together / one by one: the scope is all {n} items with this name (all listed in candidates), not just the featured one. Group by \"{dim}\" (filters: the _oid of these {n} items: {oids}); use total for the sum and each item's own row for its number; describe colors and styles exactly as in the candidates' detail, don't make up names. Say in your answer which item is featured (per {cite}: {title} ({detail})) and that the total covers these {n} items", {
            n: all.length,
            dim: candidates[0].type,
            oids: all.slice(0, 30).map((c) => c._oid).join("、"),
            cite: first.cite,
            title: candidates[0].title,
            detail: label(candidates[0].detail),
          }),
        },
      };
    }
  }
  const res: ResolveResult = { candidates, confident: one, coverage: one ? "full" : "partial", ambiguous: !one, warnings: [] };
  return {
    res,
    scenario: null,
    trust: resolveTrustOf(rt, "record", first.parts, candidates),
    out: {
      text: params.text,
      candidates,
      coverage: res.coverage,
      ambiguous: res.ambiguous,
      confident: res.confident,
      featured: { record: first.record, cite: first.cite },
      note: one
        ? zh("\"{text}\" is this {type} per {cite}: {title} ({detail}). Compute with its _oid directly (compute_metric filters: { {type}: _oid }; query_objects where: { _oid }), don't compute the whole store first; say in your answer that it was picked based on this record", {
            text: params.text,
            cite: first.cite,
            type: candidates[0].type,
            title: candidates[0].title,
            detail: Object.values(candidates[0].detail ?? {}).join(" · "),
          }) + "；" + sameNameNote(rt, candidates[0], first.sameName)
        : zh("「{text}」按团队记下的主推记录对上了 {n} 件：用 ask_user 让用户选（选项照写 detail），选了以后用那件的 _oid 算；不要先算全店", { text: params.text, n: candidates.length }),
    },
  };
}

/**
 * 主推只是同名几件里的一件：用户问「每个颜色 / 所有颜色 / 加起来」时不能只算主推那件（真实复测 r6 q9：「主推那款每个颜色的库存加起来」
 * 只算了黑色 2,576 件，7 个颜色实际 4,688）。按名称找时看到了同名的其他几件就列出来；按链接名直接取的（没看到）写「可能还有」，请模型先找全。
 */
function sameNameNote(rt: OntologyRuntime, picked: { type: string; title: string; detail?: Record<string, unknown> }, others: { _oid: string; title: string; detail?: Record<string, unknown> }[] | undefined): string {
  const t = rt.types.get(picked.type);
  const objDim = t?.name ?? picked.type;
  if (others?.length) {
    const label = (d?: Record<string, unknown>) => Object.values(d ?? {}).slice(0, 3).join(" · ");
    return zh("同名的还有 {n} 件（{list}）。用户问「每个颜色 / 所有颜色 / 每一件 / 加起来」时，按「{dim}」分组算（filters 写这 {all} 件的 _oid：{oids}），合计用 total；只问主推那件时才只算它", {
      n: others.length,
      list: others.slice(0, 12).map((o) => label(o.detail) || o.title).join("；"),
      dim: objDim,
      all: others.length + 1,
      oids: others.slice(0, 20).map((o) => o._oid).join("、"),
    });
  }
  return zh("同名的可能还有其他几件（例如别的颜色）：用户问「每个颜色 / 所有颜色 / 每一件 / 加起来」时，先用 resolve_entity 按名称「{title}」把同名的几件找全，再按「{dim}」分组算、合计用 total；只问主推那件时才只算它", { title: picked.title.slice(0, 80), dim: objDim });
}

/** resolve_entity 的解析（不含记缺口）：候选、三档与给模型的 note */
export async function resolveResult(ctx: Context, rt: OntologyRuntime, params: ResolveArgs, o: { signal?: AbortSignal } = {}) {
  // 指标分组取不到名字时系统写的占位名（「未命名广告活动（尾号 260009）」）：不是名字，不按名字找（找不到也不是本体缺口）
  if (isUnnamedTitle(params.text)) {
    const res: ResolveResult = { candidates: [], coverage: "none", ambiguous: false, confident: false, warnings: [] };
    return { res, scenario: null, trust: null, out: { text: params.text, candidates: [], coverage: res.coverage, ambiguous: false, confident: false, note: zh(UNNAMED_RESOLVE_NOTE, { text: params.text }) } };
  }
  // 「主推商品」「本月主推」「这个月主推的那款」：按团队记下的主推记录直接给出它关联的对象（带链接名、状态、库存），不按名称满库找
  const direct = await featuredResolve(ctx, rt, params, o.signal).catch((e) => {
    if (o.signal?.aborted) throw e;
    return null;
  });
  if (direct) return direct;
  let res = await resolveEntity(asUser(ctx), rt, { text: params.text, type: params.type, limit: params.limit, context: params.context, signal: o.signal });
  // 同名分不出、声明了是主推那件（featured: true）：按团队记下的主推记录定（记录里写了其中一件的链接名 / 编号），不再让用户选
  let featured: { oid: string; cite: string; parts: import("../../shared/ontology/trust.ts").TrustRecord } | null = null;
  if (res.ambiguous && params.featured === true) {
    const { featuredPick } = await import("./context/retrieve.ts");
    featured = await featuredPick(asUser(ctx), rt, res.candidates).catch(() => null);
    if (featured) {
      const pick = res.candidates.find((c) => c._oid === featured!.oid)!;
      res = { ...res, candidates: [pick, ...res.candidates.filter((c) => c !== pick)], coverage: "full", confident: true, ambiguous: false };
    }
  }
  const scenario = res.coverage === "none" && !params.type ? scenarioNamed(rt, params.text) : null;
  const trust: ResolveTrustDetails | null = featured ? resolveTrustOf(rt, "pick", featured.parts, res.candidates) : null;
  // 同名几件里按主推记录选了一件、声明要几件合起来 / 逐个（scope: all_variants）：范围是同名的全部几件
  const sameAll = featured && params.scope === "all_variants" ? res.candidates.filter((c) => c.exact && c.type === res.candidates[0].type) : [];
  return {
    res,
    scenario,
    trust,
    out: {
      text: params.text,
      candidates: res.candidates,
      coverage: res.coverage,
      ambiguous: res.ambiguous,
      confident: res.confident,
      ...(scenario ? { scenario } : {}),
      note: scenario
        ? zh("\"{text}\" refers to the scenario ontology \"{title}\" itself, not an object in it: no need to look for an object or ask the user; query this scenario ontology (ontology: {slug}) directly (no object filter), and say in your answer that you used it", { text: params.text, title: scenario.title, slug: scenario.slug })
        : featured && sameAll.length > 1
          ? zh("The user is asking about the same-name items together / one by one: the scope is all {n} items with this name (all listed in candidates), not just the featured one. Group by \"{dim}\" (filters: the _oid of these {n} items: {oids}); use total for the sum and each item's own row for its number; describe colors and styles exactly as in the candidates' detail, don't make up names. Say in your answer which item is featured (per {cite}: {detail}) and that the total covers these {n} items", {
              n: sameAll.length,
              dim: res.candidates[0].type,
              oids: sameAll.slice(0, 30).map((c) => c._oid).join("、"),
              cite: featured.cite,
              detail: Object.values(res.candidates[0].detail ?? {}).join(" · "),
            })
          : featured
          ? zh("The user means the featured item: picked the first candidate per {cite} ({detail}). When only the featured one is asked about, compute with its _oid directly, and say in your answer that it was picked based on this record", { cite: featured.cite, detail: Object.values(res.candidates[0].detail ?? {}).join(" · ") }) +
            "；" +
            sameNameNote(rt, res.candidates[0], res.candidates.slice(1).filter((c) => c.exact && c.type === res.candidates[0].type))
          : resolveNote(res),
      ...(featured && sameAll.length > 1 ? { scope: "same_name" } : {}),
      ...(res.warnings.length ? { warnings: res.warnings.map((w) => zh(w.message, w.params)) } : {}),
    },
  };
}

/**
 * 实时查询结果的回答说明。取数时间、来源、口径、「平台数据可能还在更新」都写在卡片上（来源行与「怎么算的」，门槛 B07），
 * 正文不再复述（乔布斯评审 P0-3：「（花费 · 平台口径 v1 · 实时 · 只含 Meta，截至 10/17 11:22 实时查询）」是元数据朗读）。
 * 这里只要求出卡片；fetchedAt、period、tz 留着给卡片和日后的说明用。
 */
/** current：库存这类「现在的数」（期间对它没用） */
export function liveAnswerNote(_fetchedAt: number, _period: DateRange | undefined, _tz?: string, _opts: { current?: boolean } = {}): string {
  return "出数字时用 show_card 出一张卡（$ref 引用这次结果）：取数时间、来源和口径卡片上会写，正文第一句直接给结论和数，不再写「截至…实时查询」、口径、版本或来源";
}

/**
 * Agent 的读工具与应用的 kumi.ontology 共用的一组函数（P1 N8，设计 §5.1「同一套口径」）：describe / query / metric / resolve。
 * rt 由调用方按身份装好（Agent：绑定；应用：kumi-app.json 的 ontology.use ∩ 授权）；ctx 按使用者本人（去掉 trusted）读，实时查询用使用者的凭据。
 * 错误原样抛 ApiError（给人看的说明）；Agent 工具另外换成给模型的说明。
 */
export function ontologyReadApi(ctx: Context, rt: OntologyRuntime) {
  return {
    describe: (p: DescribeArgs = {}) => describe(ctx, rt, p),
    query: (p: QueryArgs, o: { signal?: AbortSignal; userText?: string } = {}) => query(ctx, rt, { ...p, type: typeOrFail(rt, p.type).name }, o.signal, o.userText),
    metric: (p: MetricArgs, o: { signal?: AbortSignal; userText?: string; locale?: Locale } = {}) => metricResult(ctx, rt, p, o),
    resolve: async (p: ResolveArgs, o: { signal?: AbortSignal } = {}) => (await resolveResult(ctx, rt, p, o)).out,
  };
}

// ---------------------------------------------------------------- 主助手 Kumi 的目录模式

/**
 * describe_ontology 在目录模式下不需要装运行时的两种情况：带 query 找本体；什么都没指明（不写 ontology、也没有唯一在用的场景）时列出全部本体。
 * 其余情况返回 null，照常按选中的那一套描述。
 */
async function describeCatalog(
  kit: OntologyToolKit,
  tc: ToolContext,
  context: ChordContext,
  cat: KumiOntologyCatalog,
  p: DescribeArgs & { ontology?: string; query?: string },
  detailAsked: boolean,
): Promise<Record<string, unknown> | null> {
  if (p.query?.trim() && !p.ontology) {
    await kit.check(tc, context);
    const hits = searchCatalog(cat.entries, p.query);
    return {
      query: p.query,
      ontologies: hits.map(entryView),
      note: hits.length
        ? zh("用 describe_ontology 带 ontology（上面的标识）看那一套的摘要")
        : zh("没有找到相关的本体：换个说法再找，或照实告诉用户还没有这方面的本体（可以建议新建）"),
    };
  }
  const inUse = [...(tc.ontologyInUse ?? [])].filter((id) => cat.entries.some((e) => e.id === id && e.layer === "scenario"));
  if (!p.ontology && !detailAsked && !p.q && inUse.length !== 1) {
    await kit.check(tc, context);
    return { ontologies: cat.entries.map(entryView), note: zh("这是全部本体的目录。用 describe_ontology 带 ontology（标识）看某一套的摘要；多个场景都可能相关时先用 ask_user 让用户选") };
  }
  return null;
}

// ---------------------------------------------------------------- 编译

/** 编译本体读工具（tc.ontology 已装好时）。登记步骤名、免确认、幂等、只读 */
export function compileOntologyTools(tc: ToolContext, kit: OntologyToolKit): KumiTool<ToolContext>[] {
  const rt = tc.ontology;
  if (!rt) return [];
  const tools: KumiTool<ToolContext>[] = [];
  for (const name of ONTOLOGY_READ_TOOLS) {
    tc.labels.set(name, ONTOLOGY_TOOL_LABELS[name]);
    tc.approvalPolicy.set(name, () => false);
    kit.markIdempotent(tc, name, true);
    kit.markReadOnly(tc, name, name === "describe_ontology" ? "local" : "remote");
  }
  // 主助手 Kumi 的目录模式（server/ontology/kumi-scope.ts）：四个读工具多一个 ontology 参数，describe_ontology 还能按 query 找本体
  const catalog = !!tc.ontologyCatalog;
  const ontologyParam = Type.Optional(Type.String({ maxLength: 120, description: "用哪一套本体：目录里的标识（例如 promo；公共本体是 core）或 id，不认名称。这次对话只用过一套时可以不写；用过不止一套时必须写" }));
  const withOntology = <T extends { properties: Record<string, unknown> }>(schema: T): T => (catalog ? (Type.Object({ ...schema.properties, ontology: ontologyParam } as never) as unknown as T) : schema);
  const dParams = catalog
    ? Type.Object({ ...describeParams.properties, ontology: ontologyParam, query: Type.Optional(Type.String({ maxLength: 80, description: CATALOG_QUERY_DESCRIPTION })) })
    : describeParams;
  /** 这次调用用哪个运行时：目录模式按 ontology 参数 / 在用的那一套（并记进在用、激活动作）；否则就是绑定的运行时 */
  const pickedScope = async (t: ToolContext, context: ChordContext, want: string | undefined, name: string | undefined) => {
    if (!t.ontologyCatalog) return undefined;
    await kit.check(t, context);
    const picked = await pickScope(t, await agentCfgOf(t), want, name);
    await useScope(t, context, picked.entry);
    return picked;
  };
  /** 记本体出处：实际所在的那一套；目录模式下选中的场景也记上（场景复用的公共指标，两套都算用到） */
  const noteUse = (t: ToolContext, r: OntologyRuntime, picked: { entry: { id: string } } | undefined, ownerId: string | undefined, detail: string[]) => {
    noteOntologyUse(t, r, ownerId, detail);
    if (picked && picked.entry.id !== ownerId) noteOntologyUse(t, r, picked.entry.id, detail);
  };
  const span = <T>(context: ChordContext, attrs: Record<string, string | number>, fn: (s: { setAttributes(a: Record<string, string | number | boolean>): void }) => Promise<T>) =>
    childSpan(context, { name: "kumi.ontology.query", attributes: attrs }, fn);

  tools.push({
    name: "describe_ontology",
    label: ONTOLOGY_TOOL_LABELS.describe_ontology,
    description: catalog
      ? "读本体（系统提示词里只有目录）：带 ontology（目录里的标识）不带别的参数，返回那一套的摘要（类型、指标、口径、AI 指令、动作）；再带 type / metric / link / action 之一看那一项的全部细节，带 q 在那一套里按关键词筛。" +
        "带 query 按关键词找本体（目录里没列出的）。什么都不带时列出全部本体。这次对话只用过一套本体时 ontology 可以不写。"
      : "读绑定的本体：不带参数是概览（类型、关系、指标、分群、动作的名字与一句话；本体大时只列名字与每类数量，可以 q 按关键词筛、page 翻页）；带 type / metric / link / action 之一看那一项的全部细节（属性、验证规则、AI 指令、口径、可按的维度、版本、能不能算）。",
    parameters: dParams,
    executionMode: "sequential",
    async execute(_id, raw, _u, toolContext, _inv, context) {
      const params = raw as DescribeArgs & { ontology?: string; query?: string };
      // 公共本体里有要先同步才能算的指标：把 sync_data 加进这次运行（用户在新对话里直接说「把订单同步下来」时也能用；S 按需同步）
      const { activateSyncIfNeeded } = await import("./sync-tools.ts");
      await activateSyncIfNeeded(toolContext, context);
      const cat = toolContext.ontologyCatalog;
      const detailAsked = !!(params.type || params.metric || params.link || params.action);
      if (cat) {
        const out = await describeCatalog(kit, toolContext, context, cat, params, detailAsked);
        if (out) return kit.textResult(await withGlossary(toolContext, out));
      }
      const picked = await pickedScope(toolContext, context, params.ontology, params.type ?? params.metric);
      const scoped = picked?.rt;
      const ontologyId = params.type ? (scoped ?? toolContext.ontology)?.types.get(params.type)?.ontologyId : undefined;
      const r = await guard(kit, toolContext, context, ontologyId, scoped);
      try {
        // 目录模式下只写了 ontology：给那一套的摘要（与系统提示词里的摘要同一份写法，3,000 tokens 上限）
        if (picked && !detailAsked && !params.q && !params.page) {
          noteOntologyUse(toolContext, picked.rt, picked.entry.id, ["describe"]);
          return kit.textResult(await withGlossary(toolContext, ontologySummaryForScope(picked.rt, picked.entry)));
        }
        const out = await describe(toolContext.ctx, r, params);
        noteOntologyUse(toolContext, r, (out as { ontology?: { id?: string } }).ontology?.id ?? picked?.entry.id, ["describe"]);
        return kit.textResult(await withGlossary(toolContext, out));
      } catch (e) {
        await recordMissingMetric(toolContext, r, e, params.metric);
        throw e;
      }
    },
  } as KumiTool<ToolContext, typeof describeParams, Record<string, never>> as never);

  tools.push({
    name: "resolve_entity",
    label: ONTOLOGY_TOOL_LABELS.resolve_entity,
    description:
      "把用户说的叫法（「双 11」、活动名、订单号、外部 ID、对象的别名）解析成本体里的对象，返回 { candidates: [{ _oid, type, title, score, matchedBy, exact, mode }], coverage, ambiguous, confident, note }。" +
      "context 传用户的原话，用来分辨同名对象（「Meta 上的品牌词」「2026 年双 11」）。用户提到具体对象时先调它，不限定 type 也可以。" +
      "coverage 为 full 时直接用第一个候选的 _oid（compute_metric 的 filters、query_objects 的 where），并在回答里说明选的是哪个；" +
      "partial 时用 ask_user 让用户从前几个候选里选（最多 4 个），不要猜；none 时照实说没找到。" +
      "同名的候选带 detail（编号 / 链接名、状态、库存等区分字段）：提问卡每个选项照写 detail 里的这些（「boots-reginapro-black · 在售 · 库存 2583」），不要只写「第 1 个同名」；" +
      "用户选了以后一直用那个候选的 _oid（compute_metric 的 filters 写 { 类型名: _oid }，例如 { product: _oid }；query_objects 的 where 写 { _oid }），不要再按名称算，状态照 detail 写、不要猜。" +
      "用户说的是主推那件时写 featured: true，按团队记下的主推记录给出它关联的商品（matchedBy 为 context，带链接名、状态、库存）；链接名、编号也可以直接作 text 查。" +
      "matchedBy 为 segment 的候选是分群（一组对象，例如「高潜活动」），_oid 是「segment:<分群名>」：把分群名作 query_objects 的 segment 或 compute_metric 的 filters.segment。",
    parameters: withOntology(resolveParams),
    executionMode: "sequential",
    async execute(_id, params, _u, toolContext, _inv, context) {
      const picked = await pickedScope(toolContext, context, (params as { ontology?: string }).ontology, params.type);
      const scoped = picked?.rt;
      const r = await guard(kit, toolContext, context, params.type ? (scoped ?? toolContext.ontology)?.types.get(params.type)?.ontologyId : undefined, scoped);
      return span(context, { tool: "resolve_entity", ...(params.type ? { type: params.type } : {}) }, async (s) => {
        let res: ResolveResult;
        let out: Awaited<ReturnType<typeof resolveResult>>["out"];
        let scenario: Awaited<ReturnType<typeof resolveResult>>["scenario"] = null;
        let trust: ResolveTrustDetails | null = null;
        try {
          const bad = fetchDeclaredErrors({ scope: params.scope });
          if (bad.length) throw new DeclaredRefusal(bad);
          ({ res, out, scenario, trust } = await resolveResult(toolContext.ctx, r, params, { signal: context.abortSignal }));
        } catch (e) {
          explain(e);
        }
        s.setAttributes({ rows: res!.candidates.length, coverage: res!.coverage });
        // 「没有」与消歧失败的「部分」记缺口（E1）；记不上不影响结果。说的是场景本体自己的名字、系统写的占位名时不是缺口
        if (((res!.coverage === "none" && !scenario) || res!.ambiguous) && !isUnnamedTitle(params.text)) {
          const top = res!.candidates[0];
          const ontologyId = (params.type ? r.types.get(params.type)?.ontologyId : top ? r.types.get(top.type)?.ontologyId : undefined) ?? (r.core && r.coreBound ? r.core.id : (r.scenarios[0]?.id ?? r.core?.id));
          if (ontologyId)
            await resolveGaps
              .record(toolContext, {
                ontologyId,
                kind: res!.coverage === "none" ? "resolve_none" : "resolve_partial",
                term: params.text,
                ...(res!.ambiguous ? { detail: { candidates: res!.candidates.slice(0, ASK_CHOICES_MAX).map((c) => c.title) } } : {}),
              })
              .catch((e) => console.warn("[ontology] recordGap failed", e));
        }
        const top = res!.candidates[0];
        noteUse(toolContext, r, picked, (top ? r.types.get(top.type)?.ontologyId : undefined) ?? (params.type ? r.types.get(params.type)?.ontologyId : undefined), top ? [`type:${top.typeTitle}`] : []);
        // 按主推记录认的对象：只给界面的「我替你做了这些选择」（details 不进模型上下文，结果文字不变）
        const result = kit.textResult(out!);
        return trust ? ({ ...result, details: trust } as unknown as typeof result) : result;
      });
    },
  } as KumiTool<ToolContext, typeof resolveParams, Record<string, never>> as never);

  tools.push({
    name: "query_objects",
    label: ONTOLOGY_TOOL_LABELS.query_objects,
    description:
      "按类型查本体里的对象（明细）：where 筛选、period 限定时间、sort 排序、select 只取部分属性、include 沿关系带出相连对象。" +
      `一页默认 ${QUERY_DEFAULT_LIMIT} 行、最多 ${QUERY_MAX_LIMIT} 行；实时类型直接查来源（每次最多 1,000 条、不翻页），团队维护的类型用 nextCursor 翻页。` +
      "要合计、比率、分组的数字用 compute_metric，不要自己把行加起来。结果里 truncated 为 true 时回答要说明数据不全；answerNotes 是这次查询的情况，回答时照做；" +
      "notes 是这个口径的注意事项，回答时照做。",
    parameters: withOntology(queryParams),
    executionMode: "sequential",
    async execute(callId, params, _u, toolContext, _inv, context) {
      const picked = await pickedScope(toolContext, context, (params as { ontology?: string }).ontology, params.type);
      const scoped = picked?.rt;
      const base = scoped ?? toolContext.ontology;
      const t = base ? typeOrFail(base, params.type) : null;
      const r = await guard(kit, toolContext, context, t?.ontologyId, scoped);
      // 多个场景都相关、用户没选：先问场景（发布门槛 J 类）；查的是公共本体的类型时不拦
      if (picked && !toolContext.ontologyEval && t?.ontologyId !== toolContext.ontology?.core?.id) {
        const inputs = await basisInputs(toolContext);
        // 看这次调用的结构：期间是相对今天的预设就是「当下」，不拦（审计 #19）
        const scene = sceneGate(toolContext, picked.entry.id, inputs.questions, inputs.lang, { period: params.period });
        if (scene) return kit.textResult(scene);
      }
      // 边想边取（server/engine/prefetch.ts）：和这次运行的推测是不是同一个需求只记账；取数按调用所在的运行记来源（命中推测时算省下的时间）
      void import("../engine/prefetch.ts").then((m) => m.noteRealCall(toolContext.runId, "query_objects", r, params as Record<string, unknown>));
      // 实时取数的分步进度只给界面（运行事件 tool_progress，live-progress.ts）：结果文字不变
      return withLiveOrigin({ kind: "user", runId: toolContext.runId }, async () => withLiveProgress(await progressSend(toolContext, callId), () => span(context, { tool: "query_objects", type: t!.name, mode: modeOf(t!) }, async (s) => {
        const started = Date.now();
        let out;
        try {
          out = await query(toolContext.ctx, r, { ...params, type: t!.name } as QueryArgs, context.abortSignal, toolContext.userText);
        } catch (e) {
          explain(e);
        }
        s.setAttributes({ rows: (out!.rows as unknown[]).length, ms: Date.now() - started });
        noteUse(toolContext, r, picked, t!.ontologyId, [`type:${t!.title}`]);
        return kit.textResult(out);
      })));
    },
  } as KumiTool<ToolContext, typeof queryParams, Record<string, never>> as never);

  tools.push({
    name: "compute_metric",
    label: ONTOLOGY_TOOL_LABELS.compute_metric,
    description:
      "按本体里的定义算指标（服务端算，不要自己加减乘除）：metric 写指标名，period 必填，groupBy 按维度分组，filters 筛选（营销活动等对象用 resolve_entity 给的 _oid）。" +
      "选维度：对象维度（例如「商品」）每个对象一行、同名的也分开；名称这类属性维度（例如「商品名称」）把同名的合成一行。问「各个颜色 / 每一件 / 同名的几款」时按对象维度分组，不要自己把明细加起来：同名的不同颜色、不同款在本体里是不同的对象，按对象维度分组就是逐个颜色、逐件看，不要说本体不能按颜色拆。" +
      "问某件商品的库存、销量：先用 resolve_entity 定位那件商品，再按它的 _oid 筛（{ product: _oid }），不要先不加筛选算全店；filters 写主推记录（{ monthly_featured: <记录 _oid> }）或 { featured: true } 时换成按它关联的商品算。" +
      "返回 { metric（名称、版本、口径）, rows: [{ group, value, numerator, denominator }], total, source（卡片「来源」写这个）, answerNotes（回答时必须照做的说明）, notes, … }。" +
      "notes 是这个口径的注意事项，回答时照做。" +
      '卡片里的数字用 $ref 引用这次结果，例如 { "$ref": "<这次的 id>#/rows/0/value" }、{ "$ref": "<id>#/total/value" }。' +
      "列「谁超过 X」这类名单：groupBy 按对象拆，再写 having（{ op: \">\", value: 1000 }），服务端筛好、从高到低排，照 rows 列全并用 show_card 表格带来源，不要自己从 rows 里挑。" +
      "排名问题（某个指标最高 / 最低的前 N 个）用 order + limit（例如 { order: \"asc\", limit: 3 }）：rows 是排好序的前 N 个（带 rank），卡片 $ref 引用这些行，这 N 个的合计用 topTotal（#/topTotal/value），不要自己加。",
    parameters: withOntology(metricParams),
    executionMode: "sequential",
    async execute(callId, params, _u, toolContext, _inv, context) {
      const picked = await pickedScope(toolContext, context, (params as { ontology?: string }).ontology, params.metric);
      const scoped = picked?.rt;
      const base = scoped ?? toolContext.ontology;
      let ontologyId: string | undefined;
      try {
        ontologyId = base ? findMetric(base, params.metric).ontologyId : undefined;
      } catch {
        ontologyId = undefined;
      }
      const r = await guard(kit, toolContext, context, ontologyId, scoped);
      const { clippedFrom } = normalizeMetricArgs(r, params);
      // 按资产里写的标准算（审计 #78）：声明的资产要是这次运行确实读过的，不然退回（先读再算）
      const basisAsset = (params as { basisAsset?: unknown }).basisAsset;
      if (basisAsset !== undefined) {
        const { runOf } = await import("../engine/run-context.ts");
        const bad = checkBasisAsset(basisAsset, runOf(toolContext.runId)?.assetsRead);
        if (bad) throw new DeclaredRefusal([bad]);
      }
      // 口径闸（发布门槛 A 类）：这个指标有多个口径、用户没指明时不算，先问（server/ontology/basis.ts）
      let basisNote = "";
      let basisTrust: import("../../shared/ontology/trust.ts").TrustBasis | undefined;
      let lang: TermLang = "zh";
      if (!toolContext.ontologyEval) {
        const inputs = await basisInputs(toolContext);
        lang = inputs.lang;
        // 多个场景都相关、用户没选：先问场景（server/ontology/scene-ask.ts，发布门槛 J 类）；看这次调用的期间与资产声明，不看原话
        const scene = picked && ontologyId !== toolContext.ontology?.core?.id ? sceneGate(toolContext, picked.entry.id, inputs.questions, lang, { period: params.period, asset: basisAsset !== undefined }) : null;
        if (scene) return kit.textResult(scene);
        let full: string | undefined;
        try {
          full = findMetric(r, params.metric).name;
        } catch {
          full = undefined;
        }
        if (full) {
          const p = params as typeof params & { basisQuote?: unknown; rememberQuote?: unknown; remember?: unknown };
          const gate = await basisGate(toolContext, r, full, inputs, { basis: p.basis, basisQuote: p.basisQuote, remember: p.remember === true || (typeof p.rememberQuote === "string" && !!p.rememberQuote.trim()), rememberQuote: p.rememberQuote, asset: basisAsset !== undefined }, [...(params.groupBy ?? []), ...Object.keys((params.filters as Record<string, unknown> | undefined) ?? {})]).catch((e) => {
            console.warn("[ontology] 口径判断失败，照常算：" + (e instanceof Error ? e.message : String(e)));
            return null;
          });
          if (gate && "blocked" in gate) return kit.textResult(gate.blocked);
          if (gate && "refused" in gate) throw new DeclaredRefusal(gate.refused);
          // 口径名 / perspective 写的 basis：按族核对后换成那个口径的全名
          if (gate && "metric" in gate && gate.metric && gate.metric !== full) params.metric = gate.metric;
          basisNote = gate?.note ?? "";
          basisTrust = gate && "trust" in gate ? gate.trust : undefined;
          // 只有平台口径这一种、用户没说口径：正文不再写「（平台口径）」，这个选择写进「我替你做了这些选择」（乔布斯评审 P1-8）
          basisTrust ??= onlyBasisTrust(r, full, toolContext.userText);
        }
      }
      // 排名比哪些（真实复测 r14 P0-2：同一句问话，模型有时自己传 sample: "all"，名单二选一）：默认口径固定；
      // sample: "all" 只在用户原话要求时生效（sampleQuote 核对得上用户的话），不然照默认算
      let sampleDropped = false;
      if (params.sample === "all" && (await heard(toolContext, "sampleQuote", (params as { sampleQuote?: unknown }).sampleQuote))) {
        const { sample: _s, ...rest } = params;
        params = rest as typeof params;
        sampleDropped = true;
      }
      // 边想边取（server/engine/prefetch.ts）：和这次运行的推测是不是同一个需求只记账；复用发生在实时取数那一层（同一个键），这里不改调用
      const prefetch = await import("../engine/prefetch.ts");
      void prefetch.noteRealCall(toolContext.runId, "compute_metric", r, params as Record<string, unknown>);
      // 同一轮里排在后面的几次计算：现在就在后台算起来（工具仍按顺序执行，轮到它们时取数合并进去；prefetch.ts）
      if (!toolContext.ontologyEval)
        prefetch.startRoundSiblings({
          ctx: toolContext.ctx,
          runId: toolContext.runId,
          callId,
          rt: r,
          ontology: (params as { ontology?: unknown }).ontology,
          ...(toolContext.userText ? { userText: toolContext.userText } : {}),
          ...(lang !== "zh" ? { locale: lang } : {}),
          current: params.metric,
          costLimited: (name) => metricCostLimited(r, findMetric(r, name)),
          normalize: (a) => void normalizeMetricArgs(r, a),
        });
      // 实时取数的分步进度只给界面（运行事件 tool_progress，live-progress.ts）：结果文字、details 都不变
      return withLiveOrigin({ kind: "user", runId: toolContext.runId }, async () => withLiveProgress(await progressSend(toolContext, callId), () => span(context, { tool: "compute_metric", metric: params.metric }, async (s) => {
        const started = Date.now();
        let out: Awaited<ReturnType<typeof metricResult>>;
        const trace = newMetricTrace();
        try {
          out = await metricResult(toolContext.ctx, r, params, { signal: context.abortSignal, userText: toolContext.userText, ...(lang !== "zh" ? { locale: lang } : {}), trace });
        } catch (e) {
          await recordMissingMetric(toolContext, r, e, params.metric);
          // 要先同步：把 sync_data 加进这次运行（下一轮起可用，跨轮保留；用户之后说「同步下来」也能用）
          if (e instanceof ApiError && e.code === "metric_unavailable" && (e.details as { sync?: unknown } | undefined)?.sync) {
            const { activateSyncTool } = await import("./sync-tools.ts");
            await activateSyncTool(toolContext, context);
          }
          explain(e);
        }
        // 长期间实时取不全（例如一年的趋势）：同步到 Kumi 就能算全（S 按需同步）
        if (out!.truncated && out!.mode === "live" && rangeDays(out!.period) > LONG_PERIOD_DAYS) {
          const m = r.metrics.get(out!.metric.name);
          const types = m ? metricSourceTypes(r, m).map((n) => r.types.get(n)?.title || n) : [];
          if (types.length) {
            const { activateSyncTool } = await import("./sync-tools.ts");
            await activateSyncTool(toolContext, context);
            out!.answerNotes.push(zh("This is a long period and live fetching couldn't get all of it. Besides saying the result is incomplete, tell the user in one sentence that syncing {types} to Kumi gets the full period; if they want that, call sync_data (metric \"{metric}\", question = the user's original question) to show the confirmation card", { types: types.join(", "), metric: out!.metric.name }));
          }
        }
        if (basisNote) out!.answerNotes.unshift(basisNote);
        // i18n-ignore：给模型看的说明
        if (sampleDropped && (out as { sample?: unknown }).sample) out!.answerNotes.push(`sample "all" was not applied: sampleQuote is not the user's own words asking to include them, so the ranking uses the default comparison set (see sample)`);
        if (clippedFrom) {
          const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
          out!.answerNotes.push(zh("The period runs to {asked}, but the later days haven't come and have no numbers: counted only up to today ({today}). In your answer and the card, describe it as up to today, not the whole period", { asked: md(clippedFrom), today: md(String((out as { period?: DateRange }).period?.to ?? "")) }));
        }
        // 在场景本体上按相对今天的期间算出来什么都没有（场景是某次活动的固定数据）：说的多半是当下，提醒换公共本体（多语言基线 ML-rank；看结构，不看原话）
        if (picked?.entry.layer === "scenario" && toolContext.ontology?.core && relativePeriod(params.period) && emptyResult(out!))
          out!.answerNotes.unshift(zh("「{title}」是某次活动的固定数据，这段时间（{from} 至 {to}）里没有数：用户问的是相对今天的一段时间，就用公共本体（ontology 写 \"core\"，实时数据）重算，不要把「没有数据」当结论", { title: picked.entry.title, from: String((out as { period?: DateRange }).period?.from ?? ""), to: String((out as { period?: DateRange }).period?.to ?? "") }));
        // 记下这次运行算出的数：回答结束时核对多口径数字（server/ontology/grounding.ts，门槛 B08）
        noteComputed(toolContext.runId, out!);
        // 单指标问数的快速通道按这次结果出卡片（server/engine/fast-answer.ts；只认它自己给出的那次调用）
        noteFastResult(toolContext.runId, callId, out!);
        // 实时查询：回答与卡片写明取数时间（门槛 B07，按用户的时区）
        const fetched = (out as { mode?: string; fetchedAt?: number }).mode === "live" ? (out as { fetchedAt?: number }).fetchedAt : undefined;
        if (fetched) {
          const { runOf } = await import("../engine/run-context.ts");
          const rm = r.metrics.get(out!.metric.name);
          out!.answerNotes.push(liveAnswerNote(fetched, (out as { period?: DateRange }).period, runOf(toolContext.runId)?.timeZone || undefined, { current: !!rm && !periodApplies(r, rm) }));
          // 短期缓存命中（server/ontology/live-cache.ts）：取数时间就是当初那次，如实说「数据取于 N 秒前」，不说成刚刚现取
          const age = (out as { dataAgeSeconds?: number }).dataAgeSeconds;
          // 只写事实（不写「用户要…」这类会被照抄的指令，评审 P0-4）；取数时间卡片上有，正文不用提
          if (age !== undefined) out!.answerNotes.push(`这次的数是 ${age} 秒前取的（短时间内同样的问题直接复用那次的数），卡片上会写取数时间`);
        }
        // 界面语言是英文 / 日文：指标名、口径名、出处给一份界面语言的叫法（本体只有中文名时按词典翻，翻不了注上原名；发布门槛 K05；
        // 卡片出处按 display.lang 与界面语言对上才用它，src/features/cards/sources.ts）。不猜用户的语言（fix/reply-language）
        if (lang !== "zh") {
          // 本体保存后生成的叫法优先（审计 #150），词表补位
          const dict = termDict(r, lang);
          const display = { title: displayName(out!.metric.title ?? out!.metric.name, lang, dict), lang };
          out = { ...out!, display, source: translateTerms(out!.source, lang, dict) } as typeof out;
          // i18n-ignore：给模型看的说明
          out!.answerNotes.unshift(`Metric, basis and channel names: display and source give them in ${lang === "ja" ? "Japanese" : "English"} ("${display.title}"). When your reply is not in Chinese, write these names in the language of your reply (use these as reference), and do not use the Chinese metric or basis names in the answer or cards`);
        }
        // 背景（server/ontology/context/attach.ts）：按广告活动看时附带主推商品的库存；问原因时提示用 find_context 查同期背景
        // （团队记的背景信息与外部事件一起，只数条数）。只读、两件事并行、总共限时 4 秒，出错不影响数字
        if (!toolContext.ontologyEval) {
          try {
            const { attachContext } = await import("./context/attach.ts");
            await attachContext(asUser(toolContext.ctx), r, out! as never, { filters: params.filters as Record<string, unknown> | undefined, groupBy: params.groupBy, signal: context.abortSignal });
          } catch (e) {
            console.warn("[ontology] 附带背景失败：" + (e instanceof Error ? e.message : String(e)));
          }
        }
        s.setAttributes({ type: out!.metric.name, mode: out!.mode, rows: out!.rows.length, ms: Date.now() - started });
        // 成功的提问（P1 E1 → E5 补基准题）：运行结束时只记问题哈希与算过的指标
        const unit = gapUnit(r, r.metrics.get(out!.metric.name)?.ontologyId);
        if (unit) await noteMetricComputed(toolContext, unit, out!.metric.name);
        noteUse(toolContext, r, picked, r.metrics.get(out!.metric.name)?.ontologyId ?? ontologyId, [`metric:${out!.metric.title ?? out!.metric.name}`]);
        // 「怎么算的」「我替你做了这些选择」：只给界面（details 不进模型上下文，结果文字不变）；写不出来不影响数字
        const result = kit.textResult(out!);
        let trust: ReturnType<typeof metricTrustOf> = null;
        try {
          trust = metricTrustOf(r, out!.metric.name, params.period as never, params.filters as Record<string, unknown> | undefined, trace, basisTrust);
          // 用户原话里说时间的那几个字（periodQuote，任何语言由模型声明）：对得上用户的话就写进「我替你做了这些选择」（模型把「最近 30 天」换算成具体日期时，
          // 界面照用户的说法写；真实复测 r8 q3b）。对不上不写，不退回（不影响数字）
          const said = trust ? await heardPeriod(toolContext, params.periodQuote) : null;
          if (trust && said) trust.period.quote = said;
          if (trust && clippedFrom) trust.period.clippedFrom = clippedFrom;
          // 认证（T 可信与可控）：谁、何时认证为团队口径——只给界面（来源行的标记、「怎么算的」的「认证」一行）
          const cert = trust ? certificationOf(r, out!.metric.name) : null;
          if (trust && cert) trust.certified = await certificationView(asUser(toolContext.ctx), cert);
        } catch (e) {
          console.warn("[ontology] 怎么算的说明没写出来：" + (e instanceof Error ? e.message : String(e)));
        }
        // 排名只比了有意义的样本：回答下面会有「看 N 个没有…的」，后台把它要的数预取进缓存（只读）
        if (trust?.sample?.zeroNumerator && !trust.sample.all && !toolContext.ontologyEval) prefetch.prefetchSampleNext(toolContext.runId, r, params as MetricArgs);
        return trust ? ({ ...result, details: trust } as unknown as typeof result) : result;
      })));
    },
  } as KumiTool<ToolContext, typeof metricParams, Record<string, never>> as never);

  // 改进建议（P1 E1）：基准问题评估里不编译（评估运行不记缺口）
  if (!tc.ontologyEval) {
    tc.labels.set(REPORT_GAP_TOOL, REPORT_GAP_LABEL);
    tc.approvalPolicy.set(REPORT_GAP_TOOL, () => false);
    kit.markIdempotent(tc, REPORT_GAP_TOOL, false);
    tools.push({
      name: REPORT_GAP_TOOL,
      label: REPORT_GAP_LABEL,
      description:
        "用户纠正你对本体数据的理解（叫法、口径、范围），或问到本体里没有的概念时，调它记一笔（只记叫法，不记整句话；不用确认），然后照常回答。" +
        "攒够几次后，本体的编辑者会在「待处理」里看到并决定怎么补。不要为同一个叫法在一次对话里反复记。" +
        "用户想要的东西这次做不成（没接的平台、能看不能改、没有搭建权限做不了看板 / 技能），也用它记（kind 见参数）——不要只让用户去找所有者；这次就能做的（接平台、建自动化、做看板）直接去做，不用记。" +
        "用户说「X 的负责人就是 Y」（指定谁负责）不是叫法缺口：有 propose_ontology_changes 时提一条负责人变更（kind: owner，Y 是文字列就写 byName），没有就告诉用户请能编辑本体的人让 Kumi 在搭建本体时配。",
      parameters: reportGapParams,
      executionMode: "sequential",
      async execute(_id, params, _u, toolContext, _inv, context) {
        const r = await guard(kit, toolContext, context);
        if (SUGGEST_GAP_KINDS.has(params.kind)) {
          await recordSuggestGap(toolContext, params);
          return kit.textResult({ recorded: true, note: REPORT_SUGGEST_NOTE });
        }
        const ontologyId = gapUnit(r);
        if (ontologyId)
          await resolveGaps
            .record(toolContext, { ontologyId, kind: params.kind === "correction" ? "correction" : "resolve_none", term: params.term, ...(params.expected ? { detail: { expected: params.expected } } : {}) })
            .catch((e) => console.warn("[ontology] recordGap failed", e));
        const result = kit.textResult({ recorded: true, note: REPORT_GAP_NOTE });
        // 纠正即沉淀（T 可信与可控，设计 §2）：只给界面的 details——回答下面问一句「下次也按这个算？」，按发起人的权限出「存成团队口径 / 存成我的记忆」
        if (params.kind !== "correction" || !ontologyId || !params.expected?.trim()) return result;
        const details = await correctionDetails(toolContext, r, ontologyId, params.term, params.expected).catch(() => null);
        return details ? ({ ...result, details } as unknown as typeof result) : result;
      },
    } as KumiTool<ToolContext, typeof reportGapParams, Record<string, never>> as never);
  }

  return tools;
}
