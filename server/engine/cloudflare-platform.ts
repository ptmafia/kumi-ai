// 平台内置的 Cloudflare 能力：凭据只放在服务端 env（.env），工作空间不再自己填账号、令牌与地址，只有开关。
//
//   应用发布（Workers for Platforms）：CF_ACCOUNT_ID + CF_API_TOKEN + CF_PUBLISH_NAMESPACE + CF_PUBLISH_URL_TEMPLATE
//     namespace 与分发 Worker 由 scripts/cloudflare-publish-setup.mjs 一次性建好，它会打印这几行。
//   Cloudflare 沙箱：CF_SANDBOX_URL + CF_SANDBOX_TOKEN（sandbox/cloudflare-executor 桥接 Worker 的地址与 EXECUTOR_TOKEN），
//     可选 CF_SANDBOX_PREVIEW_DOMAIN（桥接 Worker 的 PREVIEW_HOSTNAME）。
//
// 每次调用时读 process.env（测试会改 env；改 .env 后重启生效）。
import type { PublishConfig } from "./cloudflare-publish";

const env = (k: string) => String(process.env[k] ?? "").trim();

/** 平台的应用发布配置；没配齐返回 undefined。 */
export function platformPublishConfig(): PublishConfig | undefined {
  const accountId = env("CF_ACCOUNT_ID"), apiToken = env("CF_API_TOKEN"), namespace = env("CF_PUBLISH_NAMESPACE"), urlTemplate = env("CF_PUBLISH_URL_TEMPLATE");
  // 只认 https；本机地址（127.0.0.1 / localhost / *.localhost，本地云的 http://{name}.apps.localhost:<端口>/）允许 http，给本地联调与测试用。
  // 生产环境指向本机会拒绝启动（server/config.ts）
  const okScheme = /^https:\/\/\S+$/.test(urlTemplate) || /^http:\/\/(127\.0\.0\.1|(?:[a-z0-9{}-]+\.)*localhost)(:\d+)?\//i.test(urlTemplate);
  // 要以 / 结尾：工具调用按相对路径拼 __kumi/tools/<name>，缺尾斜杠会丢掉脚本名那一段
  if (!accountId || !apiToken || !namespace || !okScheme || !urlTemplate.includes("{name}") || !urlTemplate.endsWith("/")) return undefined;
  return { accountId, namespace, apiToken, urlTemplate };
}

export type PlatformSandbox = { url: string; token: string; previewDomain?: string };

/** 平台的 Cloudflare 沙箱（桥接 Worker）；没配齐返回 undefined。 */
export function platformCloudflareSandbox(): PlatformSandbox | undefined {
  const url = env("CF_SANDBOX_URL"), token = env("CF_SANDBOX_TOKEN"), previewDomain = env("CF_SANDBOX_PREVIEW_DOMAIN").toLowerCase();
  if (!/^https?:\/\/\S+$/i.test(url) || !token) return undefined;
  return { url, token, ...(previewDomain ? { previewDomain } : {}) };
}

/**
 * 预览窗口可以嵌入的平台主机（不含任何凭据，随 bootstrap 下发给前端）：桥接 Worker 主机（路径形式预览）与预览域名、
 * 发布地址的主机（子域名形式 {name}.apps.example.com 放行 apps.example.com 的子域，前端按「本域与子域」匹配）。
 */
export function platformTrustedHosts(): string[] {
  const out = new Set<string>();
  const sbx = platformCloudflareSandbox();
  if (sbx) {
    if (sbx.previewDomain) out.add(sbx.previewDomain);
    try {
      out.add(new URL(sbx.url).hostname.toLowerCase());
    } catch {
      /* 地址不合法就不加 */
    }
  }
  const pub = platformPublishConfig();
  if (pub) {
    try {
      const host = new URL(pub.urlTemplate.replaceAll("{name}", "placeholder")).hostname.toLowerCase();
      out.add(host.startsWith("placeholder.") ? host.slice("placeholder.".length) : host);
    } catch {
      /* 模板不合法就不加 */
    }
  }
  return [...out];
}
