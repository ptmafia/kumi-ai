import { useEffect, useRef, useState } from "react";
import { FileType2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { formatBytes } from "../../../../../shared/attachments";
import { FONT_ACCEPT, safeFamilyName, type FontKind } from "../../../../../shared/fonts/sfnt.ts";
import { FONT_WEIGHTS } from "../../../../../shared/fonts/declaration.ts";
import { uploadFont, type StoredFont } from "./api";
import { loadPreviewFace, parseFontFile } from "./parse";

type Row = {
  id: number;
  file: File;
  status: "parsing" | "ready" | "invalid" | "uploading" | "done" | "failed";
  error?: string;
  family: string;
  weight: number;
  style: "normal" | "italic";
  glyphs: number;
  kind: FontKind | null;
  preview: string | null;
  loaded: number;
  stored?: StoredFont;
};

export const WEIGHT_NAMES: Record<number, string> = {
  100: t("极细"),
  200: t("特细"),
  300: t("细"),
  400: t("常规"),
  500: t("中等"),
  600: t("半粗"),
  700: t("粗"),
  800: t("特粗"),
  900: t("极粗"),
};
export const weightLabel = (w: number) => `${w} · ${WEIGHT_NAMES[w] ?? ""}`;

/** 样张：拉丁、日文假名与汉字、数字（上传的多是日文 / 中文字体） */
// i18n-ignore：固定的多语言样字，不翻译
const SAMPLE = "Aa Bb 123 あいう アイウ 永和 —";

let seq = 0;

/**
 * 上传字体（设计 2026-11-19 §7，照 Ptengine fonts/FontUploadDialog.tsx）：选文件（可多选、可拖进来）→ 浏览器端解析家族名、字重、样式、字形数，
 * 用字体本身显示样张；家族名 / 字重 / 样式可以改（几个文件归成一个家族）；提示网页嵌入授权；上传后是字体资产（资产库里看得到、能删、能分享）。
 */
export function FontUploadDialog({ open, onClose, onUploaded }: { open: boolean; onClose: () => void; onUploaded: (fonts: StoredFont[]) => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) return;
    abort.current?.abort();
    setRows([]);
    setBusy(false);
  }, [open]);

  const patch = (id: number, p: Partial<Row>) => setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...p } : r)));

  const add = (files: File[]) => {
    const fresh: Row[] = files.map((f) => ({ id: ++seq, file: f, status: "parsing", family: "", weight: 400, style: "normal", glyphs: 0, kind: null, preview: null, loaded: 0 }));
    setRows((cur) => [...cur, ...fresh]);
    for (const r of fresh)
      void (async () => {
        const p = await parseFontFile(r.file);
        if (!p.meta) return patch(r.id, { status: "invalid", error: p.error === "too_large" ? t("超过 20MB，不能上传") : t("读不出这个字体文件，可能不是字体或已损坏（支持 TTF、OTF、WOFF、WOFF2）") });
        const preview = await loadPreviewFace(r.file, { weight: p.meta.weight, style: p.meta.style });
        patch(r.id, { status: "ready", family: safeFamilyName(p.meta.family), weight: p.meta.weight, style: p.meta.style, glyphs: p.meta.glyphs, kind: p.meta.kind, preview });
      })();
  };

  const ready = rows.filter((r) => r.status === "ready" || r.status === "failed");
  const parsing = rows.some((r) => r.status === "parsing");
  const invalidName = ready.some((r) => !safeFamilyName(r.family));

  const start = async () => {
    if (!ready.length || busy || invalidName) return;
    setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    const stored: StoredFont[] = [];
    let failed = 0;
    for (const r of ready) {
      if (ctl.signal.aborted) break;
      patch(r.id, { status: "uploading", loaded: 0, error: undefined });
      try {
        const s = await uploadFont(r.file, { family: safeFamilyName(r.family), weight: r.weight, style: r.style }, (loaded) => patch(r.id, { loaded }), ctl.signal);
        stored.push(s);
        patch(r.id, { status: "done", stored: s });
      } catch (e) {
        if ((e as DOMException).name === "AbortError") break;
        failed++;
        patch(r.id, { status: "failed", error: (e as Error).message });
      }
    }
    setBusy(false);
    if (stored.length && !ctl.signal.aborted) {
      onUploaded(stored);
      // 全部传好：关掉；有失败的留着让人重试
      if (!failed) onClose();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent
        size="lg"
        data-font-upload
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!busy) add(Array.from(e.dataTransfer.files));
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("上传字体")}</DialogTitle>
          <DialogDescription>{t("支持 TTF、OTF、WOFF、WOFF2，单个不超过 20MB。上传后存进资产库，工作空间里能看到的人都能在页面里用；发布时只带页面用到的字，访客加载很快。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => file.current?.click()} data-font-upload-pick>
              <FileType2 />
              {rows.length ? t("再选文件") : t("选择字体文件")}
            </Button>
            <span className="text-caption text-ink-3">{t("或者把文件拖进来；一个字体的几个字重可以一起传")}</span>
            <input ref={file} type="file" multiple accept={FONT_ACCEPT} className="hidden" data-font-upload-file onChange={(e) => (add(Array.from(e.target.files ?? [])), (e.target.value = ""))} />
          </div>
          {dragging && <p className="m-0 rounded-md border border-dashed border-accent-ink bg-accent-soft px-3 py-4 text-center text-ui text-ink">{t("松开就添加")}</p>}
          {rows.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("要上传的字体")}>
              {rows.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 rounded-md border border-border-soft px-3 py-2.5" data-font-upload-row={r.status}>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-caption text-ink-3" title={r.file.name}>
                        {r.file.name} · {formatBytes(r.file.size)}
                        {r.kind ? ` · ${r.kind.toUpperCase()}` : ""}
                        {r.glyphs ? " · " + t("{n} 个字形", { n: r.glyphs.toLocaleString() }) : ""}
                      </p>
                      {r.status === "parsing" ? (
                        <p className="m-0 flex items-center gap-1.5 text-ui text-ink-3">
                          <Spinner className="size-3.5" />
                          {t("正在读取字体…")}
                        </p>
                      ) : r.status === "invalid" ? (
                        <p role="alert" className="m-0 text-caption text-err-fg">
                          {r.error}
                        </p>
                      ) : (
                        <p className="m-0 truncate text-title leading-snug text-ink" style={r.preview ? { fontFamily: `'${r.preview}'`, fontWeight: r.weight, fontStyle: r.style } : undefined} data-font-sample>
                          {SAMPLE}
                        </p>
                      )}
                    </div>
                    <Button variant="ghost" size="icon-sm" disabled={busy && r.status === "uploading"} aria-label={t("移除 {name}", { name: r.file.name })} onClick={() => setRows((cur) => cur.filter((x) => x.id !== r.id))}>
                      <X />
                    </Button>
                  </div>
                  {r.status !== "parsing" && r.status !== "invalid" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={r.family}
                        onChange={(e) => patch(r.id, { family: e.target.value })}
                        aria-label={t("字体名")}
                        aria-invalid={!safeFamilyName(r.family) || undefined}
                        disabled={busy || r.status === "done"}
                        className="h-8 min-w-40 flex-1"
                        data-font-upload-family
                      />
                      <Select value={String(r.weight)} onValueChange={(v) => patch(r.id, { weight: Number(v) })} disabled={busy || r.status === "done"}>
                        <SelectTrigger size="sm" className="w-auto" aria-label={t("字重")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FONT_WEIGHTS.map((w) => (
                            <SelectItem key={w} value={String(w)}>
                              {weightLabel(w)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select value={r.style} onValueChange={(v) => patch(r.id, { style: v as Row["style"] })} disabled={busy || r.status === "done"}>
                        <SelectTrigger size="sm" className="w-auto" aria-label={t("样式")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="normal">{t("正体")}</SelectItem>
                          <SelectItem value="italic">{t("斜体")}</SelectItem>
                        </SelectContent>
                      </Select>
                      <span className="text-caption text-ink-3" aria-live="polite">
                        {r.status === "uploading" ? t("上传中 {p}%", { p: Math.round((r.loaded / Math.max(1, r.file.size)) * 100) }) : r.status === "done" ? (r.stored?.reused ? t("资产库里已有，直接用") : t("已上传")) : ""}
                      </span>
                    </div>
                  )}
                  {r.status === "failed" && (
                    <p role="alert" className="m-0 text-caption text-err-fg">
                      {r.error}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-font-license>
            {t("请确认你有这些字体的网页嵌入授权：字体会随发布的页面一起发给访客。很多商用字体的桌面授权不含网页使用。")}
          </p>
        </DialogBody>
        <DialogFooter start={invalidName ? <span className="text-caption text-err-fg">{t("字体名不能为空")}</span> : undefined}>
          <Button variant="ghost" onClick={() => (busy ? abort.current?.abort() : onClose())}>
            {busy ? t("停止") : t("取消")}
          </Button>
          <Button disabled={!ready.length || busy || parsing || invalidName} onClick={() => void start()} data-font-upload-go>
            {busy && <Spinner className="size-3.5" />}
            {ready.length > 1 ? t("上传 {n} 个字体", { n: ready.length }) : t("上传")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
