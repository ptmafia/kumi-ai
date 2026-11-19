import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { readableKey } from "../../shared/human-text.ts";
import { graphemes } from "../../shared/text/segment.ts";
import { WIDE } from "../../shared/text/script.ts";
import { ChoiceList } from "@/components/ChoiceList";
import { Combobox } from "@/components/Combobox";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Check } from "lucide-react";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formFieldKeys, optionsOf, otherOptionOf, OTHER_MAX, reasonWithoutOptionEcho, recommendedOf, type FormError, type FormField, type FormOption, type FormSchema, type FormValue, type FormValues } from "../../shared/schema-form.ts";

export type { FormSchema, FormValues, FormError, FormField } from "../../shared/schema-form.ts";
export { defaultsOf, validateFormValues, coerceFormValues, normalizeFormSchema } from "../../shared/schema-form.ts";

/**
 * 通用的 Schema 表单（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §3.2）：按 shared/schema-form.ts 的子集渲染字段。
 * 输入框的模板参数表单、Agent 在会话里提问（ask_user）、确认卡的「修改后执行」共用它，所以这里不放任何调用方的逻辑——
 * 受控组件：值在调用方手里（value / onChange），校验用 validateFormValues，错误传回 errors；按钮也由调用方放。
 *
 * 控件：
 * - 文字：单行；x-kumi-widget "textarea" 多行；format date / date-time / email / uri 用对应的输入框
 * - 选项（enum / oneOf）：x-kumi-widget "choice" 按钮组（≤ 6 项）；默认 ≤ 8 项单选列表、> 8 项搜索下拉（docs/ui-lists.md）；选项可带图片
 * - 数字：数字输入，x-kumi-unit 写在后面；x-kumi-widget "slider" 滑杆
 * - 开关：boolean
 * - 多选（array + items.enum / oneOf）：≤ 8 项复选框，> 8 项多选列表（ChoiceList）
 * 键盘：单行输入里 Enter、多行文本里 ⌘/Ctrl+Enter 触发 onSubmit（有时）；单选组里方向键换项。
 */
export type SchemaFormProps = {
  schema: FormSchema;
  value: FormValues;
  onChange: (next: FormValues) => void;
  /** 逐字段错误（validateFormValues 的结果，或调用方自己的文字） */
  errors?: Record<string, FormError | string>;
  readOnly?: boolean;
  /** 紧凑：字段间距更小、说明放进悬停提示（会话流里的提问卡片、输入框上方的小表单） */
  compact?: boolean;
  /** 控件 id 的前缀（默认自动生成）；字段的 id 是「前缀-字段名」 */
  idPrefix?: string;
  /** Enter（多行文本里 ⌘/Ctrl+Enter）时调用 */
  onSubmit?: () => void;
  /** 打开时聚焦第一个字段 */
  autoFocus?: boolean;
  className?: string;
  /**
   * 选择题（计划 M2-6）：标了「先按推荐，之后再看」的题。给了 onPendingChange 时，有推荐项的题下面多一个「先按推荐，之后再看」：
   * 勾上 = 填推荐值并记为待定；改选别的项自动取消待定。
   */
  pending?: string[];
  onPendingChange?: (keys: string[]) => void;
};

/** 错误文字（源文案按当前语言翻译） */
export const formErrorText = (e: FormError | string | undefined): string | undefined => (e === undefined ? undefined : typeof e === "string" ? e : t(e.message, e.params));

/** 把焦点放到第一个有错误的字段上（提交失败后调用） */
export function focusFirstError(root: HTMLElement | null, schema: FormSchema, errors: Record<string, unknown>) {
  const key = formFieldKeys(schema).find((k) => errors[k]);
  if (key) root?.querySelector<HTMLElement>(`[data-field="${CSS.escape(key)}"] :is(input:not([aria-hidden]), textarea, button)`)?.focus();
}

