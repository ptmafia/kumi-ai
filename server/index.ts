import { startPublicTunnel } from "./studio/public-tunnel";
import { createServer } from "node:http";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  createReadStream,
  statSync,
} from "node:fs";
import { resolve, join, extname } from "node:path";
import { fileURLToPath } from "node:url";
// Environment must be loaded before importing the database.
if (existsSync(".env")) process.loadEnvFile(".env");
const { handleApi } = await import("./api");
const { dataDir } = await import("./store");
const { initDb, closeDb } = await import("./db/data-source.ts");
const { drainHarnessRuns } = await import("./studio/concurrency");
const { closeAllHarnesses } = await import("./studio/registry");
const { closeAllE2bSandboxes } = await import("./studio/sandbox");
const { allEventsFlushed } = await import("./runtime");

/** 停机时给在途的 harness 运行多少时间落定。见下面 stop() 里的说明。
 * 可以用环境变量覆盖，主要是给「工具普遍很慢、希望多等一会」的部署留个口子。 */
const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS) || 5_000;
// 进程锁：默认一个 DATA_DIR 只允许一个进程（sqlite 单连接的前提）。多实例部署（INSTANCE_ID 显式指定、
// DATABASE_URL 指向 pg/mysql、SESSION_STORE=db）共享 DATA_DIR 只为技能文件与加密主密钥，锁按实例分文件。
const lockName = process.env.INSTANCE_ID ? `.server-lock-${process.env.INSTANCE_ID.replace(/[^A-Za-z0-9_-]/g, "_")}` : ".server-lock";
const lock = join(dataDir, lockName);
if (existsSync(lock)) {
  const old = Number(readFileSync(lock, "utf8"));
  let alive = false;
  try {
    process.kill(old, 0);
    alive = true;
  } catch {}
  if (alive) throw new Error("已有服务正在使用此数据目录，请先停止它");
  unlinkSync(lock);
}
writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
await initDb();
// 启动收尾（限制 A）：查出上次退出时还在跑的运行，运行 → interrupted、清 activeRun；
// 已批准/执行中的动作 → unknown，等审批的动作 → expired（未执行）；并在 server.listen 之前用 lane.abort()
// 把这些会话 JSONL 里的陈旧操作落定——不重跑工具、不联系模型。整体有时间预算
// （STARTUP_SETTLE_BUDGET_MS，默认 10 秒），逐会话 try/catch；没处理完的会话留着
// sessions.needsResume，下次发消息时懒收尾。见 server/studio/recovery.ts。
const { settleInterruptedRunsAtStartup } = await import("./studio/recovery");
// 查询/标记这一步失败说明数据库本身有问题，与原先纯 SQL 清理失败时一样让启动失败；
// 单个会话的落定失败在函数内部吞掉，不影响启动。
const settled = await settleInterruptedRunsAtStartup();
// Phase 10 实例标识：本实例在途运行的心跳（多实例部署下启动收尾据此判断谁死了）
const { startInstanceHeartbeat } = await import("./studio/instance");
startInstanceHeartbeat();
if (settled.settled + settled.failed + settled.pending > 0)
  console.log(
    `启动收尾：${settled.settled} 个会话已落定` +
      (settled.failed ? `，${settled.failed} 个失败` : "") +
      (settled.pending ? `，${settled.pending} 个超出预算` : "") +
      (settled.failed || settled.pending ? "（将在下次发消息时再处理）" : ""),
  );
const production = process.argv.includes("--production");
const vite = production
  ? null
  : await (
      await import("vite")
    ).createServer({ server: { middlewareMode: true }, appType: "spa" });
const server = createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  if (req.url?.startsWith("/api/")) {
    await handleApi(req, res);
    return;
  }
  if (vite) {
    vite.middlewares(req, res);
    return;
  }
  let path: string;
  try {
    path = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch {
    res.writeHead(400);
    res.end();
    return;
  }
  const root = resolve("dist/client");
  let file = resolve(root, "." + path);
  if (!file.startsWith(root + "/") && file !== root) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile())
    file = join(root, "index.html");
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".json": "application/json",
  };
  res.setHeader(
    "Content-Type",
    types[extname(file)] || "application/octet-stream",
  );
  res.setHeader(
    "Cache-Control",
    path.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  );
  createReadStream(file).pipe(res);
});
const port = Number(process.env.PORT || 3008),
  host = process.env.HOST || "127.0.0.1";
