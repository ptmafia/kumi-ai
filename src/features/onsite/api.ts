/**
 * 站内触达接口的前端封装（契约 shared/onsite/api.ts、shared/onsite/creative.ts 文件头；服务端 server/onsite/*）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, post, put } from "@/api";
import type { OnsiteStats } from "../../../shared/onsite/report.ts";
import type { OnsiteAbKeep, OnsiteAbReport } from "../../../shared/onsite/ab.ts";
import type {
  OnsiteAudienceList,
  OnsiteInterpretation,
  OnsiteListResult,
  OnsitePersonaBatchInput,
  OnsitePersonaOptions,
  OnsitePersonaSuggestions,
  OnsitePrereq,
  OnsiteProfileFor,
  OnsiteProfilesResult,
  OnsiteSiteCheckResult,
  OnsiteSitePrecheck,
  OnsiteTargetingInput,
  OnsiteTargetingResult,
  OnsiteUpdateInput,
  OnsiteView,
} from "../../../shared/onsite/api.ts";
import type { CreateOnsiteInput, OnsiteSegmentRef } from "../../../shared/onsite/schema.ts";
import type { OnsitePlan } from "../../../shared/onsite/publish.ts";
import type { OnsiteBackdrop, OnsiteBackdropView, OnsiteBasis, OnsiteCheck, OnsiteCreativeView } from "../../../shared/onsite/creative.ts";

const enc = encodeURIComponent;

export const getOnsiteCreative = (id: string) => api<OnsiteCreativeView>(`/onsite-messages/${enc(id)}/creative`);
/** variant "b"：A/B「两版创意」的版本 B（Task 32；还没有时这一笔建出来） */
export const saveOnsiteCreative = (id: string, body: { baseRev: number; source: string; envelope: unknown; backdrop?: OnsiteBackdrop | null; variant?: "b" }) => put<{ rev: number; source?: string }>(`/onsite-messages/${enc(id)}/creative`, body);
export const checkOnsiteCreative = (id: string, variant?: "b") => api<OnsiteCheck>(`/onsite-messages/${enc(id)}/creative/check${variant === "b" ? "?variant=b" : ""}`);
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

// ── 可选 A/B（Task 32；契约 shared/onsite/ab.ts）──────────────────

/** 进行中面板（数据页签顶上） */
export const getOnsiteAbReport = (id: string, refresh = false) => api<OnsiteAbReport>(`/onsite-messages/${enc(id)}/ab-report${refresh ? "?refresh=1" : ""}`);
/** 结束 A/B 的确认卡（留下 control / b）与带指纹开始 */
export const onsiteAbEndPlan = (id: string, keep: OnsiteAbKeep) => api<OnsitePlan>(`/onsite-messages/${enc(id)}/ab-end-plan?keep=${keep}`);
export const startOnsiteAbEnd = (id: string, keep: OnsiteAbKeep, fingerprint: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/ab-end`, { keep, fingerprint });

// ── 资产库列表、新建对话框、各处入口、投放页签（Task 30；契约 shared/onsite/api.ts「资产库列表…」一节）──────────────────

export type OnsiteListQuery = { profileId?: string; status?: string; pageId?: string; segment?: string };
const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1]));
  return p.size ? `?${p}` : "";
};
export const listOnsite = (q: OnsiteListQuery = {}) => api<OnsiteListResult>(`/onsite-messages${qs(q)}`);
export const onsiteProfiles = () => api<OnsiteProfilesResult>(`/onsite-messages/profiles`);
/** 资产库「近 7 天」三项（契约 shared/onsite/report.ts OnsiteStats，与数据页签「近 7 天」同一口径）：还没同步过时曝光 / 点击率为 null */
export const onsiteStats = (ids: string[]) => api<{ items: OnsiteStats[] }>(`/onsite-messages/stats?ids=${enc(ids.join(","))}`);
export const onsitePersonaOptions = (q = "") => api<OnsitePersonaOptions>(`/onsite-messages/personas${qs({ q: q.trim() || undefined })}`);
export const interpretOnsiteBrief = (body: { brief: string; profileId?: string }) => post<OnsiteInterpretation>(`/onsite-messages/interpret`, body, { timeoutMs: 60_000 });
export const precheckOnsiteSite = (body: { url: string; profileId?: string }) => post<OnsiteSitePrecheck>(`/onsite-messages/site-check`, body);
export const duplicateOnsite = (id: string) => post<OnsiteView>(`/onsite-messages/${enc(id)}/duplicate`, {});
export const createOnsite = (body: CreateOnsiteInput) => post<OnsiteView>(`/onsite-messages`, body);
export const createOnsiteForPersonas = (body: OnsitePersonaBatchInput) => post<{ items: OnsiteView[] }>(`/onsite-messages/personas`, body);
export const onsiteProfileFor = (target: { pageId: string } | { url: string }) => api<OnsiteProfileFor>(`/onsite-messages/profile-for${qs("pageId" in target ? { pageId: target.pageId } : { url: target.url })}`);
/** 生成草稿（可取消：signal 断开后服务端可能仍写完，界面按创意修订号判断） */
export const generateOnsiteDraftAbortable = (id: string, body: { baseRev: number; brief?: string }, signal: AbortSignal) => post<{ rev: number; basis: OnsiteBasis }>(`/onsite-messages/${enc(id)}/generate`, body, { signal, timeoutMs: 120_000 });
export const onsitePrereq = (id: string) => api<OnsitePrereq>(`/onsite-messages/${enc(id)}/prereq`);
export const recheckOnsitePrereq = (id: string) => post<OnsitePrereq>(`/onsite-messages/${enc(id)}/prereq/recheck`, {});
export const onsiteAudiences = (profileId: string) => api<OnsiteAudienceList>(`/onsite-messages/audiences?profileId=${enc(profileId)}`);
export const onsitePersonaSuggestions = (body: { planId: string; persona: string; profileId: string }) => post<OnsitePersonaSuggestions>(`/onsite-messages/persona-suggestions`, body, { timeoutMs: 90_000 });
export const linkOnsitePersona = (body: { planId: string; persona: string; segment: OnsiteSegmentRef | null; onsiteId?: string }) => post<{ planRev: number; changed: boolean; view?: OnsiteView }>(`/onsite-messages/persona-link`, body);
export const setOnsiteTargetingResult = (id: string, body: OnsiteTargetingInput) => put<OnsiteTargetingResult>(`/onsite-messages/${enc(id)}/targeting`, body);
export const checkOnsiteSite = (id: string) => post<OnsiteSiteCheckResult>(`/onsite-messages/${enc(id)}/site-check`, {});
export const markOnsiteInstalled = (id: string, installed: boolean) => post<OnsiteSiteCheckResult>(`/onsite-messages/${enc(id)}/site-check/manual`, { installed });
