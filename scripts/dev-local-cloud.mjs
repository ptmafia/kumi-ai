#!/usr/bin/env node
/**
 * 本地云：没有 Cloudflare 账号也能完整调试执行服务与应用发布（**仅限开发机**，docs/SANDBOX.md、docs/APPS.md「本地开发」）。
 *
 *   npm run dev:local-cloud              起本地云，并带着下面的环境变量启动 npm run dev（Ctrl+C 一起停）
 *   npm run dev:local-cloud -- --no-dev  只起本地云，打印要写进 .env 的几行（自己另开 npm run dev）
 *
 * 起三样东西：
 *   1. 执行服务：sandbox/local-executor，每条命令经 Anthropic sandbox-runtime 隔离（127.0.0.1:4318）；
 *   2. 模拟的 Cloudflare API：Kumi 发布应用时调的四个 Workers for Platforms 端点（127.0.0.1:8787），脚本落在 DATA_DIR/local-cloud/scripts；
 *      另有客户自定义域名用的自定义主机名与边缘 KV（落在 DATA_DIR/local-cloud/hostnames.json、kv.json）；
 *   3. 本地边缘：workerd 里跑真实的分发 Worker、outbound Worker 与上传的应用（http://<应用>.apps.localhost:8788/），
 *      分发 Worker 的 EDGE_KV 绑定读上面的 KV，客户域名用 *.localhost（例 http://lp.brand.localhost:8788/spring/）。
 * 域名检测用的 DNS 是 DATA_DIR/local-cloud/dns.json（KUMI_FAKE_DNS_FILE，主机 → { txt, cname, a, aaaa, servfail }，改完立即生效）；
 * 主机名状态默认建后 5 秒生效，LOCAL_CLOUD_HOSTNAME_MODE=pending|failed|taken|caa|active 或主机名前缀 fail- / taken- / caa- 走失败分支。
 * 应用工具回调 Kumi 走本机（KUMI_PUBLIC_URL=http://127.0.0.1:<Kumi 端口>），不需要 cloudflared 隧道。
 * NODE_ENV=production 时拒绝启动；Kumi 在生产环境也拒绝这些本机地址（server/config.ts）——上线必须用 Cloudflare 账号。
 *
 * 端口：LOCAL_CLOUD_EXECUTOR_PORT / LOCAL_CLOUD_API_PORT / LOCAL_CLOUD_EDGE_PORT（发布地址里带着边缘端口，换端口后已发布的应用要重新发布）。
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { parseEnv } from "node:util";
import { createLocalExecutor } from "../sandbox/local-executor/server.mjs";
import { ensureIsolation, unsafeAllowed, UNSAFE_WARNING } from "../sandbox/local-executor/isolation.mjs";
import { startFakeCloudflare } from "../sandbox/local-cloud/cf-api.mjs";
import { startLocalEdge } from "../sandbox/local-cloud/edge.mjs";

const noDev = process.argv.includes("--no-dev");
const fileEnv = existsSync(".env") && process.env.KUMI_SKIP_DOTENV !== "1" ? parseEnv(readFileSync(".env", "utf8")) : {};
const get = (k) => process.env[k] ?? fileEnv[k];
// 本地执行器与本地云自己的配置（LOCAL_SANDBOX_ALLOWED_DOMAINS、LOCAL_CLOUD_*_PORT 等）也可以写在 .env 里
for (const [k, v] of Object.entries(fileEnv)) if (k.startsWith("LOCAL_") && process.env[k] === undefined) process.env[k] = v;

if (get("NODE_ENV") === "production") {
  console.error("本地云只给开发机用，NODE_ENV=production 时拒绝启动：上线必须使用 Cloudflare 账号（docs/DEPLOY.md）。");
  process.exit(1);
}

const dataDir = resolve(get("DATA_DIR") || "./data");
const stateDir = join(dataDir, "local-cloud");
mkdirSync(stateDir, { recursive: true });
// 令牌与验签密钥落盘复用：--no-dev 时写进 .env 的值重启后仍然有效
const stateFile = join(stateDir, "state.json");
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
for (const k of ["executorToken", "apiToken", "dispatchSecret"]) state[k] ??= randomBytes(24).toString("hex");
writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });

const num = (k, d) => Number(process.env[k] || d);
const executorPort = num("LOCAL_CLOUD_EXECUTOR_PORT", 4318);
const apiPort = num("LOCAL_CLOUD_API_PORT", 8787);
const edgePort = num("LOCAL_CLOUD_EDGE_PORT", 8788);
const kumiPort = Number(get("PORT") || 3008);
const ACCOUNT = "local";
const NAMESPACE = "kumi-apps-local";
const SAAS_ZONE = "local-saas";
const EDGE_KV_TITLE = "kumi-edge-local";
// 给客户的 CNAME 记录值：在 .localhost 下，Kumi 据此允许客户域名也用 *.localhost（server/engine/cloudflare-platform.ts）
const CNAME_TARGET = "domains.apps.localhost";
const dnsFile = join(stateDir, "dns.json");
if (!existsSync(dnsFile)) writeFileSync(dnsFile, "{}\n");

// 1. 执行服务（先确认隔离可用：不可用就带着安装提示退出）
const unsafe = unsafeAllowed();
if (unsafe) console.warn(`\n  ${UNSAFE_WARNING}\n`);
else {
  try {
    for (const w of (await ensureIsolation()).warnings) console.warn(`sandbox-runtime：${w}`);
  } catch (e) {
    console.error(`\n本地云没有启动：${e?.message || e}\n`);
    process.exit(1);
  }
}
const executor = createLocalExecutor({
  rootDir: join(dataDir, "sandbox-local"),
  authToken: state.executorToken,
  isolation: unsafe ? "none" : "sandbox-runtime",
});
await new Promise((r, j) => executor.once("error", j).listen(executorPort, "127.0.0.1", r));

// 2 + 3. 模拟的 Cloudflare API 与本地边缘
const scriptsDir = join(stateDir, "scripts");
let edge;
const cf = await startFakeCloudflare({
  token: state.apiToken,
  accountId: ACCOUNT,
  namespace: NAMESPACE,
  dir: scriptsDir,
  port: apiPort,
  onChange: (s) => edge?.scriptChanged(s),
  zoneId: SAAS_ZONE,
  kvNamespace: EDGE_KV_TITLE,
  stateDir,
});
edge = await startLocalEdge({
  scripts: cf.scripts,
  scriptsDir,
  secret: state.dispatchSecret,
  port: edgePort,
  readKv: (key) => cf.kvGet(key),
  log: (m) => console.warn(m),
});

const privateHosts = [
  ...new Set([
    ...String(get("PRIVATE_INTEGRATION_HOSTS") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    "127.0.0.1",
  ]),
].join(",");
const env = {
  KUMI_LOCAL_CLOUD: "1",
  CF_SANDBOX_URL: `http://127.0.0.1:${executorPort}/`,
  CF_SANDBOX_TOKEN: state.executorToken,
  CF_SANDBOX_PREVIEW_DOMAIN: "",
  CF_ACCOUNT_ID: ACCOUNT,
  CF_API_TOKEN: state.apiToken,
  CF_API_BASE: cf.base,
  CF_PUBLISH_NAMESPACE: NAMESPACE,
  CF_PUBLISH_URL_TEMPLATE: edge.template,
  CF_DISPATCH_SECRET: state.dispatchSecret,
  CF_SAAS_ZONE_ID: SAAS_ZONE,
  CF_SAAS_CNAME_TARGET: CNAME_TARGET,
  CF_EDGE_KV_NAMESPACE_ID: EDGE_KV_TITLE,
  KUMI_FAKE_DNS_FILE: dnsFile,
  KUMI_PUBLIC_URL: `http://127.0.0.1:${kumiPort}`,
  KUMI_PUBLIC_TUNNEL: "",
  APP_TOOL_URL_TEMPLATE: "",
  ALLOW_PRIVATE_INTEGRATIONS: "true",
  PRIVATE_INTEGRATION_HOSTS: privateHosts,
};

console.log(`
  Kumi 本地云（仅限开发机；上线必须使用 Cloudflare 账号）
  执行服务  http://127.0.0.1:${executorPort}/  ${unsafe ? "无隔离（LOCAL_EXECUTOR_UNSAFE=1）" : "sandbox-runtime 隔离"}
  发布 API  ${cf.base}
  应用地址  ${edge.template}   （workerd：分发 Worker + outbound 白名单 + 静态资源）
  客户域名  用 *.localhost（例 lp.brand.localhost），CNAME 目标 ${CNAME_TARGET}；浏览器打开 http://lp.brand.localhost:${edgePort}/
  假 DNS    ${dnsFile}   （主机 → { "txt": [...], "cname": "...", "a": [...], "aaaa": [...], "servfail": true }）
  数据      ${stateDir}
`);

let child;
let stopping = false;
// npm 不一定把信号转给它起的 node：按进程组一起停。挂在 exit 上（同步执行）：Miniflare 收到 Ctrl+C 时会自己 process.exit
const stopChild = () => {
  if (!child || child.exitCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
};
process.on("exit", stopChild);
const stop = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  stopChild();
  await Promise.allSettled([edge.close(), cf.close(), new Promise((r) => executor.close(() => r()))]);
  process.exit(code);
};
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

if (noDev) {
  console.log("  把下面几行写进 .env（或导出到 npm run dev 的环境），再启动 Kumi：\n");
  for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`);
  console.log("\n  按 Ctrl+C 停止本地云\n");
} else {
  // 注入的变量优先于 .env（server/dotenv.ts 不覆盖已有的环境变量）
  child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "dev"], {
    stdio: "inherit",
    env: { ...process.env, ...env },
    detached: process.platform !== "win32",
  });
  child.on("exit", (code) => void stop(code ?? 0));
}
