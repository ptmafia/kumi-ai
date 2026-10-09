import { t } from "@/lib/i18n";
import type { SessionPageKind } from "@/app/routes";

/** 全部会话页的类型筛选：默认 conversation（真实会话）；调试、应用发起、外部调用各一项。评估会话从评估页进入，不在这里 */
export type SessionKindFilter = "conversation" | SessionPageKind;
export const SESSION_KIND_FILTERS: SessionKindFilter[] = ["conversation", "debug", "app", "api"];

export const sessionKindLabel = (k: SessionKindFilter): string =>
  ({ conversation: t("sessions::会话"), debug: t("session::试用"), app: t("sessions::应用发起"), api: t("sessions::外部系统") })[k];

/** 一页会话的请求（GET /sessions，服务端分页、筛选、搜索；见 server/engine/session-list.ts） */
export function sessionListPath(o: { kind?: SessionKindFilter; archived: boolean; agentId?: string; q?: string; cursor?: string | null; limit?: number }): string {
  const p = new URLSearchParams({ kind: o.kind ?? "conversation", archived: o.archived ? "1" : "0", limit: String(o.limit ?? 50) });
  if (o.agentId) p.set("agentId", o.agentId);
  const q = o.q?.trim();
  if (q) p.set("q", q);
  if (o.cursor) p.set("cursor", o.cursor);
  return `/sessions?${p}`;
}
