/**
 * Cloudflare Sandbox → Kumi /env 协议的桥接逻辑（与 Workers 运行时无关，可在 Node 里测试）。
 *
 * deps.getSandbox(id) 返回一个适配对象（index.js 用 Durable Object + Container API 实现）：
 *   exec(cmd, {cwd, env, timeout}) → {exitCode, stdout, stderr}；readFile(path, {encoding:"base64"}) → {content}；
 *   writeFile(path, base64, {encoding:"base64"})；destroy()。
 * deps.token 是 Kumi 调用时带的 Bearer；deps.previewUrl(id, port) 给出预览地址（index.js 按有无自定义域名决定形式）。
 *
 * 协议与 sandbox/local-executor、sandbox/e2b-executor 相同（docs/SANDBOX.md）：
 *   POST /env/open {key} → {envId, cwd}      envId 就是规范化后的 key（Durable Object 自己保持状态）
 *   POST /env/exec {envId, command | argv, cwd?, env?, timeout?, maxOutputBytes?, spill?}
 *   POST /env/fs   {envId, op, path, …}       fs 失败用 200 + {ok:false, error:{code,message,path}}
 *   POST /env/expose {envId, port} → {url}
 *   POST /env/close {envId}                   不销毁（容器按空闲回收时长自己停，见 container.js）；destroy:true 才销毁
 *   POST /env/keepalive {key} → {status: "alive" | "gone", timeoutApplied}
 *                                             续期：容器在跑就续上空闲回收时长；不在（已回收）回 gone，不新建容器。
 *                                             适配对象没有 keepalive 时 501。旧版执行器没有这条路径（404），Kumi 据此退回旧探测。
 */
export const HOME = "/workspace";
const MAX_OUT = 120 * 1024;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const sq = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const okv = (value) => ({ ok: true, value: value === undefined ? null : value });
const ferr = (code, message, path) => ({ ok: false, error: { code, message, ...(path ? { path } : {}) } });

