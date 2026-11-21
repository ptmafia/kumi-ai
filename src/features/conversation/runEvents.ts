/**
 * 运行事件（SSE）的读取循环，不依赖 React（I6；F1 为生产与滚动发布加固）：
 * - fetch + ReadableStream 按空行切帧，读 "data: " 行（服务端不用 SSE 原生的 event: 字段，见 m1-facts §2）；
 * - 本地维护游标，每次重连都带 after=<最新游标> 续传；
 * - 断线指数退避 + 抖动（500ms 起、30s 封顶）；页面可见时不限次数，页面在后台时按封顶间隔慢慢试；
 *   网络恢复（online）或页面重新可见（visibilitychange）时立即重试；收到过事件就把退避清零；
 * - 流正常关闭却没等到 run_finished（服务端排空、代理断开）：从游标续传，不当成运行结束；
 *   连续 MAX_EMPTY_CLOSES 次正常关闭且一个事件都没有，说明运行其实已经结束、只是终态事件缺失——返回 lost(ended)，
 *   由调用方重新拉取会话同步真实状态；
 * - 读超时看门狗：WATCHDOG_MS 内一个字节都没收到（服务端每 15 秒发一行 `: ping` 注释，它也算）就断开重连；
 * - 服务端排空时发 {type:"reconnect"}：不派发，立即从游标续连；
 * - 只有 401 / 403 / 404 是终态（登录过期、无权限、运行不存在），其余 HTTP 错误（5xx、429）照常重试；
 * - abort 之后不再派发任何事件；onEvent 自己抛的异常只记日志，不当成网络错误去重连（F5）。
 * onStatus 报告 connected / reconnecting，会话页据此显示一行安静的"重新连接中…"，而不是错误。
 */
import type { UiConfigUpdatedEvent } from "../../../shared/ui-config.ts";
import { backoffDelay as backoffDelayWith } from "@/lib/backoff";
import type { RunEvent } from "./runState";
import { t } from "@/lib/i18n";

export type RunEventsLostReason = "unauthorized" | "forbidden" | "notFound" | "ended";
export type RunEventsResult = { outcome: "finished" } | { outcome: "aborted" } | { outcome: "lost"; reason: RunEventsLostReason };
export type RunStreamStatus = "connected" | "reconnecting";

export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 30_000;
export const WATCHDOG_MS = 45_000;
export const MAX_EMPTY_CLOSES = 5;

/** 第 attempt 次（从 0 起）重试前等多久：500ms 起、30s 封顶，带抖动（lib/backoff.ts） */
export const backoffDelay = (attempt: number, random: () => number = Math.random) => backoffDelayWith(attempt, random, BACKOFF_BASE_MS, BACKOFF_MAX_MS);

const TERMINAL: Record<number, RunEventsLostReason> = { 401: "unauthorized", 403: "forbidden", 404: "notFound" };

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
/** 网络恢复、页面重新可见时叫醒等待中的重试 */
function defaultWake(trigger: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  const onVisible = () => document.visibilityState === "visible" && trigger();
  window.addEventListener("online", trigger);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("online", trigger);
    document.removeEventListener("visibilitychange", onVisible);
  };
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(t("没能连接到这次运行（HTTP {status}）", { status }));
  }
}

