/**
 * Pi Studio Skill 脚本执行服务 —— E2B 实现
 *
 * 实现 docs/SANDBOX.md 约定的协议，把技能脚本放进 E2B 云沙箱执行。
 * 这是一个**独立进程、独立依赖**的服务，不属于 Pi Studio 主程序：
 * 主程序只通过「模型与设置 → 技能脚本执行」里的 URL + Bearer Token 调用它。
 *
 * 协议（docs/SANDBOX.md）：
 *   无状态（技能脚本一次性执行）：
 *     POST /      { executionId, skill, path, args, files:[{path, base64}] }
 *     200         { exitCode, stdout, stderr, artifacts }
 *   有状态（spec Phase 9，沙箱即 ExecutionEnv；同 key 复用同一个沙箱）：
 *     POST /env/open  {key} → {envId, cwd}
 *     POST /env/exec  {envId, command, cwd?, env?, timeout?, maxOutputBytes?} → {ok, value:{exitCode,stdout,stderr,truncated}} | {ok:false, error:{code,message}}
 *     POST /env/fs    {envId, op, path, …} → {ok, value} | {ok:false, error:{code,message,path?}}
 *     POST /env/close {envId}
 *   非 2xx 视为服务失败
 *
 * 注意：脚本自己以非零退出码结束**不是**服务失败——那种情况仍返回 200，
 * 由 exitCode 和 stderr 把原因交给 Agent 去判断和修正。只有服务自身出问题
 * （鉴权、参数非法、沙箱创建失败）才返回非 2xx。
 */
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Sandbox, CommandExitError, NotFoundError, TimeoutError } from "e2b";
import { authorized, badRequest, readBody, safeKey, send, tailBytes } from "../lib/http.mjs";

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
/** 有状态沙箱的工作目录（Studio 把技能包同步到 /home/user/skills/<name>/） */
const ENV_HOME = "/home/user";
/** 有状态沙箱空闲多久后回收（同时也是 E2B 侧的存活上限，每次使用会续期） */
const ENV_IDLE_MS = Number(process.env.ENV_IDLE_MS || SANDBOX_TIMEOUT_MS);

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

// ---------------------------------------------------------------------------
// 有状态沙箱（/env/*）
// ---------------------------------------------------------------------------

/** envId -> { key, sandbox, lastUsed } */
const envs = new Map();
/** key -> envId */
const envByKey = new Map();

const fileErr = (code, message, path) => ({ ok: false, error: { code, message, ...(path ? { path } : {}) } });
const okv = (value) => ({ ok: true, value: value === undefined ? null : value });

/** E2B 的异常 → FileError code */
const toFileErr = (e, path) => {
  if (e instanceof NotFoundError) return fileErr("not_found", e.message, path);
  const m = String(e?.message || e);
  if (/permission denied/i.test(m)) return fileErr("permission_denied", m, path);
  if (/not a directory/i.test(m)) return fileErr("not_directory", m, path);
  if (/is a directory/i.test(m)) return fileErr("is_directory", m, path);
  if (/no such file/i.test(m)) return fileErr("not_found", m, path);
  return fileErr("unknown", m, path);
};

const shellQuoteSafe = (s) => `'${String(s).replaceAll("'", `'\''`)}'`;
const absIn = (p) => (typeof p === "string" && p.startsWith("/") ? p : `${ENV_HOME}/${String(p ?? "").replace(/^\.\//, "")}`);

/** 用沙箱里的 shell 跑一条小命令（fs 里没有直接对应的操作用它） */
async function sh(sandbox, cmd) {
  try {
    const r = await sandbox.commands.run(cmd, { cwd: ENV_HOME, timeoutMs: COMMAND_TIMEOUT_MS });
    return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    if (e instanceof CommandExitError) return { exitCode: e.exitCode, stdout: e.stdout, stderr: e.stderr };
    throw e;
  }
}

const kindOf = (t) => (t === "dir" || t === "directory" ? "directory" : t === "symlink" ? "symlink" : "file");
const infoOf = (i) => ({
  name: i.name,
  path: i.path,
  kind: kindOf(i.type),
  size: Number(i.size ?? 0),
  mtimeMs: i.modifiedTime ? new Date(i.modifiedTime).getTime() : 0,
});

