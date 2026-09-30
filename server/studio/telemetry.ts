// harness / AI 遥测落库（spec §4 Phase 7）。
//
// pi-agent-core 在 drive 的每一步（pi.harness.run / turn / checkpoint、pi.ai.* 模型请求…）都会
// `getTelemetryContext(context).startSpan(...)`——只要传给 accept/drive 的 Context 带了一个
// TelemetryContext（`withTelemetryContext`），span 就会自动产生，Studio 不需要在业务代码里
// 埋点。这里实现的是 TelemetryContext 接口本身：span 结束时写 spans 表，属性脱敏。
//
// 嵌套：TelemetrySpan 自身也是 TelemetryContext，harness 在回调里用 span.startSpan 开子 span，
// 所以每个 StudioSpan 记住自己的 id 作为子 span 的 parentId。
import type { SpanAttributes, SpanOptions, SpanStatus, TelemetryContext, TelemetrySpan } from "@earendil-works/pi-agent-core";
import { repo } from "../db/data-source.ts";
import { Spans } from "../db/entities.ts";
import { id as newId, ownRun, type Context } from "../store";
import { enqueueRunWrite, redactSecrets } from "../runtime";

export type SpanMeta = { workspaceId: string; runId: string };

const STDOUT = process.env.PI_TELEMETRY_STDOUT === "1";

function safeAttributes(attrs: SpanAttributes | undefined): string {
  try {
    return redactSecrets(JSON.stringify(attrs ?? {}));
  } catch {
    return "{}";
  }
}

class StudioSpan implements TelemetrySpan {
  readonly id = newId("span");
  private attributes: SpanAttributes;
  private events: { name: string; attributes?: SpanAttributes; at: number }[] = [];
  private status: SpanStatus = { status: "ok" };
  constructor(
    private readonly meta: SpanMeta,
    private readonly parentId: string | null,
    private readonly name: string,
    attributes: SpanAttributes | undefined,
    private readonly startedAt: number,
  ) {
    this.attributes = { ...(attributes ?? {}) };
  }
  startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
    return runSpan(this.meta, this.id, options, callback);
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
  /** 回调落定后写库；写失败只记日志，绝不影响运行。 */
  finish(error?: unknown): void {
    const endedAt = Date.now();
    const status = error ? "error" : this.status.status;
    const errorText =
      error instanceof Error
        ? error.message
        : error !== undefined
          ? String(error)
          : this.status.status === "error"
            ? (this.status.error?.message ?? null)
            : null;
    const row = {
      id: this.id,
      workspaceId: this.meta.workspaceId,
      runId: this.meta.runId,
      parentId: this.parentId,
      name: this.name,
      attributes: safeAttributes({ ...this.attributes, ...(this.events.length ? { events: JSON.stringify(this.events) } : {}) }),
      startedAt: this.startedAt,
      endedAt,
      status,
      error: errorText ? redactSecrets(errorText).slice(0, 2000) : null,
    };
    if (STDOUT) console.log(JSON.stringify({ span: row }));
    enqueueRunWrite(this.meta.runId, "spans.insert", () => repo(Spans).insert(row));
  }
}

async function runSpan<T>(
  meta: SpanMeta,
  parentId: string | null,
  options: SpanOptions,
  callback: (span: TelemetrySpan) => T | Promise<T>,
): Promise<T> {
  const span = new StudioSpan(meta, parentId, options.name, options.attributes, Date.now());
  try {
    const out = await callback(span);
    span.finish();
    return out;
  } catch (e) {
    span.finish(e);
    throw e;
  }
}

/** 这次运行的 TelemetryContext：传给 withTelemetryContext()，harness 的 span 就会落到 spans 表。 */
export function studioTelemetry(meta: SpanMeta): TelemetryContext {
  return {
    startSpan: (options, callback) => runSpan(meta, null, options, callback),
  };
}

/**
 * 手动开一个根 span（不走回调）：运行的生命周期跨越多个 await 与 try/finally，用回调形式包不住，
 * 由调用方在收尾时 end()。可选 parent：子 Agent 运行的根 span 挂在父运行的 span 下。
 * 0.85.1 的 harness 运行时只在钩子调用处发 pi.harness.hook span（run/turn/ai 的 schema 定义了但
 * 没有调用方），所以 Studio 自己补一个 studio.run / studio.subagent 根 span，钩子 span 挂在它下面。
 */
export function openRootSpan(
  meta: SpanMeta,
  options: SpanOptions,
  parent?: TelemetryContext,
): { span: TelemetrySpan; end: (error?: unknown) => void } {
  const parentId = parent instanceof StudioSpan ? parent.id : null;
  const span = new StudioSpan(meta, parentId, options.name, options.attributes, Date.now());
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

/** 某次运行的全部 span（按开始时间正序）。跨工作空间 404。 */
export async function readSpans(ctx: Context, runId: string): Promise<SpanRecord[]> {
  const run = await ownRun(ctx, runId);
  const rows = await repo(Spans).find({ where: { runId: run.id, workspaceId: ctx.workspaceId }, order: { startedAt: "ASC" } });
  return rows.map((r) => {
    let attributes: Record<string, unknown> = {};
    try {
      attributes = JSON.parse(r.attributes);
    } catch {
      /* 留空 */
    }
    return { id: r.id, parentId: r.parentId, name: r.name, attributes, startedAt: r.startedAt, endedAt: r.endedAt, status: r.status, error: r.error };
  });
}
