// 运行追踪（spec §4 Phase 7；pi-durable 迁移收尾批 E2：自建，按 durable 钩子与任务记录写 spans）。
//
// span 落 spans 表（GET /runs/:id/spans → 会话页「运行追踪」，src/features/conversation/RunTraceList.tsx 按 parentId 排成树）。
// 层级（durable 轨道由 server/engine/durable/telemetry.ts 用钩子 / 事件打点）：
//
//   kumi.run                    一次运行（wiring 开、收尾时写；id 按运行号固定，重启接着跑后仍是同一个根，开始时间取 runs.createdAt）
//   ├ kumi.model.request        每次模型请求（afterResponse 钩子；耗时取 pi-ai 记在回答上的 durationMs）
//   ├ kumi.tool                 每次工具调用（tool_finished 事件；起止取工具任务记录的 startedAt / endedAt，执行耗时 durationMs）
//   │ ├ kumi.approval.wait      等人确认（审批 port 的 decide）
//   │ │ └ kumi.preview.lookup   确认卡的查数
//   │ ├ kumi.card.verify / kumi.ontology.query   工具内部（childSpan，父 span 从 chord Context 里取）
//   │ └ kumi.subagent           call_agent 的子运行（子运行号下的 span 的根；子运行的模型请求、工具挂在它下面）
//   └ kumi.compaction           上下文压缩（beforeCompact 钩子记任务号，起止取压缩任务记录的 startedAt / endedAt）
//
// 读：readSpans 连同子运行（runs.parentRunId 链）的 span 一起返回，子 Agent 的整棵树在父运行的追踪里可见。
// 写失败只记日志，绝不影响运行。属性一律脱敏。
import { In } from "typeorm";
import { createContextKey, withContextValue } from "@earendil-works/chord/context";
import type { Context as ChordContext } from "@earendil-works/chord";
import { repo } from "../db/data-source.ts";
import { Runs, Spans } from "../db/entities.ts";
import { id as newId, ownRun, sha, type Context } from "../store";
import { enqueueRunWrite, redactSecrets } from "../runtime";
import { maskPersonalText } from "../../shared/pii-text.ts";

// ---------------------------------------------------------------- 类型（与旧 pi TelemetryContext 同形，旧轨道删除前仍可传给它）

export type AttributeValue = string | number | boolean | readonly string[] | readonly number[] | readonly boolean[];
export interface SpanAttributes {
  [name: string]: AttributeValue | undefined;
}
export interface SpanOptions {
  name: string;
  attributes?: SpanAttributes;
}
export type SpanStatus = { status: "ok" } | { status: "error"; error?: { name: string; message: string } };
export interface TelemetryContext {
  startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T>;
}
export interface TelemetrySpan extends TelemetryContext {
  addEvent(name: string, attributes?: SpanAttributes): void;
  setAttributes(attributes: SpanAttributes): void;
  setStatus(status: SpanStatus): void;
}

export type SpanMeta = { workspaceId: string; runId: string };
/** 一个 span 的引用：子 span 挂在它下面 */
export type SpanRef = { meta: SpanMeta; id: string };

const STDOUT = process.env.KUMI_TELEMETRY_STDOUT === "1";

/** 运行的根 span 的 id（按运行号固定：重启接着跑、停机交接后再写同一行） */
export const rootSpanId = (runId: string): string => "span_" + sha(`run\0${runId}`).slice(0, 32);
/** 工具调用 span 的 id（按运行号 + 调用号固定：调用结束前就能挂子 span，确认等待 / 子运行写在它下面） */
export const toolSpanId = (runId: string, callId: string): string => "span_" + sha(`tool\0${runId}\0${callId}`).slice(0, 32);

function safeAttributes(attrs: SpanAttributes | Record<string, unknown> | undefined): string {
  try {
    return redactSecrets(JSON.stringify(attrs ?? {}));
  } catch {
    return "{}";
  }
}

const errorText = (error: unknown): string | null =>
  error instanceof Error ? error.message : error !== undefined && error !== null && error !== "" ? String(error) : null;

export type SpanWrite = {
  /** 固定 id（按 id 覆盖写）；不给时新生成 */
  id?: string;
  parentId: string | null;
  name: string;
  attributes?: SpanAttributes | Record<string, unknown>;
  startedAt: number;
  endedAt: number;
  status?: "ok" | "error";
  error?: string | null;
};

