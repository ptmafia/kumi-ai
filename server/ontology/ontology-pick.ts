// 多个场景本体时选哪个（设计 docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md §3.4 的 ontology_pick；
// 评估 docs/product-review/jev-decisions/README.md 的 a 项）。题目本身在决策服务里（server/engine/decide/kinds/ontology-pick.ts），这里决定什么时候问、结果怎么用。
//
// 快路（不问）：关键词命中的场景都被用户点名说中（sceneNamed：名称、标识或别的场景里没有的触发词）——命中即确定，照旧按关键词提示。
// 什么时候问：Kumi 的目录模式（场景多于一个）、新发的一条消息（不是续跑、子运行、被 @ 的 Agent）、不在搭建里、这句话不是明确要搭建、
//   这次对话还没在用某个场景。候选最多 12 个（关键词命中的在前，再按目录顺序），说明用英文、名称保留原文（server/ontology/candidate-en.ts）。
// 什么时候发：目录一算出来（compileTools 里 prepareKumiCatalog 之后）就和提交时的 intent 合成一次请求发出（route 另一个请求同时发；server/engine/decide/submit.ts），
//   和其余启动步骤并行；提交第一条消息前（kumi-run 的 ontologyPick 步骤）才等结果。
// 结果怎么用（只改 tc.ontologyCatalog.relevant 与 <ontology_hint>，不替模型做决定）：
//   decided one  → 只留那一个（提示写成「按整句话判断说的是它」）；
//   decided ask  → 那几个（场景提问卡让用户选）；
//   decided none → 清空（用公共本体；关键词原本命中几个、问的是当下时仍提示用实时数据）；
//   拿不准 / 超时 / 出错 / 没有分类器 → **交给主模型**：清空 relevant（不退回关键词、不出服务端场景闸），
//     把候选（Jev 给了概率时按概率排，否则按关键词命中）写进 <ontology_hint>，让模型自己判断，或用现成的场景提问卡反问（intent-hints.ts）。
// 开关：KUMI_DECIDE_ONTOLOGY_PICK=on|shadow|off（KUMI_DECIDE=off、KUMI_JEV_PICK=off 也关）。shadow / off 时照旧按关键词，shadow 仍会问、记录。
import { NO_ONTOLOGY, type OntologyPick } from "../engine/durable/classifier.ts";
import { decideMode, settleDecision, type Decision, type DecisionHandle } from "../engine/decide/index.ts";
import { PICK_BUDGET_MS, type PickCandidate, type PickInput } from "../engine/decide/kinds/ontology-pick.ts";
import type { ToolContext } from "../engine/tools.ts";
import type { RankedEntry } from "./kumi-scope.ts";
import { candidateScenes, sceneNamed } from "./scene-ask.ts";
import { candidateEn, ensureCandidateEn } from "./candidate-en.ts";

export { PICK_BUDGET_MS, PICK_THRESHOLDS, ontologyPickPrompt, coversOf } from "../engine/decide/kinds/ontology-pick.ts";
export const PICK_MAX_CANDIDATES = 12;
/** 交给主模型时最多列几个候选 */
export const HANDOFF_MAX = 4;

export type OntologyPickState = {
  candidates: RankedEntry[];
  /** 发起时关键词给出的相关场景 */
  keyword: RankedEntry[];
  handle: DecisionHandle<OntologyPick>;
  /** settle 之后的结果 */
  outcome?: Decision<OntologyPick>;
  /** relevant 已按判断结论改过 */
  applied?: boolean;
  /** 交给主模型判断的候选（拿不准 / 超时 / 出错 / 没有分类器时；空 = 没有候选可列） */
  handoff?: RankedEntry[];
};

// ---------------------------------------------------------------- 纯函数

/** 候选：关键词命中的场景（得分高的在前），再按目录顺序补满，最多 12 个 */
export function pickCandidates(entries: RankedEntry[]): RankedEntry[] {
  const scen = entries.filter((e) => e.layer === "scenario");
  const hits = scen.filter((e) => e.score > 0).sort((a, b) => b.score - a.score);
  return [...new Set([...hits, ...scen])].slice(0, PICK_MAX_CANDIDATES);
}

/** 要不要问：关键词命中的场景都被用户点名说中了（一个或几个，「渠道 3 号和渠道 5 号」）时不问（快路：命中即确定）。entries：目录里的全部场景（认独有的触发词） */
export function shouldPick(relevant: Pick<RankedEntry, "id" | "title" | "slug" | "triggers">[], userText: string | undefined, entries: readonly RankedEntry[] = []): boolean {
  if (!(userText ?? "").trim()) return false;
  const scen = entries.filter((e) => e.layer === "scenario");
  return !(relevant.length >= 1 && relevant.every((e) => sceneNamed(e, userText, scen)));
}

/** 结论 → 新的 relevant（null = 结论里的标识对不上候选，按拿不准处理） */
export function relevantFromPick(d: OntologyPick | null | undefined, candidates: RankedEntry[]): RankedEntry[] | null {
  if (!d) return null;
  if (d.kind === "none") return [];
  const bySlug = (s: string) => candidates.find((e) => e.slug === s);
  if (d.kind === "one") {
    const e = bySlug(d.slug);
    return e ? [e] : null;
  }
  const many = d.slugs.map(bySlug).filter((e): e is RankedEntry => !!e);
  return many.length >= 2 ? many : null;
}