async function envFs(sandbox, body) {
  const op = body.op;
  const path = absIn(body.path);
  const data = body.base64 !== undefined ? Buffer.from(String(body.base64), "base64") : String(body.content ?? "");
  try {
    switch (op) {
      case "read":
        return okv(await sandbox.files.read(path, { format: "text" }));
      case "readLines": {
        const text = await sandbox.files.read(path, { format: "text" });
        const lines = text.split("\n");
        if (lines.at(-1) === "") lines.pop();
        return okv(typeof body.maxLines === "number" ? lines.slice(0, body.maxLines) : lines);
      }
      case "readBinary":
        return okv(Buffer.from(await sandbox.files.read(path, { format: "bytes" })).toString("base64"));
      case "write":
        await sandbox.files.write(path, data);
        return okv(undefined);
      case "append": {
        // E2B files API 没有 append：内容 base64 后经 shell 解码追加，任何内容都不会被 shell 解释
        const b64 = (typeof data === "string" ? Buffer.from(data, "utf8") : data).toString("base64");
        const r = await sh(sandbox, `mkdir -p "$(dirname ${shellQuoteSafe(path)})" && printf %s ${shellQuoteSafe(b64)} | base64 -d >> ${shellQuoteSafe(path)}`);
        if (r.exitCode !== 0) return fileErr("unknown", r.stderr || "append 失败", path);
        return okv(undefined);
      }
      case "rename":
        await sandbox.files.rename(path, absIn(body.to));
        return okv(undefined);
      case "info": {
        const i = await sandbox.files.getInfo(path);
        return okv(infoOf(i));
      }
      case "list":
        return okv((await sandbox.files.list(path)).map(infoOf));
      case "exists":
        return okv(await sandbox.files.exists(path));
      case "mkdir":
        await sandbox.files.makeDir(path);
        return okv(undefined);
      case "remove": {
        if (!(await sandbox.files.exists(path))) return body.force ? okv(undefined) : fileErr("not_found", "不存在", path);
        if (!body.recursive) {
          const i = await sandbox.files.getInfo(path);
          if (kindOf(i.type) === "directory") {
            const r = await sh(sandbox, `rmdir ${shellQuoteSafe(path)}`);
            if (r.exitCode !== 0) return fileErr("invalid", r.stderr || "目录非空", path);
            return okv(undefined);
          }
        }
        await sandbox.files.remove(path);
        return okv(undefined);
      }
      case "canonical": {
        const r = await sh(sandbox, `readlink -f ${shellQuoteSafe(path)}`);
        if (r.exitCode !== 0) return fileErr("not_found", r.stderr || "无法解析路径", path);
        return okv(r.stdout.trim());
      }
      case "absolute":
        return okv(path);
      case "join":
        return okv(absIn((Array.isArray(body.parts) ? body.parts : []).map(String).join("/")));
      case "tempDir": {
        const r = await sh(sandbox, `mktemp -d ${shellQuoteSafe(`/tmp/${body.prefix ?? "tmp-"}XXXXXX`)}`);
        return r.exitCode === 0 ? okv(r.stdout.trim()) : fileErr("unknown", r.stderr);
      }
      case "tempFile": {
        const r = await sh(sandbox, `mktemp ${shellQuoteSafe(`/tmp/${body.prefix ?? ""}XXXXXX${body.suffix ?? ""}`)}`);
        return r.exitCode === 0 ? okv(r.stdout.trim()) : fileErr("unknown", r.stderr);
      }
      default:
        throw badRequest(`未知的 fs 操作：${op}`);
    }
  } catch (e) {
    if (e?.status) throw e;
    return toFileErr(e, path);
  }
}

async function envExec(sandbox, body) {
  if (typeof body.command !== "string" || !body.command) throw badRequest("command 缺失");
  const timeoutMs = body.timeout ? Number(body.timeout) * 1000 : COMMAND_TIMEOUT_MS;
  const maxOut = Math.max(1, Number(body.maxOutputBytes) || MAX_OUTPUT_BYTES);
  const envs = body.env && typeof body.env === "object" ? Object.fromEntries(Object.entries(body.env).map(([k, v]) => [k, String(v)])) : {};
  const pack = (r) => {
    const so = tailBytes(Buffer.from(r.stdout ?? "", "utf8"), maxOut);
    const se = tailBytes(Buffer.from(r.stderr ?? "", "utf8"), maxOut);
    return okv({ exitCode: r.exitCode, stdout: so.text, stderr: se.text, truncated: so.truncated || se.truncated });
  };
  try {
    return pack(await sandbox.commands.run(body.command, { cwd: body.cwd ? absIn(body.cwd) : ENV_HOME, envs, timeoutMs }));
  } catch (e) {
    if (e instanceof CommandExitError) return pack(e);
    if (e instanceof TimeoutError) return { ok: false, error: { code: "timeout", message: e.message } };
    return { ok: false, error: { code: "unknown", message: String(e?.message || e) } };
  }
}

