/**
 * 表单模块的接口契约（Kumi 路由，server/forms/api.ts 与 src/features/forms 共用；设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §7）。
 * 由 survey-form 的 shared/api.ts 改写：路由换成 Kumi 的 /api/forms…，租户隔离靠工作空间 + 资产权限；系统未上线，不做向前兼容。
 *
 * 管理路由（登录 + 工作空间；写 = 编辑者以上）：
 *   GET    /api/forms                              → { forms: FormSummary[] }
 *   POST   /api/forms                              { name, template?, def?, locale? } → FormRecord
 *   GET    /api/forms/:id                          → FormRecord（不含提交密钥的哈希）
 *   PUT    /api/forms/:id/draft                    { baseRev, def } → { rev }；修订号过期 409 stale_rev
 *   PUT    /api/forms/:id/settings                 { settings: Partial<FormSettings> } → FormRecord（立即生效，不必重新发布）
 *   POST   /api/forms/:id/publish                  { note? } → { version, url }
 *   POST   /api/forms/:id/status                   { status: "collecting" | "paused" } → FormRecord
 *   GET    /api/forms/:id/versions                 → { versions: FormVersionInfo[] }（新的在前）
 *   GET    /api/forms/:id/versions/:v/diff         → FormVersionDiff（:v 与上一版比；:v = draft 时草稿与最新发布版比）
 *   POST   /api/forms/:id/rollback                 { version } → { version, url }（把该版设为草稿并发布成新版本）
 *   POST   /api/forms/:id/preview-link             → { url }（没有就建，有就返回原来的）
 *   DELETE /api/forms/:id/preview-link             → { url }（重置：旧链接立即失效，换一个新的）
 *   POST   /api/forms/:id/submit-key               → { key }（新密钥明文只返回这一次，旧的立即失效）
 *   POST   /api/forms/:id/test-submit              → TestSubmitResult（按线上版本用示例答案走一遍公开提交的检查，不入库、不计入分析）
 *   GET    /api/forms/:id/preview-html             → { html, rev }（编辑器预览：草稿用填写端渲染器画好、带选中协议，前端放进 AssetFrame）
 *   GET    /api/forms/:id/preview-image?url=       → { dataUrl }（预览帧画不了外链图片：草稿里写着的 https 图片换成 data: 地址，最多 3MB）
 *   GET    /api/forms/:id/shopify/status           → ShopifyStatus（推送到 Shopify：工作空间里的 Shopify 集成、用哪个、权限够不够；类型在 shopify.ts）
 *   GET    /api/forms/:id/shopify/customer-fields  → { fields: ShopifyCustomerField[] }
 *   POST   /api/forms/:id/shopify/preview          { settings, answers? } → { plan: ShopifyPlan | null }
 *   GET    /api/forms/:id/shopify/records?take=    → { records: ShopifySyncRecord[] }
 *   POST   /api/forms/:id/shopify/records/:rid/retry → { record: ShopifySyncRecord }
 */
import type { EventRule, FormDef, Locale, Settings } from './form.ts';
import type { TemplateId } from './templates.ts';
import type { FormChange } from './aiEdit.ts';
import type { AnalysisResult, AnalysisSpec } from './aiReport.ts';

/** draft = 从未发布；collecting = 收集中；paused = 手动暂停；closed = 已截止或答卷已满（由收集规则算出，不存库） */
export type FormStatus = 'draft' | 'collecting' | 'paused' | 'closed';

/** 答卷去哪（设计 §7「本体」）：进本体写「表单答卷」对象、有联系方式题时写成「线索」。默认都开 */
export interface FormOntologySettings {
    responses: boolean;
    leads: boolean;
}

/**
 * 表单的发布设置（forms.settings）：收集规则、自定义事件、本体开关。立即生效、不进版本，AI 编辑层不碰（EditableForm 不含它们）。
 * 读草稿时 draft.settings / draft.events 由这里覆盖，保证填写端拿到的定义与设置一致。
 */
