/**
 * embed.js —— 把表单放进任意网站。
 *
 *   内嵌：<div id="kumi-form"></div>
 *         <script src="https://<Kumi>/f/embed.js" data-form="CODE" data-target="#kumi-form" async></script>
 *   弹窗：<script src="…/embed.js" data-form="CODE" data-mode="popup"
 *                 data-trigger="immediate|delay:30|scroll:60|exit|manual" data-frequency="once|session|always" async></script>
 *   脚本：window.KumiForm.open('CODE') / window.KumiForm.close()（manual 时 open() 可不传 code，默认用该 script 的 data-form）
 *   挂载：<script src="…/embed.js" data-mode="api"> 只加载不扫描，由调用方自己挂：
 *         KumiForm.mount(容器, 'CODE', { channel, closable, src, lang, height, onReady, onSubmit, onClose })
 *         （表单放进调用方自己的弹窗容器，提交后回调写进调用方自己的数据）
 *
 * 表单本身跑在 iframe 里（与宿主样式、脚本互不干扰）。iframe 里抛出的自定义事件通过 postMessage
 * 交给这里，在**宿主页面**上执行（window CustomEvent / dataLayer / ptengine.track / 再往上一层 parent）；
 * 内置的 `kumi_form_submit`、`kumi_form_step_complete` 也走这条路（设计 §14-3）。
 * 只接受来自本脚本 origin 的消息。
 */

import { dispatchTargets } from './events.ts';
import type { EventTargets, SurveyEventDetail } from '../../../../shared/forms/form.ts';

/** 提交成功时 iframe 发来的数据：原始答案（题目 key → 值）与给人看的字段（字段名 → 选项文字）。 */
interface SubmitInfo {
    code: string;
    responseId: string;
    locale: string;
    answers: Record<string, unknown>;
    fields: Record<string, string | string[]>;
    /** 要写进访客用户属性的值：属性名 → 答案文字（只含设了「保存为用户属性」且答了的题）。 */
    userTags: Record<string, string>;
}

interface MountOpts {
    /** 写进答卷的「来源渠道」，默认 embed。 */
    channel?: 'embed' | 'popup';
    /** popup 渠道时是否显示表单自己的关闭按钮（外层已有关闭按钮时传 false）。默认 true。 */
    closable?: boolean;
    /** 写进答卷的来源参数（分析里按来源筛选），默认取宿主页面的 ?src=。 */
    src?: string;
    lang?: string;
    /**
     * content（默认）：iframe 高度跟着表单内容走，外层页面滚动。
     * fill：iframe 铺满容器（容器必须有确定的高度，如设了尺寸的弹窗），内容超出时在表单里滚动。
     */
    height?: 'content' | 'fill';
    /** 表单已渲染出来、高度已定（可以去掉外层的 loading）。 */
    onReady?: () => void;
    onSubmit?: (info: SubmitInfo) => void;
    /** 点了表单自己的关闭按钮。 */
    onClose?: () => void;
}

interface MountHandle {
    frame: HTMLIFrameElement;
    destroy(): void;
}

interface KumiFormApi {
    open(code?: string): void;
    close(): void;
    /** 把表单挂进指定容器（选择器或元素）。同一份表单已在页面上时返回 null。 */
    mount(target: string | Element, code: string, opts?: MountOpts): MountHandle | null;
    /** 内部：处理一个 <script> 标签（重复加载时幂等）。 */
    _scan(): void;
}

type Msg =
    | { __kumiform: 1; code: string; type: 'ready' | 'close' | 'scroll' }
    | { __kumiform: 1; code: string; type: 'resize'; height: number }
    | { __kumiform: 1; code: string; type: 'redirect'; url: string }
    | ({ __kumiform: 1; type: 'submit' } & SubmitInfo)
    | { __kumiform: 1; code: string; type: 'event'; name: string; detail: SurveyEventDetail; targets: Partial<EventTargets> };

