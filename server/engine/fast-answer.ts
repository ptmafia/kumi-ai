// 单指标问数的快速通道（feat/ux-fast-answer；识别规则是 shared/fast-answer.ts 的纯函数）。
//
// 认出「一个指标 + 一个时间（+ 一个维度选项）」、而且能无歧义地对上公共本体里的一个指标时，这次运行的头两轮不问模型：
//   第 1 轮：provider 层（durable/generation-params.ts 的 prefill）直接给出一次 compute_metric 调用（参数由这里定好）；
//            工具照常由 harness 执行——口径闸、场景闸、实时取数进度、「怎么算的」「我替你做了这些选择」、出处、运行保护都是原来那一套；
//   第 2 轮：算成了（有一个数、取全了、没有来源出错）就再给出一次 show_card（kpi，数字用 $ref 引用这次结果），卡片核对照常；
//            没算成就不再代答，交给模型按结果处理（模型照常看到这次调用和结果）；
//   之后：模型照常接着写（隐藏提示里说明前两轮是系统做的、卡片用户已经看到），可以追问、深入；正文数字核对照常生效。
// 卡片一出来（deliver 里看到这张卡片的结果）就发运行事件 fast_answer：首个有用内容的时间与回答下面的 2–3 个下一步；
// 运行结束时记一个 span（kumi.run.speed：首张卡片 / 首段文字 / 完成的时间，快速通道与否），所有顶层运行都记，方便持续统计。
// 有任何歧义（口径不止一个、场景要先问、记忆里有定义或写数要求、在搭建里、@ 了资产、附件……）都不走快速通道。
// 关掉：KUMI_FAST_ANSWER=off。
import { createHash } from "node:crypto";
import { getCurrentTools } from "@earendil-works/pi-ai";
import type { RunRecord } from "./run-context.ts";
import { runOf } from "./run-context.ts";
import { onRunFinished } from "./run-hooks.ts";
import { emit } from "../runtime.ts";
import { recordSpan, rootSpanId } from "./telemetry.ts";
import { isKumiConfig } from "../../shared/assistant.ts";
import { platformLabel } from "../../shared/ontology/labels.ts";
import { splitUserContent } from "../../shared/references.ts";
import { displayName, termIn, translateTerms, type TermLang } from "../../shared/ontology/term-dictionary.ts";
import { dateSpan, FAST_ANSWER_EVENT, fastNextSteps, periodPhrase, recognizeFastQuestion, termSpans, type FastAnswerInfo, type FastMetricEntry, type FastNextStep, type FastOption, type FastPeriod } from "../../shared/fast-answer.ts";
import type { OntologyRuntime, RuntimeMetric } from "../ontology/runtime.ts";
import { labelNames, metricLabels, optionLabels, variantLabels } from "../../shared/ontology/name-labels.ts";

const warn = (what: string, e: unknown) => console.warn(`[fast-answer] ${what}：` + (e instanceof Error ? e.message : String(e)));

export type FastCall = { id: string; name: string; arguments: Record<string, unknown> };

/** 这次运行的快速通道计划（只在本进程；重启续跑时没有，照常交给模型） */
export type FastPlan = {
  runId: string;
  /** 用户这句话（找到这次运行的那条输入用） */
  input: string;
  lang: TermLang;
  period: FastPeriod;
  metric: { name: string; title: string; format?: string };
  filter?: FastOption;
  /** compute_metric 的参数 */
  args: Record<string, unknown>;
  ids: { metric: string; card: string };
  nextSteps: FastNextStep[];
  /** 运行开始的时刻（runs.createdAt：用户发出这条消息） */
  startedAt: number;
  /** compute_metric 的结果（工具执行完记下，第 2 轮按它出卡片） */
  result?: Record<string, unknown>;
  /** 卡片给出去了（第 2 轮）/ 显示出来了（deliver 看到卡片结果） */
  cardGiven?: boolean;
  cardShownAt?: number;
  /** 没走完的原因（记进 span） */
  stopped?: string;
};

const plans = new Map<string, FastPlan>();
/** 没走快速通道的原因（运行号 → 原因；运行结束记进 span 后删掉，只留最近的 2000 次） */
const skips = new Map<string, string>();
export const fastPlanOf = (runId: string): FastPlan | undefined => plans.get(runId);

