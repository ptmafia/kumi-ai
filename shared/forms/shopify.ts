/**
 * 推送到 Shopify：类型与不依赖表单结构的小工具（前后端共用）。照 survey-form shared/shopify.ts；
 * Kumi：店铺连接不另存 Client ID / Secret，用工作空间里已有的 Shopify 集成（ShopifySync.integrationId），
 * 所以连接配置那几个类型（ShopifyConnectionInfo / Body、API 版本）不搬；推送记录的时间是毫秒数。
 *
 * 功能：受访者提交完整的正式答卷后，后端按表单里「邮箱题」的答案找到 Shopify 顾客，
 * 追加标签（tagsAdd）、写自定义字段（metafieldsSet）。题目怎么换算成标签 / 字段见 shopifyPush.ts。
 *
 * ⚠️ 推送配置（Settings.shopify）只在服务端用：公开接口下发表单定义前必须去掉它
 *    （backend/src/shopify/publicDef.ts），否则访客能看到「按哪道题认人、会打哪些标签」。
 *
 * 这个文件不 import shared/form.ts，form.ts 的 normalizeForm 可以放心引用这里。
 */

/** 支持写入的顾客字段类型（Shopify metafield type）。字段定义由店主在 Shopify 后台建好。 */
export const METAFIELD_TYPES = [
    'single_line_text_field',
    'multi_line_text_field',
    'list.single_line_text_field',
    'number_integer',
    'number_decimal',
    'date',
    'boolean'
] as const;

export type MetafieldType = (typeof METAFIELD_TYPES)[number];

export function isMetafieldType(v: unknown): v is MetafieldType {
    return typeof v === 'string' && (METAFIELD_TYPES as readonly string[]).includes(v);
}

/** 题目答案 → 顾客标签。 */
export interface ShopifyTagTarget {
    kind: 'tag';
    /** 选择题：选项值 → 要打的标签（可以多个）。没映射的选项用「前缀 + 选项文字」。 */
    byChoice?: Record<string, string[]>;
    /** 标签前缀，如数值题的 `nps_` → `nps_9`。 */
    prefix?: string;
}

/** 题目答案 → 顾客自定义字段。 */
export interface ShopifyMetafieldTarget {
    kind: 'metafield';
    namespace: string;
    key: string;
    type: MetafieldType;
    /** 选择题：选项值 → 写入值。没映射的选项写选项文字。 */
    byChoice?: Record<string, string>;
}

export type ShopifyTarget = ShopifyTagTarget | ShopifyMetafieldTarget;

export interface ShopifyBinding {
    /** 题目 id（不是 key）：和显示条件、跳转规则一样按 id 引用。 */
    questionId: string;
    target: ShopifyTarget;
}

/** 每张表单的推送配置（FormDef.settings.shopify）。缺省 = 不推送。 */
export interface ShopifySync {
    enabled: boolean;
    /** 用工作空间里哪一个 Shopify 集成（集成资产 id）。空 = 工作空间里只有一个时用它。 */
    integrationId: string;
    /** 用哪道邮箱题认顾客。 */
    emailQuestionId: string;
    /** 查不到顾客时新建（只带邮箱和标签）。缺省 = 跳过。 */
    createIfMissing: boolean;
    /** 固定标签（如活动名），排在最前面。 */
    constTags: string[];
    bindings: ShopifyBinding[];
    /** 测试数据（发布后测试链接 ?pt_preview_data=on 提交的答卷）也推送。缺省 = 只推正式答卷。 */
    pushTestData: boolean;
}

/** 整份答卷不推送的原因。 */
export type ShopifySkipReason = 'no_email' | 'invalid_email' | 'nothing_to_write' | 'customer_not_found' | 'not_connected';

export type ShopifySyncState = 'pending' | 'sent' | 'skipped' | 'failed';

export const SHOPIFY_LIMITS = {
    tagLength: 255,
    constTags: 50,
    bindings: 100,
    /** metafieldsSet 一次最多 25 个。 */
    metafieldsPerCall: 25,
    emailLength: 254,
    namespaceLength: 255,
    keyLength: 64
} as const;

