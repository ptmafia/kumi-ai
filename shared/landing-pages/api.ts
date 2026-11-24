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
 *   POST   /api/landing-pages/:id/plan-kickoff       → { text: string | null }（从企划做成的页面：读走开场指令，读一次即清；只给做成页面的那个人）
 *   POST   /api/landing-pages/:id/versions           { note? } → LandingPageVersionInfo（存为版本：服务端编译成品）
 *   GET    /api/landing-pages/:id/versions           → { versions: LandingPageVersionInfo[] }（新的在前）
 *   GET    /api/landing-pages/:id/versions/:v/html   → { html }（这一版的成品，预览用；前端放进 AssetFrame）
 *   POST   /api/landing-pages/:id/versions/:v/restore → { rev }（把这一版的源换回草稿）
 *   GET    /api/landing-pages/:id/check              → LandingPageCheck（草稿的页面检查：问题与阻止发布项）
 *   POST   /api/landing-pages/:id/publish            { version?, note?, domainId?, path? } → LandingPagePublishResult（不给 version = 把草稿存成新版本再发布；
 *                                                    domainId 是客户域名 = 发到 https://<host><path>/，null = 回到 Kumi 默认地址，不给 = 照页面记着的地址）
 *   POST   /api/landing-pages/:id/unpublish          → LandingPageRecord（在客户域名上的删路由，页面记着的地址保留）
 *   POST   /api/landing-pages/:id/address            { slug } | { domainId, path? } → LandingPageRecord & { publish?: LandingPagePublishResult }（已发布时发到新地址、旧地址下线 / 删路由；
 *                                                    原来在 /s/ 的 301 到客户地址）
 *   GET    /api/landing-pages/:id/form-origins?domainId= → LandingPageFormOrigins（内嵌表单的允许来源是否已含客户域名）
 *   POST   /api/landing-pages/:id/media              图片原始字节（Content-Type 是图片类型）、multipart（第一个文件）、{ dataUrl } 或 { url } → LandingPageMedia
 *                                                    （存成图片资产并登记到这份页面名下；地址 /api/files/<图片资产>/<sha>.<ext>，见 shared/images.ts）
 *   GET    /api/landing-pages/:id/zip                → application/zip（index.html + img/*，自托管）
 *   POST   /api/landing-pages/:id/copy-to-assets     → { id }（成品复制成页面资产）
 *   GET    /api/landing-pages/:id/stats?from&to|days → LandingPageStats（YYYY-MM-DD，含首尾；days = 按工作空间时区的最近 N 天，含今天）
 *   GET    /api/landing-pages/:id/code               → PageCodeView（继承来的代码标签 + 页面自己的，shared/landing-pages/code.ts）
 *   PUT    /api/landing-pages/:id/code               { snippets?, disabledInherited?, baseHash? } → PageCodeView & { rev, apply }（整份覆盖；baseHash 与现在的不同 409 code_stale；即时对线上生效，apply 是线上更新的结果）
 *   GET    /api/landing-pages/folder-code/:folderId  → FolderCodeView（文件夹的代码标签、受影响的已发布页面、最近一次线上更新）
 *   PUT    /api/landing-pages/folder-code/:folderId  { snippets, baseSha, confirmed? } → FolderCodeView & { changed }（整份覆盖；别处改过 409 folder_code_stale；
 *                                                    影响别人已发布的页面又没确认 409 folder_code_confirm，details.affected）
 *   POST   /api/landing-pages/folder-code/:folderId/redeploy { mode: "retry" | "continue" } → RedeployState（重试 / 截断后继续）
 * 公开（匿名）：GET /s/:slug/、/s/:slug/img/:file（Kumi 托管）；OPTIONS|POST /api/public/landing-pages/:id/events { kind, key? }（数据信标）
 */

import type { LandingPageImportLink, LandingPageImportView } from "./import.ts";
import type { AiCheckRefs, AiCheckResults, AiTasks, AuditCacheRef, LandingPageSeo, SeoFixes } from "./seo.ts";
import type { CodeSnippet, InheritedSnippet, PageCode, RedeployState } from "./code.ts";

export type LandingPageHost = "edge" | "kumi";
export type LandingPageStatus = "draft" | "published";

