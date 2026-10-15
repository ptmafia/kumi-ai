import { useMemo, useRef, useState } from "react";
import { readableKey } from "../../../shared/human-text.ts";
import { CircleCheck, CircleHelp, CircleSlash, ListChecks } from "lucide-react";
import { SchemaForm, coerceFormValues, defaultsOf, focusFirstError, validateFormValues, type FormError, type FormSchema, type FormValues } from "@/components/SchemaForm";
import { formFieldKeys, optionsOf, recommendedValues } from "../../../shared/schema-form";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill } from "@/components/StatusPill";
import { formatNumber } from "./format";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** ask_user 的问题（来自 input_required 事件，或刷新后来自工具结果的 details） */
export type Question = { actionId?: string; title: string; description?: string; form: FormSchema; submitLabel?: string; allowSkip: boolean; source?: string; from?: { kind: "mcp"; name: string } };
/** 回答之后的状态（工具结果 details） */
export type QuestionResult = { status: "answered" | "skipped" | "expired" | "unavailable"; values?: FormValues; /** 「先按推荐，之后再看」的题 */ pending?: string[]; /** 没在卡片上选，在输入框里直接说了 */ replied?: boolean };
/** 回答：values；选择题里「先按推荐，之后再看」的题放 pending（计划 M2-6） */
export type AnswerBody = { values: FormValues; pending?: string[] } | { skipped: true };
export type AnswerOutcome = { ok: true } | { ok: false; fields?: Record<string, string>; message?: string };

/** 回答的一行文字：「目标：转化；预算：80,000」（选项用它的标题，开关写是 / 否；待定的题后面标「先按推荐，之后再看」） */
export function answerText(form: FormSchema, values: FormValues, pending: string[] = []): string {
  return formFieldKeys(form)
    .filter((k) => values[k] !== undefined && values[k] !== "")
    .map((k) => {
      const f = form.properties[k];
      const v = values[k];
      const opts = f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null;
      const title = (x: string) => opts?.find((o) => o.const === x)?.title ?? readableKey(x);
      const text =
        typeof v === "boolean" ? (v ? t("是") : t("否")) : Array.isArray(v) ? joinList(v.map(title)) : typeof v === "number" ? formatNumber(v, f.type === "number" || f.type === "integer" ? f["x-kumi-unit"] : undefined) : title(String(v));
      const line = t("{label}：{value}", { label: f.title || readableKey(k), value: text });
      return pending.includes(k) ? line + t("（先按推荐，之后再看）") : line;
    })
    .join(t("；"));
}

/**
 * 提问卡（spec §3.3.2）：Agent 用表单问你。等回答时显示表单与「提交」「跳过，让 Agent 自己判断」，按钮栏在卡片底部吸住
 * （卡片比视口高时仍可点）；查看者只读。回答后收起成一行「你的回答：……」。
 */
