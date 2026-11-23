// 平台内置的 Cloudflare 能力：凭据只放在服务端 env（.env），工作空间不再自己填账号、令牌与地址，只有开关。
//
//   应用发布（Workers for Platforms）：CF_ACCOUNT_ID + CF_API_TOKEN + CF_PUBLISH_NAMESPACE + CF_PUBLISH_URL_TEMPLATE
//     namespace 与分发 Worker 由 scripts/cloudflare-publish-setup.mjs 一次性建好，它会打印这几行。
//   Cloudflare 沙箱：CF_SANDBOX_URL + CF_SANDBOX_TOKEN（sandbox/cloudflare-executor 桥接 Worker 的地址与 EXECUTOR_TOKEN），
//     可选 CF_SANDBOX_PREVIEW_DOMAIN（桥接 Worker 的 PREVIEW_HOSTNAME）。
//
// 每次调用时读 process.env（测试会改 env；改 .env 后重启生效）。
import type { PublishConfig } from "./cloudflare-publish";
import { registrableDomain } from "../domains/host.ts";
import { edgeFromTemplate, HTTPS_EDGE, type DomainEdge } from "../../shared/domains/path.ts";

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

/** 应用发布地址的主机：子域名形式 {name}.apps.example.com → apps.example.com；路径形式就是分发 Worker 的主机。模板不合法返回 "" */
function publishHostOf(pub: PublishConfig): string {
  try {
    const host = new URL(pub.urlTemplate.replaceAll("{name}", "placeholder")).hostname.toLowerCase();
    return host.startsWith("placeholder.") ? host.slice("placeholder.".length) : host;
  } catch {
    return "";
  }
}

/**
 * 边缘 KV（CF_EDGE_KV_NAMESPACE_ID，分发 Worker 绑成 EDGE_KV；scripts/cloudflare-publish-setup.mjs 按标题 kumi-edge 找或建并打印）：
 *   alias:<slug>    应用发布地址 lp-<slug> → 落地页脚本（第 1 期整改 A1：脚本名按页面 id 稳定，改 slug 只改这条）
 *   script:<脚本>   落地页发到客户域名后，应用发布地址 301 到的客户地址规范根
 *   host:<主机>     客户域名的路径表（server/domains/routes.ts）
 * 落地页发到应用发布地址要它（没有 alias 映射访客打不开）：应用发布配齐 + 这一项 → 落地页才走边缘，否则 Kumi 托管
 * （生产环境配了应用发布却没配它会拒绝启动，server/config.ts）。
 */
export type EdgeKv = { kvNamespaceId: string; publish: PublishConfig; /** 分发 Worker 的脚本名（CF_DISPATCH_WORKER，缺省 kumi-dispatch）：对账检查它绑着 EDGE_KV */ dispatchWorker: string };
export function platformEdgeKv(): EdgeKv | undefined {
  const publish = platformPublishConfig();
  const kvNamespaceId = env("CF_EDGE_KV_NAMESPACE_ID");
  return publish && kvNamespaceId ? { kvNamespaceId, publish, dispatchWorker: env("CF_DISPATCH_WORKER") || "kumi-dispatch" } : undefined;
}

/**
 * 客户自定义域名（设计 docs/superpowers/specs/2026-11-22-domains.md §3.1、§4.1）：客户 CNAME → SaaS 区 → 分发 Worker → KV 路径表 → lp-<slug>。
 *   CF_SAAS_ZONE_ID（开了 Cloudflare for SaaS 的区）+ CF_SAAS_CNAME_TARGET（给客户的 CNAME 记录值，主机名），
 *   再加边缘 KV（platformEdgeKv：应用发布 + CF_EDGE_KV_NAMESPACE_ID；页面就是按页面 id 的 lpp-… 脚本）。缺一项返回 undefined：域名功能整体不显示
 *   （生产环境两项只配一项、或配了却没有边缘 KV 会拒绝启动，server/config.ts）。
 *   不新增密钥，沿用 CF_API_TOKEN。CF_DISPATCH_WORKER（可选，缺省 kumi-dispatch）是分发 Worker 的脚本名：每天对账时读它的绑定，确认 EDGE_KV 绑着这个 KV。
 * reservedHosts：Kumi 自己的域名——Kumi 地址及其主域、应用发布域、SaaS 区、沙箱桥接与预览域、外部 MCP 界面的沙箱域（platformTrustedHosts 同一份）——
 *   它们与子域不能当客户域名添加；
 * allowLocalhost：非生产环境、且 CNAME 目标本身在 .localhost 下（本地云）时客户域名也用 *.localhost（生产环境 server/config.ts 另外拒绝本机的 CNAME 目标）。
 * edge：客户域名对外的协议与端口——生产恒为 https；本地云由本地边缘出页面，跟应用发布地址模板（http + 边缘端口），页面地址、canonical、表单允许来源都按它写。
 */
export type PlatformDomains = { zoneId: string; cnameTarget: string; kvNamespaceId: string; dispatchWorker: string; publish: PublishConfig; reservedHosts: string[]; allowLocalhost: boolean; edge: DomainEdge };

export function platformDomainsConfig(): PlatformDomains | undefined {
  const zoneId = env("CF_SAAS_ZONE_ID");
  const cnameTarget = env("CF_SAAS_CNAME_TARGET").toLowerCase().replace(/\.+$/, "");
  const kv = platformEdgeKv();
  // i18n-ignore：结构 · CNAME 目标只收主机名（不带协议、端口、路径）
  if (!zoneId || !kv || !/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cnameTarget)) return undefined;
  const reserved = new Set<string>([cnameTarget, ...platformTrustedHosts()]);
  // SaaS 区（§4.1 建议直接用应用发布那个独立域名）：CNAME 目标所在的主域
  reserved.add(registrableDomain(cnameTarget));
  const mcpSandbox = env("MCP_APPS_SANDBOX_DOMAIN").toLowerCase().replace(/\.+$/, "");
  if (mcpSandbox) reserved.add(mcpSandbox);
  try {
    const pub = env("KUMI_PUBLIC_URL");
    if (pub) {
      const host = new URL(pub).hostname.toLowerCase();
      reserved.add(host);
      reserved.add(registrableDomain(host));
    }
  } catch {
    /* 地址不合法就不加（生产环境 server/config.ts 已拦） */
  }
  reserved.delete("");
  const allowLocalhost = process.env.NODE_ENV !== "production" && cnameTarget.endsWith(".localhost");
  const { kvNamespaceId, publish, dispatchWorker } = kv;
  return { zoneId, cnameTarget, kvNamespaceId, dispatchWorker, publish, reservedHosts: [...reserved], allowLocalhost, edge: allowLocalhost ? edgeFromTemplate(publish.urlTemplate) : HTTPS_EDGE };
}

/** 客户域名对外的协议与端口（没配自定义域名时 https，地址只用于展示与校验） */
export const domainEdge = (): DomainEdge => platformDomainsConfig()?.edge ?? HTTPS_EDGE;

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
  const pubHost = pub ? publishHostOf(pub) : "";
  if (pubHost) out.add(pubHost);
  return [...out];
}