export interface FormSettings {
    collect: Settings;
    events: EventRule[];
    ontology: FormOntologySettings;
}

export interface FormSummary {
    id: string;
    name: string;
    status: FormStatus;
    publishedVersion: number | null;
    questionCount: number;
    /** 完成的答卷数 */
    responses: number;
    /** 所有者的名字（列表的「所有者」列；账号已删时为空） */
    ownerName: string;
    updatedAt: number;
}

export interface FormRecord {
    id: string;
    name: string;
    draft: FormDef;
    draftRev: number;
    status: FormStatus;
    closedReason: 'deadline' | 'limit' | null;
    /** 公开码：首次发布时生成（10 位小写字母数字，之后不变）；没发布过为 null */
    code: string | null;
    publishedVersion: number | null;
    settings: FormSettings;
    /** 发布后才有：公开填写页、提交接口 */
    links: { page: string; submitApi: string } | null;
    hasSubmitKey: boolean;
    hasUnpublishedChanges: boolean;
    responses: number;
    /** 当前用户对这份资产的权限 */
    permission: string;
    updatedAt: number;
}

export interface CreateFormBody {
    name: string;
    template?: TemplateId;
    def?: FormDef;
    locale?: Locale;
}

export interface SaveDraftBody {
    baseRev: number;
    def: FormDef;
}

/** 发送测试答卷的结果：status 是同样的答卷走公开提交接口会得到的状态码（200 = 能收下），code / message 是拒收的原因 */
export interface TestSubmitResult {
    status: number;
    ms: number;
    code: string | null;
    message: string | null;
}

export interface FormVersionInfo {
    version: number;
    publishedAt: number;
    /** 发布人的名字（账号已删时为空） */
    publishedBy: string;
    note: string | null;
    /** 用这个版本提交的完成答卷数 */
    responses: number;
}

export interface FormVersionDiff {
    version: number | 'draft';
    /** 和哪一版比；第 1 版为 null（和空表单比） */
    against: number | null;
    changes: FormChange[];
    summary: string[];
}

// ── 分析（server/forms/analytics.ts、report.ts、translate.ts、import.ts） ─────────────
//   GET    /api/forms/:id/stats?…筛选                → FormStats
//   GET    /api/forms/:id/responses?…筛选&cursor&limit → { total, items: ResponseRow[], nextCursor, truncated }
//   GET    /api/forms/:id/responses/:rid             → ResponseDetail
//   DELETE /api/forms/:id/responses/:rid             → { ok: true }（编辑者以上；本体里的「表单答卷」对象一并删）
//   GET    /api/forms/:id/export?format=csv|xlsx&…筛选 → 文件（列按题目 key）
//   POST   /api/forms/:id/translate                  { locales, baseRev? } → TranslateResult
//   POST   /api/forms/:id/reports                    { ask } → { reply, report: SavedReport | null }（AI 要先问清楚时 report 为 null）
//   POST   /api/forms/:id/reports/:rid/followup      { ask } → { reply, report: SavedReport }
//   GET    /api/forms/:id/reports                    → { reports: SavedReport[] }
//   DELETE /api/forms/:id/reports/:rid               → { ok: true }
//   GET    /api/forms/:id/reports/:rid/html          → 自包含的 HTML 文件（不带脚本）
//   GET    /api/forms/:id/export?format=json[&responses=1] → ImportFile（整份表单导出，可带已完成的答卷；导入能往返）
//   POST   /api/forms/import                         { json: ImportFile | string } → FormRecord
//
// 筛选（查询参数）：from / to（YYYY-MM-DD，含首尾，按 tz 的本地日）、tz（相对 UTC 的分钟数，东八区 480，默认 0）、
// status（complete / partial / all）、locale、source、filters（JSON：[{ key, value }]，按答案筛选，多条同时满足）、q（答案里的文字检索）

export type ResponseStatusFilter = 'complete' | 'partial' | 'all';

