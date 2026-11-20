import { useRef, useState } from "react";
import { toast } from "sonner";
import { FileUp, Globe, PencilLine, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { postImage } from "@/features/images/useImageUpload";
import { prepareImage } from "@/features/images/uploadPipeline";
import { createDesignSpec, type DesignSpecRecord } from "./api";

type Mode = "url" | "file" | "blank";
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"];
const MAX_IMAGES = 4;

/** 网址补协议后是不是像个网址（有点、没空格） */
export function looksLikeSite(raw: string): boolean {
  const s = raw.trim();
  if (!s || /\s/.test(s)) return false;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

/**
 * 新建设计规范（资产库「新建」菜单里的一项，设计 2026-11-19 §4）：官网地址（AI 解析）、品牌手册（PDF / 图片，AI 解析）、从空白开始手填。
 * 解析是后台任务：建好立即打开它的页面，页面上显示解析中，可以离开。
 */
export function NewDesignSpecDialog({ open, onClose, parentId, onCreated }: { open: boolean; onClose: () => void; parentId?: string | null; onCreated: (r: DesignSpecRecord) => void }) {
  const [mode, setMode] = useState<Mode>("url");
  const [url, setUrl] = useState("");
  const [touched, setTouched] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const reset = () => {
    setMode("url");
    setUrl("");
    setTouched(false);
    setFiles([]);
    setBusy(null);
    setError("");
  };
  const close = () => {
    if (busy) return;
    reset();
    onClose();
  };
  const pdf = files.find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
  const pick = (list: FileList | File[] | null) => {
    setError("");
    const all = Array.from(list ?? []);
    const p = all.find((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (p) return setFiles([p]);
    const imgs = all.filter((f) => IMAGE_TYPES.includes(f.type)).slice(0, MAX_IMAGES);
    if (!imgs.length) return setError(t("只支持 PDF 或图片（PNG、JPG、WebP）"));
    setFiles(imgs);
  };
  const urlOk = looksLikeSite(url);
  const canSubmit = !busy && (mode === "blank" || (mode === "url" ? urlOk : files.length > 0));

  const submit = async () => {
    if (mode === "url" && !urlOk) return setTouched(true);
    if (!canSubmit) return;
    setError("");
    try {
      let r: DesignSpecRecord;
      if (mode === "blank") {
        setBusy(t("正在新建…"));
        r = await createDesignSpec({ mode: "blank", parentId: parentId ?? null });
      } else if (mode === "url") {
        setBusy(t("正在新建…"));
        r = await createDesignSpec({ mode: "url", url: url.trim(), parentId: parentId ?? null });
      } else {
        let text = "";
        let images: File[] = files;
        if (pdf) {
          setBusy(t("正在读 PDF…"));
          const { readPdf } = await import("./pdf");
          const read = await readPdf(pdf);
          text = read.text;
          images = read.firstPage ? [read.firstPage] : [];
          if (!text && !images.length) throw new Error(t("这份 PDF 里没有能读的文字，也没能渲染出页面"));
        }
        setBusy(t("正在上传图片…"));
        const ids: string[] = [];
        for (const f of images) ids.push((await postImage(await prepareImage(f), () => {})).assetId);
        setBusy(t("正在新建…"));
        r = await createDesignSpec({ mode: "file", fileName: (pdf ?? files[0]!).name, ...(text ? { text } : {}), imageAssetIds: ids, parentId: parentId ?? null });
      }
      reset();
      onCreated(r);
      if (mode !== "blank") toast.success(t("已开始解析，一般不到一分钟；可以离开这页，解析完会出现在这里"));
    } catch (e) {
      setBusy(null);
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent size="md" data-new-design-spec>
        <DialogHeader>
          <DialogTitle>{t("新建设计规范")}</DialogTitle>
          <DialogDescription>{t("品牌的 Logo、色彩占比、字体、图片风格与语气。新建落地页时默认套用最近的一套，AI 写文案时遵守它的语气与禁用。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Segmented
            aria-label={t("从哪里来")}
            value={mode}
            onChange={(m) => {
              if (busy) return;
              setMode(m);
              setError("");
            }}
            options={[
              { value: "url", label: <span className="inline-flex items-center gap-1.5"><Globe aria-hidden className="size-3.5" />{t("官网地址")}</span> },
              { value: "file", label: <span className="inline-flex items-center gap-1.5"><FileUp aria-hidden className="size-3.5" />{t("品牌手册")}</span> },
              { value: "blank", label: <span className="inline-flex items-center gap-1.5"><PencilLine aria-hidden className="size-3.5" />{t("从空白开始")}</span> },
            ]}
          />
          {mode === "url" && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ds-url">{t("官网地址")}</Label>
              <Input
                id="ds-url"
                autoFocus
                value={url}
                placeholder={t("例：cica-lab.jp")}
                disabled={!!busy}
                aria-invalid={(touched && !urlOk) || undefined}
                aria-describedby="ds-url-hint"
                onChange={(e) => setUrl(e.target.value)}
                onBlur={() => url.trim() && setTouched(true)}
                onKeyDown={(e) => e.key === "Enter" && void submit()}
                data-ds-url
              />
              <p id="ds-url-hint" className={cn("m-0 text-caption", touched && !urlOk ? "text-err-fg" : "text-ink-3")}>
                {touched && !urlOk ? t("请输入有效的网址") : t("AI 读官网的样式与页面，解析出 Logo、色彩占比、字体和语气。靠脚本渲染的网站只能解析到静态样式，解析完核对一下。")}
              </p>
            </div>
          )}
          {mode === "file" && (
            <div className="flex flex-col gap-1.5">
              <button
                type="button"
                disabled={!!busy}
                onClick={() => input.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pick(e.dataTransfer.files);
                }}
                className={cn(
                  "relative hit-area flex min-h-28 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-5 text-center outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus",
                  dragging ? "border-accent-ink bg-hover" : "border-border-strong hover:bg-hover",
                )}
                data-ds-file-drop
              >
                <FileUp aria-hidden className="size-5 text-ink-3" />
                <span className="text-ui text-ink">{t("点这里选文件，或拖进来")}</span>
                <span className="text-caption text-ink-3">{t("PDF 读前 30 页的文字和第 1 页的样子；也可以是品牌手册的截图（最多 4 张）")}</span>
              </button>
              <input ref={input} type="file" hidden accept={`application/pdf,.pdf,${IMAGE_TYPES.join(",")}`} multiple onChange={(e) => (pick(e.target.files), (e.target.value = ""))} />
              {files.length > 0 && (
                <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label={t("选好的文件")}>
                  {files.map((f, i) => (
                    <li key={`${i}-${f.name}`} className="flex items-center gap-2 rounded-md bg-surface-2 py-1 pr-1 pl-2.5 text-caption text-ink-2">
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <Button variant="ghost" size="icon-sm" aria-label={t("移除 {name}", { name: f.name })} disabled={!!busy} onClick={() => setFiles(files.filter((_, x) => x !== i))}>
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {mode === "blank" && <p className="m-0 text-ui text-ink-2">{t("从空白开始手动填：品牌名、Logo、色彩与占比、字体、图片风格、语气与禁用。")}</p>}
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter start={busy ? <span className="inline-flex items-center gap-1.5 text-caption text-ink-3"><Spinner className="size-3.5" />{busy}</span> : undefined}>
          <Button variant="ghost" onClick={close} disabled={!!busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void submit()} disabled={!canSubmit && !(mode === "url" && !touched)} data-ds-create>
            {mode === "blank" ? t("开始填写") : t("解析")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
