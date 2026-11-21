import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import type { FontFamilyView, LpEditorHandle } from "@ptengine/lp-editor";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { inputsOf, sameFamilyName, sortWeights, type DeclaredFont, type FontFamilyInput } from "../../../../../shared/fonts/declaration.ts";
import { findGoogleFont, type GoogleFontEntry } from "../../../../../shared/fonts/google.ts";
import { elementsUsingFont, matchWeight, missingFontsOf, type FontRef } from "../../../../../shared/fonts/usage.ts";
import { loadGoogleFonts } from "../../fonts/googleFonts";
import { addFonts, currentDeclared, docOf, inputForLibrary, writeFonts, type WriteOutcome } from "../fonts/declare";
import { FontPickerDialog } from "../fonts/FontPickerDialog";
import { FontReplaceDialog } from "../fonts/FontReplaceDialog";
import { FontUploadDialog } from "../fonts/FontUploadDialog";
import { useFontLibrary, loadFontLibrary } from "../fonts/useFontLibrary";
import { previewFamily, requestPreviews } from "../fonts/googlePreview";
import type { StoredFont } from "../fonts/api";
import { libraryFamiliesOf } from "../../../../../shared/fonts/usage.ts";

const SOURCE_LABEL: Record<FontFamilyView["source"], string> = { google: t("Google 字体"), library: t("字体库"), upload: t("上传") };

/** 写字体失败的说明 */
export function fontWriteError(o: WriteOutcome): string | null {
  if (o.ok) return null;
  if (o.reason === "locked") return t("AI 正在改页面，等这一轮结束再改字体");
  if (o.reason === "insecure") return t("这个环境不是从 https 地址打开的，编辑器写不进上传的字体。从 https 地址打开 Kumi 再试（本地开发：配 KUMI_DEV_HTTPS_PORT 与证书后从 https 入口打开，见部署文档「本地 https」）");
  if (o.reason === "broken") return t("页面主题里的字体段坏了，先在「代码」里修好");
  return t("没能改字体，请重试");
}

/**
 * 字体（静态稿 10「字体」、设计 2026-11-19 §7）：本页能用的字体——Google 字体（主题块字体段 + <head> 的链接）、字体库 / 上传的字体（@font-face，发布时子集化）；
 * 每种字体谁在用、缺了哪个字重（「补上」：Google 有那一档就加、字体库有那个文件就绑）、Google 字体改字重、移除（还在用时问一下）；
 * 「添加字体」从字体库或 Google 字体里选，也能直接上传；页面引用了却没加载的字体（打开编辑器时已按字体库 → Google 自动补过，剩下的才在这里）可以批量替换。
 * 样式页签与富文本工具条的「字体」里会出现这里加的字体。
 */