/** 工具调用号：按运行号固定（崩溃后同一个请求重放得到同一个号），只用 [A-Za-z0-9_]（各家服务商都收） */
const callId = (runId: string, k: "m" | "c") => `call_kf${createHash("sha256").update(runId).digest("hex").slice(0, 16)}${k}`;

const textOf = (content: unknown): string | null => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  // 带图片 / 附件拼进来的多段内容：不走快速通道
  if (content.length !== 1 || content[0]?.type !== "text") return null;
  return String(content[0].text ?? "");
};

const PAREN = /^(.*?)[（(]([^（）()]+)[）)]\s*$/;
const baseTitle = (t: string) => (PAREN.exec(t)?.[1] ?? t).trim();

/** 口径的一个变体（族里的一个指标）：口径名、全名、视角（结构字段）、本体保存后生成的各语言叫法 */
type QualifierVariant = { name: string; label: string; title: string; perspective?: string };

/**
 * 一个口径自己的叫法（原样，不规范化：识别规则自己按整词 / 逐字认）：口径名、全名与英日写法、本体保存后生成的各语言叫法（口径名与全名，
 * 审计 #138：西语本体的「atribuido」、韩文问法），加上视角（perspective，结构字段）是平台自报时「平台口径」的常见说法。不再对口径名用正文正则猜是哪种口径
 */
function ownQualifierTerms(v: QualifierVariant, rt?: Pick<OntologyRuntime, "core" | "scenarios" | "metrics">): string[] {
  const m = rt?.metrics.get(v.name);
  const own = m ? [...labelNames(variantLabels(rt!, m)), ...labelNames(metricLabels(rt!, m))] : [];
  const out = [v.label, v.title, translateTerms(v.label, "en"), translateTerms(v.label, "ja"), ...own];
  // i18n-ignore：视角 platform 的常见说法（三语）
  if (v.perspective === "platform") out.push("平台 ROAS", "platform roas", "platform-reported", "platform reported", "platform basis", "プラットフォーム基準", "媒体基準");
  return out.filter((x) => !!x && x.trim().length >= 2);
}

/** 口径族的全部叫法（识别时这些字算这句话的一部分）：各口径自己的叫法，加上「口径」这类泛称 */
function qualifierTerms(v: QualifierVariant, rt?: Pick<OntologyRuntime, "core" | "scenarios" | "metrics">): string[] {
  // i18n-ignore：按用户的话认口径（三语）（快路：没命中只会变慢，交给模型照常做）
  return [...ownQualifierTerms(v, rt), "口径", "basis", "基準"];
}

/**
 * 快速通道 / 推测取数自己认口径（快路，审计 #80 的「快速通道仍按快路保留」）：这句话里原样出现了族里恰好一个口径自己的叫法（「平台口径」「platform-reported」）时，
 * 返回那个口径和说到它的那几个字（代答的 compute_metric 写进 basis / basisQuote，和模型声明走同一道口径闸）。认不出返回 null——交给模型声明或先问，不当成「没指明」。
 */
export function fastBasisOf(text: string, fam: { variants: QualifierVariant[]; term?: string }, rt?: Pick<OntologyRuntime, "core" | "scenarios" | "metrics">): { metric: string; quote: string } | null {
  const t = String(text ?? "").normalize("NFKC").toLowerCase();
  // 只属于这个口径的同义词（「平台 ROAS」「归因 ROAS」）也算它自己的叫法；几个口径共有的（「ROAS」）不算；
  // 族的叫法本身（团队把「ROAS」登记成某个口径的叫法）也不算「用户点名了」——那是团队定的口径，交给 resolveBasis
  const famTerm = (fam.term ?? "").normalize("NFKC").trim().toLowerCase();
  const syn = (name: string) => ((rt?.metrics.get(name)?.def.synonyms ?? []) as string[]).filter((x) => x.normalize("NFKC").trim().toLowerCase() !== famTerm);
  // 叫法（含各语言叫法）几个口径都有的（「ROAS」「ROI」）不算哪一个口径自己的
  const termsOf = (v: QualifierVariant) => [...ownQualifierTerms(v, rt), ...syn(v.name)].map((x) => x.trim()).filter(Boolean);
  const count = new Map<string, number>();
  for (const v of fam.variants) for (const x of new Set(termsOf(v).map((y) => y.toLowerCase()))) count.set(x, (count.get(x) ?? 0) + 1);
  const spans = fam.variants.map((v) => ({ v, spans: termsOf(v).filter((x) => (count.get(x.toLowerCase()) ?? 0) < 2).flatMap((q) => termSpans(t, q)) }));
  // 说到的是更长的那个叫法（「平台 ROAS」里的「ROAS」）：被别的口径更长的叫法整个盖住的不算
  const covered = (a: { from: number; to: number }, self: QualifierVariant) => spans.some((o) => o.v !== self && o.spans.some((b) => b.from <= a.from && b.to >= a.to && b.to - b.from > a.to - a.from));
  const hits: { metric: string; quote: string }[] = [];
  for (const { v, spans: ss } of spans) {
    const span = ss.find((a) => !covered(a, v));
    if (span) hits.push({ metric: v.name, quote: t.slice(span.from, span.to) });
  }
  return hits.length === 1 ? hits[0] : null;
}

