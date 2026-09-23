/**
 * Pi Studio Skill 脚本执行服务 —— E2B 实现
 *
 * 实现 docs/SANDBOX.md 约定的协议，把技能脚本放进 E2B 云沙箱执行。
 * 这是一个**独立进程、独立依赖**的服务，不属于 Pi Studio 主程序：
 * 主程序只通过「模型与设置 → 技能脚本执行」里的 URL + Bearer Token 调用它。
 *
 * 协议（docs/SANDBOX.md）：
 *   POST  { executionId, skill, path, args, files:[{path, base64}] }
 *   200   { exitCode, stdout, stderr, artifacts }
 *   非 2xx 视为失败
 *
 * 注意：脚本自己以非零退出码结束**不是**服务失败——那种情况仍返回 200，
 * 由 exitCode 和 stderr 把原因交给 Agent 去判断和修正。只有服务自身出问题
 * （鉴权、参数非法、沙箱创建失败）才返回非 2xx。
 */
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { Sandbox, CommandExitError } from "e2b";

const PORT = Number(process.env.PORT || 4318);
const HOST = process.env.HOST || "127.0.0.1";
const AUTH_TOKEN = process.env.EXECUTOR_TOKEN || "";
const E2B_API_KEY = process.env.E2B_API_KEY || "";
const TEMPLATE = process.env.E2B_TEMPLATE || "base";
/** 沙箱存活上限，兜住"脚本卡死但进程没退出"的情况 */
const SANDBOX_TIMEOUT_MS = Number(process.env.SANDBOX_TIMEOUT_MS || 120_000);
/** 单条命令的执行上限，必须小于沙箱存活上限 */
const COMMAND_TIMEOUT_MS = Number(process.env.COMMAND_TIMEOUT_MS || 60_000);
/** Pi Studio 侧请求正文上限是 2MB，这里独立再挡一次 */
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES || 2 * 1024 * 1024);
/** Pi Studio 侧结果上限是 120KB，超出部分在这里就截断，不浪费传输 */
const MAX_OUTPUT_BYTES = Number(process.env.MAX_OUTPUT_BYTES || 120 * 1024);
/** 同时运行的沙箱数上限 */
const MAX_CONCURRENCY = Number(process.env.MAX_CONCURRENCY || 4);
/** 去重结果保留时长 */
const DEDUPE_TTL_MS = Number(process.env.DEDUPE_TTL_MS || 10 * 60_000);

const WORK_DIR = "/home/user/skill";

if (!E2B_API_KEY) {
  console.error("缺少 E2B_API_KEY，无法启动。");
  process.exit(1);
}
if (!AUTH_TOKEN)
  console.warn(
    "警告：未设置 EXECUTOR_TOKEN，服务不校验调用方身份。仅在完全可信的本机环境这样跑。",
  );

/** executionId -> { at, promise }：同一次操作重放时返回同一结果，不重复执行 */
const inflight = new Map();
let running = 0;

const sweepDedupe = () => {
  const now = Date.now();
  for (const [id, entry] of inflight)
    if (now - entry.at > DEDUPE_TTL_MS) inflight.delete(id);
};

/**
 * 校验技能包内的相对路径。执行服务必须独立校验，不能假设调用方已经校验过
 * （docs/SANDBOX.md「执行服务的职责」）。
 */
const safeRelPath = (p) => {
  if (typeof p !== "string" || !p) return null;
  if (p.startsWith("/") || p.includes("\\")) return null;
  if (p.includes("\0")) return null;
  const parts = p.split("/");
  if (parts.some((s) => s === "." || s === ".." || s === "")) return null;
  return parts.join("/");
};

const truncate = (s) => {
  const text = typeof s === "string" ? s : "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= MAX_OUTPUT_BYTES) return text;
  return (
    buf.subarray(0, MAX_OUTPUT_BYTES).toString("utf8") +
    `\n…[输出已截断，超过 ${MAX_OUTPUT_BYTES} 字节]`
  );
};

/** 按扩展名决定解释器。沙箱里没有的运行时要换 E2B_TEMPLATE 自备。 */
const interpreterFor = (path) => {
  if (path.endsWith(".py")) return ["python3"];
  if (path.endsWith(".mjs") || path.endsWith(".js")) return ["node"];
  if (path.endsWith(".ts")) return ["npx", "-y", "tsx"];
  if (path.endsWith(".sh")) return ["bash"];
  return null;
};

const shellQuote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;

