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
 * 可选变量 APPS_DOMAIN；KV 绑定 EDGE_KV（客户自定义域名的路径表，scripts/cloudflare-publish-setup.mjs 总会绑上；没绑时任何主机都按应用分发）。
 * 普通访问的出网白名单为空，工具调用的白名单来自 Kumi 签名的 x-kumi-allow。
 *
 * 客户自定义域名（设计 docs/superpowers/specs/2026-11-22-domains.md §3.6）：客户把 lp.brand.com CNAME 到 Kumi 的 SaaS 区，区上的全路径路由（通配主机 + 通配路径）指向本 Worker。
 * 主机名不属于 APPS_DOMAIN、不是 workers.dev、也不是 IP / localhost 本身，并且绑了 EDGE_KV 时，按 KV 键 host:<主机> 读路径表
 * （Kumi 按库推导整份写入，server/domains/routes.ts）：
 *   { routes: { "/": { script: "lpp-…", noindex?: true, lastmod?: "<ISO 时间>" }, "/spring": {…} }, notFound?: "lpp-…", redirect?: "<主机>" }
 *   - redirect：整个域名 301 到那个主机（www ↔ 根域），保留路径与查询串，其余字段不看；
 *   - 按路径最长前缀分给落地页脚本；路径恰好等于某条路由、没有尾斜杠 → 301 补斜杠（页面里相对路径的图片、字体靠它，同 /s/:slug）；
 *   - 去掉前缀后转给脚本，内部主机名同应用（<脚本>.apps.internal，边缘缓存按脚本隔离）；
 *   - 没有匹配的路由、或页面里没有这个文件（脚本回 404）：有 notFound 就以 404 状态码返回那一页（它也要发布在本域名上），否则中性 404（不带 Kumi 品牌，noindex）；
 *   - /robots.txt 与 /sitemap.xml：根路由的页面自带（200）就用它的，否则按路径表生成（sitemap 跳过 noindex 与用作 404 的页面，lastmod 是发布时间）；
 *   - 没有这个键 → 中性 404；读 KV 出错 → 503；/__kumi/（签名通道）一律 404，出网白名单恒为空。
 *
 * 落地页的应用发布地址 lp-<slug>（第 1 期整改 A1 + C5）：脚本名按页面 id 稳定（lpp-<32 位 hex>），地址经 KV alias:<slug> → { script } 找到脚本；
 * 页面发在客户域名上时 KV script:<脚本> → { to: 客户地址规范根 }，应用发布地址 301 过去（保留子路径与查询串）。没有 alias（未发布、已下线、
 * 改了 slug、发在客户域名上而工作空间关了应用发布）→ 404。lpp-… 不能在应用发布地址上按脚本名直接访问。见 serveLandingAddress。
 */
/**
 * 应用发布地址里能直接分发的脚本名：a-<工作空间短哈希>-<应用名>（publishScriptName）、应用商店快照 s-<12 位 hex>（server/engine/apps/store.ts）。
 */
const APP_NAME = /^(?:a-[0-9a-f]{8}(?:-[a-z0-9-]{0,52})?|s-[0-9a-f]{12})$/;
/**
 * 落地页的应用发布地址 lp-<slug>（shared/landing-pages/source.ts appsAddressName，slug 规则同 SLUG_RE）：不是脚本名，按 KV alias:<slug> 找脚本
 * （第 1 期整改 A1：脚本名按页面 id 稳定，改 slug 只改这条映射）。
 */
const LP_ADDRESS = /^lp-([a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9]))$/;
/** 落地页脚本名 lpp-<32 位 hex>（pageScriptName）：只经 alias 或客户域名路径表到达，应用发布地址上直接写脚本名一律 404 */
const LP_NAME = /^lpp-[0-9a-f]{32}$/;
const isAddress = (n) => APP_NAME.test(n) || LP_ADDRESS.test(n);

/**
 * 路径形式：/<应用>/x → {name, path:"/x"}（path 为 null 表示要补斜杠重定向）。以 / 开头的绝对路径
 * （Vite 默认 base 的 /assets/…）丢了前缀，按同源 Referer 回到所属应用。认不出返回 undefined。
 */