export function emptyShopifySync(): ShopifySync {
    return { enabled: false, integrationId: '', emailQuestionId: '', createIfMissing: false, constTags: [], bindings: [], pushTestData: false };
}

// ── 小工具 ───────────────────────────────────────────────────────────

/**
 * 标签清洗：Shopify 用逗号分隔标签，所以逗号换成空格；连续空白合并、去首尾空白、截到 255 个字符。
 * 清洗后为空返回 null。
 */
export function sanitizeTag(raw: string): string | null {
    const s = raw.replace(/[,，]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, SHOPIFY_LIMITS.tagLength).trim();
    return s || null;
}

/** 清洗并按「不分大小写」去重，保持先后顺序。 */
export function uniqueTags(raw: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of raw) {
        const t = sanitizeTag(r);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push(t);
    }
    return out;
}

/** 邮箱粗校验：恰好一个 @、两边非空、域名带点且不以点开头结尾、无空白、不超过 254 个字符。 */
export function looksLikeEmail(s: string): boolean {
    if (!s || s.length > SHOPIFY_LIMITS.emailLength || /\s/.test(s)) return false;
    const parts = s.split('@');
    if (parts.length !== 2) return false;
    const [local, domain] = parts as [string, string];
    return !!local && domain.includes('.') && !domain.startsWith('.') && !domain.endsWith('.');
}

/**
 * 店铺域名归一：接受 `xxx.myshopify.com`，容忍 `https://`、末尾斜杠、`/admin/...` 路径和大写。
 * 只认 myshopify.com 的子域名（后端只往这里发请求，也就不会被拿来请求别的地址）。不合法返回 null。
 */
export function normalizeShopDomain(raw: string): string | null {
    const s = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
    // i18n-ignore：店铺域名格式（结构：没命中就是不合法的店铺地址）
    return /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(s) ? s : null;
}

/** 邮箱脱敏：`hello@example.com` → `h***@example.com`。 */
export function maskEmail(email: string): string {
    const at = email.lastIndexOf('@');
    if (at <= 0) return '***';
    return `${email[0]}***${email.slice(at)}`;
}

const NAMESPACE_RE = /^[A-Za-z0-9_-]{2,255}$/;
const FIELD_KEY_RE = /^[A-Za-z0-9_-]{2,64}$/;

function asRecord(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function cleanTagMap(v: unknown): Record<string, string[]> | undefined {
    const r = asRecord(v);
    if (!r) return undefined;
    const out: Record<string, string[]> = {};
    for (const [k, tags] of Object.entries(r)) {
        const list = Array.isArray(tags) ? uniqueTags(tags.filter((t): t is string => typeof t === 'string')) : [];
        if (list.length) out[k] = list;
    }
    return Object.keys(out).length ? out : undefined;
}

function cleanValueMap(v: unknown): Record<string, string> | undefined {
    const r = asRecord(v);
    if (!r) return undefined;
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(r)) if (typeof val === 'string' && val.trim()) out[k] = val.trim();
    return Object.keys(out).length ? out : undefined;
}

function cleanTarget(v: unknown): ShopifyTarget | null {
    const t = asRecord(v);
    if (!t) return null;
    if (t.kind === 'tag') {
        const prefix = typeof t.prefix === 'string' ? t.prefix.replace(/[,，]/g, ' ').slice(0, 100) : '';
        const byChoice = cleanTagMap(t.byChoice);
        return { kind: 'tag', ...(prefix ? { prefix } : {}), ...(byChoice ? { byChoice } : {}) };
    }
    if (t.kind === 'metafield') {
        const namespace = typeof t.namespace === 'string' ? t.namespace.trim() : '';
        const key = typeof t.key === 'string' ? t.key.trim() : '';
        if (!NAMESPACE_RE.test(namespace) || !FIELD_KEY_RE.test(key) || !isMetafieldType(t.type)) return null;
        const byChoice = cleanValueMap(t.byChoice);
        return { kind: 'metafield', namespace, key, type: t.type, ...(byChoice ? { byChoice } : {}) };
    }
    return null;
}

