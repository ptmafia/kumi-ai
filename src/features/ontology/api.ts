/**
 * 本体接口（/api/ontology，server/ontology/routes.ts）。ref 是本体资产 id 或别名 core。
 */
import { api, del, patch, post } from "@/api";
import type { ApiError } from "@/lib/apiClient";
import type { OntologyDef, OntologySettings } from "../../../shared/ontology/types.ts";
import type { ChangeOp } from "../../../shared/ontology/types.ts";
import type { ConstraintViolations, LiveResult, MetricResult, ObjectRow, ObjectViolation, OntologyDetail, OntologyOverview, PublishCheck, RelatedGroup, VersionEntry } from "./types";

const enc = encodeURIComponent;

export const loadOverview = () => api<OntologyOverview>("/ontology");
export const loadOntology = (ref: string) => api<OntologyDetail>(`/ontology/${enc(ref)}`);
export const loadVersions = (ref: string) => api<VersionEntry[]>(`/ontology/${enc(ref)}/versions`);
export const loadPublishCheck = (ref: string) => api<PublishCheck>(`/ontology/${enc(ref)}/publish-check`);

export const createScenario = (b: { name: string; slug: string; description?: string; uses?: string[] }) => post<OntologyDetail>("/ontology/scenarios", b);
export const patchOntology = (ref: string, b: { name?: string; description?: string; ownerId?: string; settings?: Partial<OntologySettings> }) => patch<OntologyDetail>(`/ontology/${enc(ref)}`, b);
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

// ── 界面 B（计划 M1-10）：试算、实时查询、实例、关系、违反 ──

export type TryInput = { ontology?: string; period: string | { from: string; to: string }; groupBy?: string[]; grain?: string; filters?: Record<string, unknown>; compare?: "previous_period" | "counterpart"; draft?: boolean };
export const tryMetric = (name: string, b: TryInput) => post<MetricResult>(`/ontology/metrics/${enc(name)}/try`, b, { timeoutMs: 70_000 });

export const liveQuery = (type: string, o: { where?: Record<string, unknown>; from?: string; to?: string; q?: string; limit?: number } = {}) => {
  const p = new URLSearchParams();
  if (o.where && Object.keys(o.where).length) p.set("where", JSON.stringify(o.where));
  if (o.from && o.to) {
    p.set("from", o.from);
    p.set("to", o.to);
  }
  if (o.q) p.set("q", o.q);
  if (o.limit) p.set("limit", String(o.limit));
  const qs = p.toString();
  return api<LiveResult>(`/ontology/live/${enc(type)}${qs ? `?${qs}` : ""}`, { timeoutMs: 70_000 });
};

const objectQuery = (o: { where?: Record<string, unknown>; sort?: string; cursor?: string | null; limit?: number; scenario?: string | null }) => {
  const p = new URLSearchParams();
  if (o.where && Object.keys(o.where).length) p.set("where", JSON.stringify(o.where));
  if (o.sort) p.set("sort", o.sort);
  if (o.cursor) p.set("cursor", o.cursor);
  if (o.limit) p.set("limit", String(o.limit));
  if (o.scenario) p.set("scenario", o.scenario);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
};
export const queryObjects = (type: string, o: { where?: Record<string, unknown>; sort?: string; cursor?: string | null; limit?: number; scenario?: string | null }) =>
  api<{ rows: ObjectRow[]; nextCursor: string | null }>(`/ontology/objects/${enc(type)}${objectQuery(o)}`);
export const objectsCsvPath = (type: string, o: { where?: Record<string, unknown>; sort?: string; scenario?: string | null }) => `/ontology/objects/${enc(type)}/export.csv${objectQuery(o)}`;
export const getObject = (type: string, oid: string, scenario?: string | null) => api<ObjectRow>(`/ontology/objects/${enc(type)}/${enc(oid)}${scenario ? `?scenario=${enc(scenario)}` : ""}`);
export const createObject = (type: string, value: Record<string, unknown>, scenario?: string | null) =>
  post<{ object: ObjectRow; warnings: { message: string; params?: Record<string, string | number> }[] }>(`/ontology/objects/${enc(type)}`, { value, ...(scenario ? { scenario } : {}) });
export const patchObject = (type: string, oid: string, value: Record<string, unknown>, expectedVersion?: number, scenario?: string | null) =>
  patch<{ object: ObjectRow; warnings: { message: string; params?: Record<string, string | number> }[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}`, { value, ...(expectedVersion ? { expectedVersion } : {}), ...(scenario ? { scenario } : {}) });
export const deleteObject = (type: string, oid: string) => del(`/ontology/objects/${enc(type)}/${enc(oid)}`);
export const objectVersions = (type: string, oid: string) => api<{ versions: { version: number; diff: unknown; by: string; at: number }[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/versions`);
export const objectRelated = (type: string, oid: string) => api<{ groups: RelatedGroup[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/related`, { timeoutMs: 70_000 });
export const objectViolations = (type: string, oid: string) => api<{ violations: ObjectViolation[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/violations`);
export const createLink = (link: string, fromId: string, toId: string) => post<{ id: string }>("/ontology/links", { link, fromId, toId });
export const deleteLink = (id: string) => del(`/ontology/links/${enc(id)}`);
export const loadViolations = (ref: string) => api<{ constraints: ConstraintViolations[] }>(`/ontology/${enc(ref)}/violations`);