/** 写一个已结束的 span（起止时间由调用方给：任务记录的 startedAt / endedAt、回答的 durationMs）。返回 span id */
export function recordSpan(meta: SpanMeta, span: SpanWrite): string {
  const id = span.id ?? newId("span");
  // 错误文本：密钥脱敏 + 个人信息打码（手机号、邮箱、身份证号；安全复审 Q）
  const err = span.error ? maskPersonalText(redactSecrets(span.error)).slice(0, 2000) : null;
  const startedAt = Math.round(span.startedAt);
  const row = {
    id,
    workspaceId: meta.workspaceId,
    runId: meta.runId,
    parentId: span.parentId,
    name: span.name,
    attributes: safeAttributes(span.attributes),
    startedAt,
    endedAt: Math.max(startedAt, Math.round(span.endedAt)),
    status: span.status ?? (err ? "error" : "ok"),
    error: err,
  };
  if (STDOUT) console.log(JSON.stringify({ span: row }));
  const fixed = span.id !== undefined;
  enqueueRunWrite(meta.runId, "spans.write", () => (fixed ? repo(Spans).upsert(row, ["id"]) : repo(Spans).insert(row)));
  return id;
}

// ---------------------------------------------------------------- 回调形式的 span

class KumiSpan implements TelemetrySpan {
  readonly id: string;
  private attributes: SpanAttributes;
  private events: { name: string; attributes?: SpanAttributes; at: number }[] = [];
  private status: SpanStatus = { status: "ok" };
  constructor(
    readonly meta: SpanMeta,
    readonly parentId: string | null,
    private readonly name: string,
    attributes: SpanAttributes | undefined,
    private readonly startedAt: number,
    id?: string,
    /** 运行的根：开始时间取 runs.createdAt（重启接着跑时进程里的开始时间晚于真实开始） */
    private readonly root = false,
  ) {
    this.id = id ?? newId("span");
    this.attributes = { ...(attributes ?? {}) };
  }
  get ref(): SpanRef {
    return { meta: this.meta, id: this.id };
  }
  startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
    return runSpan(this.ref, options, callback);
  }
  addEvent(name: string, attributes?: SpanAttributes): void {
    this.events.push({ name, attributes, at: Date.now() });
  }
  setAttributes(attributes: SpanAttributes): void {
    this.attributes = { ...this.attributes, ...attributes };
  }
  setStatus(status: SpanStatus): void {
    this.status = status;
  }
  /** 回调落定 / 运行收尾时写库 */
  finish(error?: unknown): void {
    const endedAt = Date.now();
    const text = errorText(error) ?? (this.status.status === "error" ? (this.status.error?.message ?? "error") : null);
    const write = (startedAt: number) =>
      recordSpan(this.meta, {
        id: this.id,
        parentId: this.parentId,
        name: this.name,
        attributes: { ...this.attributes, ...(this.events.length ? { events: JSON.stringify(this.events) } : {}) },
        startedAt,
        endedAt,
        status: text ? "error" : "ok",
        error: text,
      });
    if (!this.root) {
      write(this.startedAt);
      return;
    }
    // 根：开始时间取运行行的 createdAt（读不到就用进程里的）
    enqueueRunWrite(this.meta.runId, "spans.root", async () => {
      const run = await repo(Runs).findOne({ where: { id: this.meta.runId }, select: { id: true, createdAt: true } }).catch(() => null);
      const created = Number(run?.createdAt);
      write(Number.isFinite(created) && created > 0 ? Math.min(created, this.startedAt) : this.startedAt);
    });
  }
}

/** 回调里拿到的 span 把手 */
export type SpanHandle = Pick<TelemetrySpan, "setAttributes" | "addEvent" | "setStatus"> & { readonly ref?: SpanRef };

const NOOP_SPAN: SpanHandle = { setAttributes() {}, addEvent() {}, setStatus() {} };

async function runSpan<T>(parent: SpanRef, options: SpanOptions, callback: (span: KumiSpan) => T | Promise<T>): Promise<T> {
  const span = new KumiSpan(parent.meta, parent.id, options.name, options.attributes, Date.now());
  try {
    const out = await callback(span);
    span.finish();
    return out;
  } catch (e) {
    span.finish(e);
    throw e;
  }
}

/** 在 parent 下开一个子 span 包住 fn；没有 parent（不在运行里、单测直接调）时 fn 照跑、不记 */
export function withSpan<T>(parent: SpanRef | undefined, options: SpanOptions, fn: (span: SpanHandle) => T | Promise<T>): Promise<T> {
  if (!parent) return Promise.resolve().then(() => fn(NOOP_SPAN));
  return runSpan(parent, options, fn);
}

