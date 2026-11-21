import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, FileUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SearchInput } from "@/components/SearchInput";
import { EmptyState } from "@/components/EmptyState";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { sameFamilyName, sortWeights, type FontFamilyInput } from "../../../../../shared/fonts/declaration.ts";
import { declareWeights, type GoogleFontEntry } from "../../../../../shared/fonts/google.ts";
import type { LibraryFamily } from "../../../../../shared/fonts/usage.ts";
import { loadGoogleFonts } from "../../fonts/googleFonts";
import { previewFamily, requestPreviews } from "./googlePreview";
import { inputForGoogle, inputForLibrary } from "./declare";
import { FontUploadDialog } from "./FontUploadDialog";
import { useFontLibrary } from "./useFontLibrary";
import type { StoredFont } from "./api";

const ROW = 44;
const VIEW_H = 360;
const OVERSCAN = 6;

type Source = "library" | "google";
const CATEGORY_LABEL: Record<string, string> = {
  all: t("全部分类"),
  japanese: t("日文"),
  "sans-serif": t("无衬线"),
  serif: t("衬线"),
  display: t("展示"),
  handwriting: t("手写"),
  monospace: t("等宽"),
};

/**
 * 给本页加一种字体（设计 2026-11-19 §7，照 Ptengine fonts/FontLibraryPicker.tsx）：「字体库」是工作空间里上传的字体（上传入口在这里），
 * 「Google 字体」是构建期快照的目录（约 1900 个；虚拟滚动，只给可视区的行按需加载名字预览）。选中一款 → 选字重（默认常规 / 粗体，就近取有的档）→ 加到本页。
 * declared：本页已有的字体（列表里标「已在本页」，再选是补字重）。
 */