/** 金额属性上的求和度量 */
function currencyMeasure(rt: OntologyRuntime, measure: { onType: string; agg: string; property?: string } | null | undefined): boolean {
  if (!measure || measure.agg !== "sum" || !measure.property) return false;
  return rt.types.get(measure.onType)?.properties.find((p) => p.name === measure.property)?.type === "currency";
}

/** 花钱类指标（结构）：简单指标，度量是金额求和，而且是某个比率指标（格式 ratio，分子也是金额：ROAS = 转化价值 ÷ 花费）的分母 */
function isSpendMetric(rt: OntologyRuntime, m: RuntimeMetric, measureOfSync: typeof import("../ontology/runtime.ts").measureOf): boolean {
  const def = m.def as { type?: string; measure?: string };
  if (def.type !== "simple" || !def.measure) return false;
  const mine = measureOfSync(rt, m, def.measure);
  if (!mine || !currencyMeasure(rt, mine)) return false;
  for (const r of rt.metrics.values()) {
    const d = r.def as { type?: string; format?: string; numerator?: string; denominator?: string };
    if (d.type !== "ratio" || d.format !== "ratio" || !d.numerator || !d.denominator || r.ontologyId !== m.ontologyId) continue;
    const den = measureOfSync(rt, r, d.denominator);
    if (den?.fullName === mine.fullName && currencyMeasure(rt, measureOfSync(rt, r, d.numerator))) return true;
  }
  return false;
}

/** 公共本体的指标目录（给识别规则）：叫法 = 标题、标题主干、同义词、译名；口径的叫法；能筛的单选维度选项 */
export async function fastCatalog(rt: OntologyRuntime, ontologyId: string): Promise<{ entries: FastMetricEntry[]; metrics: Map<string, RuntimeMetric> }> {
  const { basisFamilies, basisAvailable } = await import("../ontology/basis.ts");
  const { measureOf } = await import("../ontology/runtime.ts");
  const { resolveDimension } = await import("../ontology/metrics.ts");
  const families = basisFamilies(rt);
  const metrics = new Map<string, RuntimeMetric>();
  const entries: FastMetricEntry[] = [];
  for (const m of rt.metrics.values()) {
    // 要先同步的口径同步好了也在目录里（自有口径 ROAS、MER：认得出「ROAS」有几个口径、团队定的是哪个；本体实测 2026-10-27 P0-2）
    if (m.ontologyId !== ontologyId || !basisAvailable(rt, m)) continue;
    metrics.set(m.name, m);
    const base = baseTitle(m.def.title);
    // 本体保存后生成的各语言叫法也算这个指标的叫法（审计 #138 / #150）
    const terms = new Set<string>([m.def.title, base, ...(m.def.synonyms ?? []), ...labelNames(metricLabels(rt, m))]);
    for (const lang of ["en", "ja"] as const) {
      const t = termIn(base, lang) ?? translateTerms(base, lang);
      if (t && t !== base) terms.add(t);
    }
    const f = families.find((x) => x.variants.some((v) => v.name === m.name));
    const qualifiers = f ? [...new Set(f.variants.flatMap((v) => qualifierTerms(v, rt)))] : [];
    const def = m.def as { measure?: string; numerator?: string; dimensions?: string[] };
    const onType = measureOf(rt, m, (def.measure ?? def.numerator)!)?.onType;
    const options: FastOption[] = [];
    for (const dim of onType ? (def.dimensions ?? []) : []) {
      const d = resolveDimension(rt, onType!, dim);
      const prop = d && (d.kind === "prop" || d.kind === "path") ? d.prop : null;
      const owner = d?.kind === "path" ? d.target.name : onType!;
      for (const o of ((prop as { options?: { value: string; label?: string }[] } | null)?.options ?? [])) {
        options.push({ dimension: dim, value: o.value, label: o.label || platformLabel(o.value, o.value) });
        // 选项的各语言叫法（「골드」之于「金卡」）：同一个选项多写几个叫法，识别时都认
        for (const alt of labelNames(prop ? optionLabels(rt, owner, prop.name, o.value) : undefined)) options.push({ dimension: dim, value: o.value, label: alt });
      }
    }
    // 花钱类（「花了 / spent / 使った」也算说到它）：按结构认（审计 #138）——它的度量是某个比率指标（ROAS 这类，格式 ratio、分子是金额）的分母，不看标题、同义词的字
    const spendVerb = isSpendMetric(rt, m, measureOf);
    entries.push({ name: m.name, terms: [...terms], ...(qualifiers.length ? { qualifiers } : {}), ...(spendVerb ? { spendVerb } : {}), ...(options.length ? { options } : {}) });
  }
  return { entries, metrics };
}