// ---------------------------------------------------------------- chord Context 里带父 span

const SPAN_PARENT = createContextKey<SpanRef>("kumi.telemetry.parent");

/** 派生一个带父 span 的 Context（工具执行、确认等待把自己的 span 放进去，里面的子 span 挂在它下面） */
export function withSpanParent(context: ChordContext, parent: SpanRef | undefined): ChordContext {
  return parent ? withContextValue(SPAN_PARENT, parent, context) : context;
}

/** Context 里带的父 span */
export function spanParentOf(context: unknown): SpanRef | undefined {
  const c = context as { value?: (key: typeof SPAN_PARENT) => SpanRef | undefined } | undefined;
  return typeof c?.value === "function" ? c.value(SPAN_PARENT) : undefined;
}

/** 在 Context 带的父 span 下开子 span（工具内部：卡片核对、本体查询、确认卡查数）；Context 没带时照跑、不记 */
export function childSpan<T>(context: unknown, options: SpanOptions, fn: (span: SpanHandle) => T | Promise<T>): Promise<T> {
  return withSpan(spanParentOf(context), options, fn);
}

/** 工具调用的 span 引用（工具上下文带 ctx.workspaceId 与 runId 时） */
export function toolSpanRef(tc: unknown, callId: string): SpanRef | undefined {
  const t = tc as { runId?: unknown; ctx?: { workspaceId?: unknown } } | undefined;
  const runId = typeof t?.runId === "string" ? t.runId : "";
  const workspaceId = typeof t?.ctx?.workspaceId === "string" ? t.ctx.workspaceId : "";
  return runId && workspaceId && callId ? { meta: { workspaceId, runId }, id: toolSpanId(runId, callId) } : undefined;
}

/** 工具执行用的 Context：带上这次调用的 span（durable/tools.ts 的 toDurableTool） */
export function toolSpanContext(context: ChordContext, tc: unknown, callId: string): ChordContext {
  return withSpanParent(context, toolSpanRef(tc, callId));
}

// ---------------------------------------------------------------- 运行的根 span

/**
 * 运行的根 span（不走回调）：运行的生命周期跨越多个 await 与 try/finally，由调用方在收尾时 end()。
 * id 按运行号固定（rootSpanId），开始时间取运行行的 createdAt。parent：子运行的根挂在父运行的 span 下（旧轨道的 call_agent）。
 */
export function openRootSpan(meta: SpanMeta, options: SpanOptions, parent?: unknown): { span: TelemetrySpan & { readonly ref: SpanRef }; end: (error?: unknown) => void } {
  const parentId = parent instanceof KumiSpan ? parent.id : (parent as Partial<SpanRef> | undefined)?.id;
  const span = new KumiSpan(meta, typeof parentId === "string" ? parentId : null, options.name, options.attributes, Date.now(), rootSpanId(meta.runId), true);
  let ended = false;
  return {
    span,
    end: (error?: unknown) => {
      if (ended) return;
      ended = true;
      span.finish(error);
    },
  };
}

// ---------------------------------------------------------------- 读

export type SpanRecord = {
  id: string;
  parentId: string | null;
  name: string;
  attributes: Record<string, unknown>;
  startedAt: number;
  endedAt: number;
  status: string;
  error: string | null;
};

/** 子运行（call_agent，含多层委派）最多往下找几层 */
const MAX_SUBAGENT_DEPTH = 8;

/** 某次运行的全部 span，连同它的子运行（子 Agent，多层委派）的，按开始时间正序。跨工作空间 404。 */
export async function readSpans(ctx: Context, runId: string): Promise<SpanRecord[]> {
  const run = await ownRun(ctx, runId);
  const runIds = [run.id];
  let frontier = [run.id];
  for (let depth = 0; frontier.length && depth < MAX_SUBAGENT_DEPTH; depth++) {
    const children = await repo(Runs).find({ where: { parentRunId: In(frontier), workspaceId: ctx.workspaceId }, select: { id: true } });
    frontier = children.map((c) => c.id).filter((id) => !runIds.includes(id));
    runIds.push(...frontier);
  }
  const rows = await repo(Spans).find({ where: { runId: In(runIds), workspaceId: ctx.workspaceId }, order: { startedAt: "ASC" } });
  return rows.map((r) => {
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(r.attributes);
    } catch {
      /* 留空 */
    }
    return { id: r.id, parentId: r.parentId, name: r.name, attributes, startedAt: Number(r.startedAt), endedAt: Number(r.endedAt), status: r.status, error: r.error };
  });
}
