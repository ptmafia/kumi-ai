/**
 * 预览 / 已发布应用的嵌入窗口：执行环境里运行的应用（平台托管执行服务的预览域名）与平台托管发布的应用。
 * 只嵌入可信主机（服务端下发的 settings.platformHosts：预览域名、执行服务主机、发布域名，isPreviewUrl）。
 *
 * 主应用 CSP 的 frame-src 是 https:（Chrome 对 <object> 嵌入的 HTML 同样执行 frame-src，实测过）；具体放哪些主机由这里的
 * 名单决定。HTML 资产的自我导航防线不靠主应用的 frame-src：AssetFrame 把资产放在自带 frame-src 'none' 的外壳里
 * （tests/artifact-sandbox.test.ts 在真实 Chrome 里守着）。预览内容在别的域名上，与本站不同源。
 * 用 <object> 而不是 iframe：设计规范规则 5 把 iframe 留给 AssetFrame 一处。
 */
import { t } from "@/lib/i18n";

/** 平台的可信预览 / 发布主机（App 加载 bootstrap 后 setPreviewHosts）；本域与其子域都放行 */
let extraHosts: string[] = [];
export function setPreviewHosts(hosts: string[]) {
  extraHosts = hosts.map((h) => h.toLowerCase()).filter(Boolean);
}

/** 从 bootstrap 设置取可信主机：服务端按平台的执行服务与发布配置算好（执行服务主机、预览域名、发布域名）。 */
export function previewHostsFrom(settings: { platformHosts?: string[] }): string[] {
  return [...new Set((settings.platformHosts ?? []).map((h) => h.toLowerCase()).filter(Boolean))];
}

/** 本机地址：本地执行器（sandbox/local-executor）的预览就在本机端口上，http 也算安全上下文 */
const isLoopback = (h: string) => h === "127.0.0.1" || h === "localhost";
/**
 * 本机预览嵌入时用的主机名：主应用 CSP 的 frame-src 只放 https 与 http://*.localhost:*（不放 127.0.0.1，否则资产预览的
 * 自我导航防线会被打穿，tests/artifact-sandbox.test.ts），Chrome 把 *.localhost 解析到本机，所以嵌入前换成这个名字。
 */
export const LOOPBACK_PREVIEW_HOST = "preview.localhost";

/** 嵌入用的地址：本地执行器的 http://127.0.0.1:<端口>/… 换成 http://preview.localhost:<端口>/…；其余原样 */
export function previewEmbedUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" || !isLoopback(u.hostname.toLowerCase())) return url;
    u.hostname = LOOPBACK_PREVIEW_HOST;
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * 可信的预览 / 发布地址：主机在平台名单里，而且是 https；本地执行器（名单里是本机）的预览是 http://127.0.0.1:<端口>，
 * 只有本机地址允许 http（嵌入时的别名 preview.localhost 按 127.0.0.1 算）。
 */
export function isPreviewUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    let h = u.hostname.toLowerCase();
    if (h === LOOPBACK_PREVIEW_HOST) h = "127.0.0.1";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback(h))) return false;
    return extraHosts.some((x) => h === x || h.endsWith("." + x));
  } catch {
    return false;
  }
}

export function PreviewFrame({ url, title }: { url: string; title: string }) {
  if (!isPreviewUrl(url)) return <p className="m-0 p-6 text-ui text-err-fg">{t("「{url}」不是可信的预览地址，不在页面里嵌入。", { url })}</p>;
  // 链接嵌在句子中间：整句一个键，按 {link} 切开，各语言的语序都能放对
  const [before, after = ""] = t("预览没有加载出来：服务可能已停止（执行环境空闲后会被回收），或拒绝了预览域名的访问。可以{link}查看具体原因，或让 Agent 重新启动服务后再预览。").split("{link}");
  return (
    <object data={previewEmbedUrl(url)} type="text/html" aria-label={t("预览：{title}", { title })} className="size-full bg-surface">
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
