/**
 * 本体接口（/api/ontology，server/ontology/routes.ts）。ref 是本体资产 id 或别名 core。
 */
import { api, del, patch, post } from "@/api";
import type { ApiError } from "@/lib/apiClient";
import type { OntologyDef } from "../../../shared/ontology/types.ts";
import type { ChangeOp } from "../../../shared/ontology/types.ts";
import type { OntologyDetail, OntologyOverview, PublishCheck, VersionEntry } from "./types";

const enc = encodeURIComponent;

export const loadOverview = () => api<OntologyOverview>("/ontology");
export const loadOntology = (ref: string) => api<OntologyDetail>(`/ontology/${enc(ref)}`);
export const loadVersions = (ref: string) => api<VersionEntry[]>(`/ontology/${enc(ref)}/versions`);
export const loadPublishCheck = (ref: string) => api<PublishCheck>(`/ontology/${enc(ref)}/publish-check`);

export const createScenario = (b: { name: string; slug: string; description?: string; uses?: string[] }) => post<OntologyDetail>("/ontology/scenarios", b);
export const patchOntology = (ref: string, b: { name?: string; description?: string; ownerId?: string }) => patch<OntologyDetail>(`/ontology/${enc(ref)}`, b);
export const deleteOntology = (ref: string) => del(`/ontology/${enc(ref)}`);

export const importDefinition = (ref: string, definition: OntologyDef, expectedDraftHash: string) =>
  post<OntologyDetail & { changes: ChangeOp[] }>(`/ontology/${enc(ref)}/import`, { definition, expectedDraftHash });
export const publishOntology = (ref: string, expectedDraftHash: string) => post<OntologyDetail & { v: number }>(`/ontology/${enc(ref)}/publish`, { expectedDraftHash });
export const rollbackOntology = (ref: string, v: number) => post<OntologyDetail & { v: number }>(`/ontology/${enc(ref)}/rollback`, { v });
export const exportOntology = (ref: string, v?: number) => api<{ name: string; v: number | null; definition: OntologyDef }>(`/ontology/${enc(ref)}/export${v ? `?v=${v}` : ""}`);

/** 导出定义：下载成 JSON 文件（文件名：名称-v3.json / 名称-草稿.json） */
export async function downloadDefinition(ref: string, name: string, draftLabel: string, v?: number) {
  const file = await exportOntology(ref, v);
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name}-${v ? `v${v}` : draftLabel}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** 服务端的错误代码：409 conflict（草稿被别人改过）、409 publish_blocked（发布检查没过） */
export const errorCode = (e: unknown) => (e as ApiError | undefined)?.code;
