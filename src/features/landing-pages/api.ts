/**
 * 落地页与落地页组件接口的前端封装（契约 shared/landing-pages/api.ts，服务端 server/landing-pages/api.ts）。
 * 错误照 api() 的约定抛出 { status, code, message, details }：409 stale_rev 由编辑器的草稿同步处理。
 */
import { api, post, put } from "@/api";
import type { components } from "@ptengine/lp-editor-core";
import type { LandingPageAiCheck, LandingPageAiTaskStarted, LandingPageCheck, LandingPageFormOrigins, LandingPageMedia, LandingPagePublishResult, LandingPageRecord, LandingPageSettings, LandingPageStats, LandingPageSummary, LandingPageVersionInfo, PageAudit } from "../../../shared/landing-pages/api.ts";
import type { AiCheckKind, SeoPatch } from "../../../shared/landing-pages/seo.ts";
import { GOAL_ID_RE, type AnalysisState, type BlockDevice, type BlockMetricsResult, type BlockRangeKind, type HeatmapLink } from "../../../shared/landing-pages/block-metrics.ts";
import type { AdoptSuggestionResult, BlockSuggestionStates } from "../../../shared/landing-pages/block-suggestions.ts";
import { landingRow } from "./model";

const enc = encodeURIComponent;

export const listLandingPages = () => api<{ pages: LandingPageSummary[] }>("/landing-pages");
export const loadLandingRows = async () => (await listLandingPages()).pages.map(landingRow);
export const getLandingPage = (id: string) => api<LandingPageRecord>(`/landing-pages/${enc(id)}`);
/** designSpecId：新建时选的设计规范（不给 = 工作空间最近的一套，"none" = 不用） */
export const createLandingPage = (body: { name: string; source?: string; lang?: string; designSpecId?: string | null }) => post<LandingPageRecord>("/landing-pages", body);
export const saveLandingDraft = (id: string, baseRev: number, source: string) => put<{ rev: number; source?: string }>(`/landing-pages/${enc(id)}/draft`, { baseRev, source });
export const updateLandingSettings = (id: string, settings: Partial<Pick<LandingPageSettings, "goal" | "previewFrames" | "analysisGoal">> & { seo?: SeoPatch }) => put<LandingPageRecord>(`/landing-pages/${enc(id)}/settings`, { settings });
// ── SEO 与分享、AI 体检、页面体检（设计 2026-11-19 §2） ──
/** AI 写 / AI 体检 / 一键优化是后台任务：发起立即回 202（任务），进度与结果轮询 landingAiCheck */
export const landingSeoAiWrite = (id: string) => post<LandingPageAiTaskStarted>(`/landing-pages/${enc(id)}/seo/ai-write`);
export const landingAiCheck = (id: string) => api<LandingPageAiCheck>(`/landing-pages/${enc(id)}/ai-check`);
export const runLandingAiCheck = (id: string, kinds?: AiCheckKind[]) => post<LandingPageAiTaskStarted>(`/landing-pages/${enc(id)}/ai-check`, kinds ? { kinds } : {});
export const optimizeLandingSeo = (id: string, faq: boolean) => post<LandingPageAiTaskStarted>(`/landing-pages/${enc(id)}/ai-check/optimize`, { faq });
/** 撤回 AI 改动（AI 写的设置、一键优化的修补与插入的常见问题；一键优化的两笔一起撤） */
export const undoLandingRevisions = (id: string, revs: number[]) => post<LandingPageRecord>(`/landing-pages/${enc(id)}/revisions/undo`, { revs });
export const landingPageAudit = (id: string, fresh = false) => api<PageAudit>(`/landing-pages/${enc(id)}/audit${fresh ? "?fresh=1" : ""}`, { timeoutMs: 60_000 });
export const saveLandingVersion = (id: string, note?: string) => post<LandingPageVersionInfo>(`/landing-pages/${enc(id)}/versions`, note ? { note } : {});
export const landingVersions = (id: string) => api<{ versions: LandingPageVersionInfo[] }>(`/landing-pages/${enc(id)}/versions`);
export const landingVersionHtml = (id: string, v: number) => api<{ html: string }>(`/landing-pages/${enc(id)}/versions/${v}/html`);
export const restoreLandingVersion = (id: string, v: number) => post<{ rev: number }>(`/landing-pages/${enc(id)}/versions/${v}/restore`);
export const checkLandingPage = (id: string) => api<LandingPageCheck>(`/landing-pages/${enc(id)}/check`);
// ── 发布与数据（src/features/landing-pages/publish、data） ──
/** domainId / path：发到客户域名（null = 回到 Kumi 默认地址；不给 = 照页面记着的地址） */
export const publishLandingPage = (id: string, body: { version?: number; note?: string; domainId?: string | null; path?: string } = {}) => post<LandingPagePublishResult>(`/landing-pages/${enc(id)}/publish`, body);
export const unpublishLandingPage = (id: string) => post<LandingPageRecord>(`/landing-pages/${enc(id)}/unpublish`);
/** { slug } 改 Kumi 地址里的名字；{ domainId, path } 换到客户域名（domainId: null 回到 Kumi 默认地址）。已发布的发到新地址时多 publish */
export const changeLandingAddress = (id: string, body: { slug: string } | { domainId: string | null; path?: string }) => post<LandingPageRecord & { publish?: LandingPagePublishResult }>(`/landing-pages/${enc(id)}/address`, body);
/** 页面内嵌表单的「允许来源」是否已含这个客户域名（不给 domainId = 页面记着的域名） */
export const landingFormOrigins = (id: string, domainId?: string) => api<LandingPageFormOrigins>(`/landing-pages/${enc(id)}/form-origins${domainId ? `?domainId=${enc(domainId)}` : ""}`);
export const copyLandingToAssets = (id: string, version?: number) => post<{ id: string }>(`/landing-pages/${enc(id)}/copy-to-assets${version ? `?version=${version}` : ""}`);
export const landingZipPath = (id: string, version?: number) => `/landing-pages/${enc(id)}/zip${version ? `?version=${version}` : ""}`;
/** 最近 N 天（含今天，按工作空间时区，由服务端定首尾） */
export const landingStats = (id: string, days: number) => api<LandingPageStats>(`/landing-pages/${enc(id)}/stats?days=${days}`);

