/**
 * Kumi 表单组件的编辑器侧（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「Kumi 表单组件」、§16）：
 * 内置库组件 kumi-form（data-pt-component="lib" 壳，设置项 form = 表单资产 id；发布时服务端换成表单内嵌，server/landing-pages/components.ts）。
 *
 * 画布里库组件跑在包建的沙箱子帧（不透明源，connect-src / frame-src 都是 none），拿不到表单内容。所以画布用的目录项带一小段脚本：
 * 读根元素上的 form 属性（renderLib 把设置写成属性），postMessage 问宿主要这份表单的预览；宿主（installKumiFormPreview）
 * 只回答来自画布里 kumi-form 壳的子帧、只回答壳上写着的那份表单，回 { title, questions, submit }，脚本画成静态预览。
 * 没选表单、表单没发布时画占位并说明（发布被页面检查拦下：FORM_NOT_PUBLISHED）。
 * 子帧可能比宿主的编辑器句柄先就位（弹窗画布常见：第一次问时宿主还认不出这个子帧，不回答），所以没收到预览时每 0.4 秒再问一次，最多约 8 秒。
 */
import type { components } from "@ptengine/lp-editor-core";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import type { FormRecord } from "../../../../shared/forms/api.ts";
import { allQuestions, ptx } from "../../../../shared/forms/form.ts";
import { KUMI_FORM_CANVAS_CSS } from "../../../../shared/landing-pages/editorStyle.ts";
import { getForm } from "@/features/forms/api";
import { t } from "@/lib/i18n";

export const FORM_COMPONENT_ID = "kumi-form";
const MSG = "__kumiLpForm";

export type FormPreview =
  | { state: "empty"; text: string }
  | { state: "missing"; text: string }
  | { state: "ok"; title: string; questions: string[]; submit: string; note: string | null };

/** 画布用的 Kumi 表单目录项：与服务端 FORM_CANVAS_ENTRY 同 id / 设置 / 根元素，多一段画预览的脚本 */
export function kumiFormCanvasEntry(): components.CatalogEntry {
  const js = `(function(){var root=document.querySelector(".kumi-form-embed");if(!root)return;var id=root.getAttribute("form")||"";
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]})}
var got=0;function draw(p){if(!p)return;got=1;if(p.state!=="ok"){root.innerHTML='<div class="kf-empty">'+esc(p.text)+'</div>';return}
var h='<div class="kf-card"><div class="kf-title">'+esc(p.title)+'</div>';for(var i=0;i<p.questions.length;i++){h+='<div class="kf-q"><div class="kf-label">'+esc(p.questions[i])+'</div><div class="kf-input"></div></div>'}
h+='<div class="kf-btn">'+esc(p.submit)+'</div>';if(p.note)h+='<div class="kf-note">'+esc(p.note)+'</div>';root.innerHTML=h+'</div>'}
window.addEventListener("message",function(e){var d=e.data;if(d&&d.${MSG}===1&&d.type==="preview"&&d.form===id)draw(d.preview)});
var n=0;function ask(){if(got||n++>20)return;try{window.top.postMessage({${MSG}:1,type:"need",form:id},"*")}catch(_){}setTimeout(ask,400)}ask()})();`;
  const css = KUMI_FORM_CANVAS_CSS;
  return {
    id: FORM_COMPONENT_ID,
    settings: [
      { id: "form", type: "text", default: "" },
      { id: "data-form", type: "text", default: "" },
    ],
    html: '<div class="kumi-form-embed"></div>',
    css,
    js,
  };
}

/** 表单 → 画布预览：默认语言的标题与前 6 道题的题干 */
export function formPreviewOf(rec: FormRecord | null): FormPreview {
  if (!rec) return { state: "missing", text: t("找不到这份表单（可能被删除或没有分享给你）") };
  const def = rec.draft;
  const loc = def.defaultLocale;
  const questions = allQuestions(def)
    .map(({ q }) => ptx(q.title, loc, loc).replace(/<[^>]+>/g, "").trim())
    .filter(Boolean);
  return {
    state: "ok",
    title: ptx(def.title, loc, loc) || rec.name,
    questions: questions.slice(0, 6),
    submit: t("提交"),
    note: rec.publishedVersion ? null : t("这份表单还没发布：发布表单后落地页才能发布"),
  };
}

/** 画布里 kumi-form 壳的子帧（只回答它们） */
function formFrames(handle: LpEditorHandle): Map<Window, string> {
  const out = new Map<Window, string>();
  for (const f of handle.frames()) {
    for (const shell of Array.from(f.document.querySelectorAll(`[data-pt-component="lib"][data-pt-component-id="${FORM_COMPONENT_ID}"]`))) {
      let form = "";
      try {
        form = String(JSON.parse(shell.getAttribute("data-pt-component-settings") || "{}").form ?? "");
      } catch {
        /* 坏设置按空 */
      }
      const frame = shell.querySelector<HTMLIFrameElement>(":scope > [data-pt-lib-frame]");
      if (frame?.contentWindow) out.set(frame.contentWindow, form);
    }
  }
  return out;
}

/** 装上预览应答：返回卸载函数。表单内容按 id 缓存（同一页里多次问只取一次） */
export function installKumiFormPreview(getHandle: () => LpEditorHandle | null): () => void {
  const cache = new Map<string, Promise<FormPreview>>();
  const previewOf = (id: string) => {
    if (!id) return Promise.resolve<FormPreview>({ state: "empty", text: t("Kumi 表单：在右侧「设置」里选一份表单") });
    let p = cache.get(id);
    if (!p) {
      p = getForm(id).then(formPreviewOf, () => formPreviewOf(null));
      cache.set(id, p);
    }
    return p;
  };
  const onMessage = (e: MessageEvent) => {
    const d = e.data as { [MSG]?: number; type?: string; form?: unknown } | null;
    if (!d || d[MSG] !== 1 || d.type !== "need" || typeof d.form !== "string") return;
    const handle = getHandle();
    const source = e.source as Window | null;
    if (!handle || !source) return;
    const form = formFrames(handle).get(source);
    // 只回答画布里 kumi-form 壳的子帧、只回答壳上写着的那份表单
    if (form === undefined || form !== d.form) return;
    void previewOf(form).then((preview) => source.postMessage({ [MSG]: 1, type: "preview", form, preview }, "*"));
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