/**
 * 这次运行要不要走快速通道：返回计划（并登记），不走返回 null。只读、不写库；出错一律按不走处理。
 * tools：这次首轮可用的工具名（compute_metric、show_card 都要在）。
 */
export async function planFastAnswer(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<FastPlan | null> {
  try {
    const plan = await decide(rec, content, tools);
    if (plan) plans.set(rec.runId, plan);
    return plan;
  } catch (e) {
    warn("判断快速通道失败，照常交给模型", e);
    return null;
  }
}

async function decide(rec: RunRecord, content: unknown, tools: ReadonlySet<string>): Promise<FastPlan | null> {
  if (process.env.KUMI_FAST_ANSWER === "off") return null;
  // 没走的原因记进运行速度 span（fastSkip），方便看哪类问法还没进快速通道
  const skip = (why: string) => {
    skips.set(rec.runId, why.slice(0, 80));
    if (skips.size > 2000) skips.delete(skips.keys().next().value as string);
    return null;
  };
  const tc = rec.tc;
  // 只给 Kumi 自己的顶层对话；@ 点名的 Agent、子运行、评估、搭建里都不走
  if (rec.parentRunId || !tc.ontology || tc.ontologyEval || !tc.effectiveCfg || !isKumiConfig(tc.effectiveCfg) || rec.mention?.role === "mentioned") return skip("not_kumi");
  if (!tools.has("compute_metric") || !tools.has("show_card")) return skip("tools");
  const { activeBuild } = await import("./build-modes.ts");
  if (activeBuild(tc.build)) return skip("build");
  const text = textOf(content);
  if (text === null || !text.trim() || (tc.userText !== undefined && tc.userText.trim() !== text.trim())) return skip("text");
  if (splitUserContent(text).refs.length) return skip("refs");
  const full = tc.ontology;
  const core = full.core;
  if (!core) return skip("no_core");
  // 场景：只有一个相关、意图判断判定几个都可能（要先问）、或这次对话在用某个场景时交给模型。
  // 其余（没有相关的、只有关键词命中几个、意图判断拿不准）照常认：快速通道只认「相对今天的期间 + 指标」这种问法，说的就是当下，用公共本体（审计 #19：不按原话猜当下）
  const { submitSceneAsk } = await import("../ontology/scene-ask.ts");
  const relevant = tc.ontologyCatalog?.relevant ?? [];
  if (relevant.length === 1) return skip("scene_scope");
  if ([...(tc.ontologyInUse ?? [])].some((id) => id !== core.id)) return skip("in_use");
  // 目录模式按公共本体那一套算（与 compute_metric 的 pickScope 同一个运行时）
  let rt = full;
  let scope: string | undefined;
  if (tc.ontologyCatalog) {
    const entry = tc.ontologyCatalog.entries.find((e) => e.layer === "core");
    if (!entry) return skip("no_core_entry");
    const { scopeRuntime } = await import("../ontology/kumi-scope.ts");
    const { agentCfgOf } = await import("./agent-cfg.ts");
    rt = await scopeRuntime(tc, await agentCfgOf(tc), entry);
    scope = entry.slug;
  }
  const { entries, metrics } = await fastCatalog(rt, core.id);
  const r = recognizeFastQuestion(text, entries);
  if (!r.ok) return skip(`recognize ${r.reason} ${(r as { detail?: string }).detail ?? ""}`);

  const basis = await import("../ontology/basis.ts");
  const inputs = await basis.basisInputs(tc);
  if (submitSceneAsk({ ...tc, userText: text }, inputs.questions)) return skip("scene_ask");
  // 指标：一个、不在口径族里；或同一族、话里原样说了其中一个口径（快路认，代答时写进 basis / basisQuote），或本会话的选择、个人记忆定了一个口径
  let name: string | null = null;
  let said: { metric: string; quote: string } | null = null;
  const fams = new Set(r.metrics.map((n) => basis.familyOf(rt, n)?.key ?? `one:${n}`));
  if (fams.size !== 1) return skip("families");
  const fam = basis.familyOf(rt, r.metrics[0]);
  if (!fam) name = r.metrics.length === 1 ? r.metrics[0] : null;
  else {
    said = fastBasisOf(text, fam, rt);
    const res = said ? null : basis.resolveBasis(rt, fam, { questions: inputs.questions, memories: inputs.memories });
    if (said) name = said.metric;
    else if (res?.kind === "answered" || res?.kind === "memory" || res?.kind === "team") name = res.metric;
  }
  // 隐藏提示会要求先问口径（与 intent-hints.ts 同一个判断：候选场景 + 公共本体，没有候选时看全部）：照原路径先问；快路自己认出口径的那个族不算
  const { basisScopeIds } = await import("../ontology/scene-ask.ts");
  const ids = basisScopeIds({ ...tc, userText: text });
  if (basis.unresolvedFamilies(full, text, inputs, ids, said ? new Set([said.metric]) : undefined).length) return skip("basis_ask");
  // 个人记忆里定义过这句话里的叫法、或有写数的要求：按记忆答要模型拿主意
  // （按写入时声明的结构判断：定义的说法出现在这句话里，或有写数要求——系统代答的模板不会换单位）
  const { memoryEntriesFor, memoryDefinitions, memoryFormatRules } = await import("./intent-hints.ts");
  const memories = await memoryEntriesFor(tc, rec.agent);
  if (memoryDefinitions(memories, text).length || memoryFormatRules(memories, text).length) return skip("memory");
  const m = name ? metrics.get(name) : undefined;
  if (!m) return skip("ambiguous_metric");
  const { periodApplies } = await import("../ontology/trust.ts");
  if (!periodApplies(rt, m)) return skip("period_not_applies");
  // 选项筛选要是这个指标能筛的维度
  if (r.filter && !(entries.find((e) => e.name === m.name)?.options ?? []).some((o) => o.dimension === r.filter!.dimension && o.value === r.filter!.value)) return skip("filter");

  const lang = inputs.lang;
  // 卡片标题、项名用正文同一个叫法（没有别的口径时不带「（平台口径）」，乔布斯评审 P2-1）
  const { plainMetricTitle } = await import("../ontology/answer-text.ts");
  const title = displayName(plainMetricTitle(rt, m.name) ?? m.def.title, lang);
  // 代答的调用写认出的口径与原话（和模型声明走同一道口径闸）；期间是预设，性质与说法由服务端按预设推
  const args: Record<string, unknown> = {
    metric: m.name,
    period: r.period,
    ...(said ? { basis: [said.metric], basisQuote: said.quote } : {}),
    ...(r.filter ? { filters: { [r.filter.dimension]: r.filter.value } } : {}),
    ...(scope ? { ontology: scope } : {}),
  };
  const startedAt = await runStartedAt(rec);
  return {
    runId: rec.runId,
    input: text,
    lang,
    period: r.period,
    metric: { name: m.name, title, ...(m.def.format ? { format: m.def.format } : {}) },
    ...(r.filter ? { filter: r.filter } : {}),
    args,
    ids: { metric: callId(rec.runId, "m"), card: callId(rec.runId, "c") },
    nextSteps: await nextStepsFor(rt, m, r.filter, r.period, lang, title),
    startedAt,
  };
}

async function runStartedAt(rec: RunRecord): Promise<number> {
  try {
    const { repo } = await import("../db/data-source.ts");
    const { Runs } = await import("../db/entities.ts");
    const row = await repo(Runs).findOne({ where: { id: rec.runId }, select: { id: true, createdAt: true } });
    if (row?.createdAt) return Number(row.createdAt);
  } catch (e) {
    warn("读运行开始时间失败", e);
  }
  return rec.startedAt ?? Date.now();
}

/** 回答下面的下一步：能拆开的维度（对象维度在前）、本体里有没有目标类背景信息 */
async function nextStepsFor(rt: OntologyRuntime, m: RuntimeMetric, filter: FastOption | undefined, period: FastPeriod, lang: TermLang, title: string): Promise<FastNextStep[]> {
  const { measureOf } = await import("../ontology/runtime.ts");
  const { resolveDimension, dimensionTitle } = await import("../ontology/metrics.ts");
  const def = m.def as { measure?: string; numerator?: string; dimensions?: string[] };
  const onType = measureOf(rt, m, (def.measure ?? def.numerator)!)?.onType;
  const objects: { name: string; title: string }[] = [];
  const props: { name: string; title: string }[] = [];
  for (const dim of onType ? (def.dimensions ?? []) : []) {
    if (dim === "date" || dim === filter?.dimension) continue;
    const d = resolveDimension(rt, onType!, dim);
    if (!d || d.kind === "date") continue;
    const item = { name: dim, title: displayName(dimensionTitle(rt, onType!, dim), lang) };
    ((d.kind === "path" && !d.prop) || d.kind === "self" ? objects : props).push(item);
  }
  const hasGoal = [...rt.types.values()].some((t) => (t as { context?: { kind?: string } }).context?.kind === "goal");
  return fastNextSteps({ lang, period, metric: title, ...(filter ? { filter: displayName(filter.label, lang) } : {}), breakdowns: [...objects, ...props], hasGoal });
}

// ---------------------------------------------------------------- provider 层：头两轮的回答

type Msg = { role?: string; content?: unknown; toolCallId?: string; isError?: boolean };
const msgText = (c: unknown): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { type?: string; text?: string }) => (b?.type === "text" ? (b.text ?? "") : "")).join("") : "");
const callsOf = (m: Msg): { id?: string; name?: string }[] => (m.role === "assistant" && Array.isArray(m.content) ? (m.content as { type?: string; id?: string; name?: string }[]).filter((b) => b?.type === "toolCall") : []);

