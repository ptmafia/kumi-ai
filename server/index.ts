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
const { dataDir, now } = await import("./store");
const { initDb, closeDb, repo } = await import("./db/data-source.ts");
const { In, IsNull, Not } = await import("typeorm");
const { drainHarnessRuns } = await import("./studio/concurrency");
const { allEventsFlushed } = await import("./runtime");

/** 停机时给在途的 harness 运行多少时间落定。见下面 stop() 里的说明。
 * 可以用环境变量覆盖，主要是给「工具普遍很慢、希望多等一会」的部署留个口子。 */
const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS) || 5_000;
const lock = join(dataDir, ".server-lock");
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
// 实体常量必须在 initDb() 之后才解构（Global Constraints：buildEntities 在 initDb 内部才赋值）
const { Runs, Actions, Sessions } = await import("./db/entities.ts");
await repo(Runs).update(
  { status: In(["running", "awaiting_approval"]) },
  {
    status: "interrupted",
    error: "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。",
    finishedAt: now(),
  },
);
await repo(Actions).update(
  { status: In(["executing", "approved", "awaiting_approval"]) },
  { status: "unknown", updatedAt: now() },
);
await repo(Sessions).update({ activeRun: Not(IsNull()) }, { activeRun: null });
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
server.listen(port, host, () =>
  console.log(
    `\n  π Pi Studio\n  http://${host}:${port}\n  数据保存在 ${dataDir}\n  按 Ctrl+C 停止服务\n`,
  ),
);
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
 * 停在「调用已发出、无结果」，用户下次发消息触发 `resume()` 时那个工具会被
 * **重跑一遍**（docs/harness-switch-known-limitations.md 的限制 A）。
 *
 * `drainHarnessRuns` 做的就是发完信号之后**真的等**，最多等 SHUTDOWN_GRACE_MS。
 * 这一步才是真正降低限制 A 概率的部分——而限制 A 是这次迁移里唯一可能造成
 * 对外副作用（非幂等工具被重复触发）的问题。
 */
const stop = async () => {
  if (stopping) return;
  stopping = true;
  server.close();
  void vite?.close();
  const drained = await drainHarnessRuns(SHUTDOWN_GRACE_MS);
  if (drained.total > 0) {
    console.log(
      drained.settled
        ? `停机：${drained.total} 个在途运行已全部落定`
        : `停机：${drained.total} 个在途运行未能在 ${SHUTDOWN_GRACE_MS}ms 内落定，` +
          `将强制退出——这些运行下次恢复时可能重跑最后一次工具调用`,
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
  try {
    if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
  } catch {}
});