async function envOpen(key) {
  let id = envByKey.get(key);
  let e = id ? envs.get(id) : undefined;
  if (e) {
    e.lastUsed = Date.now();
    await e.sandbox.setTimeout(ENV_IDLE_MS).catch(() => {});
    return { envId: id, cwd: ENV_HOME };
  }
  const sandbox = await Sandbox.create(TEMPLATE, { apiKey: E2B_API_KEY, timeoutMs: ENV_IDLE_MS });
  id = randomUUID();
  envs.set(id, { key, sandbox, lastUsed: Date.now() });
  envByKey.set(key, id);
  return { envId: id, cwd: ENV_HOME };
}

/**
 * /env/close：Studio 每次运行结束都会调——这里只是"释放句柄"，沙箱本身按 key 保留给同一会话的下一次运行
 * （spec：同 key 复用、空闲 ENV_IDLE_MS 后回收）；否则上一轮写的文件下一轮全丢。带 destroy:true 才 kill。
 */
async function envClose(id, destroy = false) {
  const e = envs.get(id);
  if (!e) return;
  e.lastUsed = Date.now();
  if (!destroy) return;
  envs.delete(id);
  if (envByKey.get(e.key) === id) envByKey.delete(e.key);
  await e.sandbox.kill().catch(() => {});
}

/** 空闲回收真正销毁沙箱 */
async function envDestroy(id) {
  return envClose(id, true);
}

const envOf = (body) => {
  const e = typeof body?.envId === "string" ? envs.get(body.envId) : undefined;
  if (!e) throw badRequest("envId 不存在或已关闭", 404);
  e.lastUsed = Date.now();
  e.sandbox.setTimeout(ENV_IDLE_MS).catch(() => {});
  return e.sandbox;
};

const sweepEnvs = () => {
  const now = Date.now();
  for (const [id, e] of envs) if (now - e.lastUsed > ENV_IDLE_MS) void envDestroy(id);
};
setInterval(sweepEnvs, Math.min(ENV_IDLE_MS, 60_000)).unref();

const server = createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/health")
    return send(res, 200, { ok: true, running, queuedIds: inflight.size, envs: envs.size });
  if (req.method !== "POST") return send(res, 405, { error: "只接受 POST" });

  if (!authorized(req, AUTH_TOKEN)) return send(res, 401, { error: "认证失败" });

  let body;
  try {
    const raw = await readBody(req, MAX_BODY_BYTES);
    body = JSON.parse(raw.toString("utf8"));
  } catch (e) {
    return send(res, e.status || 400, { error: e.message || "请求正文非法" });
  }

  // 有状态协议
  const url = (req.url || "/").split("?")[0];
  if (url.startsWith("/env/")) {
    try {
      switch (url) {
        case "/env/open": {
          const key = safeKey(body.key);
          if (!key) throw badRequest("key 非法");
          return send(res, 200, await envOpen(key));
        }
        case "/env/close":
          await envClose(String(body.envId ?? ""), body.destroy === true);
          return send(res, 200, { ok: true });
        case "/env/fs":
          return send(res, 200, await envFs(envOf(body), body));
        case "/env/exec":
          return send(res, 200, await envExec(envOf(body), body));
        case "/env/expose": {
          const sandbox = envOf(body);
          const port = Number(body.port);
          if (!Number.isInteger(port) || port < 1024 || port > 65535) throw badRequest("port 需为 1024–65535 的整数");
          return send(res, 200, { url: `https://${sandbox.getHost(port)}/` });
        }
        default:
          return send(res, 404, { error: `未知路径 ${url}` });
      }
    } catch (e) {
      console.error(`[env] ${url} 失败：`, e?.message || e);
      return send(res, e.status || 500, { error: String(e?.message || e) });
    }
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
  console.log(`  POST http://${HOST}:${PORT}/           （技能脚本一次性执行）`);
  console.log(`  POST http://${HOST}:${PORT}/env/*      （有状态沙箱，空闲 ${ENV_IDLE_MS}ms 回收）`);
  console.log(`  模板 ${TEMPLATE} · 沙箱上限 ${SANDBOX_TIMEOUT_MS}ms · 命令上限 ${COMMAND_TIMEOUT_MS}ms`);
  console.log(`  鉴权 ${AUTH_TOKEN ? "已开启" : "未开启（仅限本机可信环境）"}`);
});
