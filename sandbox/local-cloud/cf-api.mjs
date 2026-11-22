/**
 * 本地模拟的 Cloudflare API（**仅限开发机与测试**）：Kumi 应用发布用到的四个 Workers for Platforms 端点，按官方文档的请求格式校验：
 *   POST /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s/assets-upload-session  {manifest}
 *   POST /accounts/:a/workers/assets/upload?base64=true   (Bearer 上传 JWT，multipart：字段名 = hash，值 = base64 内容)
 *   PUT  /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s   (multipart：metadata + 模块)
 *   DELETE /accounts/:a/workers/dispatch/namespaces/:ns/scripts/:s
 * 客户自定义域名（docs/superpowers/specs/2026-11-22-domains.md §4.3）另模拟 Cloudflare for SaaS 与 Workers KV：
 *   POST/GET /zones/:zone/custom_hostnames（GET 支持 ?hostname= 包含匹配、?hostname.exact= 精确匹配、?id=、per_page ≤ 1000 / page）
 *   GET/PATCH/DELETE /zones/:zone/custom_hostnames/:id（PATCH 带 ssl = 重新验证）
 *   PUT/GET/DELETE /zones/:zone/custom_hostnames/fallback_origin
 *   PUT/GET/DELETE /accounts/:a/storage/kv/namespaces/:ns/values/:key（GET 回原文，不是 JSON 信封；PUT 支持 multipart value + metadata）
 *   GET /accounts/:a/storage/kv/namespaces/:ns/keys?prefix=&limit=&cursor=（键名 + metadata，按名排序，cursor 翻页）
 *   GET /accounts/:a/storage/kv/namespaces/:ns/metadata/:key（一个键的 metadata，没有这个键 404）
 *   GET /accounts/:a/workers/scripts/:name/settings（分发 Worker 的 bindings，对账检查 DOMAINS 绑定用；选项 dispatchWorker / dispatchBindings）
 * 主机名状态：默认建后 activateAfterMs（5 秒）证书与主机名一起变 active；LOCAL_CLOUD_HOSTNAME_MODE=pending|failed|taken|active|caa
 * （或选项 hostnameMode）整体改走某个分支，主机名第一段的前缀 fail- / taken- / caa- 只让这一个主机名走失败分支。
 * taken 照官方行为：多家 SaaS 可以同时持有同名主机名，建会成功，只是 CNAME 指向别家，一直停在 pending，
 * verification_errors 为 "custom hostname does not CNAME to this zone."（本区已有同名才回 1406）。
 * 预验证（ssl.method = "txt"，官方「Pre-validation」与「TXT」证书验证页）：建好时回 ownership_verification（_cf-custom-hostname.<主机> = 值）、
 * ssl.validation_records 先为空（官方：可能短暂为空，几秒后再 GET），之后的 GET 给 [{ txt_name: "_acme-challenge.<主机>", txt_value }]；
 * 假 DNS 文件（选项 dnsFile 或 KUMI_FAKE_DNS_FILE，与 server/domains/dns.ts 同一份）里出现这两条 TXT 时主机名 / 证书各自变 active，不需要 CNAME；
 * 第一段前缀 o2o- 模拟主机名在客户自己的 Cloudflare 区里（官方：预验证不支持）：TXT 不生效，verification_errors 是官方那句
 * "None of the A or AAAA records are owned by this account and the pre-generated ownership validation token was not found."，
 * CNAME 指到 CF_SAAS_CNAME_TARGET（选项 cnameTarget）后才按实时验证变 active。PATCH 重新验证时证书 TXT 的值换新（官方：记录在每次签发间可能变）。
 * Kumi 把 CF_API_BASE 指向它（生产环境设置 CF_API_BASE 会拒绝启动，server/config.ts）。
 *
 * 上线的脚本放在内存的 scripts 里；给了 dir 时同时落盘（<dir>/<脚本>/metadata.json、modules/、assets/），重启后还在，
 * 本地边缘（edge.mjs）从这里取脚本在 workerd 里运行。tests/helpers/fake-cloudflare.ts 复用它（测试另用 dropNext / failNext 模拟网络问题）。
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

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


/** 主机名的模拟分支（模块注释）：第一段前缀优先，其次整体模式 */
const HOSTNAME_MODES = new Set(["auto", "active", "pending", "failed", "taken", "caa"]);
function hostnameModeOf(hostname, mode) {
  const first = hostname.split(".")[0];
  if (first.startsWith("fail-")) return "failed";
  if (first.startsWith("taken-")) return "taken";
  if (first.startsWith("caa-")) return "caa";
  return HOSTNAME_MODES.has(mode) ? mode : "auto";
}
/** 官方对 hostname 的基本校验（不合法回 1407）：小写字母数字连字符、至少两段、≤ 253 */
const HOSTNAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/;