(function () {
    const w = window as Window & { KumiForm?: KumiFormApi; __kumiFormByOrigin?: Record<string, KumiFormApi> };
    // i18n-ignore：认出 embed.js 的 script 标签（结构：固定的地址路径；没命中就不挂表单）
    const SRC_RE = /\/f\/embed\.js(\?|$)/;

    function findScripts(): HTMLScriptElement[] {
        return Array.from(document.querySelectorAll<HTMLScriptElement>('script[src]')).filter(s => SRC_RE.test(s.src));
    }

    const current = (document.currentScript as HTMLScriptElement | null) ?? findScripts()[0] ?? null;
    if (!current) return;
    const origin = new URL(current.src, location.href).origin;

    // 每个来源（应用域名）一个实例：同一页面贴了两个应用 / 测试与正式环境各一个时，各管各的脚本标签。
    // 同一来源的脚本重复加载时只让已有实例再扫一遍（幂等）。window.KumiForm 仍指向第一个实例（兼容已有用法）。
    const registry = (w.__kumiFormByOrigin ??= {});
    if (registry[origin]) { registry[origin]._scan(); return; }

    const frames = new Set<HTMLIFrameElement>();
    /** KumiForm.mount() 挂的 iframe 的回调。 */
    const hooks = new Map<HTMLIFrameElement, MountOpts>();
    /** mount 的 iframe 还没收到第一次高度（收到前高度为 0，免得先按默认高度撑开再缩回去）。 */
    const unsized = new Set<HTMLIFrameElement>();
    let popup: { overlay: HTMLDivElement; frame: HTMLIFrameElement; code: string; onKey: (e: KeyboardEvent) => void } | null = null;
    let lastPopupCode: string | null = null;
    /** 每份表单在脚本标签上指定的语言（KumiForm.open() 手动打开时也要带上）。 */
    const langOf = new Map<string, string | null>();

    /** 同一份表单在页面上只能有一个实例：两个实例共用同一份本地进度和答卷 id，后提交的会被当成「已提交」。 */
    function alreadyOnPage(code: string): boolean {
        for (const f of frames) {
            // 宿主自己把容器删了（如关掉了自己的弹窗）：不再算在页面上，允许重新挂载。
            if (!f.isConnected) { frames.delete(f); hooks.delete(f); unsized.delete(f); continue; }
            if (f.getAttribute('data-kumi-form') === code) return true;
        }
        return false;
    }

    const store = (s: 'local' | 'session') => ({
        get(k: string) { try { return (s === 'local' ? localStorage : sessionStorage).getItem(k); } catch { return null; } },
        set(k: string, v: string) { try { (s === 'local' ? localStorage : sessionStorage).setItem(k, v); } catch { /* 静默 */ } }
    });

    function frameSrc(code: string, channel: 'embed' | 'popup', lang?: string | null, extra?: MountOpts): string {
        const u = new URL(`${origin}/f/${encodeURIComponent(code)}`);
        u.searchParams.set('embed', '1');
        u.searchParams.set('channel', channel);
        if (lang) u.searchParams.set('lang', lang);
        if (extra?.closable === false) u.searchParams.set('close', '0');
        // 宿主页面的渠道参数带进去，写进答卷来源
        try {
            const src = extra?.src || new URLSearchParams(location.search).get('src');
            if (src) u.searchParams.set('src', src);
        } catch { /* 静默 */ }
        return u.toString();
    }

    function makeFrame(code: string, channel: 'embed' | 'popup', lang?: string | null, extra?: MountOpts): HTMLIFrameElement {
        const f = document.createElement('iframe');
        f.src = frameSrc(code, channel, lang, extra);
        f.title = 'Form';
        f.setAttribute('data-kumi-form', code);
        f.setAttribute('loading', channel === 'embed' ? 'lazy' : 'eager');
        // 只放开剪贴板写入：结束页的「复制优惠码」要用；跨域 iframe 不声明就会被浏览器拒绝。
        f.allow = 'clipboard-write';
        f.style.cssText = 'display:block;width:100%;border:0;height:520px;background:transparent;color-scheme:normal;';
        frames.add(f);
        return f;
    }

    function mountInline(s: HTMLScriptElement, code: string): void {
        const sel = s.getAttribute('data-target');
        let target: Element | null = sel ? document.querySelector(sel) : null;
        if (!target) {
            target = document.createElement('div');
            s.parentNode?.insertBefore(target, s.nextSibling);
        }
        if (alreadyOnPage(code)) { console.warn(`[kumi-form] 表单 ${code} 已经在页面上了，同一份表单只嵌入一次。`); return; }
        // data-height="fill"：iframe 高度与容器一致，表单在 iframe 里滚动（容器要有高度）。
        if (s.getAttribute('data-height') === 'fill') { mount(target, code, { channel: 'embed', lang: s.getAttribute('data-lang') ?? undefined, height: 'fill' }); return; }
        target.appendChild(makeFrame(code, 'embed', s.getAttribute('data-lang')));
    }

    /** 打开弹窗；已有弹窗、或这份表单已经内嵌在页面上时不打开，返回 false。 */
    function openPopup(code: string, lang?: string | null): boolean {
        if (popup || alreadyOnPage(code)) return false;
        const overlay = document.createElement('div');
        // 不用 inset（Safari 14.1 以下不支持），四个方向分别写。
        overlay.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;background:rgba(16,28,31,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
        const card = document.createElement('div');
        const mobile = window.innerWidth <= 560;
        card.style.cssText = `width:100%;max-width:560px;max-height:${mobile ? '100%' : '90vh'};overflow:auto;border-radius:12px;background:#fff;box-shadow:0 16px 48px rgba(0,0,0,.25);`;
        if (mobile) overlay.style.padding = '0';
        if (mobile) card.style.borderRadius = '0';
        const frame = makeFrame(code, 'popup', lang);
        frame.style.height = '480px';
        card.appendChild(frame);
        overlay.appendChild(card);
        overlay.addEventListener('click', e => { if (e.target === overlay) closePopup(); });
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closePopup(); };
        document.addEventListener('keydown', onKey);
        document.body.appendChild(overlay);
        popup = { overlay, frame, code, onKey };
        return true;
    }

    function closePopup(): void {
        if (!popup) return;
        document.removeEventListener('keydown', popup.onKey);
        frames.delete(popup.frame);
        popup.overlay.remove();
        popup = null;
    }

    function setupPopup(s: HTMLScriptElement, code: string): void {
        lastPopupCode = code;
        const freq = s.getAttribute('data-frequency') ?? 'once';
        const key = `kumi-form:popup:${code}`;
        const st = freq === 'session' ? store('session') : store('local');
        const lang = s.getAttribute('data-lang');
        langOf.set(code, lang);
        const fire = () => {
            if (freq !== 'always' && st.get(key)) return;
            // 真打开了才记频率：没打开（已有别的弹窗）时下次还要再弹。
            if (openPopup(code, lang) && freq !== 'always') st.set(key, String(Date.now()));
        };
        const trig = (s.getAttribute('data-trigger') ?? 'delay:5').trim();
        const [kind, arg] = trig.split(':');
        const n = Number(arg);
        if (kind === 'manual') return;
        if (kind === 'immediate') { fire(); return; }
        if (kind === 'delay') { setTimeout(fire, (Number.isFinite(n) ? n : 5) * 1000); return; }
        if (kind === 'scroll') {
            const pct = Number.isFinite(n) ? n : 50;
            const onScroll = () => {
                const max = document.documentElement.scrollHeight - window.innerHeight;
                if (max <= 0 || (window.scrollY / max) * 100 >= pct) { window.removeEventListener('scroll', onScroll); fire(); }
            };
            window.addEventListener('scroll', onScroll, { passive: true });
            return;
        }
        if (kind === 'exit') {
            const onOut = (e: MouseEvent) => {
                if (e.clientY <= 0 && !e.relatedTarget) { document.removeEventListener('mouseout', onOut); fire(); }
            };
            document.addEventListener('mouseout', onOut);
        }
    }

    function scan(): void {
        for (const s of findScripts()) {
            if (s.hasAttribute('data-pt-done')) continue;
            if (new URL(s.src, location.href).origin !== origin) continue;
            s.setAttribute('data-pt-done', '');
            if (s.getAttribute('data-mode') === 'api') continue;
            const code = s.getAttribute('data-form');
            if (!code) { console.warn('[kumi-form] embed.js 缺少 data-form'); continue; }
            if ((s.getAttribute('data-mode') ?? 'inline') === 'popup') setupPopup(s, code);
            else mountInline(s, code);
        }
    }

    function mount(target: string | Element, code: string, opts: MountOpts = {}): MountHandle | null {
        const el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) { console.warn(`[kumi-form] 找不到挂载容器 ${String(target)}`); return null; }
        if (alreadyOnPage(code)) { console.warn(`[kumi-form] 表单 ${code} 已经在页面上了，同一份表单只嵌入一次。`); return null; }
        const f = makeFrame(code, opts.channel ?? 'embed', opts.lang, opts);
        f.setAttribute('loading', 'eager');
        if (opts.height === 'fill') f.style.height = '100%';
        else f.style.height = '0px';
        hooks.set(f, opts);
        unsized.add(f);
        el.appendChild(f);
        // 铺满容器，但容器没有高度时会是 0：给个默认高度并提示（宁可显示出来）。
        if (opts.height === 'fill' && (el as HTMLElement).clientHeight < 40) {
            f.style.height = '600px';
            console.warn('[kumi-form] 容器没有高度，表单 iframe 先按 600px 显示。请给容器设置高度（如 style="height:600px"）。');
        }
        return { frame: f, destroy() { frames.delete(f); hooks.delete(f); unsized.delete(f); f.remove(); } };
    }

    function call(f: HTMLIFrameElement, name: 'onReady' | 'onClose' | 'onSubmit', info?: SubmitInfo): void {
        const fn = hooks.get(f)?.[name] as ((i?: SubmitInfo) => void) | undefined;
        try { fn?.(info); } catch (e) { console.warn(`[kumi-form] ${name} 回调出错`, e); }
    }

    function sized(f: HTMLIFrameElement, height: number): void {
        const fill = hooks.get(f)?.height === 'fill';
        if (!fill) f.style.height = `${Math.min(Math.ceil(height), 4000)}px`;
        if (unsized.delete(f)) call(f, 'onReady');
    }

    function frameFor(source: MessageEventSource | null): HTMLIFrameElement | null {
        for (const f of frames) if (f.contentWindow === source) return f;
        return null;
    }

    // 宿主页面本身是不透明源（例如带 CSP sandbox 的 Kumi 托管落地页）时，sandbox 会传给表单 iframe，它的消息 origin 也是 "null"：
    // 这时只认来自我们自己建的那个 iframe 窗口的消息（e.source 对得上），回给它的消息也只能用 '*'（init 里没有填写数据）
    const opaque = (self as { origin?: string }).origin === 'null';
    window.addEventListener('message', (e: MessageEvent) => {
        if (e.origin !== origin && !(opaque && e.origin === 'null')) return;
        const d = e.data as Msg | null;
        if (!d || d.__kumiform !== 1) return;
        const f = frameFor(e.source);
        if (!f) return;
        switch (d.type) {
            case 'ready': {
                const utm: Record<string, string> = {};
                try { for (const [k, v] of new URLSearchParams(location.search)) if (k.startsWith('utm_') || k === 'src') utm[k] = v; } catch { /* 静默 */ }
                f.contentWindow?.postMessage({ __kumiform: 1, type: 'init', pageUrl: location.href, referrer: document.referrer, pageLang: document.documentElement.lang, utm }, opaque ? '*' : origin);
                // 兜底：表单一直不报高度（脚本出错等）时按默认高度显示出来
                if (unsized.has(f)) setTimeout(() => { if (unsized.has(f)) sized(f, 520); }, 5000);
                break;
            }
            case 'resize':
                if (Number.isFinite(d.height) && d.height > 0) sized(f, d.height);
                break;
            case 'scroll':
                if (hooks.get(f)?.height === 'fill') break; // 表单在自己的 iframe 里滚动，不动宿主页面
                try { if (f.getBoundingClientRect().top < 0) f.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* 静默 */ }
                break;
            case 'close':
                if (popup && popup.frame === f) closePopup();
                call(f, 'onClose');
                break;
            case 'submit':
                call(f, 'onSubmit', { code: d.code, responseId: d.responseId, locale: d.locale, answers: d.answers ?? {}, fields: d.fields ?? {}, userTags: d.userTags ?? {} });
                break;
            case 'redirect':
                if (typeof d.url === 'string' && /^https?:\/\//i.test(d.url)) location.href = d.url;
                break;
            case 'event':
                if (typeof d.name === 'string' && d.detail) dispatchTargets(d.name, d.detail, d.targets ?? {}, window);
                break;
        }
    });

    const api: KumiFormApi = {
        open(code?: string) { const c = code ?? lastPopupCode; if (c) openPopup(c, langOf.get(c) ?? null); },
        close: closePopup,
        mount,
        _scan: scan
    };
    registry[origin] = api;
    if (!w.KumiForm) w.KumiForm = api;

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
    else scan();
})();
