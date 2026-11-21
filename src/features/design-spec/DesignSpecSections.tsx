import { useId, type ReactNode } from "react";
import { Ban, ImagePlus, Plus, Scale, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { balanceTo100, colorTotal, evenPercentages, normalizeHex, type DesignSpecColor, type DesignSpecFields, type DesignSpecFont } from "../../../shared/design-spec/schema.ts";
import { lightDark, onColorClass } from "./api";

/** 常用的字体名（字体名输入框的提示；可以填别的） */
const FONT_SUGGESTIONS = ["Noto Sans JP", "Noto Serif JP", "Zen Kaku Gothic New", "M PLUS Rounded 1c", "Noto Sans SC", "Inter", "Roboto", "Montserrat", "Poppins", "Playfair Display"];

export type Patch = (p: Partial<DesignSpecFields>) => void;
type SectionProps = { spec: DesignSpecFields; onPatch?: Patch };

/** 一节：标题 + 副标题 + 内容（读态与编辑态共用） */
export function SpecSection({ title, sub, children, id }: { title: string; sub?: string; children: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4 sm:p-5" data-ds-section={id}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h2 id={id} className="m-0 text-heading font-medium text-ink">
          {title}
        </h2>
        {sub && <span className="text-caption text-ink-3">{sub}</span>}
      </div>
      {children}
    </section>
  );
}

function Field({ label, htmlFor, children, error, hint }: { label: string; htmlFor?: string; children: ReactNode; error?: string | null; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-caption text-ink-2">
        {label}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="m-0 text-caption text-err-fg">
          {error}
        </p>
      ) : hint ? (
        <p className="m-0 text-caption text-ink-3">{hint}</p>
      ) : null}
    </div>
  );
}

// ── 01 标志 ──────────────────────────────────────────────────────────

/** Logo 在浅底 / 深底上的样子（编辑态即实时预览）；没有颜色时用界面的面色与墨色 */
function LogoTiles({ spec, logoUrl }: { spec: DesignSpecFields; logoUrl: string | null }) {
  const pal = lightDark(spec.colors);
  const word = spec.logoText || spec.brandName;
  const tiles = pal ? [pal.light, pal.dark] : [null, null];
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-ds-logo-tiles>
      {tiles.map((bg, i) => (
        <div
          key={i}
          className={cn("flex min-h-28 flex-col items-center justify-center gap-1 rounded-lg border border-border-soft px-5 py-6", !bg && (i === 0 ? "bg-surface text-ink" : "bg-ink text-ink-inverse"), bg && onColorClass(bg))}
          style={bg ? { background: bg } : undefined}
        >
          {logoUrl ? (
            <img src={logoUrl} alt={word || t("Logo")} className="max-h-12 max-w-[70%] object-contain" />
          ) : word ? (
            <span className="max-w-full truncate text-title font-bold tracking-tight">{word}</span>
          ) : (
            <span className="text-caption opacity-70">{t("还没有 Logo")}</span>
          )}
          {spec.logoTagline && <span className="max-w-full truncate text-micro tracking-widest uppercase opacity-70">{spec.logoTagline}</span>}
        </div>
      ))}
    </div>
  );
}

