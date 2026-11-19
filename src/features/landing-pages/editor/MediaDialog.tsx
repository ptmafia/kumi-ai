import { useRef, useState } from "react";
import { ImageUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { fetchLandingMediaUrl, uploadLandingMedia } from "../api";
import type { MediaKind } from "./InsertMenu";

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];
const MAX_BYTES = 10 * 1024 * 1024;

/** 上传一张图片存成图片资产并登记到这份落地页：只收 png / jpeg / gif / webp / avif、≤ 10MB；返回图片资产地址 */
export async function uploadImage(pageId: string, file: File): Promise<string> {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error(t("只能用 PNG、JPG、GIF、WebP、AVIF 图片"));
  if (file.size > MAX_BYTES) throw new Error(t("图片不能超过 10MB"));
  return (await uploadLandingMedia(pageId, file)).url;
}

/**
 * 插入 / 替换图片、视频、动图：图片和动图可以上传（存进这份页面的媒体库，编辑器里用同源地址），也可以贴 https 地址
 * （外链图片保存时由服务端下载进媒体库并改写地址；视频只能贴地址）。
 */
export function MediaDialog({
  pageId,
  kind,
  mode,
  onClose,
  onPick,
}: {
  pageId: string;
  kind: MediaKind | null;
  mode: "insert" | "replace";
  onClose: () => void;
  onPick: (url: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const canUpload = kind !== "video";
  const title = kind === "video" ? (mode === "replace" ? t("替换视频") : t("插入视频")) : kind === "gif" ? t("插入动图") : mode === "replace" ? t("替换图片") : t("插入图片");
  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError("");
    try {
      onPick(await uploadImage(pageId, f));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  const submitUrl = async () => {
    const v = url.trim();
    if (!/^https:\/\/\S+$/i.test(v)) return setError(t("请填以 https:// 开头的地址"));
    // 视频不进媒体库，直接用地址；图片先由服务端存一份，插入的是同源地址（一步插入、一步撤销）
    if (kind === "video") {
      onPick(v);
      return onClose();
    }
    setBusy(true);
    setError("");
    try {
      onPick((await fetchLandingMediaUrl(pageId, v)).url);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={kind !== null} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="sm" data-lp-media-dialog>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {canUpload ? t("图片存在这个落地页里，发布时随页面一起发出。贴图片地址也会先存一份再放进页面。") : t("贴视频文件的 https 地址（mp4 / webm）。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {canUpload && (
            <div
              className="flex flex-col items-center gap-2 rounded-md border border-dashed border-border-strong bg-surface-2 px-4 py-6 text-center"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void upload(e.dataTransfer.files[0]);
              }}
            >
              <ImageUp aria-hidden className="size-5 text-ink-3" />
              <p className="m-0 text-caption text-ink-3">{t("把图片拖到这里，或者")}</p>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => file.current?.click()} data-lp-media-upload>
                {busy ? <Spinner className="size-3.5" /> : null}
                {busy ? t("正在上传…") : t("选择图片")}
              </Button>
              <input ref={file} type="file" accept={IMAGE_TYPES.join(",")} className="hidden" onChange={(e) => void upload(e.target.files?.[0])} data-lp-media-file />
            </div>
          )}
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submitUrl();
            }}
          >
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-label={t("地址")} disabled={busy} data-lp-media-url />
            <Button type="submit" variant="secondary" disabled={busy || !url.trim()}>
              {t("用这个地址")}
            </Button>
          </form>
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
