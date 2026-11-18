/**
 * 公开填写页入口（server/forms/public.ts 的 `GET /f/:code`、`GET /f/p/:token` 把它带 nonce 内联进 HTML）。
 *
 * 页面里有 `<script id="kumi-form-config" type="application/json">`（后端渲染）和 `<div id="app">`。
 * URL 参数：
 *   embed=1      在 embed.js 创建的 iframe 里：透明背景、自适应高度、事件交给宿主执行
 *   channel=...  link | embed | popup（写进答卷的「来源」）
 *   lang=...     指定语言（渲染器自己读）
 *   close=0      弹窗渠道也不显示关闭按钮（外层容器自己有关闭按钮）
 *
 * 嵌入握手：iframe 先发 `ready`，宿主回 `init`（带宿主页面地址、来源、语言、UTM）；
 * 最多等 1 秒，等不到就按普通页面开始，免得宿主脚本出问题时表单一直空白。
 */

import type { Channel, ClosedReason } from '../../../../shared/forms/api.ts';
import type { FormDef } from '../../../../shared/forms/form.ts';
import { mountSurvey } from './index.ts';

interface PageConfig {
    code: string;
    apiBase: string;
    version: number;
    def: FormDef;
    closed: ClosedReason | null;
    /** 预览链接：最新草稿，不发任何请求、提交不保存。 */
    mode?: 'live' | 'preview';
}

interface InitMessage {
    __kumiform: 1;
    type: 'init';
    pageUrl?: string;
    referrer?: string;
    pageLang?: string;
    utm?: Record<string, string>;
}

const PAGE_CSS = `
html, body { margin: 0; }
body { background: #F3F4F4; min-height: 100vh; }
@media (prefers-color-scheme: dark) { body { background: #0E1416; } }
#app { max-width: 680px; margin: 0 auto; padding: 32px 16px 48px; }
#app:has([data-wide]) { max-width: 1040px; }
@media (max-width: 560px) { #app { padding: 0; } }
html.embed body { background: transparent; min-height: 0; }
html.embed #app { max-width: none; padding: 0; }
`;

function readConfig(): PageConfig | null {
    const el = document.getElementById('kumi-form-config');
    if (!el?.textContent) return null;
    try { return JSON.parse(el.textContent) as PageConfig; } catch { return null; }
}

/** 外层页面的 origin：握手消息的来源（浏览器给的，不能伪造）；握手前用浏览器提供的祖先 origin / referrer 推断。 */
let parentOrigin: string | null = null;

function guessParentOrigin(): string | null {
    try {
        const anc = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
        if (anc && anc.length && anc[0] && anc[0] !== 'null') return anc[0];
    } catch { /* 不支持 */ }
    try { if (document.referrer) return new URL(document.referrer).origin; } catch { /* 无 referrer */ }
    return null;
}

/**
 * 发给外层页面的界面消息（ready / resize / close）。这些消息不带填写数据，宿主 origin 未知时退回 '*'：
 * Firefox 没有 ancestorOrigins、宿主设了 no-referrer、握手又晚到时，不能让高度、关闭按钮失效。
 * 带答案的事件消息走 index.ts 的 toParent，只发给已确定的宿主。
 */
function post(code: string, msg: Record<string, unknown>): void {
    try { window.parent.postMessage({ __kumiform: 1, code, ...msg }, parentOrigin ?? '*'); } catch { /* 静默 */ }
}

/** 握手超时后继续等迟到的 init：只用来确定宿主 origin（填写已经按普通页面开始了）。 */
function listenLateInit(): void {
    const onMsg = (e: MessageEvent) => {
        if (e.source !== window.parent) return;
        const d = e.data as InitMessage | null;
        if (d && d.__kumiform === 1 && d.type === 'init' && e.origin && e.origin !== 'null') {
            parentOrigin = e.origin;
            window.removeEventListener('message', onMsg);
        }
    };
    window.addEventListener('message', onMsg);
}

function waitForInit(code: string): Promise<InitMessage | null> {
    return new Promise(resolve => {
        let done = false;
        const finish = (m: InitMessage | null) => { if (done) return; done = true; window.removeEventListener('message', onMsg); resolve(m); };
        const onMsg = (e: MessageEvent) => {
            if (e.source !== window.parent) return;
            const d = e.data as InitMessage | null;
            if (d && d.__kumiform === 1 && d.type === 'init') {
                if (e.origin && e.origin !== 'null') parentOrigin = e.origin;
                finish(d);
            }
        };
        window.addEventListener('message', onMsg);
        post(code, { type: 'ready' });
        setTimeout(() => finish(null), 1000);
    });
}

async function boot(): Promise<void> {
    const style = document.createElement('style');
    style.textContent = PAGE_CSS;
    document.head.appendChild(style);

    const cfg = readConfig();
    const app = document.getElementById('app');
    if (!cfg || !app) {
        if (app) app.textContent = 'This form could not be loaded.';
        return;
    }

    const params = new URLSearchParams(location.search);
    const embedded = params.get('embed') === '1' && window.parent !== window;
    const ch = params.get('channel');
    const channel: Channel = ch === 'embed' || ch === 'popup' || ch === 'link' ? ch : embedded ? 'embed' : 'link';
    if (embedded) document.documentElement.classList.add('embed');

    let context: Record<string, string> | undefined;
    let pageLang: string | undefined;
    if (embedded) {
        const init = await waitForInit(cfg.code);
        if (!init) listenLateInit();
        if (!parentOrigin) parentOrigin = guessParentOrigin();
        if (init) {
            context = {};
            if (init.pageUrl) context.page_url = String(init.pageUrl).slice(0, 1000);
            if (init.referrer) context.referrer = String(init.referrer).slice(0, 1000);
            for (const [k, v] of Object.entries(init.utm ?? {})) if (typeof v === 'string' && v) context[k] = v.slice(0, 200);
            // embed.js 写在 iframe 地址上的来源（KumiForm.mount 的 src 选项，或宿主页面的 ?src=）优先
            const src = params.get('src');
            if (src) context.src = src.slice(0, 200);
            pageLang = init.pageLang;
        }
    }

    mountSurvey(app, {
        def: cfg.def,
        mode: cfg.mode === 'preview' ? 'preview' : 'live',
        code: cfg.code,
        apiBase: cfg.apiBase,
        version: cfg.version,
        closed: cfg.closed,
        channel,
        embedded,
        getParentOrigin: () => parentOrigin,
        context,
        pageLang,
        bare: embedded || window.innerWidth <= 560,
        closable: embedded && channel === 'popup' && params.get('close') !== '0',
        onClose: () => post(cfg.code, { type: 'close' }),
        onResize: embedded ? height => post(cfg.code, { type: 'resize', height }) : undefined
    });
}

void boot();
