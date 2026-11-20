// 设计规范的接口（契约 shared/design-spec/api.ts）与界面共用的小工具。
import { api, post, put } from "@/api";
import type { ResourceVersion } from "../../../shared/types";
import type { ApplySpecResult, DesignSpecFields, DesignSpecOption, DesignSpecRecord } from "../../../shared/design-spec/api.ts";
import { normalizeHex } from "../../../shared/design-spec/schema.ts";

export type { ApplySpecResult, DesignSpecFields, DesignSpecOption, DesignSpecRecord };

export const listDesignSpecs = () => api<{ specs: DesignSpecOption[]; latestId: string | null }>("/design-specs");
export const getDesignSpec = (id: string) => api<DesignSpecRecord>(`/design-specs/${encodeURIComponent(id)}`);
export type CreateSpecBody =
  | { mode: "blank"; name?: string; parentId?: string | null }
  | { mode: "url"; url: string; name?: string; parentId?: string | null }
  | { mode: "file"; fileName: string; text?: string; imageAssetIds: string[]; name?: string; parentId?: string | null };
export const createDesignSpec = (body: CreateSpecBody) => post<DesignSpecRecord>("/design-specs", body);
export const saveDesignSpec = (id: string, body: { name: string; data: DesignSpecFields; expectedVersion: number }) => put<DesignSpecRecord>(`/design-specs/${encodeURIComponent(id)}`, body);
export const reparseDesignSpec = (id: string, url?: string) => post<DesignSpecRecord>(`/design-specs/${encodeURIComponent(id)}/parse`, url ? { url } : {});
export const restoreDesignSpec = (id: string, version: number, expectedVersion: number) => post<DesignSpecRecord>(`/design-specs/${encodeURIComponent(id)}/restore`, { version, expectedVersion });
export const designSpecVersions = (id: string) => api<ResourceVersion<DesignSpecFields & { status?: string }>[]>(`/resources/${encodeURIComponent(id)}/versions`);
export const applyDesignSpecToPage = (pageId: string, specId: string, baseRev: number) => post<ApplySpecResult>(`/landing-pages/${encodeURIComponent(pageId)}/design-spec`, { specId, baseRev });

/** 选择器里能选的：有内容（品牌名或颜色）、不在解析中 */
export const usableSpec = (o: DesignSpecOption): boolean => (o.status === "generated" || o.status === "failed") && (!!o.brandName || o.colors.length > 0);

/** 相对亮度（0–1）；不合法的当中间亮度 */
export function luminance(hex: string): number {
  const h = normalizeHex(hex);
  if (!h) return 0.5;
  const n = Number.parseInt(h.slice(1), 16);
  return (((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255;
}

/** 色块上的字用深色还是浅色（tokens：text-ink / text-ink-inverse） */
export const onColorClass = (hex: string) => (luminance(hex) > 0.6 ? "text-ink" : "text-ink-inverse");

/** 色板里最亮 / 最暗的颜色（Logo 两种底色的展示）；没有颜色时 null（用界面的面与墨色） */
export function lightDark(colors: { hex: string }[]): { light: string; dark: string } | null {
  const valid = colors.map((c) => normalizeHex(c.hex)).filter((h): h is string => !!h);
  if (!valid.length) return null;
  let light = valid[0]!;
  let dark = valid[0]!;
  for (const h of valid) {
    if (luminance(h) > luminance(light)) light = h;
    if (luminance(h) < luminance(dark)) dark = h;
  }
  return { light, dark };
}
