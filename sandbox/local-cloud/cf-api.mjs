/**
 * 本地模拟的 Cloudflare API（**仅限开发机与测试**）：Kumi 应用发布用到的四个 Workers for Platforms 端点，按官方文档的请求格式校验：
 *   POST /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s/assets-upload-session  {manifest}
 *   POST /accounts/:a/workers/assets/upload?base64=true   (Bearer 上传 JWT，multipart：字段名 = hash，值 = base64 内容)
 *   PUT  /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s   (multipart：metadata + 模块)
 *   DELETE /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s
 * Kumi 把 CF_API_BASE 指向它（生产环境设置 CF_API_BASE 会拒绝启动，server/config.ts）。
 *
 * 上线的脚本放在内存的 scripts 里；给了 dir 时同时落盘（<dir>/<脚本>/metadata.json、modules/、assets/），重启后还在，
 * 本地边缘（edge.mjs）从这里取脚本在 workerd 里运行。tests/helpers/fake-cloudflare.ts 复用它（测试另用 dropNext / failNext 模拟网络问题）。
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** 应用名 / 脚本名：与分发 Worker 认的一致（小写字母、数字、连字符） */
const SCRIPT = /^[a-z0-9-]{1,63}$/;

function parseMultipart(body, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) throw new Error("multipart 缺 boundary");
  const boundary = Buffer.from("--" + (m[1] || m[2]));
  const parts = [];
  let pos = body.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length;
    if (body.subarray(start, start + 2).toString() === "--") break;
    const next = body.indexOf(boundary, start);
    if (next < 0) break;
    const chunk = body.subarray(start + 2, next - 2);
    const sep = chunk.indexOf("\r\n\r\n");
    const head = chunk.subarray(0, sep).toString();
    const data = chunk.subarray(sep + 4);
    const name = /name="([^"]+)"/.exec(head)?.[1] ?? "";
    const filename = /filename="([^"]+)"/.exec(head)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    parts.push({ name, filename, type, data });
    pos = next;
  }
  return parts;
}

/** 资产路径 → 落盘的相对路径（去掉开头的 /，拒绝 .. 段） */
const assetFile = (p) => {
  const rel = p.replace(/^\/+/, "");
  if (!rel || rel.split("/").some((s) => s === ".." || s === "." || s === "")) return undefined;
  return rel;
};

function saveScript(dir, name, s) {
  const root = join(dir, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "modules"), { recursive: true });
  for (const [file, code] of Object.entries(s.modules)) writeFileSync(join(root, "modules", file), code);
  for (const [p, data] of Object.entries(s.assets)) {
    const rel = assetFile(p);
    if (!rel) continue;
    const f = join(root, "assets", rel);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, data);
  }
  // metadata 最后写：读的一方以它为准，写到一半的目录不算上线
  writeFileSync(join(root, "metadata.json"), JSON.stringify(s.metadata));
}

function loadScripts(dir) {
  const out = new Map();
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const root = join(dir, name);
    if (!SCRIPT.test(name) || !existsSync(join(root, "metadata.json"))) continue;
    const metadata = JSON.parse(readFileSync(join(root, "metadata.json"), "utf8"));
    const modules = {};
    for (const f of existsSync(join(root, "modules")) ? readdirSync(join(root, "modules")) : []) modules[f] = readFileSync(join(root, "modules", f), "utf8");
    const assets = {};
    const walk = (d, prefix) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name), `${prefix}/${e.name}`);
        else assets[`${prefix}/${e.name}`] = readFileSync(join(d, e.name));
      }
    };
    if (existsSync(join(root, "assets"))) walk(join(root, "assets"), "");
    out.set(name, { metadata, modules, assets });
  }
  return out;
}

/**
 * @param {{ token: string; accountId: string; namespace: string; dir?: string; port?: number; onChange?: (script: string) => void | Promise<void> }} o
 */