export function QuestionCard({
  question,
  result,
  canAnswer,
  waitingFor = null,
  onAnswer,
  answerer,
}: {
  question: Question;
  result?: QuestionResult;
  canAnswer: boolean;
  /** 只有运行发起人能回答、我不是他：他的名字（不给按钮，写「等待 <名字> 回答」） */
  waitingFor?: string | null;
  onAnswer?: (body: AnswerBody) => Promise<AnswerOutcome>;
  /** 这一轮由谁回答（Kumi，或 @ 的 Agent 的名字）：「跳过，让 Kumi 自己判断」按它写；不给时写 Agent */
  answerer?: string;
}) {
  const [values, setValues] = useState<FormValues>(() => defaultsOf(question.form));
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);
  const acceptRecommended = question.form["x-kumi-accept-recommended"] === true;
  const [errors, setErrors] = useState<Record<string, FormError | string>>({});
  const [busy, setBusy] = useState<null | "submit" | "skip" | "all">(null);
  const [failed, setFailed] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pending = !result && !!question.actionId;
  const summary = useMemo(() => (result?.status === "answered" && result.values ? answerText(question.form, result.values, result.pending) : ""), [result, question.form]);

  if (!pending) {
    const Icon = result?.status === "answered" ? CircleCheck : result ? CircleSlash : CircleHelp;
    return (
      <section aria-label={question.title} data-question-done className="flex w-full min-w-0 items-start gap-2 rounded-lg border border-border-soft bg-surface px-4 py-2.5">
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", result?.status === "answered" ? "text-ok-fg" : "text-ink-4")} />
        <div className="flex min-w-0 flex-col">
          <span className="text-ui font-medium break-words text-ink">{question.title}</span>
          <span className="text-caption break-words text-ink-2">
            {result?.status === "answered"
              ? t("你的回答：{answer}", { answer: summary })
              : result?.replied
                ? t("你在输入框里回复了，按你说的继续")
                : result?.status === "skipped"
                ? answerer
                  ? t("已跳过，{name} 按自己的判断继续", { name: answerer })
                  : t("已跳过，Agent 按自己的判断继续")
                : result?.status === "expired"
                  ? answerer
                    ? t("没人回答，{name} 按自己的判断继续", { name: answerer })
                    : t("没人回答，Agent 按自己的判断继续")
                  : result?.status === "unavailable"
                    ? t("这次运行没有人能回答，Agent 按假设继续")
                    : t("等待中…")}
          </span>
        </div>
      </section>
    );
  }

  const submit = async (skip: boolean, all = false) => {
    if (!onAnswer) return;
    setFailed(null);
    // 全部按推荐：填入全部推荐值再提交（其余题保持已填的）
    const current = all ? { ...values, ...recommendedValues(question.form) } : values;
    if (all) setValues(current);
    if (!skip) {
      const v = coerceFormValues(question.form, current);
      const errs = validateFormValues(question.form, v);
      if (Object.keys(errs).length) {
        setErrors(errs);
        focusFirstError(root.current, question.form, errs);
        return;
      }
    }
    setBusy(skip ? "skip" : all ? "all" : "submit");
    try {
      const out = await onAnswer(skip ? { skipped: true } : { values: coerceFormValues(question.form, current), ...(pendingKeys.length ? { pending: pendingKeys } : {}) });
      if (!out.ok) {
        if (out.fields) {
          setErrors(out.fields);
          focusFirstError(root.current, question.form, out.fields);
        }
        setFailed(out.message ?? null);
      }
    } finally {
      setBusy(null);
    }
  };
  return (
    <section ref={root} aria-label={waitingFor ? t("需要 {who} 回答：{title}", { who: waitingFor, title: question.title }) : t("需要你回答：{title}", { title: question.title })} data-question={question.actionId} className="flex w-full min-w-0 flex-col gap-3 rounded-lg border border-info-fg/30 bg-surface px-4 pt-3">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone="info" icon={CircleHelp}>
            {waitingFor ? t("需要 {who} 回答", { who: waitingFor }) : t("需要你回答")}
          </StatusPill>
          {question.source && (
            <StatusPill tone="neutral" icon={null}>
              {t("来自子 Agent · {source}", { source: question.source })}
            </StatusPill>
          )}
          {question.from?.kind === "mcp" && (
            <StatusPill tone="neutral" icon={null}>
              {t("来自 MCP 服务「{name}」", { name: question.from.name })}
            </StatusPill>
          )}
        </div>
        <h3 className="m-0 text-heading font-semibold break-words text-ink">{question.title}</h3>
        {question.description && <p className="m-0 text-ui break-words text-ink-2">{question.description}</p>}
      </header>
      <SchemaForm
        schema={question.form}
        value={values}
        onChange={(v) => {
          setValues(v);
          if (Object.keys(errors).length) setErrors({});
        }}
        errors={errors}
        readOnly={!canAnswer || !!busy}
        compact
        onSubmit={canAnswer ? () => void submit(false) : undefined}
        {...(acceptRecommended ? { pending: pendingKeys, onPendingChange: setPendingKeys } : {})}
      />
      {failed && <p className="m-0 text-caption text-err-fg">{failed}</p>}
      <div data-sticky-actions className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t border-divider bg-surface px-4 py-2.5">
        {canAnswer ? (
          <>
            {question.allowSkip && (
              <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => void submit(true)}>
                {busy === "skip" && <Spinner aria-hidden />}
                {answerer ? t("跳过，让 {name} 自己判断", { name: answerer }) : t("跳过，让 Agent 自己判断")}
              </Button>
            )}
            {acceptRecommended && (
              <Button variant="secondary" size="sm" disabled={!!busy} onClick={() => void submit(false, true)} data-accept-recommended>
                {busy === "all" ? <Spinner aria-hidden /> : <ListChecks />}
                {t("全部按推荐")}
              </Button>
            )}
            <Button size="sm" disabled={!!busy} onClick={() => void submit(false)}>
              {busy === "submit" && <Spinner aria-hidden />}
              {question.submitLabel || t("提交")}
            </Button>
          </>
        ) : waitingFor ? (
          <p data-question-waiting className="m-0 mr-auto text-caption text-ink-3">
            {t("等待 {name} 回答", { name: waitingFor })}
          </p>
        ) : (
          <p className="m-0 mr-auto text-caption text-ink-3">{t("查看者无法回答问题。")}</p>
        )}
      </div>
    </section>
  );
}
