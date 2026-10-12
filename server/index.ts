import { createServer } from "node:http";
import { loadDotenv } from "./dotenv";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
// 环境变量必须在导入数据库等模块之前加载。
loadDotenv();
const { validateConfig } = await import("./config");
const { log } = await import("./log");

// ---------- 配置校验：配错就带着原因退出（生产部署见 docs/DEPLOY.md） ----------
const config = validateConfig();
for (const w of config.warnings) log.warn(w);
if (config.errors.length) {
  for (const e of config.errors) log.error("配置错误：" + e);
  process.exit(1);
}
if (config.cookieSecure) process.env.COOKIE_SECURE = "true";
const production = config.production || process.argv.includes("--production");
const num = (k: string, dflt: number) => (process.env[k] ? Number(process.env[k]) : dflt);
/** 排空第一阶段：等在途运行自然跑完的上限。生产默认 10 分钟（与 terminationGracePeriodSeconds 对齐），开发默认 0（Ctrl+C 立即停） */
const DRAIN_TIMEOUT_MS = num("DRAIN_TIMEOUT_MS", production ? 600_000 : 0);
/** 排空第二阶段：中止剩余运行后等它们落定 */
const SHUTDOWN_GRACE_MS = num("SHUTDOWN_GRACE_MS", 5_000);
/** 收到 SIGTERM 后先保持服务这么久，让负载均衡看到 readyz 503 把本实例摘掉，再停止接收新连接 */
const PRESTOP_DELAY_MS = num("PRESTOP_DELAY_MS", production ? 5_000 : 0);

const { handleApi, closeAllRunStreams } = await import("./api");
const { serveStatic } = await import("./http-static");
const { requestLocale } = await import("./locale");
const { translate } = await import("../shared/i18n/index.ts");
const { handleHealth, configureHealth, appVersion } = await import("./health");
const { handleMetrics, countHttp } = await import("./metrics");
const lifecycle = await import("./lifecycle");
const { acquireProcessLock } = await import("./process-lock");
const { dataDir } = await import("./store");
const { initDb, closeDb } = await import("./db/data-source.ts");
const { finishHarnessRuns, drainHarnessRuns, suspendHarnessRuns, SERVER_RESTART_REASON } = await import("./engine/concurrency");
const { closeAllHarnesses } = await import("./engine/registry");
const { closeAllSandboxes } = await import("./engine/sandbox");
const { allEventsFlushed } = await import("./runtime");
const { runHooksSettled } = await import("./engine/run-hooks");
const { startPublicTunnel } = await import("./engine/public-tunnel");

// ---------- 进程锁：默认一个 DATA_DIR 一个进程；多实例按 INSTANCE_ID 分文件（server/process-lock.ts） ----------
const lockName = process.env.INSTANCE_ID ? `.server-lock-${process.env.INSTANCE_ID.replace(/[^A-Za-z0-9_-]/g, "_")}` : ".server-lock";
const lock = acquireProcessLock(join(dataDir, lockName));
// 信号处理尽早注册：启动中（迁移等待、数据库重试、启动收尾）收到 SIGTERM 直接退出——没有在途运行需要排空；
// 进程作为 PID 1 时，没注册处理函数的 SIGTERM 会被忽略，编排系统只能等到宽限期结束再 SIGKILL（终审 I3）
const onSignal = (sig: string) => {
  if (lifecycle.phase() === "starting") {
    log.info(`启动中收到 ${sig}，直接退出`);
    lock.release();
    process.exit(0);
  }
  void stop(sig);
};
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

