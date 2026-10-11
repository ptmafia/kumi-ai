import { ShieldCheck } from "lucide-react";
import type { BodyProps } from "./props";
import { locale, t } from "@/lib/i18n";
import { reviewSentence } from "../../../../shared/ontology/action-readable.ts";
import { PreviewPanel } from "../PreviewPanel";
import { reviewPreview } from "./ontologyActionModel";

const NOOP = () => undefined;

/**
 * 交给主管评审的本体动作（计划 P1 N4，卡片 ontology_action）：会话里提交评审的那一步、评审单里都是这张卡，只读——
 * 评审原因与评审人一句话、通过后怎么执行，下面是和确认卡同一份预览（前后对比、集成预览、会改哪个平台、前置条件）。
 */
export function OntologyActionBody({ card }: BodyProps<"ontology_action">) {
  const d = card.data;
  return (
    <div data-ontology-action-review={d.action} className="flex min-w-0 flex-col gap-2.5">
      <p className="m-0 flex items-start gap-1.5 text-ui break-words text-ink-2">
        <ShieldCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink-3" />
        <span data-user-content>{reviewSentence(d.review.note, d.review.reviewers.map((r) => r.name), locale())}</span>
      </p>
      <p className="m-0 text-caption break-words text-ink-3">{t("通过后会用发起人的账号和授权自动执行，执行前再检查一次；评审人不能改数值，要改请退回并写明原因。")}</p>
      <PreviewPanel preview={reviewPreview(d.preview)} args={d.args as Record<string, unknown>} editing={false} onArgs={NOOP} />
    </div>
  );
}
