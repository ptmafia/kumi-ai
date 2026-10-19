// 决策服务（docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md §3.4）：在主模型之前或之外要做的轻量判断，交给 Jev。
// 只做选择题、判断题和打分，不生成文字；不用在零容错的决定上（自动批准、隐私降级、拒绝用户的明确操作）。
//
// 题的注册表（KINDS，一道题一份注册项 kinds/*.ts：英文的问题、阈值、把答案读成值、预算、评估集路径）：
//   ontology_pick  多个场景本体时选哪个（提交时；默认 on，行为见 server/ontology/ontology-pick.ts）
//   intent         这句话要助手做什么（提交时；默认 on，WP13：先接后答、强提示、缺平台的那一行，见 server/engine/intent-hints.ts）
//   route          要想多深（提交时；默认 on：Kumi 思考等级「自动」时 deep 的运行升一档，见 server/engine/run-config.ts autoEffortLevel，WP21）
//   leak           回答里有没有写给系统的话（回答写完后；默认 shadow，WP15 接）
//   pii_columns    上传的表哪些列是个人信息（上传画像、读附件、自动应用新属性时；默认 on，行为见 server/ontology/pii-columns.ts）
//   copy_absolute  营销文案里的绝对化用语（回答写完后；默认 shadow，WP15 接）
//
// 调用方拿到的是 Decision（永不 reject）：
//   decided   有结论（value，p）；
//   unsure    Jev 答了但拿不准（probs 里有各选项的概率，调用方可以拿来排候选）；
//   timeout / error / aborted / unavailable（没有分类器）/ skipped（调用方决定不问）/ off（开关关着）。
// 除 decided 外一律「交给主模型」——怎么交由调用方决定，本模块不替调用方退回任何规则。
// Decision.mode = shadow 时调用方不得按结论改行为（只记录）；actionable(d) 一并判断「on 且 decided」。
//
// 三种发起方式：
//   decideAtSubmit  提交时的几道题（ontology_pick、intent、route）：评估过「合问不比分开差」的（MERGE_AT_SUBMIT：ontology_pick + intent）合成一次请求，
//                   共享一次延迟与一次计量，其余（route）单独一个请求、同时发出；每道题各按自己的预算等（route 500ms、另外两道 600ms），get(k) 取结果；
//   decideOnce      回答写完后（leak、copy_absolute）、上传画像时（pii_columns）：单独问一道，等到结果或预算用完；
//   startDecisions  底层：一批题按 merge 分组发出，返回每道题的把手（start → settle 分开，调用方在算出题目时发、真正要用时才等）。
//
// 开关：KUMI_DECIDE=off 全关；KUMI_DECIDE_<KIND>=on|shadow|off（例如 KUMI_DECIDE_INTENT=on）；不设时按 DEFAULT_MODE。兼容早先的 KUMI_JEV_PICK=off（= ontology_pick off）。
//   shadow = 照常问、记 span 与计量，但结果不影响行为。
// 记录：每道题一个 span kumi.decide.<kind>（mode、status、value、p、前三个选项、耗时、模型、tokens、合问的题 request、材料的长度与哈希；不记用户原文），
//   每次请求一行计量（来源 intent，界面名「意图判断」；sourceRef = 合问的题，例如 ontology_pick+intent+route；平台托管按积分扣，自带 Key 只记不扣），
//   计数 decide_total{kind,status,mode}。
// 时延：预算从发起算，到点先让出两轮事件循环再放弃（budgetTimer）；长连接池与运行开始时的预热在 ../intent-classifier.ts。
import { createHash } from "node:crypto";
import type { ClassifierContext, ClassifierResult, Usage } from "@earendil-works/pi-ai";
import { classifyWithBudget } from "../durable/classifier.ts";
import type { Context } from "../../store.ts";
import type { IntentClassifier } from "../intent-classifier.ts";
import { answersFor, groupRequests, requestName, type RequestGroup } from "./request.ts";
import { ontologyPickKind, type PickInput } from "./kinds/ontology-pick.ts";
import { intentKind, type IntentClass, type IntentInput } from "./kinds/intent.ts";
import { routeKind, type Route, type RouteInput } from "./kinds/route.ts";
import { leakKind, type LeakInput } from "./kinds/leak.ts";
import { piiColumnsKind, type PiiColumnsInput, type PiiColumnsValue } from "./kinds/pii-columns.ts";
import { copyAbsoluteKind, type CopyInput, type CopyVerdict } from "./kinds/copy-absolute.ts";
import type { OntologyPick } from "../durable/classifier.ts";