export function FontPickerDialog({ open, onClose, onPick, declared, title = t("添加字体"), confirmLabel = t("加到本页"), canUpload = true }: { open: boolean; onClose: () => void; onPick: (input: FontFamilyInput) => void; declared: string[]; title?: string; confirmLabel?: string; canUpload?: boolean }) {
  const lib = useFontLibrary();
  const [source, setSource] = useState<Source>("google");
  const [catalog, setCatalog] = useState<GoogleFontEntry[] | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [selected, setSelected] = useState<string | null>(null);
  const [weights, setWeights] = useState<number[]>([]);
  const [uploading, setUploading] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [, setTick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    void loadGoogleFonts().then(setCatalog);
    void lib.reload();
    // 字体库里有字体时先看字体库（用户自己的字体更可能是要的）
    setSource((lib.families.length ? "library" : "google") as Source);
    setSelected(null);
    setQuery("");
    setCategory("all");
    setScrollTop(0);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = query.trim().toLowerCase();
  const google = useMemo(() => {
    const all = catalog ?? [];
    return all.filter((e) => (!q || e.family.toLowerCase().includes(q)) && (category === "all" || (category === "japanese" ? e.japanese : e.category === category)));
  }, [catalog, q, category]);
  const library = useMemo(() => lib.families.filter((f) => !q || f.family.toLowerCase().includes(q)), [lib.families, q]);

  // 虚拟滚动：只渲染可视区（多几行余量）
  const first = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const last = Math.min(google.length, Math.ceil((scrollTop + VIEW_H) / ROW) + OVERSCAN);
  const visible = source === "google" ? google.slice(first, last) : [];
  const rerender = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!open || source !== "google" || !visible.length) return;
    const timer = setTimeout(() => requestPreviews(visible.map((e) => e.family), rerender), 120);
    return () => clearTimeout(timer);
  }, [open, source, first, last, google]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
  }, [q, category, source]);

  const pickedGoogle = source === "google" ? (catalog ?? []).find((e) => e.family === selected) : undefined;
  const pickedLibrary = source === "library" ? lib.families.find((f) => f.family === selected) : undefined;
  const choose = (family: string, avail: number[]) => {
    setSelected(family);
    setWeights(declareWeights({ weights: avail }));
  };
  const isDeclared = (f: string) => declared.some((d) => sameFamilyName(d, f));

  const confirm = () => {
    if (pickedGoogle) onPick(inputForGoogle(pickedGoogle, sortWeights(weights.length ? weights : declareWeights(pickedGoogle))));
    else if (pickedLibrary) onPick(inputForLibrary(pickedLibrary));
    else return;
    onClose();
  };

  const onUploaded = (fonts: StoredFont[]) => {
    void lib.reload().then(() => {
      setSource("library");
      setQuery("");
      if (fonts[0]) setSelected(fonts[0].family);
    });
  };

  const weightChips = (avail: number[]) => (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("字重")}>
      {avail.map((w) => {
        const on = weights.includes(w);
        return (
          <button
            key={w}
            type="button"
            aria-pressed={on}
            disabled={on && weights.length === 1}
            onClick={() => setWeights((cur) => (on ? cur.filter((x) => x !== w) : sortWeights([...cur, w])))}
            className={cn("relative hit-area rounded-xs px-1.5 py-0.5 text-micro outline-none focus-visible:shadow-focus", on ? "bg-surface-2 font-medium text-ink" : "text-ink-3 hover:text-ink")}
            data-font-weight={w}
          >
            {w}
          </button>
        );
      })}
    </div>
  );

  return (
    <>
      <Dialog open={open && !uploading} onOpenChange={(v) => !v && onClose()}>
        <DialogContent size="lg" data-font-picker>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{t("字体库是工作空间里上传的字体；Google 字体是免费的网页字体，不用上传。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                aria-label={t("字体来源")}
                value={source}
                onChange={(v) => {
                  setSource(v);
                  setSelected(null);
                }}
                options={[
                  { value: "library", label: t("字体库") },
                  { value: "google", label: t("Google 字体") },
                ]}
              />
              <SearchInput value={query} onChange={setQuery} placeholder={t("搜索字体名")} className="min-w-40 flex-1" />
              {source === "google" && (
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger size="sm" className="w-auto" aria-label={t("分类")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(CATEGORY_LABEL).map(([k, v]) => (
                      <SelectItem key={k} value={k}>
                        {v}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {source === "library" && canUpload && (
                <Button variant="secondary" size="sm" onClick={() => setUploading(true)} data-font-picker-upload>
                  <FileUp />
                  {t("上传字体…")}
                </Button>
              )}
            </div>

            {source === "google" ? (
              catalog === null ? (
                <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
              ) : google.length === 0 ? (
                <EmptyState compact title={t("没有符合条件的字体")} />
              ) : (
                <div
                  ref={listRef}
                  className="relative overflow-y-auto rounded-md border border-border-soft"
                  style={{ height: VIEW_H }}
                  onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                  role="listbox"
                  aria-label={t("Google 字体")}
                  data-font-google-list
                >
                  <div style={{ height: google.length * ROW, position: "relative" }}>
                    {visible.map((e, i) => {
                      const on = selected === e.family;
                      return (
                        <button
                          key={e.family}
                          type="button"
                          role="option"
                          aria-selected={on}
                          onClick={() => choose(e.family, e.weights)}
                          onDoubleClick={() => {
                            choose(e.family, e.weights);
                            onPick(inputForGoogle(e));
                            onClose();
                          }}
                          className={cn("absolute inset-x-0 hit-area flex items-center gap-3 border-b border-border-soft px-3 text-left outline-none focus-visible:shadow-focus", on ? "bg-accent-soft" : "hover:bg-surface-2")}
                          style={{ top: (first + i) * ROW, height: ROW }}
                          data-font-google={e.family}
                        >
                          <span className="min-w-0 flex-1 truncate text-heading text-ink" style={{ fontFamily: previewFamily(e.family) }}>
                            {e.family}
                          </span>
                          {isDeclared(e.family) && <span className="text-micro text-ink-3">{t("已在本页")}</span>}
                          <span className="shrink-0 text-micro text-ink-3">{e.japanese ? `${CATEGORY_LABEL.japanese} · ` : ""}{CATEGORY_LABEL[e.category] ?? e.category} · {t("{n} 个字重", { n: e.weights.length })}</span>
                          {on && <Check className="size-3.5 shrink-0 text-accent-ink" aria-hidden />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )
            ) : lib.items === null ? (
              <p className="m-0 text-ui text-ink-3">{t("正在加载…")}</p>
            ) : library.length === 0 ? (
              <EmptyState
                compact
                icon={FileUp}
                title={q ? t("没有符合条件的字体") : t("字体库里还没有字体")}
                description={q ? undefined : t("上传品牌字体（TTF、OTF、WOFF、WOFF2），工作空间里的页面都能用。")}
                action={
                  !q && canUpload ? (
                    <Button variant="secondary" size="sm" onClick={() => setUploading(true)}>
                      {t("上传字体…")}
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <ul className="m-0 flex max-h-[360px] list-none flex-col overflow-y-auto rounded-md border border-border-soft p-0" role="listbox" aria-label={t("字体库")} data-font-library-list>
                {library.map((f) => {
                  const on = selected === f.family;
                  return (
                    <li key={f.family} className="border-b border-border-soft last:border-b-0">
                      <button
                        type="button"
                        role="option"
                        aria-selected={on}
                        onClick={() => choose(f.family, f.faces.map((x) => x.weight))}
                        onDoubleClick={() => {
                          onPick(inputForLibrary(f));
                          onClose();
                        }}
                        className={cn("flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none focus-visible:shadow-focus", on ? "bg-accent-soft" : "hover:bg-surface-2")}
                        data-font-library={f.family}
                      >
                        <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink">{f.family}</span>
                        {isDeclared(f.family) && <span className="text-micro text-ink-3">{t("已在本页")}</span>}
                        <span className="shrink-0 text-micro text-ink-3">{facesText(f)}</span>
                        {on && <Check className="size-3.5 shrink-0 text-accent-ink" aria-hidden />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {lib.error && source === "library" && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {t("字体库没加载出来：{error}", { error: lib.error })}
              </p>
            )}
          </DialogBody>
          <DialogFooter
            start={
              pickedGoogle ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="truncate text-caption text-ink-2">{t("字重")}</span>
                  {weightChips(pickedGoogle.weights)}
                </div>
              ) : pickedLibrary ? (
                <span className="truncate text-caption text-ink-3">{t("整个字体一起加（{faces}）", { faces: facesText(pickedLibrary) })}</span>
              ) : undefined
            }
          >
            <Button variant="ghost" onClick={onClose}>
              {t("取消")}
            </Button>
            <Button disabled={!pickedGoogle && !pickedLibrary} onClick={confirm} data-font-picker-use>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {canUpload && <FontUploadDialog open={uploading} onClose={() => setUploading(false)} onUploaded={onUploaded} />}
    </>
  );
}

const facesText = (f: LibraryFamily) => {
  const ws = [...new Set(f.faces.map((x) => x.weight))];
  const italic = f.faces.some((x) => x.style === "italic");
  return italic ? t("{weights} · 含斜体", { weights: ws.join(" / ") }) : ws.join(" / ");
};
