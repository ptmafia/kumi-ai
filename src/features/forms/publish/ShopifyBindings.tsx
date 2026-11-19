import { useEffect, useState, type ComponentProps } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { allQuestions, hasOptions, tx, type FormDef, type Question } from "../../../../shared/forms/form.ts";
import { uniqueTags, type ShopifyBinding, type ShopifyCustomerField, type ShopifyMetafieldTarget, type ShopifySync, type ShopifyTagTarget, type ShopifyTarget } from "../../../../shared/forms/shopify.ts";
import { allowedTargets, bindingIssue, isCompatible } from "../../../../shared/forms/shopifyPush.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Hint } from "./ui";

const label = (def: FormDef, s: Parameters<typeof tx>[0]) => tx(s, def.defaultLocale, def.defaultLocale);
const DEFAULT_VALUE = "__default";

/** 输入时只改本地文字，失焦（或回车）再提交：逗号分隔的列表边打边拆会吃掉逗号 */
function CommitInput({ value, onCommit, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<ComponentProps<typeof Input>, "value" | "onChange">) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <Input {...rest} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onCommit(text)} onKeyDown={(e) => e.key === "Enter" && text !== value && onCommit(text)} />;
}

/** 能按选项设置的行：选择题的每个选项；同意勾选的「勾选 / 未勾选」（只用于标签） */
function mapRows(def: FormDef, q: Question, kind: ShopifyTarget["kind"]): Array<{ key: string; label: string }> {
  if (hasOptions(q)) return q.options.map((o) => ({ key: o.value, label: label(def, o.label) || o.value }));
  if (q.type === "consent" && kind === "tag")
    return [
      { key: "true", label: t("勾选") },
      { key: "false", label: t("未勾选") },
    ];
  return [];
}

const fieldKey = (f: { namespace: string; key: string }) => `${f.namespace}.${f.key}`;

/** 换成另一道题 / 另一个目标：兼容就留着原来的设置（含按选项设置），不兼容才换成这道题能用的第一个目标 */
function retarget(q: Question, prev: ShopifyTarget, fields: ShopifyCustomerField[]): ShopifyTarget {
  if (isCompatible(q, prev)) return prev;
  const a = allowedTargets(q);
  if (a.tag) return { kind: "tag", prefix: prev.kind === "tag" ? prev.prefix : undefined };
  const f = fields.find((x) => (a.metafieldTypes as string[]).includes(x.type));
  return f ? { kind: "metafield", namespace: f.namespace, key: f.key, type: f.type as ShopifyMetafieldTarget["type"] } : { kind: "tag" };
}

function TagMapping({ def, q, target, onChange }: { def: FormDef; q: Question; target: ShopifyTagTarget; onChange: (t: ShopifyTagTarget) => void }) {
  const prefix = target.prefix ?? "";
  return (
    <div className="flex flex-col gap-1.5">
      {mapRows(def, q, "tag").map((r) => (
        <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2">
          <span className="truncate text-caption text-ink-2">{r.label}</span>
          <CommitInput
            aria-label={t("「{name}」打的标签", { name: r.label })}
            placeholder={q.type === "consent" ? (r.key === "true" ? `${prefix}${q.key}` : t("不打标签")) : `${prefix}${r.label}`}
            value={(target.byChoice?.[r.key] ?? []).join(", ")}
            onCommit={(v) => {
              const list = uniqueTags(v.split(","));
              const { [r.key]: _old, ...rest } = target.byChoice ?? {};
              const byChoice = list.length ? { ...rest, [r.key]: list } : rest;
              onChange({ ...target, byChoice: Object.keys(byChoice).length ? byChoice : undefined });
            }}
          />
        </div>
      ))}
      <Hint>{t("多个标签用逗号分隔；留空用占位里的默认标签。")}</Hint>
    </div>
  );
}

