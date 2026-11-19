/**
 * 编辑器里的预览（GET /api/forms/:id/preview-html 把它内联进 HTML，src/features/forms/editor/FormPreview.tsx 用 AssetFrame 渲染）。
 * 与填写页同一个渲染器（mountSurvey，预览模式：不发任何请求、提交不保存），外加编辑器的选中协议：
 *   预览 → 编辑器：{ type: "kumi-form:ready" }（挂好了，等编辑器发最新草稿）、{ type: "kumi-form:select", questionId }（点了一道题；"__form" = 表单标题）、
 *                  { type: "kumi-form:key", key: "undo" | "redo" }（焦点在预览里时按了 ⌘Z / ⇧⌘Z，交给编辑器的撤销栈）
 *   编辑器 → 预览：{ type: "kumi-form:update", def, locale? }（草稿变了，尽量留在当前步骤）、
 *                  { type: "kumi-form:focus", questionId }（选中一道题：不在当前步骤就跳过去，描边并滚到可见）、
 *                  { type: "kumi-form:goto", id }（跳到某一步 / 结束页 / 开始页）
 * 预览在沙箱 iframe 里（不透明源）：发给编辑器的消息只带题目 id，不带填写内容；收的消息只认外层（编辑器）窗口发来的。
 */

import type { FormDef, Locale } from '../../../../shared/forms/form.ts';
import { mountSurvey } from './index.ts';

interface EditorConfig { def: FormDef; locale?: Locale }

const PAGE_CSS = `
html, body { margin: 0; }
body { background: transparent; }
#app { max-width: 640px; margin: 0 auto; padding: 24px 16px 48px; }
#app:has([data-wide]) { max-width: 1000px; }
`;

/** 选中 / 悬停的描边：画在渲染器的 shadow root 里（填写端的样式碰不到外面） */
const SELECT_CSS = `
[data-kumi-select] { cursor: pointer; border-radius: 8px; outline: 1px dashed transparent; outline-offset: 6px; transition: outline-color 120ms ease; }
[data-kumi-select]:hover { outline-color: rgba(67, 97, 238, 0.45); }
[data-kumi-selected] { outline: 2px solid #4361EE !important; }
`;

/** 编辑器窗口：AssetFrame 外面还套了一层无脚本外壳，编辑器是外壳的父窗口 */
function editorWindow(): Window | null {
    try {
        if (window.parent === window) return null;
        return window.parent.parent !== window.parent ? window.parent.parent : window.parent;
    } catch { return null; }
}

function boot(): void {
    const style = document.createElement('style');
    style.textContent = PAGE_CSS;
    document.head.appendChild(style);
    const el = document.getElementById('kumi-form-config');
    const app = document.getElementById('app');
    let cfg: EditorConfig | null = null;
    try { cfg = el?.textContent ? JSON.parse(el.textContent) as EditorConfig : null; } catch { cfg = null; }
    if (!cfg || !app) return;

    let def = cfg.def;
    const handle = mountSurvey(app, { def, mode: 'preview', canvas: true, locale: cfg.locale });
    const root = app.firstElementChild?.shadowRoot ?? null;
    const target = editorWindow();
    const post = (msg: Record<string, unknown>) => { try { target?.postMessage(msg, '*'); } catch { /* 静默 */ } };

    let selected: string | null = null;
    const mark = () => {
        root?.querySelectorAll('[data-kumi-select]').forEach(n => {
            if (n.getAttribute('data-kumi-select') === selected) n.setAttribute('data-kumi-selected', '');
            else n.removeAttribute('data-kumi-selected');
        });
    };
    if (root) {
        const s = document.createElement('style');
        s.textContent = SELECT_CSS;
        root.appendChild(s);
        // 渲染器每次重画都换掉节点：跟着重新描边
        new MutationObserver(mark).observe(root, { childList: true, subtree: true });
        root.addEventListener('click', e => {
            const hit = e.composedPath().find((n): n is Element => n instanceof Element && n.hasAttribute('data-kumi-select'));
            const id = hit?.getAttribute('data-kumi-select');
            if (!id) return;
            selected = id;
            mark();
            post({ type: 'kumi-form:select', questionId: id });
        }, true);
    }

    // "__form" 是表单标题（第 1 步顶上）
    const stepOf = (questionId: string) => questionId === '__form' ? def.steps[0] : def.steps.find(s => s.items.some(it => it.id === questionId));
    const focus = (questionId: string | null) => {
        selected = questionId;
        if (!questionId || !root) return mark();
        let node = root.querySelector(`[data-kumi-select="${CSS.escape(questionId)}"]`);
        if (!node) {
            const step = stepOf(questionId);
            if (step) handle.goTo(step.id);
            node = root.querySelector(`[data-kumi-select="${CSS.escape(questionId)}"]`);
        }
        mark();
        node?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };

    window.addEventListener('message', e => {
        if (e.source !== target && e.source !== window.parent) return;
        const d = e.data as { type?: string; def?: FormDef; locale?: Locale; questionId?: string | null; id?: string } | null;
        if (!d || typeof d.type !== 'string') return;
        if (d.type === 'kumi-form:update' && d.def) {
            def = d.def;
            handle.update(def);
            if (d.locale) handle.setLocale(d.locale);
            mark();
        } else if (d.type === 'kumi-form:focus') focus(typeof d.questionId === 'string' ? d.questionId : null);
        else if (d.type === 'kumi-form:goto' && typeof d.id === 'string') handle.goTo(d.id);
    });
    // 点过预览后焦点在 iframe 里：⌘Z / ⇧⌘Z 转给编辑器（输入框里照常是输入框自己的撤销）
    document.addEventListener('keydown', e => {
        if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'z') return;
        const t = e.composedPath()[0] as HTMLElement | undefined;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        e.preventDefault();
        post({ type: 'kumi-form:key', key: e.shiftKey ? 'redo' : 'undo' });
    });
    post({ type: 'kumi-form:ready' });
}

boot();
