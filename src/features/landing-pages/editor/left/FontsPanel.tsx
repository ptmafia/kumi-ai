import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { FontFamilyInput, FontFamilyView, FontWeight, LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/lib/i18n";

/** 常用的 Google 字体（日文 / 中文 / 西文各几种）；也可以填别的名字 */
const POPULAR = ["Noto Sans JP", "Noto Serif JP", "Zen Kaku Gothic New", "M PLUS Rounded 1c", "Noto Sans SC", "Inter", "Roboto", "Montserrat", "Poppins", "Playfair Display"];
const DEFAULT_WEIGHTS: FontWeight[] = [400, 700];
const ALL_WEIGHTS: FontWeight[] = [300, 400, 500, 700, 900];

/** 现有的本页字体 → 整份声明（只有 Google 字体能原样写回；上传 / 字体库的字体在 Kumi 里改不了，保持不动由调用方挡住） */
export function declarationOf(list: FontFamilyView[]): FontFamilyInput[] | null {
  if (list.some((f) => f.source !== "google")) return null;
  return list.map((f) => ({ source: "google" as const, family: f.family, weights: f.weights }));
}

/**
 * 字体（静态稿 06 左栏「字体」）：本页用的 Google 字体（写进主题块的字体段与 <head> 的 Google 链接，画布和发布页都按它加载），
 * 每种字体的字重、谁在用、缺了哪个字重；加一种、改字重、移除（还有元素在用时问一下，确认后一并去掉那些元素上的字体）。
 * 样式页签与富文本工具条的「字体」里会出现这里加的字体。
 */
export function FontsPanel({ handle, locked }: { handle: LpEditorHandle; locked: boolean }) {
  const families = handle.fontFamilies();
  const usage = handle.fontUsage();
  const decl = declarationOf(families);
  const [name, setName] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const write = (next: FontFamilyInput[], force = false) => handle.setFontFamilies(next, { force });
  const add = (family: string) => {
    const f = family.trim();
    if (!f || !decl || decl.some((d) => d.family.toLowerCase() === f.toLowerCase())) return;
    write([...decl, { source: "google", family: f, weights: DEFAULT_WEIGHTS }]);
    setName("");
  };
  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-fonts>
      {families.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有加字体，页面用系统默认字体。")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {families.map((f) => {
            const use = usage.find((u) => u.token === f.token);
            return (
              <li key={f.token} className="flex flex-col gap-1.5 rounded-md border border-border-soft px-2.5 py-2" data-lp-font={f.family}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-caption font-medium text-ink" style={{ fontFamily: `"${f.family}"` }}>
                    {f.family}
                  </span>
                  <span className="text-micro text-ink-3">{use ? t("{n} 处在用", { n: use.elementIds.length }) : t("没用到")}</span>
                  {decl && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-6"
                      disabled={locked}
                      aria-label={t("移除字体")}
                      onClick={() => (use?.elementIds.length ? setConfirmRemove(f.token) : write(decl.filter((d) => d.family !== f.family)))}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  )}
                </div>
                {decl && (
                  <div className="flex flex-wrap gap-1">
                    {ALL_WEIGHTS.map((w) => {
                      const on = f.weights.includes(w);
                      return (
                        <button
                          key={w}
                          type="button"
                          disabled={locked || (on && f.weights.length === 1)}
                          aria-pressed={on}
                          onClick={() => write(decl.map((d) => (d.family === f.family && d.source === "google" ? { ...d, weights: on ? d.weights.filter((x) => x !== w) : [...d.weights, w].sort() } : d)))}
                          className={on ? "relative hit-area rounded-xs bg-surface-2 px-1.5 text-micro font-medium text-ink" : "relative hit-area rounded-xs px-1.5 text-micro text-ink-3 hover:text-ink"}
                        >
                          {w}
                        </button>
                      );
                    })}
                  </div>
                )}
                {use && use.missingWeights.length > 0 && <p className="m-0 text-micro text-warn-fg">{t("用到了没加载的字重 {w}，会用相近的字重显示", { w: use.missingWeights.join(" / ") })}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!confirmRemove && !!decl}
        onClose={() => setConfirmRemove(null)}
        title={t("移除字体")}
        description={t("还有 {n} 处在用，移除后这些地方换回默认字体。", { n: usage.find((u) => u.token === confirmRemove)?.elementIds.length ?? 0 })}
        confirmLabel={t("移除")}
        onConfirm={async () => {
          const f = families.find((x) => x.token === confirmRemove);
          if (f && decl) write(decl.filter((d) => d.family !== f.family), true);
        }}
      />
      {decl ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="m-0 text-micro font-medium text-ink-3">{t("加一种 Google 字体")}</h3>
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              add(name);
            }}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("字体名，例如 Noto Sans JP")} aria-label={t("字体名")} className="h-7 text-caption" disabled={locked} data-lp-font-name />
            <Button type="submit" variant="secondary" size="sm" disabled={locked || !name.trim()}>
              <Plus />
              {t("添加")}
            </Button>
          </form>
          <div className="flex flex-wrap gap-1">
            {POPULAR.filter((p) => !families.some((f) => f.family === p)).map((p) => (
              <Button key={p} variant="ghost" size="sm" disabled={locked} onClick={() => add(p)} className="h-6 px-1.5 text-micro" data-lp-font-add={p}>
                {p}
              </Button>
            ))}
          </div>
        </section>
      ) : (
        <p className="m-0 text-micro text-ink-3">{t("这个页面用了上传的字体，字体在这里只能查看。")}</p>
      )}
    </div>
  );
}
