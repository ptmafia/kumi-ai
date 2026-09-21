export let workspaceId = localStorage.getItem("pi-workspace") || "";
export function setWorkspace(id: string) {
  workspaceId = id;
  localStorage.setItem("pi-workspace", id);
}
export async function api<T = any>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const r = await fetch("/api" + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": workspaceId,
      ...options.headers,
    },
  });
  const result = await r.json();
  if (!r.ok)
    throw Object.assign(new Error(result.error || "请求失败"), {
      status: r.status,
    });
  return result;
}
export const post = <T = any>(path: string, data: any = {}) =>
  api<T>(path, { method: "POST", body: JSON.stringify(data) });
export const put = <T = any>(path: string, data: any) =>
  api<T>(path, { method: "PUT", body: JSON.stringify(data) });
export const patch = <T = any>(path: string, data: any) =>
  api<T>(path, { method: "PATCH", body: JSON.stringify(data) });
export const del = (path: string) => api(path, { method: "DELETE" });
export async function download(path: string, filename: string) {
  const r = await fetch("/api" + path, {
    headers: { "x-workspace-id": workspaceId },
  });
  if (!r.ok) throw new Error((await r.json()).error);
  const blob = await r.blob(),
    url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