/** Kumi 的 key（workspaceId/sessionId）→ Sandbox id：小写字母数字连字符、≤ 63（会出现在预览域名里） */
export function sandboxIdOf(key) {
  const id = String(key || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return id || null;
}

/**
 * 离线沙箱（/env/open 带 offline: true）：单独的容器类 MeasureSandbox（enableInternet: false、单独的镜像与实例规格），给跑不可信页面的任务
 * （Kumi 落地页区块坐标测量）。id 带 off-- 前缀——sandboxIdOf 会把连续的非字母数字压成一个连字符，普通会话的 id 不可能出现 --，两类沙箱不会撞上。
 */
export const OFFLINE_PREFIX = "off--";
export const offlineIdOf = (base) => (OFFLINE_PREFIX + base).slice(0, 63).replace(/-+$/, "");
export const isOfflineId = (id) => /^off--[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/.test(String(id || ""));
/** envId 合法：普通会话（sandboxIdOf 的产物）或离线沙箱 */
const isEnvId = (id) => isOfflineId(id) || (!!id && sandboxIdOf(id) === id);

function absIn(p) {
  const raw = String(p ?? "").startsWith("/") ? String(p) : `${HOME}/${String(p ?? "").replace(/^\.\//, "")}`;
  const parts = [];
  for (const seg of raw.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

const countNl = (b, from, to) => {
  let n = 0;
  for (let i = from; i < to; i++) if (b[i] === 0x0a) n++;
  return n;
};
/** 按字节保留尾部（切在 UTF-8 字符边界上），并报告丢掉的字节 / 换行数（调用方据此统计输出窗口的 skipped） */
const tail = (s, max) => {
  const b = new TextEncoder().encode(s ?? "");
  let start = b.length > max ? b.length - max : 0;
  while (start > 0 && start < b.length && (b[start] & 0xc0) === 0x80) start++;
  const omitted = { bytes: start, newlines: countNl(b, 0, start), endsWithNewline: start > 0 && b[start - 1] === 0x0a };
  if (start === 0) return { text: s ?? "", truncated: false, omitted };
  return { text: new TextDecoder().decode(b.slice(start)), truncated: true, omitted };
};

async function sh(sb, cmd, opts = {}) {
  const r = await sb.exec(cmd, { cwd: opts.cwd ?? HOME, ...(opts.env ? { env: opts.env } : {}), ...(opts.timeout ? { timeout: opts.timeout } : {}) });
  return { exitCode: r.exitCode ?? (r.success ? 0 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

const fileErrFrom = (stderr, path) => {
  const m = String(stderr || "");
  if (/No such file|not found|does not exist/i.test(m)) return ferr("not_found", m.trim() || "不存在", path);
  if (/Permission denied/i.test(m)) return ferr("permission_denied", m.trim(), path);
  if (/Not a directory/i.test(m)) return ferr("not_directory", m.trim(), path);
  if (/Is a directory/i.test(m)) return ferr("is_directory", m.trim(), path);
  if (/Directory not empty/i.test(m)) return ferr("invalid", m.trim(), path);
  return ferr("unknown", m.trim() || "操作失败", path);
};

// stat 输出：类型|大小|修改时间(秒)|名字
const STAT = `stat -c '%F|%s|%Y|%n'`;
const kindOf = (t) => (t.includes("directory") ? "directory" : t.includes("symbolic") ? "symlink" : "file");
const infoFromLine = (line) => {
  const [t, size, mtime, ...rest] = line.split("|");
  const path = rest.join("|");
  return { name: path.split("/").pop(), path, kind: kindOf(t), size: Number(size), mtimeMs: Number(mtime) * 1000 };
};

async function fsOp(sb, body) {
  const path = absIn(body.path);
  switch (body.op) {
    case "read": {
      const r = await sb.readFile(path, { encoding: "base64" }).catch((e) => ({ error: e }));
      if (r.error) return fileErrFrom(r.error.message, path);
      const content = r.encoding === "base64" || body.forceBase64 !== false ? atobUtf8(r.content) : r.content;
      return okv(content);
    }
    case "readLines": {
      const r = await sb.readFile(path, { encoding: "base64" }).catch((e) => ({ error: e }));
      if (r.error) return fileErrFrom(r.error.message, path);
      const lines = atobUtf8(r.content).split("\n");
      if (lines.at(-1) === "") lines.pop();
      return okv(typeof body.maxLines === "number" ? lines.slice(0, body.maxLines) : lines);
    }
    case "readBinary": {
      const r = await sb.readFile(path, { encoding: "base64" }).catch((e) => ({ error: e }));
      if (r.error) return fileErrFrom(r.error.message, path);
      return okv(r.content);
    }
    case "write":
    case "append": {
      const b64 = body.base64 !== undefined ? String(body.base64) : btoaUtf8(String(body.content ?? ""));
      const dir = path.slice(0, path.lastIndexOf("/")) || "/";
      const mk = await sh(sb, `mkdir -p ${sq(dir)}`);
      if (mk.exitCode !== 0) return fileErrFrom(mk.stderr, path);
      if (body.op === "write") {
        await sb.writeFile(path, b64, { encoding: "base64" });
        return okv(undefined);
      }
      const r = await sh(sb, `printf %s ${sq(b64)} | base64 -d >> ${sq(path)}`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "rename": {
      const to = absIn(body.to);
      const r = await sh(sb, `mkdir -p "$(dirname ${sq(to)})" && mv -f ${sq(path)} ${sq(to)}`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "info": {
      const r = await sh(sb, `${STAT} ${sq(path)}`);
      return r.exitCode === 0 ? okv(infoFromLine(r.stdout.trim())) : fileErrFrom(r.stderr, path);
    }
    case "list": {
      const t = await sh(sb, `test -d ${sq(path)} || { test -e ${sq(path)} && echo 'Not a directory' >&2 || echo 'No such file' >&2; exit 1; }; find ${sq(path)} -mindepth 1 -maxdepth 1 -exec ${STAT} {} +`);
      if (t.exitCode !== 0) return fileErrFrom(t.stderr, path);
      return okv(t.stdout.split("\n").filter(Boolean).map(infoFromLine));
    }
    case "exists": {
      const r = await sh(sb, `test -e ${sq(path)} -o -L ${sq(path)} && echo yes || echo no`);
      return okv(r.stdout.trim() === "yes");
    }
    case "mkdir": {
      const r = await sh(sb, `mkdir ${body.recursive === false ? "" : "-p"} ${sq(path)}`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "remove": {
      const flags = body.recursive ? "-r" : "";
      const r = await sh(sb, `if [ -d ${sq(path)} ] && [ -z ${sq(flags)} ]; then rmdir ${sq(path)}; else rm ${flags} ${body.force ? "-f" : ""} ${sq(path)}; fi`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "canonical": {
      const r = await sh(sb, `readlink -e ${sq(path)}`);
      return r.exitCode === 0 && r.stdout.trim() ? okv(r.stdout.trim()) : fileErrFrom(r.stderr || "No such file", path);
    }
    case "truncate": {
      const size = Number(body.size);
      if (!Number.isSafeInteger(size) || size < 0) return ferr("invalid", "size 需为非负整数", path);
      const r = await sh(sb, `test -e ${sq(path)} || { echo 'No such file' >&2; exit 1; }; truncate -s ${size} -- ${sq(path)}`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "flush": {
      const r = await sh(sb, `test -e ${sq(path)} || { echo 'No such file' >&2; exit 1; }; sync -- ${sq(path)}`);
      return r.exitCode === 0 ? okv(undefined) : fileErrFrom(r.stderr, path);
    }
    case "scan":
      return scanOp(sb, body);
    case "absolute":
      return okv(path);
    case "join":
      return okv(absIn((Array.isArray(body.parts) ? body.parts : []).map(String).join("/")));
    case "tempDir": {
      const r = await sh(sb, `mktemp -d ${sq(`/tmp/${body.prefix ?? "tmp-"}XXXXXX`)}`);
      return r.exitCode === 0 ? okv(r.stdout.trim()) : fileErrFrom(r.stderr);
    }
    case "tempFile": {
      const r = await sh(sb, `mktemp ${sq(`/tmp/${body.prefix ?? ""}XXXXXX${body.suffix ?? ""}`)}`);
      return r.exitCode === 0 ? okv(r.stdout.trim()) : fileErrFrom(r.stderr);
    }
    default:
      throw Object.assign(new Error(`未知的 fs 操作：${body.op}`), { status: 400 });
  }
}

function btoaUtf8(s) {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function atobUtf8(b64) {
  const bin = atob(String(b64 ?? ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

/** find -name 的字面量匹配：转义通配符 */
const globLiteral = (name) => String(name).replace(/[\\*?[\]]/g, (c) => `\\${c}`);
const SCAN_FMT = `'%y|%s|%T@|%i|%p\\n'`;
const SCAN_KIND = { d: "directory", l: "symlink" };

/**
 * 监视用的快照（op: "scan"）：每个目标跟随符号链接（find -H）取自身，是目录时列出其下条目（recursive 时整棵树、
 * 不跟随下面的符号链接；exclude 的名字与隐藏条目剪掉）。一条 shell 命令完成；条目超过 maxEntries 时 truncated。
 */
async function scanOp(sb, body) {
  const max = Math.max(1, Math.min(Number(body.maxEntries) || 10_000, 100_000));
  const parts = [];
  for (const t of Array.isArray(body.targets) ? body.targets : []) {
    const p = sq(absIn(t?.path));
    const names = [...(t?.exclude?.hidden ? [".*"] : []), ...(Array.isArray(t?.exclude?.names) ? t.exclude.names.map(globLiteral) : [])];
    const prune = names.length ? `\\( ${names.map((n) => `-name ${sq(n)}`).join(" -o ")} \\) -prune -o` : "";
    const depth = t?.recursive ? "" : "-maxdepth 1";
    parts.push(`{ find -H ${p} -maxdepth 0 -printf ${SCAN_FMT}; if [ -d ${p} ]; then find -H ${p} -mindepth 1 ${depth} ${prune} -printf ${SCAN_FMT}; fi; } 2>/dev/null`);
  }
  if (!parts.length) return okv({ entries: [], truncated: false });
  const r = await sh(sb, `{ ${parts.join("; ")}; } | head -n ${max + 1}`);
  const lines = r.stdout.split("\n").filter(Boolean);
  const entries = lines.slice(0, max).map((line) => {
    const [y, size, mtime, ino, ...rest] = line.split("|");
    return { path: rest.join("|"), kind: SCAN_KIND[y] ?? "file", size: Number(size), mtimeMs: Math.round(Number(mtime) * 1000), ino: Number(ino) };
  });
  return okv({ entries, truncated: lines.length > max });
}

async function execOp(sb, body) {
  const argv = Array.isArray(body.argv) ? body.argv.map(String) : undefined;
  if (argv ? !argv.length : typeof body.command !== "string" || !body.command) throw Object.assign(new Error("command 缺失"), { status: 400 });
  // argv：参数逐个加引号后 exec，程序直接拿到原样参数（不经 shell 解析）
  const command = argv ? `exec ${argv.map(sq).join(" ")}` : body.command;
  const maxOut = Math.max(1, Number(body.maxOutputBytes) || MAX_OUT);
  const timeoutMs = body.timeout ? Number(body.timeout) * 1000 : 600_000;
  let r;
  try {
    r = await sh(sb, command, { cwd: body.cwd ? absIn(body.cwd) : HOME, env: body.env && typeof body.env === "object" ? body.env : undefined, timeout: timeoutMs });
  } catch (e) {
    const m = String(e?.message || e);
    return { ok: false, error: { code: /time ?out/i.test(m) ? "timeout" : "unknown", message: m } };
  }
  // exec 找不到程序：bash 报 not found / No such file 并以 127 退出
  if (argv && (r.exitCode === 127 || r.exitCode === 126) && /exec: .*(not found|No such file|Permission denied|cannot execute)/i.test(r.stderr)) {
    return { ok: false, error: { code: "spawn_error", message: r.stderr.trim() } };
  }
  let spillPath;
  const spill = body.spill && typeof body.spill === "object" ? body.spill : undefined;
  if (spill) {
    const all = `${r.stdout}${r.stderr}`;
    const bytes = new TextEncoder().encode(all).length;
    const lines = all.split("\n").length - 1;
    if (bytes > (Number(spill.afterBytes) || Infinity) || lines > (Number(spill.afterLines) || Infinity)) {
      const p = `/tmp/output-${crypto.randomUUID()}.log`;
      try {
        await sb.writeFile(p, btoaUtf8(all), { encoding: "base64" });
        spillPath = p;
      } catch {
        /* 落盘失败不影响命令结果 */
      }
    }
  }
  const so = tail(r.stdout, maxOut);
  const se = tail(r.stderr, maxOut);
  return okv({
    exitCode: r.exitCode,
    stdout: so.text,
    stderr: se.text,
    truncated: so.truncated || se.truncated,
    omitted: { stdout: so.omitted, stderr: se.omitted },
    ...(spillPath ? { spillPath } : {}),
  });
}

/** 处理一个 /env 请求；不是 /env/* 的路径返回 null（交给 Worker 的其他逻辑，例如预览代理）。 */
const PREVIEW_PATH = /^\/previews\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/(\d{4,5})(\/.*)?$/;

/**
 * 路径形式的预览路由：/previews/<沙箱>/<端口>/x → {id, port, path:"/x"}（path 为 null 表示要补斜杠重定向）。
 * 页面里以 / 开头的绝对路径（Vite 开发服务器的 /@vite/client、/src/main.ts，构建产物的 /assets/…）丢了前缀，
 * 按同源 Referer 回到所属沙箱；/env 协议请求从不按 Referer 路由。不是预览请求返回 undefined。
 */
/**
 * 预览页面的出网限制（安全复审 O）：预览里的应用经 Kumi SDK（宿主页面的 postMessage 通道，不走网络）拿到的是打开预览的人的数据；
 * 浏览器里只许连回预览自己的源（connect-src 'self'：fetch / XHR / WebSocket / EventSource / sendBeacon），不能直接发到别的站点。
 * 用 append：应用自己设的 CSP 照样生效（多条策略同时生效，取交集）。只加在 HTML 文档上；101（WebSocket 升级）原样返回。
 * 注意：同源的服务端（沙箱里的进程）能访问外网，这一条拦不住「先发给自己的服务、再由服务转出去」（docs/SANDBOX.md）。
 */
export const PREVIEW_CSP = "connect-src 'self'";
export function withPreviewPolicy(res) {
  if (!res || res.status === 101 || res.webSocket) return res;
  const type = res.headers.get("content-type") || "";
  if (!/text\/html/i.test(type)) return res;
  const headers = new Headers(res.headers);
  headers.append("Content-Security-Policy", PREVIEW_CSP);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function previewTargetOf(url, referer) {
  const m = PREVIEW_PATH.exec(url.pathname);
  if (m) return { id: m[1], port: Number(m[2]), path: m[3] ?? null };
  if (!referer || url.pathname === "/env" || url.pathname.startsWith("/env/")) return undefined;
  let ref;
  try {
    ref = new URL(referer);
  } catch {
    return undefined;
  }
  if (ref.origin !== url.origin) return undefined;
  const r = PREVIEW_PATH.exec(ref.pathname);
  return r ? { id: r[1], port: Number(r[2]), path: url.pathname } : undefined;
}

export async function handleEnvRequest(request, deps) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/env/")) return null;
  if (request.method !== "POST") return json(405, { error: "只接受 POST" });
  if (deps.token) {
    const got = (request.headers.get("authorization") || "").replace(/^Bearer /, "");
    if (got.length !== deps.token.length || got !== deps.token) return json(401, { error: "认证失败" });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: "请求正文非法" });
  }
  try {
    if (url.pathname === "/env/keepalive") {
      // 按 key 找沙箱（与 /env/open 同一规则），但不经过 open：open 会在容器里 mkdir，等于拉起容器
      const id = sandboxIdOf(body.key);
      if (!id) return json(400, { error: "key 非法" });
      const sb = deps.getSandbox(id);
      if (typeof sb.keepalive !== "function") return json(501, { error: "这个执行服务不支持续期" });
      const r = await sb.keepalive();
      return json(200, { status: r?.status === "alive" ? "alive" : "gone", timeoutApplied: !!r?.timeoutApplied });
    }
    if (url.pathname === "/env/open") {
      const base = sandboxIdOf(body.key);
      if (!base) return json(400, { error: "key 非法" });
      const offline = body.offline === true;
      const id = offline ? offlineIdOf(base) : base;
      const sb = deps.getSandbox(id);
      // 工作目录可能还不存在（镜像没建）：在 / 下创建，不能以它自己为 cwd
      const mk = await sh(sb, `mkdir -p ${HOME}`, { cwd: "/" });
      if (mk.exitCode !== 0) return json(500, { error: `创建工作目录失败：${mk.stderr}` });
      // 回应里确认 offline：Kumi 据此确认拿到的是离线沙箱（旧版桥接不认这个参数）
      return json(200, { envId: id, cwd: HOME, ...(offline ? { offline: true } : {}) });
    }
    const id = String(body.envId || "");
    if (!isEnvId(id)) return json(404, { error: "envId 不存在" });
    const sb = deps.getSandbox(id);
    switch (url.pathname) {
      case "/env/close":
        if (body.destroy === true && typeof sb.destroy === "function") await sb.destroy();
        return json(200, { ok: true });
      case "/env/fs":
        return json(200, await fsOp(sb, body));
      case "/env/exec":
        return json(200, await execOp(sb, body));
      case "/env/expose": {
        if (isOfflineId(id)) return json(400, { error: "离线沙箱不能开预览" });
        const port = Number(body.port);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) return json(400, { error: "port 需为 1024–65535 的整数" });
        if (typeof deps.previewUrl !== "function") return json(501, { error: "这个执行服务不支持端口预览" });
        return json(200, { url: String(deps.previewUrl(id, port)).replace(/\/?$/, "/") });
      }
      default:
        return json(404, { error: `未知路径 ${url.pathname}` });
    }
  } catch (e) {
    return json(e?.status || 500, { error: String(e?.message || e) });
  }
}
