/**
 * Kumi 应用发布的 dispatch Worker（Cloudflare Workers for Platforms）。
 *
 * Kumi 把每个应用发布成 dispatch namespace 里的一个用户 Worker（只含静态资源）。这个 Worker 部署在你自己的
 * 账号里、绑定同一个 namespace，负责把访问分发给对应的应用。两种路由方式：
 *   - 子域名（生产推荐，嵌入你的应用时用）：APPS_DOMAIN=apps.example.com，配一条路由 *.apps.example.com/*，
 *     https://<脚本名>.apps.example.com/... → 应用 <脚本名>。地址模板填 https://{name}.apps.example.com/
 *   - 路径（零配置，适合试用；workers.dev 不支持通配子域名）：https://<本 Worker>.<子域>.workers.dev/<脚本名>/...
 *     去掉 /<脚本名> 前缀后转给应用。应用里以 / 开头的资源（如 Vite 默认的 /assets/x.js）按同源 Referer 回到所属应用
 *     （appTargetOf）；前端路由的深链接直接打开时没有 Referer，仍建议 vite build --base ./ 或改用子域名模式。地址模板填
 *     https://<本 Worker>.<子域>.workers.dev/{name}/
 *
 * 绑定：DISPATCHER（dispatch_namespaces，outbound → kumi-dispatch-outbound，参数 allow）；KUMI_DISPATCH_SECRET（secret，应用工具调用验签）；
 * 可选变量 APPS_DOMAIN。普通访问的出网白名单为空，工具调用的白名单来自 Kumi 签名的 x-kumi-allow。
 */
/**
 * Kumi 发布的脚本名：a-<工作空间短哈希>-<应用名>（publishScriptName）、应用商店快照 s-<12 位 hex>（server/engine/apps/store.ts）、
 * 落地页 lp-<slug>（shared/landing-pages/source.ts edgeScriptName，slug 规则同 SLUG_RE）
 */
const APP_NAME = /^(?:a-[0-9a-f]{8}(?:-[a-z0-9-]{0,52})?|s-[0-9a-f]{12}|lp-[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9]))$/;

/**
 * 路径形式：/<应用>/x → {name, path:"/x"}（path 为 null 表示要补斜杠重定向）。以 / 开头的绝对路径
 * （Vite 默认 base 的 /assets/…）丢了前缀，按同源 Referer 回到所属应用。认不出返回 undefined。
 */
export function appTargetOf(url, referer) {
  const m = /^\/([a-z0-9-]{1,63})(\/.*)?$/.exec(url.pathname);
  if (m && APP_NAME.test(m[1])) return { name: m[1], path: m[2] ?? null };
  if (!referer) return undefined;
  let ref;
  try {
    ref = new URL(referer);
  } catch {
    return undefined;
  }
  if (ref.origin !== url.origin) return undefined;
  const r = /^\/([a-z0-9-]{1,63})(?:\/|$)/.exec(ref.pathname);
  return r && APP_NAME.test(r[1]) ? { name: r[1], path: url.pathname } : undefined;
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const SIG_WINDOW_MS = 5 * 60_000;

/**
 * 应用工具调用的签名（spec 2026-10-06 §8.3）：x-kumi-sig: t=<毫秒>,v=<HMAC-SHA256(KUMI_DISPATCH_SECRET, t.脚本名.路径.白名单.sha256(body))>，
 * x-kumi-allow: 出网白名单 JSON。与 server/engine/apps/tool-sign.ts 一致。返回白名单；不通过返回 null。
 */
async function verifyToolCall(request, env, name, path, body) {
  const secret = env.KUMI_DISPATCH_SECRET;
  const m = /^t=(\d+),v=([0-9a-f]{64})$/.exec(request.headers.get("x-kumi-sig") || "");
  const allow = request.headers.get("x-kumi-allow") || "";
  if (!secret || !m || request.method !== "POST") return null;
  // 只接受过去 5 分钟内的签名（容忍 30 秒时钟偏差）
  const age = Date.now() - Number(m[1]);
  if (age > SIG_WINDOW_MS || age < -30_000) return null;
  try {
    if (!Array.isArray(JSON.parse(allow))) return null;
  } catch {
    return null;
  }
  const bodyHash = hex(await crypto.subtle.digest("SHA-256", enc.encode(body)));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = new Uint8Array(m[2].match(/../g).map((h) => parseInt(h, 16)));
  const ok = await crypto.subtle.verify("HMAC", key, sig, enc.encode(`${m[1]}.${name}.${path}.${allow}.${bodyHash}`));
  return ok ? allow : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let name;
    const domain = (env.APPS_DOMAIN || "").toLowerCase();
    if (domain && url.hostname.toLowerCase().endsWith("." + domain)) {
      name = url.hostname.slice(0, -(domain.length + 1)).toLowerCase();
    } else {
      const t = appTargetOf(url, request.headers.get("referer"));
      if (!t) return new Response("Kumi apps", { status: 404 });
      name = t.name;
      if (t.path === null) return Response.redirect(`${url.origin}/${name}/${url.search}`, 302);
      url.pathname = t.path;
    }
    if (!/^[a-z0-9-]{1,63}$/.test(name)) return new Response("not found", { status: 404 });
    // 转发给应用时换成每个应用独立的内部主机名：边缘缓存按 URL 建键，路径模式下若都用本 Worker 的主机名，
    // 不同应用的 "/" 会共用缓存（实测串内容、更新与下线迟迟不生效）。子域名模式本来就各自独立，也统一换掉。
    const inner = new URL(url.pathname + url.search, `https://${name}.apps.internal`);
    const headers = new Headers(request.headers);
    headers.delete("x-kumi-verified");
    let allow = "[]";
    let body;
    if (url.pathname.startsWith("/__kumi/")) {
      // 工具调用：只认 Kumi 签过名的；白名单作为 outbound 参数，工具代码只能访问这些主机
      body = await request.text();
      const verified = await verifyToolCall(request, env, name, url.pathname, body);
      if (verified === null) return new Response("forbidden", { status: 403 });
      allow = verified;
      headers.set("x-kumi-verified", "1");
    }
    const forward = new Request(inner.toString(), {
      method: request.method,
      headers,
      ...(body !== undefined ? { body } : request.method === "GET" || request.method === "HEAD" ? {} : { body: request.body, duplex: "half" }),
      redirect: "manual",
    });
    try {
      return await env.DISPATCHER.get(name, {}, { outbound: { allow } }).fetch(forward);
    } catch (e) {
      if (String(e && e.message).includes("Worker not found")) return new Response("应用不存在或已停用", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      throw e;
    }
  },
};
