/**
 * 站内触达数据页签、结论、AI 解读的前端封装（计划 2026-11-22-ptengine-native Task 31；契约 shared/onsite/report.ts 文件头；服务端 server/onsite/{report,learning,insights}.ts）。
 * 与 Task 30 的 api.ts 分开放（数据页签 OnsiteDataTab 自己用）；错误照 api() 的约定抛出 { status, code, message, details }。
 */
import { api, del, post } from "@/api";
import type { OnsiteView } from "../../../shared/onsite/api.ts";
import type { OnsiteInsightsView, OnsiteLearningView, OnsitePeriod, OnsiteReport } from "../../../shared/onsite/report.ts";

const enc = encodeURIComponent;

export const getOnsiteReport = (id: string, period: OnsitePeriod, refresh = false) => api<OnsiteReport>(`/onsite-messages/${enc(id)}/report?period=${period}${refresh ? "&refresh=1" : ""}`);
export const recordOnsiteLearning = (id: string, note: string | null) => post<OnsiteLearningView>(`/onsite-messages/${enc(id)}/learnings`, { note });
export const deleteOnsiteLearning = (id: string, lid: string) => del(`/onsite-messages/${enc(id)}/learnings/${enc(lid)}`);
export const getOnsiteInsights = (id: string) => api<OnsiteInsightsView | null>(`/onsite-messages/${enc(id)}/insights`);
export const generateOnsiteInsights = (id: string) => post<OnsiteInsightsView>(`/onsite-messages/${enc(id)}/insights`, {});
export const adoptOnsiteInsight = (id: string, key: string, baseRev?: number) => post<{ rev: number | null; label: string; view: OnsiteInsightsView | null }>(`/onsite-messages/${enc(id)}/insights/${enc(key)}/adopt`, baseRev === undefined ? {} : { baseRev });
export const undoOnsiteInsight = (id: string, key: string) => post<{ rev: number | null; view: OnsiteInsightsView | null }>(`/onsite-messages/${enc(id)}/insights/${enc(key)}/undo`, {});
/** 停止并（勾了时）记一条结论：fingerprint 按勾选算（stopFingerprint）；learning = recorded / no_data（没有曝光）/ small_sample（曝光不到 100 人）/ unavailable（数没取到）/ off（没勾） */
export const stopOnsiteWithConclusion = (id: string, fingerprint: string, conclusion: boolean, note: string | null) =>
  post<OnsiteView & { learning?: "recorded" | "no_data" | "small_sample" | "unavailable" | "off" }>(`/onsite-messages/${enc(id)}/stop`, { fingerprint, conclusion, note });
