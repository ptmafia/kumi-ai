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
 * 可选变量 APPS_DOMAIN；可选 KV 绑定 DOMAINS（客户自定义域名的路径表）。普通访问的出网白名单为空，工具调用的白名单来自 Kumi 签名的 x-kumi-allow。
 *
 * 客户自定义域名（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6）：客户把 lp.brand.com CNAME 到 Kumi 的 SaaS 区，区上的全路径路由（通配主机 + 通配路径）指向本 Worker。
 * 主机名不属于 APPS_DOMAIN、不是 workers.dev、也不是 IP / localhost 本身，并且绑了 DOMAINS 时，按 KV 键 host:<主机> 读路径表
 * { v, ws, routes: { "/": "lp-…", "/spring": "lp-…" }, notFound }（Kumi 按库推导整份写入，server/domains/routes.ts），按路径最长前缀分给落地页脚本：
 *   - 没有这个键 / 没有匹配的路由 → 中性 404（不带 Kumi 品牌，noindex）；
 *   - 路径恰好等于某条路由、没有尾斜杠 → 301 补斜杠（页面里相对路径的图片、字体靠它，同 /s/:slug）；
 *   - 去掉前缀后转给脚本，内部主机名同应用（<脚本>.apps.internal，边缘缓存按脚本隔离）；
 *   - /__kumi/（签名通道）一律 404，出网白名单恒为空；/robots.txt 与 /sitemap.xml 本期出 404（上线清单里记着）。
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

/** 落地页脚本名（路径表里只认它，同 APP_NAME 的 lp- 部分） */
const LP_NAME = /^lp-[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/;

/** 客户自定义域名：绑了 DOMAINS，且主机名不属于 APPS_DOMAIN、不是 workers.dev、不是 IP / localhost 本身（这些走原来的应用分发） */
export function isCustomHost(host, appsDomain, hasDomains) {
  if (!hasDomains || !host.includes(".")) return false;
  if (appsDomain && (host === appsDomain || host.endsWith("." + appsDomain))) return false;
  if (host === "workers.dev" || host.endsWith(".workers.dev")) return false;
  // IPv4 字面量；IPv6 的 hostname 带方括号
  if (/^[0-9.]+$/.test(host) || host.startsWith("[")) return false;
  return true;
}

/**
 * 路径表最长前缀匹配：根 / 匹配一切；/spring 匹配 /spring 与 /spring/…，不匹配 /spring-sale。
 * 返回 { prefix, script, path }：path 是去掉前缀后转给脚本的路径；恰好等于非根路由（没有尾斜杠）时 path 为 null（要 301 补斜杠）。
 */
export function matchRoute(routes, pathname) {
  let best;
  for (const [prefix, script] of Object.entries(routes && typeof routes === "object" ? routes : {})) {
    if (typeof script !== "string" || !LP_NAME.test(script) || !prefix.startsWith("/")) continue;
    const hit = prefix === "/" || pathname === prefix || pathname.startsWith(prefix + "/");
    if (hit && (!best || prefix.length > best.prefix.length)) best = { prefix, script };
  }
  if (!best) return undefined;
  if (best.prefix === "/") return { ...best, path: pathname };
  return { ...best, path: pathname === best.prefix ? null : pathname.slice(best.prefix.length) };
}

const safeDecode = (p) => {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
};
/** 签名通道：/__kumi 与 /__kumi/…（解码、不分大小写后再比，编码绕不过去） */
const isKumiChannel = (p) => /^\/__kumi(?:\/|$)/i.test(safeDecode(p));

/** 中性 404 / 503：不带 Kumi 品牌，noindex，不缓存（发布后马上能看到页面） */
function neutral(status) {
  const title = status === 404 ? "404 Not Found" : "503 Service Unavailable";
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${title}</title></head><body><p>${title}</p></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex", "cache-control": "no-store" },
  });
}

