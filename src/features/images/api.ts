// 图片资产的接口（server/images/api.ts、server/images/library.ts）与界面共用的叫法。
import { api, apiFetch, patch, post } from "@/api";
import { t } from "@/lib/i18n";
import type { ImageGroup, ImageItem, ImageOrigin, ImageSource, ImageUse } from "../../../shared/images.ts";
import type { StoredImage } from "./useImageUpload";

export type { ImageGroup, ImageItem, ImageSource, ImageUse };
export type ImageScope = "all" | "mine" | "shared" | "trash";
export type ImageDetail = ImageItem & { refs: ImageUse[]; hiddenInDraft: number };
export type ImagePage = { items: ImageItem[]; nextCursor: string | null; total?: number; counts?: Partial<Record<ImageSource, number>> };
export type ReplacePlan = { change: ImageUse[]; noEdit: ImageUse[]; historyOnly: ImageUse[]; republish: ImageUse[]; hidden: number };
export type ReplaceResult = { changed: { id: string; kind: string; name: string; rev: number; count: number }[]; failed: { id: string; name: string; error: string }[]; plan: ReplacePlan };

type ListQuery = { scope?: ImageScope; q?: string; source?: ImageSource; usedBy?: string; cursor?: string | null; limit?: number };
const qs = (o: ListQuery) => {
  const p = new URLSearchParams();
  if (o.scope && o.scope !== "all") p.set("scope", o.scope);
  if (o.q?.trim()) p.set("q", o.q.trim());
  if (o.source && o.source !== "all") p.set("source", o.source);
  if (o.usedBy) p.set("usedBy", o.usedBy);
  if (o.cursor) p.set("cursor", o.cursor);
  if (o.limit) p.set("limit", String(o.limit));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const listImages = (o: ListQuery) => api<ImagePage>(`/images${qs(o)}`);
export const imageGroups = (o: ListQuery) => api<{ groups: ImageGroup[]; truncated: boolean }>(`/images/groups${qs(o)}`);
export const imageDetail = (id: string) => api<ImageDetail>(`/images/${encodeURIComponent(id)}`);
export const updateImage = (id: string, p: { alt?: string; tags?: string[] }) => patch<ImageItem>(`/images/${encodeURIComponent(id)}`, p);
export const replaceImage = (id: string, withId: string, dryRun = false) => post<ReplaceResult>(`/images/${encodeURIComponent(id)}/replace`, { with: withId, ...(dryRun ? { dryRun: true } : {}) });
export const undoReplace = (items: { id: string; rev: number }[]) => post<{ undone: string[]; skipped: { id: string; name: string; reason: string }[] }>(`/images/replace/undo`, { items });
/** 贴一个 https 地址：服务端下载、转 WebP、存成你的图片资产 */
export const imageFromUrl = (url: string) => post<StoredImage>(`/images`, { url });

export const ORIGIN_LABEL: Record<ImageOrigin, string> = {
  upload: t("上传"),
  paste: t("粘贴地址"),
  url: t("页面外链"),
  migrated: t("页面里的图"),
  figma: t("来自 Figma"),
  ai: t("AI 生成"),
  import: t("导入的网页"),
};

export const SOURCE_LABEL: Record<ImageSource, string> = {
  all: t("全部"),
  unused: t("未使用"),
  upload: t("上传的"),
  page: t("来自页面"),
  figma: t("来自 Figma"),
  ai: t("AI 生成"),
};

/** 引用它的资产的叫法（落地页 / 表单 / 企划…） */
export const OWNER_KIND_LABEL: Record<string, string> = {
  landing_page: t("kind::落地页"),
  form: t("kind::表单"),
  plan: t("kind::企划"),
  design_spec: t("kind::设计规范"),
};
export const ownerKindLabel = (kind: string) => OWNER_KIND_LABEL[kind] ?? kind;

/** 宽 × 高（读不出尺寸时不写） */
export const dimensions = (i: Pick<ImageItem, "width" | "height">) => (i.width && i.height ? `${i.width} × ${i.height}` : "");

/** 图片资产地址 → data: 地址（沙箱预览帧带不了登录态时内联用）；取不到抛错 */
export async function imageDataUrl(url: string): Promise<string> {
  const path = url.replace(/^(?:https?:\/\/[^/]+)?\/api/, "");
  const r = await apiFetch(path);
  if (!r.ok) throw Object.assign(new Error(String(r.status)), { status: r.status });
  const blob = await r.blob();
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}
