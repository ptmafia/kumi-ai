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