// ---------- HTTP 服务：先开端口（启动探针能看到 starting），就绪前除健康检查外一律 503 ----------
// 生产的前端产物相对服务端 bundle（dist/server.js → dist/client）定位，不依赖工作目录。
const clientDir = production ? process.env.KUMI_CLIENT_DIR || fileURLToPath(new URL("./client/", import.meta.url)) : undefined;
configureHealth({ clientDir });
const vite = production ? null : await (await import("vite")).createServer({ server: { middlewareMode: true }, appType: "spa" });
const { handleSandboxProxy } = await import("./engine/ui/proxy");
const server = createServer((req, res) => {
  void (async () => {
    // 外部 MCP 界面的沙箱代理（Host 是 <h>.<MCP_APPS_SANDBOX_DOMAIN>）：只有一个静态页，不带 Cookie，要能被 Kumi 嵌入
    if (handleSandboxProxy(req, res)) return;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    // 安全头（安全审查 C5）：不允许别的站点嵌入 Kumi（防点击劫持审批按钮）；https 部署加 HSTS
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    if (config.cookieSecure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (handleHealth(req, res) || handleMetrics(req, res)) return;
    const reqId = String(req.headers["x-request-id"] || "").slice(0, 100) || randomUUID();
    (req as { reqId?: string }).reqId = reqId;
    res.setHeader("X-Request-Id", reqId);
    // 排空中：让客户端别复用这条连接，下一个请求经负载均衡去别的实例
    if (lifecycle.isDraining()) res.setHeader("Connection", "close");
    if (lifecycle.phase() === "starting") {
      res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Retry-After": "2" });
      res.end(JSON.stringify({ error: translate(requestLocale(req), "服务正在启动，请稍后重试") }));
      return;
    }
    if (req.url?.startsWith("/api/")) {
      res.setHeader("x-app-version", appVersion());
      const started = Date.now();
      res.once("finish", () => {
        // 分享链接、邀请的令牌就在路径里：日志里打码
        const path = (req.url?.split("?")[0] ?? "").replace(/\/(links|invites)\/[^/]+/, "/$1/***");
        const fields = { reqId, method: req.method, path, status: res.statusCode, ms: Date.now() - started };
        countHttp(req.method, res.statusCode, fields.ms);
        if (res.statusCode >= 500) log.warn("请求失败", fields);
        else if (req.method === "GET") log.debug("请求", fields);
        else log.info("请求", fields);
      });
      await handleApi(req, res);
      return;
    }
    if (vite) return void vite.middlewares(req, res);
    res.setHeader("Content-Security-Policy", PAGE_CSP);
    serveStatic(req, res, clientDir!);
  })().catch((e) => {
    log.error("请求处理异常", { url: req.url, err: e });
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: translate(requestLocale(req), "服务出错了，请稍后重试") }));
    else res.destroy();
  });
});
/**
 * 页面的内容安全策略头：只做防点击劫持（frame-ancestors，meta 里表达不了）。
 * 不在这里收紧 script-src 等：资产预览用 srcdoc / blob 文档，它们**继承**页面的 CSP，
 * 收紧会让 HTML 资产里的内联脚本全部失效（资产的隔离由 AssetFrame 自己的 sandbox + 内层 CSP 负责，
 * 页面本身的 frame-src / img-src 限制在 index.html 的 meta 里）。
 */
const PAGE_CSP = "frame-ancestors 'self'";
// 负载均衡的空闲连接超时通常 60s：Node 的 keepAlive 要比它长，否则会偶发 502（LB 复用了 Node 已关的连接）
server.keepAliveTimeout = num("KEEP_ALIVE_TIMEOUT_MS", 65_000);
server.headersTimeout = server.keepAliveTimeout + 1_000;

const port = num("PORT", 3008);
const host = config.host;
// 本地开发：KUMI_PUBLIC_TUNNEL=cloudflared 且没配 KUMI_PUBLIC_URL 时，开 cloudflared 临时隧道给应用工具回调用
let tunnel: { url: string; stop: () => void } | undefined;
server.on("error", (e) => {
  log.error("HTTP 服务启动失败", { err: e });
  lock.release();
  process.exit(1);
});
await new Promise<void>((resolve) => server.listen(port, host, resolve));

