/**
 * 渲染器对外的接口（编辑器里的预览、填写页、嵌入脚本都通过它挂载表单）。
 */

import type { Channel, ClosedReason } from '../../../../shared/forms/api.ts';
import type { FormDef, Locale, SurveyEventDetail } from '../../../../shared/forms/form.ts';

export interface MountOptions {
    def: FormDef;
    /**
     * live：真实填写（发请求、抛事件、记本地进度）。
     * preview：编辑器预览 / 预览链接，不发网络请求，提交后显示结束页，事件只回调 onEvent。
     */
    mode: 'live' | 'preview';
    /** 编辑器画布（preview 模式下）：每道题都画出来，继承题照候选全集画、没作答的引用显示成占位（server/forms/runtime/src/editor.ts） */
    canvas?: boolean;
    /** 强制语言；不给则按 def.settings.localeDetection + 链接 ?lang= 决定。 */
    locale?: Locale;
    /** 从某一步开始（预览「跳到步骤」用），Step id 或 Ending id。 */
    startAt?: string;
    /** live 模式必填：表单公开码与提交 API 根（`<origin>/api/public/forms/<code>`）。 */
    code?: string;
    apiBase?: string;
    version?: number;
    channel?: Channel;
    /** 在 embed.js 创建的 iframe 里：事件改为 postMessage 给宿主页面，由 embed.js 转发。 */
    embedded?: boolean;
    /**
     * 嵌入时外层页面的 origin（握手确定；握手可能晚到，所以是函数，每次发送时取）。
     * 带答案的事件只发给它，未知时不发；不带数据的界面消息（滚动、跳转）未知时退回 '*'。
     */
    getParentOrigin?: () => string | null;
    /** 每个自定义事件抛出时也回调一次（预览里显示事件日志）。 */
    onEvent?: (name: string, detail: SurveyEventDetail) => void;
    /** 页面内容高度变化（嵌入模式自适应高度）。 */
    onResize?: (height: number) => void;
    /** 弹窗模式下点了关闭。 */
    onClose?: () => void;
    /** 显示关闭按钮（弹窗模式）。 */
    closable?: boolean;
    /** 表单不接受填写的原因；非 null 时直接显示状态页。 */
    closed?: ClosedReason | null;
    /** 提交时附带的上下文（page_url / referrer / utm_* / src）。不给则从当前页面地址取。 */
    context?: Record<string, string>;
    /** localeDetection = 'page' 时用的网页语言；不给则读 document.documentElement.lang。 */
    pageLang?: string;
    /** 外层不画边框与圆角（填写页 / 嵌入时由外层决定）。 */
    bare?: boolean;
}

export interface SurveyHandle {
    /** 换语言（预览里切语言）。 */
    setLocale(locale: Locale): void;
    /** 换表单定义（编辑器改了草稿，预览跟着变），尽量保留当前步骤与答案。 */
    update(def: FormDef): void;
    /** 跳到某一步或某个结束页。 */
    goTo(id: string): void;
    /** 清空答案回到第一步。 */
    restart(): void;
    destroy(): void;
}