// ── Ptengine 分析（server/landing-pages/block-metrics.ts、blocks.ts；「数据」页签 analytics/PtengineSection、「优化」页签前提卡、编辑器数据层共用） ──
/** 分析状态与下一步动作（只读库，便宜；每个动作带 allowed / contact） */
export const landingAnalysis = (id: string) => api<AnalysisState>(`/landing-pages/${enc(id)}/analysis`);
/** 只读重新检查档案的新版分析开通情况（同一档案每分钟一次，超了 429 lp_v5_recheck_throttled） */
export const recheckLandingAnalysis = (id: string) => post<AnalysisState>(`/landing-pages/${enc(id)}/analysis/recheck`, {});
/** 区块 / 页面数据（同参数 5 分钟缓存；fresh 让所有节点丢掉这页的缓存后重取） */
export const landingBlockMetrics = (id: string, q: { device: BlockDevice; range?: BlockRangeKind; from?: string; to?: string; version?: number; goal?: string | null; fresh?: boolean }) => {
  const p = new URLSearchParams({ device: q.device });
  if (q.range) p.set("range", q.range);
  if (q.from) p.set("from", q.from);
  if (q.to) p.set("to", q.to);
  if (q.version) p.set("version", String(q.version));
  if (q.goal) p.set("goal", q.goal);
  if (q.fresh) p.set("fresh", "1");
  return api<BlockMetricsResult>(`/landing-pages/${enc(id)}/block-metrics?${p}`, { timeoutMs: 60_000 });
};
/** 区块配置冲突时接管：按这一版的区块整份覆盖 Ptengine 里这个地址已有的区块配置（明确确认 + 审计） */
export const takeoverLandingBlocks = (id: string) => post<{ status: string }>(`/landing-pages/${enc(id)}/block-config/takeover`, { confirm: true });
/** 冲突时保留 Ptengine 里原有的区块配置（keep: false = 撤回保留）；记在服务端、全团队一致 */
export const keepLandingBlocks = (id: string, keep: boolean) => post<{ status: string }>(`/landing-pages/${enc(id)}/block-config/keep`, { keep });
/** 页面级热图：服务端生成长期有效的分享链接（拿到的人都能看、目前无法作废；要页面 edit），回打开就是叠加热图的客户页面地址（开关 PTENGINE_HEATMAP_LINK） */
export const landingHeatmapLink = (id: string, device: BlockDevice) => post<HeatmapLink>(`/landing-pages/${enc(id)}/heatmap-link`, { device }, { timeoutMs: 60_000 });
/** 以自己的身份重新写区块配置（发布人没有权限 / 写失败 / 需要触发时） */
export const retryLandingBlocks = (id: string) => post<AnalysisState>(`/landing-pages/${enc(id)}/block-config/retry`, {});

