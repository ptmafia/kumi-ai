/**
 * 设计规范的接口契约（server/design-spec/api.ts；设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §4）。
 *
 *   GET    /api/design-specs                 → { specs: DesignSpecOption[], latestId }（调用人看得到的，最近改过的在前；latestId = 不选时用的那套）
 *   POST   /api/design-specs                 { mode: "blank", name?, parentId? }
 *                                            | { mode: "url", url, name?, parentId? }
 *                                            | { mode: "file", fileName, text?, imageAssetIds, name?, parentId? } → 201 DesignSpecRecord
 *                                            （url / file 立即进解析中：后台任务 design_spec_parse，轮询 GET 看状态）
 *   GET    /api/design-specs/:id             → DesignSpecRecord（解析中断的当失败返回）
 *   PUT    /api/design-specs/:id             { name, data, expectedVersion } → DesignSpecRecord
 *                                            （400 invalid_spec：名称 / 品牌名为空、占比合计不是 100；409 stale_version：别处改过；409 spec_parsing）
 *   POST   /api/design-specs/:id/parse       { url? } → 202 DesignSpecRecord（重新解析 / 用官网更新；不给 url 用上次的来源）
 *   POST   /api/design-specs/:id/restore     { version, expectedVersion } → DesignSpecRecord（回到第 N 版 = 用那一版的内容再存一版）
 *   版本列表、删除（进回收站）、分享、移动、重命名：通用资产接口（GET /api/resources/:id/versions、DELETE /api/assets/:id …）。
 *
 * 用在落地页上（server/landing-pages/api.ts）：
 *   POST   /api/landing-pages                { …, designSpecId? }（不给 = 最近的一套，"none" = 不用）
 *   POST   /api/landing-pages/:id/design-spec { specId, baseRev } → { rev, ops, label, changed, fonts, designSpec }（套用：一笔可撤回的改动）
 *   POST   /api/sessions 的 build.designSpecId：新建落地页的搭建会话里 module_create 用它
 */
export type { DesignSpecOption, DesignSpecRecord, DesignSpecFields, DesignSpecColor, DesignSpecFont, DesignSpecStatus } from "./schema.ts";

export type ApplySpecResult = {
  rev: number;
  ops: unknown[];
  label: string;
  changed: boolean;
  fonts: string[];
  designSpec: import("../landing-pages/api.ts").LandingPageDesignSpec | null;
};