/**
 * 把任意输入整理成合法的推送配置（读旧数据、保存草稿时都走这里）。
 * 不认识的字段丢掉，不合法的绑定整条丢掉。输入不是对象时返回 undefined（= 没配置）。
 */
export function normalizeShopifySync(raw: unknown): ShopifySync | undefined {
    const r = asRecord(raw);
    if (!r) return undefined;
    const constTags = Array.isArray(r.constTags)
        ? uniqueTags(r.constTags.filter((t): t is string => typeof t === 'string')).slice(0, SHOPIFY_LIMITS.constTags)
        : [];
    const bindings: ShopifyBinding[] = [];
    if (Array.isArray(r.bindings)) {
        for (const b of r.bindings.slice(0, SHOPIFY_LIMITS.bindings)) {
            const br = asRecord(b);
            const target = cleanTarget(br?.target);
            if (br && typeof br.questionId === 'string' && br.questionId && target) bindings.push({ questionId: br.questionId, target });
        }
    }
    return {
        enabled: r.enabled === true,
        integrationId: typeof r.integrationId === 'string' ? r.integrationId.slice(0, 64) : '',
        emailQuestionId: typeof r.emailQuestionId === 'string' ? r.emailQuestionId : '',
        createIfMissing: r.createIfMissing === true,
        constTags,
        bindings,
        pushTestData: r.pushTestData === true
    };
}

// ── 管理接口的数据形状 ───────────────────────────────────────────────

/** 推送要用到的权限。 */
export const SHOPIFY_REQUIRED_SCOPES = ['read_customers', 'write_customers'] as const;

/** 工作空间里能用来推送的一个 Shopify 集成。 */
export interface ShopifyIntegrationInfo {
    id: string;
    name: string;
    /** 店铺地址（xxx.myshopify.com），认不出时为空。 */
    shop: string;
}

/** 连接自检结果（GET /api/forms/:id/shopify/status）。 */
export interface ShopifyStatus {
    /** 工作空间里的 Shopify 集成。 */
    integrations: ShopifyIntegrationInfo[];
    /** 这份表单推送会用哪一个（配置里选了的，或只有一个时那一个）；没有可用的为 null。 */
    integrationId: string | null;
    /** 表单配置了推送集成，但操作人看不到它（不回 id） */
    hiddenIntegration?: boolean;
    connected: boolean;
    /** 能连上店铺，且有推送需要的全部权限。 */
    ok: boolean;
    granted: string[];
    missing: string[];
    /** 连不上时给人看的原因。 */
    error: string | null;
}

/** 店铺里建好的顾客字段（metafield definition）。 */
export interface ShopifyCustomerField {
    name: string;
    namespace: string;
    key: string;
    /** Shopify 的类型名；不在 METAFIELD_TYPES 里的字段前端置灰。 */
    type: string;
    /** 字段设了「限定可选值」时的可选值。 */
    choices: string[] | null;
}

export interface ShopifySyncRecord {
    id: string;
    responseId: string;
    /** 脱敏后的邮箱。 */
    email: string | null;
    state: ShopifySyncState;
    /** 跳过原因码，或 Shopify 返回的原文；部分写入以 `partial: ` 开头。 */
    reason: string | null;
    attempts: number;
    tags: string[];
    metafields: Array<{ namespace: string; key: string; value: string }>;
    createdCustomer: boolean;
    /** Shopify 顾客的数字 id（从 GID 截出来），用来拼「在 Shopify 中查看」链接。 */
    customerId: string | null;
    createdAt: number;
    sentAt: number | null;
    canRetry: boolean;
    /** 测试数据（发布后测试链接提交的答卷）。 */
    test: boolean;
}

export const PARTIAL_PREFIX = 'partial: ';
/** 自动重试的次数上限，到了之后只能手动重推。 */
export const SHOPIFY_MAX_ATTEMPTS = 5;
