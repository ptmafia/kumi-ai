/**
 * 站内触达接口的前端封装（契约 shared/onsite/api.ts、shared/onsite/creative.ts 文件头；服务端 server/onsite/*）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, post, put } from "@/api";
import type { OnsiteTargetingInput, OnsiteView } from "../../../shared/onsite/api.ts";
import type { OnsiteBackdrop, OnsiteBackdropView, OnsiteBasis, OnsiteCheck, OnsiteCreativeView } from "../../../shared/onsite/creative.ts";

const enc = encodeURIComponent;

export const getOnsiteCreative = (id: string) => api<OnsiteCreativeView>(`/onsite-messages/${enc(id)}/creative`);
export const saveOnsiteCreative = (id: string, body: { baseRev: number; source: string; envelope: unknown; backdrop?: OnsiteBackdrop | null }) => put<{ rev: number; source?: string }>(`/onsite-messages/${enc(id)}/creative`, body);
export const checkOnsiteCreative = (id: string) => api<OnsiteCheck>(`/onsite-messages/${enc(id)}/creative/check`);
export type OnsiteEnvelopeView = { engageType: "POPUP" | "STICKY_BAR"; popupType: "popup" | "stickybar"; layouts: { pc: OnsiteLayout; mobile: OnsiteLayout } | null; bytes: number; check: OnsiteCheck };
export type OnsiteLayout = { popupId: string; widgets: { widgetNodes: { html: string; css: string; commonStyle: string } }[] };
export const onsiteEnvelope = (id: string) => api<OnsiteEnvelopeView>(`/onsite-messages/${enc(id)}/creative/envelope`);
export const onsiteBackdrop = (id: string) => api<OnsiteBackdropView>(`/onsite-messages/${enc(id)}/backdrop`);
export const generateOnsiteDraft = (id: string, body: { baseRev: number; brief?: string }) => post<{ rev: number; basis: OnsiteBasis }>(`/onsite-messages/${enc(id)}/generate`, body);

/** 这条站内触达（人群、规则、状态；契约 shared/onsite/api.ts） */
export const getOnsite = (id: string) => api<OnsiteView>(`/onsite-messages/${enc(id)}`);
/** 改人群 / 规则（草稿 / 已停止；Task 28）：弹窗设置里选位置 = 改 rules.placement */
export const setOnsiteTargeting = (id: string, body: OnsiteTargetingInput) => put<unknown>(`/onsite-messages/${enc(id)}/targeting`, body);