/**
 * 这次请求要不要代答（generation-params.ts 的 prefill）：只看请求里的消息，同一状态总给同一个答案（崩溃重放一致）。
 *   - 这次运行的输入之后还没有助手消息：给 compute_metric；
 *   - 紧跟着就是这次 compute_metric 的结果、算成了：给 show_card；
 *   - 其余（含压缩请求、工具不在、结果出错）：null，照常发给模型。
 */
export function fastPrefill(plan: FastPlan): (context: unknown) => FastCall[] | null {
  return (context) => {
    try {
      const c = context as { messages?: Msg[]; tools?: { name?: string }[] };
      const messages = c?.messages;
      if (!Array.isArray(messages)) return null;
      // 工具声明在记录里的系统消息上（pi-ai 1.x；演示流同样这样取）；老写法的 context.tools 也认
      const names = new Set([...(c.tools ?? []), ...getCurrentTools(messages as never)].map((t) => t?.name));
      if (!names.has("compute_metric") || !names.has("show_card")) return null;
      // 这次运行的输入：最后一条以这句话开头的用户消息（请求里末尾会追加回复语言提醒，只改这次请求）
      let at = -1;
      const input = plan.input.trim();
      for (let i = messages.length - 1; i >= 0; i--)
        if (messages[i]?.role === "user" && msgText(messages[i].content).trim().startsWith(input)) {
          at = i;
          break;
        }
      if (at < 0) return null;
      const after = messages.slice(at + 1).filter((m) => m?.role === "assistant" || m?.role === "toolResult");
      if (!after.length) return [{ id: plan.ids.metric, name: "compute_metric", arguments: plan.args }];
      // 第 2 轮：前面只有这次的 compute_metric 和它的结果
      const [a, t, ...rest] = after;
      if (rest.length || !a || !t || callsOf(a).length !== 1 || callsOf(a)[0].id !== plan.ids.metric || t.role !== "toolResult" || t.toolCallId !== plan.ids.metric) return null;
      if (t.isError) return stop(plan, "metric_error");
      const card = fastCard(plan);
      if (!card) return null;
      plan.cardGiven = true;
      return [{ id: plan.ids.card, name: "show_card", arguments: card }];
    } catch (e) {
      warn("代答判断出错，照常交给模型", e);
      return null;
    }
  };
}

