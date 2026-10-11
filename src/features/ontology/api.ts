/**
 * 本体接口（/api/ontology，server/ontology/routes.ts）。ref 是本体资产 id 或别名 core。
 */
import { toast } from "sonner";
import { api, del, patch, post, workspaceId } from "@/api";
import { go } from "@/app/useRoute";
import { saveDraft as saveInputDraft } from "@/features/conversation/drafts";
import { assistantLanding, refreshAgentList } from "@/features/connections/integrations/assistantEntry";
import { t } from "@/lib/i18n";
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

// ── 本体构建助手（计划 M2-4） ──

/** 「让助手完善」的预填：「接着完善共享核心：」「接着完善场景「{name}」：」——不带 core、资产 id 这类内部标识（走查 8），助手按名字找场景 */
export const ontologyRefinePrompt = (name: string, id: string) => (id === "core" ? t("接着完善共享核心：") : t("接着完善场景「{name}」：", { name }));

/**
 * 没有合适的模板时（M2-11）：打开本体构建助手，预填「从零搭建」。助手第一句话会说明怎么一步步建起来。
 * 新建场景时带上场景名：助手先建场景，再往里长出类型。
 */
export const scratchPrompt = (scenario?: string) => (scenario?.trim() ? t("新建场景「{name}」：我的场景没有合适的模板，带我从零搭建", { name: scenario.trim() }) : t("我的场景没有合适的模板，带我从零搭建本体"));
/** 已经建好、还是空的场景：交给构建助手搭建它（没有合适的模板就从零搭建） */
export const scenarioBuildPrompt = (name: string) => t("场景「{name}」还是空的，带我把它搭起来：有合适的模板就用模板，没有就从零搭建", { name });
export const openScratchAssistant = (refresh: () => Promise<void> | void = () => {}, scenario?: string) => openOntologyAssistant(refresh, scratchPrompt(scenario));

/**
 * 打开本体构建助手（照 openIntegrationAssistant）：POST /ontology/assistant 拿（必要时新建）助手，回首页选中它，
 * 有 prefill 时放进首页输入框；第一条消息发出时才建会话。缺平台数据、缺上传的数据都在这个对话里接，不用再跳页面。
 */
export async function openOntologyAssistant(refresh: () => Promise<void> | void = () => {}, prefill?: string): Promise<void> {
  try {
    const { agentId } = await post<{ agentId: string }>("/ontology/assistant", {});
    const landing = assistantLanding(workspaceId, agentId, prefill);
    if (landing.draft) saveInputDraft(landing.draft.key, landing.draft.text);
    refreshAgentList();
    await Promise.resolve(refresh()).catch(() => {});
    go(landing.route);
  } catch (e) {
    toast.error(t("没能打开本体构建助手：{error}", { error: (e as Error).message }));
  }
}