const CHOICE_MAX = 6;
/** 紧凑模式里显示宽度超过这么多半角字（中日韩宽字算 2 个）的说明照常显示（短的只进悬停提示） */
const LONG_HELP = 60;
/** 文字的显示宽度：按字素量，东亚宽字与 emoji 算 2 个半角，其余算 1 个（和表格列宽同一套） */
export const helpWidth = (s: string): number => graphemes(s).reduce((n, g) => n + (WIDE.test(g) ? 2 : 1), 0);
const RADIO_MAX = 8;
const unitText = (u?: string) => (!u ? "" : u.startsWith("currency:") ? u.slice(9) : u === "percent" ? "%" : u);
/** 选项图片只认 https 地址（资产、会话工具结果里的图片由调用方换成地址后传进来） */
const imageOf = (o: FormOption) => (o["x-kumi-image"] && /^https:\/\//.test(o["x-kumi-image"]) ? o["x-kumi-image"] : undefined);

export function SchemaForm({ schema, value, onChange, errors = {}, readOnly, compact, idPrefix, onSubmit, autoFocus, className, pending = [], onPendingChange }: SchemaFormProps) {
  const auto = useId();
  const prefix = idPrefix ?? auto.replace(/:/g, "");
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) rootRef.current?.querySelector<HTMLElement>("input:not([aria-hidden]), textarea, button[role=radio][tabindex='0'], button[role=switch], button[role=combobox], button[role=checkbox]")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时聚焦一次
  }, []);
  const required = new Set(schema.required ?? []);
  return (
    <div ref={rootRef} data-schema-form className={cn("flex min-w-0 flex-col", compact ? "gap-2.5" : "gap-3.5", className)}>
      {formFieldKeys(schema).map((key) => (
        <FieldRow
          key={key}
          id={`${prefix}-${key}`}
          name={key}
          field={schema.properties[key]}
          required={required.has(key)}
          value={value[key]}
          error={formErrorText(errors[key])}
          readOnly={readOnly}
          compact={compact}
          onChange={(v) => {
            onChange({ ...value, [key]: v });
            if (pending.includes(key)) onPendingChange?.(pending.filter((k) => k !== key));
          }}
          onSubmit={onSubmit}
          pending={pending.includes(key)}
          onPending={
            onPendingChange && recommendedOf(schema.properties[key]) !== undefined
              ? (on) => {
                  if (on) {
                    const r = recommendedOf(schema.properties[key])!;
                    onChange({ ...value, [key]: Array.isArray(r) ? [...r] : r });
                    onPendingChange([...pending.filter((k) => k !== key), key]);
                  } else onPendingChange(pending.filter((k) => k !== key));
                }
              : undefined
          }
        />
      ))}
    </div>
  );
}