function readJson(file, fallback) {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2));
}

/**
 * @param {{
 *   token: string; accountId: string; namespace: string; dir?: string; port?: number; onChange?: (script: string) => void | Promise<void>;
 *   zoneId?: string;          // SaaS 区 id（缺省 local-saas）
 *   kvNamespace?: string;     // 路径表 KV 命名空间 id（缺省 kumi-domains-local）
 *   stateDir?: string;        // 给了就把自定义主机名与 KV 落盘到 <stateDir>/hostnames.json、kv.json，重启后还在
 *   hostnameMode?: string;    // 缺省读 LOCAL_CLOUD_HOSTNAME_MODE
 *   activateAfterMs?: number; // 建 / 重新验证后多久出结果（缺省 5000）
 *   dispatchWorker?: string;  // 分发 Worker 的脚本名（缺省 kumi-dispatch）
 *   dispatchBindings?: any[] | null; // 它的 bindings（缺省绑着 DOMAINS → kvNamespace；null = 脚本不存在）
 *   dnsFile?: string;          // 假 DNS 文件（缺省 KUMI_FAKE_DNS_FILE）：预验证按它判断两条 TXT
 *   cnameTarget?: string;      // CNAME 目标（缺省 CF_SAAS_CNAME_TARGET）：o2o- 主机名按它判断实时验证
 * }} o
 */
