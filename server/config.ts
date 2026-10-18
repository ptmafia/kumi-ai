// 启动配置校验（生产部署见 docs/DEPLOY.md）：在连接数据库之前跑，配错就带着清楚的中文原因退出，
// 而不是悄悄用默认值跑起来、等到运行中才暴露（比如数字写成 "15s" 原来会被 Number() 变成 NaN 后回落默认）。
import { mailConfigErrors } from "./mail";
import { stripeConfigErrors } from "./billing/stripe-config";

type Env = Record<string, string | undefined>;

/** 服务默认端口（没设 PORT 时）：本机地址兜底（OAuth 回调、外部 MCP 界面沙箱代理的父窗口源）也用它 */
export const DEFAULT_PORT = 3008;

/** 只接受正整数 / 非负整数的配置（毫秒、字节、个数） */
const POSITIVE = [
  "PORT", "HEARTBEAT_MS", "INSTANCE_STALE_MS", "APPROVAL_POLL_MS", "COMMAND_POLL_MS", "COMMAND_WAIT_MS", "SSE_HEARTBEAT_MS",
  "SHUTDOWN_GRACE_MS", "SESSION_LEASE_MS", "SESSION_IDLE_MS", "SESSION_MAX_OPEN", "SESSION_PROGRESS_MS", "MAX_CONCURRENT_RUNS", "MAX_RUNS_PER_WORKSPACE", "MAX_QUEUED_PER_WORKSPACE", "RUN_QUEUE_POLL_MS",
  "SANDBOX_RESPONSE_MAX_BYTES", "APP_TOOL_TIMEOUT_MS", "APP_INVOKE_PER_MINUTE", "AGENT_DRAFT_PER_MINUTE", "AGENT_DRAFT_PER_DAY", "AGENT_DRAFT_BUDGET_MS", "AGENT_DRAFT_RETRY_BASE_MS",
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
  if (env.COOKIE_SECURE === "false" && production && https) warnings.push("生产环境关闭了 COOKIE_SECURE，会话 Cookie 会经明文 http 发送");

  return {
    errors,
    warnings,
    production,
    host: has("HOST") ? String(env.HOST) : production ? "0.0.0.0" : "127.0.0.1",
    cookieSecure: env.COOKIE_SECURE === "true" || (env.COOKIE_SECURE !== "false" && production && https),
  };
}
