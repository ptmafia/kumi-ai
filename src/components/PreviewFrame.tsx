/**
 * 预览 / 已发布应用的嵌入窗口：沙箱里运行的应用（E2B 的 https://<port>-<id>.e2b.app、Cloudflare 桥接 Worker 的预览域名）
 * 与 Workers for Platforms 发布的应用。只嵌入可信主机（E2B + 平台内置的 Cloudflare 预览 / 发布域名，isPreviewUrl）。
 *
 * 主应用 CSP 的 frame-src 是 https:（Chrome 对 <object> 嵌入的 HTML 同样执行 frame-src，实测过）；具体放哪些主机由这里的
 * 名单决定。HTML 资产的自我导航防线不靠主应用的 frame-src：AssetFrame 把资产放在自带 frame-src 'none' 的外壳里
 * （tests/artifact-sandbox.test.ts 在真实 Chrome 里守着）。预览内容在别的域名上，与本站不同源。
 * 用 <object> 而不是 iframe：设计规范规则 5 把 iframe 留给 AssetFrame 一处。
 */
import { t } from "@/lib/i18n";

const E2B_HOST = /^[a-z0-9-]+\.e2b\.(app|dev)$/i;
/** 平台的可信预览 / 发布主机（App 加载 bootstrap 后 setPreviewHosts）；本域与其子域都放行 */
let extraHosts: string[] = [];
export function setPreviewHosts(hosts: string[]) {
  extraHosts = hosts.map((h) => h.toLowerCase()).filter(Boolean);
}

/** 从 bootstrap 设置取可信主机：服务端按平台内置的 Cloudflare 配置算好（桥接 Worker 主机、预览域名、发布域名）。 */
export function previewHostsFrom(settings: { cloudflare?: { hosts?: string[] } }): string[] {
  return [...new Set((settings.cloudflare?.hosts ?? []).map((h) => h.toLowerCase()).filter(Boolean))];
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
  if (!isPreviewUrl(url)) return <p className="m-0 p-6 text-ui text-err-fg">{t("「{url}」不是可信的预览地址，不在页面里嵌入。", { url })}</p>;
  // 链接嵌在句子中间：整句一个键，按 {link} 切开，各语言的语序都能放对
  const [before, after = ""] = t("预览没有加载出来：服务可能已停止（执行环境空闲后会被回收），或拒绝了预览域名的访问。可以{link}查看具体原因，或让 Agent 重新启动服务后再预览。").split("{link}");
  return (
    <object data={url} type="text/html" aria-label={t("预览：{title}", { title })} className="size-full bg-surface">
      <p className="m-0 p-6 text-ui text-ink-2">
        {before}
        <a href={url} target="_blank" rel="noopener noreferrer">
          {t("在新窗口打开")}
        </a>
        {after}
      </p>
    </object>
  );
}