export interface ResponseFilter {
    from?: string;
    to?: string;
    tz?: number;
    status?: ResponseStatusFilter;
    locale?: string;
    source?: string;
    answers?: Array<{ key: string; value: string }>;
    q?: string;
}

export interface ChoiceSummary {
    kind: 'choice';
    multiple: boolean;
    options: Array<{ value: string; label: string; count: number; pct: number }>;
    /** 填了追加填写的答卷数 */
    otherCount: number;
    other?: { key: string; value: string; label: string; filled: number; keywords: Array<{ word: string; count: number }>; recent: TextAnswer[] };
}
export interface NpsSummary { kind: 'nps'; dist: number[]; promoters: number; passives: number; detractors: number; score: number | null }
export interface NumericSummary { kind: 'numeric'; avg: number | null; median: number | null; min: number | null; max: number | null; dist: Array<{ value: number; count: number }> }
export interface MatrixSummary {
    kind: 'matrix';
    columns: Array<{ value: string; label: string }>;
    rows: Array<{ value: string; label: string; counts: number[]; answered: number; avg: number | null }>;
}
export interface TextSummary { kind: 'text'; keywords: Array<{ word: string; count: number }>; recent: TextAnswer[] }
export interface ConsentSummary { kind: 'consent'; accepted: number }

export interface TextAnswer {
    responseId: string;
    text: string;
    locale: string | null;
    source: string;
    submittedAt: number;
    /** 同一份答卷里第一道 NPS 题的分数 */
    nps: number | null;
}

export interface QuestionStat {
    id: string;
    key: string;
    type: string;
    title: string;
    stepIndex: number;
    /** 当前版本里已删除（历史版本里有） */
    deleted: boolean;
    answered: number;
    skipped: number;
    data: ChoiceSummary | NpsSummary | NumericSummary | MatrixSummary | TextSummary | ConsentSummary;
}

export interface FormStats {
    range: { from: string; to: string } | null;
    /** 有答卷的人（完成 + 未完成） */
    total: number;
    complete: number;
    partial: number;
    /** complete / total；没有答卷时 null */
    completionRate: number | null;
    avgDurationMs: number | null;
    medianDurationMs: number | null;
    /** 有答卷的人 → 走完第 1..n-1 步 → 提交；label 按请求语言写好 */
    funnel: Array<{ kind: 'responded' | 'step' | 'submit'; stepIndex?: number; label: string; count: number }>;
    /** 流失最多的一级：funnel[index] → funnel[index + 1] */
    biggestDrop: { index: number; count: number } | null;
    /** 每天完成数（有区间时按区间，没有时最近 30 天） */
    daily: Array<{ day: string; complete: number }>;
    breakdown: { locales: Record<string, number>; sources: Record<string, number>; devices: Record<string, number> };
    /** 逐题统计（按 status 筛选，缺省只算完成的答卷） */
    questions: QuestionStat[];
    /** 逐题分布只算了最新的 20,000 份时 true（有按答案筛选 / 检索时，概览数字也只在这些份里算）；份数、漏斗等在没有这两种筛选时总是全量 */
    truncated: boolean;
}

export interface ResponseRow {
    id: string;
    status: 'complete' | 'partial';
    version: number;
    locale: string;
    source: string;
    device: string;
    durationMs: number | null;
    /** 停在第几步（1 起）；完成的是步数 */
    lastStep: number;
    nps: number | null;
    createdAt: number;
    updatedAt: number;
    /** 从站内触达的弹窗里提交的（答卷 meta.onsite，提交时核对过来源）：那条站内触达；名字只给看得到它的人，看不到时 null（Kumi：计划 2026-11-22-ptengine-native Task 31） */
    onsite?: { id: string; name: string | null } | null;
}

export interface ResponseDetail extends ResponseRow {
    answers: Record<string, unknown>;
    meta: Record<string, string>;
    objectId: string | null;
    items: Array<{ questionId: string; key: string; title: string; type: string; display: string; deleted: boolean }>;
}

