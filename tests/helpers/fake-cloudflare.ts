/**
 * 假 Cloudflare API（Workers for Platforms 发布用到的四个端点），按官方文档的请求格式校验并记录调用：
 *   POST /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s/assets-upload-session  {manifest}
 *   POST /accounts/:a/workers/assets/upload?base64=true   (Bearer 上传 JWT，multipart：字段名 = hash，值 = base64 内容)
 *   PUT  /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s   (multipart：metadata + 模块)
 *   DELETE /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s
 * 发布后的脚本按资产清单在内存里"上线"，fetchApp(script, path) 模拟 dispatch 之后的访问。
 */
import { createServer, type Server } from "node:http";

export type FakeCf = {
  base: string;
  /** 接下来 n 个请求直接断开连接（模拟网络抖动） */
  dropNext(n: number): void;
  /** 接下来 n 个请求返回 HTTP status（模拟 429 限流 / 5xx），可带响应头（如 Retry-After） */
  failNext(n: number, status: number, headers?: Record<string, string>): void;
  calls: { method: string; path: string }[];
  scripts: Map<string, { metadata: any; modules: Record<string, string>; assets: Record<string, Buffer> }>;
  fetchApp(script: string, path: string): { status: number; body: string } | undefined;
  close(): Promise<void>;
};

function parseMultipart(body: Buffer, contentType: string): { name: string; filename?: string; type?: string; data: Buffer }[] {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!m) throw new Error("multipart 缺 boundary");
  const boundary = Buffer.from("--" + (m[1] || m[2]));
  const parts: { name: string; filename?: string; type?: string; data: Buffer }[] = [];
  let pos = body.indexOf(boundary);
  while (pos >= 0) {
    const start = pos + boundary.length;
    if (body.slice(start, start + 2).toString() === "--") break;
    const next = body.indexOf(boundary, start);
    const chunk = body.slice(start + 2, next - 2);
    const sep = chunk.indexOf("\r\n\r\n");
    const head = chunk.slice(0, sep).toString();
    const data = chunk.slice(sep + 4);
    const name = /name="([^"]+)"/.exec(head)?.[1] ?? "";
    const filename = /filename="([^"]+)"/.exec(head)?.[1];
    const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
    parts.push({ name, filename, type, data });
    pos = next;
  }
  return parts;
}

export async function startFakeCloudflare(o: { token: string; accountId: string; namespace: string }): Promise<FakeCf> {
  const calls: FakeCf["calls"] = [];
  const scripts: FakeCf["scripts"] = new Map();
  const sessions = new Map<string, { script: string; manifest: Record<string, { hash: string; size: number }> }>();
  const uploaded = new Map<string, Buffer>();
  const completions = new Map<string, string>();
  let seq = 0;
  const ok = (res: any, result: unknown) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: true, errors: [], messages: [], result }));
  };
  const bad = (res: any, status: number, message: string) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: false, errors: [{ code: status, message }], messages: [], result: null }));
  };
  let drops = 0;
  let fails = { n: 0, status: 500, headers: {} as Record<string, string> };
  const server: Server = createServer(async (req, res) => {
    // 模拟网络层断开（实测本机到 api.cloudflare.com 偶发 fetch failed）：不回任何响应直接断开
    if (drops > 0) {
      drops--;
      req.socket.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, "http://x");
    calls.push({ method: req.method!, path: url.pathname });
    if (fails.n > 0) {
      fails.n--;
      res.writeHead(fails.status, { "content-type": "application/json", ...fails.headers });
      res.end(JSON.stringify({ success: false, errors: [{ code: fails.status, message: "模拟的错误" }], messages: [], result: null }));
      return;
    }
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
      for (const [p, f] of Object.entries<any>(manifest)) {
        if (!p.startsWith("/")) return bad(res, 400, `路径要以 / 开头：${p}`);
        if (!/^[a-f0-9]{32}$/.test(f.hash) || typeof f.size !== "number") return bad(res, 400, `清单项不合法：${p}`);
      }
      const jwt = `upload-${++seq}`;
      sessions.set(jwt, { script: sm[1], manifest });
      const missing = [...new Set(Object.values<any>(manifest).map((f) => f.hash))].filter((h) => !uploaded.has(h));
      // 文档：所有文件都已上传过时不返回 bucket，会话 JWT 本身就是完成令牌
      if (!missing.length) completions.set(jwt, jwt);
      return ok(res, { jwt, buckets: missing.length ? [missing] : [] });
    }
    if (sm && !sm[2] && req.method === "PUT") {
      const parts = parseMultipart(body, String(req.headers["content-type"]));
      const meta = parts.find((p) => p.name === "metadata");
      if (!meta) return bad(res, 400, "缺 metadata");
      const metadata = JSON.parse(meta.data.toString());
      const modules: Record<string, string> = {};
      for (const p of parts) if (p.name !== "metadata") modules[p.name] = p.data.toString();
      if (!modules[metadata.main_module]) return bad(res, 400, "main_module 不在上传的模块里");
      const assets: Record<string, Buffer> = {};
      if (metadata.assets !== undefined) {
        const sessionJwt = completions.get(metadata.assets?.jwt);
        if (!sessionJwt) return bad(res, 400, "assets.jwt 不是有效的完成令牌");
        const manifest = sessions.get(sessionJwt)!.manifest;
        for (const [p, f] of Object.entries(manifest)) assets[p] = uploaded.get(f.hash)!;
      }
      scripts.set(sm[1], { metadata, modules, assets });
      return ok(res, { id: sm[1] });
    }
    if (sm && !sm[2] && req.method === "DELETE") {
      if (!scripts.delete(sm[1])) return bad(res, 404, "Worker not found");
      return ok(res, null);
    }
    bad(res, 404, `未知端点 ${req.method} ${url.pathname}`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${(server.address() as any).port}/client/v4`,
    dropNext(n: number) {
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
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
