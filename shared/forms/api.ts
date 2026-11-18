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
 */
import type { EventRule, FormDef, Locale, Settings } from './form.ts';
import type { TemplateId } from './templates.ts';
import type { FormChange } from './aiEdit.ts';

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

export interface FormVersionInfo {
    version: number;
    publishedAt: number;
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
    /** 走到第几步（0 起）；完成时为步数 */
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
