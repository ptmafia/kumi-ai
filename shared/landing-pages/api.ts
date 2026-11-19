/**
 * 落地页模块的接口契约（server/landing-pages/api.ts 与 src/features/landing-pages 共用；设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8、§14-2）。
 *
 * 管理路由（登录 + 工作空间；读按资产权限，写 = 编辑者以上）：
 *   GET    /api/landing-pages                        → { pages: LandingPageSummary[] }
 *   POST   /api/landing-pages                        { name, source?, lang? } → LandingPageRecord（不给 source 时是空白骨架）
 *   GET    /api/landing-pages/:id                    → LandingPageRecord
 *   PUT    /api/landing-pages/:id/draft              { baseRev, source } → { rev, source? }（服务端 normalize + validate；不合规 400 invalid_source；
 *                                                    外链图片存进媒体库并改写地址时带回改写后的 source，编辑器整份换上）；修订号过期 409 stale_rev
 *   PUT    /api/landing-pages/:id/settings           { settings: Partial<LandingPageSettings> } → LandingPageRecord
 *   POST   /api/landing-pages/:id/versions           { note? } → LandingPageVersionInfo（存为版本：服务端编译成品）
 *   GET    /api/landing-pages/:id/versions           → { versions: LandingPageVersionInfo[] }（新的在前）
 *   GET    /api/landing-pages/:id/versions/:v/html   → { html }（这一版的成品，预览用；前端放进 AssetFrame）
 *   POST   /api/landing-pages/:id/versions/:v/restore → { rev }（把这一版的源换回草稿）
 *   GET    /api/landing-pages/:id/check              → LandingPageCheck（草稿的页面检查：问题与阻止发布项）
 *   POST   /api/landing-pages/:id/publish            { version? } → { version, url, host }（不给 version = 把草稿存成新版本再发布）
 *   POST   /api/landing-pages/:id/unpublish          → LandingPageRecord
 *   POST   /api/landing-pages/:id/address            { slug } → LandingPageRecord（已发布时发到新地址、旧地址下线）
 *   POST   /api/landing-pages/:id/media              图片原始字节（Content-Type 是图片类型）、multipart（第一个文件）、{ dataUrl } 或 { url } → LandingPageMedia
 *                                                    （存成图片资产并登记到这份页面名下；地址 /api/files/<图片资产>/<sha>.<ext>，见 shared/images.ts）
 *   GET    /api/landing-pages/:id/zip                → application/zip（index.html + img/*，自托管）
 *   POST   /api/landing-pages/:id/copy-to-assets     → { id }（成品复制成页面资产）
 *   GET    /api/landing-pages/:id/stats?from&to|days → LandingPageStats（YYYY-MM-DD，含首尾；days = 按工作空间时区的最近 N 天，含今天）
 * 公开（匿名）：GET /s/:slug/、/s/:slug/img/:file（Kumi 托管）；OPTIONS|POST /api/public/landing-pages/:id/events { kind, key? }（数据信标）
 */

export type LandingPageHost = "edge" | "kumi";
export type LandingPageStatus = "draft" | "published";

export interface LandingPageSettings {
  /** 转化目标（给人看的一句话，例如「领取试用装」），写进本体「落地页」对象 */
  goal: string;
  /** 编辑器的预览帧宽度（按显示顺序） */
  previewFrames: number[];
}

export interface LandingPageSummary {
  id: string;
  name: string;
  status: LandingPageStatus;
  slug: string;
  url: string | null;
  host: LandingPageHost | null;
  publishedVersion: number | null;
  /** 最近 7 天（含今天）的打开 / 点击 / 提交 */
  last7d: { views: number; clicks: number; submits: number };
  ownerName: string;
  updatedAt: number;
}

/** 广告落地页对上了（设计 §8 最后一条）：本体里有落地页地址与已发布地址同主机同路径的对象时才有 */
export interface LandingPageAdMatch {
  count: number;
  types: string[];
}

export interface LandingPageRecord {
  id: string;
  name: string;
  draft: string;
  draftRev: number;
  slug: string;
  status: LandingPageStatus;
  publishedVersion: number | null;
  url: string | null;
  host: LandingPageHost | null;
  /** 现在发布会用哪种托管、发到哪个地址（工作空间开了应用发布 → edge，否则 kumi） */
  planned: { host: LandingPageHost; url: string };
  settings: LandingPageSettings;
  /** 草稿和线上版本的源不同 */
  hasUnpublishedChanges: boolean;
  permission: string;
  updatedAt: number;
  adMatch?: LandingPageAdMatch;
}

export interface LandingPageVersionInfo {
  version: number;
  note: string | null;
  createdBy: string;
  createdAt: number;
  /** 发布过（不会被淘汰） */
  published: boolean;
  /** 现在线上的就是这一版 */
  live: boolean;
  compilerVersion: string;
  /** 阻止发布的规则（去重） */
  blocking: string[];
}

/** 一条页面检查结果：core 的校验条目（rule 是 core 的 ErrorCode）或 Kumi 自己的检查（MEDIA_MISSING、IMAGE_EXTERNAL、COMPILE_FAILED） */
export interface LandingPageIssue {
  rule: string;
  ptId?: string;
  params?: Record<string, string | number>;
  blocking: boolean;
  severity: "error" | "warning";
}

export interface LandingPageCheck {
  rev: number;
  issues: LandingPageIssue[];
  /** 阻止发布项（按规则去重），text 按请求语言 */
  blocking: { rule: string; text: string; count: number }[];
}

export interface LandingPageMedia {
  url: string;
  sha: string;
  mime: string;
  bytes: number;
  /** 图片资产 id */
  assetId: string;
}

export interface LandingPageStatsDay {
  day: string;
  views: number;
  clicks: number;
  submits: number;
}

export interface LandingPageStats {
  from: string | null;
  to: string | null;
  days: LandingPageStatsDay[];
  totals: { views: number; clicks: number; submits: number; /** 提交 ÷ 打开；没有打开时 null */ submitRate: number | null };
  /** CTA 点击按埋点名 */
  clicksByKey: { key: string; count: number }[];
  /** 表单提交按表单（key 是表单的公开码；name 是这个工作空间里那份表单的名字，找不到时没有） */
  submitsByKey: { key: string; count: number; name?: string }[];
}

export type BeaconKind = "view" | "click" | "submit";
