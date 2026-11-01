/**
 * 本体接口（/api/ontology，server/ontology/routes.ts）。ref 是本体资产 id 或别名 core。
 */
import { api, del, patch, post, put } from "@/api";
import { askKumi, openKumiBuild } from "@/features/home/openKumi";
import type { BuildTarget } from "@/features/home/kumiBuild";
import { locale, t } from "@/lib/i18n";
import { coreDisplayName } from "../../../shared/ontology/core-titles.ts";
import type { ApiError } from "@/lib/apiClient";
import type { OntologyDef, OntologySettings } from "../../../shared/ontology/types.ts";
import type { ChangeOp } from "../../../shared/ontology/types.ts";
import type { CompareView } from "../../../shared/ontology/compare.ts";
import type { RuleRunView, RulesOverview } from "../../../shared/ontology/rules.ts";
import type { ConstraintViolations, LiveResult, MetricResult, ObjectRow, ObjectViolation, OntologyDetail, OntologyOverview, PublishCheck, RelatedGroup, VersionEntry } from "./types";

const enc = encodeURIComponent;

/**
 * 公共本体的名字是默认名时按界面语言显示（走查 12 N13：en / ja 界面的页头、总览卡片仍是中文「公共本体」）。
 * 在取数这一层换好，页头、抽屉、确认框、给助手的预填都用换好的名字。
 */
const localCore = <T extends { name: string; data: { layer?: string } }>(d: T): T => (d.data?.layer === "core" ? { ...d, name: coreDisplayName(d.name, locale()) } : d);
export const loadOverview = () =>
  api<OntologyOverview>("/ontology").then((o) => ({
    ...o,
    core: o.core ? { ...o.core, name: coreDisplayName(o.core.name, locale()) } : o.core,
    coreTrashed: o.coreTrashed ? { ...o.coreTrashed, name: coreDisplayName(o.coreTrashed.name, locale()) } : o.coreTrashed,
  }));
export const loadOntology = (ref: string) => api<OntologyDetail>(`/ontology/${enc(ref)}`).then(localCore);
export const loadVersions = (ref: string) => api<VersionEntry[]>(`/ontology/${enc(ref)}/versions`);
export const loadPublishCheck = (ref: string) => api<PublishCheck>(`/ontology/${enc(ref)}/publish-check`);

export const createScenario = (b: { name: string; slug: string; description?: string; uses?: string[] }) => post<OntologyDetail>("/ontology/scenarios", b);
export const patchOntology = (ref: string, b: { name?: string; description?: string; ownerId?: string; settings?: Partial<OntologySettings> }) => patch<OntologyDetail>(`/ontology/${enc(ref)}`, b).then(localCore);
export const deleteOntology = (ref: string) => del(`/ontology/${enc(ref)}`);

export const importDefinition = (ref: string, definition: OntologyDef, expectedDraftHash: string) =>
  post<OntologyDetail & { changes: ChangeOp[] }>(`/ontology/${enc(ref)}/import`, { definition, expectedDraftHash }).then(localCore);
export const publishOntology = (ref: string, expectedDraftHash: string) => post<OntologyDetail & { v: number }>(`/ontology/${enc(ref)}/publish`, { expectedDraftHash }).then(localCore);
export const rollbackOntology = (ref: string, v: number) => post<OntologyDetail & { v: number }>(`/ontology/${enc(ref)}/rollback`, { v }).then(localCore);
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

// ── 界面 B（计划 M1-10）：试算、实时查询、对象、关系、违反 ──

export type TryInput = { ontology?: string; period: string | { from: string; to: string }; groupBy?: string[]; grain?: string; filters?: Record<string, unknown>; compare?: "previous_period" | "counterpart"; draft?: boolean };
export const tryMetric = (name: string, b: TryInput) => post<MetricResult>(`/ontology/metrics/${enc(name)}/try`, b, { timeoutMs: 70_000 });

