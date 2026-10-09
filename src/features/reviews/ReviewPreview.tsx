import { useEffect, useMemo, useState } from "react";
import { api } from "@/api";
import { Field } from "@/components/Field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { REVIEW_DEFAULT_DUE_MS, REVIEW_INSTRUCTIONS_MAX } from "../../../shared/reviews";
import type { PreviewView } from "../../../shared/cards/types";
import { ReviewerPicker } from "./ReviewerPicker";
import { fromLocalInput, toLocalInput } from "./time";
import type { Person } from "./types";

type Data = { card?: { type?: string; title?: string }; reviewers?: { userId: string; name: string; email?: string }[]; unknownReviewers?: string[] };

/**
 * start_review 的确认卡（交互卡片 §6.2）：要评审的卡片、评审人、截止时间、说明。修改时评审人用成员选择器改、截止时间用日期时间、
 * 说明用多行文本——与写操作的「修改后执行」同一套（改动只落在 editable 里，服务端与 harness 各校验一次）。
 */
export function ReviewPreview({ preview, args, editing, onArgs }: { preview: PreviewView; args: Record<string, unknown>; editing: boolean; onArgs: (next: Record<string, unknown>) => void }) {
  const data = preview.data as Data;
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    if (editing && !people) api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
  }, [editing, people]);
  const refs = Array.isArray(args.reviewerIds) ? (args.reviewerIds as string[]) : [];
  /** 参数里的评审人可能是 id、邮箱或名字：能认出来的换成成员 */
  const find = (ref: string) => {
    const r = ref.toLowerCase();
    return people?.find((p) => p.id === ref || p.email.toLowerCase() === r || (p.name || "").toLowerCase() === r) ?? data.reviewers?.find((x) => x.userId === ref || x.name.toLowerCase() === r || (x.email ?? "").toLowerCase() === r);
  };
  const names = useMemo(() => refs.map((ref) => { const p = find(ref); return p ? ("email" in p ? p.name || p.email : p.name) : ref; }), [refs, people, data]);
  const due = typeof args.dueAt === "string" && args.dueAt ? Date.parse(args.dueAt) : NaN;
  const set = (k: string, v: unknown) => onArgs({ ...args, [k]: v });
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <dl aria-label={t("评审单")} className="m-0 grid grid-cols-[minmax(80px,max-content)_1fr] gap-x-3 gap-y-1.5 rounded-md border border-warn-border bg-surface px-3 py-2.5 text-ui">
        <dt className="text-caption text-ink-3">{t("评审的卡片")}</dt>
        <dd className="m-0 break-words text-ink">{data.card?.title || "—"}</dd>
        <dt className="text-caption text-ink-3">{t("评审人")}</dt>
        <dd className="m-0 break-words text-ink">{names.length ? names.join(t("、")) : <span className="text-warn-fg">{t("还没有选评审人，点「修改」选择")}</span>}</dd>
        <dt className="text-caption text-ink-3">{t("截止时间")}</dt>
        <dd className="m-0 text-ink">{Number.isFinite(due) ? formatFullTime(due) : t("2 天后")}</dd>
        {typeof args.instructions === "string" && args.instructions.trim() && (
          <>
            <dt className="text-caption text-ink-3">{t("说明")}</dt>
            <dd className="m-0 whitespace-pre-wrap break-words text-ink">{args.instructions}</dd>
          </>
        )}
      </dl>
      {!!data.unknownReviewers?.length && !editing && <p className="m-0 text-caption text-warn-fg">{t("这些评审人不是工作空间成员：{names}", { names: data.unknownReviewers.join(t("、")) })}</p>}
      {editing && (
        <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
          <legend className="mb-1 p-0 text-caption text-ink-3">{t("只能修改下面这些内容，其余按原样执行")}</legend>
          <Field label={t("评审人")} htmlFor="start-review-reviewers">
            <ReviewerPicker
              id="start-review-reviewers"
              showRequired={false}
              people={people ?? []}
              value={refs.map((ref) => ({ userId: (find(ref) as { id?: string; userId?: string } | undefined)?.id ?? (find(ref) as { userId?: string } | undefined)?.userId ?? ref, required: true }))}
              onChange={(next) => set("reviewerIds", next.map((x) => x.userId))}
            />
          </Field>
          <Field label={t("截止时间")}>
            <Input type="datetime-local" value={toLocalInput(Number.isFinite(due) ? due : Date.now() + REVIEW_DEFAULT_DUE_MS)} onChange={(e) => { const ms = fromLocalInput(e.target.value); if (ms) set("dueAt", new Date(ms).toISOString()); }} />
          </Field>
          <Field label={t("说明（可选）")}>
            <Textarea rows={3} maxLength={REVIEW_INSTRUCTIONS_MAX} value={typeof args.instructions === "string" ? args.instructions : ""} onChange={(e) => set("instructions", e.target.value)} />
          </Field>
        </fieldset>
      )}
    </div>
  );
}
