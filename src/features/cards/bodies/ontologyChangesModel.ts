/**
 * 本体变更清单卡片（ontology_changes，计划 M2-5）的纯函数：每条的标记（必须评审 / 会自动应用 / 需要所有者同意 / 评审结论）、
 * 依据一行、计数一行、取消勾选（参数 skip）。确认卡、结果卡、评审页、本体页「待处理」共用。
 */
import { CHANGE_FIELD_LABEL, CHANGE_KIND_NOUN, CHANGE_SECTION_TITLE, type ChangeCounts, type ChangeEvidence, type ChangeItem, type ChangeSection } from "../../../../shared/ontology/changes";
import type { Tone } from "@/components/StatusPill";
import { formatNumber } from "../format";
import { t } from "@/lib/i18n";
import { msg } from "../../../../shared/i18n";

export type Mark = "added" | "changed" | "removed";
export const markOf = (op: ChangeItem["op"]): Mark => (op === "add" ? "added" : op === "remove" ? "removed" : "changed");

export type ItemPill = { key: string; tone: Tone; text: string; hint?: string };

/** 一条变更的标记；saved：结果卡（已经写进草稿，「会自动应用」换成「已自动应用」） */
export function itemPills(i: ChangeItem, o: { saved?: boolean; autoApplied?: boolean } = {}): ItemPill[] {
  const out: ItemPill[] = [];
  if (i.review?.verdict === "approve") out.push({ key: "approved", tone: "ok", text: t("评审通过") });
  else if (i.review?.verdict === "reject") out.push({ key: "rejected", tone: "err", text: t("评审退回"), ...(i.review.comment ? { hint: i.review.comment } : {}) });
  else if (i.mustReview) out.push({ key: "review", tone: "warn", text: t("change-pill::必须评审"), hint: t("口径、身份、划分、动作和个人信息的改动要评审通过后才能发布") });
  if (i.classification === "owner")
    out.push(
      i.ownerNeed === "storage"
        ? { key: "owner", tone: "err", text: t("需要所有者同意存储"), hint: t("同步并保存平台数据还没开放，这个类型先按实时查询") }
        : i.ownerNeed === "access"
          ? { key: "owner", tone: "err", text: t("需要所有者修改"), hint: t("能查看个人信息的人只有工作空间所有者能改") }
          : { key: "owner", tone: "err", text: t("需要所有者同意存储"), hint: t("含个人信息：工作空间所有者同意保存后才能发布") },
    );
  if (i.autoApply) out.push(o.saved ? (o.autoApplied ? { key: "auto", tone: "ok", text: t("已自动应用") } : { key: "auto", tone: "neutral", text: t("没能自动应用，留在草稿里") }) : { key: "auto", tone: "ok", text: t("会自动应用"), hint: t("只新增、不改口径：保存后直接生效，可以在概览里撤销") });
  return out;
}

/** 依据：画像 · 覆盖率 · 周报列 · 预览数字（label 是界面文字，value 是用户内容） */
export function evidenceParts(e: ChangeEvidence | undefined): { label: string; value: string }[] {
  if (!e) return [];
  return [
    e.profile ? { label: t("画像"), value: e.profile } : null,
    typeof e.coverage === "number" ? { label: t("覆盖率"), value: formatNumber(e.coverage, "percent") } : null,
    e.reportColumn ? { label: t("周报列"), value: e.reportColumn } : null,
    e.preview ? { label: t("预览"), value: e.preview } : null,
  ].filter((x): x is { label: string; value: string } => !!x);
}

/** 依据一行（纯文字，例如评审摘要） */
export const evidenceText = (e: ChangeEvidence | undefined): string | null => {
  const parts = evidenceParts(e);
  return parts.length ? parts.map((p) => `${p.label} ${p.value}`).join(" · ") : null;
};

/** 计数一行：「4 条变更 · 1 条必须评审 · 1 条会自动应用 · 1 条需要所有者同意」 */
export function countsLine(c: ChangeCounts, o: { saved?: boolean } = {}): string {
  const parts = [c.total === 1 ? t("1 条变更") : t("{n} 条变更", { n: c.total })];
  if (c.mustReview) parts.push(c.mustReview === 1 ? t("1 条必须评审") : t("{n} 条必须评审", { n: c.mustReview }));
  if (c.reviewed) parts.push(c.reviewed === 1 ? t("1 条评审通过") : t("{n} 条评审通过", { n: c.reviewed }));
  if (c.rejected) parts.push(c.rejected === 1 ? t("1 条评审退回") : t("{n} 条评审退回", { n: c.rejected }));
  if (c.autoApply) parts.push(o.saved ? (c.autoApply === 1 ? t("1 条已自动应用") : t("{n} 条已自动应用", { n: c.autoApply })) : c.autoApply === 1 ? t("1 条会自动应用") : t("{n} 条会自动应用", { n: c.autoApply }));
  if (c.owner) parts.push(c.owner === 1 ? t("1 条需要所有者同意") : t("{n} 条需要所有者同意", { n: c.owner }));
  return parts.join(" · ");
}

/** 设置项的名字（来源参数 values.* 是本体作者起的键，原样显示） */
const SETTING_LABEL: Record<string, string> = { timezone: CHANGE_FIELD_LABEL.timezone, currency: CHANGE_FIELD_LABEL.currency, autoApply: msg("自动应用"), piiAccess: msg("能查看个人信息的人") };

/** 一条的标题：「指标 · 预算合计」「属性 · 营销活动 · 主推渠道」「设置 · 时区」 */
export function itemTitle(i: Pick<ChangeItem, "kind" | "owner" | "title" | "name">, title?: string): string {
  const own = i.kind === "setting" && SETTING_LABEL[i.name] ? t(SETTING_LABEL[i.name]) : (title ?? (i.title || i.name));
  return [t(CHANGE_KIND_NOUN[i.kind]), i.owner, own].filter(Boolean).join(" · ");
}

export const sectionTitle = (s: ChangeSection) => t(CHANGE_SECTION_TITLE[s]);

/** 评审项（分组）的标题：拆出去的核心变更写「共享核心 · 口径」 */
export function reviewItemTitle(id: string, title: string): string {
  return id.startsWith("core:") ? t("共享核心 · {group}", { group: t(title) }) : t(title);
}

/** 取消 / 恢复勾选一条提交（参数 skip） */
export function toggleSkip(args: Record<string, unknown>, arg: number): Record<string, unknown> {
  const cur = Array.isArray(args.skip) ? (args.skip as number[]) : [];
  const next = cur.includes(arg) ? cur.filter((x) => x !== arg) : [...cur, arg].sort((a, b) => a - b);
  const out = { ...args };
  if (next.length) out.skip = next;
  else delete out.skip;
  return out;
}

export const skippedOf = (args: Record<string, unknown> | undefined): Set<number> => new Set(Array.isArray(args?.skip) ? (args!.skip as number[]) : []);

/** 前后对比的值：空写「（空）」 */
export const rowValue = (v: string | null) => v ?? t("（空）");