/** 客户自定义域名分支 */
async function serveCustomHost(request, env, url, host) {
  if (url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml" || isKumiChannel(url.pathname)) return neutral(404);
  let table;
  try {
    table = await env.DOMAINS.get(`host:${host}`, { type: "json", cacheTtl: 60 });
  } catch (e) {
    // 读不到 KV 或值不是 JSON（对账会按库重写）：503 让搜索引擎稍后再来，不当成页面没了
    console.error(`domains: 读路径表 host:${host} 失败：${e && e.message}`);
    return neutral(503);
  }
  const m = table ? matchRoute(table.routes, url.pathname) : undefined;
  if (!m) return neutral(404);
  if (m.path === null) return Response.redirect(`${url.origin}${m.prefix}/${url.search}`, 301);
  if (isKumiChannel(m.path)) return neutral(404);
  const res = await dispatch(request, env, m.script, m.path, url.search, false);
  return m.prefix === "/" ? res : withPrefixedLocation(res, m.prefix, m.script, url.origin);
}

/**
 * 脚本回的跳转是按它自己的根写的（例 /about、或内部地址 https://lp-x.apps.internal/about）：客户域名上它挂在前缀下面，
 * 要补回前缀，否则跳出这个页面。以 // 开头（协议相对）与别的站点的地址不动。
 */
function withPrefixedLocation(res, prefix, script, origin) {
  const loc = res.headers.get("location");
  if (res.status < 300 || res.status >= 400 || !loc) return res;
  let next;
  if (loc.startsWith("/") && !loc.startsWith("//")) next = prefix + loc;
  else {
    const inner = `https://${script}.apps.internal/`;
    if (loc.startsWith(inner)) next = origin + prefix + loc.slice(inner.length - 1);
  }
  if (next === undefined) return res;
  const out = new Response(res.body, res);
  out.headers.set("location", next);
  return out;
}

/**
 * 转给用户 Worker：换成每个脚本独立的内部主机名——边缘缓存按 URL 建键，路径模式下若都用本 Worker 的主机名，
 * 不同应用的 "/" 会共用缓存（实测串内容、更新与下线迟迟不生效）。子域名模式与客户域名也统一换掉。
 * apps：应用分发（子域名 / 路径形式）。只有它开放 /__kumi/ 应用工具调用（只认 Kumi 签过名的）；客户域名分支传 false。
 */
async function dispatch(request, env, name, pathname, search, apps) {
  // 先定主机再赋路径：new URL("//别的主机/x", base) 会把 // 开头的路径当成协议相对地址，换掉内部主机名
  const inner = new URL(`https://${name}.apps.internal/`);
  inner.pathname = pathname;
  inner.search = search;
  const headers = new Headers(request.headers);
  headers.delete("x-kumi-verified");
  let allow = "[]";
  let body;
  if (apps && pathname.startsWith("/__kumi/")) {
    // 工具调用：只认 Kumi 签过名的；白名单作为 outbound 参数，工具代码只能访问这些主机
    body = await request.text();
    const verified = await verifyToolCall(request, env, name, pathname, body);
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
    if (String(e && e.message).includes("Worker not found")) {
      // 客户域名上不露 Kumi 的说明（路由指向的脚本不在了：对账会按库修路径表）
      if (!apps) return neutral(404);
      return new Response("应用不存在或已停用", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    throw e;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    let name;
    const domain = (env.APPS_DOMAIN || "").toLowerCase();
    if (isCustomHost(host, domain, !!env.DOMAINS)) return serveCustomHost(request, env, url, host);
    if (domain && host.endsWith("." + domain)) {
      name = host.slice(0, -(domain.length + 1));
    } else {
      const t = appTargetOf(url, request.headers.get("referer"));
      if (!t) return new Response("Kumi apps", { status: 404 });
      name = t.name;
      if (t.path === null) return Response.redirect(`${url.origin}/${name}/${url.search}`, 302);
      url.pathname = t.path;
    }
    if (!/^[a-z0-9-]{1,63}$/.test(name)) return new Response("not found", { status: 404 });
    return dispatch(request, env, name, url.pathname, url.search, true);
  },
};
