// Ptengine 档案的接口（契约 shared/ptengine.ts，服务端 server/integrations/ptengine/api.ts）。
import { api, post } from "@/api";
import type { PtengineImportResult, PtengineInitStep, PtengineInitView, PtengineLoginStep, PtengineProfileDetail } from "../../../shared/ptengine.ts";

export type { ImportableProfile, PtengineImportResult, PtengineInitStep, PtengineInitView, PtengineLoginStep, PtengineProfileDetail } from "../../../shared/ptengine.ts";

export const ptengineLogin = (email: string, password: string) => post<PtengineLoginStep>("/ptengine/login", { email, password });
export const ptengineVerify = (ticket: string, code: string) => post<PtengineLoginStep>("/ptengine/login/verify", { ticket, code });
export const ptengineImport = (ticket: string, sids: string[], parentId: string | null) => post<PtengineImportResult>("/ptengine/import", { ticket, sids, parentId });
export const ptengineProfile = (id: string) => api<PtengineProfileDetail>(`/ptengine/profiles/${encodeURIComponent(id)}`);
export const ptengineReconnect = (id: string, ticket: string) => post<{ ok: true }>(`/ptengine/profiles/${encodeURIComponent(id)}/reconnect`, { ticket });

/** 导入后一键初始化的清单（完成页与档案详情的「初始化」卡片同一份） */
export const ptengineInit = (id: string) => api<PtengineInitView>(`/ptengine/profiles/${encodeURIComponent(id)}/init`);
export const ptengineInitRetry = (id: string, step: PtengineInitStep) => post<PtengineInitView>(`/ptengine/profiles/${encodeURIComponent(id)}/init/retry`, { step });
/** 撤回自动归属的域名（redo = 撤销撤回） */
export const ptengineInitUndo = (id: string, domainId: string, redo = false) => post<PtengineInitView>(`/ptengine/profiles/${encodeURIComponent(id)}/init/undo`, { domainId, ...(redo ? { redo: true } : {}) });
/** 几个档案的清单一次取（完成页轮询） */
export const ptengineInitMany = (ids: string[]) => api<{ items: (PtengineInitView | { profileId: string; error: string })[] }>(`/ptengine/init?ids=${encodeURIComponent(ids.join(","))}`);
