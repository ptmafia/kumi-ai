/**
 * 表单管理接口的前端封装（契约 shared/forms/api.ts，服务端 server/forms/api.ts）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, post, put } from "@/api";
import type { FormDef, Locale } from "../../../shared/forms/form.ts";
import type { FormRecord, FormVersionDiff, FormVersionInfo, ImportFile, TranslateResult } from "../../../shared/forms/api.ts";
import type { TemplateId } from "../../../shared/forms/templates.ts";

const enc = encodeURIComponent;

export const getForm = (id: string) => api<FormRecord>(`/forms/${enc(id)}`);
export const createForm = (body: { name: string; template?: TemplateId; locale?: Locale }) => post<FormRecord>("/forms", body);
export const saveFormDraft = (id: string, baseRev: number, def: FormDef) => put<{ rev: number }>(`/forms/${enc(id)}/draft`, { baseRev, def });
export const translateForm = (id: string, locales: Locale[], baseRev?: number) =>
  post<TranslateResult>(`/forms/${enc(id)}/translate`, { locales, ...(baseRev !== undefined ? { baseRev } : {}) });
export const importForm = (json: string) => post<FormRecord>("/forms/import", { json });
export const formPreviewHtml = (id: string) => api<{ html: string; rev: number }>(`/forms/${enc(id)}/preview-html`);
export const formPreviewImage = (id: string, url: string) => api<{ dataUrl: string }>(`/forms/${enc(id)}/preview-image?${new URLSearchParams({ url })}`);
export const formVersions = (id: string) => api<{ versions: FormVersionInfo[] }>(`/forms/${enc(id)}/versions`);
export const draftDiff = (id: string) => api<FormVersionDiff>(`/forms/${enc(id)}/versions/draft/diff`);
export const exportFormJson = (id: string, responses: boolean) => api<ImportFile>(`/forms/${enc(id)}/export?format=json${responses ? "&responses=1" : ""}`);