function FieldRow({
  id,
  name,
  field: f,
  required,
  value,
  error,
  readOnly,
  compact,
  onChange,
  onSubmit,
  pending,
  onPending,
}: {
  id: string;
  name: string;
  field: FormField;
  required: boolean;
  value: FormValue;
  error?: string;
  readOnly?: boolean;
  compact?: boolean;
  onChange: (v: FormValue) => void;
  onSubmit?: () => void;
  pending?: boolean;
  onPending?: (on: boolean) => void;
}) {
  const label = f.title?.trim() || readableKey(name);
  // 紧凑模式（提问卡）的短说明只进悬停提示；长的或多行的说明是要人看的内容（例如 Agent 把要确认的题目清单、页面结构写在这里，
  // 真实模型复测 2026-11-19：两次都写在选择题的说明里、卡上看不到），照常显示、保留换行
  const multiline = !!f.description?.includes("\n");
  const showHelp = !!f.description && (!compact || multiline || helpWidth(f.description) > LONG_HELP);
  const note = error ? `${id}-error` : showHelp ? `${id}-help` : undefined;
  const a11y = { "aria-required": required || undefined, "aria-invalid": error ? (true as const) : undefined, "aria-describedby": note };
  const labelEl = (
    <span className="flex min-w-0 items-center gap-1 text-ui font-medium text-ink" title={compact && !showHelp ? f.description : undefined}>
      <span className="min-w-0 truncate">{label}</span>
      {required ? (
        <span aria-hidden className="text-err-fg">
          *
        </span>
      ) : (
        // 「可选」只看 required（审计第 110 行）：不按标题文字认「（可选）」「(opcional)」；ask_user 的工具说明让模型不在 title 里写
        <span className="shrink-0 text-caption font-normal text-ink-3">{t("（可选）")}</span>
      )}
    </span>
  );
  const help = error ? <FieldError id={`${id}-error`}>{error}</FieldError> : showHelp ? <FieldDescription id={`${id}-help`} className={compact ? "break-words whitespace-pre-line" : undefined}>{f.description}</FieldDescription> : null;
  const enterSubmits = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && onSubmit && !isImeComposing(e)) {
      e.preventDefault();
      onSubmit();
    }
  };

  // 开关：标签在右边
  if (f.type === "boolean")
    return (
      <div className="flex flex-col gap-1" data-field={name}>
        <div className="flex items-center gap-2.5">
          <Switch id={id} {...a11y} checked={value === true} disabled={readOnly} onCheckedChange={(v) => onChange(v)} />
          <Label htmlFor={id} className="min-w-0">
            {labelEl}
          </Label>
        </div>
        {help}
      </div>
    );

  // 选项组（单选、多选）：fieldset + legend 做标签
  const opts = f.type === "array" ? optionsOf(f.items) : f.type === "string" ? optionsOf(f) : null;
  // 选择题（计划 M2-6）：推荐理由写在选项下面；「先按推荐，之后再看」
  const recommended = opts?.find((o) => o["x-kumi-recommended"] === true);
  // 理由开头又写了一遍推荐项的名字（任何语言的「推荐 X：」）就去掉，界面只写一次（真实模型走查 10、审计第 111 条；只认推荐项的名字，不认「推荐」字样）
  const reason = reasonWithoutOptionEcho(f.type === "string" || f.type === "array" ? f["x-kumi-reason"]?.trim() : undefined, recommended);
  const extras =
    reason || onPending ? (
      <div className="flex flex-col gap-1">
        {reason && (
          <p data-recommend-reason className="m-0 text-caption break-words text-ink-3">
            {recommended && f.type === "string" ? t("推荐「{option}」：{reason}", { option: recommended.title ?? readableKey(recommended.const), reason }) : t("推荐理由：{reason}", { reason })}
          </p>
        )}
        {/* 是一个操作（填入推荐、记为待定），不是又一个选项：做成按钮，不和选项一样用复选框（复测 P2：多选里它像第 15 个选项） */}
        {onPending && (
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-pending-option
              aria-pressed={pending === true}
              disabled={readOnly}
              onClick={() => onPending(pending !== true)}
              className={cn("max-w-full", pending === true && "border-accent-ink/30 bg-accent-soft text-accent-ink hover:bg-accent-soft")}
            >
              {pending === true && <Check aria-hidden className="size-3.5 shrink-0" />}
              <span className="min-w-0 truncate">{pending === true ? t("已按推荐，之后再看") : t("先按推荐，之后再看")}</span>
            </Button>
          </div>
        )}
      </div>
    ) : null;
  // 最多选 1 项的「多选」其实是单选（互斥的选项，乔布斯评审 P1-9）：用单选，值仍是只含一项的数组
  if (opts && f.type === "array" && f.maxItems === 1) {
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0" data-field={name}>
        <legend className="mb-1.5 p-0">{labelEl}</legend>
        <RadioOptions id={id} label={label} options={opts} value={typeof selected[0] === "string" ? selected[0] : ""} buttons={false} clearable={!required} readOnly={readOnly} a11y={a11y} onChange={(v) => onChange(v ? [v] : [])} />
        {extras}
        {help}
      </fieldset>
    );
  }
  if (opts && f.type === "array") {
    const selected = Array.isArray(value) ? value : [];
    const toggle = (v: string, on: boolean) => onChange(on ? [...selected.filter((x) => x !== v), v] : selected.filter((x) => x !== v));
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0" data-field={name} aria-describedby={note} aria-invalid={error ? true : undefined}>
        <legend className="mb-1.5 p-0">{labelEl}</legend>
        {opts.length > RADIO_MAX ? (
          <ChoiceList label={label} items={opts.map((o) => ({ id: o.const, label: o.title ?? readableKey(o.const), checked: selected.includes(o.const), disabled: readOnly }))} onToggle={toggle} />
        ) : (
          <div className="flex flex-col gap-1">
            {opts.map((o, i) => (
              <label key={o.const} className="flex min-w-0 cursor-pointer items-center gap-2 text-ui text-ink-2">
                <Checkbox id={i === 0 ? id : undefined} checked={selected.includes(o.const)} disabled={readOnly} onCheckedChange={(v) => toggle(o.const, v === true)} />
                <OptionLabel o={o} />
              </label>
            ))}
          </div>
        )}
        {extras}
        {help}
      </fieldset>
    );
  }
  if (opts) {
    const current = typeof value === "string" ? value : "";
    const widget = f.type === "string" ? f["x-kumi-widget"] : undefined;
    const buttons = widget === "choice" && opts.length <= CHOICE_MAX;
    // 「自己填」：选中它、或者值不是任何一个选项（已经填了文字）时出输入框
    const other = otherOptionOf(opts);
    const otherPicked = !!other && !!current && (current === other.const || !opts.some((o) => o.const === current));
    if (opts.length > RADIO_MAX && !buttons && !other)
      return (
        <div className="flex min-w-0 flex-col gap-1.5" data-field={name}>
          <Label htmlFor={id}>{labelEl}</Label>
          <Combobox
            id={id}
            aria-describedby={note}
            aria-invalid={error ? true : undefined}
            label={label}
            options={opts.map((o) => ({ value: o.const, label: o.title ?? readableKey(o.const) }))}
            value={current}
            onChange={(v) => onChange(v)}
            placeholder={t("请选择")}
            disabled={readOnly}
          />
          {extras}
          {help}
        </div>
      );
    return (
      <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0" data-field={name}>
        <legend className="mb-1.5 p-0">{labelEl}</legend>
        <RadioOptions id={id} label={label} options={opts} value={otherPicked ? other!.const : current} buttons={buttons} clearable={!required} readOnly={readOnly} a11y={a11y} onChange={onChange} />
        {otherPicked && (
          <Input
            data-other-input
            aria-label={other!.title ?? readableKey(other!.const)}
            value={current === other!.const ? "" : current}
            maxLength={OTHER_MAX}
            readOnly={readOnly}
            autoFocus={current === other!.const}
            autoComplete="off"
            placeholder={t("填写你自己的")}
            onChange={(e) => onChange(e.target.value.trim() ? e.target.value : other!.const)}
          />
        )}
        {extras}
        {help}
      </fieldset>
    );
  }

  const text = value === undefined || value === null ? "" : String(value);
  let control: ReactNode;
  if (f.type === "number" || f.type === "integer") {
    const unit = unitText(f["x-kumi-unit"]);
    if (f["x-kumi-widget"] === "slider" && f.minimum !== undefined && f.maximum !== undefined)
      control = (
        <div className="flex items-center gap-3">
          <input
            id={id}
            type="range"
            {...a11y}
            min={f.minimum}
            max={f.maximum}
            step={f.multipleOf ?? (f.type === "integer" ? 1 : "any")}
            value={text === "" ? f.minimum : text}
            disabled={readOnly}
            onChange={(e) => onChange(Number(e.target.value))}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-accent-ink"
          />
          <span className="w-16 shrink-0 text-right text-ui tabular-nums text-ink">
            {text === "" ? "–" : text}
            {unit && <span className="ml-0.5 text-caption text-ink-3">{unit}</span>}
          </span>
        </div>
      );
    else
      control = (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            {...a11y}
            value={text}
            readOnly={readOnly}
            inputMode={f.type === "integer" ? "numeric" : "decimal"}
            autoComplete="off"
            className="min-w-0 flex-1 tabular-nums"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={enterSubmits}
          />
          {unit && <span className="shrink-0 text-caption text-ink-3">{unit}</span>}
        </div>
      );
  } else if (f.type === "string" && f["x-kumi-widget"] === "textarea")
    control = (
      <Textarea
        id={id}
        {...a11y}
        value={text}
        rows={compact ? 2 : 3}
        readOnly={readOnly}
        className="max-h-48"
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit && !isImeComposing(e)) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
    );
  else {
    const format = f.type === "string" ? f.format : undefined;
    const type = format === "date" ? "date" : format === "date-time" ? "datetime-local" : format === "email" ? "email" : format === "uri" ? "url" : "text";
    control = (
      <Input id={id} type={type} {...a11y} value={format === "date-time" ? text.slice(0, 16) : text} readOnly={readOnly} autoComplete="off" onChange={(e) => onChange(e.target.value)} onKeyDown={enterSubmits} />
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-field={name}>
      <Label htmlFor={id}>{labelEl}</Label>
      {control}
      {help}
    </div>
  );
}