export function appTargetOf(url, referer) {
  const m = /^\/([a-z0-9-]{1,63})(\/.*)?$/.exec(url.pathname);
  if (m && isAddress(m[1])) return { name: m[1], path: m[2] ?? null };
  if (!referer) return undefined;
  let ref;
  try {
    ref = new URL(referer);
  } catch {
    return undefined;
  }
  if (ref.origin !== url.origin) return undefined;
  const r = /^\/([a-z0-9-]{1,63})(?:\/|$)/.exec(ref.pathname);
  return r && isAddress(r[1]) ? { name: r[1], path: url.pathname } : undefined;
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

/** 跳转目标主机（redirect）：小写主机名，至少两段 */
const HOST_NAME = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?:\.(?!-)[a-z0-9-]{1,63})+$/;

/** 客户自定义域名：绑了 EDGE_KV，且主机名不属于 APPS_DOMAIN、不是 workers.dev、不是 IP / localhost 本身（这些走原来的应用分发） */
export function isCustomHost(host, appsDomain, hasDomains) {
  if (!hasDomains || !host.includes(".")) return false;
  if (appsDomain && (host === appsDomain || host.endsWith("." + appsDomain))) return false;
  if (host === "workers.dev" || host.endsWith(".workers.dev")) return false;
  // IPv4 字面量；IPv6 的 hostname 带方括号
  if (/^[0-9.]+$/.test(host) || host.startsWith("[")) return false;
  return true;
}

/** 路径表里的一条路由 { script, noindex?, lastmod? }；不合格式的（脚本名不是 lpp-*、前缀不以 / 开头）忽略 */
function routeEntries(routes) {
  const out = [];
  for (const [prefix, r] of Object.entries(routes && typeof routes === "object" ? routes : {}))
    if (prefix.startsWith("/") && r && typeof r === "object" && typeof r.script === "string" && LP_NAME.test(r.script)) out.push([prefix, r]);
  return out;
}

/**
 * 路径表最长前缀匹配：根 / 匹配一切；/spring 匹配 /spring 与 /spring/…，不匹配 /spring-sale。
 * 返回 { prefix, script, path }：path 是去掉前缀后转给脚本的路径；恰好等于非根路由（没有尾斜杠）时 path 为 null（要 301 补斜杠）。
 */
export function matchRoute(routes, pathname) {
  let best;
  for (const [prefix, r] of routeEntries(routes)) {
    const hit = prefix === "/" || pathname === prefix || pathname.startsWith(prefix + "/");
    if (hit && (!best || prefix.length > best.prefix.length)) best = { prefix, script: r.script };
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

/**
 * 换地址的跳转（应用发布地址 → 客户域名、整域跳转 www ↔ 根域，第 1 期整改 A1 / C2，评审 I-4）：301 让搜索引擎把收录与权重并到新地址，
 * 但这两种目标都可能再变（页面换回应用发布地址、取消跳转），不能让浏览器永久缓存——带 Cache-Control: max-age=300，5 分钟后浏览器重新问一次
 * （同 Kumi 托管 /s/ 发到客户域名后的 301）。不用 302 / 307：临时跳转不会把收录并过去，客户域名才是正式地址。
 */
function movedTo(location) {
  return new Response(null, { status: 301, headers: { location, "cache-control": "public, max-age=300" } });
}

/** 中性 404 / 503：不带 Kumi 品牌，noindex，不缓存（发布后马上能看到页面） */
function neutral(status) {
  const title = status === 404 ? "404 Not Found" : "503 Service Unavailable";
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${title}</title></head><body><p>${title}</p></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex", "cache-control": "no-store" },
  });
}

const xmlEscape = (s) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
/** 页面的规范地址：根是 <origin>/，其余 <origin><前缀>/（同 shared/domains/path.ts fullUrl，结尾斜杠让相对路径的资源能加载） */
const pageUrl = (origin, prefix) => `${origin}${prefix === "/" ? "/" : `${prefix}/`}`;

