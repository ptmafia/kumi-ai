// 决策服务（docs/superpowers/specs/2026-10-17-language-agnostic-understanding-design.md §3.4）：在主模型之前或之外要做的轻量判断，交给 Jev。
// 现在只注册了一道题 ontology_pick（多个场景本体时选哪个，./kinds/ontology-pick.ts）；形状按「一道题一份注册项」写好，
// 后续 WP1 往这里加 intent / route / leak……、把提交时的几道题合成一次请求。
//
// 一道题（DecisionKindSpec）写明：英文的问题（prompt）、把 Jev 的答案读成值（read）、预算。调用方拿到的是 Decision：
//   decided   有结论（value）；
//   unsure    Jev 答了但拿不准（probs 里有各候选的概率，调用方可以拿来排候选）；
//   timeout / error / unavailable（没有分类器）/ skipped（调用方决定不问）/ off（开关关着）。
// 除 decided 外一律「交给主模型」——怎么交由调用方决定（ontology_pick：在 ontology_hint 里列候选），本模块不替调用方退回任何规则。
//
// 开关：KUMI_DECIDE=off 全关；KUMI_DECIDE_<KIND>=on|shadow|off（例如 KUMI_DECIDE_ONTOLOGY_PICK）；shadow = 照常问、记 span 与计量，但结果不影响行为。
//   兼容早先的 KUMI_JEV_PICK=off（= ontology_pick off）。
// 记录：每次一个 span kumi.decide.<kind>（status、value、p、耗时、模型、tokens；不记用户原文），一行计量（来源 intent）。
// 时延：发起与等结果分开（start → settle），调用方在算出题目的那一刻发起、真正要用时才等；预算从发起算，到点先让出两轮事件循环再放弃（budgetTimer）。
import type { ClassifierContext, ClassifierResult, Usage } from "@earendil-works/pi-ai";
import { classifyWithBudget } from "../durable/classifier.ts";
import type { Context } from "../../store.ts";
import type { IntentClassifier } from "../intent-classifier.ts";

export type DecisionKind = "ontology_pick";
export type DecideMode = "on" | "shadow" | "off";
export type DecideStatus = "decided" | "unsure" | "timeout" | "error" | "aborted" | "unavailable" | "off" | "skipped";
export type Decision<T> = {
  status: DecideStatus;
  value?: T;
  /** 结论的概率（decided 时） */
  p?: number;
  /** 各选项的概率（Jev 答了时，包括 unsure） */
  probs?: Record<string, number>;
  /** 从发起到出结果 */
  ms: number;
  model?: string;
  via?: string;
  inputTokens?: number;
  /** 找 Key / 查积分、分类请求各自的耗时 */
  resolveMs?: number;
  classifyMs?: number;
  /** 计量的毫积分（自带 Key 时 0；计量写完后才有） */
  credits?: number;
};

/** 一道题的注册项 */
export type DecisionKindSpec<I, V> = {
  id: DecisionKind;
  /** 从发起算的预算 */
  budgetMs: number;
  /** 给 Jev 的问题（英文说明；候选名称保留原文） */
  prompt(input: I): ClassifierContext;
  /** 把答案读成值；拿不准返回 null（Decision.status = unsure） */
  read(result: ClassifierResult, input: I): { value: V; p?: number } | null;
  /** span 里怎么写这个值（短文本，不含用户原文） */
  show(value: V): string;
};

const OFF = ["off", "0", "false", "no"];
/** 这道题现在的开关 */
export function decideMode(kind: DecisionKind): DecideMode {
  const env = (k: string) => (process.env[k] ?? "").trim().toLowerCase();
  if (OFF.includes(env("KUMI_DECIDE"))) return "off";
  if (kind === "ontology_pick" && OFF.includes(env("KUMI_JEV_PICK"))) return "off";
  const v = env(`KUMI_DECIDE_${kind.toUpperCase()}`);
  if (OFF.includes(v)) return "off";
  return v === "shadow" ? "shadow" : "on";
}

/** 这次判断记在谁名下、挂在哪次运行上 */
export type DecideScope = { ctx: Context; runId?: string; agentId?: string | null; providerId?: string | null; signal?: AbortSignal };
/** 发起后的把手：done 永不 reject */
export type DecisionHandle<V> = { kind: DecisionKind; mode: DecideMode; t0: number; done: Promise<Decision<V>>; result?: Decision<V> };

/**
 * 发起一次判断（不阻塞、不抛错）。skip 返回字符串时不问（status skipped，例如这句话明确是搭建），在找分类器之前判断。
 * mode = off 时不发请求，直接 off。
 */