function FieldMapping({ def, q, target, field, onChange }: { def: FormDef; q: Question; target: ShopifyMetafieldTarget; field: ShopifyCustomerField | undefined; onChange: (t: ShopifyMetafieldTarget) => void }) {
  const set = (key: string, v: string) => {
    const { [key]: _old, ...rest } = target.byChoice ?? {};
    const byChoice = v.trim() ? { ...rest, [key]: v.trim() } : rest;
    onChange({ ...target, byChoice: Object.keys(byChoice).length ? byChoice : undefined });
  };
  return (
    <div className="flex flex-col gap-1.5">
      {mapRows(def, q, "metafield").map((r) => {
        const v = target.byChoice?.[r.key] ?? "";
        const outside = !!field?.choices && !field.choices.includes(v || r.label);
        return (
          <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2">
            <span className="truncate text-caption text-ink-2">{r.label}</span>
            <div className="flex min-w-0 flex-col gap-0.5">
              {field?.choices ? (
                <Select value={v || DEFAULT_VALUE} onValueChange={(x) => set(r.key, x === DEFAULT_VALUE ? "" : x)}>
                  <SelectTrigger aria-label={t("「{name}」写入的值", { name: r.label })} aria-invalid={outside || undefined}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_VALUE}>{t("（选项文字）{label}", { label: r.label })}</SelectItem>
                    {field.choices.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <CommitInput aria-label={t("「{name}」写入的值", { name: r.label })} placeholder={r.label} value={v} onCommit={(x) => set(r.key, x)} />
              )}
              {outside && <span className="text-micro text-err-fg">{t("不在字段的可选值里，Shopify 会拒收")}</span>}
            </div>
          </div>
        );
      })}
      <Hint>{t("留空写选项文字。")}</Hint>
    </div>
  );
}

