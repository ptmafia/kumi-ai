import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Eye } from "lucide-react";
import { findQuestion, hasOptions, isMultiChoice, tx, type AnswerValue, type Answers, type FormDef, type Question } from "../../../../shared/forms/form.ts";
import type { ShopifySync } from "../../../../shared/forms/shopify.ts";
import type { ShopifyPlan } from "../../../../shared/forms/shopifyPush.ts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { shopifyPreview } from "../api";
import { Hint, Section } from "./ui";

export const SHOPIFY_REASON: Record<string, () => string> = {
  no_email: () => t("没有填写邮箱"),
  invalid_email: () => t("邮箱格式不对"),
  nothing_to_write: () => t("没有要写入的标签或字段"),
  customer_not_found: () => t("店里没有这个邮箱的顾客"),
  not_connected: () => t("推送时店铺没有连上"),
};

const NONE = "__none";
const label = (def: FormDef, s: Parameters<typeof tx>[0]) => tx(s, def.defaultLocale, def.defaultLocale);

function sampleOf(q: Question): AnswerValue {
  if (hasOptions(q)) return isMultiChoice(q) ? q.options.slice(0, 2).map((o) => o.value) : (q.options[0]?.value ?? "");
  switch (q.type) {
    case "email":
      return "customer@example.com";
    case "nps":
      return 9;
    case "rating":
    case "scale":
      return q.max;
    case "number":
      return 1;
    case "date":
      return new Date().toISOString().slice(0, 10);
    case "consent":
      return true;
    default:
      return "";
  }
}

function AnswerInput({ def, q, value, onChange }: { def: FormDef; q: Question; value: AnswerValue | undefined; onChange: (v: AnswerValue) => void }) {
  if (hasOptions(q)) {
    if (isMultiChoice(q)) {
      const cur = Array.isArray(value) ? value : [];
      return (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {q.options.map((o) => (
            <label key={o.id} className="flex items-center gap-1.5 text-caption text-ink-2">
              <Checkbox checked={cur.includes(o.value)} onCheckedChange={(c) => onChange(c === true ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />
              {label(def, o.label) || o.value}
            </label>
          ))}
        </div>
      );
    }
    return (
      <Select value={typeof value === "string" && value ? value : NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
        <SelectTrigger aria-label={t("示例答案")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE}>{t("（不答）")}</SelectItem>
          {q.options.map((o) => (
            <SelectItem key={o.id} value={o.value}>
              {label(def, o.label) || o.value}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }
  if (q.type === "consent") return <Checkbox aria-label={t("示例答案")} checked={value === true} onCheckedChange={(c) => onChange(c === true)} />;
  const numeric = q.type === "nps" || q.type === "rating" || q.type === "scale" || q.type === "number";
  return (
    <Input
      aria-label={t("示例答案")}
      type={numeric ? "number" : q.type === "date" ? "date" : "text"}
      value={value === undefined ? "" : String(value)}
      onChange={(e) => onChange(numeric ? (e.target.value === "" ? "" : Number(e.target.value)) : e.target.value)}
    />
  );
}

function PlanView({ plan }: { plan: ShopifyPlan | null }) {
  if (!plan) return <Hint>{t("还没选邮箱题，不会推送。")}</Hint>;
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-surface-2 p-3 text-caption text-ink-2" data-shopify-plan>
      {plan.skipReason && <p className="m-0 text-err-fg">{t("这份答卷会被跳过：{reason}", { reason: SHOPIFY_REASON[plan.skipReason]?.() ?? plan.skipReason })}</p>}
      <p className="m-0">
        {t("顾客邮箱：")}
        <span className="font-mono text-ink">{plan.email ?? "—"}</span>
        {plan.createIfMissing && <span className="text-ink-3"> {t("（查不到时新建）")}</span>}
      </p>
      <div className="flex flex-wrap items-center gap-1">
        {t("追加标签：")}
        {plan.tags.length
          ? plan.tags.map((x) => (
              <Badge key={x} variant="outline">
                {x}
              </Badge>
            ))
          : "—"}
      </div>
      <div>
        {t("写入字段：")}
        {plan.metafields.length ? (
          <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-4">
            {plan.metafields.map((m) => (
              <li key={`${m.namespace}.${m.key}`} className="font-mono text-ink">
                {m.namespace}.{m.key} = {m.value}
              </li>
            ))}
          </ul>
        ) : (
          "—"
        )}
      </div>
      {plan.issues.map((i, n) => (
        <p key={n} className="m-0 text-err-fg">
          {i.code === "question_missing" ? t("题目已被删除") : i.code === "incompatible" ? t("题型和推送目标不匹配") : t("答案换算不成这个字段的类型")} · {i.target === "tag" ? t("顾客标签") : i.target}
        </p>
      ))}
    </div>
  );
}

/** 推送预览（照 survey-form PushPreviewCard）：填一份示例答案，按编辑中的配置算出会打哪些标签、写哪些字段（服务端同一个 planShopifyPush，不推送） */
export function ShopifyPreview({ formId, def, sync }: { formId: string; def: FormDef; sync: ShopifySync }) {
  const questions = useMemo(() => {
    const ids = [...new Set([sync.emailQuestionId, ...sync.bindings.map((b) => b.questionId)].filter(Boolean))];
    return ids.map((id) => findQuestion(def, id)).filter((q): q is Question => !!q);
  }, [def, sync]);
  const [answers, setAnswers] = useState<Answers>({});
  const [plan, setPlan] = useState<ShopifyPlan | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const valueOf = (q: Question) => (q.key in answers ? answers[q.key] : sampleOf(q));
  const run = async () => {
    setBusy(true);
    try {
      const filled = Object.fromEntries(questions.map((q) => [q.key, valueOf(q)]).filter(([, v]) => v !== "")) as Answers;
      setPlan((await shopifyPreview(formId, sync, filled)).plan);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section
      title={t("推送预览")}
      description={t("填一份示例答案，看看会推送什么（按这里正在改的设置计算，不会真的推送）。")}
      actions={
        <Button variant="secondary" size="sm" disabled={busy || !questions.length} onClick={() => void run()} data-shopify-preview>
          <Eye />
          {t("预览")}
        </Button>
      }
    >
      {questions.length === 0 && <Hint>{t("先选邮箱题、加要推送的题，再来预览。")}</Hint>}
      {questions.map((q) => (
        <div key={q.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2">
          <Label className="truncate text-caption text-ink-2">{label(def, q.title) || q.key}</Label>
          <AnswerInput def={def} q={q} value={valueOf(q)} onChange={(v) => setAnswers((a) => ({ ...a, [q.key]: v }))} />
        </div>
      ))}
      {plan !== undefined && <PlanView plan={plan} />}
    </Section>
  );
}
