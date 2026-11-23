import { createServer } from "node:http";
import { loadDotenv } from "./dotenv";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
// 环境变量必须在导入数据库等模块之前加载。
loadDotenv();
const { validateConfig } = await import("./config");
const { log, maskConsoleErrors, guardStdio, isBrokenPipeError } = await import("./log");
// 日志管道断开（日志采集 / 父进程挂掉）时写 stdout / stderr 的 EPIPE 静默丢弃，不变成未捕获异常（稳定性审查 I5）
guardStdio();
// 直接 console.warn / error 的报错也过密钥脱敏与个人信息打码（安全复审 Q）
maskConsoleErrors();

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
// 缺什么自己提（流 g）：补上之后的运行结束钩子（核对补上了没有）启动时就登记，不等第一次用到
await import("./suggestions/fill.ts");
const { serveStatic } = await import("./http-static");
const { requestLocale } = await import("./locale");
const { translate } = await import("../shared/i18n/index.ts");
const { handleHealth, configureHealth, appVersion } = await import("./health");
const { handleMetrics, countHttp } = await import("./metrics");
const lifecycle = await import("./lifecycle");
const { dataDir } = await import("./store");
const { initDb, closeDb } = await import("./db/data-source.ts");
const { finishHarnessRuns, suspendHarnessRuns } = await import("./engine/concurrency");
const { closeAllSandboxes } = await import("./engine/sandbox");
const { allEventsFlushed } = await import("./runtime");
const { runHooksSettled } = await import("./engine/run-hooks");
const { startPublicTunnel } = await import("./engine/public-tunnel");

// 不再有 DATA_DIR 进程锁：会话由所有权租约 + fencing 保护（server/engine/durable/ownership.ts），同一会话同一时刻只有持租约的实例能写，
// 多个进程共用一个库（单机多进程或多实例）都安全。
// 信号处理尽早注册：启动中（迁移等待、数据库重试、启动收尾）收到 SIGTERM 直接退出——没有在途运行需要排空；
// 进程作为 PID 1 时，没注册处理函数的 SIGTERM 会被忽略，编排系统只能等到宽限期结束再 SIGKILL（终审 I3）
const onSignal = (sig: string) => {
  if (lifecycle.phase() === "starting") {
    log.info(`启动中收到 ${sig}，直接退出`);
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
// Kumi 作为 MCP 服务端（docs/superpowers/specs/2026-10-16-kumi-mcp-server-design.md）：授权服务与 /mcp 不经 handleApi（那里有 Cookie 鉴权、CSRF、API Key 逻辑）
const { handleOAuthServer } = await import("./oauth-server/http.ts");
const { handleMcp, isMcpPath } = await import("./mcp-server/http.ts");
const { handlePublicModules, isPublicModulePath } = await import("./modules/public-router.ts");
// 按角色部署（server/cluster/roles.ts，KUMI_ROLES）：public = 匿名公开端（/f/*、/s/*、/api/public/*），web = 其余界面与接口；缺省 all 都挂
const { hasRole, nodeRoles } = await import("./cluster/roles.ts");
const serveWeb = hasRole("web");
const servePublic = hasRole("public");
const worker = hasRole("worker");
/** 这个节点不挂这条路由（负载均衡按路径分流配错了）：404，不交给别的处理 */
function notOnThisNode(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): void {
  res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify({ error: translate(requestLocale(req), "找不到这个页面"), code: "not_on_this_node" }));
}
const server = createServer((req, res) => {
  void (async () => {
    // 外部 MCP 界面的沙箱代理（Host 是 <h>.<MCP_APPS_SANDBOX_DOMAIN>）：只有一个静态页，不带 Cookie，要能被 Kumi 嵌入
    if (serveWeb && handleSandboxProxy(req, res)) return;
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
    // 角色分流：公开端路径只在有 public 角色的节点上处理，其余只在有 web 角色的节点上处理（缺省 all 两边都有，与原来一致）
    const isPublic = isPublicModulePath(new URL(req.url || "/", "http://localhost").pathname);
    if (isPublic ? !servePublic : !serveWeb) return notOnThisNode(req, res);
    if (isPublic && !serveWeb) {
      // 只有 public 角色：/api/public/* 照样带版本头、记请求日志与指标（与经 handleApi 时一样）
      if (req.url?.startsWith("/api/")) trackApi(req, res, reqId);
      if (await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost"))) return;
      return notOnThisNode(req, res);
    }
    if (await handleOAuthServer(req, res)) return;
    if (isMcpPath(req.url)) {
      await handleMcp(req, res);
      return;
    }
    // 同意页（外部 AI 客户端连接 Kumi）与「在 Kumi 里确认」页：不许任何站点嵌入（防点击劫持代点「允许」）；页面本身是 SPA
    if (/^\/(oauth\/consent|confirm\/[A-Za-z0-9_-]+)\/?(\?|$)/.test(req.url ?? "")) {
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
      if (vite) return void vite.middlewares(req, res);
      serveStatic(req, res, clientDir!);
      return;
    }
    if (req.url?.startsWith("/api/")) {
      trackApi(req, res, reqId);
      await handleApi(req, res);
      return;
    }
    // 官方模块的公开页面（表单填写页 /f/…）：匿名、自带 CSP 与 noindex，不经前端（server/modules/public-router.ts）
    if (await handlePublicModules(req, res, new URL(req.url || "/", "http://localhost"))) return;
    if (vite) return void vite.middlewares(req, res);
    res.setHeader("Content-Security-Policy", PAGE_CSP);
    serveStatic(req, res, clientDir!);
  })().catch((e) => {
    log.error("请求处理异常", { url: req.url, err: e });
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ error: translate(requestLocale(req), "服务出错了，请稍后重试") }));
    else res.destroy();
  });
});
/** /api/* 的版本头、请求日志与 HTTP 指标 */
function trackApi(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, reqId: string): void {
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
}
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