// 本地开发：STUDIO_PUBLIC_TUNNEL=cloudflared 且没配 STUDIO_PUBLIC_URL 时，开 cloudflared 临时隧道给应用工具回调用
let tunnel: { url: string; stop: () => void } | undefined;
server.listen(port, host, () => {
  console.log(
    `\n  π Pi Studio\n  http://${host}:${port}\n  数据保存在 ${dataDir}\n  按 Ctrl+C 停止服务\n`,
  );
  if (process.env.STUDIO_PUBLIC_TUNNEL === "cloudflared" && !process.env.STUDIO_PUBLIC_URL)
    void startPublicTunnel(port).then(
      (t) => {
        tunnel = t;
        process.env.STUDIO_PUBLIC_URL = t.url;
        console.log(`  公网地址（cloudflared 临时隧道，应用工具回调用）：${t.url}\n`);
      },
      (e) => console.warn(`  应用工具的公网地址不可用：${(e as Error).message}\n`),
    );
});
server.on("error", (e) => {
  try {
    unlinkSync(lock);
  } catch {}
  console.error(e.message);
  process.exit(1);
});
let stopping = false;
/**
 * 优雅停机：中止所有在途运行并等它们落定，然后退出。
 *
 * ## 为什么必须等，不能发完信号就 exit
 *
 * 旧运行时的 `controller.abort()` 是同步生效的——abort 之后那次运行就地结束，
 * 没有需要等待的收尾，所以它的停机可以「发信号 → 立刻退出」。harness 不是：
 * `abortRunCascade` 只**发信号**就返回（见它自己的注释），真正让运行落定的是
 * 各自 `lane.drive()` 内部的 await。
 *
 * 所以如果这里照搬「发信号 → 立刻 exit」，对一个正在飞行中的工具调用（HTTP
 * 请求已发出、MCP 调用进行中）来说，和完全不发信号没有本质区别：lane 状态照样
 * 停在「调用已发出、无结果」，外部结果未知（docs/harness-switch-known-limitations.md
 * 的限制 A）。下次启动时 settleInterruptedRunsAtStartup 会用 abort 落定它、不重跑，
 * 但那次调用到底生效没有，仍然只能靠人去核实。
 *
 * `drainHarnessRuns` 做的就是发完信号之后**真的等**，最多等 SHUTDOWN_GRACE_MS，
 * 让能响应中止的工具在停机前自己落定，尽量不留下"结果未知"的调用。
 */
const stop = async () => {
  if (stopping) return;
  stopping = true;
  server.close();
  tunnel?.stop();
  void vite?.close();
  const drained = await drainHarnessRuns(SHUTDOWN_GRACE_MS);
  // 在途运行落定后再关会话级 harness（会一并关掉会话文件与 MCP 连接）。
  await closeAllHarnesses();
  // 内置 E2B：销毁本进程开着的沙箱（同一会话下次运行再建；不销毁会一直计费到空闲上限）
  await closeAllE2bSandboxes().catch(() => undefined);
  if (drained.total > 0) {
    console.log(
      drained.settled
        ? `停机：${drained.total} 个在途运行已全部落定`
        : `停机：${drained.total} 个在途运行未能在 ${SHUTDOWN_GRACE_MS}ms 内落定，` +
          `将强制退出——这些运行最后一次工具调用的结果未知，下次启动时会标记为中断`,
    );
  }
  setTimeout(() => {
    try {
      unlinkSync(lock);
    } catch {}
    // emit() 异步排队写入：关库前等队列里的事件落完，不然最后几条会丢
    void allEventsFlushed()
      .then(() => closeDb())
      .finally(() => process.exit(0));
  }, 700).unref();
};
// stop() 是 async：signal handler 忽略它返回的 Promise，但 drainHarnessRuns
// 内部的等待仍然有效——等待期间 event loop 里有 pending 的定时器/驱动 Promise，
// 进程不会提前退出。
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
process.on("exit", () => {
  tunnel?.stop();
  try {
    if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
  } catch {}
});
