import type { Ref } from "react";
import { localeTag } from "@/lib/i18n";
import { withCsp } from "@/lib/artifact";
import { cn } from "@/lib/utils";

/**
 * 资产 HTML 的唯一渲染出口（安全边界，tests/design-lint.test.ts 规则 5 守着）。
 * 只给 allow-scripts：资产里的脚本能运行，但运行在不透明源里，碰不到本站的 cookie、存储与接口；
 * 绝不能再加同源权限——两者同时给，iframe 里的脚本可以自己摘掉沙箱。
 * withCsp 把 CSP 插在文档最前面：来自外部的 fetch/脚本/样式/图片一律被挡住，内联脚本正常跑。
 * 资产 iframe 自己发起的页面跳转（用 location.href 把内容带去外部地址）不归资产文档的 CSP 管，
 * 而是由嵌入它的文档的 frame-src 检查。主应用 index.html 的 frame-src 放行了 https:（执行环境里的项目预览要内嵌），
 * 所以资产不直接挂在主应用下：内联预览与"新窗口打开"都用 assetWindowHtml 外壳（自带 frame-src 'none'、零脚本），
 * 资产在外壳里那层 iframe，自我导航按外壳的 frame-src 检查，任何外部地址（含预览域名）都去不了。
 * 两处都由 tests/artifact-sandbox.test.ts 在真实 Chrome 里守着。
 */
/**
 * frameRef：外层 iframe 元素（可选）。资产内容在它里面那层（`frameRef.current.contentWindow.frames[0]`），
 * 需要认 postMessage 来源的调用方（企划线框画布）用它比对 event.source；不开放任何访问权限。
 */
export function AssetFrame({ title, content, className, scripts = true, frameRef }: { title: string; content: string; className?: string; scripts?: boolean; frameRef?: Ref<HTMLIFrameElement> }) {
  // iframe 元素用纸色（两种外观都是白）：资产与邮件是文档，作者没写底色时靠浏览器默认的白底黑字，暗色界面里也要是白底
  // 无脚本模式（交互卡片里的邮件 HTML，spec 2026-10-08-interactive-ui-design §3.4.3）：sandbox 不带 allow-scripts，
  // 邮件里的脚本不执行、表单不能提交、不能导航顶层；CSP 只放行内联样式与 data: 图片（外部图片由调用方换成 data: 后才显示）。
  if (!scripts) return <iframe title={title} sandbox="" srcDoc={staticDocHtml(content)} className={cn("block size-full border-0 bg-paper", className)} />;
  // 外壳：srcdoc 是 assetWindowHtml（自带 frame-src 'none'、零脚本），资产在它里面那层 iframe。
  // 主应用的 frame-src 放行了 https:（项目预览要内嵌），资产的自我导航因此改由外壳的 frame-src 挡；
  // 外层也只给 allow-scripts（沙箱标志会传给内层，不给的话内层脚本也跑不了）。
  return <iframe ref={frameRef} title={title} sandbox="allow-scripts" srcDoc={assetWindowHtml(title, content)} className={cn("block size-full border-0 bg-paper", className)} />;
}

/** 无脚本模式的文档：最前面插一条 CSP（不加载任何外部资源、不执行脚本、不提交表单） */
export function staticDocHtml(content: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">`;
  return /<head[^>]*>/i.test(content) ? content.replace(/<head[^>]*>/i, (m) => m + csp) : `<!doctype html><html><head><meta charset="utf-8">${csp}</head><body>${content}</body></html>`;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * "新窗口打开"用的外层页面：自身没有任何脚本，只放一个同样沙箱的 iframe。
 * 不能直接打开资产自己的 blob URL——blob 页面继承本站 origin，资产脚本会拿到本站的存储。
 * 外层页面自带 frame-src 'none'：srcdoc 照常加载、内联脚本照常跑（withCsp 的策略不受影响），
 * 但挡住资产 iframe 把自己导航去外部地址来外发数据。这层外壳自己带上这条指令，不依赖 blob: 页面
 * 是否继承主应用 index.html 的 CSP（内联预览靠的是 index.html 里的同一条）。
 */
export function assetWindowHtml(title: string, content: string): string {
  return `<!doctype html><html lang="${localeTag()}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="frame-src 'none'"><title>${escapeHtml(title)}</title><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe sandbox="allow-scripts" srcdoc="${escapeHtml(withCsp(content))}"></iframe></body></html>`;
}

export function openAssetWindow(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([assetWindowHtml(title, content)], { type: "text/html" }));
  window.open(url, "_blank", "noopener,noreferrer");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 下载原始 HTML（与旧 ArtifactPanel 一致：前端生成 Blob，文件名里的非法字符换成下划线）。 */
export function downloadAsset(title: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/html" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = (title.replace(/[^\w一-龥-]+/g, "_") || "asset") + ".html";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
