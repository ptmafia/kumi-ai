import type { Bootstrap } from "../../shared/types";
import { createLatestGate } from "./gate";
import { t } from "@/lib/i18n";

export type AppState =
  | { status: "loading" }
  | { status: "offline"; error: string }
  | { status: "auth"; setupRequired: boolean }
  | { status: "ready"; data: Bootstrap };

export type BootstrapLoaderDeps = {
  fetchBootstrap: () => Promise<Bootstrap>;
  fetchAuthStatus: () => Promise<{ setupRequired: boolean; user: unknown }>;
  getWorkspaceId: () => string;
  setWorkspace: (id: string) => void;
  onState: (s: AppState) => void;
  now?: () => number;
};

type Waiter = { resolve: () => void; reject: (e: unknown) => void };

/** 在途请求超过多久（毫秒）还没结束，就视为卡住，后台刷新会发新请求取代它。 */
export const STALE_MS = 20000;

/**
 * 连接失败页（spec §13）的说明：服务端给了原因（带 HTTP status）就照写；没有 status 的是网络层失败、超时
 * 或返回的不是 JSON，写一句中文（与 M1 conversation/flows.ts 的 NETWORK_LOAD_FAILED 同一处理）。
 */
export const OFFLINE_NETWORK_REASON = t("网络连接失败或服务暂时不可用。");
const offlineReason = (e: unknown) => {
  const err = e as { status?: number; message?: string } | null;
  return typeof err?.status === "number" && err.message ? err.message : OFFLINE_NETWORK_REASON;
};

/**
 * 登录状态与 bootstrap 数据的加载逻辑，不依赖 React（useBootstrap 只是薄封装）。
 *
 * 语义（tests/bootstrap-loader.test.ts 逐条覆盖）：
 * 1. 前台 refresh()（写操作之后调用）总是发新请求；返回的 Promise 等到"当前最新的那次请求"
 *    应用或失败才 settle。被取代的调用不会提前返回，而是继续等取代它的那次请求。
 *    所以 `await refresh()` 之后，data 一定已经是新的。
 * 2. 后台 refresh({ background: true })（轮询、窗口获得焦点）：已有请求在途就跳过，
 *    不发新请求，也不让在途请求失效；出错不抛、不改 state，只写一行 console.warn。
 *    在途请求超过 20 秒（STALE_MS）还没结束，视为卡住，后台刷新会发新请求取代它（例如系统休眠唤醒后 fetch 挂住）。
 * 3. /bootstrap 返回 401 → 回到登录页（setupRequired 取自 /auth/status）；但已经进入应用（state 是 ready）之后的 401
 *    是登录过期：不切登录页、不卸载当前页面（草稿还在），错误照常抛出 / 记日志，由 App 的重新登录对话框接手
 *    （请求层统一发出 unauthorized 事件，见 lib/apiClient.ts）；
 *    返回 403 且本地记着工作空间 → 清掉它再重试一次。两者都按发起时的 token 判断是否仍是最新。
 * 4. init()（包括退出登录后重新初始化）让之前所有在途请求失效，它们晚到的结果一律丢弃。
 *    init({ quiet: true })（连接失败页的自动重试）不先切到 loading：失败时停在连接失败页，不闪启动页。
 */
export function createBootstrapLoader(deps: BootstrapLoaderDeps) {
  const gate = createLatestGate();
  const clock = deps.now ?? Date.now;
  let inFlight = false;
  let inFlightSince = 0;
  let waiters: Waiter[] = [];
  let ready = false;
  let current: Bootstrap | null = null;
  const setState = (st: AppState) => {
    ready = st.status === "ready";
    current = st.status === "ready" ? st.data : null;
    deps.onState(st);
  };

  /** 开始一次新请求：之前所有在途请求随即失效。 */
  const begin = () => {
    const token = gate.begin();
    inFlight = true;
    inFlightSince = clock();
    return () => gate.isLatest(token);
  };
  /** 最新的那次请求结束：唤醒所有在等它的前台调用。被取代的请求结束时什么都不做。 */
  const finish = (fresh: () => boolean, error?: { e: unknown }) => {
    if (!fresh()) return;
    inFlight = false;
    const ws = waiters;
    waiters = [];
    for (const w of ws) error ? w.reject(error.e) : w.resolve();
  };
  const apply = (data: Bootstrap) => {
    deps.setWorkspace(data.workspace.id);
    setState({ status: "ready", data });
  };

  /** 拉一次 bootstrap；只在仍是最新时改动工作空间与 state。仍是最新时失败则抛出，已被取代则静默。 */
  async function load(fresh: () => boolean): Promise<void> {
    try {
      try {
        const data = await deps.fetchBootstrap();
        if (fresh()) apply(data);
      } catch (e) {
        if (!fresh()) return;
        const status = (e as { status?: number } | null)?.status;
        if (status === 403 && deps.getWorkspaceId()) {
          deps.setWorkspace("");
          const data = await deps.fetchBootstrap();
          if (fresh()) apply(data);
        } else if (status === 401 && !ready) {
          const s = await deps.fetchAuthStatus();
          if (fresh()) setState({ status: "auth", setupRequired: !!s.setupRequired });
        } else throw e;
      }
    } catch (e) {
      if (fresh()) throw e;
    }
  }

  function refresh(opts: { background?: boolean } = {}): Promise<void> {
    if (opts.background) {
      if (inFlight && clock() - inFlightSince < STALE_MS) return Promise.resolve();
      const fresh = begin();
      return load(fresh).then(
        () => finish(fresh),
        (e) => {
          console.warn("后台刷新 bootstrap 失败：", e); // i18n-ignore：开发者日志
          finish(fresh, { e });
        },
      );
    }
    const done = new Promise<void>((resolve, reject) => waiters.push({ resolve, reject }));
    const fresh = begin();
    load(fresh).then(
      () => finish(fresh),
      (e) => finish(fresh, { e }),
    );
    return done;
  }

  async function init(opts: { quiet?: boolean } = {}): Promise<void> {
    const fresh = begin();
    if (!opts.quiet) setState({ status: "loading" });
    try {
      const s = await deps.fetchAuthStatus();
      if (!fresh()) return;
      if (!s.user) setState({ status: "auth", setupRequired: !!s.setupRequired });
      else await load(fresh);
    } catch (e) {
      if (fresh()) setState({ status: "offline", error: offlineReason(e) });
    } finally {
      finish(fresh);
    }
  }

  /**
   * 5. patch(fn)：已进入应用时就地改数据，不发请求（运行中轮询合并 GET /sessions/active 的轻量结果）；
   *    还没进入应用时什么都不做。在途请求晚到时照常覆盖（那是更完整的数据）。
   */
  function patch(fn: (b: Bootstrap) => Bootstrap): void {
    if (current) setState({ status: "ready", data: fn(current) });
  }
  const data = () => current;

  return { refresh, init, patch, data };
}
