/** 代码标签接口的前端封装（契约 shared/landing-pages/api.ts，服务端 server/landing-pages/code.ts） */
import { api, post, put } from "@/api";
import type { FolderCodeView, PageCodeView } from "../../../../shared/landing-pages/api.ts";
import type { CodeSnippet, RedeployState } from "../../../../shared/landing-pages/code.ts";

const enc = encodeURIComponent;

export const folderCode = (folderId: string) => api<FolderCodeView>(`/landing-pages/folder-code/${enc(folderId)}`);
/** 整份覆盖；别处改过 409 folder_code_stale（details 带现在的 sha 与列表）；影响别人已发布的页面又没确认 409 folder_code_confirm（details.affected） */
export const saveFolderCode = (folderId: string, body: { snippets: CodeSnippet[]; baseSha: string; confirmed?: boolean }) => put<FolderCodeView & { changed: boolean }>(`/landing-pages/folder-code/${enc(folderId)}`, body);
export const redeployFolderCode = (folderId: string, mode: "retry" | "continue") => post<RedeployState | null>(`/landing-pages/folder-code/${enc(folderId)}/redeploy`, { mode });

export const pageCode = (pageId: string) => api<PageCodeView>(`/landing-pages/${enc(pageId)}/code`);
export const savePageCode = (pageId: string, body: { snippets?: CodeSnippet[]; disabledInherited?: string[]; baseHash?: string }) => put<PageCodeView & { rev: number; apply: RedeployState | null }>(`/landing-pages/${enc(pageId)}/code`, body);
