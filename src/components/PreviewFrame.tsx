/**
 * 项目预览窗口：嵌入沙箱里运行的 Web 应用（E2B 给端口分配的公网地址，https://<port>-<id>.e2b.app）。
 *
 * 主应用 index.html 的 CSP 是 frame-src https://*.e2b.app https://*.e2b.dev——只为这里放行（Chrome 对 <object>
 * 嵌入的 HTML 同样执行 frame-src，实测过）。HTML 资产的自我导航防线不受影响：AssetFrame 把资产放在自带
 * frame-src 'none' 的外壳里（tests/artifact-sandbox.test.ts 在真实 Chrome 里守着）。
 * 预览内容在 E2B 的独立域名上，与本站不同源，读不到本站的 DOM、存储与 cookie；这里只接受 E2B 的 https 地址
 * （isPreviewUrl）。用 <object> 而不是 iframe：设计规范规则 5 把 iframe 留给 AssetFrame 一处。
 */
const PREVIEW_HOST = /^[a-z0-9-]+\.e2b\.(app|dev)$/i;

export function isPreviewUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && PREVIEW_HOST.test(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}

export function PreviewFrame({ url, title }: { url: string; title: string }) {
  if (!isPreviewUrl(url)) return <p className="m-0 p-6 text-ui text-err-fg">「{url}」不是可信的预览地址，不在页面里嵌入。</p>;
  return (
    <object data={url} type="text/html" aria-label={`预览：${title}`} className="size-full bg-surface">
      <p className="m-0 p-6 text-ui text-ink-2">
        浏览器无法内嵌这个预览，请
        <a href={url} target="_blank" rel="noopener noreferrer">
          在新窗口打开
        </a>
        。
      </p>
    </object>
  );
}
