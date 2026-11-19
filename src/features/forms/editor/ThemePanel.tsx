import { useId } from "react";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { showsDescription, type Theme } from "../../../../shared/forms/form.ts";
import { ACCENT_PRESETS, HEX_COLOR } from "../../../../shared/forms/themes.ts";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { updateForm } from "./ops";
import { PropRow, SectionTitle, SwitchField } from "./fields";
import type { FormEditor } from "./useFormEditor";

/**
 * 「外观」页（照 survey-form ThemePanel）：作用于整份表单。强调色（预设 + 自定义 #RRGGBB）、圆角、进度条 / 步数 / 说明 / 题号、
 * 单选后自动跳题、语言切换、「由 Kumi 提供」。改了预览当场跟着变。
 */
export function ThemePanel({ editor }: { editor: FormEditor }) {
  const theme = editor.value!.theme;
  const disabled = editor.readOnly;
  const set = <K extends keyof Theme>(k: K, v: Theme[K], key?: string) => editor.update((f) => updateForm(f, (d) => void (d.theme[k] = v)), key);
  const hexId = useId();
  const fontId = useId();
  const hexOk = HEX_COLOR.test(theme.accent);
  return (
    <div className="flex flex-col gap-4" data-theme-panel>
      <p className="m-0 text-caption text-ink-3">{t("外观作用于整份表单，预览当场跟着变。")}</p>
      <div className="flex flex-col gap-2">
        <SectionTitle>{t("强调色")}</SectionTitle>
        <div role="radiogroup" aria-label={t("强调色")} className="flex flex-wrap gap-1.5">
          {ACCENT_PRESETS.map((c) => {
            const on = theme.accent.toLowerCase() === c.toLowerCase();
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={c}
                disabled={disabled}
                data-accent={c}
                onClick={() => set("accent", c)}
                className="relative hit-area flex size-7 items-center justify-center rounded-full border border-border-soft outline-none transition-shadow duration-fast ease-standard focus-visible:shadow-focus disabled:opacity-60"
                style={{ background: c }}
              >
                {on && <Check aria-hidden className="size-3.5 text-ink-inverse" />}
              </button>
            );
          })}
        </div>
        <PropRow label={t("自定义")} htmlFor={hexId}>
          <div className="flex items-center gap-2">
            <span aria-hidden className={cn("size-6 shrink-0 rounded-md border border-border-soft")} style={{ background: hexOk ? theme.accent : undefined }} />
            <Input id={hexId} className="font-mono text-caption" value={theme.accent} disabled={disabled} aria-invalid={!hexOk || undefined} onChange={(e) => set("accent", e.target.value.trim(), "accent")} />
          </div>
        </PropRow>
        {!hexOk && <p className="m-0 text-micro text-err-fg">{t("请填 #RRGGBB 格式的颜色值")}</p>}
      </div>
      <div className="flex flex-col gap-2">
        <SectionTitle>{t("页面")}</SectionTitle>
        <ColorField label={t("背景色")} hint={t("留空 = 白色（跟随填写者的明暗模式）")} value={theme.background} disabled={disabled} onChange={(v) => set("background", v, "background")} />
        <ColorField label={t("文字色")} hint={t("留空 = 默认深灰")} value={theme.foreground} disabled={disabled} onChange={(v) => set("foreground", v, "foreground")} />
        <PropRow label={t("字体")} htmlFor={fontId}>
          <Input id={fontId} value={theme.fontFamily ?? ""} placeholder={t("系统默认")} disabled={disabled} onChange={(e) => set("fontFamily", e.target.value || undefined, "font")} />
        </PropRow>
        <p className="m-0 text-micro text-ink-3">{t("填 CSS 字体名，如 Noto Sans JP；填写者电脑上没有这个字体时用系统字体。")}</p>
      </div>
      <div className="flex flex-col gap-2">
        <SectionTitle>{t("圆角")}</SectionTitle>
        <Segmented
          aria-label={t("圆角")}
          value={theme.radius}
          onChange={(v) => !disabled && set("radius", v)}
          options={[
            { value: "none", label: t("radius::直角") },
            { value: "md", label: t("radius::标准") },
            { value: "lg", label: t("radius::圆润") },
            { value: "pill", label: t("radius::胶囊") },
          ]}
        />
      </div>
      {/* 照 survey-form 1.13：分成表单整体 / 步骤通用 / 题目通用三组；表单、步骤、题目的说明分开显示或隐藏（内容保留） */}
      <div className="flex flex-col gap-3">
        <SectionTitle>{t("表单整体")}</SectionTitle>
        <SwitchField label={t("表单标题")} hint={t("关掉后每一步都不显示表单标题，内容保留")} checked={theme.showFormTitle !== false} disabled={disabled} onChange={(v) => set("showFormTitle", v)} />
        <SwitchField label={t("表单说明")} hint={t("第 1 步标题下面那段")} checked={showsDescription(theme, "form")} disabled={disabled} onChange={(v) => set("showFormDescription", v)} />
        <SwitchField label={t("进度条")} checked={theme.showProgress} disabled={disabled} onChange={(v) => set("showProgress", v)} />
        <SwitchField label={t("表单上的语言切换")} hint={t("启用了多种语言时才显示")} checked={theme.showLanguageSwitcher} disabled={disabled} onChange={(v) => set("showLanguageSwitcher", v)} />
        <SwitchField label={t("底部「由 Kumi 提供」")} checked={theme.showBranding} disabled={disabled} onChange={(v) => set("showBranding", v)} />
      </div>
      <div className="flex flex-col gap-3">
        <SectionTitle>{t("步骤通用")}</SectionTitle>
        <SwitchField label={t("步骤标题")} checked={theme.showStepTitle !== false} disabled={disabled} onChange={(v) => set("showStepTitle", v)} />
        <SwitchField label={t("步骤说明")} checked={showsDescription(theme, "step")} disabled={disabled} onChange={(v) => set("showStepDescription", v)} />
        <SwitchField label={t("「第 1 步，共 3 步」")} hint={t("有多个步骤时才显示")} checked={theme.showStepCount !== false} disabled={disabled} onChange={(v) => set("showStepCount", v)} />
      </div>
      <div className="flex flex-col gap-3">
        <SectionTitle>{t("题目通用")}</SectionTitle>
        <SwitchField label={t("题目说明")} hint={t("题目下面的灰色小字")} checked={showsDescription(theme, "question")} disabled={disabled} onChange={(v) => set("showQuestionDescription", v)} />
        <SwitchField label={t("题号")} hint={t("按填写者实际走过的步骤数，被跳过的题不占号")} checked={theme.showNumbers} disabled={disabled} onChange={(v) => set("showNumbers", v)} />
        <SwitchField label={t("单选后自动跳到下一题")} hint={t("选了要补充填写的选项时不跳")} checked={theme.autoAdvance !== false} disabled={disabled} onChange={(v) => set("autoAdvance", v)} />
      </div>
    </div>
  );
}

