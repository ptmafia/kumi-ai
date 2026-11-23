/**
 * 站内触达接口的前端封装（契约 shared/onsite/api.ts、shared/onsite/creative.ts 文件头；服务端 server/onsite/*）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, post, put } from "@/api";
import type { OnsiteTargetingInput, OnsiteUpdateInput, OnsiteView } from "../../../shared/onsite/api.ts";
import type { OnsitePlan } from "../../../shared/onsite/publish.ts";
import type { OnsiteBackdrop, OnsiteBackdropView, OnsiteBasis, OnsiteCheck, OnsiteCreativeView } from "../../../shared/onsite/creative.ts";

const enc = encodeURIComponent;

export const getOnsiteCreative = (id: string) => api<OnsiteCreativeView>(`/onsite-messages/${enc(id)}/creative`);
export const saveOnsiteCreative = (id: string, body: { baseRev: number; source: string; envelope: unknown; backdrop?: OnsiteBackdrop | null }) => put<{ rev: number; source?: string }>(`/onsite-messages/${enc(id)}/creative`, body);
export const checkOnsiteCreative = (id: string) => api<OnsiteCheck>(`/onsite-messages/${enc(id)}/creative/check`);
export type OnsiteEnvelopeView = { engageType: "POPUP"; popupType: "popup"; layouts: { pc: OnsiteLayout; mobile: OnsiteLayout } | null; bytes: number; check: OnsiteCheck };
export type OnsiteLayout = { popupId: string; widgets: { widgetNodes: { html: string; css: string; commonStyle: string } }[] };
export const onsiteEnvelope = (id: string) => api<OnsiteEnvelopeView>(`/onsite-messages/${enc(id)}/creative/envelope`);
export const onsiteBackdrop = (id: string) => api<OnsiteBackdropView>(`/onsite-messages/${enc(id)}/backdrop`);
export const generateOnsiteDraft = (id: string, body: { baseRev: number; brief?: string }) => post<{ rev: number; basis: OnsiteBasis }>(`/onsite-messages/${enc(id)}/generate`, body);

/** 这条站内触达（人群、规则、状态；契约 shared/onsite/api.ts） */
export const getOnsite = (id: string) => api<OnsiteView>(`/onsite-messages/${enc(id)}`);
/** 改人群 / 规则（草稿 / 已停止；Task 28）：弹窗设置里选位置 = 改 rules.placement */
export const setOnsiteTargeting = (id: string, body: OnsiteTargetingInput) => put<unknown>(`/onsite-messages/${enc(id)}/targeting`, body);

// ── 发布、更新投放、停止（Task 29；契约 shared/onsite/publish.ts、shared/onsite/api.ts 文件头）────────────────

/** 发布确认卡（一条或企划里批量的 N 条） */
export const onsitePublishPlan = (ids: string[]) => post<OnsitePlan>(`/onsite-messages/publish-plan`, { ids });
/** 带卡上的指纹开始发布（卡变了 409 onsite_plan_changed，details.plan 是新卡） */
export const startOnsitePublish = (ids: string[], fingerprint: string) => post<{ items: OnsiteView[] }>(`/onsite-messages/publish`, { ids, fingerprint });
/** 更新投放确认卡（提议的人群 / 规则；resync = 用 Kumi 的设置盖回在 Ptengine 里被改过的） */
export const onsiteUpdatePlan = (id: string, body: OnsiteUpdateInput) => post<OnsitePlan>(`/onsite-messages/${enc(id)}/update-plan`, body);
export const startOnsiteUpdate = (id: string, body: OnsiteUpdateInput & { fingerprint: string }) => post<OnsiteView>(`/onsite-messages/${enc(id)}/update`, body);
export const onsiteStopPlan = (id: string) => api<OnsitePlan>(`/onsite-messages/${enc(id)}/stop-plan`);
export const startOnsiteStop = (id: string, fingerprint: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/stop`, { fingerprint });
/** 停在某一步：重试（从这一步接着做）/ 放弃 */
export const retryOnsiteJob = (id: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/job/retry`, {});
export const discardOnsiteJob = (id: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/job/discard`, {});
/** 立即同步状态与「在 Ptengine 里被改过」；以 Ptengine 为准更新 Kumi */
export const syncOnsite = (id: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/sync`, {});
export const adoptOnsiteDrift = (id: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/drift/adopt`, {});
