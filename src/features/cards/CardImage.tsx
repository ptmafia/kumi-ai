import { createContext, useContext, useEffect, useState } from "react";
import { ImageOff } from "lucide-react";
import type { ResolvedImage } from "../../../shared/cards/types";
import { apiFetch } from "@/api";
import { fetchAssetBlob } from "../assets/FileAssetPreview";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { hostOf } from "./format";
import { t } from "@/lib/i18n";

/**
 * 卡片所在的环境：会话 id（外链图片经服务端代取，只取本会话出现过的地址，server/engine/cards/images.ts）、
 * 是否只读（查看者、资产详情页）、点出处时滚到对应步骤。
 */
export type CardEnv = { sessionId?: string; readOnly?: boolean; onOpenStep?: (stepId: string) => void };
export const CardEnvContext = createContext<CardEnv>({});
export const useCardEnv = () => useContext(CardEnvContext);

const cache = new Map<string, Promise<string>>();
function loadImage(img: ResolvedImage, sessionId: string | undefined): Promise<string> {
  const key = "assetId" in img ? `asset:${img.assetId}` : `${sessionId}:${img.url}`;
  let p = cache.get(key);
  if (!p) {
    p = ("assetId" in img
      ? fetchAssetBlob(img.assetId)
      : sessionId
        ? apiFetch(`/sessions/${encodeURIComponent(sessionId)}/card-image?url=${encodeURIComponent(img.url)}`).then((r) => {
            if (!r.ok) throw new Error(String(r.status));
            return r.blob();
          })
        : Promise.reject(new Error("no session"))
    ).then((b) => URL.createObjectURL(b));
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

/**
 * 卡片里的图片：资产库图片直接取；本会话工具结果里出现过的 https 地址（trusted）自动经服务端代取；
 * 其余外链先不加载，显示主机名与「显示图片」。取不到时显示占位，不让卡片变形。
 */
export function CardImage({ image, alt, className, fit = "cover" }: { image: ResolvedImage; alt: string; className?: string; fit?: "cover" | "contain" }) {
  const { sessionId } = useCardEnv();
  const auto = "assetId" in image || image.trusted;
  const [allowed, setAllowed] = useState(auto);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    setFailed(false);
    loadImage(image, sessionId).then(
      (u) => alive && setSrc(u),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [allowed, image, sessionId]);
  const box = cn("relative flex items-center justify-center overflow-hidden bg-surface-2", className);
  if (src && !failed) return <img src={src} alt={alt} className={cn(box, fit === "cover" ? "object-cover" : "object-contain")} />;
  return (
    <div className={cn(box, "flex-col gap-1.5 p-2 text-center")} role="img" aria-label={alt}>
      <ImageOff aria-hidden className="size-4 text-ink-4" />
      {"url" in image && <span className="max-w-full truncate text-micro text-ink-3" title={image.url}>{hostOf(image.url)}</span>}
      {!allowed ? (
        <Button variant="secondary" size="sm" onClick={() => setAllowed(true)}>
          {t("显示图片")}
        </Button>
      ) : failed ? (
        <span className="text-micro text-ink-3">{t("图片没能加载")}</span>
      ) : null}
    </div>
  );
}