export async function startFakeCloudflare(o) {
  const calls = [];
  const scripts = o.dir ? loadScripts(o.dir) : new Map();
  const sessions = new Map();
  const uploaded = new Map();
  const completions = new Map();
  let seq = 0;
  const ok = (res, result) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: true, errors: [], messages: [], result }));
  };
  const bad = (res, status, message) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        success: false,
        errors: [{ code: status, message }],
        messages: [],
        result: null,
      }),
    );
  };
  const changed = async (name) => {
    if (o.dir) {
      const s = scripts.get(name);
      if (s) saveScript(o.dir, name, s);
      else rmSync(join(o.dir, name), { recursive: true, force: true });
    }
    await o.onChange?.(name);
  };
  let drops = 0;
  let fails = { n: 0, status: 500, headers: {} };
  const server = createServer(async (req, res) => {
    // 模拟网络层断开（实测本机到 api.cloudflare.com 偶发 fetch failed）：不回任何响应直接断开
    if (drops > 0) {
      drops--;
      req.socket.destroy();
      return;
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, "http://x");
    calls.push({ method: req.method, path: url.pathname });
    if (fails.n > 0) {
      fails.n--;
      res.writeHead(fails.status, {
        "content-type": "application/json",
        ...fails.headers,
      });
      res.end(
        JSON.stringify({
          success: false,
          errors: [{ code: fails.status, message: "模拟的错误" }],
          messages: [],
          result: null,
        }),
      );
      return;
    }
    try {
      const auth = String(req.headers.authorization ?? "");
      const prefix = `/client/v4/accounts/${o.accountId}`;
      const scriptPath = new RegExp(`^${prefix}/workers/dispatch/namespaces/${o.namespace}/scripts/([a-z0-9-]+)(/assets-upload-session)?$`);
      const sm = scriptPath.exec(url.pathname);
      if (url.pathname === `${prefix}/workers/assets/upload`) {
        const jwt = auth.replace(/^Bearer /, "");
        const session = sessions.get(jwt);
        if (!session) return bad(res, 401, "上传 JWT 无效");
        if (url.searchParams.get("base64") !== "true") return bad(res, 400, "需要 base64=true");
        for (const p of parseMultipart(body, String(req.headers["content-type"]))) {
          if (!/^[a-f0-9]{32}$/.test(p.name)) return bad(res, 400, `非法 hash 字段 ${p.name}`);
          uploaded.set(p.name, Buffer.from(p.data.toString(), "base64"));
        }
        const all = Object.values(session.manifest).every((f) => uploaded.has(f.hash));
        if (!all) return ok(res, {});
        const completion = `completion-${++seq}`;
        completions.set(completion, jwt);
        return ok(res, { jwt: completion });
      }
      if (auth !== `Bearer ${o.token}`) return bad(res, 401, "Authentication error");
      if (sm && sm[2] && req.method === "POST") {
        const { manifest } = JSON.parse(body.toString());
        for (const [p, f] of Object.entries(manifest)) {
          if (!p.startsWith("/")) return bad(res, 400, `路径要以 / 开头：${p}`);
          if (!/^[a-f0-9]{32}$/.test(f.hash) || typeof f.size !== "number") return bad(res, 400, `清单项不合法：${p}`);
        }
        const jwt = `upload-${++seq}`;
        sessions.set(jwt, { script: sm[1], manifest });
        const missing = [...new Set(Object.values(manifest).map((f) => f.hash))].filter((h) => !uploaded.has(h));
        // 文档：所有文件都已上传过时不返回 bucket，会话 JWT 本身就是完成令牌
        if (!missing.length) completions.set(jwt, jwt);
        return ok(res, { jwt, buckets: missing.length ? [missing] : [] });
      }
      if (sm && !sm[2] && req.method === "PUT") {
        const parts = parseMultipart(body, String(req.headers["content-type"]));
        const meta = parts.find((p) => p.name === "metadata");
        if (!meta) return bad(res, 400, "缺 metadata");
        const metadata = JSON.parse(meta.data.toString());
        const modules = {};
        for (const p of parts) if (p.name !== "metadata") modules[p.name] = p.data.toString();
        if (!modules[metadata.main_module]) return bad(res, 400, "main_module 不在上传的模块里");
        if (Object.keys(modules).some((f) => !/^[A-Za-z0-9_.-]+$/.test(f) || f.startsWith("."))) return bad(res, 400, "模块名不合法");
        const assets = {};
        if (metadata.assets !== undefined) {
          const sessionJwt = completions.get(metadata.assets?.jwt);
          if (!sessionJwt) return bad(res, 400, "assets.jwt 不是有效的完成令牌");
          const manifest = sessions.get(sessionJwt).manifest;
          for (const [p, f] of Object.entries(manifest)) assets[p] = uploaded.get(f.hash);
        }
        scripts.set(sm[1], { metadata, modules, assets });
        await changed(sm[1]);
        return ok(res, { id: sm[1] });
      }
      if (sm && !sm[2] && req.method === "DELETE") {
        if (!scripts.delete(sm[1])) return bad(res, 404, "Worker not found");
        await changed(sm[1]);
        return ok(res, null);
      }
      bad(res, 404, `未知端点 ${req.method} ${url.pathname}`);
    } catch (e) {
      bad(res, 500, String(e?.message || e));
    }
  });
  await new Promise((r) => server.listen(o.port ?? 0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${server.address().port}/client/v4`,
    dropNext(n) {
      drops = n;
    },
    failNext(n, status, headers = {}) {
      fails = { n, status, headers };
    },
    calls,
    scripts,
    fetchApp(script, path) {
      const s = scripts.get(script);
      if (!s) return undefined;
      if (!s.metadata.assets) {
        const m = /status:\s*(\d{3})/.exec(s.modules[s.metadata.main_module] ?? "");
        return { status: m ? Number(m[1]) : 500, body: "" };
      }
      const p = path.endsWith("/") ? path + "index.html" : path;
      const hit = s.assets[p] ?? (s.metadata.assets?.config?.not_found_handling === "single-page-application" ? s.assets["/index.html"] : undefined);
      return hit ? { status: 200, body: hit.toString() } : { status: 404, body: "" };
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