export async function readRunEvents(opts: {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  runId: string;
  /** 起始游标（默认 0：从头回放） */
  after?: number;
  headers?: Record<string, string>;
  onEvent: (e: RunEvent) => void;
  signal: AbortSignal;
  onStatus?: (s: RunStreamStatus) => void;
  /** 每次连接建立时：服务端时间（响应的 Date 头，没有则 null），判断回放事件是否新鲜用 */
  onOpen?: (serverNow: number | null) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  isHidden?: () => boolean;
  /** 订阅"立即重试"的时机；返回取消订阅 */
  wake?: (trigger: () => void) => () => void;
  watchdogMs?: number;
}): Promise<RunEventsResult> {
  const { signal, sleep = defaultSleep, random = Math.random, isHidden = defaultHidden, watchdogMs = WATCHDOG_MS } = opts;
  let cursor = opts.after ?? 0;
  let attempt = 0;
  let emptyCloses = 0;
  let sawFinish = false;
  let status: RunStreamStatus | null = null;
  const report = (s: RunStreamStatus) => {
    if (s === status) return;
    status = s;
    opts.onStatus?.(s);
  };
  const deliver = (e: RunEvent) => {
    if (e.type === "run_finished") sawFinish = true;
    try {
      opts.onEvent(e);
    } catch (err) {
      console.error(err);
    }
  };

  // 等待重试：退避到点、被叫醒（online / 页面可见）或被 abort，三者先到先走
  const waiters = new Set<() => void>();
  const unsubscribeWake = (opts.wake ?? defaultWake)(() => {
    for (const w of [...waiters]) w();
  });
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      signal.addEventListener("abort", done, { once: true });
      void sleep(ms).then(done, done);
    });

  try {
    while (!signal.aborted) {
      let receivedAny = false;
      let stalled = false;
      let reconnectNow = false;
      const attemptCtl = new AbortController();
      const onAbort = () => attemptCtl.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          stalled = true;
          attemptCtl.abort();
          void reader?.cancel().catch(() => {});
        }, watchdogMs);
      };
      try {
        arm();
        const response = await opts.fetch(`/api/runs/${opts.runId}/events?after=${cursor}`, { headers: opts.headers, signal: attemptCtl.signal });
        if (!response.ok) throw new HttpStatusError(response.status);
        if (!response.body) throw new Error(t("浏览器不支持流式读取"));
        const date = Date.parse(response.headers.get("date") ?? "");
        opts.onOpen?.(Number.isNaN(date) ? null : date);
        report("connected");
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        read: while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm(); // 任何字节（包括 `: ping` 注释行）都重置看门狗
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() || "";
          for (const chunk of chunks) {
            if (signal.aborted) {
              void reader.cancel().catch(() => {});
              return { outcome: "aborted" };
            }
            const line = chunk.split("\n").find((l) => l.startsWith("data: "));
            if (!line) continue;
            let e: RunEvent;
            try {
              e = JSON.parse(line.slice(6));
            } catch (err) {
              // i18n-ignore：控制台日志，不是界面文案
              console.error("运行事件解析失败：", err);
              continue;
            }
            if (e.type === "reconnect") {
              // 服务端要下线（排空）：立即从游标续连
              reconnectNow = true;
              void reader.cancel().catch(() => {});
              break read;
            }
            receivedAny = true;
            if (typeof e.id === "number") cursor = Math.max(cursor, e.id);
            deliver(e);
          }
        }
        if (signal.aborted) return { outcome: "aborted" };
        if (sawFinish) return { outcome: "finished" };
        if (reconnectNow) {
          attempt = 0;
          emptyCloses = 0;
          continue;
        }
        if (stalled) throw new Error(t("等待运行进度超时"));
        // 正常关闭却没等到 run_finished：带着游标续传
        if (receivedAny) {
          attempt = 0;
          emptyCloses = 0;
          continue;
        }
        if (++emptyCloses >= MAX_EMPTY_CLOSES) return { outcome: "lost", reason: "ended" };
      } catch (err) {
        if (signal.aborted) return { outcome: "aborted" };
        if (err instanceof HttpStatusError && TERMINAL[err.status]) return { outcome: "lost", reason: TERMINAL[err.status] };
        if (sawFinish) return { outcome: "finished" };
        if (receivedAny) {
          attempt = 0;
          emptyCloses = 0;
        }
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
      }
      report("reconnecting");
      const delay = isHidden() ? BACKOFF_MAX_MS : backoffDelay(attempt, random);
      attempt++;
      await pause(delay);
    }
    return { outcome: "aborted" };
  } finally {
    unsubscribeWake();
    for (const w of [...waiters]) w();
  }
}

/** 回放订阅判断新鲜度时允许的服务端时间回溯量 */
export const FRESH_WINDOW_MS = 5000;

