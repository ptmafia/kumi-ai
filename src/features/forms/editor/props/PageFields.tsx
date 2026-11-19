import { useId } from "react";
import { ImageUrlInput } from "@/features/images/ImageUrlInput";
import { isImageAssetUrl } from "../../../../../shared/images.ts";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { BLOCK_DEFAULTS, ensureTexts, newId, pageTexts, type Ending, type FormDef, type LText, type Locale, type TextBlock, type Welcome } from "../../../../../shared/forms/form.ts";
import { TEXT_SWATCHES } from "../../../../../shared/forms/themes.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented } from "@/components/ui/segmented";
import { Pick } from "@/components/Field";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { LTextField, PropRow, SectionTitle, SwitchField } from "../fields";

type Page = Welcome | Ending;

// 图片：https 外链或资产库里的图（/api/files/…，填写页由服务端改写成表单自己的同源地址）
const isHttps = (v: string | null | undefined): boolean => !!v && (/^https:\/\/\S+$/i.test(v.trim()) || isImageAssetUrl(v));
const SIZES: { value: TextBlock["size"]; label: () => string }[] = [
  { value: "lg", label: () => t("text-size::大字") },
  { value: "md", label: () => t("text-size::中字") },
  { value: "sm", label: () => t("text-size::小字") },
];

/**
 * 开始页 / 结束页的展示块（照 survey-form PagePanel）：图片（https）与位置、多段文字（大 / 中 / 小，可设颜色）、
 * 开始按钮文字（开始页）、优惠码、按钮（结束页，跳到 https 链接）、按钮下注释。填写端按这个顺序显示。
 * 切到别的语言时只填译文；增删、排序、图片和链接在默认语言下改。
 */
