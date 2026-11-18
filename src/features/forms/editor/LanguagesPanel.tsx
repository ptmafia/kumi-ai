import { useState } from "react";
import { toast } from "sonner";
import { Languages, Sparkles, X } from "lucide-react";
import { LOCALE_NAMES, LOCALES, type Locale } from "../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { Pick } from "@/components/Field";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { missingTranslations } from "../model";
import { translateForm } from "../api";
import { updateForm } from "./ops";
import { SectionTitle } from "./fields";
import type { FormEditor } from "./useFormEditor";

/** 把某门语言的译文从整份表单里清掉（移除语言时；以后再加不会冒出过期译文） */
function stripLocale(node: unknown, l: Locale): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return node.forEach((n) => stripLocale(n, l));
  const o = node as Record<string, unknown>;
  if (typeof o[l] === "string") delete o[l];
  Object.values(o).forEach((v) => stripLocale(v, l));
}

/**
 * 「语言」页（照 survey-form LanguagePanel）：已启用的语言与翻译进度、默认语言、切到某门语言填译文、移除（⌘Z 能撤回）；
 * 加一门语言时可以一键 AI 翻译（POST /forms/:id/translate，一次性模型调用；先把没存的改动存掉，翻译期间编辑器只读）。
 */
export function LanguagesPanel({ editor, formId }: { editor: FormEditor; formId: string }) {
  const form = editor.value!;
  const disabled = editor.readOnly;
  const rows = missingTranslations(form);
  const addable = LOCALES.filter((l) => !form.locales.includes(l));
  const [adding, setAdding] = useState<Locale | "">(addable[0] ?? "");
  const [busy, setBusy] = useState<Locale | null>(null);
  const pickAdd = adding && addable.includes(adding) ? adding : (addable[0] ?? "");

  const aiTranslate = async (l: Locale) => {
    setBusy(l);
    try {
      await editor.draft.flush();
      editor.setAiRunning(true);
      const r = await translateForm(formId, [l]);
      await editor.reload();
      if (r.missing > 0) toast.warning(t("译好了 {n} 段，还有 {m} 段没译出来，可以手动补", { n: r.translated, m: r.missing }));
      else toast.success(t("已用 AI 译成{lang}：{n} 段", { lang: LOCALE_NAMES[l], n: r.translated }));
    } catch (e) {
      toast.error(t("AI 翻译没成功：{error}", { error: (e as Error).message }), { description: t("语言已经加上，可以切过去手动填译文，或稍后再试。") });
    } finally {
      editor.setAiRunning(false);
      setBusy(null);
    }
  };
  const addLocale = (l: Locale, ai: boolean) => {
    editor.update((f) => updateForm(f, (d) => void (d.locales = [...d.locales, l])));
    if (ai) void aiTranslate(l);
  };
  const remove = (l: Locale) => {
    editor.update((f) =>
      updateForm(f, (d) => {
        d.locales = d.locales.filter((x) => x !== l);
        stripLocale(d.title, l);
        stripLocale(d.description, l);
        stripLocale(d.steps, l);
        stripLocale(d.endings, l);
        stripLocale(d.welcome, l);
      }),
    );
    if (editor.locale === l) editor.setEditLocale(null);
    toast(t("已移除{lang}", { lang: LOCALE_NAMES[l] }), { action: { label: t("撤销"), onClick: () => void editor.undo() } });
  };

  return (
    <div className="flex flex-col gap-4" data-languages-panel>
      <p className="m-0 text-caption text-ink-3">{t("填写者按浏览器语言看到对应的版本；缺译文的地方显示默认语言。")}</p>
      <div className="flex flex-col gap-2">
        <SectionTitle>{t("默认语言")}</SectionTitle>
        <Pick
          label={t("默认语言")}
          value={form.defaultLocale}
          disabled={disabled}
          options={form.locales.map((l) => ({ value: l, label: LOCALE_NAMES[l] }))}
          onChange={(v) => editor.update((f) => updateForm(f, (d) => void ((d.defaultLocale = v as Locale), (d.locales = [v as Locale, ...d.locales.filter((x) => x !== v)]))))}
        />
        <p className="m-0 text-micro text-ink-3">{t("题目的增删、排序与跳转规则在默认语言下改；其他语言只填译文。")}</p>
      </div>
      <div className="flex flex-col gap-2">
        <SectionTitle>{t("其他语言")}</SectionTitle>
        {rows.length === 0 && <p className="m-0 text-caption text-ink-3">{t("还没有加别的语言。")}</p>}
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {rows.map((r) => (
            <li key={r.locale} data-locale-row={r.locale} className="flex flex-col gap-1.5 rounded-lg border border-border-soft bg-surface px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">{LOCALE_NAMES[r.locale]}</span>
                <span className="shrink-0 text-micro text-ink-3 tabular-nums">{r.missing ? t("缺 {n} 段", { n: r.missing }) : t("已译完")}</span>
                <Button size="icon-sm" variant="ghost" aria-label={t("移除{lang}", { lang: LOCALE_NAMES[r.locale] })} disabled={disabled || !!busy} onClick={() => remove(r.locale)}>
                  <X />
                </Button>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
                <div className="h-full rounded-full bg-accent-ink" style={{ width: `${r.total ? Math.round((r.done / r.total) * 100) : 100}%` }} />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => editor.setEditLocale(r.locale)} aria-pressed={editor.locale === r.locale}>
                  <Languages />
                  {editor.locale === r.locale ? t("正在填这门语言") : t("填译文")}
                </Button>
                {r.missing > 0 && (
                  <Button size="sm" variant="ghost" disabled={disabled || !!busy} onClick={() => void aiTranslate(r.locale)}>
                    {busy === r.locale ? <Spinner className="size-3.5" /> : <Sparkles />}
                    {busy === r.locale ? t("AI 正在翻译…") : t("AI 补译 {n} 段", { n: r.missing })}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
      {addable.length > 0 && !editor.translating && (
        <div className="flex flex-col gap-2">
          <SectionTitle>{t("加一门语言")}</SectionTitle>
          <Pick label={t("语言")} value={pickAdd} disabled={disabled || !!busy} options={addable.map((l) => ({ value: l, label: LOCALE_NAMES[l] }))} onChange={(v) => setAdding(v as Locale)} />
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" disabled={disabled || !!busy || !pickAdd} onClick={() => pickAdd && addLocale(pickAdd, true)} data-locale-add-ai>
              <Sparkles />
              {t("加上并用 AI 翻译")}
            </Button>
            <Button size="sm" variant="secondary" disabled={disabled || !!busy || !pickAdd} onClick={() => pickAdd && addLocale(pickAdd, false)}>
              {t("只加上，自己译")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
