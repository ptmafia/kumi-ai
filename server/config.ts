// 启动配置校验（生产部署见 docs/DEPLOY.md）：在连接数据库之前跑，配错就带着清楚的中文原因退出，
// 而不是悄悄用默认值跑起来、等到运行中才暴露（比如数字写成 "15s" 原来会被 Number() 变成 NaN 后回落默认）。
import { mailConfigErrors } from "./mail";
import { stripeConfigErrors } from "./billing/stripe-config";
import { blobConfigErrors } from "./blobs/s3";
import { multiNodeConfigErrors } from "./cluster/roles";

type Env = Record<string, string | undefined>;

/** 服务默认端口（没设 PORT 时）：本机地址兜底（OAuth 回调、外部 MCP 界面沙箱代理的父窗口源）也用它 */
export const DEFAULT_PORT = 3008;

/** 只接受正整数 / 非负整数的配置（毫秒、字节、个数） */
const POSITIVE = [
  "PORT", "HEARTBEAT_MS", "INSTANCE_STALE_MS", "APPROVAL_POLL_MS", "COMMAND_POLL_MS", "COMMAND_WAIT_MS", "SSE_HEARTBEAT_MS",
  "SHUTDOWN_GRACE_MS", "SESSION_LEASE_MS", "SESSION_IDLE_MS", "SESSION_MAX_OPEN", "SESSION_PROGRESS_MS", "MAX_CONCURRENT_RUNS", "MAX_RUNS_PER_WORKSPACE", "MAX_QUEUED_PER_WORKSPACE", "RUN_QUEUE_POLL_MS",
  "SANDBOX_RESPONSE_MAX_BYTES", "APP_TOOL_TIMEOUT_MS", "APP_INVOKE_PER_MINUTE",
  "APP_DATA_MAX_BYTES", "ASSET_FILE_MAX_BYTES", "KEEP_ALIVE_TIMEOUT_MS", "DB_POOL_MAX", "DB_CONNECT_TIMEOUT_MS", "DB_STATEMENT_TIMEOUT_MS",
  "DB_LOCK_WARN_MS", "RETENTION_DAYS", "LLM_IDLE_TIMEOUT_MS", "RUN_WATCHDOG_GRACE_MS", "LLM_CONNECT_TIMEOUT_MS",
  "DNS_LOOKUP_TIMEOUT_MS", "SANDBOX_EXEC_DEFAULT_TIMEOUT_MS", "MCP_CONNECT_DEADLINE_MS", "MCP_IDLE_TIMEOUT_MS", "PUBLISH_LOCK_WAIT_MS", "SANDBOX_EXEC_MAX_TIMEOUT_MS",
  "ZIP_MAX_ENTRIES", "ZIP_MAX_ENTRY_BYTES", "ZIP_MAX_EXPANDED_BYTES", "TABLE_MAX_EXPANDED_BYTES", "TABLE_PARSE_TIMEOUT_MS",
];
const NON_NEGATIVE = ["PRESTOP_DELAY_MS", "DRAIN_TIMEOUT_MS", "TRUST_PROXY"];
const ENUMS: Record<string, string[]> = {
  LOG_FORMAT: ["json", "pretty"],
  LOG_LEVEL: ["debug", "info", "warn", "error"],
  NODE_ENV: ["production", "development", "test"],
  MIGRATE_ON_START: ["true", "false"],
};

export type ConfigReport = { errors: string[]; warnings: string[]; production: boolean; host: string; cookieSecure: boolean };

/** 本机 / 回环 / 内网地址（本地云、本地执行器等只在开发机上的服务） */
function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)
  );
}

/**
 * 上线必须用 Cloudflare 账号（docs/DEPLOY.md「不能在生产设置」）：生产环境里执行服务、应用发布不能指向本机或本地模拟
 * （npm run dev:local-cloud 的 sandbox-runtime 执行器、workerd 本地边缘与模拟的 Cloudflare API）。
 */