// ---------- 初始化：数据库（带退避重试，数据库晚于本服务就绪时不至于崩溃重启）、启动收尾、心跳 ----------
for (let attempt = 1; ; attempt++) {
  try {
    await initDb();
    break;
  } catch (e) {
    if (attempt >= 10) {
      log.error("数据库初始化失败，放弃启动", { err: e });
      lock.release();
      process.exit(1);
    }
    const wait = Math.min(30_000, 1000 * 2 ** (attempt - 1));
    log.warn(`数据库初始化失败，${Math.round(wait / 1000)} 秒后重试（第 ${attempt} 次）`, { err: e });
    await new Promise((r) => setTimeout(r, wait));
  }
}
// 主密钥核对：对不上就拒绝启动（server/key-check.ts）
try {
  await (await import("./key-check")).verifyEncryptionKey();
} catch (e) {
  log.error((e as Error).message);
  lock.release();
  process.exit(1);
}
// 老会话迁入 durable 存储（迁移计划 §5.3 恢复批 V5，server/engine/durable/migrate-sessions.ts）：durable 轨道下，把还只有旧格式正文
// （JSONL / db:// 旧提交日志 / messages 表）的会话一次性迁成 durable 条目（幂等，迁过的跳过；旧数据原样保留）。排在启动收尾之前
await (async () => {
  if (!(await import("./engine/durable/run-state.ts")).durableRuntime()) return;
  await (await import("./engine/durable/migrate-sessions.ts")).migrateLegacySessions().catch((e) => log.error("老会话迁移失败", { err: e }));
})();
// 启动接管（恢复批 V1）：durable 轨道下，上次退出时还在跑的本实例运行（以及心跳过期的失联实例的运行）先拿到会话所有权，
// 再 resume 接着跑——等审批的确认卡继续有效。接不上的（旧格式会话、发起人已不是成员等）与旧轨道一样：→ interrupted、清 activeRun；
// 动作 expired / unknown；在时间预算内把旧会话里的陈旧操作落定（不重跑工具、不联系模型）。见 server/engine/recovery.ts。
const { settleInterruptedRunsAtStartup } = await import("./engine/recovery");
const settled = await settleInterruptedRunsAtStartup();
// 实例心跳：本实例在途运行的心跳（多实例部署下别的实例据此判断谁死了）
const { startInstanceHeartbeat } = await import("./engine/instance");
startInstanceHeartbeat();
if (settled.resumed) log.info(`启动接管：${settled.resumed} 个运行已接着进行`);
if (settled.settled + settled.failed + settled.pending > 0)
  log.info(
    `启动收尾：${settled.settled} 个会话已落定` +
      (settled.failed ? `，${settled.failed} 个失败` : "") +
      (settled.pending ? `，${settled.pending} 个超出预算` : "") +
      (settled.failed || settled.pending ? "（将在下次发消息时再处理）" : ""),
  );