const stop = (plan: FastPlan, why: string) => {
  plan.stopped ??= why;
  return null;
};

/** compute_metric 执行完记下结果（server/ontology/tools.ts 调用；只记这次计划里的那一次） */
export function noteFastResult(runId: string, toolCallId: string, result: unknown): void {
  const plan = plans.get(runId);
  if (plan && toolCallId === plan.ids.metric && result && typeof result === "object") plan.result = result as Record<string, unknown>;
}

/**
 * 卡片（kpi，数字用 $ref 引用这次结果；show_card 照常核对）：有一个数、取全了、没有来源出错、只有一个币种时才出；
 * 别的情况（没数据、截断、多币种）交给模型照结果写。
 */
export function fastCard(plan: FastPlan): Record<string, unknown> | null {
  const r = plan.result as { total?: { value?: unknown; currency?: string }; truncated?: boolean; sourceErrors?: unknown[]; totals?: unknown[]; currency?: string; period?: { from: string; to: string }; display?: { title?: string } } | undefined;
  if (!r) return stop(plan, "no_result");
  if (typeof r.total?.value !== "number" || !Number.isFinite(r.total.value)) return stop(plan, "no_value");
  if (r.truncated || r.sourceErrors?.length || r.totals?.length) return stop(plan, "incomplete");
  const lang = plan.lang;
  // 英文卡片的标题、项名、副标题句首大写（词典里的译名是小写的「spend」）
  const cap = (x: string) => (lang === "en" && x ? x[0].toUpperCase() + x.slice(1) : x);
  const title = cap(r.display?.title || plan.metric.title);
  const currency = r.total.currency ?? r.currency;
  const unit = plan.metric.format === "currency" && currency ? `currency:${currency}` : plan.metric.format === "percent" ? "percent" : undefined;
  const filter = plan.filter ? displayName(plan.filter.label, lang) : "";
  const subtitle = [cap(periodPhrase(plan.period, lang)), r.period ? dateSpan(r.period) : ""].filter(Boolean).join(" · ");
  return {
    type: "kpi",
    title: filter ? `${title} · ${filter}` : title,
    ...(subtitle ? { subtitle } : {}),
    data: { items: [{ label: title, value: { $ref: `${plan.ids.metric}#/total/value` }, ...(unit ? { unit } : {}) }] },
    sources: [{ stepId: plan.ids.metric }],
  };
}

