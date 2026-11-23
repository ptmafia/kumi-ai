/**
 * 表单渲染器：把一份 FormDef 渲染成可填写的多步表单。
 *
 * 纯 DOM、无依赖，渲染进 shadow root（与宿主样式互不影响）。三处复用：
 *   - 编辑器里的预览（mode: 'preview'，不发任何请求）
 *   - 公开填写页（standalone.ts，mode: 'live'）
 *   - embed.js 创建的 iframe（同上，embedded: true，事件交给宿主页面执行）
 *
 * 重渲染策略：换步骤 / 换语言时整步重画；点选类题目只重画那一道题；
 * 文本输入只改答案不重画（否则光标会丢）。
 */

import type { ClosedReason, PublicErrorBody, SubmitBody } from '../../../../shared/forms/api.ts';
import {
    allQuestions, detailKey, detailValue, dirOf, evaluateCondition, fieldNames, findQuestion, hasOptions, isEmptyAnswer, isLocale, isMultiChoice, isShown, progressTtlMs, questionNumbers, showsDescription, type DescriptionKind,
    carryCandidates, carryOf, LOCALE_NAMES, matchLocale, normalizeForm, pruneCarriedAnswers, resolveNext, resolvedQuestion, toggleMultiValue, tx, validateAnswer,
    type AnswerError, type Answers, type AnswerValue, type ChoiceOption, type EventRule, type EventTrigger,
    type FormDef, type Locale, type LText, type MatrixQuestion, type PageBlocks, pageTexts, type Question, type Step, type StepItem, type SurveyEventDetail
} from '../../../../shared/forms/form.ts';
import { resolveAnswers } from '../../../../shared/forms/lint.ts';
import { answerText, optionText } from '../../../../shared/forms/answerText.ts';
import { pipeTemplate, pipeToken, questionNumbers as pipeNumbers, resolvePipes, txPiped } from '../../../../shared/forms/piping.ts';
import { dispatchTargets } from './events.ts';
import { sys, type SysKey } from './i18n.ts';
import { CSS as STYLE } from './style.ts';
import type { MountOptions, SurveyHandle } from './types.ts';

export type { MountOptions, SurveyHandle } from './types.ts';
export { dispatchTargets } from './events.ts';

/** goTo 用的开始页标识（编辑器预览「跳到开始页」）。 */
export const WELCOME_ID = '__welcome';

const RETRY_DELAYS = [1000, 3000, 9000];
/** 单次提交请求的超时：移动网络卡住时不要一直停在「提交中…」，超时后走重试。 */
const REQUEST_TIMEOUT_MS = 15000;

type View =
    | { kind: 'welcome' }
    | { kind: 'step' }
    | { kind: 'ending'; id: string }
    | { kind: 'closed'; reason: 'paused' | 'deadline' | 'limit' }
    | { kind: 'done' };

interface Progress {
    v: 1;
    t: number;
    answers: Answers;
    stepIndex: number;
    stack: number[];
    responseId: string;
    startedAt: number | null;
    fired: string[];
}

// ── 小工具 ───────────────────────────────────────────────────────────

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, unknown> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') el.className = String(v);
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
        else if (k === 'value' && 'value' in el) (el as HTMLInputElement).value = String(v);
        else if (k === 'checked' && 'checked' in el) (el as HTMLInputElement).checked = Boolean(v);
        else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
    return el;
}

function randomId(prefix: string): string {
    const b = new Uint8Array(12);
    crypto.getRandomValues(b);
    let s = '';
    for (const x of b) s += (x % 36).toString(36);
    return `${prefix}_${s}`;
}

function hashSeed(s: string): number {
    let h1 = 2166136261;
    for (let i = 0; i < s.length; i++) { h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 16777619); }
    return h1 >>> 0;
}

function seededShuffle<T>(arr: T[], seed: string): T[] {
    let a = hashSeed(seed);
    const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j]!, out[i]!]; }
    return out;
}

function store(kind: 'local' | 'session') {
    const get = (): Storage | null => { try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch { return null; } };
    return {
        get(key: string): string | null { try { return get()?.getItem(key) ?? null; } catch { return null; } },
        set(key: string, v: string): void { try { get()?.setItem(key, v); } catch { /* 存不了就算了 */ } },
        del(key: string): void { try { get()?.removeItem(key); } catch { /* 同上 */ } }
    };
}
const ls = store('local');

/** 浏览器标识：本地存储里的随机 id（存不了时每次新生成），服务端按它做「同一浏览器」的统计与去重 */
function clientId(): string {
    const k = 'kumi-form:cid';
    let id = ls.get(k);
    if (!id || !/^c_[a-z0-9]{8,40}$/.test(id)) { id = randomId('c'); ls.set(k, id); }
    return id;
}

export function contrastText(hex: string): string {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return '#fff';
    const n = parseInt(m[1]!, 16);
    const lin = (c: number) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return L > 0.45 ? '#101C1F' : '#fff';
}

/**
 * `[文字](https://…)` → 链接节点（只认 http/https，新窗口打开）；其余原样作为文字。
 * piped：链接只认模板原文里的写法，引用换进来的答案一律当纯文字（填写者在前面填的「[x](https://…)」不会变成链接）。
 */
function linkify(text: string, piped: (s: string) => string = s => s): Array<Node | string> {
    const out: Array<Node | string> = [];
    const re = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    let last = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
        if (m.index > last) out.push(piped(text.slice(last, m.index)));
        const a = document.createElement('a');
        a.href = m[2]!;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = piped(m[1]!);
        // 点链接不要顺带勾上勾选框
        a.addEventListener('click', e => e.stopPropagation());
        out.push(a);
        last = m.index + m[0].length;
    }
    if (last < text.length) out.push(piped(text.slice(last)));
    return out;
}

export function hexOrNull(v: string | undefined): string | null {
    return v && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim() : null;
}

/** 两个 #RRGGBB 按比例混色（a 占 pct%）。在 JS 里算好，不用 CSS color-mix（Chrome 111 / Safari 16.2 以下不支持）。 */
export function mixHex(a: string, b: string, pct: number): string {
    const na = parseInt(a.slice(1), 16), nb = parseInt(b.slice(1), 16);
    const ch = (shift: number) => Math.round((((na >> shift) & 255) * pct + ((nb >> shift) & 255) * (100 - pct)) / 100);
    return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}

