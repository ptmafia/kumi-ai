import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { go } from "@/app/useRoute";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { REVIEW_DEFAULT_DUE_MS, REVIEW_INSTRUCTIONS_MAX } from "../../../shared/reviews";
import { ReviewerPicker, type PickedReviewer } from "./ReviewerPicker";
import { fromLocalInput, toLocalInput } from "./time";
import type { Person, ReviewView } from "./types";

/**
 * 发起评审（卡片动作 review、卡片 ⋯ 菜单「发起评审」，交互卡片 §6.2）：评审人（可标「必须评审」）、截止时间（默认 2 天后）、
 * 说明、「评审结束后让 Agent 接着改」（默认开）。发出后评审人收到通知，卡片下方出现「评审中 · 0/n」。
 */
export function StartReviewDialog({
  sessionId,
  stepId,
  ontology,
  title,
  me,
  onClose,
  onStarted,
}: {
  sessionId?: string;
  stepId?: string;
  /** 本体页「待处理」发起（计划 M2-5）：本体 ref；评审单不在会话里，通过的条目直接写回本体草稿 */
  ontology?: string;
  title: string;
  me: string;
  onClose: () => void;
  onStarted?: (r: ReviewView) => void;
}) {
  const [people, setPeople] = useState<Person[]>([]);
  const [reviewers, setReviewers] = useState<PickedReviewer[]>([]);
  const [due, setDue] = useState(() => toLocalInput(Date.now() + REVIEW_DEFAULT_DUE_MS));
  const [instructions, setInstructions] = useState("");
  const [continueOnClose, setContinue] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<Person[]>("/workspace/people").then(setPeople, () => setPeople([]));
  }, []);
  const dueAt = fromLocalInput(due);
  const reason = !reviewers.length ? t("至少选一位评审人") : !dueAt || dueAt <= Date.now() ? t("截止时间要晚于现在") : null;
  const submit = async () => {
    if (reason || busy) return;
    setBusy(true);
    try {
      const r = ontology
        ? await post<ReviewView>(`/ontology/${encodeURIComponent(ontology)}/changes/review`, { reviewerIds: reviewers.map((x) => x.userId), dueAt, instructions: instructions.trim() })
        : await post<ReviewView>("/reviews", { sessionId, stepId, reviewers, dueAt, instructions: instructions.trim(), continueOnClose });
      toast.success(t("评审已发出"), { action: { label: t("查看评审单"), onClick: () => go({ name: "review", reviewId: r.id }) } });
      onStarted?.(r);
      onClose();
    } catch (e) {
      toast.error(t("没能发起评审：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t("发起评审")}</DialogTitle>
          <DialogDescription>{ontology ? t("请同事评审「{title}」里必须评审的变更。评审人逐组通过后，这些条目在草稿里标为评审通过，就可以发布了。", { title }) : t("请同事评审「{title}」。评审结束后，结论会写回这个会话。", { title })}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <Field label={t("评审人")} htmlFor="review-reviewers">
              <ReviewerPicker id="review-reviewers" people={people} value={reviewers} onChange={setReviewers} exclude={me} />
            </Field>
            <Field label={t("截止时间")}>
              <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
            </Field>
            <Field label={t("说明（可选）")}>
              <Textarea rows={3} maxLength={REVIEW_INSTRUCTIONS_MAX} placeholder={t("要看什么、按什么标准")} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
            </Field>
            {!ontology && (
              <label className="flex items-center gap-2 text-ui text-ink-2">
                <Checkbox checked={continueOnClose} onCheckedChange={(c) => setContinue(!!c)} />
                {t("评审结束后让 Agent 接着改")}
              </label>
            )}
          </DialogBody>
          <DialogFooter>
            {reason && <span className="text-caption text-ink-3">{reason}</span>}
            <Button variant="secondary" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={!!reason || busy}>
              {busy ? t("发送中…") : t("发起评审")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