export type DecisionKind = "ontology_pick" | "intent" | "route" | "leak" | "pii_columns" | "copy_absolute";
export const DECISION_KINDS: readonly DecisionKind[] = ["ontology_pick", "intent", "route", "leak", "pii_columns", "copy_absolute"];
/** 提交时问的题（都问用户的这句话） */
export const SUBMIT_KINDS = ["ontology_pick", "intent", "route"] as const;
export type SubmitKind = (typeof SUBMIT_KINDS)[number];
export type DecideMode = "on" | "shadow" | "off";
export type DecideStatus = "decided" | "unsure" | "timeout" | "error" | "aborted" | "unavailable" | "off" | "skipped";

/**
 * 不设开关时每道题的模式：ontology_pick、pii_columns（WP3，召回 15 种写法都 ≥ 95%，只升不降）、route（WP21 A/B 过了门槛）、
 * intent（WP13，每类按评估集定阈值、过不了门槛的类不判）已上线（on），其余先 shadow 看分布，过了评估门槛再切 on
 */
export const DEFAULT_MODE: Record<DecisionKind, DecideMode> = { ontology_pick: "on", intent: "on", route: "on", leak: "shadow", pii_columns: "on", copy_absolute: "shadow" };
/**
 * 提交时哪几道题合成一次请求。评估（server/evals/multilingual/run-merge.ts，11 种语言 + 4 种混写，两轮；
 * docs/product-review/stability-lang-wp1/report.md）：三道题合问时 ontology_pick 71.3% → 71.7%（选错 93 → 91）、intent 88.8% 持平、
 * route 77.4% → 77.1%（净少 3 / 1054，在同一写法跑两次的波动之内，但没做到「不低于」）；时延三者都不变（P50 约 396ms，Jev 的耗时不随 tokens 涨）。
 * 按「合问不低于分开问，否则并行」：ontology_pick + intent 合问，route 单独一个请求、同时发出。
 */
export const MERGE_AT_SUBMIT: ReadonlySet<DecisionKind> = new Set<DecisionKind>(["ontology_pick", "intent"]);

export type Decision<T> = {
  status: DecideStatus;
  /** 这道题的开关（shadow：调用方不得按结论改行为） */
  mode: DecideMode;
  value?: T;
  /** 结论的概率（decided 时） */
  p?: number;
  /** 各选项的概率（Jev 答了 choice 时，包括 unsure） */
  probs?: Record<string, number>;
  /** 从发起到出结果 */
  ms: number;
  model?: string;
  via?: string;
  /** 这次请求（合问时是几道题合起来）的输入 tokens */
  inputTokens?: number;
  /** 找 Key / 查积分、分类请求各自的耗时 */
  resolveMs?: number;
  classifyMs?: number;
  /** 和哪几道题合成了一次请求（例如 ontology_pick+intent+route） */
  request?: string;
  /** 计量的毫积分（自带 Key 时 0；计量写完后才有；合问时记在第一道题上） */
  credits?: number;
};

/** 有结论、而且开关是 on（调用方可以按它改行为） */
export const actionable = <T>(d: Decision<T> | undefined): d is Decision<T> & { value: T } => !!d && d.mode === "on" && d.status === "decided" && d.value !== undefined;