/** 选项：图片、标题、「推荐」标记；说明（选择题的预览数字）另起一行，可以换行 */
function OptionLabel({ o }: { o: FormOption }) {
  const img = imageOf(o);
  const recommended = o["x-kumi-recommended"] === true;
  return (
    <span className="flex min-w-0 items-center gap-2">
      {img && <img src={img} alt="" className="size-8 shrink-0 rounded-md border border-border-soft object-cover" />}
      <span className="flex min-w-0 flex-col">
        {/* 标题可以换行，不截断（走查 9：420 宽下「我们自己的表格（门店清单、活动表、销售流…」读不全） */}
        <span className="flex min-w-0 items-start gap-1.5">
          <span data-option-title className="min-w-0 break-words whitespace-normal">
            {o.title ?? readableKey(o.const)}
          </span>
          {recommended && (
            <span data-recommended className="mt-px shrink-0 rounded-xs bg-accent-soft px-1 text-caption font-medium text-accent-ink">
              {t("推荐")}
            </span>
          )}
        </span>
        {o.description && <span className="text-caption break-words whitespace-normal text-ink-3">{o.description}</span>}
      </span>
    </span>
  );
}

/** 单选：按钮组或一列单选项；方向键在选项间移动并选中（与原生单选一致）；可选字段再点一次已选的项就取消 */
function RadioOptions({
  id,
  label,
  options,
  value,
  buttons,
  clearable,
  readOnly,
  a11y,
  onChange,
}: {
  id: string;
  label: string;
  options: FormOption[];
  value: string;
  buttons: boolean;
  clearable?: boolean;
  readOnly?: boolean;
  a11y: Record<string, unknown>;
  onChange: (v: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const at = Math.max(0, options.findIndex((o) => o.const === value));
  const move = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d || readOnly) return;
    e.preventDefault();
    const next = (i + d + options.length) % options.length;
    onChange(options[next].const);
    ref.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[next]?.focus();
  };
  return (
    <div ref={ref} role="radiogroup" aria-label={label} {...a11y} className={cn(buttons ? "flex flex-wrap gap-1.5" : "flex flex-col gap-0.5")}>
      {options.map((o, i) => {
        const checked = o.const === value;
        return (
          <button
            key={o.const}
            id={i === 0 ? id : undefined}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-disabled={readOnly || undefined}
            tabIndex={i === at ? 0 : -1}
            onClick={() => !readOnly && onChange(checked && clearable ? "" : o.const)}
            onKeyDown={(e) => move(e, i)}
            title={checked && clearable ? t("再点一次取消选择") : undefined}
            className={cn(
              "relative hit-area min-w-0 outline-none transition-colors duration-fast focus-visible:shadow-focus",
              buttons
                ? cn("rounded-md border px-2.5 py-1 text-left text-ui", checked ? "border-accent-ink bg-accent-soft text-accent-ink" : "border-border-strong text-ink-2 hover:bg-hover")
                : cn("flex items-center gap-2 rounded-md px-1 py-1 text-left text-ui", checked ? "text-ink" : "text-ink-2 hover:bg-hover"),
            )}
          >
            {!buttons && (
              <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-full border", checked ? "border-ink" : "border-border-strong")}>
                {checked && <span className="size-2 rounded-full bg-ink" />}
              </span>
            )}
            <OptionLabel o={o} />
          </button>
        );
      })}
    </div>
  );
}
