// Ptengine 档案的接口（契约 shared/ptengine.ts，服务端 server/integrations/ptengine/api.ts）。
import { api, post } from "@/api";
import type { PtengineImportResult, PtengineLoginStep, PtengineProfileDetail } from "../../../shared/ptengine.ts";

export type { ImportableProfile, PtengineImportResult, PtengineLoginStep, PtengineProfileDetail } from "../../../shared/ptengine.ts";

export const ptengineLogin = (email: string, password: string) => post<PtengineLoginStep>("/ptengine/login", { email, password });
export const ptengineVerify = (ticket: string, code: string) => post<PtengineLoginStep>("/ptengine/login/verify", { ticket, code });
export const ptengineImport = (ticket: string, sids: string[], parentId: string | null) => post<PtengineImportResult>("/ptengine/import", { ticket, sids, parentId });
export const ptengineProfile = (id: string) => api<PtengineProfileDetail>(`/ptengine/profiles/${encodeURIComponent(id)}`);
export const ptengineReconnect = (id: string, ticket: string) => post<{ ok: true }>(`/ptengine/profiles/${encodeURIComponent(id)}/reconnect`, { ticket });