/** 一道题的注册项 */
export type DecisionKindSpec<I, V> = {
  id: DecisionKind;
  /** 从发起算的预算 */
  budgetMs: number;
  /** 读答案用的阈值（记录与评估用；read 里已经用上） */
  thresholds: Record<string, number>;
  /** 评估集（server/evals/multilingual 里这道题的 kind；E-decide-*） */
  evalSet: string;
  /** 给 Jev 的问题（英文说明；候选名称保留原文） */
  prompt(input: I): ClassifierContext;
  /** 把答案读成值；拿不准返回 null（Decision.status = unsure） */
  read(result: ClassifierResult, input: I): { value: V; p?: number } | null;
  /** span 里怎么写这个值（短文本，不含用户原文） */
  show(value: V): string;
};

export type DecisionInput = { ontology_pick: PickInput; intent: IntentInput; route: RouteInput; leak: LeakInput; pii_columns: PiiColumnsInput; copy_absolute: CopyInput };
export type DecisionValue = { ontology_pick: OntologyPick; intent: IntentClass; route: Route; leak: boolean; pii_columns: PiiColumnsValue; copy_absolute: CopyVerdict };
export const KINDS: { [K in DecisionKind]: DecisionKindSpec<DecisionInput[K], DecisionValue[K]> } = {
  ontology_pick: ontologyPickKind,
  intent: intentKind,
  route: routeKind,
  leak: leakKind,
  pii_columns: piiColumnsKind,
  copy_absolute: copyAbsoluteKind,
};

const OFF = ["off", "0", "false", "no"];
const ON = ["on", "1", "true", "yes"];
/** 这道题现在的开关 */
export function decideMode(kind: DecisionKind): DecideMode {
  const env = (k: string) => (process.env[k] ?? "").trim().toLowerCase();
  if (OFF.includes(env("KUMI_DECIDE"))) return "off";
  if (kind === "ontology_pick" && OFF.includes(env("KUMI_JEV_PICK"))) return "off";
  const v = env(`KUMI_DECIDE_${kind.toUpperCase()}`);
  if (OFF.includes(v)) return "off";
  if (v === "shadow") return "shadow";
  if (ON.includes(v)) return "on";
  return DEFAULT_MODE[kind];
}

/** 这次判断记在谁名下、挂在哪次运行上 */
export type DecideScope = { ctx: Context; runId?: string; agentId?: string | null; providerId?: string | null; signal?: AbortSignal };
/** 发起后的把手：done 永不 reject */
export type DecisionHandle<V> = { kind: DecisionKind; mode: DecideMode; t0: number; done: Promise<Decision<V>>; result?: Decision<V> };
/** 一批里的一道题；skip 返回 true 时不问（status skipped，例如这句话明确是搭建），在找分类器之前判断 */
export type DecisionItem = { spec: DecisionKindSpec<any, any>; input: unknown; skip?: () => Promise<boolean> | boolean };

type Slot = { item: DecisionItem; mode: DecideMode; handle: DecisionHandle<unknown>; finish: (d: Decision<unknown>) => void };

/**
 * 发起一批判断（不阻塞、不抛错）：mode = off 的不发；skip 的不问；其余找一次分类器，按 merge 分组（./request.ts）各发一个请求。
 * 合问时请求按组里最长的预算发，预算更短的题到点先返回 timeout（结果晚到也不再改）。
 */
