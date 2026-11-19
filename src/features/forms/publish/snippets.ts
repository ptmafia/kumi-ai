/**
 * 「放到网站上」的代码（设计 §7「发布」，静态稿 04）：网页内嵌、弹窗、手动触发都用同一个 embed.js（server/forms/runtime/src/embed.ts）。
 * 脚本地址取公开链接所在的地址（`…/f/<code>` → `…/f/embed.js`），所以 Kumi 部署在子路径下也对。
 * 生成的是给客户粘贴的代码：注释用英文（使用者不一定读中文）。
 */
import { allQuestions, type FormDef, type Question } from "../../../../shared/forms/form.ts";

export type PopupTrigger = "immediate" | "delay" | "scroll" | "exit";
export type PopupFrequency = "once" | "session" | "always";
export interface PopupConfig {
  trigger: PopupTrigger;
  /** 延时几秒（trigger = delay） */
  delay: number;
  /** 滚动到页面的百分之几（trigger = scroll） */
  scroll: number;
  /** once = 每位访客只弹一次；session = 每次访问一次；always = 每次打开页面都弹 */
  frequency: PopupFrequency;
}

export const DEFAULT_POPUP: PopupConfig = { trigger: "delay", delay: 8, scroll: 50, frequency: "once" };

const clamp = (n: number, lo: number, hi: number) => (Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : lo);

/** 公开链接 → embed.js 的地址 */
export function embedJsUrl(publicUrl: string): string {
  return publicUrl.replace(/\/f\/[^/?#]+(?:[?#].*)?$/, "/f/embed.js");
}

/** 弹窗的 data-trigger：immediate / delay:秒 / scroll:百分比 / exit */
export function popupTrigger(c: PopupConfig): string {
  if (c.trigger === "delay") return `delay:${clamp(c.delay, 0, 600)}`;
  if (c.trigger === "scroll") return `scroll:${clamp(c.scroll, 1, 100)}`;
  return c.trigger;
}

/** 网页内嵌：放一个容器，表单 iframe 挂进去，高度跟着表单内容伸缩 */
export function embedSnippet(publicUrl: string, code: string): string {
  const id = `kumi-form-${code}`;
  return [
    `<!-- Form embed: the container grows and shrinks with the form -->`,
    `<div id="${id}"></div>`,
    `<script src="${embedJsUrl(publicUrl)}"`,
    `        data-form="${code}"`,
    `        data-target="#${id}" async></script>`,
  ].join("\n");
}

/** 弹窗：按触发方式与频率自动弹出 */
export function popupSnippet(publicUrl: string, code: string, c: PopupConfig): string {
  return [
    `<!-- Form popup -->`,
    `<script src="${embedJsUrl(publicUrl)}"`,
    `        data-form="${code}"`,
    `        data-mode="popup"`,
    `        data-trigger="${popupTrigger(c)}"`,
    `        data-frequency="${c.frequency}" async></script>`,
  ].join("\n");
}

/** 手动触发：页面上的按钮（或你自己的代码）调用 KumiForm.open() 打开弹窗 */
export function manualSnippet(publicUrl: string, code: string): string {
  return [
    `<!-- Open the form from your own button or code -->`,
    `<button type="button" onclick="window.KumiForm && window.KumiForm.open('${code}')">Feedback</button>`,
    `<script src="${embedJsUrl(publicUrl)}"`,
    `        data-form="${code}"`,
    `        data-mode="popup"`,
    `        data-trigger="manual"`,
    `        data-frequency="always" async></script>`,
  ].join("\n");
}

/** 一道题在示例里的答案 */
function sampleAnswer(q: Question): unknown {
  switch (q.type) {
    case "nps":
      return 9;
    case "rating":
    case "scale":
      return 4;
    case "number":
      return 3;
    case "email":
      return "name@example.com";
    case "phone":
      return "+81 90 1234 5678";
    case "date":
      return "2026-11-19";
    case "consent":
      return true;
    case "multiple":
      return q.options.slice(0, 2).map((o) => o.value);
    case "single":
    case "dropdown":
    case "image":
      return q.options[0]?.value ?? "";
    case "matrix":
      return Object.fromEntries(q.rows.slice(0, 2).map((r) => [r.value, q.columns[q.columns.length - 1]?.value ?? ""]));
    default:
      return "…";
  }
}

/** 提交接口的调用示例（curl）：答案按题目 key，最多列 6 道题 */
export function apiExample(submitApi: string, def: FormDef): string {
  const answers = Object.fromEntries(
    allQuestions(def)
      .slice(0, 6)
      .map(({ q }) => [q.key, sampleAnswer(q)]),
  );
  const body = JSON.stringify({ answers, complete: true, locale: def.defaultLocale }, null, 2);
  return [`curl -X POST '${submitApi}' \\`, `  -H 'content-type: application/json' \\`, `  -H 'x-submit-key: <KEY>' \\`, `  -d '${body.replace(/'/g, "'\\''")}'`].join("\n");
}