// 价目表（计费 B2，server/billing/meter.ts）：把 Kumi 模型目录的单价同步进 model_prices（价格变了插新行、带生效时间）。失败只记日志：计量照常，成本按库里已有的价算
await (await import("./billing/meter")).syncModelPrices().catch((e) => log.error("价目表同步失败", { err: e }));
// Kumi 模型（计费 B1，server/billing/kumi-provider.ts）：平台配了托管模型时，给还没有「Kumi 模型」连接的工作空间补建（幂等；一个都没配时什么都不做）
await (await import("./billing/kumi-provider")).ensureKumiConnections().catch((e) => log.error("补建 Kumi 模型连接失败", { err: e }));
// 主助手 Kumi（单一主助手设计 §3.7，server/engine/kumi-migrate.ts）：每个工作空间补建 Kumi 系统 Agent，示例 Agent 的会话改归 Kumi 后删掉（幂等）。
// 排在 Kumi 模型连接之后：新建的 Kumi 直接用上默认模型
await (await import("./engine/kumi-migrate")).ensureKumiAgents().catch((e) => log.error("迁到单一主助手失败", { err: e }));
// 数据保留期清理（server/engine/retention.ts）：过期运行的事件 / 追踪等明细、过期令牌
(await import("./engine/retention")).startRetention();
// Agent 评估的队列运行器（排空时停下：不再认领新的评估，进行中的照常收尾）
const stopEvalRunner = (await import("./evals/service")).startEvalRunner();
// 定时任务（server/engine/scheduler.ts）：本体的自动规则检查、每日任务、汇总邮件；多实例安全（条件更新认领 + 心跳），排空时停止认领
await import("./ontology/jobs.ts");
// 计费的每小时检查（server/billing/tick.ts，B5）：登记成通用定时任务的一种（不另起定时器），确保平台级任务在
(await import("./billing/tick")).startBillingTick();
// 试用与风控（B10）：登记 billingTick 的 trial / velocity / reconcile 步骤、试用中付费、拒付与绑卡的处理（server/billing/trial.ts、risk.ts）
await import("./billing/trial");
await import("./billing/risk");
const { startScheduler, schedulerSettled } = await import("./engine/scheduler");
const stopScheduler = startScheduler();
lifecycle.markReady();
log.info("Kumi 已就绪", { url: `http://${host}:${port}`, dataDir, version: appVersion(), production });
if (!production) console.log(`\n  Kumi\n  http://${host}:${port}\n  数据保存在 ${dataDir}\n  按 Ctrl+C 停止服务\n`);
if (process.env.KUMI_PUBLIC_TUNNEL === "cloudflared" && !process.env.KUMI_PUBLIC_URL) {
  // 临时隧道偶尔会被 Cloudflare 限流（429）：退避重试，恢复后自动连上，不用重启服务
  const openTunnel = (attempt: number) =>
    void startPublicTunnel(port).then(
      (t) => {
        tunnel = t;
        process.env.KUMI_PUBLIC_URL = t.url;
        console.log(`  公网地址（cloudflared 临时隧道，应用工具回调用）：${t.url}\n`);
      },
      (e) => {
        const wait = Math.min(15 * 60_000, 30_000 * 2 ** attempt);
        log.warn(`应用工具的公网地址不可用（${Math.round(wait / 1000)} 秒后重试）：${(e as Error).message.split("\n")[0]}`);
        if (!stopping) setTimeout(() => openTunnel(attempt + 1), wait).unref();
      },
    );
  openTunnel(0);
}

// ---------- 停机：两阶段排空（零停机发布，docs/DEPLOY.md） ----------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        log.warn(`停机：${what}超过 ${ms}ms，跳过`);
        resolve(undefined);
      }, ms);
    }),
  ])
    .catch((e) => {
      log.warn(`停机：${what}失败`, { err: e });
      return undefined;
    })
    .finally(() => clearTimeout(timer));
}
let stopping = false;
let forceNow: () => void = () => {};
const forced = new Promise<void>((r) => (forceNow = r));
/**
 * 优雅停机：
 *   1. 标记 draining：readyz 503，负载均衡摘除本实例；新运行回 503（换实例重试）；
 *   2. 等 PRESTOP_DELAY_MS 让摘除生效，然后停止接收新连接（已有连接上的请求照常，响应带 Connection: close）；
 *   3. 第一阶段：在途运行自然跑完，最多 DRAIN_TIMEOUT_MS（心跳照常，别的实例不会回收；审批可在任何实例做出）；
 *      只在等人确认 / 回答的运行不等，剩下的全在等人时立即进入第二阶段（finishHarnessRuns）；
 *   4. 第二阶段：剩下的以「服务升级」原因中止（落成 interrupted，前端可「继续」），最多等 SHUTDOWN_GRACE_MS；
 *      durable 轨道不中止：关掉会话（Harness 落盘、释放所有权），运行与确认卡原样留着，下次启动 / 别的实例接着跑（恢复批 V1 / V2）；
 *   5. 通知打开着的事件流去别的实例续传；关 harness / 释放沙箱（各自限时）；刷完事件再关库；退出。
 * 整体有硬截止：超过就直接退出，不让编排系统 SIGKILL 时留下更糟的状态。再收到一次信号 = 跳过第一阶段。
 */