/** robots.txt：全部允许（noindex 的页面靠页面自己的 noindex 声明，不能 Disallow，否则搜索引擎看不到那个声明），指向 sitemap */
function robotsTxt(origin) {
  return new Response(`User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`, {
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}

/** sitemap.xml：按路径表列出可收录的页面（跳过 noindex 与用作 404 的页面），lastmod 是这一版的发布时间 */
function sitemapXml(origin, table) {
  const urls = routeEntries(table.routes)
    .filter(([, r]) => r.noindex !== true && r.script !== table.notFound)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([prefix, r]) => `<url><loc>${xmlEscape(pageUrl(origin, prefix))}</loc>${typeof r.lastmod === "string" ? `<lastmod>${xmlEscape(r.lastmod)}</lastmod>` : ""}</url>`);
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}${urls.length ? "\n" : ""}</urlset>\n`, {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" },
  });
}

/**
 * 这个域名自己的 404 页（路径表 notFound = 某个已发布在本域名上的页面的脚本）：取那一页的首页，以 404 状态码返回。
 * 页面里的图片、字体是相对路径：插一个 <base href="<那一页的路由>/">，在任意深的路径下也按那一页的位置加载资源。
 * 没设、脚本不在、取不到（非 2xx）都退回中性 404；只对 GET / HEAD。
 */
async function notFoundPage(request, env, url, table) {
  const script = table.notFound;
  if (typeof script !== "string" || !LP_NAME.test(script) || (request.method !== "GET" && request.method !== "HEAD")) return neutral(404);
  const own = routeEntries(table.routes).find(([, r]) => r.script === script);
  // 取的是 404 页的整页：去掉 Range 与条件请求头（If-None-Match / If-Modified-Since …），免得拿到 206 / 304 当成整页改成 404
  const headers0 = new Headers(request.headers);
  for (const k of [...headers0.keys()]) if (k === "range" || k.startsWith("if-")) headers0.delete(k);
  const res = await dispatch(new Request(url.origin + "/", { method: request.method, headers: headers0 }), env, script, "/", "", false);
  if (!res.ok) {
    await res.body?.cancel();
    return neutral(404);
  }
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-robots-tag", "noindex");
  headers.delete("content-length");
  headers.delete("etag");
  headers.delete("last-modified");
  if (request.method === "HEAD" || !own || !/^text\/html/i.test(headers.get("content-type") || "")) return new Response(request.method === "HEAD" ? null : res.body, { status: 404, headers });
  const base = `<base href="${xmlEscape(pageUrl("", own[0]))}">`;
  const html = await res.text();
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return new Response(head ? html.slice(0, head.index + head[0].length) + base + html.slice(head.index + head[0].length) : base + html, { status: 404, headers });
}

/** 客户自定义域名分支 */
async function serveCustomHost(request, env, url, host) {
  if (isKumiChannel(url.pathname)) return neutral(404);
  let table;
  try {
    table = await env.EDGE_KV.get(`host:${host}`, { type: "json", cacheTtl: 60 });
  } catch (e) {
    // 读不到 KV 或值不是 JSON（对账会按库重写）：503 让搜索引擎稍后再来，不当成页面没了
    console.error(`domains: 读路径表 host:${host} 失败：${e && e.message}`);
    return neutral(503);
  }
  if (!table || typeof table !== "object") return neutral(404);
  // 整个域名跳到另一个域名（www ↔ 根域）：保留路径与查询串，301
  if (typeof table.redirect === "string" && HOST_NAME.test(table.redirect) && table.redirect !== host)
    return movedTo(`${url.protocol}//${table.redirect}${url.port ? `:${url.port}` : ""}${url.pathname}${url.search}`);
  const m = matchRoute(table.routes, url.pathname);
  // robots.txt / sitemap.xml：页面路径不能带点，只有根路由的页面可能自带；它没有（非 200）就按路径表生成
  if (url.pathname === "/robots.txt" || url.pathname === "/sitemap.xml") {
    if (m && (request.method === "GET" || request.method === "HEAD")) {
      const own = await dispatch(request, env, m.script, m.path, url.search, false);
      if (own.status === 200) return own;
      await own.body?.cancel();
    }
    return url.pathname === "/robots.txt" ? robotsTxt(url.origin) : sitemapXml(url.origin, table);
  }
  if (!m) return notFoundPage(request, env, url, table);
  if (m.path === null) return Response.redirect(`${url.origin}${m.prefix}/${url.search}`, 301);
  if (isKumiChannel(m.path)) return neutral(404);
  const res = await dispatch(request, env, m.script, m.path, url.search, false);
  // 页面里没有这个文件（或路由指向的脚本不在了）：有自己的 404 页就用它，否则中性 404（noindex、不缓存——
  // 不把页面脚本光秃秃的 404 原样给出去：那个没有 noindex，还可能被缓存）
  if (res.status === 404) {
    await res.body?.cancel();
    return notFoundPage(request, env, url, table);
  }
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

/** 应用发布地址上找不到的应用 / 落地页（与脚本不在同一句） */
const gone = () => new Response("应用不存在或已停用", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * 落地页的应用发布地址 lp-<slug>（子域名 lp-<slug>.<APPS_DOMAIN>/<子路径> 或路径形式 <本 Worker>/lp-<slug>/<子路径>）：
 *   - KV alias:<slug> → { script }：没有（页面没发布 / 已下线 / 已删除、改了 slug、发在客户域名上而工作空间关了应用发布）→ 404；
 *   - KV script:<脚本> → { to: 客户地址规范根 }：页面发在客户域名上 → 301 到 to + 子路径 + 查询串（应用发布地址不出重复内容）；
 *   - 否则把子路径转给脚本（落地页没有工具调用：/__kumi/ 一律 404，出网白名单为空）。
 * 没绑 EDGE_KV → 404；读 KV 出错 → 503。路径形式恰好是 /lp-<slug>（没有尾斜杠）时：跳客户地址直接跳根，否则 302 补斜杠。
 */
async function serveLandingAddress(request, env, url, slug, name, path) {
  if (!env.EDGE_KV) return gone();
  let alias;
  let to;
  try {
    alias = await env.EDGE_KV.get(`alias:${slug}`, { type: "json", cacheTtl: 60 });
    if (alias && typeof alias.script === "string" && LP_NAME.test(alias.script)) {
      const fwd = await env.EDGE_KV.get(`script:${alias.script}`, { type: "json", cacheTtl: 60 });
      to = fwd && typeof fwd.to === "string" && /^https?:\/\/[^/]+\/(?:.*\/)?$/.test(fwd.to) ? fwd.to : undefined;
    }
  } catch (e) {
    console.error(`domains: 读落地页地址 alias:${slug} 失败：${e && e.message}`);
    return neutral(503);
  }
  if (!alias || typeof alias.script !== "string" || !LP_NAME.test(alias.script)) return gone();
  if (to) return movedTo(`${to}${(path ?? "/").replace(/^\//, "")}${url.search}`);
  if (path === null) return Response.redirect(`${url.origin}/${name}/${url.search}`, 302);
  if (isKumiChannel(path)) return gone();
  return dispatch(request, env, alias.script, path, url.search, false);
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
    if (isCustomHost(host, domain, !!env.EDGE_KV)) return serveCustomHost(request, env, url, host);
    let path;
    if (domain && host.endsWith("." + domain)) {
      name = host.slice(0, -(domain.length + 1));
      path = url.pathname;
    } else {
      const t = appTargetOf(url, request.headers.get("referer"));
      if (!t) return new Response("Kumi apps", { status: 404 });
      name = t.name;
      path = t.path;
    }
    if (!/^[a-z0-9-]{1,63}$/.test(name)) return new Response("not found", { status: 404 });
    const lp = LP_ADDRESS.exec(name);
    if (lp) return serveLandingAddress(request, env, url, lp[1], name, path);
    if (path === null) return Response.redirect(`${url.origin}/${name}/${url.search}`, 302);
    // 落地页脚本只经 alias / 客户域名路径表到达，不能按脚本名直接访问（否则绕过跳转与应用发布开关）
    if (LP_NAME.test(name)) return gone();
    return dispatch(request, env, name, path, url.search, true);
  },
};
