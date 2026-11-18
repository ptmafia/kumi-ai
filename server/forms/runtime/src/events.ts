/**
 * 自定义事件的派发（渲染器与 embed.js 共用）。
 */

import type { EventTargets, SurveyEventDetail } from '../../../../shared/forms/form.ts';

type W = Window & {
    dataLayer?: unknown[];
    ptengine?: { track?: (name: string, props: Record<string, string | number | boolean>) => void };
};

/** ptengine.track 只收扁平的标量属性：答案展开成 `answer_<key>`，数组用逗号连接。 */
function flatten(detail: SurveyEventDetail): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {
        form_id: detail.formId,
        response_id: detail.responseId,
        trigger: detail.trigger,
        step: detail.step,
        locale: detail.locale
    };
    for (const [k, v] of Object.entries(detail.answers ?? {})) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[`answer_${k}`] = v;
        else if (Array.isArray(v)) out[`answer_${k}`] = v.join(',');
        else if (v && typeof v === 'object') out[`answer_${k}`] = JSON.stringify(v);
    }
    return out;
}

/** 按 targets 把事件发出去。`w` 是要派发到的窗口（嵌入模式下是宿主页面）。每一路失败互不影响。 */
export function dispatchTargets(name: string, detail: SurveyEventDetail, targets: Partial<EventTargets>, w: Window = window): void {
    const win = w as W;
    if (targets.window) {
        try { win.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { console.warn('[kumi-form] window 事件失败', e); }
    }
    if (targets.dataLayer) {
        try { (win.dataLayer ||= []).push({ event: name, ...detail }); } catch (e) { console.warn('[kumi-form] dataLayer 失败', e); }
    }
    if (targets.ptengine) {
        // 页面上有 ptengine.track(eventName, properties) 时调用（Ptengine 的标签）。
        //    标签还没加载完时这里什么都不做，不排队。
        try { win.ptengine?.track?.(name, flatten(detail)); } catch (e) { console.warn('[kumi-form] ptengine.track 失败', e); }
    }
    if (targets.parent) {
        try { if (win.parent && win.parent !== win) win.parent.postMessage({ __kumiform: 1, type: 'event', name, detail }, '*'); } catch (e) { console.warn('[kumi-form] postMessage 失败', e); }
    }
}