export function PageFields({
  page,
  kind,
  form,
  locale,
  translating,
  disabled,
  edit,
}: {
  page: Page;
  kind: "welcome" | "ending";
  form: FormDef;
  locale: Locale;
  translating: boolean;
  disabled: boolean;
  edit: (fn: (p: Page) => void, key?: string) => void;
}) {
  const imgId = useId();
  const codeId = useId();
  const urlId = useId();
  const structural = disabled || translating;
  const texts = pageTexts(page);
  const ending = kind === "ending" ? (page as Ending) : null;
  const welcome = kind === "welcome" ? (page as Welcome) : null;
  const changeTexts = (fn: (list: TextBlock[]) => void, key?: string) => edit((p) => fn(ensureTexts(p)), key);
  const copy = (v: LText): LText => ({ ...v });
  const lt = (label: string, value: LText | undefined, onChange: (v: LText) => void, key: string, multiline = false) => (
    <LTextField label={label} value={value} locale={locale} defaultLocale={form.defaultLocale} disabled={disabled} multiline={multiline} onChange={onChange} key={key} />
  );

  return (
    <div className="flex flex-col gap-4" data-page-fields={kind}>
      {!translating && (
        <div className="flex flex-col gap-1.5">
          <PropRow label={t("图片")} htmlFor={imgId}>
            <ImageUrlInput id={imgId} value={page.image ?? ""} disabled={structural} invalid={!!page.image && !isHttps(page.image)} onChange={(v) => edit((p) => void (p.image = v || null), "image")} />
          </PropRow>
          <p className={cn("m-0 text-micro", page.image && !isHttps(page.image) ? "text-err-fg" : "text-ink-3")}>
            {page.image && !isHttps(page.image) ? t("只支持 https 开头的图片地址或资产库里的图") : kind === "ending" ? t("设了图片就替换默认的对勾") : t("显示在开始页顶上")}
          </p>
          {isHttps(page.image) && (
            <PropRow label={t("图片位置")}>
              <Segmented
                aria-label={t("图片位置")}
                value={page.imageLayout ?? "top"}
                onChange={(v) => !structural && edit((p) => void (v === "top" ? delete p.imageLayout : (p.imageLayout = v)))}
                options={[
                  { value: "top", label: t("文字上方") },
                  { value: "side", label: t("左右分栏") },
                ]}
              />
            </PropRow>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <SectionTitle>{t("文字")}</SectionTitle>
        {texts.length === 0 && <p className="m-0 text-caption text-ink-3">{t("还没有文字。")}</p>}
        {texts.map((b, i) => (
          // key 用序号：旧格式的两段文字（id title / message）第一次编辑时会落成新 id 的文字列表，按 id 会整块重挂、输入框丢焦点
          <div key={i} data-page-text={i} className="flex flex-col gap-1.5 rounded-lg border border-border-soft p-2">
            {!translating && (
              <div className="flex items-center gap-1">
                <div className="w-24 shrink-0">
                  <Pick label={t("字号")} value={b.size} disabled={structural} options={SIZES.map((x) => ({ value: x.value, label: x.label() }))} onChange={(v) => changeTexts((list) => void (list[i]!.size = v as TextBlock["size"]))} />
                </div>
                <TextColor value={b.color ?? null} accent={form.theme.accent} disabled={structural} onChange={(c) => changeTexts((list) => void (list[i]!.color = c))} />
                <span className="flex-1" />
                <Button size="icon-sm" variant="ghost" aria-label={t("上移")} disabled={structural || i === 0} onClick={() => changeTexts((list) => void ([list[i - 1], list[i]] = [list[i]!, list[i - 1]!]))}>
                  <ArrowUp />
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={t("下移")} disabled={structural || i === texts.length - 1} onClick={() => changeTexts((list) => void ([list[i + 1], list[i]] = [list[i]!, list[i + 1]!]))}>
                  <ArrowDown />
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={t("删除这段文字")} disabled={structural} onClick={() => changeTexts((list) => void list.splice(i, 1))}>
                  <X />
                </Button>
              </div>
            )}
            {lt(t("第 {n} 段", { n: i + 1 }), b.text, (v) => changeTexts((list) => void (list[i]!.text = v), `text:${i}:${locale}`), `t-${i}`, b.size !== "lg")}
          </div>
        ))}
        {!translating && (
          <div className="flex flex-wrap gap-1">
            {SIZES.map((x) => (
              <Button key={x.value} size="sm" variant="ghost" disabled={structural} onClick={() => changeTexts((list) => void list.push({ id: newId("t"), size: x.value, text: { [form.defaultLocale]: "" } }))}>
                <Plus />
                {x.label()}
              </Button>
            ))}
          </div>
        )}
      </div>

      {welcome && lt(t("开始按钮的文字"), welcome.startLabel, (v) => edit((p) => void ((p as Welcome).startLabel = v), `start:${locale}`), "start")}

      <div className="flex flex-col gap-2">
        {!translating && <SwitchField label={t("优惠码")} hint={t("填写者可以一键复制")} checked={!!page.coupon} disabled={structural} onChange={(v) => edit((p) => void (p.coupon = v ? { label: copy(BLOCK_DEFAULTS.couponLabel), code: "THANKS10" } : null))} />}
        {page.coupon && (
          <>
            {lt(t("优惠码前的文字"), page.coupon.label, (v) => edit((p) => void (p.coupon && (p.coupon.label = v)), `coupon:${locale}`), "coupon-label")}
            {!translating && (
              <PropRow label={t("优惠码")} htmlFor={codeId}>
                <Input id={codeId} className="font-mono" value={page.coupon.code} disabled={structural} onChange={(e) => edit((p) => void (p.coupon && (p.coupon.code = e.target.value.slice(0, 60))), "coupon-code")} />
              </PropRow>
            )}
          </>
        )}
      </div>

      {ending && (
        <div className="flex flex-col gap-2">
          {!translating && <SwitchField label={t("按钮")} hint={t("点了在新窗口打开链接，例如回到商品页")} checked={!!ending.button} disabled={structural} onChange={(v) => edit((p) => void ((p as Ending).button = v ? { label: copy(BLOCK_DEFAULTS.buttonLabel), url: "" } : null))} />}
          {ending.button && (
            <>
              {lt(t("按钮文字"), ending.button.label, (v) => edit((p) => void ((p as Ending).button && ((p as Ending).button!.label = v)), `btn:${locale}`), "btn-label")}
              {!translating && (
                <>
                  <PropRow label={t("按钮链接")} htmlFor={urlId}>
                    <Input id={urlId} placeholder="https://" value={ending.button.url} disabled={structural} aria-invalid={(!!ending.button.url && !isHttps(ending.button.url)) || undefined} onChange={(e) => edit((p) => void ((p as Ending).button && ((p as Ending).button!.url = e.target.value.trim())), "btn-url")} />
                  </PropRow>
                  {!isHttps(ending.button.url) && <p className="m-0 text-micro text-ink-3">{t("填好 https 链接后，填写页才会显示按钮。")}</p>}
                </>
              )}
            </>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2">
        {!translating && <SwitchField label={t("按钮下注释")} hint={t("如使用条件、有效期")} checked={!!page.note} disabled={structural} onChange={(v) => edit((p) => void (p.note = v ? copy(BLOCK_DEFAULTS.note) : null))} />}
        {page.note && lt(t("注释"), page.note, (v) => edit((p) => void (p.note = v), `note:${locale}`), "note", true)}
      </div>
    </div>
  );
}

/** 文字颜色：默认 / 强调色 / 几种固定色 */
function TextColor({ value, accent, disabled, onChange }: { value: string | null; accent: string; disabled: boolean; onChange: (c: string | null) => void }) {
  const fill = (c: string | null) => (c === "accent" ? accent : (c ?? undefined));
  const name = (c: string | null) => (c === null ? t("默认") : c === "accent" ? t("强调色") : c);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={t("文字颜色：{c}", { c: name(value) })} disabled={disabled} className="relative hit-area flex size-6 shrink-0 items-center justify-center rounded-full border border-border-strong text-micro text-ink-3 outline-none focus-visible:shadow-focus disabled:opacity-60" style={{ background: fill(value) }}>
          {value === null && "A"}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto gap-1.5 p-2">
        {TEXT_SWATCHES.map((c) => (
          <button
            key={c ?? "default"}
            type="button"
            aria-label={name(c)}
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={cn("relative hit-area flex size-7 items-center justify-center rounded-full border text-micro text-ink-3 outline-none focus-visible:shadow-focus", value === c ? "border-ink" : "border-border-soft")}
            style={{ background: fill(c) }}
          >
            {c === null && "A"}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}
