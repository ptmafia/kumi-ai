/**
 * 预览 / 已发布应用的嵌入窗口：沙箱里运行的应用（E2B 的 https://<port>-<id>.e2b.app、Cloudflare 桥接 Worker 的预览域名）
 * 与 Workers for Platforms 发布的应用。只嵌入可信主机（E2B + 工作空间配置的 Cloudflare 预览 / 发布域名，isPreviewUrl）。
 *
 * 主应用 CSP 的 frame-src 是 https:（Chrome 对 <object> 嵌入的 HTML 同样执行 frame-src，实测过）；具体放哪些主机由这里的
 * 名单决定。HTML 资产的自我导航防线不靠主应用的 frame-src：AssetFrame 把资产放在自带 frame-src 'none' 的外壳里
 * （tests/artifact-sandbox.test.ts 在真实 Chrome 里守着）。预览内容在别的域名上，与本站不同源。
 * 用 <object> 而不是 iframe：设计规范规则 5 把 iframe 留给 AssetFrame 一处。
 */
const E2B_HOST = /^[a-z0-9-]+\.e2b\.(app|dev)$/i;
/** 工作空间配置里的可信预览 / 发布主机（App 加载 bootstrap 后 setPreviewHosts）；本域与其子域都放行 */
let extraHosts: string[] = [];
export function setPreviewHosts(hosts: string[]) {
  extraHosts = hosts.map((h) => h.toLowerCase()).filter(Boolean);
}

/** 从 bootstrap 设置推出可信主机：Cloudflare 预览域名、桥接 Worker 主机（路径形式预览）、发布地址模板的主机部分。 */
export function previewHostsFrom(settings: {
  sandboxMode?: string;
  sandboxUrl?: string;
  previewDomain?: string;
  publish?: { configured?: boolean; urlTemplate?: string };
}): string[] {
  const out = new Set<string>();
  if (settings.sandboxMode === "cloudflare") {
    if (settings.previewDomain) out.add(settings.previewDomain.toLowerCase());
    try {
      if (settings.sandboxUrl) out.add(new URL(settings.sandboxUrl).hostname.toLowerCase());
    } catch {
      /* 地址不合法就不加 */
    }
  }
  const t = settings.publish?.configured ? settings.publish.urlTemplate : undefined;
  if (t) {
    try {
      const host = new URL(t.replaceAll("{name}", "x")).hostname.toLowerCase();
      // 子域名形式 {name}.apps.example.com → 放行 apps.example.com 的子域；路径形式 → 放行分发 Worker 的主机
      out.add(new URL(t.replace("{name}", "placeholder")).hostname.startsWith("placeholder.") ? host.slice(2) : host);
    } catch {
      /* 模板不合法就不加 */
    }
  }
  return [...out];
}

export function isPreviewUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return E2B_HOST.test(h) || extraHosts.some((x) => h === x || h.endsWith("." + x));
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