async function stop(reason: string, exitCode = 0, drainMs = DRAIN_TIMEOUT_MS) {
  if (stopping) {
    log.warn("再次收到停机信号：跳过等待，立即中止在途运行");
    forceNow();
    return;
  }
  stopping = true;
  lifecycle.beginDrain();
  stopEvalRunner();
  stopScheduler();
  log.info(`开始停机（${reason}）`, { drainMs, graceMs: SHUTDOWN_GRACE_MS });
  setTimeout(() => {
    log.error("停机超过硬截止，强制退出");
    process.exit(exitCode || 1);
  }, PRESTOP_DELAY_MS + drainMs + SHUTDOWN_GRACE_MS + 30_000).unref();
  await Promise.race([sleep(PRESTOP_DELAY_MS), forced]);
  server.close();
  server.closeIdleConnections();
  tunnel?.stop();
  void vite?.close();
  const finished = await Promise.race([finishHarnessRuns(drainMs), forced.then(() => ({ total: -1, finished: false }))]);
  if (!finished.finished && (await import("./engine/durable/run-state.ts")).durableRuntime()) {
    const handed = await suspendHarnessRuns(SHUTDOWN_GRACE_MS);
    log.warn(
      handed.settled
        ? `停机：${handed.total} 个运行没能在排空期内跑完，已交接（下次启动或其他实例接着跑，确认卡继续有效）`
        : `停机：${handed.total} 个运行交接后未能在 ${SHUTDOWN_GRACE_MS}ms 内停下，强制退出——下次启动或其他实例会接着跑`,
    );
  } else if (!finished.finished) {
    const drained = await drainHarnessRuns(SHUTDOWN_GRACE_MS, SERVER_RESTART_REASON);
    log.warn(
      drained.settled
        ? `停机：${drained.total} 个运行没能在排空期内跑完，已中止并落定（用户可点「继续」）`
        : `停机：${drained.total} 个运行中止后未能在 ${SHUTDOWN_GRACE_MS}ms 内落定，强制退出——下次启动或其他实例会把它们标记为中断`,
    );
  }
  const streams = closeAllRunStreams();
  if (streams) log.info(`停机：通知 ${streams} 个事件流到其他实例续传`);
  await withTimeout(closeAllHarnesses(), 10_000, "关闭会话 harness");
  await withTimeout(closeAllSandboxes(), 10_000, "释放沙箱");
  // 运行结束钩子（自动评估、补写评审结论等）关库前跑完
  await withTimeout(runHooksSettled(), 5_000, "运行结束钩子");
  // 在途的定时任务关库前跑完；超时就中止并把认领放回，别的实例马上接手
  await withTimeout(schedulerSettled(5_000), 10_000, "定时任务");
  // emit() 异步排队写入：关库前等队列里的事件落完，不然最后几条会丢
  // durable 轨道：关掉开着的会话（Harness 落盘、释放所有权租约，别的实例马上能接手）
  await withTimeout(import("./engine/durable/kumi-run.ts").then((m) => m.closeKumiHost()), 10_000, "关闭会话");
  await withTimeout(allEventsFlushed(), 5_000, "写完事件");
  await withTimeout(closeDb(), 5_000, "关闭数据库");
  server.closeAllConnections();
  lock.release();
  log.info("已停机");
  process.exit(exitCode);
}
// 未处理的 Promise 拒绝通常只影响一处调用：记下（带栈）继续服务，不因为一处疏漏中断所有用户的运行
process.on("unhandledRejection", (reason) => log.error("未处理的 Promise 拒绝", { err: reason }));
// 未捕获的同步异常说明进程状态可能已经不一致：记下后优雅停机（不等在途运行跑完，只做中止与落定），由编排系统重启
process.on("uncaughtException", (e) => {
  log.error("未捕获的异常，进程将重启", { err: e });
  void stop("uncaughtException", 1, 0);
});
process.on("exit", () => {
  tunnel?.stop();
  lock.release();
});