/** 档案的转化目标（经只读代理调 Ptengine List-Catalog kind=goals；转化率按其中一个目标算） */
export async function profileGoals(profileId: string, sid: string): Promise<{ id: string; name: string }[]> {
  const j = await post<{ status?: string; goals?: { goal_id?: unknown; id?: unknown; name?: unknown }[] }>(`/ptengine/${enc(profileId)}/rest/api/v1/data-query/catalog`, { profile_id: sid, kind: "goals", params: {} });
  if (j?.status !== "success" || !Array.isArray(j.goals)) throw new Error(String((j as { error?: { message?: unknown } })?.error?.message ?? "goals"));
  return j.goals.map((g) => ({ id: String(g?.goal_id ?? g?.id ?? ""), name: String(g?.name ?? "") })).filter((g) => GOAL_ID_RE.test(g.id));
}

/** 上传一张图片（原始字节）：存成图片资产并登记到这份页面，返回图片资产地址 /api/files/<图片>/<sha>.<ext> */
export const uploadLandingMedia = (id: string, file: Blob) =>
  api<LandingPageMedia>(`/landing-pages/${enc(id)}/media`, { method: "POST", body: file, headers: { "Content-Type": file.type || "application/octet-stream" } });

/** 贴图片地址：服务端先下载存成图片资产，回图片资产地址（编辑器插入的就是它，之后不再改写） */
export const fetchLandingMediaUrl = (id: string, url: string) => post<LandingPageMedia>(`/landing-pages/${enc(id)}/media`, { url });

// ── 组件（设计 §16） ──
export type LpCatalogAnswer = { entries: components.Catalog; missing: string[] };
export const landingComponentsCatalog = (id: string, ids: string[]) => api<LpCatalogAnswer>(`/landing-pages/${enc(id)}/components?${new URLSearchParams({ ids: ids.join(",") })}`);

export type LpComponentSummary = { id: string; name: string; settings: number; hasJs: boolean; ownerName: string; updatedAt: number };
export type LpComponentRecord = {
  id: string;
  name: string;
  html: string;
  css: string;
  js: string;
  settings: components.ComponentSettingSpec[];
  defaultSettings: Record<string, unknown>;
  permission: string;
  updatedAt: number;
  usedBy: { id: string; name: string }[];
};
export type LpComponentInput = { name: string; html: string; css?: string; js?: string; settings?: unknown; defaultSettings?: unknown };
export const listLpComponents = (q?: string) => api<{ components: LpComponentSummary[] }>(`/lp-components${q ? `?${new URLSearchParams({ q })}` : ""}`);
export const getLpComponent = (id: string) => api<LpComponentRecord>(`/lp-components/${enc(id)}`);
export const createLpComponent = (body: LpComponentInput) => post<{ id: string }>("/lp-components", body);
export const updateLpComponent = (id: string, body: LpComponentInput) => put<{ id: string; version?: number }>(`/lp-components/${enc(id)}`, body);
// ── AI 读区块数据给的改动建议（server/landing-pages/block-tools.ts，计划 Task 16） ──
/** 建议卡上每条现在的状态（已采用 / 已撤回 / 碰到的块改过了） */
export const landingSuggestionStates = (id: string, session: string, step: string) => api<BlockSuggestionStates>(`/landing-pages/${enc(id)}/block-suggestions?session=${enc(session)}&step=${enc(step)}`);
/** 采用一条建议：一笔可撤回修订，返回编辑器要应用的 ops；撤回用 undoLandingRevisions(id, [rev]) */
export const adoptLandingSuggestion = (id: string, body: { sessionId: string; stepId: string; key: string }) => post<AdoptSuggestionResult>(`/landing-pages/${enc(id)}/block-suggestions/adopt`, body);