function localCloudErrors(env: Env): string[] {
  const errors: string[] = [];
  const val = (k: string) => String(env[k] ?? "").trim();
  const remote = (k: string, what: string) => {
    const v = val(k);
    if (!v) return;
    let u: URL | undefined;
    try {
      u = new URL(v.replaceAll("{name}", "app"));
    } catch {
      /* 下面按不合法处理 */
    }
    if (!u || u.protocol !== "https:" || isLocalHost(u.hostname))
      errors.push(`${k} 在生产环境必须是 Cloudflare 上的 https 地址（${what}），不能指向本机或本地模拟（现在是 "${v}"）`);
  };
  if (env.KUMI_LOCAL_CLOUD === "1") errors.push("KUMI_LOCAL_CLOUD=1 表示接的是本地云（npm run dev:local-cloud），生产环境不能设置：上线必须使用 Cloudflare 账号");
  if (val("CF_API_BASE")) errors.push("CF_API_BASE 只给测试与本地云用（把 Cloudflare API 换成本地模拟），生产环境不能设置：应用发布必须走 Cloudflare 官方 API");
  remote("CF_SANDBOX_URL", "部署在你 Cloudflare 账号里的桥接 Worker");
  remote("CF_PUBLISH_URL_TEMPLATE", "分发 Worker 的发布地址");
  if (env.LOCAL_EXECUTOR_UNSAFE === "1") errors.push("LOCAL_EXECUTOR_UNSAFE 是本地执行器的无隔离开关，生产环境不能设置");
  // 客户自定义域名（docs/superpowers/specs/2026-11-22-domains.md §4.1、§4.3）：CNAME 目标是给客户 DNS 用的主机名，不能是本机；
  // 假 DNS 文件只给本地云与测试用，生产必须查公共解析器
  const cname = val("CF_SAAS_CNAME_TARGET");
  if (cname && isLocalHost(cname.replace(/\.+$/, ""))) errors.push(`CF_SAAS_CNAME_TARGET 在生产环境必须是 Cloudflare for SaaS 区里的主机名（给客户 CNAME 用），不能指向本机或本地模拟（现在是 "${cname}"）`);
  if (val("KUMI_FAKE_DNS_FILE")) errors.push("KUMI_FAKE_DNS_FILE 只给本地云与测试用（假的 DNS 记录），生产环境不能设置：域名检测必须查公共 DNS");
  return errors;
}

/**
 * 客户自定义域名（server/engine/cloudflare-platform.ts platformDomainsConfig）：三项全配才开，缺一项域名功能整体不显示。
 * 生产环境只配了一部分（或配齐了但 CNAME 目标不是主机名、应用发布没配齐）多半是漏写，悄悄关掉域名功能会让已接入的客户域名全部失联，拒绝启动。
 */
export function domainsConfigErrors(env: Env): string[] {
  const filled = (k: string) => String(env[k] ?? "").trim() !== "";
  const errors: string[] = [];
  // 边缘 KV：落地页的应用发布地址（alias:<slug>）与客户域名路径表都在里面；配了应用发布却没配它，落地页会悄悄退回 Kumi 托管
  const pub = ["CF_ACCOUNT_ID", "CF_API_TOKEN", "CF_PUBLISH_NAMESPACE", "CF_PUBLISH_URL_TEMPLATE"];
  const pubMissing = pub.filter((k) => !filled(k));
  if (!pubMissing.length && !filled("CF_EDGE_KV_NAMESPACE_ID"))
    errors.push("配了应用发布但没配 CF_EDGE_KV_NAMESPACE_ID（边缘 KV：落地页的应用发布地址与客户域名路径表；scripts/cloudflare-publish-setup.mjs 会打印这一行）");
  const keys = ["CF_SAAS_ZONE_ID", "CF_SAAS_CNAME_TARGET"] as const;
  const set = keys.filter((k) => filled(k));
  if (!set.length) return errors;
  if (set.length < keys.length)
    return [...errors, `客户自定义域名的两项配置要么全配、要么全不配：现在配了 ${set.join("、")}，缺 ${keys.filter((k) => !set.includes(k)).join("、")}（scripts/cloudflare-publish-setup.mjs --saas-zone 会打印这两行）`];
  const cname = String(env.CF_SAAS_CNAME_TARGET).trim().toLowerCase().replace(/\.+$/, "");
  // i18n-ignore：结构 · 同 platformDomainsConfig 的 CNAME 目标校验
  if (!/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(cname)) errors.push(`CF_SAAS_CNAME_TARGET 要是主机名（不带协议、端口、路径），现在是 "${env.CF_SAAS_CNAME_TARGET}"`);
  if (pubMissing.length) errors.push(`开了客户自定义域名（CF_SAAS_*）但应用发布没配齐：缺 ${pubMissing.join("、")}（客户域名上的页面就是应用发布的脚本）`);
  return errors;
}