/** 隐藏提示里的一段（server/engine/intent-hints.ts）：前两轮是系统做的，接着直接写简短说明 */
export function fastHint(plan: FastPlan): string {
  const f = plan.filter ? `、只算「${plan.filter.label}」` : "";
  // i18n-ignore：给模型看的提示
  return `这一条是单指标问数，系统会先替你做两步（下面紧跟着的 compute_metric 和 show_card 两次调用是系统按这句话做的，结果照常有效）：用 compute_metric 算「${plan.metric.title}」（${plan.period}${f}），算成了就用 show_card 把数字卡片先展示给用户。卡片出来以后：直接用一两句话写回答——第一句给结论（「昨天 Meta 花了 US$10,968」：期间 + 数，金额照结果里的 text 写、和卡片一字不差；口径、来源、本体名和版本号、取数时间卡片上都有，不写），有值得注意的再补一句（answerNotes 要求写的照做）；回答下面已经有下一步按钮，正文不再列下一步；不要再调 describe_ontology，不要用同样的参数再算一遍，也不要再出同样的卡片。用户的话里还有别的要求、或者结果有问题（没算成、没出卡片、数据不全）时照常处理，该追问、该深入就继续调工具。`;
}

// ---------------------------------------------------------------- 首个有用内容与完成时间

/** firstCardVisibleAt：首个看得见的卡片元素（卡片骨架 card_partial、在跑的 show_card 步骤的占位、或卡片本身，取最早的；feat/card-speed） */
type Speed = { startedAt: number; firstCardAt?: number; firstTextAt?: number; firstCardVisibleAt?: number };
const speeds = new Map<string, Speed>();

/**
 * deliver（durable/kumi-run.ts）每发一个运行事件调一次：记首张卡片 / 首段文字的时刻；快速通道的卡片显示出来时发 fast_answer
 * （首个有用内容的时间与下一步）。只记顶层运行。
 */
