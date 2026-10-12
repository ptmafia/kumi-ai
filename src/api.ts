import { createApiClient, readErrorMessage, type ApiOptions } from "@/lib/apiClient";
import { emitAppEvent } from "@/lib/appEvents";
import { APP_VERSION, createVersionWatcher } from "@/lib/appVersion";
import { readStorage, writeStorage } from "@/lib/storage";
import { isBillingErrorCode } from "../shared/billing/errors.ts";

const WORKSPACE_KEY = "kumi-workspace";
export let workspaceId = readStorage(WORKSPACE_KEY) || "";
export function setWorkspace(id: string) {
  workspaceId = id;
  writeStorage(WORKSPACE_KEY, id);
}

/** 超时、错误体解析、GET 重试、401 与版本头的处理都在 lib/apiClient.ts */
const client = createApiClient({
  fetch: (url, init) => fetch(url, init),
  getWorkspaceId: () => workspaceId,
  onUnauthorized: () => emitAppEvent("unauthorized"),
  onVersion: createVersionWatcher(APP_VERSION, (v) => emitAppEvent("newVersion", v)),
});

export type { ApiOptions };
/**
 * 写操作被计费 402 拦下（plan_required / credits_exhausted / …，计费 B7）：交给外壳的升级对话框兜底——
 * 调用方用 useUpgradePrompt 认领了就不重复处理（src/features/billing/useUpgradePrompt.ts）。读请求不弹。
 */
export const api = <T = any>(path: string, options: ApiOptions = {}): Promise<T> =>
  client.request<T>(path, options).catch((e: unknown) => {
    const err = e as { status?: number; code?: unknown } | null;
    if (err?.status === 402 && isBillingErrorCode(err.code) && (options.method ?? "GET").toUpperCase() !== "GET") emitAppEvent("billingRequired", e);
    throw e;
  });
/** 原样拿回 Response 的请求（下载 blob）：同样带工作空间头、超时与 401 处理 */
export const apiFetch = client.fetchRaw;
export { readErrorMessage };

export const post = <T = any>(path: string, data: any = {}, options: ApiOptions = {}) =>
  api<T>(path, { ...options, method: "POST", body: JSON.stringify(data) });
export const put = <T = any>(path: string, data: any, options: ApiOptions = {}) =>
  api<T>(path, { ...options, method: "PUT", body: JSON.stringify(data) });
export const patch = <T = any>(path: string, data: any, options: ApiOptions = {}) =>
  api<T>(path, { ...options, method: "PATCH", body: JSON.stringify(data) });
export const del = (path: string, options: ApiOptions = {}) => api(path, { ...options, method: "DELETE" });
export async function download(path: string, filename: string) {
  const r = await apiFetch(path);
  if (!r.ok) throw Object.assign(new Error(await readErrorMessage(r)), { status: r.status });
  const blob = await r.blob(),
    url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