export function startDecisions(items: DecisionItem[], scope: DecideScope, o: { merge?: boolean | ReadonlySet<DecisionKind> } = {}): Map<DecisionKind, DecisionHandle<unknown>> {
  const t0 = performance.now();
  const startedAt = Date.now();
  const slots: Slot[] = items.map((item) => {
    const mode = decideMode(item.spec.id);
    let resolve!: (d: Decision<unknown>) => void;
    const done = new Promise<Decision<unknown>>((r) => (resolve = r));
    const handle: DecisionHandle<unknown> = { kind: item.spec.id, mode, t0, done };
    return {
      item,
      mode,
      handle,
      finish: (d) => {
        if (handle.result) return;
        handle.result = d;
        resolve(d);
      },
    };
  });
  const run = async () => {
    for (const s of slots) if (s.mode === "off") s.finish({ status: "off", mode: "off", ms: 0 });
    const live = slots.filter((s) => !s.handle.result);
    await Promise.all(
      live.map(async (s) => {
        if (s.item.skip && (await s.item.skip())) s.finish({ status: "skipped", mode: s.mode, ms: performance.now() - t0 });
      }),
    );
    const asked = live.filter((s) => !s.handle.result);
    if (!asked.length) return;
    const { resolveIntentClassifier } = await import("../intent-classifier.ts");
    const c = await resolveIntentClassifier(scope.ctx, scope.providerId);
    const resolveMs = performance.now() - t0;
    if (!c) {
      for (const s of asked) s.finish({ status: "unavailable", mode: s.mode, ms: resolveMs, resolveMs });
      return;
    }
    const prompts = asked.map((s) => ({ kind: s.item.spec.id, ctx: s.item.spec.prompt(s.item.input) }));
    const groups = groupRequests(prompts, { merge: o.merge ?? false });
    await Promise.all(groups.map((g) => runGroup(g, asked.filter((s) => g.kinds.includes(s.item.spec.id)), c, resolveMs)));
  };
  const runGroup = async (g: RequestGroup, gs: Slot[], c: IntentClassifier, resolveMs: number) => {
    const name = requestName(g.kinds);
    const budgetMs = Math.max(...gs.map((s) => s.item.spec.budgetMs));
    const left = Math.floor(budgetMs - resolveMs);
    const common = { model: c.model.id, via: c.via, request: name, resolveMs };
    // 预算更短的题（合问时）：到点先返回 timeout
    const short = gs
      .filter((s) => s.item.spec.budgetMs < budgetMs)
      .map((s) => {
        const t = budgetTimer(Math.floor(s.item.spec.budgetMs - resolveMs));
        void t.fired.then(() => s.finish({ status: "timeout", mode: s.mode, ms: performance.now() - t0, ...common }));
        return t;
      });
    const budget = budgetTimer(left);
    const signal = scope.signal ? AbortSignal.any([scope.signal, budget.signal]) : budget.signal;
    const r0 = left > 20 ? await classifyWithBudget(c.classify, c.model, g.ctx, { budgetMs: left + 1000, signal }) : { result: null, durationMs: 0, reason: "timeout" as const };
    budget.clear();
    for (const t of short) t.clear();
    const reason = budget.signal.aborted && !scope.signal?.aborted && !r0.result ? "timeout" : r0.reason;
    const ms = performance.now() - t0;
    const usage = r0.result?.usage;
    for (const s of gs) {
      const sub = r0.result ? answersFor(r0.result, g.keys[s.item.spec.id] ?? []) : null;
      const first = sub ? (Object.values(sub.answers)[0] as { type?: string; probabilities?: Record<string, number> } | undefined) : undefined;
      const probs = first?.type === "choice" ? first.probabilities : undefined;
      const base = { mode: s.mode, ms, classifyMs: r0.durationMs, ...common, ...(usage ? { inputTokens: usage.input } : {}), ...(probs ? { probs } : {}) };
      let d: Decision<unknown>;
      if (!sub) d = { status: reason ?? "error", ...base };
      else {
        const read = s.item.spec.read(sub, s.item.input);
        d = read ? { status: "decided", value: read.value, ...(read.p !== undefined ? { p: read.p } : {}), ...base } : { status: "unsure", ...base };
      }
      s.finish(d);
    }
    // 计量与 span 不挡结果
    void meterAndTrace(g, gs, scope, c, usage, startedAt).catch((e) => console.warn("[decide] 记录失败：" + (e instanceof Error ? e.message : String(e))));
  };
  void run().catch((e) => {
    console.warn(`[decide] ${requestName(items.map((i) => i.spec.id))} 判断失败，交给主模型：` + (e instanceof Error ? e.message : String(e)));
    for (const s of slots) s.finish({ status: "error", mode: s.mode, ms: performance.now() - t0 });
  });
  const out = new Map<DecisionKind, DecisionHandle<unknown>>();
  for (const s of slots) out.set(s.item.spec.id, s.handle);
  return out;
}

