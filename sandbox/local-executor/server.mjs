/**
 * Pi Studio 执行服务 —— 本地开发实现（**仅限开发机**）
 *
 * 实现 docs/SANDBOX.md 的两套协议：
 *   - 旧的无状态 `POST /`（技能脚本一次性执行）
 *   - 新的有状态 `POST /env/open|exec|fs|close`（spec Phase 9：沙箱即 ExecutionEnv）
 *
 * 它直接用宿主机的 node fs / bash 跑命令，没有任何隔离，只做了两件事兜底：
 *   1. 只监听 127.0.0.1（不可配置）；
 *   2. 每个 env 的所有路径都限制在 `<rootDir>/<key>/` 下（绝对路径、`..` 越界一律 permission_denied；
 *      不追踪符号链接的越界）。
 * 生产环境请用 sandbox/e2b-executor 或自己实现协议的隔离服务。
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { NodeExecutionEnv } from "@earendil-works/pi-agent-core/harness/env/nodejs";
import { FileError, ExecutionError, BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core";
import { authorized, badRequest, binaryJson, readBody, resultJson, safeKey, send, tailBytes } from "../lib/http.mjs";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_OUTPUT_BYTES = 120 * 1024;
const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;

const within = (root, p) => {
  const rel = relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** 把一个 env 的所有 fs 操作限制在它的根目录下。 */
function makeEnv(root) {
  const inner = new NodeExecutionEnv({ cwd: root, shellEnv: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8" } });
  const ctx = BACKGROUND_CONTEXT;
  const deny = (p) => ({ ok: false, error: new FileError("permission_denied", `路径越出沙箱根目录：${p}`, p) });
  const guard = async (p) => {
    const abs = await inner.absolutePath(String(p ?? ""), ctx);
    if (!abs.ok) return abs;
    if (!within(root, abs.value)) return deny(abs.value);
    return abs;
  };
  const tmp = join(root, ".tmp");
  return {
    cwd: root,
    async fs(body) {
      const { op } = body;
      const one = async (fn) => {
        const g = await guard(body.path);
        return g.ok ? fn(g.value) : g;
      };
      switch (op) {
        case "read":
          return one((p) => inner.readTextFile(p, ctx));
        case "readLines":
          return one((p) => inner.readTextLines(p, { maxLines: body.maxLines }, ctx));
        case "readBinary":
          return one((p) => inner.readBinaryFile(p, ctx));
        case "write":
          return one((p) => inner.writeFile(p, body.base64 ? Buffer.from(String(body.base64), "base64") : String(body.content ?? ""), ctx));
        case "append":
          return one((p) => inner.appendFile(p, body.base64 ? Buffer.from(String(body.base64), "base64") : String(body.content ?? ""), ctx));
        case "rename": {
          const a = await guard(body.path);
          if (!a.ok) return a;
          const b = await guard(body.to);
          if (!b.ok) return b;
          return inner.renameFile(a.value, b.value, ctx);
        }
        case "info":
          return one((p) => inner.fileInfo(p, ctx));
        case "list":
          return one((p) => inner.listDir(p, ctx));
        case "exists":
          return one((p) => inner.exists(p, ctx));
        case "mkdir":
          return one((p) => inner.createDir(p, { recursive: body.recursive !== false }, ctx));
        case "remove":
          return one((p) => inner.remove(p, { recursive: !!body.recursive, force: !!body.force }, ctx));
        case "canonical":
          return one(async (p) => {
            const r = await inner.canonicalPath(p, ctx);
            return r.ok && !within(root, r.value) ? deny(r.value) : r;
          });
        case "absolute":
          return guard(body.path);
        case "join": {
          const parts = Array.isArray(body.parts) ? body.parts.map(String) : [];
          return guard(join(...(parts.length ? parts : ["."])));
        }
        case "tempDir":
          try {
            await mkdir(tmp, { recursive: true });
            return { ok: true, value: await mkdtemp(join(tmp, String(body.prefix ?? "tmp-"))) };
          } catch (e) {
            return { ok: false, error: new FileError("unknown", String(e?.message || e)) };
          }
        case "tempFile":
          try {
            await mkdir(tmp, { recursive: true });
            const p = join(tmp, `${body.prefix ?? ""}${randomUUID()}${body.suffix ?? ""}`);
            await writeFile(p, "", { flag: "wx" });
            return { ok: true, value: p };
          } catch (e) {
            return { ok: false, error: new FileError("unknown", String(e?.message || e)) };
          }
        default:
          throw badRequest(`未知的 fs 操作：${op}`);
      }
    },
    async exec(body) {
      const command = body.command;
      if (typeof command !== "string" || !command) throw badRequest("command 缺失");
      let cwd = root;
      if (body.cwd) {
        const g = await guard(body.cwd);
        if (!g.ok) return { ok: false, error: new ExecutionError("spawn_error", g.error.message) };
        cwd = g.value;
      }
      const timeoutMs = body.timeout ? Number(body.timeout) * 1000 : DEFAULT_COMMAND_TIMEOUT_MS;
      const maxOut = Math.max(1, Number(body.maxOutputBytes) || DEFAULT_MAX_OUTPUT_BYTES);
      const env = { PATH: process.env.PATH || "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8", ...(body.env && typeof body.env === "object" ? body.env : {}) };
      return new Promise((resolveExec) => {
        let child;
        try {
          child = spawn("bash", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
        } catch (e) {
          resolveExec({ ok: false, error: new ExecutionError("spawn_error", String(e?.message || e)) });
          return;
        }
        const out = [];
        const errChunks = [];
        let outLen = 0;
        let errLen = 0;
        let truncated = false;
        // 每个流只保留尾部 2×maxOut，避免长命令把内存吃光；最终再按 maxOut 截一次
        const keep = (arr, len, chunk) => {
          arr.push(chunk);
          len += chunk.length;
          while (len > maxOut * 2 && arr.length > 1) {
            len -= arr[0].length;
            arr.shift();
            truncated = true;
          }
          return len;
        };
        child.stdout.on("data", (c) => (outLen = keep(out, outLen, c)));
        child.stderr.on("data", (c) => (errLen = keep(errChunks, errLen, c)));
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, timeoutMs);
        child.on("error", (e) => {
          clearTimeout(timer);
          resolveExec({ ok: false, error: new ExecutionError("spawn_error", e.message) });
        });
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          if (timedOut) {
            resolveExec({ ok: false, error: new ExecutionError("timeout", `命令超过 ${timeoutMs / 1000} 秒未结束，已终止`) });
            return;
          }
          const so = tailBytes(Buffer.concat(out), maxOut);
          const se = tailBytes(Buffer.concat(errChunks), maxOut);
          resolveExec({
            ok: true,
            value: {
              exitCode: code ?? (signal ? 128 : 1),
              stdout: so.text,
              stderr: se.text,
              truncated: truncated || so.truncated || se.truncated,
            },
          });
        });
      });
    },
  };
}

