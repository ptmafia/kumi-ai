// 域名的接口（契约 shared/domains/api.ts，服务端 server/domains/api.ts，docs/API.md「域名」）。
import { api, del, patch, post, put } from "@/api";
import type { DomainList, DomainPathCheck, DomainRoutingInput, DomainView, PtengineRecheck } from "../../../shared/domains/api.ts";
import type { LibraryItem } from "@/features/assets/library";
import type { ProfileOption } from "./model";

export type { DomainList, DomainListItem, DomainView, DomainPageRef, PtengineRecheck } from "../../../shared/domains/api.ts";

const path = (id: string) => `/domains/${encodeURIComponent(id)}`;

export const listDomains = () => api<DomainList>("/domains");
/** 路径实时检查（只读）：规范化路径与结论；pageId = 正在改的那一页（自己占着不算） */
export const checkDomainPath = (id: string, p: string, pageId?: string) => api<DomainPathCheck>(`${path(id)}/path-check?${new URLSearchParams({ path: p, ...(pageId ? { pageId } : {}) })}`);
export const getDomain = (id: string) => api<DomainView>(path(id));
export const addDomain = (body: { host: string; profileAssetId?: string | null; registerPtengine?: boolean }) => post<DomainView>("/domains", body);
export const checkDomain = (id: string) => post<DomainView>(`${path(id)}/check`);
export const reissueDomain = (id: string) => post<DomainView>(`${path(id)}/reissue`);
export const restartDomain = (id: string) => post<DomainView>(`${path(id)}/restart`);
/** 有已发布页面时先 409 domain_profile_confirm（details.pages / hidden），带 confirm 再改 */
export const setDomainProfile = (id: string, body: { profileAssetId: string | null; confirm?: boolean; registerPtengine?: boolean }) => patch<DomainView>(path(id), body);
/** 有已发布页面时 409 domain_has_pages（details.pages / hidden）；takeDownAll = 全部下线后删除 */
export const deleteDomain = (id: string, o: { takeDownAll?: boolean; removeFromProfile?: boolean } = {}) =>
  del(`${path(id)}${o.takeDownAll || o.removeFromProfile ? `?${new URLSearchParams({ ...(o.takeDownAll ? { takeDownAll: "1" } : {}), ...(o.removeFromProfile ? { removeFromProfile: "1" } : {}) })}` : ""}`) as Promise<{ ok: true; ptengineRemove?: "removed" | "failed" }>;
/** C2 整域跳转 / C4 自己的 404 页：给了的字段才改，null = 取消。就地错误码见 shared/domains/api.ts DomainRoutingInput */
export const setDomainRouting = (id: string, body: DomainRoutingInput) => put<DomainView>(`${path(id)}/routing`, body);
/** 换档案后这个域名上页面的重新部署：失败 / 部分失败「重试」，截断「继续」 */
export const redeployDomain = (id: string, mode: "retry" | "continue") => post<DomainView>(`${path(id)}/redeploy`, { mode });
export const recheckPtengine = (id: string) => post<DomainView & { recheck: PtengineRecheck }>(`${path(id)}/ptengine/recheck`);
export const registerPtengine = (id: string) => post<DomainView>(`${path(id)}/ptengine/register`, { confirm: true });

/** 工作空间里我看得到的 Ptengine 档案（资产列表的摘要带前 20 个采集域名，选择器与按域名推荐用；一次最多 200 个） */
export async function listProfiles(): Promise<ProfileOption[]> {
  const r = await api<{ items: LibraryItem[] }>("/assets?kind=ptengine_profile&flat=1&limit=200&sort=name");
  return r.items.map((a) => {
    const s = a.summary as { domains?: unknown };
    const domains = Array.isArray(s.domains) ? s.domains.filter((d): d is string => typeof d === "string") : [];
    return { id: a.id, name: a.name, domains, editable: a.permission === "edit" || a.permission === "manage" };
  });
}
