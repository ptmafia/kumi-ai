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
const { db, dataDir, now } = await import("./store");
const { liveRuns } = await import("./runtime");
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
db.prepare(
  "UPDATE runs SET status=?,error=?,finishedAt=? WHERE status IN (?,?)",
).run(
  "interrupted",
  "服务在上次运行期间退出；外部动作不会自动重试，请核实执行记录。",
  now(),
  "running",
  "awaiting_approval",
);
db.prepare(
  "UPDATE actions SET status=?,updatedAt=? WHERE status IN (?,?,?)",
).run("unknown", now(), "executing", "approved", "awaiting_approval");
db.prepare(
  "UPDATE sessions SET activeRun=NULL WHERE activeRun IS NOT NULL",
).run();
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
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const r of liveRuns.values()) {
    r.cancelReason = "服务正在停止";
    r.controller.abort();
    r.agent?.abort();
    for (const resolve of r.approvals.values())
      resolve({ approved: false, reason: "服务正在停止" });
  }
  server.close();
  void vite?.close();
  setTimeout(() => {
    try {
      unlinkSync(lock);
    } catch {}
    db.close();
    process.exit(0);
  }, 700).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("exit", () => {
  try {
    if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
  } catch {}
});