export interface LandingPageSettings {
  /** 转化目标（给人看的一句话，例如「领取试用装」），写进本体「落地页」对象 */
  goal: string;
  /** Ptengine 分析算转化率用哪个转化目标（档案 List-Catalog 的 goal_id）：落地页「数据」页签「Ptengine 分析」与编辑器数据层共用；null = 默认（档案里名为 kumi_form_submit 的目标）。有页面 edit 才能改，大家看到同一个 */
  analysisGoal: string | null;
  /** 编辑器的预览帧宽度（按显示顺序） */
  previewFrames: number[];
  /** SEO 与分享（shared/landing-pages/seo.ts；存版本时快照进版本行） */
  seo: LandingPageSeo;
  /** 一键优化的修补（发布时注入 head；随版本快照）；没做过时 null */
  seoFixes: SeoFixes | null;
  /** AI 体检（SEO / GEO）的结果指针（正文在对象存储；不进版本；按草稿哈希判断过时），完整结果用 GET …/ai-check 取 */
  aiCheck: AiCheckRefs;
  /** AI 后台任务的状态（AI 写、AI 体检、一键优化） */
  aiTasks: AiTasks;
  /** 页面体检的缓存指针 */
  auditCache: AuditCacheRef | null;
  /** 页面用的设计规范（资产 id；设计 §4）：新建时选的或工作空间最近的一套、编辑器里「套用设计规范」时记下；网站图标默认取它的 Logo */
  designSpecId: string | null;
  /** 套用时规范的版本号：规范之后又改过（版本更新）时编辑器提示「套用最新规范」，不自动改页面 */
  designSpecVersion: number | null;
  /** 这页是从哪份企划「做成页面」的（server/plans/handoff.ts）；不是从企划来的为 null */
  plan: LandingPagePlanLink | null;
  /** 页面自己的代码标签与「本页停用」的继承项（shared/landing-pages/code.ts；不随版本，改了即时对线上生效） */
  code: PageCode;
  /** 这页是从哪导入的（导入网页，server/landing-pages/import.ts）：来源、原页精简结构、开场指令、还原风险；不是导入的为 null */
  import: LandingPageImportLink | null;
}

/** 受影响的已发布页面（文件夹代码保存前的确认、对话框里的说明）：别人的页面看得到的给名字（最多 50 个，多的计数），看不到的只给个数 */
export interface AffectedPages {
  total: number;
  /** Kumi 托管（出页时注入，当场生效） */
  hosted: number;
  /** 发布在边缘（要重新部署） */
  edge: number;
  others: { id: string; name: string; ownerName: string }[];
  othersMore: number;
  othersHidden: number;
}

/** GET /api/landing-pages/folder-code/:folderId（文件夹的「代码标签设置」） */
export interface FolderCodeView {
  folder: { id: string; name: string };
  snippets: CodeSnippet[];
  /** 读到的那份的哈希（保存时作 baseSha；没有代码时 ""） */
  sha: string;
  canEdit: boolean;
  affected: AffectedPages;
  /** 最近一次线上更新（边缘站点重新部署）的结果；没有过 null */
  redeploy: RedeployState | null;
}

/** GET /api/landing-pages/:id/code（编辑器「代码」分区） */
export interface PageCodeView {
  /** 继承来的（从根到叶，含本页停用的，disabledOnPage 标出来——过滤掉会让停用变成单向门） */
  inherited: InheritedSnippet[];
  snippets: CodeSnippet[];
  disabledInherited: string[];
  /** 页面代码的指纹：保存时作 baseHash（别处改过 409 code_stale） */
  hash: string;
  canEdit: boolean;
  published: boolean;
  host: LandingPageHost | null;
  /** 页面实际的地址：发布了是线上地址，没发布是发布会发到的地址；kumi = Kumi 托管（/s/，沙箱里跑，代码标签读写不了 Cookie） */
  address: { kumi: boolean; url: string };
}

/**
 * 页面记着的来源企划：企划资产 id、做成页面时企划的修订号、首版来自哪一幕、什么时候、交给页面的内容摘要（企划之后变了没有按它判断）；
 * kickoffSha：还没兑付的开场指令（对象存储；只给做成页面的那个人 kickoffFor，编辑器第一次打开时读走即清）。
 */