async function execute(body) {
  const { skill, path: scriptPath, args, files } = body;

  if (typeof skill !== "string" || !skill) throw badRequest("skill 缺失");
  const rel = safeRelPath(scriptPath);
  if (!rel) throw badRequest("path 非法");
  if (!rel.startsWith("scripts/"))
    throw badRequest("只允许执行 scripts/ 下的文件");
  if (!Array.isArray(files) || !files.length) throw badRequest("files 缺失");

  const interpreter = interpreterFor(rel);
  if (!interpreter)
    throw badRequest(`不支持的脚本类型：${rel}（支持 .py .js .mjs .ts .sh）`);

  // 先整体校验再写入，避免写了一半发现有非法路径
  const entries = [];
  for (const f of files) {
    const p = safeRelPath(f?.path);
    if (!p) throw badRequest(`文件路径非法：${f?.path}`);
    if (typeof f.base64 !== "string") throw badRequest(`${p} 缺少 base64`);
    entries.push({
      path: `${WORK_DIR}/${p}`,
      data: Buffer.from(f.base64, "base64").buffer,
    });
  }
  if (!files.some((f) => f.path === scriptPath))
    throw badRequest("files 里没有 path 指向的脚本");

  let sandbox;
  try {
    sandbox = await Sandbox.create(TEMPLATE, {
      apiKey: E2B_API_KEY,
      timeoutMs: SANDBOX_TIMEOUT_MS,
    });
    await sandbox.files.write(entries);

    const argv = Array.isArray(args) ? args.map(String) : [];
    const cmd = [...interpreter, rel, ...argv].map(shellQuote).join(" ");

    try {
      const r = await sandbox.commands.run(cmd, {
        cwd: WORK_DIR,
        timeoutMs: COMMAND_TIMEOUT_MS,
        // 不透传本服务的环境变量：沙箱里不该出现 E2B_API_KEY 或任何宿主凭证
        envs: { SKILL_NAME: skill },
      });
      return {
        exitCode: r.exitCode,
        stdout: truncate(r.stdout),
        stderr: truncate(r.stderr),
        artifacts: [],
      };
    } catch (e) {
      // 脚本以非零退出码结束：SDK 抛 CommandExitError，异常对象自身带
      // exitCode/stdout/stderr。这属于"脚本失败"而非"服务失败"，照常 200 返回，
      // 让 Agent 看到 stderr 去修正，而不是收到一个没有上下文的 HTTP 错误。
      if (e instanceof CommandExitError)
        return {
          exitCode: e.exitCode,
          stdout: truncate(e.stdout),
          stderr: truncate(e.stderr),
          artifacts: [],
        };
      throw e;
    }
  } finally {
    // 超时或异常都要收回沙箱，否则会一直计费到 SANDBOX_TIMEOUT_MS
    if (sandbox) await sandbox.kill().catch(() => {});
  }
}

const badRequest = (msg) => Object.assign(new Error(msg), { status: 400 });

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("请求正文过大"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

const send = (res, status, payload) => {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
};

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health")
    return send(res, 200, { ok: true, running, queuedIds: inflight.size });
  if (req.method !== "POST") return send(res, 405, { error: "只接受 POST" });

  if (AUTH_TOKEN) {
    const auth = req.headers.authorization || "";
    const got = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    // 长度先比，避免不同长度时的提前返回泄露信息
    const ok =
      got.length === AUTH_TOKEN.length &&
      timingSafeEqual(Buffer.from(got), Buffer.from(AUTH_TOKEN));
    if (!ok) return send(res, 401, { error: "认证失败" });
  }

  let body;
  try {
    const raw = await readBody(req);
    body = JSON.parse(raw.toString("utf8"));
  } catch (e) {
    return send(res, e.status || 400, { error: e.message || "请求正文非法" });
  }

  const id = body?.executionId;
  if (typeof id !== "string" || !id)
    return send(res, 400, { error: "executionId 缺失" });

  sweepDedupe();
  // 同一 executionId 重放：复用第一次的执行，不重复跑脚本
  const existing = inflight.get(id);
  if (existing) {
    try {
      return send(res, 200, await existing.promise);
    } catch (e) {
      return send(res, e.status || 500, { error: String(e.message || e) });
    }
  }

  if (running >= MAX_CONCURRENCY)
    return send(res, 503, { error: "执行服务繁忙，请稍后重试" });

  running++;
  const promise = execute(body).finally(() => {
    running--;
  });
  inflight.set(id, { at: Date.now(), promise });

  try {
    const result = await promise;
    console.log(
      `[${id}] ${body.skill}/${body.path} exit=${result.exitCode} ` +
        `out=${result.stdout.length}B err=${result.stderr.length}B`,
    );
    send(res, 200, result);
  } catch (e) {
    // 服务自身的失败才走非 2xx；失败结果不进去重缓存，允许重试
    inflight.delete(id);
    console.error(`[${id}] 失败：`, e?.message || e);
    send(res, e.status || 500, { error: String(e?.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Skill 脚本执行服务（E2B）已启动`);
  console.log(`  POST http://${HOST}:${PORT}/`);
  console.log(`  模板 ${TEMPLATE} · 沙箱上限 ${SANDBOX_TIMEOUT_MS}ms · 命令上限 ${COMMAND_TIMEOUT_MS}ms`);
  console.log(`  鉴权 ${AUTH_TOKEN ? "已开启" : "未开启（仅限本机可信环境）"}`);
});
