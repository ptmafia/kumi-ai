/**
 * 各模块列表页的数据（GET 列表接口 → ModuleListPage 的行）。表单：GET /api/forms（server/forms/service.ts listForms）。
 * 落地页的行在落地页模块里（src/features/landing-pages/model.ts landingRow，GET /api/landing-pages）。
 */
import { api } from "@/api";
import type { Tone } from "@/components/StatusPill";
import { t } from "@/lib/i18n";
import type { FormStatus, FormSummary } from "../../../shared/forms/api.ts";
import type { ModuleListRow } from "./ModuleListPage";

export const FORM_STATUS: Record<FormStatus, { label: () => string; tone: Tone }> = {
  draft: { label: () => t("form-status::草稿"), tone: "neutral" },
  collecting: { label: () => t("form-status::收集中"), tone: "ok" },
  paused: { label: () => t("form-status::已暂停"), tone: "warn" },
  closed: { label: () => t("form-status::已结束"), tone: "neutral" },
};

/** 表单列表的一行：名字下面写题数与答卷数 */
export function formRow(f: FormSummary): ModuleListRow {
  const s = FORM_STATUS[f.status] ?? FORM_STATUS.draft;
  return {
    id: f.id,
    name: f.name,
    status: { label: s.label(), tone: s.tone },
    detail: t("{q} 题 · {n} 份答卷", { q: f.questionCount, n: f.responses }),
    updatedAt: f.updatedAt,
    ownerName: f.ownerName,
  };
}

export const loadFormRows = async (): Promise<ModuleListRow[]> => (await api<{ forms: FormSummary[] }>("/forms")).forms.map(formRow);