export function rgbTriplet(hex: string): string {
    const n = parseInt(hex.slice(1), 16);
    return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

export const RADIUS: Record<string, string> = { none: '0px', md: '8px', lg: '16px', pill: '999px' };

/**
 * 圆角 → CSS 变量。--r：按钮、选项、输入框；--rb：图片、多行输入、优惠券这类方块；--rc：外框卡片。
 * 胶囊（pill）只把按钮、选项、输入框做成全圆角，方块和卡片用较大的圆角，免得被压成椭圆。
 */
export function radiusVars(radius: string | undefined): Record<string, string> {
    if (radius === 'pill') return { '--r': '999px', '--rb': '16px', '--rc': '20px' };
    const r = RADIUS[radius ?? 'md'] ?? '8px';
    return { '--r': r, '--rb': r, '--rc': `calc(${r} + 4px)` };
}

function contextFromLocation(): Record<string, string> {
    const ctx: Record<string, string> = {};
    try {
        ctx.page_url = location.href.slice(0, 1000);
        if (document.referrer) ctx.referrer = document.referrer.slice(0, 1000);
        const q = new URLSearchParams(location.search);
        // onsite：从站内触达的弹窗里填的（弹窗里的表单页地址带 onsite=<那条站内触达的 id>，server/onsite/envelope.ts）
        for (const [k, v] of q) if ((k.startsWith('utm_') || k === 'src' || k === 'onsite') && v) ctx[k] = v.slice(0, 200);
    } catch { /* 拿不到就不带 */ }
    return ctx;
}

/**
 * 答案换成给人看的字段：键是对外字段名（fieldNames），值是选项文字（默认语言）。
 * 多选保留数组，其余都转成字符串；「其他」的追加填写带在选项后面，如「其他（自己做咖啡）」。
 */
export function readableFields(def: FormDef, a: Answers): Record<string, string | string[]> {
    const names = fieldNames(def);
    const L = (t: Parameters<typeof tx>[0]) => tx(t, def.defaultLocale, def.defaultLocale);
    const out: Record<string, string | string[]> = {};
    for (const { q: raw } of allQuestions(def)) {
        const v = a[raw.key];
        if (isEmptyAnswer(v)) continue;
        // 继承选项的题自己没有 options / rows，要按这个人的作答先解析出来。
        const q = resolvedQuestion(def, raw, a, def.defaultLocale);
        const name = names.get(q.id) ?? q.key;
        if (hasOptions(q)) {
            const labels = (Array.isArray(v) ? v : [String(v)])
                .map(x => optionText(q, String(x), a, def.defaultLocale, def.defaultLocale));
            out[name] = isMultiChoice(q) ? labels : labels.join(', ');
        } else if (q.type === 'matrix' && v && typeof v === 'object' && !Array.isArray(v)) {
            const m = v as Record<string, string>;
            out[name] = q.rows.filter(r => m[r.value]).map(r => {
                const col = q.columns.find(c => c.value === m[r.value]);
                return `${L(r.label) || r.value}: ${col ? L(col.label) || col.value : m[r.value]}`;
            }).join('; ');
        } else {
            out[name] = String(v);
        }
    }
    return out;
}

/**
 * 要写进访客用户属性的值：属性名 → 这道题的答案（同 readableFields 的文字，多选用逗号连接）。
 * 题目自己设的属性名照写。
 * 没答的题不写；多道题写同一个属性时，后面的题覆盖前面的。
 */
export function userTagValues(def: FormDef, a: Answers): Record<string, string> {
    const names = fieldNames(def);
    const fields = readableFields(def, a);
    const out: Record<string, string> = {};
    for (const { q } of allQuestions(def)) {
        if (!q.userTags?.length) continue;
        const name = names.get(q.id) ?? q.key;
        const v = fields[name];
        if (v === undefined) continue;
        const text = Array.isArray(v) ? v.join(',') : v;
        for (const tag of q.userTags ?? []) out[tag] = text;
    }
    return out;
}

// ── 挂载 ─────────────────────────────────────────────────────────────

export function mountSurvey(container: HTMLElement, opts: MountOptions): SurveyHandle {
    const live = opts.mode === 'live';
    /**
     * 编辑器画布（Kumi：编辑器中间就是这个渲染器）：每道题都画出来，不按显示条件、引用落空、继承为空去隐藏；
     * 选项继承的题没作答时照来源题的候选全集画，引用没作答时显示「〔第 2 题的答案〕」—— 设计者得看得见、点得到每一道题
     * （照 survey-form 画布：继承题按候选全集画、引用显示成占位）。
     */
    const canvas = !live && !!opts.canvas;
    const shown = (it: StepItem): boolean => canvas || isShown(def, it, answers);
    const code = opts.code ?? 'preview';
    const progressKey = `kumi-form:${code}`;
    const doneKey = `kumi-form:done:${code}`;

    const host = document.createElement('div');
    container.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = STYLE;
    const wrap = document.createElement('div');
    wrap.className = 'pt-wrap';
    root.append(styleEl, wrap);

    let def: FormDef = normalizeForm(opts.def);
    let forcedLocale: Locale | null = opts.locale && isLocale(opts.locale) ? opts.locale : null;
    let locale: Locale = pickLocale();
    let view: View = { kind: 'step' };
    let stepIndex = 0;
    let stack: number[] = [];
    let answers: Answers = {};
    let errors: Record<string, AnswerError> = {};
    let responseId = randomId('r');
    let startedAt: number | null = null;
    let started = false;
    let fired = new Set<string>();
    let submitting = false;
    let submitFailed = false;
    let pending: Promise<unknown> = Promise.resolve();
    let redirectTimer: ReturnType<typeof setTimeout> | null = null;
    let destroyed = false;
    const orderCache = new Map<string, { sig: string; order: ChoiceOption[] }>();
    const qNodes = new Map<string, HTMLElement>();
    let actionsSlot: HTMLElement | null = null;

    /**
     * 发给外层页面（embed.js）。目标 origin 用握手时确定的宿主 origin，不用 '*'：
     * 别的网站把填写页套进 iframe 时拿不到这些消息。带答案的事件消息在宿主 origin 未知时不发。
     */
    function toParent(msg: Record<string, unknown>, sensitive = false): void {
        if (!opts.embedded) return;
        const target = opts.getParentOrigin?.() ?? null;
        if (!target && sensitive) return;
        try { window.parent.postMessage({ __kumiform: 1, code, ...msg }, target ?? '*'); } catch { /* 静默 */ }
    }

    // ── 初始状态 ──
    if (opts.closed) view = { kind: 'closed', reason: opts.closed };
    else if (live && def.settings.oncePerBrowser && ls.get(doneKey)) view = { kind: 'done' };
    else if (live && def.settings.saveProgress) restoreProgress();
    // 开了开始页、又不是接着上次填的：先显示开始页。
    if (view.kind === 'step' && def.welcome?.enabled && !started && stepIndex === 0) view = { kind: 'welcome' };
    if (opts.startAt && (view.kind === 'step' || view.kind === 'welcome')) goToInternal(opts.startAt);

    function pickLocale(): Locale {
        if (forcedLocale) return forcedLocale;
        try {
            const q = new URLSearchParams(location.search).get('lang');
            const m = matchLocale(q, def.locales);
            if (m) return m;
        } catch { /* 无 location */ }
        const det = def.settings.localeDetection;
        if (det === 'browser') {
            for (const l of navigator.languages ?? [navigator.language]) {
                const m = matchLocale(l, def.locales);
                if (m) return m;
            }
        } else if (det === 'page') {
            const m = matchLocale(opts.pageLang ?? document.documentElement.lang, def.locales);
            if (m) return m;
        }
        return def.defaultLocale;
    }

    const T = (k: SysKey, vars?: Record<string, string | number>) => sys(locale, k, vars);

    /**
     * 题干里引用的前面那道题的答案（`{{a:题目id}}`）。每次取值都读当前的 answers，
     * 所以恢复进度、改了上一步的答案再回来，都拿得到最新的。
     * 来源题必须在前面的步骤（发布前校验保证），所以渲染这一步时它一定已经答过了；
     * 万一取不到（表单发布后又给来源题加了显示条件 / 加了跳过它的规则），就留空。
     */
    const pipeGet = (id: string): string => {
        const q = findQuestion(def, id);
        if (!q) return '';
        // ⚠️ 必须先解析继承：被引用的那道题自己可能是「选项继承来的」，它的 options 是空的，
        // 直接拿原定义去翻会找不到选项、把**选项值**原样吐出来 —— 题干会变成
        // 「在 option_2 这个场景，您现在通常穿什么鞋？」（上平台实测到的）。
        // 而「多选 → 继承成单选 → 题干引用那道单选」正是这条链最主要的用法，所以这里必须走解析后的题。
        //
        // otherAsDetail：选了「其他」的人，句子里放他自己填的那个词（「您对模块E的满意度如何？」），
        // 不是「其他（模块E）」—— 那是报表的写法，读起来不像话。
        const text = answerText(R(q), answers, { locale, fallback: def.defaultLocale, otherAsDetail: true });
        return text || !canvas ? text : pipeTemplate(pipeToken(id), x => pipeNumbers(def).get(x) ?? null, locale);
    };
    const X = (text: Parameters<typeof tx>[0]) => txPiped(text, locale, def.defaultLocale, pipeGet);

    function restoreProgress(): void {
        const raw = ls.get(progressKey);
        if (!raw) return;
        try {
            const p = JSON.parse(raw) as Progress;
            if (p.v !== 1 || Date.now() - p.t > progressTtlMs(def.settings)) { ls.del(progressKey); return; }
            if (p.stepIndex < 0 || p.stepIndex >= def.steps.length) return;
            answers = p.answers ?? {};
            // 上次填到一半之后表单改过（来源题的选项删了几个）：恢复进度时也要清一遍。
            pruneCarriedAnswers(def, answers);
            stepIndex = p.stepIndex;
            stack = (p.stack ?? []).filter(i => i >= 0 && i < def.steps.length);
            responseId = p.responseId || responseId;
            startedAt = p.startedAt ?? null;
            started = !!p.startedAt;
            fired = new Set(p.fired ?? []);
        } catch { ls.del(progressKey); }
    }

    function saveProgress(): void {
        if (!live || !def.settings.saveProgress || !started) return;
        const p: Progress = { v: 1, t: Date.now(), answers, stepIndex, stack, responseId, startedAt, fired: [...fired] };
        ls.set(progressKey, JSON.stringify(p));
    }

    // ── 网络 ──
    function headers(): Record<string, string> {
        const hd: Record<string, string> = { 'content-type': 'application/json' };
        return hd;
    }

    /** 填写者实际走过的步骤（含当前这步），按走的顺序、不重复。提交和题号共用这一份口径。 */
    function visitedSteps(): number[] {
        const out: number[] = [];
        for (const i of [...stack, stepIndex]) if (def.steps[i] && !out.includes(i)) out.push(i);
        return out;
    }

    function visitedPath(): string[] {
        return visitedSteps().map(i => def.steps[i]!.id);
    }

    /** 请求体在调用时就定下来（分步提交是排队发的，不能等到发送时才读当时的状态）。 */
    function buildBody(complete: boolean): SubmitBody {
        // 只提交按跳转规则实际会经过的步骤里的答案：退回改走别的分支后，旧分支填过的内容不再入库。
        return {
            responseId,
            complete,
            locale,
            answers: resolveAnswers(def, answers).answers,
            // 已走完几步（漏斗用）：未完成的是走过的最远一步的序号（1 起，分步提交发生在走完这一步时）；完成的是步数
            stepIndex: complete ? def.steps.length : Math.max(0, ...visitedPath().map(id => def.steps.findIndex(s => s.id === id) + 1)),
            durationMs: startedAt ? Date.now() - startedAt : undefined,
            clientId: clientId(),
            source: opts.channel ?? 'link',
            meta: opts.context ?? contextFromLocation()
        };
    }

    async function postResponse(body: SubmitBody): Promise<{ ok: boolean; status: number; body: unknown }> {
        let last: { ok: boolean; status: number; body: unknown } = { ok: false, status: 0, body: null };
        for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
            try {
                const ac = typeof AbortController === 'function' ? new AbortController() : null;
                const timer = ac ? setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS) : null;
                let res: Response;
                try {
                    // 不带 Cookie：匿名提交与登录态无关
                    res = await fetch(`${opts.apiBase}/responses`, { method: 'POST', headers: headers(), body: JSON.stringify(body), credentials: 'omit', signal: ac?.signal });
                } finally {
                    if (timer) clearTimeout(timer);
                }
                const json = await res.json().catch(() => null);
                last = { ok: res.ok, status: res.status, body: json };
                if (res.ok) return last;
                if (res.status < 500 && res.status !== 429) return last;
            } catch {
                last = { ok: false, status: 0, body: null };
            }
            if (attempt < RETRY_DELAYS.length) await new Promise(r => setTimeout(r, RETRY_DELAYS[attempt]));
            if (destroyed) return last;
        }
        return last;
    }

    // ── 事件 ──
    // 自定义事件只在表单内嵌 / 弹窗放到别人网站上时派发（交给 embed.js 在宿主页面上执行）；Kumi 托管的链接页不派发（设计 §14-3）。
    function emit(rule: EventRule, trigger: EventTrigger): void {
        const detail: SurveyEventDetail = { formId: code, responseId, trigger, step: stepIndex + 1, locale, answers: { ...answers } };
        try { opts.onEvent?.(rule.name, detail); } catch (e) { console.warn(e); }
        if (!live || !opts.embedded) return; // 预览只回调；链接页不派发
        toParent({ type: 'event', name: rule.name, detail, targets: rule.targets }, true);
    }

    /**
     * 内置事件 `kumi_form_submit` / `kumi_form_step_complete`：嵌入时在宿主页面派发 CustomEvent、推 dataLayer，有 ptengine.track 时也调用。
     * 三路同一个名字；Kumi 落地页在客户域名上的表单提交也是这一个事件（落地页信标只管埋点点击，不重复发表单提交，见 server/landing-pages/compile.ts beaconScript）。
     * 不带答案（答案里可能有联系方式；要带答案的用自定义事件）。
     */
    function emitBuiltin(trigger: 'submit' | 'step_complete'): void {
        if (!live || !opts.embedded) return;
        const detail: SurveyEventDetail = { formId: code, responseId, trigger, step: stepIndex + 1, locale, answers: {} };
        toParent({ type: 'event', name: `kumi_form_${trigger}`, detail, targets: { window: true, dataLayer: true, ptengine: true, parent: false } }, true);
    }

    /**
     * 提交成功后告诉宿主（embed.js 的 KumiForm.mount 用它回调 onSubmit）。
     * 与自定义事件无关、不需要配置；带答案，只发给握手确定的宿主 origin。
     */
    function notifySubmitted(): void {
        if (!opts.embedded) return;
        const resolved = resolveAnswers(def, answers).answers;
        toParent({ type: 'submit', responseId, locale, answers: resolved, fields: readableFields(def, resolved), userTags: userTagValues(def, resolved) }, true);
        // 不带答案的「提交了」：宿主 origin 未知时（例如 Kumi 托管落地页带 CSP sandbox，是不透明源）也能发，落地页的数据信标靠它数提交
        toParent({ type: 'submitted' });
    }

    function fire(trigger: EventTrigger, stepId?: string): void {
        if (trigger === 'submit' || trigger === 'step_complete') emitBuiltin(trigger);
        for (const r of def.events) {
            if (r.trigger !== trigger || !r.name) continue;
            if (trigger === 'step_complete' && r.stepId && r.stepId !== '*' && r.stepId !== stepId) continue;
            emit(r, trigger);
        }
    }

    function checkAnswerMatches(step: Step): void {
        const ids = new Set(step.items.filter(i => i.kind === 'question').map(i => i.id));
        for (const r of def.events) {
            if (r.trigger !== 'answer_match' || !r.condition || !r.name || fired.has(r.id)) continue;
            if (!ids.has(r.condition.questionId)) continue;
            if (evaluateCondition(r.condition, def, answers)) { fired.add(r.id); emit(r, 'answer_match'); }
        }
    }

    // ── 答案 ──
    function markStarted(): void {
        if (started) return;
        started = true;
        startedAt = Date.now();
        fire('start');
    }

    function setAnswer(q: Question, value: AnswerValue | undefined, redraw: boolean): void {
        const shownBefore = shownSignature();
        if (value === undefined || isEmptyAnswer(value)) delete answers[q.key];
        else answers[q.key] = value;
        // 这一答可能让下游继承题的选项变少：把已经选不到的答案清掉，并连带清掉它的报错。
        // 不清的话填写者会看到「一个都没选中、却说选项无效」。
        const pruned = pruneCarriedAnswers(def, answers);
        if (pruned) for (const k of Object.keys(errors)) if (answers[k] === undefined) delete errors[k];
        if (pruned || shownSignature() !== shownBefore) {
            // 有题因为这次作答出现或消失：整步重画（题号也跟着变），焦点留在刚答的这道题上。
            const focusKey = (root.activeElement as HTMLElement | null)?.getAttribute('data-f');
            markStarted();
            if (errors[q.key]) { const e = validateAnswer(R(q), answers[q.key], answers); if (e) errors[q.key] = e; else delete errors[q.key]; }
            // 刚被隐藏的题不再报错。
            const step = def.steps[stepIndex];
            for (const it of step?.items ?? []) if (it.kind === 'question' && !shown(it)) delete errors[it.key];
            render();
            saveProgress();
            if (focusKey) (qNodes.get(q.id)?.querySelector(`[data-f="${CSS.escape(focusKey)}"]`) as HTMLElement | null)?.focus();
            return;
        }
        markStarted();
        if (errors[q.key]) {
            const e = validateAnswer(R(q), answers[q.key], answers);
            if (e) errors[q.key] = e; else delete errors[q.key];
            if (!redraw) refreshError(q);
        }
        if (redraw) redrawQuestion(q);
        refreshActions();
        saveProgress();
    }

    function setOther(q: Question, o: ChoiceOption, text: string): void {
        const k = detailKey(q, o);
        if (text) answers[k] = text; else delete answers[k];
        markStarted();
        if (errors[q.key] === 'other_required' && text) { delete errors[q.key]; refreshError(q); }
        saveProgress();
    }

    function errText(raw: Question, e: AnswerError): string {
        const q = R(raw);
        const vars: Record<string, string | number> = {};
        if (q.type === 'multiple') { vars.min = q.minSelect ?? 1; vars.max = q.maxSelect ?? q.options.length; }
        if (q.type === 'text' || q.type === 'textarea') { vars.min = q.minLength ?? 0; vars.max = q.maxLength ?? 0; }
        if (q.type === 'nps') { vars.min = 0; vars.max = 10; }
        if (q.type === 'rating') { vars.min = 1; vars.max = q.max; }
        if (q.type === 'scale') { vars.min = q.min; vars.max = q.max; }
        if (q.type === 'number') { vars.min = q.min ?? '−∞'; vars.max = q.max ?? '∞'; }
        if (e === 'other_required' && 'options' in q) {
            // 指明是哪个选项的追加填写没填。
            const v = answers[q.key];
            const picked = Array.isArray(v) ? v : [v];
            const o = q.options.find(o => picked.includes(o.value) && o.allowOther && !o.detailOptional && isEmptyAnswer(detailValue(answers, q, o)));
            vars.opt = o ? X(o.label) : '';
        }
        return T(e, vars);
    }

    // ── 渲染 ──
    function applyTheme(): void {
        host.style.setProperty('--acc', def.theme.accent || '#25AC00');
        host.style.setProperty('--on-acc', contrastText(def.theme.accent || '#25AC00'));
        for (const [k, v] of Object.entries(radiusVars(def.theme.radius))) host.style.setProperty(k, v);
        // 设计规范带来的背景 / 文字色 / 字体：有就覆盖 :host 上的默认值，没有就撤掉（编辑器里能来回切）。
        const bg = hexOrNull(def.theme.background);
        const fg = hexOrNull(def.theme.foreground);
        setOrRemove('--bg', bg);
        setOrRemove('--surface', bg ? mixHex(fg ?? '#101C1F', bg, 6) : null);
        setOrRemove('--line', bg ? mixHex(fg ?? '#101C1F', bg, 12) : null);
        setOrRemove('--ink', fg ? rgbTriplet(fg) : null);
        setOrRemove('font-family', def.theme.fontFamily?.trim() ? `${def.theme.fontFamily}, system-ui, sans-serif` : null);
        host.setAttribute('lang', locale);
        // 方向只跟语言走：阿拉伯语整页从右往左，样式用的都是逻辑属性（start / end），跟着翻转。
        host.setAttribute('dir', dirOf(locale));
    }

    function setOrRemove(prop: string, value: string | null): void {
        if (value) host.style.setProperty(prop, value);
        else host.style.removeProperty(prop);
    }

    /** 题号：按显示条件此刻不显示的题不占号，免得题号跳着走。 */
    /** 题号：口径在 shared/form.ts 的 questionNumbers 里（和提交的 path 共用「走过的步骤」）。 */
    function numbering(): Map<string, number> {
        // 画布：按整份表单的顺序编号（和编辑器左栏一致），不按「走过的步骤」
        if (canvas) return pipeNumbers(def);
        return questionNumbers(def, visitedSteps(), answers);
    }

    /** 当前步骤里此刻显示的题（显示条件随答案变，变了就整步重画）。 */
    function shownSignature(): string {
        const step = view.kind === 'step' ? def.steps[stepIndex] : undefined;
        return step ? step.items.filter(it => shown(it)).map(it => it.id).join(',') : '';
    }

    /**
     * 这道题此刻的题目定义：选项继承的，按来源题的作答现算出选项 / 矩阵行。
     * 渲染、校验、报错文案都走它 —— 口径只有这一份（`shared/form.ts` 的 resolvedQuestion）。
     */
    function R<T extends Question>(q: T): T {
        const r = resolvedQuestion(def, q, answers, locale) as T;
        if (!canvas || !carryOf(q)) return r;
        // 画布：来源题还没作答时照候选全集画（不画成空白）
        const cands = carryCandidates(def, q);
        if (q.type === 'matrix') return ((r as MatrixQuestion).rows.length ? r : { ...r, rows: cands.map(o => ({ id: o.id, value: o.value, label: o.label })) }) as T;
        return 'options' in r && (r as { options: ChoiceOption[] }).options.length ? r : ({ ...r, options: cands } as T);
    }

    /** `q` 必须是 `R()` 解析过的（继承来的选项每答一次就可能变，签名跟着变 → 自动重新洗牌）。 */
    function orderedOptions(q: Question & { options: ChoiceOption[] }): ChoiceOption[] {
        const randomize = 'randomize' in q && q.randomize;
        if (!randomize) return q.options;
        const sig = q.options.map(o => o.id).join(',');
        const hit = orderCache.get(q.id);
        if (hit && hit.sig === sig) return hit.order.map(o => q.options.find(x => x.id === o.id) ?? o);
        // 「其他」固定在最后，不参与打乱。
        const fixed = q.options.filter(o => o.isOther);
        const order = [...seededShuffle(q.options.filter(o => !o.isOther), `${responseId}:${q.id}`), ...fixed];
        orderCache.set(q.id, { sig, order });
        return order;
    }

    function render(): void {
        if (destroyed) return;
        applyTheme();
        qNodes.clear();
        actionsSlot = null;
        const heroPage = view.kind === 'welcome' ? def.welcome : view.kind === 'ending' ? (def.endings.find(x => x.id === (view as { id: string }).id) ?? def.endings[0]) : null;
        const side = !!heroPage && heroPage.imageLayout === 'side' && httpsUrl(heroPage.image);
        const sv = h('div', { class: `sv${opts.bare ? ' bare' : ''}${side ? ' has-side' : ''}` });
        // 分栏版式要更宽：在宿主元素上打标记，外层页面据此放宽（样式在 shadow DOM 里，外面看不到 .has-side）。
        host.toggleAttribute('data-wide', !!side);
        const isStep = view.kind === 'step';
        if (def.theme.showProgress && (isStep || view.kind === 'ending')) {
            const pct = view.kind === 'ending' ? 100 : ((stepIndex + 1) / (def.steps.length + 1)) * 100;
            sv.append(h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${pct}%` })));
        }
        const inner = h('div', { class: 'in' });
        // 顶栏（步骤数、语言切换、关闭）什么都没有时不占位，免得开始页 / 结束页上方空一行。
        const top = renderTop();
        if (top.textContent || top.querySelector('select, button')) inner.append(top);
        if (side) sv.append(h('div', { class: 'hero-img', style: `background-image:url("${side.replace(/["\\]/g, '')}")`, role: 'img', 'aria-hidden': 'true' }));
        if (view.kind === 'step') renderStep(inner);
        else if (view.kind === 'welcome') renderWelcome(inner);
        else if (view.kind === 'ending') renderEnding(inner, view.id);
        else if (view.kind === 'closed') renderStatus(inner, view.reason);
        else renderStatus(inner, 'done');
        sv.append(inner);
        if (def.theme.showBranding) sv.append(h('div', { class: 'brand' }, T('branding')));
        wrap.replaceChildren(sv);
    }

    /** 标题下方的说明文字；外观里关掉了这一类说明（表单 / 步骤 / 题目）时不显示。 */
    function descText(d: LText | undefined, kind: DescriptionKind): string {
        return showsDescription(def.theme, kind) ? X(d) : '';
    }

    function renderTop(): HTMLElement {
        const left = view.kind === 'step' && def.steps.length > 1 && def.theme.showStepCount !== false ? T('stepOf', { x: stepIndex + 1, y: def.steps.length }) : '';
        const right = h('div', { class: 'top-r' });
        if (def.theme.showLanguageSwitcher && def.locales.length > 1) {
            const sel = h('select', { class: 'lang', 'aria-label': T('language'), onchange: (e: Event) => { forcedLocale = (e.target as HTMLSelectElement).value as Locale; locale = forcedLocale; render(); } });
            for (const l of def.locales) sel.append(h('option', { value: l, selected: l === locale }, LOCALE_NAMES[l]));
            sel.value = locale;
            right.append(sel);
        }
        if (opts.closable) right.append(h('button', { class: 'x', type: 'button', 'aria-label': T('close'), onclick: () => { fire('close'); opts.onClose?.(); } }, '×'));
        return h('div', { class: 'top' }, h('span', null, left), right);
    }

    function renderStep(inner: HTMLElement): void {
        const step = def.steps[stepIndex];
        if (!step) return;
        const head = h('div', { class: 'head' });
        // 外观里关掉的标题当作没写（内容保留）。
        const formTitle = def.theme.showFormTitle === false ? '' : X(def.title);
        const stepTitle = def.theme.showStepTitle === false ? '' : X(step.title);
        // 每一步（包括第 1 步）都是：表单标题小字在上，步骤标题大字在下，和编辑器画布一致。
        // data-kumi-select="__form"：编辑器预览里点表单标题即选中「表单标题与说明」
        if (formTitle) head.append(h('p', { class: 'form-title', 'data-kumi-select': '__form' }, formTitle));
        if (stepTitle) head.append(h('h2', null, stepTitle));
        if (stepIndex === 0) {
            const fd = descText(def.description, 'form');
            if (fd) head.append(h('p', null, fd));
        }
        const sd = descText(step.description, 'step');
        if (sd) head.append(h('p', null, sd));
        // 页头什么都没有（标题、说明都没写或都隐藏了）就不放，免得题目上面空出一段。
        if (head.childElementCount) inner.append(head);

        const nums = numbering();
        for (const it of step.items) {
            // 说明块同样按引用落空跳过（survey-form 1.21.0 的口径，填写端原来漏了说明块）
            if (!shown(it)) continue;
            if (it.kind === 'note') {
                const c = X(it.content);
                if (!c) continue;
                const color = it.color === 'accent' ? 'var(--acc)' : it.color && /^#[0-9a-f]{6}$/i.test(it.color) ? it.color : '';
                inner.append(h('p', { class: `note note-${it.size ?? 'md'}`, style: color ? `color:${color}` : undefined }, c));
                continue;
            }
            const node = renderQuestion(it, nums.get(it.id) ?? 0);
            qNodes.set(it.id, node);
            inner.append(node);
        }
        if (submitFailed) {
            inner.append(h('div', { class: 'banner', role: 'alert' },
                h('div', null, h('b', null, T('submitFailed')), T('submitFailedHint')),
                h('button', { class: 'btn btn-s', type: 'button', onclick: () => void onNext() }, T('retry'))));
        } else if (Object.keys(errors).length) {
            inner.append(h('div', { class: 'banner', role: 'alert' }, T('fixErrors')));
        }
        actionsSlot = h('div', { class: 'actions' });
        inner.append(actionsSlot);
        refreshActions();
    }

    function refreshActions(): void {
        if (!actionsSlot || view.kind !== 'step') return;
        const willEnd = resolveNext(def, stepIndex, answers, !canvas).kind === 'ending';
        const label = submitting ? T('submitting') : willEnd ? T('submit') : T('next');
        actionsSlot.replaceChildren(
            stack.length ? h('button', { class: 'btn btn-s', type: 'button', disabled: submitting, onclick: onBack }, T('back')) : '',
            h('button', { class: 'btn btn-p', type: 'button', disabled: submitting, onclick: () => void onNext() }, label)
        );
    }

    // 编辑器预览（mode = preview）里外链图片已被换成 data:image 地址（预览帧画不了外链图片，见 editor.ts）：预览里也认它
    const DATA_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i;
    // i18n-ignore：结构 · 同源图片地址（与语言无关）；没命中就当不是能用的图片地址、不显示
    // Kumi 资产库里的图片：填写页 / 预览页把它们改写成同源的 /f/<公开码>/img/<sha>.<ext>、/f/p/<预览码>/img/…（server/forms/public.ts）
    const KUMI_IMAGE = /^\/f\/(?:p\/)?[A-Za-z0-9_-]+\/img\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/;
    function httpsUrl(v: string | null | undefined): string | null {
        return v && (/^https:\/\//i.test(v) || KUMI_IMAGE.test(v) || (!live && DATA_IMAGE.test(v))) ? v : null;
    }

    /** 开始页 / 结束页上的文字列表（大 / 中 / 小，可单独设颜色）。 */
    function heroTexts(p: PageBlocks & { title?: FormDef['endings'][number]['title']; message?: FormDef['endings'][number]['message'] }): HTMLElement[] {
        return pageTexts(p).flatMap((b, i) => {
            const text = X(b.text);
            if (!text) return [];
            const color = b.color === 'accent' ? 'var(--acc)' : b.color && /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '';
            // 第一段大字当页面标题（读屏用）。
            const tag = b.size === 'lg' && i === pageTexts(p).findIndex(x => x.size === 'lg') ? 'h2' : 'p';
            return [h(tag, { class: `tx tx-${b.size}`, style: color ? `color:${color}` : undefined }, text)];
        });
    }

    /** 不靠剪贴板接口的复制：临时文本框 + execCommand('copy')。成功返回 true。 */
    function legacyCopy(text: string): boolean {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { ok = false; }
        ta.remove();
        return ok;
    }

    function selectText(el: HTMLElement): void {
        try {
            const range = document.createRange();
            range.selectNodeContents(el);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
        } catch { /* 静默 */ }
    }

    /** 优惠码、按钮、按钮下注释。 */
    function heroBlocks(p: PageBlocks, kind: 'welcome' | 'ending', start?: () => void, startLabel?: string): HTMLElement[] {
        const out: HTMLElement[] = [];
        if (p.coupon?.code) {
            const code = p.coupon.code;
            const codeEl = h('strong', { class: 'code' }, code);
            // 「复制」和复制后的对勾叠在同一格里，按钮宽度始终取「复制」的宽度，左侧的码不会被挤动。
            const btn = h('button', { class: 'cp', type: 'button', 'aria-label': T('copy') },
                h('span', { class: 'cp-t' }, T('copy')), h('span', { class: 'cp-ok', 'aria-hidden': 'true' }, '✓'));
            btn.addEventListener('click', () => {
                const done = () => {
                    btn.classList.add('ok');
                    btn.setAttribute('aria-label', T('copied'));
                    setTimeout(() => { btn.classList.remove('ok'); btn.setAttribute('aria-label', T('copy')); }, 2000);
                };
                // 剪贴板接口被拒（旧的嵌入代码没放开权限、隐身窗口、http 页面等）时，退回老办法复制；
                // 还不行就把码选中，填写者可以长按 / 右键自己复制。
                const fallback = () => { if (legacyCopy(code)) done(); else selectText(codeEl); };
                if (navigator.clipboard?.writeText) navigator.clipboard.writeText(code).then(done, fallback);
                else fallback();
            });
            // 标签（可以删空）是券上方的灰色小字；券面只有码，虚线隔开右侧的复制。
            out.push(h('div', { class: 'coupon-row' },
                X(p.coupon.label) ? h('span', { class: 'lbl' }, X(p.coupon.label)) : '',
                h('div', { class: 'coupon' }, h('div', { class: 'main' }, codeEl), btn)));
        }
        if (kind === 'welcome' && start) {
            out.push(h('button', { class: 'btn btn-p hero-btn', type: 'button', onclick: start }, startLabel || T('start')));
        } else if (kind === 'ending' && p.button && X(p.button.label) && httpsUrl(p.button.url)) {
            out.push(h('a', { class: 'btn btn-p hero-btn', href: p.button.url, target: '_blank', rel: 'noopener' }, X(p.button.label)));
        }
        if (p.note && X(p.note)) out.push(h('p', { class: 'note' }, X(p.note)));
        return out;
    }

    function renderWelcome(inner: HTMLElement): void {
        const w = def.welcome;
        if (!w) return;
        const img = httpsUrl(w.image);
        const side = !!img && w.imageLayout === 'side';
        const box = h('div', { class: `end hero${side ? ' side' : ''}` });
        if (img && !side) box.append(h('img', { class: 'end-img', src: img, alt: '' }));
        box.append(...heroTexts(w));
        box.append(...heroBlocks(w, 'welcome', () => { view = { kind: 'step' }; render(); }, X(w.startLabel)));
        inner.append(box);
    }

    function renderEnding(inner: HTMLElement, id: string): void {
        const e = def.endings.find(x => x.id === id) ?? def.endings[0];
        const img = httpsUrl(e?.image);
        const side = !!img && e?.imageLayout === 'side';
        const box = h('div', { class: `end hero${side ? ' side' : ''}`, role: 'status' },
            side ? '' : img ? h('img', { class: 'end-img', src: img, alt: '' }) : h('div', { class: 'ic', 'aria-hidden': 'true' }, '✓'));
        if (e) {
            box.append(...heroTexts(e));
            box.append(...heroBlocks(e, 'ending'));
        }
        inner.append(box);
    }

    function renderStatus(inner: HTMLElement, reason: 'paused' | 'deadline' | 'limit' | 'done'): void {
        const [t, m]: [SysKey, SysKey] = reason === 'paused' ? ['pausedTitle', 'pausedMessage']
            : reason === 'deadline' ? ['endedTitle', 'endedMessage']
            : reason === 'limit' ? ['limitTitle', 'limitMessage'] : ['doneTitle', 'doneMessage'];
        inner.append(h('div', { class: 'end muted', role: 'status' },
            h('div', { class: 'ic', 'aria-hidden': 'true' }, reason === 'done' ? '✓' : '–'),
            h('h2', null, T(t)), h('p', null, T(m))));
    }

    /**
     * 必填标记：看到的是 `*`，读屏软件读出来是「（必填）」。
     * 以前整个 `*` 都 aria-hidden，而别处又没有 aria-required —— 用读屏的人
     * 根本无从知道哪些题必须答（上平台查填写页的无障碍树才发现）。
     */
    function reqMark(): HTMLElement {
        return h('span', { class: 'req' },
            h('span', { 'aria-hidden': 'true' }, '*'),
            h('span', { class: 'sr' }, T('requiredMark')));
    }

    // ── 题目 ──
    function renderQuestion(q: Question, n: number): HTMLElement {
        const err = errors[q.key];
        // data-kumi-select：编辑器预览（editor.ts）点题目即选中，按它找到是哪道题。
        // 报错文案用 aria-describedby 挂到题目上：只有 role=alert 的话，读屏的人把焦点
        // 移回这道题时听不到自己错在哪。id 的开关要和 refreshError 保持一致。
        const wrapQ = h('div', { class: `q${err ? (err === 'other_required' ? ' bad-other' : ' bad') : ''}`, 'data-q': q.id, 'data-kumi-select': q.id, role: 'group', 'aria-labelledby': `t-${q.id}`, 'aria-describedby': err ? `e-${q.id}` : undefined });
        if (q.type !== 'consent') {
            const title = h('div', { class: 'qt', id: `t-${q.id}` });
            // 必填星号放在题目前面（题号之后），一眼能看出哪些题必须答。
            if (def.theme.showNumbers && n) title.append(h('span', { class: 'n' }, `${n}.`));
            title.append(h('span', null, q.required ? reqMark() : '', X(q.title)));
            wrapQ.append(title);
            const d = descText(q.description, 'question');
            const hint = q.type === 'multiple' ? selectHint(q.minSelect, q.maxSelect) : '';
            if (d || hint) wrapQ.append(h('div', { class: 'qd' }, [d, hint].filter(Boolean).join(' · ')));
        }
        wrapQ.append(renderBody(q));
        const slot = h('div', { class: 'err-slot' });
        if (err) slot.append(h('div', { class: 'err', role: 'alert', id: `e-${q.id}` }, errText(q, err)));
        wrapQ.append(slot);
        return wrapQ;
    }

    function selectHint(min?: number | null, max?: number | null): string {
        if (min && max) return min === max ? T('chooseUpTo', { max }) : T('chooseRange', { min, max });
        if (max) return T('chooseUpTo', { max });
        if (min) return T('chooseAtLeast', { min });
        return '';
    }

    function redrawQuestion(q: Question): void {
        const old = qNodes.get(q.id);
        if (!old) return;
        const active = root.activeElement as HTMLElement | null;
        const focusKey = active && old.contains(active) ? active.getAttribute('data-f') : null;
        const node = renderQuestion(q, numbering().get(q.id) ?? 0);
        old.replaceWith(node);
        qNodes.set(q.id, node);
        if (focusKey) (node.querySelector(`[data-f="${CSS.escape(focusKey)}"]`) as HTMLElement | null)?.focus();
    }

    function refreshError(q: Question): void {
        const node = qNodes.get(q.id);
        if (!node) return;
        const err = errors[q.key];
        // 只是「其他」的自由填写没填：只标红那个填写框，选项不标红。
        node.classList.toggle('bad', !!err && err !== 'other_required');
        node.classList.toggle('bad-other', err === 'other_required');
        if (err) node.setAttribute('aria-describedby', `e-${q.id}`); else node.removeAttribute('aria-describedby');
        const slot = node.querySelector('.err-slot');
        slot?.replaceChildren(...(err ? [h('div', { class: 'err', role: 'alert', id: `e-${q.id}` }, errText(q, err))] : []));
    }

    /** 选中某个选项后追加的填写框；每个选项各存各的（detailKey）。 */
    function otherInput(q: Question & { options: ChoiceOption[] }, o: ChoiceOption): HTMLElement {
        const cur = detailValue(answers, q, o);
        const ph = (X(o.detailPlaceholder) || T('otherPlaceholder')) + (o.detailOptional ? '' : T('requiredMark'));
        return h('input', {
            class: 'ctl other', type: 'text', 'data-f': `d:${o.value}`, maxlength: 500, placeholder: ph, dir: 'auto',
            'aria-label': `${X(o.label)}：${ph}`, value: typeof cur === 'string' ? cur : '',
            oninput: (e: Event) => setOther(q, o, (e.target as HTMLInputElement).value)
        });
    }

    /** 取消选中的选项：它的追加填写一并清掉（含旧版的 `${key}_other`）。 */
    function dropDetail(q: Question & { options: ChoiceOption[] }, o: ChoiceOption): void {
        delete answers[detailKey(q, o)];
        if (q.options.filter(x => x.allowOther).length === 1) delete answers[`${q.key}_other`];
    }

    function renderBody(raw: Question): HTMLElement {
        // 继承选项的题在这里解析一次：下面每个分支读到的 options / rows 都是这个人此刻真正看到的那几项。
        const q = R(raw);
        const v = answers[q.key];
        switch (q.type) {
            case 'single':
            case 'multiple': {
                const multi = q.type === 'multiple';
                const box = h('div', { class: 'opts', role: multi ? 'group' : 'radiogroup' });
                const arr = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
                for (const o of orderedOptions(q)) {
                    const on = arr.includes(o.value);
                    box.append(h('button', {
                        class: 'opt', type: 'button', role: multi ? 'checkbox' : 'radio', 'aria-checked': String(on), 'data-f': `o:${o.value}`,
                        onclick: () => {
                            if (multi) {
                                const next = toggleMultiValue(q.options, arr.map(String), o.value, (q as { maxSelect?: number | null }).maxSelect);
                                // 被取消的（含被「不与其他选项同时选中」顶掉的）选项，追加填写一起清掉。
                                for (const x of q.options) if (x.allowOther && arr.includes(x.value) && !next.includes(x.value)) dropDetail(q, x);
                                setAnswer(q, next, true);
                            } else {
                                if (!on) for (const x of q.options) if (x.allowOther && x.value !== o.value) dropDetail(q, x);
                                setAnswer(q, o.value, true);
                                // 选了要补充填写的选项时不跳，让填写者先填。
                                if (!o.allowOther) autoAdvance(q);
                            }
                        }
                    }, h('span', { class: `mk${multi ? ' sq' : ''}` }), h('span', null, X(o.label))));
                    if (on && o.allowOther) box.append(otherInput(q, o));
                }
                return box;
            }
            case 'dropdown': {
                const box = h('div', { class: 'opts' });
                const sel = h('select', {
                    class: 'ctl', 'data-f': 'sel', 'aria-labelledby': `t-${q.id}`,
                    onchange: (e: Event) => {
                        const val = (e.target as HTMLSelectElement).value;
                        for (const x of q.options) if (x.allowOther && x.value !== val) dropDetail(q, x);
                        setAnswer(q, val || undefined, true);
                    }
                }, h('option', { value: '' }, T('selectPlaceholder')));
                for (const o of orderedOptions(q)) sel.append(h('option', { value: o.value, selected: v === o.value }, X(o.label)));
                sel.value = typeof v === 'string' ? v : '';
                box.append(sel);
                const picked = q.options.find(o => o.value === v);
                if (picked?.allowOther) box.append(otherInput(q, picked));
                return box;
            }
            case 'image': {
                const multi = isMultiChoice(q);
                const arr = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
                const box = h('div', { class: 'imgs', role: multi ? 'group' : 'radiogroup' });
                for (const o of q.options) {
                    const on = arr.includes(o.value);
                    // 协议白名单挡住 javascript: 这类（编辑器预览里还认 data: 图片，见 httpsUrl）；地址直接给 <img src>，不再做 CSS url() 的转义
                    // （以前走 background-image，得躲开引号和括号，顺带把路径里合法的括号也改了）。
                    const safe = o.image && (/^https?:\/\//i.test(o.image) || httpsUrl(o.image)) ? o.image : '';
                    const pic = h('span', { class: safe ? 'pic loading' : 'pic' });
                    if (safe) {
                        const im = h('img', { alt: '', loading: 'lazy' });
                        // 成功失败都把占位态摘掉：加载不出来时留着呼吸动画，看着像一直在转。
                        const settled = () => pic.classList.remove('loading');
                        im.onload = settled;
                        im.onerror = settled;
                        im.src = safe;
                        pic.append(im);
                    }
                    box.append(h('button', {
                        class: 'img', type: 'button', role: multi ? 'checkbox' : 'radio', 'aria-checked': String(on), 'data-f': `o:${o.value}`,
                        'aria-label': X(o.label),
                        onclick: () => setAnswer(q, multi ? (on ? arr.filter(x => x !== o.value) : [...arr, o.value]) : o.value, true)
                    },
                    pic,
                    q.showLabels ? h('span', { class: 'lb' }, X(o.label)) : '',
                    h('span', { class: 'tick', 'aria-hidden': 'true' }, '✓')));
                }
                return box;
            }
            case 'nps':
            case 'scale': {
                const [lo, hi] = q.type === 'nps' ? [0, 10] : [q.min, q.max];
                const box = h('div', { class: 'opts' });
                const row = h('div', { class: q.type === 'nps' ? 'nps' : 'scale', role: 'radiogroup', 'aria-labelledby': `t-${q.id}` });
                for (let i = lo; i <= hi; i++) {
                    row.append(h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === i), 'data-f': `n:${i}`, onclick: () => setAnswer(q, i, true) }, String(i)));
                }
                box.append(row);
                const l = X(q.lowLabel), r = X(q.highLabel);
                if (l || r) box.append(h('div', { class: 'ends' }, h('span', null, l), h('span', null, r)));
                return box;
            }
            case 'rating': {
                const row = h('div', { class: 'stars', role: 'radiogroup', 'aria-labelledby': `t-${q.id}` });
                const cur = typeof v === 'number' ? v : 0;
                for (let i = 1; i <= q.max; i++) {
                    row.append(h('button', { type: 'button', role: 'radio', class: i <= cur ? 'on' : '', 'aria-checked': String(cur === i), 'aria-label': `${i} / ${q.max}`, 'data-f': `n:${i}`, onclick: () => setAnswer(q, i, true) }, '★'));
                }
                return row;
            }
            case 'matrix': {
                const m = (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) as Record<string, string>;
                const table = h('table', { class: 'mx' });
                const hr = h('tr', null, h('th', null, ''));
                for (const c of q.columns) hr.append(h('th', { scope: 'col' }, X(c.label)));
                table.append(h('thead', null, hr));
                const tb = h('tbody');
                for (const r of q.rows) {
                    const tr = h('tr', { class: errors[q.key] && !m[r.value] ? 'miss' : '' }, h('td', null, X(r.label)));
                    for (const c of q.columns) {
                        const on = m[r.value] === c.value;
                        tr.append(h('td', null, h('button', {
                            type: 'button', role: 'radio', 'aria-checked': String(on), 'data-f': `m:${r.value}:${c.value}`,
                            'aria-label': `${X(r.label)} – ${X(c.label)}`,
                            onclick: () => setAnswer(q, { ...m, [r.value]: c.value }, true)
                        })));
                    }
                    tb.append(tr);
                }
                table.append(tb);
                return h('div', { class: 'mx-wrap' }, table);
            }
            case 'text':
            case 'textarea':
            case 'email':
            case 'phone':
            case 'number':
            case 'date': {
                const ph = 'placeholder' in q ? X(q.placeholder) : '';
                const common = {
                    class: 'ctl', id: `i-${q.id}`, 'data-f': 'in', 'aria-labelledby': `t-${q.id}`, placeholder: ph || undefined,
                    'aria-invalid': errors[q.key] ? 'true' : undefined,
                    // 邮箱、电话、数字、日期在阿拉伯语页面里也从左往右；自由填写按填的内容判断方向。
                    dir: q.type === 'email' || q.type === 'phone' || q.type === 'number' || q.type === 'date' ? 'ltr' : 'auto'
                };
                if (q.type === 'textarea') {
                    const box = h('div', { class: 'opts' });
                    const counter = q.maxLength ? h('div', { class: 'count' }, `${typeof v === 'string' ? v.length : 0} / ${q.maxLength}`) : null;
                    const ta = h('textarea', { ...common, maxlength: q.maxLength ?? undefined, oninput: (e: Event) => {
                        const val = (e.target as HTMLTextAreaElement).value;
                        if (counter) counter.textContent = `${val.length} / ${q.maxLength}`;
                        setAnswer(q, val, false);
                    } });
                    ta.value = typeof v === 'string' ? v : '';
                    box.append(ta);
                    if (counter) box.append(counter);
                    return box;
                }
                const type = q.type === 'email' ? 'email' : q.type === 'phone' ? 'tel' : q.type === 'number' ? 'number' : q.type === 'date' ? 'date' : 'text';
                const input = h('input', {
                    ...common, type,
                    inputmode: q.type === 'number' ? 'decimal' : q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : undefined,
                    autocomplete: q.type === 'email' ? 'email' : q.type === 'phone' ? 'tel' : undefined,
                    maxlength: q.type === 'text' ? q.maxLength ?? 500 : undefined,
                    min: q.type === 'number' ? q.min ?? undefined : undefined,
                    max: q.type === 'number' ? q.max ?? undefined : undefined,
                    oninput: (e: Event) => {
                        const raw = (e.target as HTMLInputElement).value;
                        if (q.type === 'number') setAnswer(q, raw === '' ? undefined : Number(raw), false);
                        else setAnswer(q, raw, false);
                    },
                    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void onNext(); } }
                });
                input.value = v === undefined ? '' : String(v);
                return input;
            }
            case 'consent': {
                const id = `c-${q.id}`;
                // 勾选框旁的文字里可以写 [文字](https://…) 链接（隐私政策、利用规约等，一句里可以有多个）。
                return h('label', { class: 'consent', for: id, id: `t-${q.id}` },
                    h('input', { type: 'checkbox', id, 'data-f': 'cb', checked: v === true, onchange: (e: Event) => setAnswer(q, (e.target as HTMLInputElement).checked || undefined, false) }),
                    h('span', null, q.required ? reqMark() : '', ...linkify(tx(q.title, locale, def.defaultLocale), t => resolvePipes(t, pipeGet))));
            }
        }
    }

    // ── 导航 ──
    function scrollTop(): void {
        toParent({ type: 'scroll' });
        try { const r = host.getBoundingClientRect(); if (r.top < 0) host.scrollIntoView({ block: 'start' }); } catch { /* 静默 */ }
    }

    function validateStep(step: Step): Record<string, AnswerError> {
        const out: Record<string, AnswerError> = {};
        for (const it of step.items) {
            if (it.kind !== 'question' || !shown(it)) continue;
            const e = validateAnswer(R(it), answers[it.key], answers);
            if (e) out[it.key] = e;
        }
        return out;
    }

    function onBack(): void {
        if (!stack.length || submitting) return;
        stepIndex = stack.pop()!;
        errors = {};
        submitFailed = false;
        render();
        scrollTop();
        saveProgress();
    }

    /**
     * 单选题选好后自动往下走：这一步还有下一题就滚过去；已经是这一步最后一题、这一步也都填好了，
     * 就进入下一步（会提交的最后一步不自动提交，留给填写者自己按）。外观里可以关掉。
     */
    let advanceTimer: ReturnType<typeof setTimeout> | null = null;
    function autoAdvance(q: Question): void {
        if (def.theme.autoAdvance === false || view.kind !== 'step') return;
        if (advanceTimer) clearTimeout(advanceTimer);
        advanceTimer = setTimeout(() => {
            advanceTimer = null;
            const step = def.steps[stepIndex];
            if (!step || view.kind !== 'step') return;
            const idx = step.items.findIndex(it => it.id === q.id);
            if (idx < 0) return;
            const next = step.items.slice(idx + 1).find(it => it.kind === 'question' && shown(it));
            if (next) {
                qNodes.get(next.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                return;
            }
            if (resolveNext(def, stepIndex, answers, !canvas).kind === 'ending') return;
            if (Object.keys(validateStep(step)).length) return;
            void onNext();
        }, 350);
    }

    async function onNext(): Promise<void> {
        if (submitting || view.kind !== 'step') return;
        const step = def.steps[stepIndex];
        if (!step) return;
        const errs = validateStep(step);
        errors = errs;
        if (Object.keys(errs).length) {
            render();
            const first = step.items.find(i => i.kind === 'question' && errs[i.key]);
            if (first) qNodes.get(first.id)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
        }
        markStarted();
        // 提交失败后点「重试」会再走一遍这里：同一步的事件不要再发一次。
        if (!submitFailed) {
            fire('step_complete', step.id);
            checkAnswerMatches(step);
        }
        const target = resolveNext(def, stepIndex, answers, !canvas);
        if (target.kind === 'step') {
            if (live && def.settings.submitMode === 'step') {
                const body = buildBody(false);
                pending = pending.then(() => postResponse(body)).catch(() => undefined);
            }
            stack.push(stepIndex);
            stepIndex = target.index;
            submitFailed = false;
            render();
            scrollTop();
            saveProgress();
            return;
        }
        await finish(target.id);
    }

    async function finish(endingId: string): Promise<void> {
        if (!live) {
            fire('submit');
            view = { kind: 'ending', id: endingId };
            render();
            scrollTop();
            return;
        }
        submitting = true;
        submitFailed = false;
        refreshActions();
        await pending;
        const res = await postResponse(buildBody(true));
        submitting = false;
        if (destroyed) return;
        const err = res.body as PublicErrorBody | null;
        // 重试拿到「已提交过」：说明上一次其实已经保存成功（响应在网络上丢了），按成功处理。
        if (res.ok || (res.status === 409 && err?.code === 'already_submitted')) {
            ls.del(progressKey);
            if (def.settings.oncePerBrowser) ls.set(doneKey, String(Date.now()));
            fire('submit');
            notifySubmitted();
            view = { kind: 'ending', id: endingId };
            render();
            scrollTop();
            return;
        }
        const fields = err?.details?.fields;
        if (res.status === 400 && fields && Object.keys(fields).length) {
            errors = {};
            for (const [k, c] of Object.entries(fields)) errors[k] = c as AnswerError;
            const si = def.steps.findIndex(s => s.items.some(i => i.kind === 'question' && errors[i.key]));
            if (si >= 0 && si !== stepIndex) {
                const at = stack.indexOf(si);
                stack = at >= 0 ? stack.slice(0, at) : stack;
                stepIndex = si;
            }
            render();
            scrollTop();
            return;
        }
        const closedBy: Record<string, ClosedReason> = { form_paused: 'paused', form_closed: 'deadline', form_full: 'limit' };
        if (res.status === 409 && err?.code && closedBy[err.code]) {
            view = { kind: 'closed', reason: closedBy[err.code]! };
            ls.del(progressKey);
            render();
            return;
        }
        submitFailed = true;
        fire('error');
        render();
    }

    function goToInternal(id: string): void {
        if (id === WELCOME_ID) { if (def.welcome?.enabled) view = { kind: 'welcome' }; return; }
        const si = def.steps.findIndex(s => s.id === id);
        if (si >= 0) {
            view = { kind: 'step' };
            stack = Array.from({ length: si }, (_, i) => i);
            stepIndex = si;
            return;
        }
        if (def.endings.some(e => e.id === id)) view = { kind: 'ending', id };
    }

    // ── 观察者 ──
    let io: IntersectionObserver | null = null;
    // 浏览 / 开始不上报给后端（不进业务库），只派发自定义事件。
    const onVisible = () => { fire('view'); };
    const initialKind = view.kind as View['kind'];
    if (initialKind === 'step' || initialKind === 'ending' || initialKind === 'welcome') {
        if (!live || typeof IntersectionObserver === 'undefined') onVisible();
        else {
            io = new IntersectionObserver(entries => {
                if (entries.some(e => e.isIntersecting)) { io?.disconnect(); io = null; onVisible(); }
            });
            io.observe(host);
        }
    }
    let ro: ResizeObserver | null = null;
    if (opts.onResize && typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => opts.onResize?.(Math.ceil(wrap.getBoundingClientRect().height)));
        ro.observe(wrap);
    }

    render();

    return {
        setLocale(l: Locale) {
            forcedLocale = l;
            locale = l;
            render();
        },
        update(next: FormDef) {
            def = normalizeForm(next);
            if (!forcedLocale && !def.locales.includes(locale)) locale = pickLocale();
            if (stepIndex >= def.steps.length) stepIndex = Math.max(0, def.steps.length - 1);
            stack = stack.filter(i => i < def.steps.length);
            if (view.kind === 'ending' && !def.endings.some(e => e.id === (view as { id: string }).id)) view = { kind: 'step' };
            if (view.kind === 'welcome' && !def.welcome?.enabled) view = { kind: 'step' };
            for (const k of Object.keys(errors)) if (!allQuestions(def).some(x => x.q.key === k)) delete errors[k];
            render();
        },
        goTo(id: string) {
            if (redirectTimer) { clearTimeout(redirectTimer); redirectTimer = null; }
            errors = {};
            submitFailed = false;
            goToInternal(id);
            render();
        },
        restart() {
            if (redirectTimer) { clearTimeout(redirectTimer); redirectTimer = null; }
            answers = {}; errors = {}; stack = []; stepIndex = 0; view = def.welcome?.enabled ? { kind: 'welcome' } : { kind: 'step' };
            started = false; startedAt = null; responseId = randomId('r'); fired = new Set(); submitFailed = false;
            orderCache.clear();
            if (live) ls.del(progressKey);
            render();
        },
        destroy() {
            destroyed = true;
            io?.disconnect();
            ro?.disconnect();
            if (redirectTimer) clearTimeout(redirectTimer);
            host.remove();
        }
    };
}