export function noteRunOutput(workspaceId: string, runId: string, ev: { type: string; data: Record<string, unknown> }): void {
  try {
    const rec = runOf(runId);
    if (!rec || rec.parentRunId) return;
    let s = speeds.get(runId);
    if (!s) {
      s = { startedAt: plans.get(runId)?.startedAt ?? rec.startedAt ?? Date.now() };
      speeds.set(runId, s);
      // 本进程没收尾的运行（停机交接）留下的：只留最近的 2000 次
      if (speeds.size > 2000) speeds.delete(speeds.keys().next().value as string);
    }
    const now = Date.now();
    if (ev.type === "text_delta" && !s.firstTextAt && String(ev.data.delta ?? "").trim()) s.firstTextAt = now;
    if (ev.type === "card_partial") s.firstCardVisibleAt ??= now;
    if (ev.type === "tool_started" && (ev.data.name === "show_card" || ev.data.name === rec.tc?.labels?.get("show_card"))) s.firstCardVisibleAt ??= now;
    if (ev.type !== "message_saved" || ev.data.role !== "toolResult") return;
    const d = ev.data.data as { toolName?: string; toolCallId?: string; isError?: boolean; details?: { kind?: string } } | undefined;
    if (d?.toolName !== "show_card" || d.isError || d.details?.kind !== "card") return;
    s.firstCardAt ??= now;
    s.firstCardVisibleAt ??= now;
    const plan = plans.get(runId);
    if (plan && d.toolCallId === plan.ids.card && !plan.cardShownAt) {
      plan.cardShownAt = now;
      const info: FastAnswerInfo = { v: 1, firstCardMs: Math.max(0, now - plan.startedAt), nextSteps: plan.nextSteps };
      emit({ workspaceId } as never, runId, FAST_ANSWER_EVENT, info);
      // 边想边取：下一步按钮出来了，后台把它们要的数预取进实时取数缓存（server/engine/prefetch.ts，只读、有上限）
      void import("./prefetch.ts").then((m) => m.prefetchFastNext(plan)).catch((e) => warn("预取下一步没发起", e));
    }
  } catch (e) {
    warn("记首个内容时间失败", e);
  }
}

onRunFinished(async (e) => {
  const plan = plans.get(e.runId);
  const s = speeds.get(e.runId);
  const skip = skips.get(e.runId);
  plans.delete(e.runId);
  speeds.delete(e.runId);
  skips.delete(e.runId);
  if (!s && !plan) return;
  // 起止按运行行（用户发出消息 → 运行收尾），与会话页的「用时」同一口径；读不到时用本进程记的
  let startedAt = plan?.startedAt ?? s!.startedAt;
  let endedAt = Date.now();
  try {
    const { repo } = await import("../db/data-source.ts");
    const { Runs } = await import("../db/entities.ts");
    const row = await repo(Runs).findOne({ where: { id: e.runId }, select: { id: true, createdAt: true, finishedAt: true, waitedMs: true } });
    if (row?.createdAt) startedAt = Number(row.createdAt);
    if (row?.finishedAt) endedAt = Number(row.finishedAt);
  } catch (err) {
    warn("读运行起止失败", err);
  }
  const ms = (t?: number) => (t ? Math.max(0, t - startedAt) : undefined);
  const attrs = {
    fast: !!plan,
    ...(!plan && skip ? { fastSkip: skip } : {}),
    ...(plan ? { fastCard: !!plan.cardShownAt, ...(plan.stopped ? { fastStopped: plan.stopped } : {}), metric: plan.metric.name, period: plan.period } : {}),
    ...(ms(s?.firstCardAt) !== undefined ? { firstCardMs: ms(s?.firstCardAt) } : {}),
    ...(ms(s?.firstTextAt) !== undefined ? { firstTextMs: ms(s?.firstTextAt) } : {}),
    ...(ms(s?.firstCardVisibleAt) !== undefined ? { firstCardVisibleMs: ms(s?.firstCardVisibleAt) } : {}),
    totalMs: Math.max(0, endedAt - startedAt),
    status: e.status,
    // 边想边取（server/engine/prefetch.ts）：推测了几个、命中几个、实时取数复用了几次、省下多少毫秒
    ...(await import("./prefetch.ts").then((m) => m.takePrefetchStats(e.runId)).catch(() => ({}))),
  };
  try {
    recordSpan({ workspaceId: e.workspaceId, runId: e.runId }, { parentId: rootSpanId(e.runId), name: "kumi.run.speed", attributes: attrs, startedAt, endedAt });
  } catch (err) {
    warn("记运行速度失败", err);
  }
});

/** 测试用 */
export const _fastPlans = plans;