function BindingItem({ def, questions, binding, fields, canEdit, onChange, onRemove }: { def: FormDef; questions: Question[]; binding: ShopifyBinding; fields: ShopifyCustomerField[]; canEdit: boolean; onChange: (b: ShopifyBinding) => void; onRemove: () => void }) {
  const target = binding.target;
  const q = questions.find((x) => x.id === binding.questionId);
  const [open, setOpen] = useState(!!target.byChoice && Object.keys(target.byChoice).length > 0);
  const allowed = q ? allowedTargets(q) : { tag: false, metafieldTypes: [] };
  const usable = fields.filter((f) => (allowed.metafieldTypes as string[]).includes(f.type));
  const field = target.kind === "metafield" ? fields.find((f) => f.namespace === target.namespace && f.key === target.key) : undefined;
  const fieldProblem = target.kind === "metafield" && fields.length ? (!field ? t("店铺里找不到这个字段（可能被删了）") : field.type !== target.type ? t("字段类型已在店里改过，请重新选") : null) : null;
  const issue = bindingIssue(def, binding);
  const canMap = !!q && mapRows(def, q, target.kind).length > 0;
  const numeric = target.kind === "tag" && !!q && !hasOptions(q) && q.type !== "consent";
  return (
    <div className={cn("flex min-w-0 flex-col gap-2 rounded-md border p-2", fieldProblem || issue ? "border-err-border" : "border-border-soft")} data-shopify-binding>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Select value={binding.questionId} disabled={!canEdit} onValueChange={(v) => {
          const nq = questions.find((x) => x.id === v);
          if (nq) onChange({ questionId: v, target: retarget(nq, target, fields) });
        }}>
          <SelectTrigger aria-label={t("题目")} className="w-52">
            <SelectValue placeholder={t("选一道题")} />
          </SelectTrigger>
          <SelectContent>
            {questions.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {label(def, x.title) || x.key}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-caption text-ink-3">→</span>
        <Select
          value={target.kind === "tag" ? "tag" : fieldKey(target)}
          disabled={!canEdit || !q}
          onValueChange={(v) => {
            if (v === "tag") return onChange({ ...binding, target: target.kind === "tag" ? target : { kind: "tag" } });
            const f = fields.find((x) => fieldKey(x) === v);
            if (!f) return;
            // 换到另一个字段：按选项设置的写入值沿用（都是文字）；从标签换过来时清掉（标签是列表）
            onChange({ ...binding, target: { kind: "metafield", namespace: f.namespace, key: f.key, type: f.type as ShopifyMetafieldTarget["type"], ...(target.kind === "metafield" && target.byChoice ? { byChoice: target.byChoice } : {}) } });
          }}
        >
          <SelectTrigger aria-label={t("写到哪")} className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {allowed.tag && <SelectItem value="tag">{t("顾客标签")}</SelectItem>}
            {usable.map((f) => (
              <SelectItem key={fieldKey(f)} value={fieldKey(f)}>
                {t("字段：{name}", { name: f.name })}
              </SelectItem>
            ))}
            {target.kind === "metafield" && !usable.some((f) => fieldKey(f) === fieldKey(target)) && <SelectItem value={fieldKey(target)}>{fieldKey(target)}</SelectItem>}
            {target.kind === "tag" && !allowed.tag && <SelectItem value="tag">{t("顾客标签")}</SelectItem>}
          </SelectContent>
        </Select>
        {target.kind === "tag" && (
          <CommitInput
            aria-label={t("标签前缀")}
            placeholder={numeric ? t("前缀，如 nps_") : t("前缀（可选）")}
            className="w-36 font-mono"
            disabled={!canEdit}
            value={target.prefix ?? ""}
            onCommit={(v) => onChange({ ...binding, target: { ...target, prefix: v.trim() || undefined } })}
          />
        )}
        {canMap && (
          <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <ChevronDown className={cn("transition-transform duration-fast ease-standard", !open && "-rotate-90")} />
            {t("按选项设置")}
          </Button>
        )}
        {canEdit && (
          <Button variant="ghost" size="icon-sm" aria-label={t("删除这一条")} className="ml-auto" onClick={onRemove}>
            <X />
          </Button>
        )}
      </div>
      {(fieldProblem || issue) && <span className="text-micro text-err-fg">{fieldProblem ?? (issue === "question_missing" ? t("题目已被删除") : t("题型和推送目标不匹配"))}</span>}
      {open && canMap && q && (
        <div className={cn(!canEdit && "pointer-events-none opacity-70")}>
          {target.kind === "tag" ? (
            <TagMapping def={def} q={q} target={target} onChange={(nt) => onChange({ ...binding, target: nt })} />
          ) : (
            <FieldMapping def={def} q={q} target={target} field={field} onChange={(nt) => onChange({ ...binding, target: nt })} />
          )}
        </div>
      )}
    </div>
  );
}

/** 按答案推送（照 survey-form QuestionBindings / BindingItem）：题目 → 顾客标签或顾客字段，选择题可以逐个选项设置写入的标签 / 值 */
export function Bindings({ cfg, setCfg, def, fields, canEdit }: { cfg: ShopifySync; setCfg: (c: ShopifySync) => void; def: FormDef; fields: ShopifyCustomerField[] | null; canEdit: boolean }) {
  const questions = allQuestions(def)
    .map((x) => x.q)
    .filter((q) => {
      const a = allowedTargets(q);
      return a.tag || a.metafieldTypes.length > 0;
    });
  return (
    <div className="flex flex-col gap-2 border-t border-divider pt-3">
      <p className="m-0 text-ui text-ink">{t("按答案推送")}</p>
      <Hint>{t("选择题打成标签（标签 = 前缀 + 选项文字）；数值、文本、日期题可以写进店里建好的顾客自定义字段。")}</Hint>
      {cfg.bindings.map((b, i) => (
        <BindingItem
          key={i}
          def={def}
          questions={questions}
          binding={b}
          fields={fields ?? []}
          canEdit={canEdit}
          onChange={(nb) => setCfg({ ...cfg, bindings: cfg.bindings.map((x, k) => (k === i ? nb : x)) })}
          onRemove={() => setCfg({ ...cfg, bindings: cfg.bindings.filter((_, k) => k !== i) })}
        />
      ))}
      {canEdit && questions.length > 0 && cfg.bindings.length < 100 && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const q = questions.find((x) => allowedTargets(x).tag) ?? questions[0]!;
              setCfg({ ...cfg, bindings: [...cfg.bindings, { questionId: q.id, target: retarget(q, { kind: "tag" }, fields ?? []) }] });
            }}
          >
            <Plus />
            {t("加一条")}
          </Button>
        </div>
      )}
      {fields !== null && fields.length === 0 && <Hint>{t("店里还没有建顾客自定义字段（在 Shopify 后台的「设置」→「自定义数据」→「顾客」里建）。")}</Hint>}
    </div>
  );
}