export function LogoSection({ spec, onPatch, logoUrl, onPickLogo, errors }: SectionProps & { logoUrl: string | null; onPickLogo?: () => void; errors?: { brand?: string | null } }) {
  const editing = !!onPatch;
  const ids = { brand: useId(), text: useId(), tagline: useId(), clear: useId(), min: useId() };
  const rules = spec.logoRules;
  const patchRules = (p: Partial<DesignSpecFields["logoRules"]>) => onPatch?.({ logoRules: { ...rules, ...p } });
  return (
    <SpecSection id="ds-logo" title={t("标志")} sub={t("Logo 与使用规则；落地页的网站图标默认用这里的 Logo")}>
      {editing && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Field label={t("品牌名（必填）")} htmlFor={ids.brand} error={errors?.brand}>
            <Input id={ids.brand} value={spec.brandName} aria-invalid={!!errors?.brand || undefined} onChange={(e) => onPatch!({ brandName: e.target.value })} data-ds-brand />
          </Field>
          <Field label={t("标志文字")} htmlFor={ids.text} hint={t("Logo 是文字时写它；纯图形的留空")}>
            <Input id={ids.text} value={spec.logoText ?? ""} onChange={(e) => onPatch!({ logoText: e.target.value })} />
          </Field>
          <Field label={t("标志附文")} htmlFor={ids.tagline}>
            <Input id={ids.tagline} value={spec.logoTagline ?? ""} onChange={(e) => onPatch!({ logoTagline: e.target.value })} />
          </Field>
          <Field label={t("Logo 图片")}>
            <div className="flex items-center gap-2">
              {logoUrl ? <img src={logoUrl} alt="" className="size-8 shrink-0 rounded-md border border-border-soft bg-surface-2 object-contain" /> : null}
              <Button variant="secondary" size="sm" onClick={onPickLogo} data-ds-pick-logo>
                <ImagePlus />
                {logoUrl ? t("换一张") : t("选择图片")}
              </Button>
              {logoUrl && (
                <Button variant="ghost" size="sm" onClick={() => onPatch!({ logoImageAssetId: undefined })}>
                  {t("移除")}
                </Button>
              )}
            </div>
          </Field>
        </div>
      )}
      <LogoTiles spec={spec} logoUrl={logoUrl} />
      {(editing || rules.clearSpace || rules.minSize) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(editing || rules.clearSpace) && (
            <GuideBox title={t("留白")} htmlFor={ids.clear}>
              {editing ? <Textarea id={ids.clear} rows={2} value={rules.clearSpace ?? ""} placeholder={t("例：四周留出字高 1 倍的空白")} onChange={(e) => patchRules({ clearSpace: e.target.value })} /> : rules.clearSpace}
            </GuideBox>
          )}
          {(editing || rules.minSize) && (
            <GuideBox title={t("最小尺寸")} htmlFor={ids.min}>
              {editing ? <Textarea id={ids.min} rows={2} value={rules.minSize ?? ""} placeholder={t("例：屏幕上宽度不小于 88px；印刷不小于 20mm")} onChange={(e) => patchRules({ minSize: e.target.value })} /> : rules.minSize}
            </GuideBox>
          )}
        </div>
      )}
      {(editing || rules.donts.length > 0) && (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-caption font-medium text-ink-2">{t("不要这样用")}</h3>
          {editing ? (
            <>
              {rules.donts.map((d, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Ban aria-hidden className="size-3.5 shrink-0 text-err-fg" />
                  <Input value={d} aria-label={t("第 {n} 条", { n: i + 1 })} onChange={(e) => patchRules({ donts: rules.donts.map((x, j) => (j === i ? e.target.value : x)) })} />
                  <Button variant="ghost" size="icon-sm" aria-label={t("删掉这一条")} onClick={() => patchRules({ donts: rules.donts.filter((_, j) => j !== i) })}>
                    <X />
                  </Button>
                </div>
              ))}
              <div>
                <Button variant="ghost" size="sm" disabled={rules.donts.length >= 8} onClick={() => patchRules({ donts: [...rules.donts, ""] })} data-ds-add-dont>
                  <Plus />
                  {t("加一条")}
                </Button>
              </div>
            </>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {rules.donts.map((d, i) => (
                <li key={i} className="flex items-start gap-2 text-ui text-ink-2">
                  <Ban aria-hidden className="mt-0.5 size-3.5 shrink-0 text-err-fg" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{d}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </SpecSection>
  );
}

function GuideBox({ title, children, htmlFor }: { title: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border-soft p-3">
      <Label htmlFor={htmlFor} className="text-caption font-medium text-ink-2">
        {title}
      </Label>
      <div className="text-ui whitespace-pre-line text-ink-2 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

// ── 02 色彩 ──────────────────────────────────────────────────────────

/** 占比条 + 图例（编辑态即实时预览） */
function RatioBar({ colors }: { colors: DesignSpecColor[] }) {
  const segs = colors.map((c) => ({ ...c, hex: normalizeHex(c.hex) })).filter((c) => c.hex && c.percentage > 0) as (DesignSpecColor & { hex: string })[];
  if (!segs.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-7 overflow-hidden rounded-md border border-border-soft" role="img" aria-label={joinList(segs.map((s) => `${s.name || s.hex} ${s.percentage}%`))} data-ds-ratio>
        {segs.map((s, i) => (
          <div key={i} className={cn("flex min-w-0 items-center justify-center text-micro font-medium tabular-nums", onColorClass(s.hex))} style={{ width: `${s.percentage}%`, background: s.hex }}>
            {s.percentage >= 6 ? `${s.percentage}%` : ""}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-3">
        {segs.map((s, i) => (
          <span key={i} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-xs border border-border-soft" style={{ background: s.hex }} />
            {s.name || s.hex} · {s.percentage}%
          </span>
        ))}
      </div>
    </div>
  );
}

export function ColorSection({ spec, onPatch, showErrors }: SectionProps & { showErrors?: boolean }) {
  const editing = !!onPatch;
  const total = colorTotal(spec.colors);
  const bad = spec.colors.length > 0 && total !== 100;
  const update = (i: number, p: Partial<DesignSpecColor>) => onPatch?.({ colors: spec.colors.map((c, j) => (j === i ? { ...c, ...p } : c)) });
  return (
    <SpecSection id="ds-colors" title={t("色彩")} sub={t("占比决定主题里 brand-1…N 的顺序与主色；CTA 色（名称或用途写了 CTA / 按钮）是强调色")}>
      {editing ? (
        <div className="flex flex-col gap-2" data-ds-color-rows>
          {spec.colors.map((c, i) => {
            const hex = normalizeHex(c.hex);
            return (
              <div key={i} className="flex flex-wrap items-center gap-2" data-ds-color-row={i}>
                <input
                  type="color"
                  aria-label={t("选颜色")}
                  value={hex ? hex.toLowerCase() : undefined}
                  onChange={(e) => update(i, { hex: e.target.value.toUpperCase() })}
                  className="relative hit-area size-8 shrink-0 cursor-pointer rounded-md border border-border-soft bg-surface p-0.5"
                />
                <Input className="w-28 shrink-0 font-mono text-caption" value={c.hex} placeholder="#RRGGBB" aria-label={t("色值")} aria-invalid={!hex || undefined} onChange={(e) => update(i, { hex: e.target.value })} />
                <Input className="min-w-32 flex-1" value={c.name} placeholder={t("名称，例：品牌主色")} aria-label={t("名称")} onChange={(e) => update(i, { name: e.target.value })} />
                <Input className="min-w-40 flex-[2]" value={c.usage} placeholder={t("用途，例：CTA 按钮 / 价格")} aria-label={t("用途")} onChange={(e) => update(i, { usage: e.target.value })} />
                <div className="relative w-20 shrink-0">
                  <PercentInput value={c.percentage} onChange={(v) => update(i, { percentage: v })} label={t("{name}的占比", { name: c.name || c.hex || t("这个颜色") })} />
                </div>
                <Button variant="ghost" size="icon-sm" aria-label={t("删掉这个颜色")} onClick={() => onPatch!({ colors: spec.colors.filter((_, j) => j !== i) })}>
                  <Trash2 />
                </Button>
                {!hex && <p className="m-0 w-full text-caption text-err-fg">{t("色值要是 #RRGGBB；不改的话保存时这一行会被去掉")}</p>}
              </div>
            );
          })}
          {spec.colors.length === 0 && <p className="m-0 text-caption text-ink-3">{t("还没有颜色。一般 5–8 个：主色、CTA 色、文字、底色、边框……")}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="ghost" size="sm" disabled={spec.colors.length >= 12} onClick={() => onPatch!({ colors: [...spec.colors, { name: "", hex: "", usage: "", percentage: 0 }] })} data-ds-add-color>
              <Plus />
              {t("加一个颜色")}
            </Button>
            {bad && (
              <>
                <Button variant="ghost" size="sm" onClick={() => onPatch!({ colors: balanceTo100(spec.colors) })} data-ds-balance>
                  <Scale />
                  {t("补齐到 100%")}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => onPatch!({ colors: spec.colors.map((c, i) => ({ ...c, percentage: evenPercentages(spec.colors.length)[i]! })) })}>
                  {t("平均分配")}
                </Button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-3" data-ds-swatches>
          {spec.colors.map((c, i) => (
            <div key={`${i}-${c.hex}`} className="flex flex-col overflow-hidden rounded-md border border-border-soft">
              <div className={cn("flex h-16 items-end px-2.5 py-1.5 font-mono text-micro font-medium", onColorClass(c.hex))} style={{ background: c.hex }}>
                {c.hex}
              </div>
              <div className="flex flex-col gap-0.5 px-2.5 py-2">
                <span className="truncate text-caption font-medium text-ink" title={c.name}>
                  {c.name || c.hex}
                </span>
                {c.usage && <span className="line-clamp-2 text-micro text-ink-3">{c.usage}</span>}
                <span className="text-micro font-medium text-ink-2 tabular-nums">{c.percentage}%</span>
              </div>
            </div>
          ))}
        </div>
      )}
      {spec.colors.length > 0 && (
        <p role={bad && showErrors ? "alert" : undefined} className={cn("m-0 text-caption tabular-nums", bad ? "text-err-fg" : "text-ink-3")} data-ds-total>
          {bad ? t("占比合计 {n}%，要正好是 100% 才能保存", { n: total }) : t("占比合计 100%")}
        </p>
      )}
      <RatioBar colors={spec.colors} />
    </SpecSection>
  );
}

function PercentInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <>
      <Input
        type="number"
        min={0}
        max={100}
        step={1}
        inputMode="numeric"
        className="pr-6 text-right tabular-nums"
        value={Number.isFinite(value) ? value : 0}
        aria-label={label}
        onChange={(e) => onChange(Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))))}
      />
      <span aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-caption text-ink-3">
        %
      </span>
    </>
  );
}

// ── 03 字体 ──────────────────────────────────────────────────────────

export function FontSection({ spec, onPatch }: SectionProps) {
  const editing = !!onPatch;
  const listId = useId();
  const update = (i: number, p: Partial<DesignSpecFont>) => onPatch?.({ fonts: spec.fonts.map((f, j) => (j === i ? { ...f, ...p } : f)) });
  return (
    <SpecSection id="ds-fonts" title={t("section::字体")} sub={t("套用到落地页时：Google 字体目录里有的自动声明；没有的会提示没找到")}>
      {editing ? (
        <div className="flex flex-col gap-2" data-ds-font-rows>
          <datalist id={listId}>
            {FONT_SUGGESTIONS.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          {spec.fonts.map((f, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2" data-ds-font-row={i}>
              <Input className="w-32 shrink-0" value={f.role} placeholder={t("角色，例：标题")} aria-label={t("字体角色")} onChange={(e) => update(i, { role: e.target.value })} />
              <Input className="min-w-40 flex-1" list={listId} value={f.family} placeholder={t("字体名，例：Noto Sans JP")} aria-label={t("字体名")} onChange={(e) => update(i, { family: e.target.value })} />
              <Input className="min-w-40 flex-1" value={f.note ?? ""} placeholder={t("说明，例：700 字重")} aria-label={t("字体说明")} onChange={(e) => update(i, { note: e.target.value })} />
              <Button variant="ghost" size="icon-sm" aria-label={t("删掉这个字体")} onClick={() => onPatch!({ fonts: spec.fonts.filter((_, j) => j !== i) })}>
                <Trash2 />
              </Button>
            </div>
          ))}
          {spec.fonts.length === 0 && <p className="m-0 text-caption text-ink-3">{t("还没有字体。一般写标题与正文两种。")}</p>}
          <div>
            <Button variant="ghost" size="sm" disabled={spec.fonts.length >= 8} onClick={() => onPatch!({ fonts: [...spec.fonts, { role: "", family: "" }] })} data-ds-add-font>
              <Plus />
              {t("加一个字体")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {spec.fonts.map((f, i) => (
            <div key={i} className="flex min-w-0 flex-col gap-1 rounded-md border border-border-soft px-3 py-2.5">
              {f.role && <span className="text-micro text-ink-3">{f.role}</span>}
              <span className="truncate text-title-sm text-ink" style={{ fontFamily: `"${f.family.replace(/"/g, "")}", sans-serif` }} title={f.family}>
                {f.family || "—"}
              </span>
              {f.note && <span className="text-caption text-ink-3">{f.note}</span>}
            </div>
          ))}
        </div>
      )}
    </SpecSection>
  );
}

// ── 04 图片风格、语气与禁用 ───────────────────────────────────────────

export function TextSection({ id, title, sub, value, placeholder, onChange }: { id: string; title: string; sub: string; value: string | undefined; placeholder: string; onChange?: (v: string) => void }) {
  const fid = useId();
  return (
    <SpecSection id={id} title={title} sub={sub}>
      {onChange ? (
        <Textarea id={fid} aria-label={title} rows={4} value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <p className="m-0 text-ui whitespace-pre-line text-ink [overflow-wrap:anywhere]">{value}</p>
      )}
    </SpecSection>
  );
}