/**
 * A/B 测试的接口代际（计划 2026-11-22-ptengine-native Task 19、检查点 CP-15；server/abtests/prereq.ts engageVersionFor）：
 * - PTENGINE_V5_PUBLISH_SIDS：与 Ptengine 5.0 发布名单同步的档案编号（逗号分隔，默认空）。名单内档案走 5.0（assemble_experience），
 *   名单外的 Kumi 绝不调 5.0 发布（Ptengine 的门控只在前端，后端 publishEngageV4 不校验，不能绕过灰度）；
 * - PTENGINE_ABTEST_V4：名单外的档案走 4.0 createEngageV4（INLINE、isABTest: true），默认开；Ptengine 答复「4.0 不可以」时改成 off，
 *   这时名单外的档案在前提检查里得到「这个档案还不能发布 A/B 测试」。
 */
export const ptengineV5PublishSids = (env: Env = process.env): Set<string> =>
  new Set(
    String(env.PTENGINE_V5_PUBLISH_SIDS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
// i18n-ignore：结构 · 开关的写法（与其他 PTENGINE_* 开关同一套 on / off，与语言无关）；没命中的在 abtestConfigErrors 里拒绝启动
const SWITCH_ON = /^(on|true|1|yes)$/i;
// i18n-ignore：结构 · 关的写法（同上）；没命中又不是开的写法时在 abtestConfigErrors 里拒绝启动
const SWITCH_OFF = /^(off|false|0|no)$/i;
export const ptengineAbtestV4 = (env: Env = process.env): boolean => {
  const v = String(env.PTENGINE_ABTEST_V4 ?? "").trim();
  return v === "" || SWITCH_ON.test(v);
};
/** 站内触达走 5.0（CP-18 / CP-19；默认关：v1 一律 4.0，server/onsite/prereq.ts onsiteEngageVersionFor） */
export const ptengineOnsiteV5 = (env: Env = process.env): boolean => SWITCH_ON.test(String(env.PTENGINE_ONSITE_V5 ?? "").trim());
/** 配错就拒绝启动：档案编号只能是字母数字（与导入时的校验一致），开关只能是 on / off 一类写法——写错会悄悄把 A/B 测试导到别的代际 */
export function abtestConfigErrors(env: Env): string[] {
  const errors: string[] = [];
  // i18n-ignore：结构 · Ptengine 档案编号的写法（与 server/integrations/ptengine/client.ts 导入时同一规则）
  const bad = [...ptengineV5PublishSids(env)].filter((s) => !/^[a-z0-9]{1,32}$/i.test(s));
  if (bad.length) errors.push(`PTENGINE_V5_PUBLISH_SIDS 里只能写 Ptengine 档案编号（字母数字，逗号分隔）：${bad.slice(0, 5).join("、")} 不对`);
  const v4 = String(env.PTENGINE_ABTEST_V4 ?? "").trim();
  if (v4 && !SWITCH_ON.test(v4) && !SWITCH_OFF.test(v4)) errors.push(`PTENGINE_ABTEST_V4 只能是 on / off（现在是 "${v4}"）`);
  const onsite = String(env.PTENGINE_ONSITE_V5 ?? "").trim();
  if (onsite && !SWITCH_ON.test(onsite) && !SWITCH_OFF.test(onsite)) errors.push(`PTENGINE_ONSITE_V5 只能是 on / off（现在是 "${onsite}"）`);
  return errors;
}

export function validateConfig(env: Env = process.env): ConfigReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (k: string) => env[k] !== undefined && String(env[k]).trim() !== "";
  for (const k of POSITIVE)
    if (has(k) && !/^\d+$/.test(String(env[k]).trim()) || (has(k) && Number(env[k]) <= 0)) errors.push(`${k} 要是正整数（现在是 "${env[k]}"）`);
  for (const k of NON_NEGATIVE) if (has(k) && !/^\d+$/.test(String(env[k]).trim())) errors.push(`${k} 要是非负整数（现在是 "${env[k]}"）`);
  for (const [k, allowed] of Object.entries(ENUMS))
    if (has(k) && !allowed.includes(String(env[k]).trim())) errors.push(`${k} 只能是 ${allowed.join(" / ")}（现在是 "${env[k]}"）`);

  const production = env.NODE_ENV === "production";
  const publicUrl = String(env.KUMI_PUBLIC_URL ?? "").trim();
  const https = /^https:\/\/[^\s/]+/i.test(publicUrl);
  const multiInstance = has("DATABASE_URL");

  if (production) {
    if (!publicUrl) errors.push("生产环境必须设置 KUMI_PUBLIC_URL（用户访问 Kumi 的 https 地址，OAuth 回调、应用工具回调、Cookie 都依赖它）");
    else if (!https) errors.push(`KUMI_PUBLIC_URL 在生产环境必须是 https 地址（现在是 "${publicUrl}"）`);
    if (!has("KUMI_ENCRYPTION_KEY"))
      warnings.push("生产环境建议用 KUMI_ENCRYPTION_KEY 注入主密钥（放在密钥管理服务里）：现在用的是 DATA_DIR 里的密钥文件，卷丢了所有已存密钥都解不开");
    if (!has("SETUP_TOKEN")) warnings.push("没有设置 SETUP_TOKEN：空库无法完成首次初始化（已经初始化过的可以忽略）");
    if (has("KUMI_PUBLIC_TUNNEL")) errors.push("KUMI_PUBLIC_TUNNEL 是本地开发用的临时隧道，生产环境不能设置");
    if (has("APP_TOOL_URL_TEMPLATE"))
      errors.push("APP_TOOL_URL_TEMPLATE 只给本地开发 / 走查用（把应用工具调用改发到本机地址），生产环境不能设置：应用工具调用必须发往应用的发布地址");
    errors.push(...localCloudErrors(env));
    errors.push(...domainsConfigErrors(env));
    if (!multiInstance)
      warnings.push("当前不是多实例形态（需要 DATABASE_URL 指向 PostgreSQL + 每个实例设 INSTANCE_ID）：只能单实例运行，发布时在途运行挂起、新进程起来后接着跑，但新进程起来之前服务不可用，无法零停机");
  }
  if (multiInstance && !has("INSTANCE_ID")) {
    const msg = "多实例部署（DATABASE_URL）必须给每个实例设置稳定的 INSTANCE_ID：缺省值存在共享的 DATA_DIR 里，所有实例会共用一个 id，启动时互相把对方的运行当成自己的遗留来中断";
    if (production) errors.push(msg);
    else warnings.push(msg);
  }
  errors.push(...mailConfigErrors(env));
  // Stripe（计费 B5）：live 密钥只在生产且 BILLING_LIVE=1 时接受；真实模式必须配 webhook 签名密钥
  errors.push(...stripeConfigErrors(env));
  // 对象存储（server/blobs/store.ts）：BLOB_STORE 只能是 fs / s3，选 s3 时端点、桶、密钥要齐
  errors.push(...blobConfigErrors(env));
  // 多节点 / 按角色部署（server/cluster/roles.ts）：不共享磁盘，对象存储、主密钥、实例号都要来自环境，否则拒绝启动
  errors.push(...multiNodeConfigErrors(env));
  // A/B 测试的接口代际（PTENGINE_V5_PUBLISH_SIDS / PTENGINE_ABTEST_V4）
  errors.push(...abtestConfigErrors(env));
  if (env.COOKIE_SECURE === "false" && production && https) warnings.push("生产环境关闭了 COOKIE_SECURE，会话 Cookie 会经明文 http 发送");

  return {
    errors,
    warnings,
    production,
    host: has("HOST") ? String(env.HOST) : production ? "0.0.0.0" : "127.0.0.1",
    cookieSecure: env.COOKIE_SECURE === "true" || (env.COOKIE_SECURE !== "false" && production && https),
  };
}
