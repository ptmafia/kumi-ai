import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { t } from "@/lib/i18n";
import type { MediaKind } from "./InsertMenu";
import { ImagePicker } from "@/features/images/ImagePicker";
import { prepareImage } from "@/features/images/uploadPipeline";
import { postImage } from "@/features/images/useImageUpload";

/**
 * 粘贴 / 拖进画布的图片：与资产库同一条压缩管线（WebP、长边 ≤ 4096，GIF 原样）后存成图片资产；返回图片资产地址。
 * 保存草稿时服务端按源登记「这份页面引用这张图」。
 */
export async function uploadImage(_pageId: string, file: File): Promise<string> {
  return (await postImage(await prepareImage(file), () => undefined)).url;
}

/**
 * 插入 / 替换图片、视频、动图：图片和动图用统一选图器（上传、贴地址、资产库里已有的图；src/features/images/ImagePicker.tsx），
 * 步数与原来一样（选文件就上传并用上）；视频只能贴 https 地址（不进资产库）。
 */
export function MediaDialog(props: { pageId: string; kind: MediaKind | null; mode: "insert" | "replace"; onClose: () => void; onPick: (url: string) => void; designSpecId?: string | null; /** 换掉默认标题（弹窗画布「上传网站截图」） */ title?: string }) {
  const { kind, mode, onClose, onPick } = props;
  if (kind !== "video")
    return (
      <ImagePicker
        open={kind !== null}
        onClose={onClose}
        onPick={(img) => onPick(img.url)}
        title={props.title ?? (kind === "gif" ? t("插入动图") : mode === "replace" ? t("替换图片") : t("插入图片"))}
        // 「生成」页签：ownerAssetId 只用于权限与计量来源（出的图归发起人，用上时才登记为页面引用）；可用页面的设计规范配色
        generate={{ ownerAssetId: props.pageId, designSpecId: props.designSpecId ?? null }}
      />
    );
  return <VideoDialog {...props} />;
}

function VideoDialog({ kind, mode, onClose, onPick }: { kind: MediaKind | null; mode: "insert" | "replace"; onClose: () => void; onPick: (url: string) => void }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const submitUrl = () => {
    const v = url.trim();
    if (!/^https:\/\/\S+$/i.test(v)) return setError(t("请填以 https:// 开头的地址"));
    onPick(v);
    onClose();
  };
  return (
    <Dialog open={kind !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="sm" data-lp-media-dialog>
        <DialogHeader>
          <DialogTitle>{mode === "replace" ? t("替换视频") : t("插入视频")}</DialogTitle>
          <DialogDescription>{t("贴视频文件的 https 地址（mp4 / webm）。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              submitUrl();
            }}
          >
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" aria-label={t("url::地址")} data-lp-media-url />
            <Button type="submit" variant="secondary" disabled={!url.trim()}>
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
          <Button variant="ghost" onClick={onClose}>
            {t("取消")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
