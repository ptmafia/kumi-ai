/**
 * 上传导入与个人信息同意的接口（/api/ontology/imports、/api/ontology/consents，server/ontology/import-routes.ts），
 * 以及「让 Agent 帮我对字段」：打开本体构建助手（POST /ontology/assistant，计划 M2-4），文件留在首页附件里一起带过去。
 */
import { toast } from "sonner";
import { api, del, post, workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { saveDraft } from "@/features/conversation/drafts";
import { assistantLanding } from "@/features/connections/integrations/assistantEntry";
import { uploadAttachment, type UploadHandle } from "@/features/conversation/uploads";
import { t } from "@/lib/i18n";
import type { ConsentRecord, ImportFileRef, ImportMapping, ImportPreview, ImportRun, ImportStatus } from "./importModel";

const enc = encodeURIComponent;

export type ImportBody = { file: ImportFileRef; type: string; mapping?: ImportMapping; sheet?: string };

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
 * 「让 Agent 帮我对字段」：打开本体构建助手的新对话（首页，输入框预填一句话）。上传的文件就在首页附件里，会一起带上；
 * 资产库里的表格在预填里写名字，助手用 list_import_files 找到它。
 */
export async function openImportAssistant(prefill: string): Promise<void> {
  try {
    const { agentId } = await post<{ agentId: string }>("/ontology/assistant", {});
    const landing = assistantLanding(workspaceId, agentId, prefill);
    if (landing.draft) saveDraft(landing.draft.key, landing.draft.text);
    go(landing.route);
  } catch (e) {
    toast.error(t("没能打开本体构建助手：{error}", { error: (e as Error).message }));
  }
}
