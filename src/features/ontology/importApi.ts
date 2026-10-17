/**
 * 上传导入与个人信息同意的接口（/api/ontology/imports、/api/ontology/consents，server/ontology/import-routes.ts），
 * 以及「让 Kumi 帮我对字段」：打开 Kumi 的本体搭建，文件留在首页附件里一起带过去。
 */
import { api, del, post } from "@/api";
import { openKumiBuild } from "@/features/home/openKumi";
import { uploadAttachment, type UploadHandle } from "@/features/conversation/uploads";
import type { ConsentRecord, ImportFileRef, ImportMapping, ImportPreview, ImportRun, ImportStatus } from "./importModel";

const enc = encodeURIComponent;

/** numberFormats：小数点拿不准的列，用户选的「.」或「,」 */
export type ImportBody = { file: ImportFileRef; type: string; mapping?: ImportMapping; sheet?: string; numberFormats?: Record<string, "." | ","> };

/** 上传到自己的首页附件（24 小时内有效）；导入完删掉 */
export const uploadImportFile = (file: File, onProgress: (f: number) => void): UploadHandle => uploadAttachment("/uploads", file, onProgress);
export const dropUpload = (id: string) => del(`/uploads/${enc(id)}`).catch(() => {});

export const previewImport = (b: ImportBody) => post<ImportPreview>("/ontology/imports/preview", b, { timeoutMs: 70_000 });
export const startImport = (b: ImportBody & { consent?: boolean }) => post<{ run: ImportRun; waiting: boolean; notified?: number }>("/ontology/imports", { ...b, wait: true }, { timeoutMs: 180_000 });
export const listImports = (o: { status?: ImportStatus; type?: string } = {}) => {
  const p = new URLSearchParams();
  if (o.status) p.set("status", o.status);
  if (o.type) p.set("type", o.type);
  const q = p.toString();
  return api<{ imports: ImportRun[] }>(`/ontology/imports${q ? `?${q}` : ""}`);
};
export const approveImport = (id: string) => post<ImportRun>(`/ontology/imports/${enc(id)}/approve`, { wait: true }, { timeoutMs: 180_000 });
export const rejectImport = (id: string) => post<ImportRun>(`/ontology/imports/${enc(id)}/reject`, {});
export const resumeImport = (id: string) => post<ImportRun>(`/ontology/imports/${enc(id)}/resume`, { wait: true }, { timeoutMs: 180_000 });

export const listConsents = () => api<{ consents: ConsentRecord[] }>("/ontology/consents");
export const grantTypeConsent = (ontology: string, type: string) => post<ConsentRecord>("/ontology/consents", { ontology, type });
export const requestTypeConsent = (ontology: string, type: string) => post<{ sent: number }>("/ontology/consents/request", { ontology, type });
export const revokeConsent = (id: string) => post<{ cleared: { objects: number; deleted: number } | null }>(`/ontology/consents/${enc(id)}/revoke`, {});

/** 资产库里能导入的表格文件（名字是 .csv / .tsv / .xlsx / .json 的） */
export async function libraryTables(q = ""): Promise<{ id: string; name: string; updatedAt: number }[]> {
  const p = new URLSearchParams({ kind: "file" });
  if (q.trim()) p.set("q", q.trim());
  const page = await api<{ items: { id: string; name: string; updatedAt: number }[] }>(`/assets?${p.toString()}`);
  return page.items.filter((a) => /\.(csv|tsv|xlsx|json)$/i.test(a.name));
}

/**
 * 「让 Kumi 帮我对字段」：打开 Kumi 的本体搭建（首页，输入框预填一句话）。上传的文件就在首页附件里，会一起带上；
 * 资产库里的表格在预填里写名字，Kumi 用 list_import_files 找到它。
 */
export const openImportAssistant = (prefill: string) => openKumiBuild("ontology", { prefill });
