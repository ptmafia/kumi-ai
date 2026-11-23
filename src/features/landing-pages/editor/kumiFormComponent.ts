/**
 * Kumi 表单组件的编辑器侧（设计 docs/superpowers/specs/2026-11-18-official-modules-design.md §8「Kumi 表单组件」、§16）：
 * 内置库组件 kumi-form（data-pt-component="lib" 壳，设置项 form = 表单资产 id；发布时服务端换成表单内嵌，server/landing-pages/components.ts）。
 *
 * 画布里库组件跑在包建的沙箱子帧（不透明源，connect-src / frame-src 都是 none），拿不到表单内容。所以画布用的目录项带一小段脚本，与宿主握手：
 * - 子帧加载完发一次 ready { form }（renderLib 把设置写成根元素属性）；不重发、不轮询。
 * - 宿主（createKumiFormPreviewHost）在编辑器的帧挂载前就注册监听：收到 ready 时如果已经认得出这个子帧（编辑器句柄就位、子帧在某个 kumi-form 壳下、壳上写的就是这份表单）立即回预览；
 *   认不出（句柄还没就位——编辑器先建帧、后交出句柄）先不回，句柄就位时 sync() 给画布里所有表单子帧主动推一次。两种先后都覆盖：ready 先到 → sync 补上；sync 先推而子帧还没装监听 → 它随后的 ready 一定得到回答。
 * - 每条预览带递增序号 seq，子帧只画比已画的更新的一条（重复推送、乱序到达都不会回退）；宿主对同一子帧同一份表单只发一次。
 * 只回答画布里 kumi-form 壳的子帧、只回答壳上写着的那份表单，回 { title, questions, submit }，脚本画成静态预览。落地页编辑器与弹窗画布共用。
 * 没选表单、表单没发布时画占位并说明（发布被页面检查拦下：FORM_NOT_PUBLISHED）。
 */
import type { components } from "@ptengine/lp-editor-core";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
function draw(p){if(!p)return;if(p.state!=="ok"){root.innerHTML='<div class="kf-empty">'+esc(p.text)+'</div>';return}
var h='<div class="kf-card"><div class="kf-title">'+esc(p.title)+'</div>';for(var i=0;i<p.questions.length;i++){h+='<div class="kf-q"><div class="kf-label">'+esc(p.questions[i])+'</div><div class="kf-input"></div></div>'}
h+='<div class="kf-btn">'+esc(p.submit)+'</div>';if(p.note)h+='<div class="kf-note">'+esc(p.note)+'</div>';root.innerHTML=h+'</div>'}
var last=0;window.addEventListener("message",function(e){var d=e.data;if(e.source!==window.top||!d||d.${MSG}!==1||d.type!=="preview"||d.form!==id||!(d.seq>last))return;last=d.seq;draw(d.preview)});
try{window.top.postMessage({${MSG}:1,type:"ready",form:id},"*")}catch(_){}})();`;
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

/** 画布里 kumi-form 壳的子帧（只回答它们）：子帧窗口 → 壳上写的表单 id */
function formFrames(handle: Pick<LpEditorHandle, "frames">): Map<Window, string> {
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

const loadPreview = (id: string): Promise<FormPreview> =>
  id ? getForm(id).then(formPreviewOf, () => formPreviewOf(null)) : Promise.resolve<FormPreview>({ state: "empty", text: t("Kumi 表单：在右侧「设置」里选一份表单") });

export type KumiFormPreviewHost = {
  /** 注册消息监听（要在编辑器建帧之前调）；返回卸载函数 */
  install(): () => void;
  /** 编辑器句柄就位 / 换了：补回先到的 ready，并给画布里所有表单子帧推一次 */
  sync(): void;
};

/** 表单预览的宿主端（落地页编辑器与弹窗画布共用）。load 可注入（测试）；表单内容按 id 缓存 */
export function createKumiFormPreviewHost(getHandle: () => Pick<LpEditorHandle, "frames"> | null, opts: { win?: Window; load?: (id: string) => Promise<FormPreview> } = {}): KumiFormPreviewHost {
  const win = opts.win ?? window;
  const load = opts.load ?? loadPreview;
  const cache = new Map<string, Promise<FormPreview>>();
  const previewOf = (id: string) => {
    let p = cache.get(id);
    if (!p) cache.set(id, (p = load(id)));
    return p;
  };
  let seq = 0;
  /** 已经推过的：子帧 → 表单（sync 对同一子帧同一份只推一次；收到它的 ready 一定再回） */
  const sent = new WeakMap<Window, string>();
  const send = (target: Window, form: string) => {
    if (sent.get(target) === form) return;
    sent.set(target, form);
    void previewOf(form).then((preview) => target.postMessage({ [MSG]: 1, type: "preview", form, seq: ++seq, preview }, "*"));
  };
  const onMessage = (e: MessageEvent) => {
    const d = e.data as { [MSG]?: number; type?: string; form?: unknown } | null;
    if (!d || d[MSG] !== 1 || d.type !== "ready" || typeof d.form !== "string") return;
    const source = e.source as Window | null;
    if (!source) return;
    const handle = getHandle();
    const form = handle ? formFrames(handle).get(source) : undefined;
    // 还认不出（句柄没就位）：不记、不回——句柄就位时 sync 会推给画布里所有表单子帧，这个子帧的监听已经装好（ready 在装好之后才发）
    if (form === undefined) return;
    // 只回答壳上写着的那份表单。ready 说明子帧的监听刚装好：之前主动推的可能落在它装好之前，这次一定回
    if (form !== d.form) return;
    sent.delete(source);
    send(source, form);
  };
  return {
    install() {
      win.addEventListener("message", onMessage);
      return () => win.removeEventListener("message", onMessage);
    },
    sync() {
      const handle = getHandle();
      if (!handle) return;
      for (const [frame, form] of formFrames(handle)) send(frame, form);
    },
  };
}

/** 编辑器页用：监听在帧挂载前注册（layout effect 早于打开编辑器的 effect），句柄就位 / 换了时 sync */
export function useKumiFormPreview(handle: LpEditorHandle | null): void {
  const ref = useRef(handle);
  ref.current = handle;
  const [host] = useState(() => createKumiFormPreviewHost(() => ref.current));
  useLayoutEffect(() => host.install(), [host]);
  useEffect(() => {
    if (handle) host.sync();
  }, [host, handle]);
}
