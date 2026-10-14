/**
 * 发布前的应用预览的宿主（docs/APPS.md「预览里的 SDK」）：与应用页同一个 MCP Apps 宿主（host.ts），只是能力调用换成预览令牌。
 *
 *   preview_app 的 details.appPreview.handle（预览凭据，签了发起人、工作空间、会话、项目目录）
 *     → POST /api/apps/preview/grant { handle }（登录用户本人、同一工作空间）→ 短期预览令牌 + 应用标识 preview:… + 权限
 *     → 宿主握手时声明 ai.kumi/app 扩展（与应用页相同，view: page）
 *     → 预览里 SDK 的 kumi/invoke → POST /api/apps/preview/invoke { token, capability, args }，走与发布后同一条能力管线。
 * 令牌快过期（剩不到 30 秒）或服务端说已过期时自动再换一次。换不到（不是发起人、换了工作空间、执行环境已回收）时握手照常，
 * 调用一律以那条原因失败——应用收到 KumiError，界面上由 PreviewAppPane 显示原因。
 * 不用 @/ 别名：tests/app-preview-sdk.test.ts 把它单独打包进真实浏览器。
 */
import { createUiHost, type UiHost, type UiHostOptions } from "./host";
import { invokeWithConfirm, postInvoke, type ConfirmFn, type InvokeError } from "./invokeHttp";

export type PreviewGrant = { token: string; expiresAt: number; ref: string; name: string; appVersion: number; scopes: string[] };

export type PreviewText = { failed: string; interrupted: string; needConfirm: string; rejected: string };

export type PreviewDeps = {
  workspaceId: string;
  locale: string;
  text: PreviewText;
  /** 默认 /api */
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

const REFRESH_BEFORE_MS = 30_000;

/** 一次预览的令牌与调用：令牌按需换、快过期时再换 */
export function previewSession(handle: string, deps: PreviewDeps) {
  const f = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = deps.now ?? (() => Date.now());
  const base = deps.apiBase ?? "/api";
  const headers = { "x-workspace-id": deps.workspaceId, "x-locale": deps.locale };
  let grant: PreviewGrant | null = null;
  let pending: Promise<PreviewGrant> | null = null;

  const exchange = async (): Promise<PreviewGrant> => {
    const r = await f(`${base}/apps/preview/grant`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ handle }) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(b.error || deps.text.failed), { status: r.status, ...(b.code ? { code: b.code } : {}) });
    grant = b as PreviewGrant;
    return grant;
  };
  const current = (force = false): Promise<PreviewGrant> => {
    if (!force && grant && grant.expiresAt - now() > REFRESH_BEFORE_MS) return Promise.resolve(grant);
    return (pending ??= exchange().finally(() => (pending = null)));
  };

  async function invoke(capability: string, args: unknown, onChunk: (c: unknown) => void, signal: AbortSignal, confirm?: ConfirmFn): Promise<unknown> {
    const send = async (a: unknown, confirmed: boolean, retried = false): Promise<Awaited<ReturnType<typeof postInvoke>>> => {
      const g = await current();
      try {
        return await postInvoke(`${base}/apps/preview/invoke`, headers, { token: g.token, capability, args: a, ...(confirmed ? { confirmed: true } : {}) }, onChunk, signal, deps.text, f);
      } catch (e) {
        // 令牌过期（例如电脑休眠后）：再换一次重发
        if (!retried && (e as InvokeError).status === 401 && /^preview_token_/.test(String((e as InvokeError).code ?? ""))) {
          await current(true);
          return send(a, confirmed, true);
        }
        throw e;
      }
    };
    return invokeWithConfirm((a, c) => send(a, c), args, confirm, deps.text);
  }

  return { grant: current, invoke };
}

export type PreviewHostOptions = Pick<UiHostOptions, "win" | "frameWindow" | "origin" | "context"> & {
  handle: string;
  deps: PreviewDeps;
  confirm?: ConfirmFn;
  openLink?: (url: string) => Promise<void>;
  /** agents.chat 的片段（等审批等），给页面显示 */
  onChunk?: (chunk: unknown) => void;
};

/** 换令牌后起宿主；换不到时仍起宿主（握手照常），调用以那条原因失败。返回宿主与换令牌的结果 */
export async function startPreviewHost(o: PreviewHostOptions): Promise<{ host: UiHost; grant: PreviewGrant | null; error: Error | null }> {
  const s = previewSession(o.handle, o.deps);
  let grant: PreviewGrant | null = null;
  let error: Error | null = null;
  try {
    grant = await s.grant();
  } catch (e) {
    error = e as Error;
  }
  const host = createUiHost({
    win: o.win,
    frameWindow: o.frameWindow,
    origin: o.origin,
    view: "page",
    context: o.context,
    app: { appRef: grant?.ref ?? "preview:", appVersion: 0, scopes: grant?.scopes ?? [] },
    handlers: {
      invoke: async (capability, args, onChunk, signal) => {
        if (error && !grant) throw error;
        return s.invoke(
          capability,
          args,
          (c) => {
            o.onChunk?.(c);
            onChunk(c);
          },
          signal,
          o.confirm,
        );
      },
      ...(o.openLink ? { openLink: o.openLink } : {}),
    },
  });
  return { host, grant, error };
}
