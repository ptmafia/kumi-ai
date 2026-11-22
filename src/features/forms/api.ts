/**
 * 表单管理接口的前端封装（契约 shared/forms/api.ts，服务端 server/forms/api.ts）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, del, post, put } from "@/api";
import type { Answers, EventRule, FormDef, Locale, Settings } from "../../../shared/forms/form.ts";
import type { FormOntologySettings, FormRecord, FormStats, FormVersionDiff, FormVersionInfo, ImportFile, ResponseDetail, ResponseRow, SavedReport, TestSubmitResult, TranslateResult } from "../../../shared/forms/api.ts";
import type { ShopifyCustomerField, ShopifyStatus, ShopifySync, ShopifySyncRecord } from "../../../shared/forms/shopify.ts";
import type { ShopifyPlan } from "../../../shared/forms/shopifyPush.ts";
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

// ── 发布面（src/features/forms/publish） ──
export const updateFormSettings = (id: string, settings: Partial<{ collect: Partial<Settings>; events: EventRule[]; ontology: Partial<FormOntologySettings> }>) =>
  put<FormRecord>(`/forms/${enc(id)}/settings`, { settings });
export const publishForm = (id: string, note?: string) => post<{ version: number; url: string }>(`/forms/${enc(id)}/publish`, note ? { note } : {});
export const setFormStatus = (id: string, status: "collecting" | "paused") => post<FormRecord>(`/forms/${enc(id)}/status`, { status });
export const versionDiff = (id: string, v: number) => api<FormVersionDiff>(`/forms/${enc(id)}/versions/${v}/diff`);
export const rollbackForm = (id: string, version: number) => post<{ version: number; url: string }>(`/forms/${enc(id)}/rollback`, { version });
export const previewLink = (id: string, reset = false) => api<{ url: string }>(`/forms/${enc(id)}/preview-link`, { method: reset ? "DELETE" : "POST" });
export const testSubmit = (id: string) => post<TestSubmitResult>(`/forms/${enc(id)}/test-submit`);
export const resetSubmitKey = (id: string) => post<{ key: string }>(`/forms/${enc(id)}/submit-key`);
export const shopifyStatus = (id: string) => api<ShopifyStatus>(`/forms/${enc(id)}/shopify/status`);
export const shopifyCustomerFields = (id: string) => api<{ fields: ShopifyCustomerField[] }>(`/forms/${enc(id)}/shopify/customer-fields`);
/** 往允许的来源里追加一个（服务端原子追加，已有就不动） */
export const addFormAllowedOrigin = (id: string, origin: string) => post<{ allowedOrigins: string[] }>(`/forms/${enc(id)}/allowed-origins`, { origin });
export const shopifyPreview = (id: string, settings: ShopifySync, answers: Answers) => post<{ plan: ShopifyPlan | null }>(`/forms/${enc(id)}/shopify/preview`, { settings, answers });
export const shopifyRecords = (id: string) => api<{ records: ShopifySyncRecord[] }>(`/forms/${enc(id)}/shopify/records?take=50`);
export const retryShopifyRecord = (id: string, rid: string) => post<{ record: ShopifySyncRecord }>(`/forms/${enc(id)}/shopify/records/${enc(rid)}/retry`);

// ── 分析（src/features/forms/analytics）；query 是 filters.ts 的 filterQuery ──
export const formStats = (id: string, query: string) => api<FormStats>(`/forms/${enc(id)}/stats?${query}`);
export const formResponses = (id: string, query: string, cursor?: string | null) =>
  api<{ total: number; items: ResponseRow[]; nextCursor: string | null; truncated: boolean }>(`/forms/${enc(id)}/responses?${query}&limit=50${cursor ? `&cursor=${enc(cursor)}` : ""}`);
export const responseDetail = (id: string, rid: string) => api<ResponseDetail>(`/forms/${enc(id)}/responses/${enc(rid)}`);
export const deleteResponse = (id: string, rid: string) => del(`/forms/${enc(id)}/responses/${enc(rid)}`);
export const exportPath = (id: string, format: "csv" | "xlsx", query: string) => `/forms/${enc(id)}/export?format=${format}&${query}`;
/** AI 报告：模型调用最长约 90 秒，超时放宽到 120 秒 */
const REPORT_TIMEOUT = 120_000;
export const listReports = (id: string) => api<{ reports: SavedReport[] }>(`/forms/${enc(id)}/reports`);
export const createReport = (id: string, ask: string) => post<{ reply: string; report: SavedReport | null }>(`/forms/${enc(id)}/reports`, { ask }, { timeoutMs: REPORT_TIMEOUT });
export const followupReport = (id: string, rid: string, ask: string) =>
  post<{ reply: string; report: SavedReport }>(`/forms/${enc(id)}/reports/${enc(rid)}/followup`, { ask }, { timeoutMs: REPORT_TIMEOUT });
export const deleteReport = (id: string, rid: string) => del(`/forms/${enc(id)}/reports/${enc(rid)}`);
export const reportHtmlPath = (id: string, rid: string) => `/forms/${enc(id)}/reports/${enc(rid)}/html`;