export const liveQuery = (type: string, o: { where?: Record<string, unknown>; from?: string; to?: string; q?: string; limit?: number; segment?: string } = {}) => {
  const p = new URLSearchParams();
  if (o.segment) p.set("segment", o.segment);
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

const objectQuery = (o: { where?: Record<string, unknown>; sort?: string; cursor?: string | null; limit?: number; scenario?: string | null; segment?: string }) => {
  const p = new URLSearchParams();
  if (o.segment) p.set("segment", o.segment);
  if (o.where && Object.keys(o.where).length) p.set("where", JSON.stringify(o.where));
  if (o.sort) p.set("sort", o.sort);
  if (o.cursor) p.set("cursor", o.cursor);
  if (o.limit) p.set("limit", String(o.limit));
  if (o.scenario) p.set("scenario", o.scenario);
  const qs = p.toString();
  return qs ? `?${qs}` : "";
};
export const queryObjects = (type: string, o: { where?: Record<string, unknown>; sort?: string; cursor?: string | null; limit?: number; scenario?: string | null; segment?: string }) =>
  api<{ rows: ObjectRow[]; nextCursor: string | null }>(`/ontology/objects/${enc(type)}${objectQuery(o)}`);
export const objectsCsvPath = (type: string, o: { where?: Record<string, unknown>; sort?: string; scenario?: string | null; segment?: string }) => `/ontology/objects/${enc(type)}/export.csv${objectQuery(o)}`;
export const getObject = (type: string, oid: string, scenario?: string | null) => api<ObjectRow>(`/ontology/objects/${enc(type)}/${enc(oid)}${scenario ? `?scenario=${enc(scenario)}` : ""}`);
export const createObject = (type: string, value: Record<string, unknown>, scenario?: string | null) =>
  post<{ object: ObjectRow; warnings: { message: string; params?: Record<string, string | number> }[] }>(`/ontology/objects/${enc(type)}`, { value, ...(scenario ? { scenario } : {}) });
export const patchObject = (type: string, oid: string, value: Record<string, unknown>, expectedVersion?: number, scenario?: string | null) =>
  patch<{ object: ObjectRow; warnings: { message: string; params?: Record<string, string | number> }[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}`, { value, ...(expectedVersion ? { expectedVersion } : {}), ...(scenario ? { scenario } : {}) });
export const deleteObject = (type: string, oid: string) => del(`/ontology/objects/${enc(type)}/${enc(oid)}`);
/**
 * 分群现在命中几个（P1 N1；按查看的人缓存 5 分钟）。ontology 是本体 id 或 core。
 * draft 给了 { on, where, window? }：按还没保存的条件试算（确认卡上改了门槛、期间时当场重算）
 */
export const segmentCount = (ontology: string, name: string, draft?: { on: string; where: string; window?: string; title?: string }) =>
  post<{ segment: { name: string; title: string; v: number }; count: number; truncated: boolean; sample: { oid: string; title: string }[] }>(`/ontology/${enc(ontology)}/segments/${enc(name)}/count`, draft ?? {}, { timeoutMs: 70_000 });
/** 改负责人（P1 N2）：userId = null 去掉手动指定，回到按规则 / 跟着所属对象算 */
export const setObjectOwner = (type: string, oid: string, userId: string | null) =>
  put<{ userId: string | null; via: "manual" | "property" | "from" | "rule" | null; name: string | null; left: boolean }>(`/ontology/objects/${enc(oid)}/owner`, { type, userId }, { timeoutMs: 70_000 });
export const objectVersions = (type: string, oid: string) => api<{ versions: { version: number; diff: unknown; by: string; at: number }[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/versions`);
export const objectRelated = (type: string, oid: string) => api<{ groups: RelatedGroup[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/related`, { timeoutMs: 70_000 });
export const objectViolations = (type: string, oid: string) => api<{ violations: ObjectViolation[] }>(`/ontology/objects/${enc(type)}/${enc(oid)}/violations`);
export const createLink = (link: string, fromId: string, toId: string) => post<{ id: string }>("/ontology/links", { link, fromId, toId });
export const deleteLink = (id: string) => del(`/ontology/links/${enc(id)}`);
export const loadViolations = (ref: string) => api<{ constraints: ConstraintViolations[] }>(`/ontology/${enc(ref)}/violations`);

// ── 交给 Kumi 搭建（单一主助手批 2 S2-5：入口按钮打开 Kumi 的搭建模式，见 src/features/home/openKumi.ts） ──

/** 「让 Kumi 完善」的预填：「接着完善公共本体：」「接着完善场景「{name}」：」——不带 core、资产 id 这类内部标识（走查 8），Kumi 按名字找场景 */
export const ontologyRefinePrompt = (name: string, id: string) => (id === "core" ? t("接着完善公共本体：") : t("接着完善场景「{name}」：", { name }));

/** 已经建好、还是空的场景：交给 Kumi 搭建它（没有合适的模板就从零搭建） */
export const scenarioBuildPrompt = (name: string) => t("场景「{name}」还是空的，带我把它搭起来：有合适的模板就用模板，没有就从零搭建", { name });

/** 搭建目标：这套本体（公共本体是 core） */
export const ontologyTarget = (d: { id: string; name: string; data: { layer: "core" | "scenario" } }): BuildTarget =>
  d.data.layer === "core" ? { id: "core", name: d.name, layer: "core" } : { id: d.id, name: d.name, layer: "scenario" };

/** 交给 Kumi 搭建本体（缺平台数据、缺上传的数据都在这个对话里接，不用再跳页面） */
export const buildOntology = (prefill?: string, target?: BuildTarget) => openKumiBuild("ontology", { ...(prefill ? { prefill } : {}), ...(target ? { target } : {}) });

// ── 变更前后（P1 E2，server/ontology/compare.ts） ──
/** 当前的比较（评审卡、发布对话框） */
export const loadCompare = (ref: string) => api<CompareView>(`/ontology/${enc(ref)}/compare`);
/** 现在开始比较（发布对话框发现结果过期时） */
export const startCompare = (ref: string) => post<CompareView>(`/ontology/${enc(ref)}/compare`, {});

// ── 自动规则（P1 N7，server/ontology/rule-routes.ts）：抽屉、开关、静默、改数字、关注 / 不再提醒我、删除、复制、接管、续期、运行记录 ──
// 建规则只从对话来（create_rule 确认卡），这里没有「新建」。
export const loadRules = (ref: string) => api<RulesOverview>(`/ontology/${enc(ref)}/rules`);
export const loadRuleRuns = (ruleId: string) => api<{ runs: RuleRunView[] }>(`/ontology/rules/${enc(ruleId)}/runs`);
export type RulePatch = { status?: "active" | "paused"; snooze?: { days: number; self?: boolean }; numbers?: Record<string, number | string>; follow?: boolean; mute?: boolean };
export const patchRule = (ruleId: string, b: RulePatch) => patch<{ id: string; status: string; snoozedUntil: number | null }>(`/ontology/rules/${enc(ruleId)}`, b);
export const deleteRule = (ruleId: string) => del(`/ontology/rules/${enc(ruleId)}`);
export const ruleCommand = (ruleId: string, cmd: "copy" | "takeover" | "renew" | "start-auto", body: Record<string, unknown> = {}) => post<{ id: string; status: string }>(`/ontology/rules/${enc(ruleId)}/${cmd}`, body);
/** 「在会话里修改」：打开 Kumi（rulesOverview 的 editAgent），输入框预填「修改自动规则『…』：」（不是搭建，日常对话里就能改） */
export const ruleEditPrompt = (title: string) => t("修改自动规则「{title}」：", { title });
export const openRuleEditor = (title: string) => askKumi(ruleEditPrompt(title));

/** 按需同步（S）：同步到 Kumi 的数据 */
export type SyncList = { syncs: import("../../../shared/ontology/sync.ts").SyncView[]; canManage: boolean };
export const loadSyncs = () => api<SyncList>(`/ontology/sync`);
export const syncCommand = (type: string, cmd: "pause" | "resume" | "refresh" | "stop" | "takeover") => post<SyncList>(`/ontology/sync/${enc(type)}/${cmd}`, {});
