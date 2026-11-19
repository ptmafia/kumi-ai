import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { OTHER_LABEL, type ChoiceQuestion, type ImageQuestion, type MultipleQuestion } from "../../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { newOption, renameOptionValue, setText, slugify, uniqueValue } from "../ops";
import { contentDir, NumberField, PropRow, SectionTitle, SwitchField } from "../fields";
import type { QuestionFieldsProps } from "./types";
import { CarrySection } from "./CarrySection";
import { carryOf } from "../../../../../shared/forms/form.ts";

type Q = ChoiceQuestion | MultipleQuestion | ImageQuestion;


/**
 * 单选 / 多选 / 下拉 / 图片选择的选项（照 survey-form QuestionPanel 的选项编辑）：每行一个选项的文字（按编辑语言）、上下移、删除；
 * 加选项、加「其他」（固定在最后，可开自由填写）、批量粘贴；多选的最少 / 最多选几项；随机排序；图片题的多选与显示文字、图片地址。
 * 切到别的语言时只能填译文，增删与排序在默认语言下做。
 */
export function ChoiceFields({ q, form, locale, translating, disabled, update, updateForm }: QuestionFieldsProps<Q>) {
  const [bulk, setBulk] = useState<string | null>(null);
  const structural = disabled || translating;
  const hasOther = q.options.some((o) => o.isOther);
  const supportsOther = q.type !== "image";
  const def = form.defaultLocale;

  const add = (labels: string[]) =>
    update((it) => {
      const other = it.options.findIndex((o) => o.isOther);
      const fresh = labels.map((label, i) => {
        const o = newOption(it.options, label ? { [def]: label } : { [def]: t("选项 {n}", { n: it.options.length + i + 1 }) });
        const s = slugify(label);
        if (s) o.value = uniqueValue(it.options.map((x) => x.value), s);
        it.options.splice(other >= 0 ? other : it.options.length, 0, o);
        return o;
      });
      return fresh;
    });
  const move = (i: number, dir: -1 | 1) =>
    update((it) => {
      const to = i + dir;
      if (to < 0 || to >= it.options.length || it.options[to]!.isOther) return;
      [it.options[i], it.options[to]] = [it.options[to]!, it.options[i]!];
    });

  const carried = !!carryOf(q);
  const carry = q.type !== "image" && !translating && (
    <CarrySection q={q} form={form} locale={locale} disabled={structural} onChange={(fn) => updateForm((d) => void Object.assign(d, fn(d)))} />
  );
  if (carried)
    return (
      <div className="flex flex-col gap-3">
        <SectionTitle>{t("选项")}</SectionTitle>
        {carry}
        {translating && <p className="m-0 text-micro text-ink-3">{t("选项来自前面的题，译文在那道题上填。")}</p>}
        {!translating && q.type === "multiple" && (
          <div className="grid grid-cols-2 gap-2">
            <PropRow label={t("最少选")}>
              <NumberField label={t("最少选")} value={q.minSelect} min={0} disabled={structural} onChange={(v) => update((it) => void ((it as MultipleQuestion).minSelect = v))} />
            </PropRow>
            <PropRow label={t("最多选")}>
              <NumberField label={t("最多选")} value={q.maxSelect} min={1} disabled={structural} onChange={(v) => update((it) => void ((it as MultipleQuestion).maxSelect = v))} />
            </PropRow>
          </div>
        )}
      </div>
    );

  return (
    <div className="flex flex-col gap-3">
      <SectionTitle>{t("选项")}</SectionTitle>
      {carry}
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {q.options.map((o, i) => (
          <li key={o.id} className="flex flex-col gap-1">
            <div className="flex items-center gap-1">
              <Input
                aria-label={t("选项 {n} 的文字", { n: i + 1 })}
                dir={contentDir(locale, o.label[locale])}
                value={o.label[locale] ?? ""}
                placeholder={translating ? (o.label[def] ?? "") : t("选项文字")}
                disabled={disabled}
                onChange={(e) => update((it) => void (it.options[i]!.label = setText(it.options[i]!.label, locale, e.target.value)), `opt:${o.id}:${locale}`)}
              />
              {!translating && (
                <>
                  <Button size="icon-sm" variant="ghost" aria-label={t("上移")} disabled={structural || i === 0 || o.isOther} onClick={() => move(i, -1)}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={t("下移")} disabled={structural || i === q.options.length - 1 || o.isOther || !!q.options[i + 1]?.isOther} onClick={() => move(i, 1)}>
                    <ArrowDown />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label={t("删除选项")} disabled={structural || q.options.length <= 1} onClick={() => update((it) => void it.options.splice(i, 1))}>
                    <X />
                  </Button>
                </>
              )}
            </div>
            {!translating && (
              <div className="flex items-center gap-2 pl-1">
                <span className="text-micro text-ink-3">{t("选项值")}</span>
                <Input
                  aria-label={t("选项 {n} 的值", { n: i + 1 })}
                  className="h-6 flex-1 font-mono text-micro"
                  value={o.value}
                  disabled={structural}
                  onChange={(e) => {
                    const next = e.target.value.replace(/[^a-z0-9_]/gi, "").toLowerCase().slice(0, 40);
                    if (!next || q.options.some((x, j) => j !== i && x.value === next)) return;
                    updateForm((d) => {
                      const it = d.steps.flatMap((s) => s.items).find((x) => x.id === q.id) as Q | undefined;
                      if (!it) return;
                      renameOptionValue(d, q.id, it.options[i]!.value, next);
                      it.options[i]!.value = next;
                    }, `optv:${o.id}`);
                  }}
                />
                {o.isOther && <span className="text-micro text-ink-3">{t("固定在最后")}</span>}
              </div>
            )}
            {q.type === "image" && !translating && (
              <Input
                aria-label={t("选项 {n} 的图片地址", { n: i + 1 })}
                className="h-7 text-caption"
                placeholder="https://"
                value={o.image ?? ""}
                disabled={structural}
                onChange={(e) => update((it) => void (it.options[i]!.image = e.target.value.trim() || undefined), `img:${o.id}`)}
              />
            )}
            {o.isOther && !translating && (
              <>
                <SwitchField label={t("选中后可以自由填写")} checked={!!o.allowOther} disabled={structural} onChange={(v) => update((it) => void (it.options[i]!.allowOther = v || undefined))} />
                {o.allowOther && (
                  <SwitchField label={t("自由填写可以不填")} checked={!!o.detailOptional} disabled={structural} onChange={(v) => update((it) => void (it.options[i]!.detailOptional = v || undefined))} />
                )}
                {q.type === "multiple" && (
                  <SwitchField
                    label={t("和其他选项互斥")}
                    hint={t("选了它就不能再选别的，适合「以上都不是」")}
                    checked={!!o.exclusive}
                    disabled={structural}
                    onChange={(v) => update((it) => void (it.options[i]!.exclusive = v || undefined))}
                  />
                )}
              </>
            )}
          </li>
        ))}
      </ol>
      {!translating &&
        (bulk === null ? (
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="secondary" disabled={structural} onClick={() => add([""])}>
              <Plus />
              {t("添加选项")}
            </Button>
            {supportsOther && !hasOther && (
              <Button size="sm" variant="ghost" disabled={structural} onClick={() => update((it) => void it.options.push({ ...newOption(it.options, { ...OTHER_LABEL }), value: uniqueValue(it.options.map((x) => x.value), "other"), isOther: true, allowOther: true }))}>
                {t("添加「其他」")}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={structural} onClick={() => setBulk("")}>
              {t("批量粘贴")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <Textarea aria-label={t("每行一个选项")} placeholder={t("每行一个选项")} rows={4} value={bulk} onChange={(e) => setBulk(e.target.value)} autoFocus />
            <div className="flex gap-1.5">
              <Button
                size="sm"
                onClick={() => {
                  add(bulk.split("\n").map((s) => s.trim()).filter(Boolean));
                  setBulk(null);
                }}
                disabled={!bulk.trim()}
              >
                {t("添加")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setBulk(null)}>
                {t("取消")}
              </Button>
            </div>
          </div>
        ))}
      {translating && <p className="m-0 text-micro text-ink-3">{t("正在填译文：增删选项与排序请切回默认语言。")}</p>}
      {!translating && q.type === "multiple" && (
        <div className="grid grid-cols-2 gap-2">
          <PropRow label={t("最少选")}>
            <NumberField label={t("最少选")} value={q.minSelect} min={0} disabled={structural} onChange={(v) => update((it) => void ((it as MultipleQuestion).minSelect = v))} />
          </PropRow>
          <PropRow label={t("最多选")}>
            <NumberField label={t("最多选")} value={q.maxSelect} min={1} disabled={structural} onChange={(v) => update((it) => void ((it as MultipleQuestion).maxSelect = v))} />
          </PropRow>
        </div>
      )}
      {!translating && q.type === "image" && (
        <>
          <SwitchField label={t("允许多选")} checked={q.multiple} disabled={structural} onChange={(v) => update((it) => void ((it as ImageQuestion).multiple = v))} />
          <SwitchField label={t("图片下方显示文字")} checked={q.showLabels} disabled={structural} onChange={(v) => update((it) => void ((it as ImageQuestion).showLabels = v))} />
        </>
      )}
      {!translating && q.type !== "image" && (
        <SwitchField label={t("选项随机排序")} hint={t("「其他」始终在最后")} checked={!!(q as ChoiceQuestion).randomize} disabled={structural} onChange={(v) => update((it) => void ((it as ChoiceQuestion).randomize = v || undefined))} />
      )}
    </div>
  );
}