export function startDecision<I, V>(spec: DecisionKindSpec<I, V>, input: I, scope: DecideScope, o: { skip?: () => Promise<boolean> | boolean } = {}): DecisionHandle<V> {
  const mode = decideMode(spec.id);
  const t0 = performance.now();
  const startedAt = Date.now();
  const run = async (): Promise<Decision<V>> => {
    if (mode === "off") return { status: "off", ms: 0 };
    if (o.skip && (await o.skip())) return { status: "skipped", ms: performance.now() - t0 };
    const { resolveIntentClassifier } = await import("../intent-classifier.ts");
    const c = await resolveIntentClassifier(scope.ctx, scope.providerId);
    const resolveMs = performance.now() - t0;
    if (!c) return { status: "unavailable", ms: resolveMs, resolveMs };
    const left = Math.floor(spec.budgetMs - resolveMs);
    const budget = budgetTimer(left);
    const signal = scope.signal ? AbortSignal.any([scope.signal, budget.signal]) : budget.signal;
    const r0 = left > 20 ? await classifyWithBudget(c.classify, c.model, spec.prompt(input), { budgetMs: left + 1000, signal }) : { result: null, durationMs: 0, reason: "timeout" as const };
    budget.clear();
    const reason = budget.signal.aborted && !scope.signal?.aborted && !r0.result ? "timeout" : r0.reason;
    const ms = performance.now() - t0;
    const answers = r0.result?.answers ?? {};
    const first = Object.values(answers)[0] as { type?: string; probabilities?: Record<string, number> } | undefined;
    const probs = first?.type === "choice" ? first.probabilities : undefined;
    const usage = r0.result?.usage;
    const base = { ms, resolveMs, classifyMs: r0.durationMs, model: c.model.id, via: c.via, ...(usage ? { inputTokens: usage.input } : {}), ...(probs ? { probs } : {}) };
    let d: Decision<V>;
    if (!r0.result) d = { status: reason ?? "error", ...base };
    else {
      const read = spec.read(r0.result, input);
      d = read ? { status: "decided", value: read.value, ...(read.p !== undefined ? { p: read.p } : {}), ...base } : { status: "unsure", ...base };
    }
    // 计量与 span 不挡结果
    void meterAndTrace(spec, scope, c, d, usage, mode, startedAt);
    return d;
  };
  const done = run().catch((e): Decision<V> => {
    console.warn(`[decide] ${spec.id} 判断失败，交给主模型：` + (e instanceof Error ? e.message : String(e)));
    return { status: "error", ms: performance.now() - t0 };
  });
  const handle: DecisionHandle<V> = { kind: spec.id, mode, t0, done };
  void done.then((d) => (handle.result = d));
  return handle;
}

/** 真正要用时等结果：最多等到「发起 + 预算 + 50ms」，再晚就当超时（判断本身已按预算收尾，这里只兜底） */
export async function settleDecision<V>(h: DecisionHandle<V>, budgetMs: number): Promise<Decision<V>> {
  if (h.result) return h.result;
  const guard = budgetTimer(Math.max(0, budgetMs + 50 - (performance.now() - h.t0)));
  const d = await Promise.race([h.done, guard.fired.then(() => null)]);
  guard.clear();
  return d ?? { status: "timeout", ms: performance.now() - h.t0 };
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

/** 一行计量（来源 intent，按 Jev 目录价）+ span kumi.decide.<kind> + 计数；失败只记日志 */
async function meterAndTrace<I, V>(spec: DecisionKindSpec<I, V>, scope: DecideScope, c: IntentClassifier, d: Decision<V>, usage: Usage | undefined, mode: DecideMode, startedAt: number): Promise<void> {
  if (usage && (usage.input || usage.output)) {
    const [{ meterModelUsage }, { runOf }, { intentCostMicros }] = await Promise.all([import("../../billing/meter.ts"), import("../run-context.ts"), import("../intent-classifier.ts")]);
    const meter = scope.runId ? runOf(scope.runId)?.meter : undefined;
    d.credits = await meterModelUsage({
      workspaceId: scope.ctx.workspaceId,
      userId: meter?.userId ?? scope.ctx.userId ?? "",
      source: "intent",
      sourceRef: spec.id,
      runId: scope.runId || null,
      agentId: scope.agentId ?? null,
      providerId: c.providerId,
      model: c.model.id,
      managed: c.managed,
      usage: { input: usage.input, output: usage.output, cacheRead: 0, cacheWrite: 0 },
      costMicros: intentCostMicros(c.model, usage),
      meterKey: scope.runId ? `intent:${spec.id}:${scope.runId}` : null,
    }).then(
      (x) => x.credits,
      (e) => {
        console.warn(`[decide] ${spec.id} 计量失败：` + (e instanceof Error ? e.message : String(e)));
        return 0;
      },
    );
  }
  const { inc } = await import("../../metrics.ts");
  inc("decide_total", { kind: spec.id, status: d.status, mode });
  if (!scope.runId) return;
  const { recordSpan, rootSpanId } = await import("../telemetry.ts");
  const failed = d.status === "timeout" || d.status === "error";
  const top = d.probs ? Object.entries(d.probs).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, p]) => `${k}:${p.toFixed(2)}`).join(" ") : "";
  recordSpan(
    { workspaceId: scope.ctx.workspaceId, runId: scope.runId },
    {
      parentId: rootSpanId(scope.runId),
      name: `kumi.decide.${spec.id}`,
      attributes: {
        mode,
        status: d.status,
        value: d.value !== undefined ? spec.show(d.value) : "",
        p: d.p ?? 0,
        top,
        via: d.via ?? "",
        model: d.model ?? "",
        ms: Math.round(d.ms),
        resolveMs: Math.round(d.resolveMs ?? 0),
        classifyMs: Math.round(d.classifyMs ?? 0),
        inputTokens: d.inputTokens ?? 0,
        credits: d.credits ?? 0,
      },
      startedAt,
      endedAt: startedAt + d.ms,
      ...(failed ? { status: "error" as const, error: d.status === "timeout" ? `意图判断超过 ${spec.budgetMs}ms，交给主模型` : "意图判断出错，交给主模型" } : {}),
    },
  );
}