export interface TranslateResult {
    rev: number;
    /** 这次写进草稿的译文段数 */
    translated: number;
    /** 补译一次后仍没译出来的段数 */
    missing: number;
}

/** AI 报告：数字（sections[].result）全由程序按原始答卷算；summary / insight / caveats 是 AI 基于算好的结果写的 */
export interface AiReport {
    title: string;
    /** 参与分析的完成答卷数 */
    n: number;
    summary: string[];
    /** insight 给普通人看（不含统计术语）；technical 是统计依据 */
    sections: Array<{ result: AnalysisResult; insight: string; technical?: string }>;
    caveats: string[];
    /** 规划出的分析规格（追问修改时 AI 在它的基础上改） */
    specs: AnalysisSpec[];
    /** 原始分析需求 */
    request: string;
}

export interface SavedReport {
    id: string;
    title: string;
    report: AiReport;
    chat: Array<{ role: 'user' | 'assistant'; content: string }>;
    createdAt: number;
}

/** 导入文件（JSON）：把别处做过的调研整理成这个格式搬进来 */
/** 表单导出文件的标记（GET /api/forms/:id/export?format=json）：导入时认出它，和当前题目对不上的答案跳过、没有答卷时建成草稿 */
export const FORM_EXPORT_KIND = 'kumi-form-export';

export interface ImportFile {
    /** 本应用导出的文件（FORM_EXPORT_KIND）；手写的导入文件不带 */
    kind?: typeof FORM_EXPORT_KIND;
    exportedAt?: string;
    form: FormDef;
    responses: Array<{ answers: Record<string, unknown>; startedAt?: string; submittedAt?: string; durationMs?: number; locale?: Locale; device?: string; channel?: Channel }>;
    /** 导入后继续收集（live）还是暂停（paused，默认） */
    status?: 'live' | 'paused';
    /** 名称（缺省用表单标题） */
    name?: string;
}

// ── 公开端（匿名；server/forms/public.ts，填写端 runtime 共用） ─────────────────
//   GET  /f/:code                                  填写页（已发布版本）
//   GET  /f/p/:token                               预览页（草稿，不保存）
//   GET  /f/embed.js                               嵌入 / 弹窗脚本
//   POST /api/public/forms/:code/responses         SubmitBody → { responseId }；接口调用（没有 Origin）要 x-submit-key
//   错误：{ error, code, details? }，code 见 PublicErrorCode

/** 答卷来源：链接 / 内嵌 / 弹窗 / 接口（import 只由导入写入，公开端不收） */
export type Channel = 'link' | 'embed' | 'popup' | 'api';

/** 表单不收答卷的原因（填写页显示对应的状态页） */
export type ClosedReason = 'paused' | 'deadline' | 'limit';

export interface SubmitBody {
    /** 浏览器生成的答卷 id（r_ 开头）：分步提交用同一个 id 覆盖更新；不给时服务端生成 */
    responseId?: string;
    answers: Record<string, unknown>;
    locale?: string;
    /** 已走完几步（分步提交的未完成答卷，漏斗用）；完成时为步数 */
    stepIndex?: number;
    /** false = 分步提交的未完成答卷 */
    complete: boolean;
    /** 浏览器标识（本地存储里的随机 id，去重用） */
    clientId?: string;
    source?: Channel;
    durationMs?: number;
    /** 页面地址、来源页、utm_* 等（字符串键值，服务端截断） */
    meta?: Record<string, string>;
}

export type PublicErrorCode =
    | 'form_not_found' | 'form_paused' | 'form_closed' | 'form_full' | 'origin_not_allowed' | 'rate_limited'
    | 'invalid_answers' | 'invalid_body' | 'bad_submit_key' | 'already_submitted' | 'response_id_taken' | 'body_too_large';

export interface PublicErrorBody {
    error: string;
    code?: PublicErrorCode;
    /** invalid_answers 时：题目 key → 校验错误码（AnswerError / too_long） */
    details?: { fields?: Record<string, string> };
}