/**
 * 交给主模型时列哪些候选（只是列给模型看，不替它定）：Jev 给了概率时概率 ≥ 0.1 的在前（不含「都不相关」），再补上关键词可能相关的
 * （命中的，加上命中的叫法别的场景里也有时同样写着它的场景，即 candidateScenes），去重后最多 4 个。
 * 稳定性：超时时只列关键词命中的一个（「大促一共花了多少钱」只列双 11），模型就不问直接用了；Jev 拿不准时只列它给的两个，漏了双 11。
 */
export function handoffCandidates(d: Pick<Decision<OntologyPick>, "probs"> | undefined, candidates: RankedEntry[], keyword: RankedEntry[] = candidates.filter((e) => e.score > 0)): RankedEntry[] {
  const byJev = d?.probs
    ? Object.entries(d.probs)
        .filter(([k, p]) => k !== NO_ONTOLOGY && p >= 0.1)
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => candidates.find((e) => e.slug === k))
        .filter((e): e is RankedEntry => !!e)
    : [];
  const out: RankedEntry[] = [];
  for (const e of [...byJev, ...keyword]) if (!out.some((x) => x.id === e.id)) out.push(e);
  return out.slice(0, HANDOFF_MAX);
}

/** 目录条目 → 题目里的候选（带上已经译好的英文写法） */
export function toPickCandidate(workspaceId: string, e: RankedEntry): PickCandidate {
  const en = candidateEn(workspaceId, e);
  return { slug: e.slug, title: e.title, description: e.description, terms: e.terms, ...(en ? { en } : {}) };
}

// ---------------------------------------------------------------- 发起与等结果

/** 这次要不要问 ontology_pick、问的话候选与题目（提交时那一批题里的一道，server/engine/decide/submit.ts 发起） */
export type OntologyPickRequest = { candidates: RankedEntry[]; keyword: RankedEntry[]; input: PickInput; skip: () => Promise<boolean> };

/**
 * 要不要问（不满足条件返回 null；从不抛错）：开关关着、在搭建里、这次对话已经在用某个场景、点名说中、候选不到两个时不问。
 * 调用方（startSubmitDecisions）保证一次运行只调一次（续跑、子运行、被 @ 的 Agent 不调）。
 */
export function ontologyPickRequest(tc: ToolContext): OntologyPickRequest | null {
  const cat = tc.ontologyCatalog;
  if (!cat || cat.pick) return null;
  if (decideMode("ontology_pick") === "off") return null;
  const text = tc.userText ?? "";
  // 在搭建里（新建本体、接数据……）：选场景用不上，不多等
  if (tc.build?.active) return null;
  // 这次对话已经在用某个场景（接着问）：照旧，不重新选
  if ([...(tc.ontologyInUse ?? [])].some((id) => cat.entries.some((e) => e.id === id && e.layer === "scenario"))) return null;
  if (!shouldPick(cat.relevant, text, cat.entries)) return null;
  const candidates = pickCandidates(cat.entries);
  if (candidates.length < 2) return null;
  const ws = tc.ctx.workspaceId;
  return {
    candidates,
    keyword: cat.relevant,
    input: { message: text, candidates: candidates.map((e) => toPickCandidate(ws, e)) },
    // 明确要搭建的一句话（「帮我建一个……场景」）：同上（稳定性：搭建用例的首字多等了一次判断）
    skip: async () => (await import("../engine/build-modes.ts")).explicitBuildKind(text) !== null,
  };
}

/** 发起后挂到目录上（settleOntologyPick 读）；有分类器的工作空间后台把还没有英文写法的候选译好（这次照用原文，之后的消息用英文） */
export function attachOntologyPick(tc: ToolContext, req: OntologyPickRequest, handle: DecisionHandle<OntologyPick>): void {
  const cat = tc.ontologyCatalog;
  if (!cat) return;
  cat.pick = { candidates: req.candidates, keyword: req.keyword, handle };
  const cfg = tc.effectiveCfg as { providerId?: string; model?: string } | undefined;
  void handle.done.then((d) => {
    if (d.status !== "unavailable" && d.status !== "off" && d.status !== "skipped") ensureCandidateEn(tc.ctx, cfg?.providerId, cfg?.model, req.candidates);
  });
}

/**
 * 提交第一条消息前（kumi-run）：等判断结果（最多等到预算用完）并按它改 relevant / 交给主模型。没发起过时立即返回。
 * 返回这一步实际等了多久（毫秒；并行做完的话接近 0）。
 */
export async function settleOntologyPick(tc: ToolContext): Promise<number> {
  const cat = tc.ontologyCatalog;
  const st = cat?.pick;
  if (!cat || !st || st.outcome) return 0;
  const w0 = performance.now();
  const d = await settleDecision(st.handle, PICK_BUDGET_MS);
  st.outcome = d;
  // shadow：只记录；skipped（搭建）：照旧
  if (st.handle.mode !== "on" || d.status === "skipped" || d.status === "off") return performance.now() - w0;
  const next = d.status === "decided" ? relevantFromPick(d.value, st.candidates) : null;
  if (next) {
    st.applied = true;
    cat.relevant = next;
  } else {
    // 交给主模型：不退回关键词
    st.applied = false;
    st.handoff = handoffCandidates(d, st.candidates, candidateScenes({ ontologyCatalog: { ...cat, relevant: st.keyword, pick: undefined }, userText: tc.userText }));
    // 问了但超时 / 出错（没有任何判断）、关键词也没命中、场景只有几个：都列给模型判断（不按词表补，WP9；稳定性 J04-26「Total spend across our promotions」）。
    // 没有分类器的工作空间不列（每条消息都会多一段候选）
    if (!st.handoff.length && (d.status === "timeout" || d.status === "error") && st.candidates.length <= HANDOFF_MAX) st.handoff = [...st.candidates];
    cat.relevant = [];
  }
  return performance.now() - w0;
}
