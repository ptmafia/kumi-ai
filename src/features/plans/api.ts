/**
 * 企划的接口（服务端 server/plans/api.ts，契约见 docs/API.md「/plans」）：界面只用这些。
 * 一次性 AI 能力是后台任务（POST 202 → 轮询 GET），离开再回来按 GET /plans/:id/ai 接上（usePlanAi.ts）。
 */
import { api, del, post, put } from "@/api";
import type { PlanAct, PlanDraft, PlanSectionMetrics } from "../../../shared/plans/schema.ts";
import type { CandidateItem } from "../../../shared/plans/ops.ts";
import type { PlanGap } from "../../../shared/plans/completeness.ts";
import type { SourceComposition, SourceExplanation, SourceLevel } from "../../../shared/plans/sources.ts";

export type PlanSummary = { id: string; name: string; stage: string; updatedAt: number; ownerId: string; ownerName: string; parentId: string | null; broken?: boolean };

export type CandidateView = {
  act: PlanAct;
  hash: string;
  label: string;
  trigger: string;
  prompt: string | null;
  createdAt: number;
  createdBy: string;
  stale: boolean;
  items: CandidateItem[];
  gaps: PlanGap[];
  content: unknown;
};

/** GET /plans/:id */
export type PlanRecord = {
  id: string;
  name: string;
  draft: PlanDraft;
  draftRev: number;
  stage: string;
  leave: { messaging: boolean; outline: boolean; wireframe: boolean };
  gaps: Record<PlanAct, PlanGap[]>;
  candidates: Partial<Record<PlanAct, CandidateView>>;
  outdated: { outline: boolean; wireframe: boolean };
  skills: { lpType: string | null; taste: string };
  missingRefs: string[];
  /** 团队自建的方法现在叫什么（预设的名字按 methodologies() 显示） */
  teamMethod: { title: string; missing?: boolean } | null;
  /** 做过的页面（新的在前）：名字、还在不在、企划之后变了没有 */
  handoffPages: { pageId: string; name: string; missing: boolean; changed: boolean; canEdit: boolean; at: number; act: PlanAct }[];
  permission: string;
  updatedAt: number;
};

const enc = encodeURIComponent;

export const listPlans = () => api<{ plans: PlanSummary[] }>("/plans").then((r) => r.plans);
export const getPlan = (id: string) => api<PlanRecord>(`/plans/${enc(id)}`);
export const createPlan = (b: { name?: string; initial?: { intake: unknown }; copyFrom?: string; parentId?: string | null; uploads?: string[] }) => post<PlanRecord>("/plans", b);
export const saveDraft = (id: string, baseRev: number, patch: { intake?: unknown; messaging?: unknown; outline?: unknown; wireframe?: unknown }) =>
  put<{ rev: number; draft: PlanDraft }>(`/plans/${enc(id)}/draft`, { baseRev, ...patch });
export const adoptCandidate = (id: string, act: PlanAct, hash: string, items?: string[]) => post<{ rev: number; draft: PlanDraft; adopted: string[] }>(`/plans/${enc(id)}/candidates/${act}/adopt`, { hash, ...(items ? { items } : {}) });
export const discardCandidate = (id: string, act: PlanAct, hash: string) => del(`/plans/${enc(id)}/candidates/${act}?hash=${enc(hash)}`);
export type PlanRevision = { rev: number; label: string; source: string; createdAt: number; restoredFrom: number | null };
export const listRevisions = (id: string) => api<{ revisions: PlanRevision[] }>(`/plans/${enc(id)}/revisions`).then((r) => r.revisions);
/** chain：⌘Z / ⌘⇧Z 发起的撤回 / 重做（进撤回链）；修订记录里的回退不带 */
export const restoreRevision = (id: string, rev: number, baseRev: number, chain = false) => post<{ rev: number; draft: PlanDraft }>(`/plans/${enc(id)}/revisions/${rev}/restore`, { baseRev, ...(chain ? { chain: true } : {}) });
export const saveToOntology = (id: string, b: { kind: "persona"; name: string } | { kind: "card"; facet: "competitor" | "channel" | "goal" | "data" } | { kind: "section_metrics" }) =>
  post<{ type: string; inserted: string[]; updated: string[] }>(`/plans/${enc(id)}/save-context`, b);
/** 构成的上线数据（做成的页面上线、区块数据接上后每个企划段落的曝光率与平均停留；没有时 null） */
export const planSectionMetrics = (id: string) => api<{ metrics: PlanSectionMetrics | null }>(`/plans/${enc(id)}/section-metrics`).then((r) => r.metrics);
/** 线框编译：导出用的单文件 + 画布逐块渲染用的样式（草稿与线框提案合起来编译）+ 画布附加样式 */
export const wireframeRender = (id: string) => api<{ html: string; css: string; canvasCss: string; bodyClass: string }>(`/plans/${enc(id)}/wireframe-html?compiled=1`);
export const outdatedOf = (id: string) => api<{ outline: boolean; wireframe: boolean }>(`/plans/${enc(id)}/outdated`);
export const methodologies = () => api<{ presets: { id: string; slug: string; name: string }[] }>("/plans/methodologies").then((r) => r.presets);
/** 按名字跨类型找本体对象（新建页的槽位） */
export type SourceHit = { oid: string; type: string; typeTitle: string; title: string; mode: "live" | "stored"; detail?: Record<string, unknown> };
export const searchSources = (q: string, signal?: AbortSignal) => api<{ objects: SourceHit[] }>(`/plans/sources?q=${enc(q)}`, signal ? { signal } : {}).then((r) => r.objects);
/** 最近修改的背景记录（全部背景类型） */
export const recentContextRecords = () => api<{ objects: SourceHit[] }>(`/plans/sources?recent=1`).then((r) => r.objects);

// ── 一次性 AI 能力 ──

export type RefineTarget = { kind: "persona"; name: string } | { kind: "card"; facet: "product" | "competitor" | "channel" | "data" | "goal" | "benefit" } | { kind: "axes" } | { kind: "zeitgeist" } | { kind: "section"; name: string };
export type PlanAiResult =
  | { op: "copies"; added: string[]; gaps: PlanGap[] }
  | { op: "classify"; tagged: number }
  | { op: "refine"; target: RefineTarget; original: unknown; variants: unknown[] }
  | { op: "explain"; reason: string; claims: SourceExplanation["claims"]; composition: SourceComposition; level: SourceLevel; refs: Record<string, { kind: string; id?: string; title: string }> }
  | { op: "rewrite"; path: string; original: string; text: string; pageRead?: boolean }
  | { op: "sim"; persona: string | null; stance: "default" | "strict"; answer: string };
export type PlanAiOp = PlanAiResult["op"];
export type PlanAiTask = { id: string; op: PlanAiOp; status: "running" | "done" | "failed"; startedAt: number; finishedAt?: number; result?: PlanAiResult; error?: string; code?: string; applied?: boolean };

export const startAi = (id: string, op: PlanAiOp, body: unknown) => post<PlanAiTask>(`/plans/${enc(id)}/ai/${op}`, body ?? {});
export const aiState = (id: string, taskId: string) => api<PlanAiTask>(`/plans/${enc(id)}/ai/${enc(taskId)}`);
export const aiTasks = (id: string) => api<{ tasks: { task: PlanAiTask; input: Record<string, unknown> }[] }>(`/plans/${enc(id)}/ai`).then((r) => r.tasks);
export const applyAi = (id: string, taskId: string, variant = 0) => post<{ rev: number; draft: PlanDraft }>(`/plans/${enc(id)}/ai/${enc(taskId)}/apply`, { variant });