/**
 * 订阅开始时的新鲜度边界（一次性副作用——toast、刷新——不能在回放时重复触发）：
 * - afterId：订阅开始时的游标，游标之前（含）的事件一律不新鲜；
 * - replaySince：从头回放的订阅（打开页面时运行已经在跑）用服务端时间判断：服务端在连接建立时的时间（Date 头）
 *   往前 FRESH_WINDOW_MS 以内产生的事件才算新鲜。两边都是服务端时间，与客户端时钟偏差无关。
 *   本页面自己发起的运行（sent）是 null：游标之后的事件都是新的。
 */
export type FreshBoundary = { afterId: number; replaySince: number | null };

export function isFresh(e: RunEvent, b: FreshBoundary): boolean {
  if (e.id <= b.afterId) return false;
  return b.replaySince === null || e.createdAt >= b.replaySince - FRESH_WINDOW_MS;
}

export type RunEventEffect =
  | { type: "memorySaved"; name: string }
  | { type: "artifactCreated" }
  | { type: "skillCreated"; name: string; replaced: boolean }
  | { type: "finished" }
  /** 评审单的进度变了（review_updated，交互卡片 §9）：卡片下方的状态条重新拉取 */
  | { type: "reviewUpdated" }
  /** 会话里确认了界面修改（update_ui_config，ui_config_updated）：界面当场换、新项高亮、底部「撤回」（src/features/ui-config/live.ts） */
  | { type: "uiConfigUpdated"; event: UiConfigUpdatedEvent }
  /** 编辑层改了一份表单 / 落地页（module_edit / module_undo，module_edited）：打开着的编辑器应用同一笔改动（src/features/modules） */
  | { type: "moduleEdited"; event: ModuleEditedEvent };

/** module_edited 的载荷（server/modules/tools.ts）：落地页带 ops、表单带 form（整份新草稿）；企划带 draft（定稿变了）或 candidate（交了一份待采用候选，定稿没变） */
export type ModuleEditedEvent = {
  assetId: string;
  module: "form" | "landing_page" | "plan";
  rev: number;
  baseRev: number;
  label: string;
  ops?: unknown[];
  form?: unknown;
  /** 落地页只改了 SEO 与分享设置或代码标签（草稿没变，只是修订号 +1） */
  settingsOnly?: boolean;
  /** 落地页改的是代码标签（编辑器「代码」分区重新读） */
  code?: boolean;
  draft?: unknown;
  candidate?: { act: string; hash: string };
  /** 企划「做成页面」建出 / 更新了这份落地页（module_handoff）：会话所在的界面跳进它的编辑器，和其它建页入口一致 */
  handoff?: { planAssetId: string; kind?: "created" | "updated" | "same" | "kickoff"; created: boolean; changed?: boolean; revision?: number | null };
};

/**
 * 一条事件要触发的副作用（toast / refresh / 运行结束后重新拉取），纯函数。
 * memory_saved、artifact_created、skill_created 只在新鲜时触发；run_finished 一律触发——回放到它就说明运行已经结束，
 * 必须重新拉取消息。
 */
export function runEventEffect(e: RunEvent, boundary: FreshBoundary): RunEventEffect | null {
  if (e.type === "run_finished") return { type: "finished" };
  // 回放到的也要刷新：状态条只是按最新数据重拉一次
  if (e.type === "review_updated") return { type: "reviewUpdated" };
  if (!isFresh(e, boundary)) return null;
  if (e.type === "memory_saved") return { type: "memorySaved", name: String(e.data?.name ?? "") };
  if (e.type === "artifact_created") return { type: "artifactCreated" };
  // Kumi 新建 / 改了 Agent（save_agent）：刷新资源，@ 选择器里马上就有它（与产出资产同一个安静刷新）
  if (e.type === "agent_saved") return { type: "artifactCreated" };
  if (e.type === "ui_config_updated" && e.data) return { type: "uiConfigUpdated", event: e.data as UiConfigUpdatedEvent };
  if (e.type === "module_edited" && e.data) return { type: "moduleEdited", event: e.data as ModuleEditedEvent };
  if (e.type === "skill_created") return { type: "skillCreated", name: String(e.data?.name ?? ""), replaced: e.data?.replaced === true };
  return null;
}