/** 发起一道题（startDecisions 的单题写法） */
export function startDecision<I, V>(spec: DecisionKindSpec<I, V>, input: I, scope: DecideScope, o: { skip?: () => Promise<boolean> | boolean } = {}): DecisionHandle<V> {
  return startDecisions([{ spec, input, ...(o.skip ? { skip: o.skip } : {}) }], scope).get(spec.id) as DecisionHandle<V>;
}

/** 真正要用时等结果：最多等到「发起 + 预算 + 50ms」，再晚就当超时（判断本身已按预算收尾，这里只兜底） */
export async function settleDecision<V>(h: DecisionHandle<V>, budgetMs: number): Promise<Decision<V>> {
  if (h.result) return h.result;
  const guard = budgetTimer(Math.max(0, budgetMs + 50 - (performance.now() - h.t0)));
  const d = await Promise.race([h.done, guard.fired.then(() => null)]);
  guard.clear();
  return d ?? { status: "timeout", mode: h.mode, ms: performance.now() - h.t0 };
}

// ---------------------------------------------------------------- 提交时 / 单独一道

export type SubmitDecisionInput = { [K in SubmitKind]?: { input: DecisionInput[K]; skip?: () => Promise<boolean> | boolean } };
/** 提交时那一批的把手：get(k) 等某道题的结果（超过从发起算的预算返回 timeout；没问的返回 skipped） */
export interface SubmitDecisions {
  /** 这次问了（发起了）哪几道题 */
  kinds: SubmitKind[];
  handle<K extends SubmitKind>(k: K): DecisionHandle<DecisionValue[K]> | undefined;
  get<K extends SubmitKind>(k: K): Promise<Decision<DecisionValue[K]>>;
}

/** 提交时发起：MERGE_AT_SUBMIT 里的题合成一个请求，其余各自一个、同时发出；不阻塞，不抛错 */
export function decideAtSubmit(scope: DecideScope, input: SubmitDecisionInput): SubmitDecisions {
  const kinds = SUBMIT_KINDS.filter((k) => input[k]);
  const items: DecisionItem[] = kinds.map((k) => ({ spec: KINDS[k], input: input[k]!.input, ...(input[k]!.skip ? { skip: input[k]!.skip } : {}) }));
  const handles = startDecisions(items, scope, { merge: MERGE_AT_SUBMIT });
  return {
    kinds,
    handle: (k) => handles.get(k) as never,
    get: async (k) => {
      const h = handles.get(k);
      if (!h) return { status: "skipped", mode: decideMode(k), ms: 0 } as never;
      return settleDecision(h, KINDS[k].budgetMs) as never;
    },
  };
}

/** 单独问一道（回答写完后、上传画像时）：等到结果或预算用完；不抛错 */
export function decideOnce<K extends DecisionKind>(scope: DecideScope, k: K, input: DecisionInput[K], o: { budgetMs?: number; signal?: AbortSignal } = {}): Promise<Decision<DecisionValue[K]>> {
  const spec = (o.budgetMs ? { ...KINDS[k], budgetMs: o.budgetMs } : KINDS[k]) as DecisionKindSpec<DecisionInput[K], DecisionValue[K]>;
  const signal = o.signal && scope.signal ? AbortSignal.any([o.signal, scope.signal]) : (o.signal ?? scope.signal);
  const h = startDecision(spec, input, { ...scope, ...(signal ? { signal } : {}) });
  return settleDecision(h, spec.budgetMs);
}

/**
 * 预算计时：到点后不立刻放弃，先让出两轮事件循环（setImmediate 在 I/O 之后跑）。启动时编译工具等同步工作会把事件循环占住几百毫秒，
 * 期间到达的分类响应排在 I/O 阶段，而到期的计时器先跑——直接按计时器放弃，会把已经到了的结果扔掉（稳定性实测：先这样时 37/59 次「超时」）。
 */
export function budgetTimer(ms: number): { signal: AbortSignal; clear: () => void; fired: Promise<void> } {
  const ctrl = new AbortController();
  let done!: () => void;
  const fired = new Promise<void>((r) => (done = r));
  const t = setTimeout(() => setImmediate(() => setImmediate(() => (ctrl.abort(), done()))), Math.max(0, ms));
  return { signal: ctrl.signal, clear: () => clearTimeout(t), fired };
}

