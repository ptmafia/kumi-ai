/**
 * 本体界面用到的接口形状（与 server/ontology/defs.ts、publish.ts 的返回一致）。定义本身的类型在 shared/ontology/types.ts。
 */
import type { AssetPermission } from "../../../shared/types";
import type { Issue } from "../../../shared/ontology/issues.ts";
import type { ChangeClass, ChangeOp, Layer, OntologyAssetData } from "../../../shared/ontology/types.ts";

export type OntologySummary = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  layer: Layer;
  slug: string;
  v: number;
  dirty: boolean;
  types: number;
  metrics: number;
  actions: number;
  /** 场景：引用的核心类型数 */
  uses: number;
  /** 绑定了它的 Agent 数 */
  agents: number;
  publishedAt: number | null;
  updatedAt: number;
  permission: AssetPermission;
};

/** GET /ontology */
export type OntologyOverview = {
  core: OntologySummary | null;
  /** 核心在回收站里（总览不会自动另建） */
  coreTrashed: { id: string; name: string; deletedAt: number } | null;
  scenarios: OntologySummary[];
};

/** GET /ontology/:id */
export type OntologyDetail = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  updatedAt: number;
  permission: AssetPermission;
  data: OntologyAssetData;
  canEdit: boolean;
  canPublish: boolean;
  counts: { types: number; links: number; constraints: number; metrics: number; actions: number; objects: number };
  boundAgents: { id: string; name: string }[];
  /** 场景：引用的共享核心（总是用它最新的已发布版本） */
  core: { id: string; v: number } | null;
};

export type ClassifiedChange = ChangeOp & { class: ChangeClass };

export type PublishPlan = {
  changes: ClassifiedChange[];
  metricVersions: Record<string, { from: number | null; to: number }>;
  availability: Record<string, { live: boolean; reason?: string }>;
  affectedScenarios: { id: string; name: string; issues: Issue[] }[];
  affectedAgents: { id: string; name: string }[];
  needsOwner: boolean;
};

/** GET /ontology/:id/publish-check */
export type PublishCheck = { ok: boolean; problems: Issue[]; warnings: Issue[]; v: number; draftHash: string; plan: PublishPlan };

export type VersionEntry = {
  v: number;
  kind: "publish" | "auto_apply" | "rollback";
  definitionHash: string;
  publishedBy: string;
  publishedAt: number;
  changes: number;
  metricVersions: Record<string, number>;
};

export type Person = { id: string; name: string; email: string; role: string };