const port = num("PORT", (await import("./config")).DEFAULT_PORT);
const host = config.host;
// 本地开发：KUMI_PUBLIC_TUNNEL=cloudflared 且没配 KUMI_PUBLIC_URL 时，开 cloudflared 临时隧道给应用工具回调用
let tunnel: { url: string; stop: () => void } | undefined;
server.on("error", (e) => {
  log.error("HTTP 服务启动失败", { err: e });
  process.exit(1);
});
await new Promise<void>((resolve) => server.listen(port, host, resolve));
// 本地开发的 https 入口（可选）：编辑器包只收 https 的字体地址，本地要试上传字体时配 KUMI_DEV_HTTPS_PORT + KUMI_DEV_TLS_CERT / KUMI_DEV_TLS_KEY
// （mkcert 生成，见 docs/DEPLOY.md「本地 https」）。同一个处理函数，只多一个监听；生产由反向代理终结 TLS，不用它。
const devHttpsPort = num("KUMI_DEV_HTTPS_PORT", 0);
if (devHttpsPort && process.env.KUMI_DEV_TLS_CERT && process.env.KUMI_DEV_TLS_KEY) {
  const { createServer: createHttps } = await import("node:https");
  const { readFileSync } = await import("node:fs");
  let cert: Buffer, key: Buffer;
  try {
    cert = readFileSync(process.env.KUMI_DEV_TLS_CERT);
    key = readFileSync(process.env.KUMI_DEV_TLS_KEY);
  } catch (e) {
    log.error("本地 https 入口的证书读不到：检查 KUMI_DEV_TLS_CERT / KUMI_DEV_TLS_KEY 的路径（mkcert 生成，见 docs/DEPLOY.md「本地 https」）", { err: e });
    process.exit(1);
  }
  const tls = createHttps({ cert, key });
  tls.on("request", (req, res) => server.emit("request", req, res));
  tls.on("upgrade", (req, socket, head) => server.emit("upgrade", req, socket, head));
  // 与 http 监听一样：端口被占等启动失败直接退出（不挂着等）
  await new Promise<void>((resolve) => {
    tls.once("error", (e) => {
      log.error("本地 https 入口启动失败（KUMI_DEV_HTTPS_PORT 被占用？）", { err: e });
      process.exit(1);
    });
    tls.listen(devHttpsPort, host, resolve);
  });
  tls.on("error", (e) => log.error("本地 https 入口出错", { err: e }));
  log.info("本地 https 入口已开", { url: `https://${host === "0.0.0.0" ? "localhost" : host}:${devHttpsPort}` });
}