export async function startFakeCloudflare(o) {
  const calls = [];
  const scripts = o.dir ? loadScripts(o.dir) : new Map();
  const sessions = new Map();
  const uploaded = new Map();
  const completions = new Map();
  let seq = 0;
  const ok = (res, result, extra = {}) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ success: true, errors: [], messages: [], result, ...extra }));
  };
  const bad = (res, status, message, code = status) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        success: false,
        errors: [{ code, message }],
        messages: [],
        result: null,
      }),
    );
  };

  // ── Cloudflare for SaaS 自定义主机名 + Workers KV（客户自定义域名）──
  const zoneId = o.zoneId ?? "local-saas";
  const kvNamespace = o.kvNamespace ?? "kumi-domains-local";
  const activateAfterMs = o.activateAfterMs ?? 5000;
  let hostnameMode = o.hostnameMode ?? process.env.LOCAL_CLOUD_HOSTNAME_MODE ?? "auto";
  const hostnamesFile = o.stateDir ? join(o.stateDir, "hostnames.json") : undefined;
  const kvFile = o.stateDir ? join(o.stateDir, "kv.json") : undefined;
  /** 主机名 → 记录（id、模式、出结果的时间、人为覆盖的状态） */
  const hostnames = new Map();
  for (const h of hostnamesFile ? readJson(hostnamesFile, { hostnames: [] }).hostnames ?? [] : []) hostnames.set(h.hostname, h);
  let fallbackOrigin = hostnamesFile ? (readJson(hostnamesFile, {}).fallbackOrigin ?? null) : null;
  /** 命名空间 → 键 → { value: Buffer, metadata }（落盘时值存 utf8 原文） */
  const kv = new Map();
  for (const [ns, entries] of Object.entries(kvFile ? readJson(kvFile, {}) : {}))
    kv.set(ns, new Map(Object.entries(entries).map(([k, e]) => [k, { value: Buffer.from(String(e?.value ?? ""), "utf8"), metadata: e?.metadata ?? null }])));
  const dispatchWorker = o.dispatchWorker ?? "kumi-dispatch";
  let dispatchBindings = o.dispatchBindings !== undefined ? o.dispatchBindings : [{ type: "kv_namespace", name: "DOMAINS", namespace_id: kvNamespace }];
  const saveHostnames = () => hostnamesFile && writeJson(hostnamesFile, { fallbackOrigin, hostnames: [...hostnames.values()] });
  const saveKv = () => {
    if (!kvFile) return;
    const out = {};
    // 原文存（路径表是 JSON 文本，本地调试时可以直接看 / 手改；本地云不存二进制值）
    for (const [ns, m] of kv) out[ns] = Object.fromEntries([...m].map(([k, e]) => [k, { value: e.value.toString("utf8"), metadata: e.metadata }]));
    writeJson(kvFile, out);
  };
  const hostnameById = (id) => [...hostnames.values()].find((h) => h.id === id);
  const dnsFile = o.dnsFile ?? process.env.KUMI_FAKE_DNS_FILE;
  const readDns = () => (dnsFile ? readJson(dnsFile, {}) : {});
  const cnameTarget = () => String(o.cnameTarget ?? process.env.CF_SAAS_CNAME_TARGET ?? "").toLowerCase();
  /** 预验证（txt）的状态：按假 DNS 里的两条 TXT 推算（客户自己的 Cloudflare 区 o2o- 只认 CNAME 实时验证） */
  const txtState = (h) => {
    const dns = readDns();
    const has = (name, value) => Array.isArray(dns[name]?.txt) && dns[name].txt.includes(value);
    const o2o = h.hostname.split(".")[0].startsWith("o2o-");
    const cnamed = !!cnameTarget() && dns[h.hostname]?.cname === cnameTarget() && Date.now() >= h.readyAt;
    const owner = o2o ? cnamed : has(`_cf-custom-hostname.${h.hostname}`, h.id) || cnamed;
    const ssl = owner && has(`_acme-challenge.${h.hostname}`, h.sslToken);
    return { owner, ssl, o2o };
  };
  /** 按官方返回结构渲染（状态在读的时候按时间推算：建 / 重新验证后 activateAfterMs 出结果） */
  const renderHostname = (h, fresh = false) => {
    const ready = Date.now() >= h.readyAt;
    let status = "pending";
    let sslStatus = "pending_validation";
    let validationErrors;
    let verificationError = "custom hostname does not CNAME to this zone.";
    const txt = h.ssl.method === "txt";
    if (txt && !h.sslToken) h.sslToken = randomUUID().replaceAll("-", "");
    if (h.override) {
      status = h.override.status ?? status;
      sslStatus = h.override.sslStatus ?? sslStatus;
      validationErrors = h.override.validationErrors;
    } else if (txt && (h.mode === "auto" || h.mode === "taken")) {
      // 预验证：多家 SaaS 可以同时持有同名主机名（官方），别家占着（taken）也照样按 TXT 生效
      const st = txtState(h);
      if (st.owner) status = "active";
      if (st.ssl) sslStatus = "active";
      if (st.o2o) verificationError = "None of the A or AAAA records are owned by this account and the pre-generated ownership validation token was not found.";
    } else if (h.mode === "active" || (h.mode === "auto" && ready)) {
      status = "active";
      sslStatus = "active";
    } else if (h.mode === "failed" && ready) {
      sslStatus = "validation_timed_out";
      validationErrors = [{ message: "Timed out validating the certificate (simulated)" }];
    } else if (h.mode === "taken") {
      // 一直 pending（CNAME 指向别家），verification_errors 见下
    } else if (h.mode === "caa" && ready) {
      validationErrors = [{ message: "caa_error: CAA records on the domain do not allow the certificate authority to issue (simulated)" }];
    }
    return {
      id: h.id,
      hostname: h.hostname,
      status,
      ssl: {
        id: h.sslId,
        type: "dv",
        method: h.ssl.method,
        status: sslStatus,
        settings: h.ssl.settings ?? {},
        ...(validationErrors ? { validation_errors: validationErrors } : {}),
        ...(txt ? { validation_records: fresh || sslStatus === "active" ? [] : [{ txt_name: `_acme-challenge.${h.hostname}`, txt_value: h.sslToken, status: "pending" }] } : {}),
      },
      ownership_verification: { type: "txt", name: `_cf-custom-hostname.${h.hostname}`, value: h.id },
      ownership_verification_http: { http_url: `http://${h.hostname}/.well-known/cf-custom-hostname-challenge/${h.id}`, http_body: h.id },
      ...(status === "pending" ? { verification_errors: [verificationError] } : {}),
      created_at: h.created_at,
    };
  };
  const sslOf = (body) => {
    const ssl = body?.ssl;
    if (!ssl || typeof ssl !== "object") return undefined;
    if (!["http", "txt", "email"].includes(ssl.method) || ssl.type !== "dv") return undefined;
    return { method: ssl.method, settings: ssl.settings ?? {} };
  };
  const handleHostnames = async (req, res, url, body, id) => {
    if (id === "fallback_origin") {
      if (req.method === "PUT") {
        const origin = JSON.parse(body.toString() || "{}").origin;
        if (typeof origin !== "string" || !HOSTNAME.test(origin)) return bad(res, 400, "origin 不合法", 1400);
        const t = new Date().toISOString();
        fallbackOrigin = { origin, status: "active", created_at: fallbackOrigin?.created_at ?? t, updated_at: t };
        saveHostnames();
        return ok(res, fallbackOrigin);
      }
      if (req.method === "GET") return fallbackOrigin ? ok(res, fallbackOrigin) : bad(res, 404, "No fallback origin found", 1551);
      if (req.method === "DELETE") {
        fallbackOrigin = null;
        saveHostnames();
        return ok(res, { id: zoneId });
      }
      return bad(res, 405, "Method not allowed", 10000);
    }
    if (!id && req.method === "POST") {
      const json = JSON.parse(body.toString() || "{}");
      const hostname = typeof json.hostname === "string" ? json.hostname : "";
      if (!HOSTNAME.test(hostname)) return bad(res, 400, "Invalid custom hostname.", 1407);
      const ssl = sslOf(json);
      if (!ssl) return bad(res, 400, "ssl.method 与 ssl.type 不合法（需要 http/txt/email 与 dv）", 1400);
      const mode = hostnameModeOf(hostname, hostnameMode);
      // 本区已有同名回 1406；别家 SaaS 持有同名不影响建（taken 分支建成功后一直 pending）
      if (hostnames.has(hostname)) return bad(res, 409, "Duplicate custom hostname found.", 1406);
      const h = { id: randomUUID(), sslId: randomUUID(), hostname, mode, ssl, readyAt: Date.now() + activateAfterMs, created_at: new Date().toISOString(), ...(ssl.method === "txt" ? { sslToken: randomUUID().replaceAll("-", "") } : {}) };
      hostnames.set(hostname, h);
      saveHostnames();
      return ok(res, renderHostname(h, true));
    }
    if (!id && req.method === "GET") {
      const q = url.searchParams.get("hostname");
      const exact = url.searchParams.get("hostname.exact");
      const qid = url.searchParams.get("id");
      const all = [...hostnames.values()].filter(
        (h) => (q ? h.hostname.includes(q.toLowerCase()) : true) && (exact ? h.hostname === exact.toLowerCase() : true) && (qid ? h.id === qid : true),
      );
      const perPage = Math.min(1000, Math.max(5, Number(url.searchParams.get("per_page")) || 20));
      const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
      const items = all.slice((page - 1) * perPage, page * perPage).map(renderHostname);
      return ok(res, items, { result_info: { page, per_page: perPage, count: items.length, total_count: all.length, total_pages: Math.max(1, Math.ceil(all.length / perPage)) } });
    }
    const h = id ? hostnameById(id) : undefined;
    if (id && !h) return bad(res, 404, "The custom hostname was not found.", 1436);
    if (h && req.method === "GET") return ok(res, renderHostname(h));
    if (h && req.method === "PATCH") {
      const ssl = sslOf(JSON.parse(body.toString() || "{}"));
      if (!ssl) return bad(res, 400, "ssl.method 与 ssl.type 不合法（需要 http/txt/email 与 dv）", 1400);
      // 重新验证：清掉人为覆盖的状态，重新计时（失败分支的主机名到时仍然失败）
      Object.assign(h, { ssl, override: undefined, readyAt: Date.now() + activateAfterMs, sslToken: ssl.method === "txt" ? randomUUID().replaceAll("-", "") : undefined });
      saveHostnames();
      return ok(res, renderHostname(h));
    }
    if (h && req.method === "DELETE") {
      hostnames.delete(h.hostname);
      saveHostnames();
      return ok(res, { id: h.id });
    }
    return bad(res, 405, "Method not allowed", 10000);
  };
  /** 测试：KV 写入的延迟（毫秒），让并发写的时间窗口重叠（tests/domains-routes.test.ts 双节点用例） */
  let kvWriteDelayMs = 0;
  const handleKv = async (req, res, body, ns, rawKey) => {
    if (ns !== kvNamespace) return bad(res, 404, "namespace not found", 10013);
    let key;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      return bad(res, 400, "键名编码不合法", 10019);
    }
    if (!key || key === "." || key === ".." || Buffer.byteLength(key) > 512) return bad(res, 400, "键名不合法", 10019);
    const m = kv.get(ns) ?? new Map();
    kv.set(ns, m);
    if (req.method === "PUT") {
      const ct = String(req.headers["content-type"] ?? "");
      // 官方两种写法：请求体就是值（没有 metadata）；或 multipart（value + metadata）
      const parts = ct.startsWith("multipart/") ? parseMultipart(body, ct) : undefined;
      const value = parts ? parts.find((p) => p.name === "value")?.data : body;
      if (value === undefined) return bad(res, 400, "multipart 缺 value", 10001);
      if (value.length > 25 * 1024 * 1024) return bad(res, 413, "值超过 25 MiB", 10033);
      let metadata = null;
      const rawMeta = parts?.find((p) => p.name === "metadata")?.data;
      if (rawMeta) {
        if (rawMeta.length > 1024) return bad(res, 413, "metadata 超过 1024 字节", 10033);
        try {
          metadata = JSON.parse(rawMeta.toString("utf8"));
        } catch {
          return bad(res, 400, "metadata 不是 JSON", 10001);
        }
      }
      if (kvWriteDelayMs) await new Promise((r) => setTimeout(r, kvWriteDelayMs));
      m.set(key, { value: Buffer.from(value), metadata });
      saveKv();
      return ok(res, {});
    }
    if (req.method === "GET") {
      const e = m.get(key);
      if (!e) return bad(res, 404, "get: 'key not found'", 10009);
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(e.value);
    }
    if (req.method === "DELETE") {
      if (m.delete(key)) saveKv();
      return ok(res, null);
    }
    return bad(res, 405, "Method not allowed", 10000);
  };
  /** 列键：按名排序，prefix 过滤，limit（10–1000，缺省 1000）一页，cursor 是下一页起点的序号（官方是不透明字符串，这里同样只原样传回） */
  const handleKvKeys = (res, url, ns) => {
    if (ns !== kvNamespace) return bad(res, 404, "namespace not found", 10013);
    const prefix = url.searchParams.get("prefix") ?? "";
    const limit = Math.min(1000, Math.max(10, Number(url.searchParams.get("limit")) || 1000));
    const start = Number(url.searchParams.get("cursor") || 0) || 0;
    const names = [...(kv.get(ns)?.keys() ?? [])].filter((k) => k.startsWith(prefix)).sort();
    const page = names.slice(start, start + limit);
    const next = start + limit < names.length ? String(start + limit) : "";
    return ok(
      res,
      page.map((name) => {
        const metadata = kv.get(ns).get(name).metadata;
        return metadata == null ? { name } : { name, metadata };
      }),
      { result_info: { count: page.length, cursor: next } },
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
  let loses = { n: 0, method: undefined };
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
    // 模拟「请求已生效、回包丢了」：照常处理，但不回响应直接断开
    if (loses.n > 0 && (!loses.method || loses.method === req.method)) {
      loses.n--;
      res.writeHead = () => res;
      res.end = () => {
        req.socket.destroy();
        return res;
      };
    }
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
      const hm = /^\/client\/v4\/zones\/([^/]+)\/custom_hostnames(?:\/([^/]+))?$/.exec(url.pathname);
      if (hm) {
        if (hm[1] !== zoneId) return bad(res, 404, "Zone not found", 1001);
        return await handleHostnames(req, res, url, body, hm[2]);
      }
      const km = new RegExp(`^${prefix}/storage/kv/namespaces/([^/]+)/values/(.+)$`).exec(url.pathname);
      if (km) return await handleKv(req, res, body, km[1], km[2]);
      const kmeta = new RegExp(`^${prefix}/storage/kv/namespaces/([^/]+)/metadata/(.+)$`).exec(url.pathname);
      if (kmeta && req.method === "GET") {
        if (kmeta[1] !== kvNamespace) return bad(res, 404, "namespace not found", 10013);
        const e = kv.get(kmeta[1])?.get(decodeURIComponent(kmeta[2]));
        return e ? ok(res, e.metadata ?? null) : bad(res, 404, "get: 'key not found'", 10009);
      }
      const kl = new RegExp(`^${prefix}/storage/kv/namespaces/([^/]+)/keys$`).exec(url.pathname);
      if (kl && req.method === "GET") return handleKvKeys(res, url, kl[1]);
      if (url.pathname === `${prefix}/workers/scripts/${dispatchWorker}/settings` && req.method === "GET")
        return dispatchBindings ? ok(res, { bindings: dispatchBindings, compatibility_date: "2025-09-01" }) : bad(res, 404, "This Worker does not exist on your account.", 10007);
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
    loseResponseNext(n, method) {
      loses = { n, method };
    },
    rateLimitNext(n, retryAfterSeconds) {
      fails = { n, status: 429, headers: retryAfterSeconds === undefined ? {} : { "retry-after": String(retryAfterSeconds) } };
    },
    zoneId,
    kvNamespace,
    /** 自定义主机名的当前样子（与 GET 返回的一致）；没有返回 undefined */
    hostname(name) {
      const h = hostnames.get(name);
      return h ? renderHostname(h) : undefined;
    },
    hostnameNames: () => [...hostnames.keys()],
    /** 测试：把某个主机名的状态改成指定值（例 CNAME 被撤 status=moved、证书过期 sslStatus=expired）；PATCH 重新验证时清掉 */
    setHostname(name, patch) {
      const h = hostnames.get(name);
      if (!h) throw new Error(`没有主机名 ${name}`);
      h.override = { ...(h.override ?? {}), ...patch };
      saveHostnames();
    },
    setHostnameMode(mode) {
      hostnameMode = mode;
    },
    /** 读 KV 原文（本地边缘的 DOMAINS 绑定从这里读）；没有返回 undefined */
    kvGet(key, ns = kvNamespace) {
      return kv.get(ns)?.get(key)?.value.toString("utf8");
    },
    /** 读一个键的 metadata（没有键返回 undefined，写时没带返回 null） */
    kvMeta(key, ns = kvNamespace) {
      const e = kv.get(ns)?.get(key);
      return e ? e.metadata : undefined;
    },
    /** 测试：每次 KV 写入先等这么久（0 = 不等） */
    slowKvWrites(ms) {
      kvWriteDelayMs = ms;
    },
    /** 测试：改分发 Worker 的 bindings（null = 脚本不存在） */
    setDispatchBindings(b) {
      dispatchBindings = b;
    },
    kvKeys: (ns = kvNamespace) => [...(kv.get(ns)?.keys() ?? [])],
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
