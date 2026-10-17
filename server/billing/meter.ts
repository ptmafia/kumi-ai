// 计量（计划 §A.7、B2；设计第 4 节）：每次模型请求 / 每段平台托管沙箱分钟写一行 usage_events。
//
// 两条埋点路径：
//   1. 运行里的模型请求：provider 层（server/engine/durable/generation-params.ts 按 provider sessionId 登记的 meter）每次尝试
//      记一次 → meterModelUsage；运行登记上的 meter（runMeterFor）给出记在谁名下、来源、模型。子 Agent 的 conversation 各自计量。
//   2. 运行外的调用（会话标题、Agent 起草、评估评判、记忆整理）：meteredStream，底层是工作空间的 1.1 Models，provider 层记一行（见下）。
//      连接测试（testProvider*）不计量。
//
// 单价：shared/billing/models.ts 的 Kumi 模型目录，启动时 syncModelPrices 同步进 model_prices（价格变了插新行、带生效时间，
// 不改旧行）；costMicros 按用量发生时的生效价算。自带 Key 的模型按同名找参考价，找不到成本 0。
// Kumi 模型（managed）按 creditsMilliFromCost 记毫积分；自带 Key、演示模型 0。扣减由 B3 经 setDeductor 挂进同一事务。
import type { AssistantMessage, Context as LlmContext, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { lazyStream } from "@earendil-works/pi-ai/api/lazy";
import { SANDBOX_COST_MICROS_PER_MINUTE, SANDBOX_MILLI_PER_MINUTE, type UsageSource } from "../../shared/billing/types.ts";
import { MANAGED_MODELS, type ManagedModel } from "../../shared/billing/models.ts";
import { creditsMilliFromCost } from "../../shared/billing/credits.ts";
import { parseSessionBuild } from "../../shared/assistant.ts";
import type { AgentConfig, Resource } from "../../shared/types.ts";
import { isUniqueViolation, repo } from "../db/data-source.ts";
import { EvalResults, EvalRuns, ModelPrices, Sessions, UsageEvents, Workspaces } from "../db/entities.ts";
import { id, now, resource, transaction, type Context } from "../store.ts";
import { streamFor } from "../runtime.ts";
import { log } from "../log.ts";
import { inc } from "../metrics.ts";
import { billingNow } from "./clock.ts";

export type MeterInput = {
  workspaceId: string;
  userId: string;
  source: UsageSource;
  sourceRef?: string | null;
  runId?: string | null;
  agentId?: string | null;
  providerId: string | null;
  model: string | null;
  managed: boolean;
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
  /** 用量发生的时间（默认现在）：按这个时间找生效价 */
  at?: number;
  /** 幂等键（门槛表 L03，迁移 1758000059050）：同一个键只记一行、只扣一次；运行外的调用不给 */
  meterKey?: string | null;
  /**
   * 调用方已知的成本（微美元）：不在 Kumi 模型目录、价目表里没有的模型（意图判断的分类器，server/engine/intent-classifier.ts）
   * 按调用方给的目录价算，不查 model_prices
   */
  costMicros?: number;
};

// ---------------- 价目表 ----------------

type PriceRow = { effectiveFrom: number; input: number; cacheRead: number; cacheWrite: number; output: number; tier: string };
/** model → 按 effectiveFrom 升序的价目行；null = 还没读过库 */
let prices: Map<string, PriceRow[]> | null = null;
let pricesLoadedAt = 0;
/** 多实例：别的实例部署了新单价时，本实例最迟这么久之后读到 */
const PRICE_CACHE_MS = 10 * 60_000;

/** 托管模型在价目表里的名字：目录 id（Kumi 模型连接用）与上游模型名（自带 Key 的同名模型估参考成本用） */
const priceNames = (m: ManagedModel) => [...new Set([m.id, m.upstreamModel])];

const toPriceRow = (r: { effectiveFrom: number; input: number; cacheRead: number; cacheWrite: number; output: number; tier: string }): PriceRow => ({
  effectiveFrom: Number(r.effectiveFrom),
  input: Number(r.input),
  cacheRead: Number(r.cacheRead),
  cacheWrite: Number(r.cacheWrite),
  output: Number(r.output),
  tier: r.tier,
});

/** 从库里重读价目表（进程内缓存） */
export async function loadModelPrices(): Promise<void> {
  const map = new Map<string, PriceRow[]>();
  for (const r of await repo(ModelPrices).find()) {
    const list = map.get(r.model) ?? [];
    list.push(toPriceRow(r));
    map.set(r.model, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.effectiveFrom - b.effectiveFrom);
  prices = map;
  pricesLoadedAt = Date.now();
}

async function ensurePrices(): Promise<void> {
  if (!prices || Date.now() - pricesLoadedAt > PRICE_CACHE_MS) await loadModelPrices();
}

/**
 * 启动时把 Kumi 模型目录的单价同步进 model_prices：某个模型最新一行的单价（或档位）与目录不同才插新行（effectiveFrom = 现在），
 * 不改旧行。多实例同时启动撞唯一键（同一模型同一毫秒）时忽略。models / now 只给测试用。
 */
export async function syncModelPrices(o: { models?: ManagedModel[]; now?: number } = {}): Promise<void> {
  const t = o.now ?? now();
  const latest = new Map<string, PriceRow>();
  for (const r of await repo(ModelPrices).find()) {
    const row = toPriceRow(r);
    const cur = latest.get(r.model);
    if (!cur || row.effectiveFrom > cur.effectiveFrom) latest.set(r.model, row);
  }
  let inserted = 0;
  for (const m of o.models ?? MANAGED_MODELS) {
    const p = m.prices;
    for (const name of priceNames(m)) {
      const cur = latest.get(name);
      if (cur && cur.input === p.input && cur.cacheRead === p.cacheRead && cur.cacheWrite === p.cacheWrite && cur.output === p.output && cur.tier === m.tier) continue;
      try {
        await repo(ModelPrices).insert({ id: id("mp"), model: name, tier: m.tier, input: p.input, cacheRead: p.cacheRead, cacheWrite: p.cacheWrite, output: p.output, effectiveFrom: t, createdAt: t });
        inserted++;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
  }
  if (inserted) log.info("价目表已同步", { inserted });
  await loadModelPrices();
}

function priceRowsOf(model: string): PriceRow[] | undefined {
  if (!prices || !model) return undefined;
  const exact = prices.get(model);
  if (exact) return exact;
  // 自带 Key 的模型名大小写、服务商前缀（openrouter 的 google/…）不一定一致：再按小写、去掉前缀找
  const lower = model.toLowerCase();
  const tail = lower.split("/").pop()!;
  for (const [k, v] of prices) {
    const kl = k.toLowerCase();
    if (kl === lower || kl.split("/").pop() === tail) return v;
  }
  return undefined;
}

const tokens = (x: number) => Math.max(0, Math.round(Number(x) || 0));

/** 成本（微美元，向上取整），读 model_prices 缓存，按 at 时生效的价格；at 早于第一行时用第一行；不认识的模型 0 */
export function costMicros(model: string, usage: MeterInput["usage"], at: number): number {
  const rows = priceRowsOf(model);
  if (!rows?.length) return 0;
  let p = rows[0];
  for (const r of rows) if (r.effectiveFrom <= at) p = r;
  // 单价是「微美元 / 百万 tokens」：先整数相乘再除，不做浮点累加
  const total = tokens(usage.input) * p.input + tokens(usage.cacheRead) * p.cacheRead + tokens(usage.cacheWrite) * p.cacheWrite + tokens(usage.output) * p.output;
  return Math.ceil(total / 1_000_000);
}

// ---------------- 扣减钩子（B3 注册） ----------------

export type Deductor = (workspaceId: string, milli: number, o: { usageEventId: string; now?: number }) => Promise<{ balanceAfter: number; out: boolean }>;
let deductor: Deductor | null = null;
/** B3 的 deduct 挂进来：在插 usage_events 的同一事务里扣减（只对 credits > 0 的事件调用）。传 null 取消（测试用） */
export function setDeductor(fn: Deductor | null): void {
  deductor = fn;
}

// ---------------- 记账 ----------------

/** 记一次模型用量；credits 是毫积分，out = 透支用光（B3 的扣减给出），costMicros 是这一行的成本（微美元） */
export async function meterModelUsage(m: MeterInput): Promise<{ eventId: string; credits: number; out: boolean; costMicros: number; duplicate?: true }> {
  const key = m.meterKey ? m.meterKey.slice(0, 200) : null;
  // 同一次响应已经记过（崩溃恢复重放、多实例同时写）：不再记、不再扣。命中计数 kumi_billing_meter_duplicates_total
  // （崩溃后真实重发的上游请求也落在这里——上游收了两次，用户只扣一次，差额由平台承担，见 docs/ARCHITECTURE.md「计费 · 计量」）
  const dup = async () => {
    const prev = key ? await repo(UsageEvents).findOne({ where: { meterKey: key }, select: { id: true } }) : null;
    if (!prev) return null;
    inc("billing_meter_duplicates_total", { managed: m.managed ? "1" : "0" });
    log.info("计量去重命中：同一请求已记过，不再扣", { runId: m.runId ?? null, meterKey: key, eventId: prev.id });
    return { eventId: prev.id, credits: 0, out: false, costMicros: 0, duplicate: true as const };
  };
  if (key) {
    const prev = await dup();
    if (prev) return prev;
  }
  try {
    return await meterOnce(m, key);
  } catch (e) {
    // 两边同时写：后到的撞唯一键（事务整体回滚，扣减也一起撤回）
    if (key && isUniqueViolation(e)) {
      const prev = await dup();
      if (prev) return prev;
    }
    throw e;
  }
}

async function meterOnce(m: MeterInput, key: string | null): Promise<{ eventId: string; credits: number; out: boolean; costMicros: number }> {
  await ensurePrices();
  const at = m.at ?? billingNow();
  const usage = { input: tokens(m.usage.input), output: tokens(m.usage.output), cacheRead: tokens(m.usage.cacheRead), cacheWrite: tokens(m.usage.cacheWrite) };
  const cost = m.costMicros !== undefined ? Math.max(0, Math.ceil(m.costMicros)) : m.model ? costMicros(m.model, usage, at) : 0;
  const credits = m.managed ? creditsMilliFromCost(cost) : 0;
  const eventId = id("ue");
  let out = false;
  await transaction(async () => {
    await repo(UsageEvents).insert({
      id: eventId,
      workspaceId: m.workspaceId,
      at,
      userId: m.userId,
      source: m.source,
      sourceRef: m.sourceRef ? m.sourceRef.slice(0, 64) : null,
      runId: m.runId ?? null,
      agentId: m.agentId ?? null,
      kind: "model",
      providerId: m.providerId,
      model: m.model ? m.model.slice(0, 120) : null,
      managed: m.managed ? 1 : 0,
      inputTokens: usage.input,
      cacheReadTokens: usage.cacheRead,
      cacheWriteTokens: usage.cacheWrite,
      outputTokens: usage.output,
      minutes: 0,
      costMicros: cost,
      credits,
      meterKey: key,
    });
    if (deductor && credits > 0) out = (await deductor(m.workspaceId, credits, { usageEventId: eventId, now: at })).out;
  });
  return { eventId, credits, out, costMicros: cost };
}

/** 记平台托管沙箱的分钟数（B6：server/billing/sandbox-meter.ts 调用）：1 积分 / 分钟，成本按 SANDBOX_COST_MICROS_PER_MINUTE；sourceRef = 会话 id（预览是 preview-<资产 id>） */
export async function meterSandboxMinutes(m: { workspaceId: string; userId: string; runId?: string | null; sessionId: string; minutes: number; at?: number }): Promise<{ eventId: string; out: boolean }> {
  const minutes = tokens(m.minutes);
  const credits = minutes * SANDBOX_MILLI_PER_MINUTE;
  const at = m.at ?? billingNow();
  const eventId = id("ue");
  let out = false;
  await transaction(async () => {
    await repo(UsageEvents).insert({
      id: eventId,
      workspaceId: m.workspaceId,
      at,
      userId: m.userId,
      source: "sandbox",
      sourceRef: m.sessionId.slice(0, 64),
      runId: m.runId ?? null,
      agentId: null,
      kind: "sandbox",
      providerId: null,
      model: null,
      managed: 1,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      minutes,
      costMicros: minutes * SANDBOX_COST_MICROS_PER_MINUTE,
      credits,
    });
    if (deductor && credits > 0) out = (await deductor(m.workspaceId, credits, { usageEventId: eventId, now: at })).out;
  });
  return { eventId, out };
}

// ---------------- harness 运行：记在谁名下、来源、模型 ----------------

/**
 * 会话类型 → 用量来源：conversation / debug → conversation，app → app，api → api，eval → eval；原搭建 Agent → builder；
 * automation（本体 P1 自动规则请 Agent 分析，计费 B12）→ rule（会话以规则创建者身份运行，记在创建者名下）。
 * 变更前后对比跑的评估会话由 runMeterFor 按评估任务改成 compare。
 */
export function sourceOfRun(kind: string | null | undefined, build?: string | null): UsageSource {
  if (kind === "automation") return "rule";
  // 搭建模式（单一主助手设计 §3.3）：会话在搭建里时这次运行记 builder
  if (parseSessionBuild(build ?? null)?.active) return "builder";
  if (kind === "app") return "app";
  if (kind === "api") return "api";
  if (kind === "eval") return "eval";
  return "conversation";
}

/** 运行登记上的计量信息（server/engine/run-context.ts 的 RunRecord.meter）；provider 层按它记 */
export type RunMeter = { workspaceId: string; userId: string; source: UsageSource; sourceRef: string | null; agentId: string; providerId: string; model: string; managed: boolean };

/**
 * 一次 harness 运行的计量信息（设计 4.4）。演示模型返回 undefined（不产生事件）。
 * 记在谁名下：运行的 ctx.userId（会话发起人；@ 点名时是发起人；API Key 是 Key 的创建者；评估是发起人 / 自动评估的 Agent 所有者）；
 * 应用会话记使用应用的人（sessions.appUserId）。子运行（call_agent）传 parent：沿用父运行的来源与名下，Agent 与模型换成子 Agent 的。
 */
export async function runMeterFor(ctx: Context, agent: Resource<AgentConfig>, sessionId: string, o: { parent?: RunMeter } = {}): Promise<RunMeter | undefined> {
  const cfg = agent.data;
  if (!cfg.providerId || cfg.providerId === "demo") return undefined;
  const provider = await resource({ ...ctx, trusted: true }, cfg.providerId, "provider");
  const model = String(cfg.model || provider.data.model || "");
  const managed = provider.data.protocol === "kumi";
  if (o.parent) return { ...o.parent, agentId: agent.id, providerId: provider.id, model, managed };
  const session = (await repo(Sessions).findOne({ where: { id: sessionId, workspaceId: ctx.workspaceId }, select: { id: true, kind: true, appRef: true, appUserId: true, build: true, source: true } as never })) as { kind?: string; appRef?: string | null; appUserId?: string | null; build?: string | null; source?: string | null } | null;
  const ws = await repo(Workspaces).findOne({ where: { id: ctx.workspaceId }, select: { id: true, settings: true } });
  // 外部 AI 客户端经 Kumi 的 MCP 服务发起的会话（source = mcp）：用量来源记 mcp，sourceRef 是这次连接（grant）
  let source: UsageSource = session?.source === "mcp" ? "mcp" : sourceOfRun(session?.kind, session?.build);
  let sourceRef = source === "app" ? (session?.appRef ?? null) : source === "api" || source === "mcp" ? (ctx.apiKeyId ?? null) : null;
  // 评估会话：记评估任务 id；变更前后对比发起的评估任务（config.meterSource = compare）记成 compare（计费 B12）
  if (session?.kind === "eval") {
    const evalRunId = (await repo(EvalResults).findOne({ where: { workspaceId: ctx.workspaceId, sessionId }, select: { id: true, evalRunId: true } }))?.evalRunId ?? null;
    if (evalRunId) {
      sourceRef = evalRunId;
      if (source === "eval" && meterSourceOfEvalRun((await repo(EvalRuns).findOne({ where: { id: evalRunId }, select: { id: true, config: true } }))?.config) === "compare") source = "compare";
    }
  }
  const userId = (source === "app" ? session?.appUserId : null) || ctx.userId;
  return { workspaceId: ctx.workspaceId, userId, source, sourceRef, agentId: agent.id, providerId: provider.id, model, managed };
}

/** 评估任务 config 里的 meterSource（变更前后对比发起的 = compare）；别的都是普通评估 */
export function meterSourceOfEvalRun(config: string | null | undefined): "compare" | null {
  try {
    return (JSON.parse(config || "{}") as { meterSource?: unknown }).meterSource === "compare" ? "compare" : null;
  } catch {
    return null;
  }
}

// ---------------- 运行外的模型调用 ----------------

/** 在途的计量写入（meteredStream） */
const pending = new Set<Promise<unknown>>();
/** 等当前所有 meteredStream 的计量写入落库（测试与停机用） */
export async function meterIdle(): Promise<void> {
  while (pending.size) await Promise.allSettled([...pending]);
}

type MeteredMeta = Omit<MeterInput, "usage" | "providerId" | "model" | "managed">;

/**
 * 运行外的模型调用（会话标题、Agent 起草、评估评判、记忆整理）用。调用方 await result() 时计量已经写完（失败只记日志，不影响调用方）。
 *
 * pi-durable（计划 §4「计量 meteredStream」、§5.2 R5）：底层是这个工作空间的 1.1 Models（server/engine/models.ts 的 workspaceModels），
 * 与运行内同一套 provider 包装——safeFetch、采样守卫、强制推理重试、密钥现取、Kumi 模型的积分闸与计量都在 provider 层：
 *   - 每次调用登记一个一次性的 provider sessionId（params.set(sid, { meter })，options.sessionId = sid），结束且计量落库后 delete；
 *     计量只由 provider 层记（每次尝试一行，采样守卫 / 强制推理吃掉的 400 不计；用量全 0 不记；模型名取 model.id），这里不再记。
 *   - 找 Model：Models 只按 model.provider 找 provider、不要求模型已注册，所以直接用调用方传入的 Model（modelFor 已按连接 / Agent 的模型
 *     与 maxTokens 算好，可能不是连接的默认模型），只把 provider 换成连接的资源 id（硬约束 1）。apiKey / fetch 不往下传：密钥由 provider
 *     的 auth 现取、出站由 provider 闭包里的 safeFetch 负责。
 *   - 积分闸：调用方照旧在请求前 canStartWithProvider（402 原样抛给调用方）；Kumi 模型在 provider 层没登记 runId，每次请求还会再问一次
 *     canStart（同一工作空间级判断），不许时这次调用以 stopReason error 结束、不发请求。
 *   - 回退：连接不在这个工作空间的 Models 里（注册失败、测试里没落库的连接）时走旧路径：streamFor + 这里自己记一行。
 */
export function meteredStream(provider: Resource, meta: MeteredMeta): ReturnType<typeof streamFor> {
  const wrapped = (model: Model<any>, context: LlmContext, options?: SimpleStreamOptions) => {
    let done: (() => Promise<void>) | undefined;
    const stream = lazyStream(model, async () => {
      const { workspaceModels } = await import("../engine/models.ts");
      const ws = await workspaceModels(meta.workspaceId);
      if (!ws.models.getProvider(provider.id)) {
        const legacy = legacyMetered(provider, meta, model, context, options);
        done = legacy.metered;
        return legacy.stream;
      }
      const sid = id("mst");
      ws.params.set(sid, { meter: { ...meta } });
      done = async () => {
        await ws.params.settled(sid);
        ws.params.delete(sid);
      };
      const { apiKey: _apiKey, fetch: _fetch, ...rest } = (options ?? {}) as SimpleStreamOptions & { fetch?: unknown };
      return ws.models.streamSimple({ ...model, provider: provider.id }, context, { ...rest, sessionId: sid });
    });
    const original = stream.result.bind(stream);
    const finished = original()
      .then(() => done?.())
      .catch((e) => log.warn("计量写入失败", { source: meta.source, err: e }));
    pending.add(finished);
    void finished.finally(() => pending.delete(finished));
    stream.result = async () => {
      const r = await original();
      await finished;
      return r;
    };
    return stream;
  };
  return wrapped as unknown as ReturnType<typeof streamFor>;
}

/** 旧路径（连接不在工作空间 Models 里）：streamFor 发请求，result() 拿到 usage 后这里记一行 */
function legacyMetered(provider: Resource, meta: MeteredMeta, model: Model<any>, context: LlmContext, options?: SimpleStreamOptions) {
  const stream = streamFor(provider)(model, context, options);
  const managed = provider.data.protocol === "kumi";
  const metered = async () => {
    const msg: AssistantMessage = await stream.result();
    const u = msg?.usage;
    if (!u || !(u.input || u.output || u.cacheRead || u.cacheWrite)) return;
    const name = model?.id || String(provider.data.model || "");
    await meterModelUsage({ ...meta, providerId: provider.id, model: name || null, managed, usage: { input: u.input, output: u.output, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite } });
  };
  return { stream, metered };
}