// ---------- 初始化：数据库（带退避重试，数据库晚于本服务就绪时不至于崩溃重启）、启动收尾、心跳 ----------
for (let attempt = 1; ; attempt++) {
  try {
    await initDb();
    break;
  } catch (e) {
    if (attempt >= 10) {
      log.error("数据库初始化失败，放弃启动", { err: e });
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
  process.exit(1);
}
// 老会话迁入 durable 存储（迁移计划 §5.3 恢复批 V5，server/engine/durable/migrate-sessions.ts）：把还只有旧格式正文
// （JSONL / db:// 旧提交日志 / messages 表）的会话迁成 durable 条目（幂等，迁过的跳过；旧数据原样保留）。服务就绪后在后台逐个迁、
// 不等它（性能报告 2026-10-13 §3.5，见下面 markReady 之后）；从这里起还没轮到的会话被访问（启动接管、读详情、发消息）时由读写路径按需先迁
(await import("./engine/durable/migrate-sessions.ts")).markLegacyMigrationPending();
// 跨节点的缓存失效通道（server/cluster/invalidate.ts）：pg 上开一条 LISTEN 长连接，别的节点的「某键失效」到这里清本节点的缓存；sqlite 什么都不做
await (await import("./cluster/invalidate.ts")).startInvalidationListener();
// 启动接管（恢复批 V1）：上次退出时还在跑的本实例运行（以及心跳过期的失联实例的运行）先拿到会话所有权，
// 再 resume 接着跑——等审批的确认卡继续有效。接不上的（发起人已不是成员、Key 吊销、会话已删等）→ interrupted、清 activeRun。
// 见 server/engine/recovery.ts。
// 只有 worker 节点跑 Agent：没有 worker 角色的节点没有自己的运行，也不接管别人的
const { settleInterruptedRunsAtStartup } = await import("./engine/recovery");
const settled = worker ? await settleInterruptedRunsAtStartup() : { resumed: 0, interrupted: 0, observing: 0, observed: Promise.resolve({ resumed: 0, interrupted: 0 }) };
// 实例心跳：本实例在途运行的心跳（多实例部署下别的实例据此判断谁死了）
const { startInstanceHeartbeat } = await import("./engine/instance");
startInstanceHeartbeat();
if (settled.resumed) log.info(`启动接管：${settled.resumed} 个运行已接着进行`);
if (settled.interrupted) log.info(`启动接管：${settled.interrupted} 个运行接不上，已标为中断`);
// 本实例号名下心跳还新鲜的运行（稳定性审查 I4）：在后台观察一个心跳周期，确认上一代进程已退出再接管；不阻塞就绪
if (settled.observing) {
  log.info(`启动接管：${settled.observing} 个运行的心跳还新鲜，观察一个心跳周期确认上一代进程已退出后再接管`);
  void settled.observed.then((o) => {
    if (o.resumed) log.info(`启动接管：${o.resumed} 个运行已接着进行（观察期满）`);
    if (o.interrupted) log.info(`启动接管：${o.interrupted} 个运行接不上，已标为中断（观察期满）`);
  });
}
// 价目表（计费 B2，server/billing/meter.ts）：把 Kumi 模型目录的单价同步进 model_prices（价格变了插新行、带生效时间）。失败只记日志：计量照常，成本按库里已有的价算
await (await import("./billing/meter")).syncModelPrices().catch((e) => log.error("价目表同步失败", { err: e }));
// Kumi 模型（计费 B1，server/billing/kumi-provider.ts）：平台配了托管模型时，给还没有「Kumi 模型」连接的工作空间补建（幂等；一个都没配时什么都不做）
await (await import("./billing/kumi-provider")).ensureKumiConnections().catch((e) => log.error("补建 Kumi 模型连接失败", { err: e }));
// 主助手 Kumi（单一主助手设计 §3.7，server/engine/kumi-migrate.ts）：每个工作空间补建 Kumi 系统 Agent，示例 Agent 的会话改归 Kumi 后删掉（幂等）。
// 排在 Kumi 模型连接之后：新建的 Kumi 直接用上默认模型
await (await import("./engine/kumi-migrate")).ensureKumiAgents().catch((e) => log.error("迁到单一主助手失败", { err: e }));
// 工具并进技能（一致性审查附录 A-10）：还没归到技能下的自定义工具归进「自定义工具」技能（幂等）
await (await import("./engine/tools-to-skills")).migrateToolsIntoSkills().catch((e) => log.error("工具并进技能失败", { err: e }));
// 内置技能不落库（server/engine/builtin-skills-cleanup.ts）：删掉旧版装进工作空间、没被人动过的内置技能副本（幂等）
await (await import("./engine/builtin-skills-cleanup")).cleanupInstalledBuiltinSkills().catch((e) => log.error("清理内置技能旧副本失败", { err: e }));
// 以下后台循环只在 worker 节点上跑（缺省 all 就是）：
// 数据保留期清理（server/engine/retention.ts）：过期运行的事件 / 追踪等明细、过期令牌
if (worker) (await import("./engine/retention")).startRetention();
// 搭建模式空闲 24 小时自动退出（server/engine/build-modes.ts）
if (worker) (await import("./engine/build-modes")).startBuildIdleSweep();
// Agent 评估的队列运行器（排空时停下：不再认领新的评估，进行中的照常收尾）
const stopEvalRunner = worker ? (await import("./evals/service")).startEvalRunner() : () => {};
// 定时任务（server/engine/scheduler.ts）：本体的自动规则检查、每日任务、汇总邮件；多实例安全（条件更新认领 + 心跳），排空时停止认领
await import("./ontology/jobs.ts");
// 按时间的自动化（server/automations/service.ts）：登记定时任务种类 automation、运行结束钩子、成员离开钩子
await import("./automations/service.ts");
// 首页「今天」（server/today/service.ts）：登记定时任务种类 home_today（每天全量 + 整点增量）、成员离开钩子
await import("./today/service.ts");
// 表单推送到 Shopify（server/forms/shopify.ts）：登记定时任务种类 form_shopify（到期的推送、失败退避重试）
await (await import("./forms/shopify.ts")).registerShopifyJob();
// 计费的每小时检查（server/billing/tick.ts，B5）：登记成通用定时任务的一种（不另起定时器），确保平台级任务在
(await import("./billing/tick")).startBillingTick();
// 试用与风控（B10）：登记 billingTick 的 trial / velocity / reconcile 步骤、试用中付费、拒付与绑卡的处理（server/billing/trial.ts、risk.ts）
await import("./billing/trial");
await import("./billing/risk");
// 落地页写进本体（server/landing-pages/ontology.ts）：可恢复的定时任务种类 lp_daily（每日数据）、lp_onto_rewrite（域名换档案 / 档案改名后重写落地页对象）
await (await import("./landing-pages/ontology.ts")).registerDailySyncJob();
await (await import("./landing-pages/ontology.ts")).registerRewriteJob();
// 落地页 SEO 的 AI 后台任务（server/landing-pages/seo-ai.ts）：AI 写、AI 体检、一键优化，种类 lp_seo_ai
await (await import("./landing-pages/seo-ai.ts")).registerSeoAiJob();
// 设计规范的解析（server/design-spec/service.ts）：官网 / 品牌手册解析的后台任务，种类 design_spec_parse
await (await import("./design-spec/service.ts")).registerDesignSpecParseJob();
// 企划的一次性 AI 能力（server/plans/oneshot.ts）：文案批次、补用途、单卡修改、查证来源、改写、模拟用户的后台任务，种类 plan_ai
await (await import("./plans/oneshot.ts")).registerPlanAiJob();
// 出图（server/images/generate.ts）：快捷编辑出图、选图器「生成」、AI 生成分享图的后台任务，种类 image_gen
await (await import("./images/generate.ts")).registerImageGenJob();
// 代码标签改了以后边缘站点的重新部署（server/landing-pages/code.ts）：每次最多 200 页、结果留在任务行里，种类 lp_code_redeploy
await (await import("./landing-pages/code.ts")).registerCodeRedeployJob();
// 删除域名「全部下线」后落地页边缘脚本的墓碑（server/landing-pages/publish.ts），种类 lp_script_down，键 = 页面 id
await (await import("./landing-pages/publish.ts")).registerScriptDownJob();
// 落地页应用发布地址的映射随工作空间应用发布开关增删（lp_alias_sweep，server/landing-pages/edge.ts）
await (await import("./landing-pages/edge.ts")).registerAliasSweepJob();
// 落地页的 Ptengine 区块配置（server/landing-pages/blocks.ts）：发布后按「页面 + 版本」幂等地算 / 写，种类 lp_block_config
await (await import("./landing-pages/blocks.ts")).registerBlockConfigJob();
// 导入网页（server/landing-pages/import.ts）：解包、取样式与图片、转成 v4 初稿的后台任务，种类 lp_import（任务行的 payload 就是导入的状态，24 小时后删）
await (await import("./landing-pages/import.ts")).registerImportJob();
// Ptengine 档案连接凭证的续期（ptengine_renew，设计 2026-11-19 §15.2：服务端定时做，剩余有效期过半就续，多节点只一个节点写）
await (await import("./integrations/ptengine/profiles.ts")).registerRenewJob();
await (await import("./integrations/ptengine/init.ts")).registerInitJob();
// 发布 A/B 测试（server/abtests/publish.ts）：并集重新部署 → 改动清单 → 建草稿 → 回读 → 绑目标 → 发布，逐步可恢复，种类 lp_abtest_publish，键 = 测试 id
await (await import("./abtests/publish.ts")).registerAbTestPublishJob();
// A/B 测试收尾（server/abtests/promote.ts）：推全（写回 → 单版重新发布 → 过渡 → 等生效 → 停记录 → 结论）、保留原版并结束、撤回推全，逐步可恢复，种类 lp_abtest_promote，键 = 测试 id
await (await import("./abtests/promote.ts")).registerAbTestPromoteJob();
// 彻底删除 A/B 测试后删掉 Ptengine 里 Kumi 建的记录（server/abtests/remote-delete.ts）：可恢复、失败退避，种类 abtest_remote_delete，键 = 记录 id
await (await import("./abtests/remote-delete.ts")).registerRemoteDeleteJob();
// 站内触达（server/onsite/publish.ts、sync.ts、remote-delete.ts，计划 2026-11-22-ptengine-native Task 29）：发布 / 更新投放 / 停止的编排（onsite_publish，键 = 资产 id，逐步可恢复）、
// 投放中的同步（onsite_sync：排期到期 Ptengine 停止时 Kumi 跟上、「在 Ptengine 里被改过」）、彻底删除后删 Ptengine 里的记录（onsite_remote_delete，失败退避）
await (await import("./onsite/publish.ts")).registerOnsitePublishJob();
await (await import("./onsite/sync.ts")).registerOnsiteSyncJob();
// 站内触达的日成绩进本体与两条提醒（Task 31）、结论进背景信息检索（find_context 的一个来源）
await (await import("./onsite/ontology.ts")).registerOnsiteDailyJob();
await (await import("./onsite/learning.ts")).registerOnsiteLearningProvider();
await (await import("./onsite/remote-delete.ts")).registerOnsiteRemoteDeleteJob();
// A/B 测试结论回流（server/abtests/learning.ts）：结束的测试的结论作为背景信息的一个来源，find_context 按页面 / 商品 / 企划 / 区块检索
await (await import("./abtests/learning.ts")).registerAbLearningProvider();
// A/B 测试的日成绩与本体（server/abtests/ontology.ts）：按 Ptengine 的 A/B 报告写「A/B 测试」「测试版本」「测试日成绩」，可恢复，种类 abtest_daily，键 = 测试 id；
// 同时登记「A/B 测试判出胜者」提醒通知上的「打开测试」
await (await import("./abtests/ontology.ts")).registerAbTestDailyJob();
// 重计算任务（server/cluster/heavy.ts）：没有 worker 角色的节点把落地页编译、图片转换排成定时任务种类 heavy，由 worker 节点认领
await (await import("./cluster/heavy.ts")).registerHeavyJob();
// 客户自定义域名的后台任务（domain_check 检测、domain_sync 路径表重试、domain_reconcile 对账；server/domains/jobs.ts）
(await import("./domains/jobs.ts")).registerDomainJobs();
// 路径表对账（domain_reconcile，平台级每天一次；平台没配自定义域名时不建）
void (await import("./domains/routes.ts")).ensureReconcileJob().catch((e) => log.error("登记域名对账任务失败", { err: e }));
const { startScheduler, schedulerSettled } = await import("./engine/scheduler");
const stopScheduler = worker ? startScheduler() : () => {};
lifecycle.markReady();
// 运行排队（server/engine/run-queue.ts）：名额满时排进来的运行，有空位就按先后开始；重启前排着的接着开始（就绪后再泵，排空中不开始新的）
if (worker) (await import("./engine/run-queue")).startRunQueue();
// 老会话的后台迁移：服务就绪后再等一会儿（LEGACY_MIGRATION_DELAY_MS，缺省 1 秒）才开始，不和启动收尾、就绪探活抢事件循环；
// 这期间被访问的旧会话照样按需迁
{
  const { startLegacyMigration } = await import("./engine/durable/migrate-sessions.ts");
  const { envNonNegativeInt } = await import("./env-number.ts");
  if (worker) setTimeout(() => void startLegacyMigration(), envNonNegativeInt("LEGACY_MIGRATION_DELAY_MS", 1000)).unref();
}
log.info("Kumi 已就绪", { url: `http://${host}:${port}`, dataDir, version: appVersion(), production, roles: [...nodeRoles()].sort().join(",") });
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
 *   4. 第二阶段：剩下的不中止，挂起交接——关掉会话（Harness 落盘、释放所有权租约），运行落成 suspended，确认卡原样留着，
 *      下次启动 / 别的实例拿到租约后接着跑（恢复批 V1 / V2），最多等 SHUTDOWN_GRACE_MS；
 *   5. 通知打开着的事件流去别的实例续传；释放沙箱（限时）；刷完事件再关库；退出。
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
  if (!finished.finished) {
    const handed = await suspendHarnessRuns(SHUTDOWN_GRACE_MS);
    log.warn(
      handed.settled
        ? `停机：${handed.total} 个运行没能在排空期内跑完，已交接（下次启动或其他实例接着跑，确认卡继续有效）`
        : `停机：${handed.total} 个运行交接后未能在 ${SHUTDOWN_GRACE_MS}ms 内停下，强制退出——下次启动或其他实例会接着跑`,
    );
  }
  const streams = closeAllRunStreams();
  if (streams) log.info(`停机：通知 ${streams} 个事件流到其他实例续传`);
  await withTimeout(closeAllSandboxes(), 10_000, "释放沙箱");
  // 运行结束钩子（自动评估、补写评审结论等）关库前跑完
  await withTimeout(runHooksSettled(), 5_000, "运行结束钩子");
  // 在途的定时任务关库前跑完；超时就中止并把认领放回，别的实例马上接手
  await withTimeout(schedulerSettled(5_000), 10_000, "定时任务");
  // emit() 异步排队写入：关库前等队列里的事件落完，不然最后几条会丢
  // 关掉开着的会话（Harness 落盘、释放所有权租约，别的实例马上能接手）
  await withTimeout(import("./engine/durable/kumi-run.ts").then((m) => m.closeKumiHost()), 10_000, "关闭会话");
  await withTimeout(allEventsFlushed(), 5_000, "写完事件");
  await withTimeout(import("./cluster/invalidate.ts").then((m) => m.stopInvalidationListener()), 2_000, "关闭缓存失效通道");
  await withTimeout(closeDb(), 5_000, "关闭数据库");
  server.closeAllConnections();
  log.info("已停机");
  process.exit(exitCode);
}
// 未处理的 Promise 拒绝通常只影响一处调用：记下（带栈）继续服务，不因为一处疏漏中断所有用户的运行
process.on("unhandledRejection", (reason) => log.error("未处理的 Promise 拒绝", { err: reason }));
// 未捕获的同步异常说明进程状态可能已经不一致：记下后优雅停机（不等在途运行跑完，只做中止与落定），由编排系统重启
process.on("uncaughtException", (e) => {
  // 输出管道断了（没被 guardStdio 接住的流）：不是进程状态问题，也不能再写日志（写了又是一次 EPIPE，形成空转循环，I5）
  if (isBrokenPipeError(e)) return;
  log.error("未捕获的异常，进程将重启", { err: e });
  void stop("uncaughtException", 1, 0);
});
process.on("exit", () => {
  tunnel?.stop();
});
