import { withCsp } from "@/lib/artifact";
import { cn } from "@/lib/utils";

/**
 * 资产 HTML 的唯一渲染出口（安全边界，tests/design-lint.test.ts 规则 5 守着）。
 * 只给 allow-scripts：资产里的脚本能运行，但运行在不透明源里，碰不到本站的 cookie、存储与接口；
 * 绝不能再加同源权限——两者同时给，iframe 里的脚本可以自己摘掉沙箱。
 * withCsp 把 CSP 插在文档最前面，外部脚本、样式、图片与网络请求一律被挡住。
 */
export function AssetFrame({ title, content, className }: { title: string; content: string; className?: string }) {
  return <iframe title={title} sandbox="allow-scripts" srcDoc={withCsp(content)} className={cn("block size-full border-0 bg-surface", className)} />;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * "新窗口打开"用的外层页面：自身没有任何脚本，只放一个同样沙箱的 iframe。
 * 不能直接打开资产自己的 blob URL——blob 页面继承本站 origin，资产脚本会拿到本站的存储。
 */
export function assetWindowHtml(title: string, content: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe sandbox="allow-scripts" srcdoc="${escapeHtml(withCsp(content))}"></iframe></body></html>`;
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
