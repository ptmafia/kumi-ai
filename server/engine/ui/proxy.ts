// 外部 MCP 界面的沙箱代理（交互卡片 §5.7）：请求的 Host 是 <h>.<MCP_APPS_SANDBOX_DOMAIN> 时，Kumi 只提供这一个静态页面 /proxy.html。
//   - 与 Kumi、应用子域名都不同站：界面拿不到 Kumi 的 Cookie 与页面；h 按工作空间 × MCP 资源区分，彼此读不到 localStorage；
//   - 只接受 KUMI_PUBLIC_URL 源的父窗口发来的消息；先发 ui/notifications/sandbox-proxy-ready，收到 sandbox-resource-ready { html, csp } 后
//     建内层 iframe（srcdoc，sandbox allow-scripts allow-forms，没有 allow-same-origin），在 HTML 头部注入 CSP <meta>，之后只在父 ↔ 内层之间转发；
//   - 响应不带 Cookie；页面本身的 CSP 只放 https 来源（内层 srcdoc 继承它，再叠加注入的、按资源声明生成的更严的那份）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { sandboxDomain } from "./mcp";
import { DEFAULT_PORT } from "../../config";

/** 父窗口（Kumi 页面）的源：KUMI_PUBLIC_URL；没配时用本机地址（只适合本地开发） */
function parentOrigin(): string {
  try {
    if (process.env.KUMI_PUBLIC_URL) return new URL(process.env.KUMI_PUBLIC_URL).origin;
  } catch {
    /* 下面兜底 */
  }
  return `http://127.0.0.1:${process.env.PORT || DEFAULT_PORT}`;
}

const PROXY_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: https:",
  "font-src https:",
  "media-src https:",
  "connect-src https:",
  "frame-src 'self' about:",
  "form-action 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

const page = (parent: string) => `<!doctype html><html><head><meta charset="utf-8"><title>sandbox</title>
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style></head><body>
<script>
(() => {
  const PARENT = ${JSON.stringify(parent)};
  let inner = null;
  const toParent = (m) => parent.postMessage(m, PARENT);
  const injectCsp = (html, csp) => {
    const meta = '<meta http-equiv="Content-Security-Policy" content="' + String(csp).replace(/"/g, "&quot;") + '">';
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (h) => h + meta);
    if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (h) => h + "<head>" + meta + "</head>");
    return "<!doctype html><html><head>" + meta + "</head><body>" + html + "</body></html>";
  };
  addEventListener("message", (e) => {
    const m = e.data;
    if (e.source === parent && e.origin === PARENT) {
      if (m && m.method === "ui/notifications/sandbox-resource-ready") {
        if (inner) return;
        inner = document.createElement("iframe");
        inner.setAttribute("sandbox", "allow-scripts allow-forms");
        inner.srcdoc = injectCsp(String(m.params && m.params.html || ""), m.params && m.params.csp || "default-src 'none'");
        document.body.appendChild(inner);
        return;
      }
      if (inner && inner.contentWindow) inner.contentWindow.postMessage(m, "*");
      return;
    }
    if (inner && e.source === inner.contentWindow) toParent(m);
  });
  toParent({ jsonrpc: "2.0", method: "ui/notifications/sandbox-proxy-ready", params: {} });
})();
</script></body></html>`;

/** Host 是沙箱域名的子域时处理请求（只给 /proxy.html，别的 404）；不是时返回 false，交给 Kumi 自己 */
export function handleSandboxProxy(req: IncomingMessage, res: ServerResponse): boolean {
  const domain = sandboxDomain();
  if (!domain) return false;
  const host = String(req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
  if (!host.endsWith("." + domain) || !/^[a-f0-9]{16}$/.test(host.slice(0, -domain.length - 1))) return false;
  const path = (req.url ?? "/").split("?")[0];
  if (req.method !== "GET" || path !== "/proxy.html") {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
    return true;
  }
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": PROXY_CSP,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  res.end(page(parentOrigin()));
  return true;
}