// ---------------------------------------------------------------- 计量与 span

const meterSeq = new Map<string, number>();
/** 同一次运行里同一组题的第几次请求（第一次不带序号，后面 :2、:3……；计量按 meterKey 去重） */
function meterKeyOf(runId: string | undefined, name: string): string | null {
  if (!runId) return null;
  const k = `intent:${name}:${runId}`;
  const n = (meterSeq.get(k) ?? 0) + 1;
  meterSeq.set(k, n);
  if (meterSeq.size > 5000) meterSeq.delete(meterSeq.keys().next().value!);
  return n === 1 ? k : `${k}:${n}`;
}

/** 一次请求一行计量（来源 intent，按 Jev 目录价）+ 每道题一个 span kumi.decide.<kind> + 计数；失败只记日志 */
async function meterAndTrace(g: RequestGroup, gs: Slot[], scope: DecideScope, c: IntentClassifier, usage: Usage | undefined, startedAt: number): Promise<void> {
  const name = requestName(g.kinds);
  let credits = 0;
  if (usage && (usage.input || usage.output)) {
    const [{ meterModelUsage }, { runOf }, { intentCostMicros }] = await Promise.all([import("../../billing/meter.ts"), import("../run-context.ts"), import("../intent-classifier.ts")]);
    const meter = scope.runId ? runOf(scope.runId)?.meter : undefined;
    credits = await meterModelUsage({
      workspaceId: scope.ctx.workspaceId,
      userId: meter?.userId ?? scope.ctx.userId ?? "",
      source: "intent",
      sourceRef: name,
      runId: scope.runId || null,
      agentId: scope.agentId ?? null,
      providerId: c.providerId,
      model: c.model.id,
      managed: c.managed,
      usage: { input: usage.input, output: usage.output, cacheRead: 0, cacheWrite: 0 },
      costMicros: intentCostMicros(c.model, usage),
      meterKey: meterKeyOf(scope.runId, name),
    }).then(
      (x) => x.credits,
      (e) => {
        console.warn(`[decide] ${name} 计量失败：` + (e instanceof Error ? e.message : String(e)));
        return 0;
      },
    );
  }
  const [{ inc }, { recordSpan, rootSpanId }] = await Promise.all([import("../../metrics.ts"), import("../telemetry.ts")]);
  const material = JSON.stringify(g.ctx.state);
  const inputHash = createHash("sha256").update(material).digest("hex").slice(0, 12);
  for (const [i, s] of gs.entries()) {
    const d = await s.handle.done;
    if (i === 0) d.credits = credits;
    const spec = s.item.spec;
    inc("decide_total", { kind: spec.id, status: d.status, mode: s.mode });
    if (!scope.runId) continue;
    const failed = d.status === "timeout" || d.status === "error";
    const top = d.probs
      ? Object.entries(d.probs)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, p]) => `${k}:${p.toFixed(2)}`)
          .join(" ")
      : "";
    recordSpan(
      { workspaceId: scope.ctx.workspaceId, runId: scope.runId },
      {
        parentId: rootSpanId(scope.runId),
        name: `kumi.decide.${spec.id}`,
        attributes: {
          mode: s.mode,
          status: d.status,
          value: d.value !== undefined ? spec.show(d.value) : "",
          p: d.p ?? 0,
          top,
          via: d.via ?? "",
          model: d.model ?? "",
          request: name,
          ms: Math.round(d.ms),
          resolveMs: Math.round(d.resolveMs ?? 0),
          classifyMs: Math.round(d.classifyMs ?? 0),
          inputTokens: d.inputTokens ?? 0,
          inputLen: material.length,
          inputHash,
          credits: i === 0 ? credits : 0,
        },
        startedAt,
        endedAt: startedAt + d.ms,
        ...(failed ? { status: "error" as const, error: d.status === "timeout" ? `意图判断超过 ${spec.budgetMs}ms，交给主模型` : "意图判断出错，交给主模型" } : {}),
      },
    );
  }
}