export interface LandingPagePlanLink {
  planAssetId: string;
  planRev: number;
  act: "messaging" | "outline" | "wireframe";
  at: number;
  digest: string;
  kickoffSha: string | null;
  kickoffFor: string | null;
  /** 开场指令怎么兑付：send = 新建的页，刚做成时编辑器直接发出、自动跑首轮正式设计（用户 11-21 确认）；fill = 只预填（更新已做的那页、之后才打开） */
  kickoffMode?: "send" | "fill";
  /** 交接 / 更新时写进页面的那份草稿的 sha：页面草稿仍是它 = 没人改过（更新时可以整页换；改过就只预填改动指令） */
  sourceSha?: string | null;
  /** 交接时各块文案的快照（对象存储）：企划之后改了能说清「哪块从什么改成了什么」 */
  copySha?: string | null;
  /** 最近一次「更新已做的那页」之前的摘要 / 页面草稿 sha / 文案快照：页面撤回到更新前时按它们算（又提示「企划之后改过」、能再更新） */
  prevDigest?: string | null;
  prevSourceSha?: string | null;
  prevCopySha?: string | null;
  /** 最近一次「从企划更新」写的那笔修订：撤回这笔时（页面撤回 / module_undo）摘要与写入源换回更新前的 */
  updateRev?: number | null;
  /** 只预填的更新：改动指令被读走后才转正的摘要与文案快照（读走之前页面仍提示「企划之后改过」） */
  pendingDigest?: string | null;
  pendingCopySha?: string | null;
  /** 企划段落 ↔ 页面顶层区块（做成页面 / 整页更新时按线框各块的顺序记下：block = 区块的 data-pt-id）；存版本时进区块清单（server/landing-pages/blocks.ts） */
  sections?: { block: string; name: string }[];
}

/** GET 落地页时带的「来自企划」（编辑器的「来自企划」一行、发布页的「企划案信息」卡） */
export interface LandingPagePlanView {
  planAssetId: string;
  /** 企划现在的名字；missing 时为空 */
  name: string;
  /** 企划删了或你看不到了 */
  missing: boolean;
  /** 企划在做成页面之后又改过（可以从企划「更新已做的那页」） */
  changed: boolean;
  act: LandingPagePlanLink["act"];
  at: number;
  /** 有一段开场指令等着预填进你的 AI 输入框 */
  kickoffPending: boolean;
  /** 01 前提信息的摘要（画像、商品、渠道、转化目标、核心价值主张）；missing 时 null */
  summary: { personas: { name: string; text: string }[]; product: string; channel: string; goal: string; core: string } | null;
}

/** 页面用的设计规范的现状（GET 落地页时带上；看不到或已删时 null） */
export interface LandingPageDesignSpec {
  id: string;
  name: string;
  brandName: string;
  status: string;
  version: number;
  /** 规范比套用时新（改过）：提示「套用最新规范」 */
  stale: boolean;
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
  /** 现在发布会用哪种托管、发到哪个地址（记着客户域名地址 → 那个地址；工作空间开了应用发布 → edge，否则 kumi） */
  planned: { host: LandingPageHost; url: string };
  /** 不在客户域名上时的地址（Kumi 托管或应用发布）：发布页「换回 Kumi 地址」时写完整网址 */
  kumi: { host: LandingPageHost; url: string };
  /** 页面记着的客户域名地址（发布在那里，或下线前在那里 / 还没发布先选好的）；在 Kumi 默认地址时 null。path 是规范化后的路径，根路径 "/" */
  domain: { id: string; host: string; path: string } | null;
  settings: LandingPageSettings;
  /** 草稿和线上版本的源（或 SEO 与分享设置）不同 */
  hasUnpublishedChanges: boolean;
  /** 草稿内容的哈希（AI 体检结果按它判断过时） */
  draftHash: string;
  /** 没选网站图标时默认用的图（设计规范的 Logo，图片资产地址）；没有设计规范 Logo 时 null */
  defaultFaviconUrl: string | null;
  permission: string;
  updatedAt: number;
  adMatch?: LandingPageAdMatch;
  /**
   * 投在这一页上的站内触达（在线时才有；没有时不返回）：下线 / 离开客户域名时 onlyThisPage 的会停止、其余的从投放页面里去掉这一页；换到别的客户域名地址时跟着更新。
   * 看不到的那几条 name = null。
   */
  onsite?: { id: string; name: string | null; onlyThisPage: boolean }[];
  /** 页面记着的设计规范（settings.designSpecId 指向的那套）；没有或看不到时 null */
  designSpec: LandingPageDesignSpec | null;
  /** 来自企划（做成页面）；不是从企划来的为 null */
  plan: LandingPagePlanView | null;
  /** 导入来源（导入网页）；不是导入的为 null */
  import?: LandingPageImportView | null;
}