/** 旧协议：把技能包写进一次性目录后按扩展名跑脚本。 */
const interpreterFor = (path) => {
  if (path.endsWith(".py")) return ["python3"];
  if (path.endsWith(".mjs") || path.endsWith(".js")) return ["node"];
  if (path.endsWith(".ts")) return ["npx", "-y", "tsx"];
  if (path.endsWith(".sh")) return ["bash"];
  return null;
};
const safeRelPath = (p) => {
  if (typeof p !== "string" || !p || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return null;
  const parts = p.split("/");
  if (parts.some((s) => s === "." || s === ".." || s === "")) return null;
  return parts.join("/");
};
const shellQuote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;

async function legacyExecute(rootDir, body, maxOutputBytes) {
  const { skill, path: scriptPath, args, files, executionId } = body;
  if (typeof executionId !== "string" || !executionId) throw badRequest("executionId 缺失");
  if (typeof skill !== "string" || !skill) throw badRequest("skill 缺失");
  const rel = safeRelPath(scriptPath);
  if (!rel) throw badRequest("path 非法");
  if (!rel.startsWith("scripts/")) throw badRequest("只允许执行 scripts/ 下的文件");
  if (!Array.isArray(files) || !files.length) throw badRequest("files 缺失");
  const interpreter = interpreterFor(rel);
  if (!interpreter) throw badRequest(`不支持的脚本类型：${rel}（支持 .py .js .mjs .ts .sh）`);
  if (!files.some((f) => f.path === scriptPath)) throw badRequest("files 里没有 path 指向的脚本");
  await mkdir(join(rootDir, ".legacy"), { recursive: true });
  const work = await mkdtemp(join(rootDir, ".legacy", "run-"));
  for (const f of files) {
    const p = safeRelPath(f?.path);
    if (!p) throw badRequest(`文件路径非法：${f?.path}`);
    if (typeof f.base64 !== "string") throw badRequest(`${p} 缺少 base64`);
    await mkdir(resolve(work, p, ".."), { recursive: true });
    await writeFile(join(work, p), Buffer.from(f.base64, "base64"));
  }
  const env = makeEnv(work);
  const argv = Array.isArray(args) ? args.map(String) : [];
  const cmd = [...interpreter, rel, ...argv].map(shellQuote).join(" ");
  const r = await env.exec({ command: cmd, env: { SKILL_NAME: skill }, maxOutputBytes, ...(body.timeout ? { timeout: body.timeout } : {}) });
  if (!r.ok) return { exitCode: 124, stdout: "", stderr: r.error.message, artifacts: [] };
  return { exitCode: r.value.exitCode, stdout: r.value.stdout, stderr: r.value.stderr, artifacts: [] };
}

/**
 * 建服务（不 listen）。tests/sandbox-local-executor.test.ts 在进程内用它。
 * @param {{ rootDir: string; authToken?: string; idleMs?: number; maxOutputBytes?: number }} o
 */
export function createLocalExecutor(o) {
  const rootDir = resolve(o.rootDir);
  const authToken = o.authToken || "";
  const idleMs = o.idleMs ?? 10 * 60_000;
  const maxOutputBytes = o.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  /** envId -> { key, env, lastUsed } */
  const envs = new Map();
  const byKey = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [id, e] of envs)
      if (now - e.lastUsed > idleMs) {
        envs.delete(id);
        if (byKey.get(e.key) === id) byKey.delete(e.key);
      }
  };
  const sweeper = setInterval(sweep, Math.min(idleMs, 60_000));
  sweeper.unref();

  const envOf = (body) => {
    const e = typeof body?.envId === "string" ? envs.get(body.envId) : undefined;
    if (!e) throw badRequest("envId 不存在或已关闭", 404);
    e.lastUsed = Date.now();
    return e.env;
  };

  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") return send(res, 200, { ok: true, envs: envs.size, mode: "local-dev" });
    if (req.method !== "POST") return send(res, 405, { error: "只接受 POST" });
    if (!authorized(req, authToken)) return send(res, 401, { error: "认证失败" });
    let body;
    try {
      body = JSON.parse((await readBody(req, MAX_BODY_BYTES)).toString("utf8") || "{}");
    } catch (e) {
      return send(res, e.status || 400, { error: e.message || "请求正文非法" });
    }
    const url = (req.url || "/").split("?")[0];
    try {
      switch (url) {
        case "/env/open": {
          const key = safeKey(body.key);
          if (!key) throw badRequest("key 非法");
          let id = byKey.get(key);
          if (!id || !envs.has(id)) {
            const root = join(rootDir, ...key.split("/"));
            await mkdir(root, { recursive: true });
            id = randomUUID();
            envs.set(id, { key, env: makeEnv(await realpath(root)), lastUsed: Date.now() });
            byKey.set(key, id);
          }
          const e = envs.get(id);
          e.lastUsed = Date.now();
          return send(res, 200, { envId: id, cwd: e.env.cwd });
        }
        case "/env/close": {
          const e = typeof body?.envId === "string" ? envs.get(body.envId) : undefined;
          if (e) {
            envs.delete(body.envId);
            if (byKey.get(e.key) === body.envId) byKey.delete(e.key);
          }
          return send(res, 200, { ok: true });
        }
        case "/env/fs": {
          const env = envOf(body);
          const r = await env.fs(body);
          return send(res, 200, body.op === "readBinary" ? binaryJson(r) : resultJson(r));
        }
        case "/env/expose": {
          // 端口预览地址：本地开发实现就是本机端口（沙箱里的服务直接跑在宿主机上）
          envOf(body);
          const port = Number(body.port);
          if (!Number.isInteger(port) || port < 1024 || port > 65535) throw badRequest("port 需为 1024–65535 的整数");
          return send(res, 200, { url: `http://127.0.0.1:${port}/` });
        }
        case "/env/exec": {
          const env = envOf(body);
          return send(res, 200, resultJson(await env.exec({ ...body, maxOutputBytes: body.maxOutputBytes ?? maxOutputBytes })));
        }
        case "/":
        case "/execute":
          return send(res, 200, await legacyExecute(rootDir, body, maxOutputBytes));
        default:
          return send(res, 404, { error: `未知路径 ${url}` });
      }
    } catch (e) {
      return send(res, e.status || 500, { error: String(e?.message || e) });
    }
  });
  server.on("close", () => clearInterval(sweeper));
  return server;
}

// 直接运行：`node sandbox/local-executor/server.mjs`（从仓库根目录，依赖主项目的 node_modules）
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 4318);
  const rootDir = resolve(process.env.DATA_DIR || "./data", "sandbox-local");
  const token = process.env.EXECUTOR_TOKEN || "";
  if (!token) console.warn("警告：未设置 EXECUTOR_TOKEN，服务不校验调用方身份。");
  createLocalExecutor({ rootDir, authToken: token, idleMs: Number(process.env.SANDBOX_TIMEOUT_MS || 10 * 60_000) }).listen(port, "127.0.0.1", () => {
    console.log(`执行服务（本地开发实现，无隔离）已启动：http://127.0.0.1:${port}/  根目录 ${rootDir}`);
  });
}