export function FontsPanel({ handle, locked, onApplySource }: { handle: LpEditorHandle; locked: boolean; onApplySource: (src: string) => string | null }) {
  const families = handle.fontFamilies();
  const usage = handle.fontUsage();
  const version = handle.history().version;
  const key = JSON.stringify(families);
  const declared: DeclaredFont[] = useMemo(() => currentDeclared(handle) ?? [], [handle, key, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing: FontRef[] = useMemo(() => missingFontsOf(docOf(handle)), [handle, key, version]); // eslint-disable-line react-hooks/exhaustive-deps
  // 在用的元素数：编辑器只数直接用 font-<token> 的；主题里别的 token 指向这款字体（--font-heading: 'X'）、任意值 font-['X'] 也算在用
  const inUse: Record<string, number> = useMemo(() => {
    const doc = docOf(handle);
    return Object.fromEntries(families.map((f) => [f.token, elementsUsingFont(doc, f.token, f.family).length]));
  }, [handle, key, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const lib = useFontLibrary();
  const [catalog, setCatalog] = useState<GoogleFontEntry[]>([]);
  const [picker, setPicker] = useState(false);
  const [upload, setUpload] = useState(false);
  const [replace, setReplace] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [, setTick] = useState(0);

  useEffect(() => void loadGoogleFonts().then(setCatalog), []);
  // 本页的 Google 字体名用它自己显示
  useEffect(() => requestPreviews(families.filter((f) => f.source === "google").map((f) => f.family), () => setTick((n) => n + 1)), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (o: WriteOutcome, done?: string) => {
    const err = fontWriteError(o);
    if (err) toast.error(err);
    else if (done && o.ok && o.changed) toast.success(done);
  };
  const write = (next: FontFamilyInput[], force = false) => run(writeFonts(handle, next, { force }));
  const add = (input: FontFamilyInput) => run(addFonts(handle, [input]), t("已加到本页：{name}", { name: input.family }));

  /** 缺的字重怎么补：Google 目录里有那一档 / 字体库有那个字重的文件；补不了 null */
  const fixFor = (d: DeclaredFont, miss: number[]): FontFamilyInput | null => {
    if (d.source === "google") {
      const g = findGoogleFont(catalog, d.family);
      const more = g ? miss.filter((w) => g.weights.includes(w)) : [];
      return more.length ? { source: "google", family: d.family, weights: sortWeights([...d.weights, ...more]) } : null;
    }
    const fam = lib.families.find((f) => sameFamilyName(f.family, d.family));
    const faces = fam ? fam.faces.filter((f) => miss.includes(f.weight) && !d.faces.some((x) => x.assetId === f.assetId)) : [];
    return faces.length ? { source: d.source, family: d.family, faces: [...d.faces, ...faces] } : null;
  };

  const onUploaded = (fonts: StoredFont[]) => {
    void loadFontLibrary(true).then((items) => {
      const first = fonts[0];
      if (!first) return;
      // 刚传的字体直接加到本页（同家族已有的字重一起）
      const fam = libraryFamiliesOf(items).find((f) => sameFamilyName(f.family, first.family));
      add(fam ? inputForLibrary(fam) : { source: "library", family: first.family, faces: fonts.map((s) => ({ assetId: s.assetId, weight: s.weight as never, style: s.style, format: s.kind, url: s.url })) });
    });
  };

  return (
    <div className="flex flex-col gap-4 px-3 py-3" data-lp-fonts>
      {missing.length > 0 && (
        <section className="flex flex-col gap-1.5 rounded-md border border-warn-border bg-warn-bg px-2.5 py-2" data-lp-fonts-missing>
          <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{t("页面用到的这些字体没有加载，访客会看到默认字体：{names}", { names: joinList(missing.map((m) => m.family)) })}</span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="secondary" disabled={locked} onClick={() => setReplace(true)} data-lp-fonts-replace>
              {t("替换字体…")}
            </Button>
            <Button size="sm" variant="ghost" disabled={locked} onClick={() => setUpload(true)}>
              {t("上传这些字体")}
            </Button>
          </div>
        </section>
      )}
      {families.length === 0 ? (
        <p className="m-0 text-caption text-ink-3">{t("还没有加字体，页面用系统默认字体。")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("本页字体")}>
          {families.map((f) => {
            const d = declared.find((x) => x.token === f.token);
            const use = usage.find((u) => u.token === f.token);
            const count = Math.max(use?.elementIds.length ?? 0, inUse[f.token] ?? 0);
            const fix = d && use?.missingWeights.length ? fixFor(d, use.missingWeights) : null;
            const g = f.source === "google" ? findGoogleFont(catalog, f.family) : null;
            const choices: number[] = g ? g.weights : f.weights;
            return (
              <li key={f.token} className="flex flex-col gap-1.5 rounded-md border border-border-soft px-2.5 py-2" data-lp-font={f.family}>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-ui font-medium text-ink" style={f.source === "google" ? { fontFamily: previewFamily(f.family) } : undefined} title={f.family}>
                    {f.family}
                  </span>
                  <span className="shrink-0 text-micro text-ink-3">{SOURCE_LABEL[f.source]}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="size-6"
                    disabled={locked || !d}
                    aria-label={t("移除字体 {name}", { name: f.family })}
                    onClick={() => (count ? setConfirmRemove(f.token) : write(inputsOf(declared.filter((x) => x.token !== f.token))))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <p className="m-0 text-micro text-ink-3">{count ? t("{n} 处在用", { n: count }) : t("还没用到")}</p>
                <div className="flex flex-wrap gap-1" role="group" aria-label={t("{name} 的字重", { name: f.family })}>
                  {choices.map((w) => {
                    const on = (f.weights as number[]).includes(w);
                    const editable = f.source === "google" && !!d;
                    return (
                      <button
                        key={w}
                        type="button"
                        disabled={locked || !editable || (on && f.weights.length === 1)}
                        aria-pressed={on}
                        onClick={() => write(inputsOf(declared).map((x) => (x.family === f.family && x.source === "google" ? { ...x, weights: on ? x.weights.filter((y) => y !== w) : sortWeights([...x.weights, w]) } : x)))}
                        className={cn("relative hit-area rounded-xs px-1.5 text-micro outline-none focus-visible:shadow-focus disabled:cursor-default", on ? "bg-surface-2 font-medium text-ink" : "text-ink-3 enabled:hover:text-ink")}
                        data-lp-font-weight={w}
                      >
                        {w}
                      </button>
                    );
                  })}
                </div>
                {use && use.missingWeights.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="m-0 min-w-0 flex-1 text-micro text-warn-fg">
                      {t("用到了没加载的字重 {w}，会用 {to} 显示", { w: use.missingWeights.join(" / "), to: [...new Set(use.missingWeights.map((w) => matchWeight(f.weights, w) ?? 400))].join(" / ") })}
                    </p>
                    {fix && (
                      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-micro" disabled={locked} onClick={() => write(inputsOf(declared).map((x) => (x.family === f.family ? fix : x)))} data-lp-font-fix>
                        {t("补上")}
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={!!confirmRemove}
        onClose={() => setConfirmRemove(null)}
        title={t("移除字体")}
        description={t("还有 {n} 处在用，移除后这些地方换回默认字体。", { n: confirmRemove ? Math.max(usage.find((u) => u.token === confirmRemove)?.elementIds.length ?? 0, inUse[confirmRemove] ?? 0) : 0 })}
        confirmLabel={t("移除")}
        onConfirm={async () => write(inputsOf(declared.filter((x) => x.token !== confirmRemove)), true)}
      />
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" disabled={locked} onClick={() => setPicker(true)} data-lp-fonts-add>
          <Plus />
          {t("添加字体")}
        </Button>
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => setUpload(true)} data-lp-fonts-upload>
          {t("上传字体")}
        </Button>
      </div>
      <p className="m-0 text-micro text-ink-3">{t("上传的字体存进资产库，工作空间的页面和设计规范都能用；发布时只带页面用到的字。")}</p>
      <FontPickerDialog open={picker} onClose={() => setPicker(false)} onPick={add} declared={families.map((f) => f.family)} />
      <FontUploadDialog open={upload} onClose={() => setUpload(false)} onUploaded={onUploaded} />
      <FontReplaceDialog open={replace} onClose={() => setReplace(false)} handle={handle} missing={missing} onApplySource={onApplySource} />
    </div>
  );
}