/**
 * POST …/publish 的结果。发到客户域名时多几项：domain、routes（路径表：synced 已生效 / queued 稍后由后台写好——界面说「稍后生效」/ skipped 没写）、
 * routesRetryAt（queued 时的重试时间）、tracking（Ptengine 追踪代码：injected 注入了 / code_tag 代码标签里已有同一档案的 / none 域名没绑档案）。
 */
export interface LandingPagePublishResult {
  version: number;
  url: string;
  host: LandingPageHost;
  domain?: { id: string; host: string; path: string };
  routes?: "synced" | "queued" | "skipped";
  routesRetryAt?: number;
  tracking?: "injected" | "code_tag" | "none";
}

/** GET …/form-origins：只列设了允许来源的表单；allowed = 允许来源已含 origin；canEdit = 能一键加入（对表单有编辑权限） */
export interface LandingPageFormOrigins {
  origin: string | null;
  forms: { id: string; name: string; allowedOrigins: string[]; allowed: boolean; canEdit: boolean }[];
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
  /** 页面标题没填时给的建议（草稿里第一个标题的文字，没有时用页面名称）：发布框里预填、一步就能填上 */
  suggestedTitle?: string;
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

// ── SEO 与分享、AI 体检、页面体检（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §2） ──

/** 一笔可以撤回的改动（AI 写的设置、一键优化、插入 FAQ）：撤回用 POST …/revisions/:rev/undo */
export interface LandingPageRevisionRef {
  rev: number;
  label: string;
}

/** AI 体检的状态：结果（从对象存储取回的完整内容）、哪项过时了（草稿改过）、后台任务 */
export interface LandingPageAiCheck {
  draftHash: string;
  draftRev: number;
  results: AiCheckResults;
  stale: { seo: boolean; geo: boolean };
  /** 关闭收录时不做体检 */
  noIndex: boolean;
  tasks: AiTasks;
}

/** 发起一个 AI 后台任务的回答（202） */
export interface LandingPageAiTaskStarted {
  op: import("./seo.ts").AiTaskOp;
  task: import("./seo.ts").AiTask;
}

export interface PageAuditRequest {
  kind: string;
  url: string;
  host: string;
  /** 页面里在哪（script[src]、img[srcset]、style-block……；noscript 里的带 noscript> 前缀） */
  where: string;
}
export interface PageAuditHostGroup {
  host: string;
  count: number;
  kinds: string[];
  wheres: string[];
}
export interface PageAuditWeightItem {
  kind: string;
  /** 随页面发出的文件是空串 */
  host?: string;
  bytes: number;
  precision: "exact" | "probed" | "unknown";
  /** 为什么测不到：没探测（超出上限或时限）/ 服务器没给长度 / 探测失败 */
  unknownReason?: "notProbed" | "noContentLength" | "probeFailed";
  unknownStatus?: number;
}
export interface PageAuditDiagnostic {
  key: "blocking-script" | "blocking-stylesheet" | "unknown-size-resource" | "non-webp-external-image" | "placeholder-remaining" | "font-weight-narrowable";
  severity: "info" | "suggestion";
  count?: number;
  families?: string[];
}
/** 页面体检（纯展示）：检测的是「下次发布会是什么样」（草稿现编的发布产物） */
export interface PageAudit {
  requests: {
    verdict: "no-third-party" | "has-third-party";
    /** Kumi 自己的地址（数据信标、表单内嵌）：数据留在 Kumi */
    kumi: PageAuditRequest[];
    /** 可能带出数据的第三方（脚本、表单、iframe、追踪像素） */
    thirdParty: PageAuditRequest[];
    /** 只加载资源的外链 */
    assets: PageAuditRequest[];
    preconnect: { url: string; host: string; where: string }[];
    inlineVendors: { vendor: string; id: string }[];
  };
  hosts: { kumi: PageAuditHostGroup[]; thirdParty: PageAuditHostGroup[]; assets: PageAuditHostGroup[] };
  libraries: { external: { url: string; host: string; name?: string; version?: string }[] };
  scripts: { src?: string; bytes?: number; type?: string; position: "head" | "body-early" | "body-end"; blocking: boolean }[];
  stylesheets: { href: string; media?: string; position: "head" | "body-early" | "body-end"; blocking: boolean }[];
  weight: {
    code: { htmlBytes: number; inlineStyleBlock: number; inlineStyleAttr: number; inlineScript: number };
    payload: { totalBytes: number; requestCount: number; breakdown: PageAuditWeightItem[] };
    placeholderImages: number;
  };
  noIndex: boolean;
  diagnostics: PageAuditDiagnostic[];
}