/** 可留空的颜色（空 = 用默认值）：色块 + #RRGGBB 输入 + 清空 */
function ColorField({ label, hint, value, disabled, onChange }: { label: string; hint: string; value: string | undefined; disabled: boolean; onChange: (v: string | undefined) => void }) {
  const id = useId();
  const ok = !value || HEX_COLOR.test(value);
  return (
    <div className="flex flex-col gap-1">
      <PropRow label={label} htmlFor={id}>
        <div className="flex items-center gap-2">
          <span aria-hidden className="size-6 shrink-0 rounded-md border border-border-soft" style={{ background: value && ok ? value : undefined }} />
          <Input id={id} className="font-mono text-caption" placeholder={t("默认")} value={value ?? ""} disabled={disabled} aria-invalid={!ok || undefined} onChange={(e) => onChange(e.target.value.trim() || undefined)} />
          {value && (
            <Button size="icon-sm" variant="ghost" aria-label={t("恢复默认")} disabled={disabled} onClick={() => onChange(undefined)}>
              <X />
            </Button>
          )}
        </div>
      </PropRow>
      <p className={cn("m-0 text-micro", ok ? "text-ink-3" : "text-err-fg")}>{ok ? hint : t("请填 #RRGGBB 格式的颜色值")}</p>
    </div>
  );
}
