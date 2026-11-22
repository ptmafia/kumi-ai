#!/usr/bin/env node
/**
 * 一键准备 Cloudflare Workers for Platforms 应用发布：建 dispatch namespace（已存在就复用）、
 * 部署 outbound Worker（sandbox/cloudflare-dispatch/outbound.js，应用工具的出网白名单）与 dispatch Worker
 * （sandbox/cloudflare-dispatch/worker.js，带 outbound 配置、工具调用验签密钥与边缘 KV 绑定 EDGE_KV（落地页的应用发布地址与客户域名路径表）），开启 workers.dev，
 * 打印要写进服务端 .env 的几行。全部幂等：重复运行只补缺的，不重复创建。
 * 验签密钥取环境变量 CF_DISPATCH_SECRET，没有就生成一个（重新部署时传同一个，否则 Kumi 侧要同步改）。
 * 边缘 KV 取环境变量 CF_EDGE_KV_NAMESPACE_ID；没有就按标题（--kv-title，缺省 kumi-edge）找，找不到就新建，并打印 id。
 * 每次部署都显式绑定 EDGE_KV（不依赖「保留上一版绑定」）。
 *
 *   CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/cloudflare-publish-setup.mjs [--namespace kumi-apps] [--dispatcher kumi-dispatch] [--kv-title kumi-edge]
 *     [--apps-domain apps.example.com --zone example.com]   # 子域名形式：每个应用一个来源（生产推荐）
 *     [--saas-zone example-apps.com]   # 客户自定义域名：在这个区（已开 Cloudflare for SaaS）上配回源与全路径路由，打印 CF_SAAS_* 两行与边缘 KV
 * 给了 --zone 时自动建 *.<apps-domain> 的代理 DNS 记录（AAAA 100::）与路由 *.<apps-domain>/* → dispatch Worker，已存在就跳过。
 * 给了 --saas-zone 时（设计 docs/superpowers/specs/2026-11-22-domains.md §4.1）：
 *   fallback.<区> 代理 A 记录 192.0.2.0 → 设为自定义主机名的回源（fallback origin）；domains.<区> 代理 CNAME → fallback.<区>（给客户 CNAME 的目标）；
 *   区上全路径路由（模式「*」+「/*」，即任意主机任意路径）→ dispatch Worker（客户主机名的全部路径）。已存在且一致就跳过；
 *   路由 / DNS 不一致时警告、不改；回源已经是别的地址时报错退出，确认后加 --force 才覆盖。
 * 注意证书：Universal SSL 只覆盖 *.<zone> 一级；apps-domain 比 zone 深一级以上（如 *.apps.example.com）需要 Advanced Certificate Manager，
 * 或者直接用 zone 本身做 apps-domain（如单独为应用准备的域名 example-apps.com）。
 *   ... node scripts/cloudflare-publish-setup.mjs --teardown   # 删除 dispatch Worker、namespace 里 Kumi 发布的脚本与 namespace 本身
 *
 * 只操作参数指定的 namespace / Worker，不碰账号里其他资源。
 * 令牌权限：Workers Scripts:Edit（含 Workers for Platforms）、Workers KV Storage:Edit；用 --zone 时还要 Zone:Read、DNS:Edit、Workers Routes:Edit；
 * 用 --saas-zone 时再加这个区的 SSL and Certificates:Edit（回源与自定义主机名）。
 */
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const account = process.env.CF_ACCOUNT_ID;
const token = process.env.CF_API_TOKEN;
if (!account || !token) {
  console.error("需要环境变量 CF_ACCOUNT_ID 与 CF_API_TOKEN");
  process.exit(2);
}
const ns = arg("namespace", "kumi-apps");
const dispatcher = arg("dispatcher", "kumi-dispatch");
const outbound = `${dispatcher}-outbound`;
const appsDomain = arg("apps-domain", "");
const zoneName = arg("zone", "");
const kvTitle = arg("kv-title", "kumi-edge");
const saasZoneName = arg("saas-zone", "");
const force = process.argv.includes("--force");
const root = process.env.CF_API_BASE || "https://api.cloudflare.com/client/v4";
const base = root + `/accounts/${account}`;

/** 账号下的接口；以 ROOT: 开头的路径（zones / dns）不加 /accounts/<id> 前缀 */
async function api(method, path, body, headers = {}) {
  const url = path.startsWith("ROOT:") ? root + path.slice(5) : base + path;
  let r;
  for (let i = 0; ; i++) {
    try {
      r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, ...(body !== undefined ? { body } : {}) });
      break;
    } catch (e) {
      if (i >= 3) throw e; // 网络层失败重试（实测本机到 api.cloudflare.com 偶发 fetch failed）
      await new Promise((res) => setTimeout(res, 500 * 2 ** i));
    }
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) {
    const err = new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j.errors ?? j)}`);
    err.status = r.status;
    throw err;
  }
  return j.result;
}

async function zoneNamed(name) {
  const zones = await api("GET", `ROOT:/zones?name=${encodeURIComponent(name)}`);
  const zone = (zones ?? []).find((z) => z.name === name);
  if (!zone) throw new Error(`账号里没有域名 ${name}`);
  return zone;
}
/** --zone 对应的 zone；校验 apps-domain 在它下面 */
async function zoneFor() {
  const zone = await zoneNamed(zoneName);
  if (appsDomain !== zoneName && !appsDomain.endsWith(`.${zoneName}`)) throw new Error(`--apps-domain ${appsDomain} 不在 --zone ${zoneName} 下`);
  return zone;
}
const json = { "Content-Type": "application/json" };
/** 路由幂等：没有就建；有但指向别的 Worker 只警告 */
async function ensureRoute(zone, pattern) {
  const routes = (await api("GET", `ROOT:/zones/${zone.id}/workers/routes`)) ?? [];
  const route = routes.find((r) => r.pattern === pattern);
  if (!route) {
    await api("POST", `ROOT:/zones/${zone.id}/workers/routes`, JSON.stringify({ pattern, script: dispatcher }), json);
    console.log(`已创建路由：${pattern} → ${dispatcher}`);
  } else if (route.script !== dispatcher) console.warn(`警告：路由 ${pattern} 已存在，但指向 ${route.script}，不是 ${dispatcher}；请在 Cloudflare 控制台确认后手动修改`);
  else console.log(`路由已存在：${pattern}`);
}
/** 代理 DNS 记录幂等：没有就建；有但没开代理 / 内容不同只警告 */
async function ensureRecord(zone, record) {
  const existing = (await api("GET", `ROOT:/zones/${zone.id}/dns_records?name=${encodeURIComponent(record.name)}`)) ?? [];
  if (!existing.length) {
    await api("POST", `ROOT:/zones/${zone.id}/dns_records`, JSON.stringify({ ...record, proxied: true }), json);
    console.log(`已创建 DNS：${record.name}（${record.type}，代理）`);
  } else if (existing.some((r) => !r.proxied)) console.warn(`警告：DNS ${record.name} 已存在但没有开启代理（橙色云），请在控制台开启代理`);
  else if (!existing.some((r) => r.type === record.type && r.content === record.content)) console.warn(`警告：DNS ${record.name} 已存在，但不是 ${record.type} ${record.content}；请在控制台确认`);
  else console.log(`DNS 已存在：${record.name}`);
}
/** 边缘 KV：环境变量给了就用；否则按标题找，找不到就建 */
async function ensureKv() {
  const given = String(process.env.CF_EDGE_KV_NAMESPACE_ID ?? "").trim();
  if (given) {
    console.log(`使用 CF_EDGE_KV_NAMESPACE_ID 指定的边缘 KV：${given}`);
    return given;
  }
  for (let page = 1; ; page++) {
    const r = await fetchList(`/storage/kv/namespaces?per_page=100&page=${page}`);
    const hit = r.items.find((n) => n.title === kvTitle);
    if (hit) {
      console.log(`复用已有边缘 KV「${kvTitle}」：${hit.id}`);
      return hit.id;
    }
    if (page >= r.totalPages) break;
  }
  const created = await api("POST", "/storage/kv/namespaces", JSON.stringify({ title: kvTitle }), json);
  console.log(`已创建边缘 KV「${kvTitle}」：${created.id}`);
  return created.id;
}
/** 带 result_info 的列表接口（KV 命名空间按页列） */
async function fetchList(path) {
  const r = await fetch(base + path, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) throw new Error(`GET ${path} → ${r.status} ${JSON.stringify(j.errors ?? j)}`);
  return { items: j.result ?? [], totalPages: Number(j.result_info?.total_pages) || 1 };
}
if (appsDomain && zoneName && !appsDomain.endsWith(`.${zoneName}`) && appsDomain !== zoneName) {
  console.error(`--apps-domain ${appsDomain} 不在 --zone ${zoneName} 下`);
  process.exit(2);
}

if (process.argv.includes("--teardown")) {
  if (appsDomain && zoneName) {
    const zone = await zoneFor();
    for (const r of (await api("GET", `ROOT:/zones/${zone.id}/workers/routes`)) ?? [])
      if (r.pattern === `*.${appsDomain}/*` && r.script === dispatcher) await api("DELETE", `ROOT:/zones/${zone.id}/workers/routes/${r.id}`);
    for (const r of (await api("GET", `ROOT:/zones/${zone.id}/dns_records?name=${encodeURIComponent(`*.${appsDomain}`)}`)) ?? [])
      await api("DELETE", `ROOT:/zones/${zone.id}/dns_records/${r.id}`);
    console.log(`已删除 *.${appsDomain} 的路由与 DNS`);
  }
  if (saasZoneName) {
    // 只删指向本 dispatch Worker 的 */* 路由；回源记录、自定义主机名与边缘 KV 留着（客户域名的数据，不随 Worker 一起删）
    const zone = await zoneNamed(saasZoneName);
    for (const r of (await api("GET", `ROOT:/zones/${zone.id}/workers/routes`)) ?? [])
      if (r.pattern === "*/*" && r.script === dispatcher) await api("DELETE", `ROOT:/zones/${zone.id}/workers/routes/${r.id}`);
    console.log(`已删除 ${saasZoneName} 上的路由 */*（回源记录、自定义主机名与边缘 KV 保留）`);
  }
  await api("DELETE", `/workers/scripts/${dispatcher}?force=true`).catch((e) => console.warn("删除 dispatch Worker：", e.message));
  await api("DELETE", `/workers/scripts/${outbound}?force=true`).catch((e) => console.warn("删除 outbound Worker：", e.message));
  const scripts = await api("GET", `/workers/dispatch/namespaces/${ns}/scripts`).catch(() => []);
  for (const s of scripts ?? []) {
    if (!/^(a|s)-/.test(String(s.id))) continue; // 只删 Kumi 发布的（a-<工作空间>-<应用>、商店快照 s-<id>）
    await api("DELETE", `/workers/dispatch/namespaces/${ns}/scripts/${s.id}?force=true`).catch((e) => console.warn(e.message));
  }
  await api("DELETE", `/workers/dispatch/namespaces/${ns}`).catch((e) => console.warn("删除 namespace：", e.message));
  console.log(`已清理 ${dispatcher} 与 namespace ${ns}`);
  process.exit(0);
}

const existing = (await api("GET", "/workers/dispatch/namespaces")).map((n) => n.namespace_name);
if (!existing.includes(ns)) {
  await api("POST", "/workers/dispatch/namespaces", JSON.stringify({ name: ns }), { "Content-Type": "application/json" });
  console.log(`已创建 dispatch namespace：${ns}`);
} else console.log(`复用已有 dispatch namespace：${ns}`);

async function deploy(name, file, metadata) {
  const code = readFileSync(new URL(`../sandbox/cloudflare-dispatch/${file}`, import.meta.url), "utf8");
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify({ main_module: file, compatibility_date: "2025-09-01", ...metadata })], { type: "application/json" }));
  form.append(file, new Blob([code], { type: "application/javascript+module" }), file);
  await api("PUT", `/workers/scripts/${name}`, form);
}
const kvId = await ensureKv();
// outbound Worker 先部署：dispatch Worker 的绑定要引用它
await deploy(outbound, "outbound.js", {});
console.log(`已部署 outbound Worker：${outbound}`);
const generated = !process.env.CF_DISPATCH_SECRET;
const dispatchSecret = process.env.CF_DISPATCH_SECRET || randomBytes(32).toString("hex");
await deploy(dispatcher, "worker.js", {
  bindings: [
    { type: "dispatch_namespace", name: "DISPATCHER", namespace: ns, outbound: { worker: { service: outbound }, params: [{ name: "allow" }] } },
    { type: "secret_text", name: "KUMI_DISPATCH_SECRET", text: dispatchSecret },
    ...(appsDomain ? [{ type: "plain_text", name: "APPS_DOMAIN", text: appsDomain }] : []),
    { type: "kv_namespace", name: "EDGE_KV", namespace_id: kvId },
  ],
});
await api("POST", `/workers/scripts/${dispatcher}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }), { "Content-Type": "application/json" });
if (appsDomain && zoneName) {
  // 子域名形式：通配 DNS + 路由（幂等；已有的不一致时警告）
  const zone = await zoneFor();
  await ensureRoute(zone, `*.${appsDomain}/*`);
  const record = `*.${appsDomain}`;
  const existing = (await api("GET", `ROOT:/zones/${zone.id}/dns_records?name=${encodeURIComponent(record)}`)) ?? [];
  if (!existing.length) {
    await api("POST", `ROOT:/zones/${zone.id}/dns_records`, JSON.stringify({ type: "AAAA", name: record, content: "100::", proxied: true, comment: "Kumi 应用（Workers 路由接管，地址不会被访问）" }), { "Content-Type": "application/json" });
    console.log(`已创建 DNS：${record}（代理）`);
  } else if (existing.some((r) => !r.proxied)) console.warn(`警告：DNS ${record} 已存在但没有开启代理（橙色云），Workers 路由不会生效；请在控制台开启代理`);
  else console.log(`DNS 已存在：${record}`);
}
let saas;
if (saasZoneName) {
  // 客户自定义域名的 SaaS 区：回源、CNAME 目标、全路径路由（幂等）
  const zone = await zoneNamed(saasZoneName);
  const fallback = `fallback.${saasZoneName}`;
  const target = `domains.${saasZoneName}`;
  await ensureRecord(zone, { type: "A", name: fallback, content: "192.0.2.0", comment: "Kumi 客户域名回源（Workers 路由接管，地址不会被访问）" });
  let current;
  try {
    current = (await api("GET", `ROOT:/zones/${zone.id}/custom_hostnames/fallback_origin`))?.origin;
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  if (current === fallback) console.log(`回源已是 ${fallback}`);
  else if (current && !force) {
    // 区上已有别的回源（可能是别的服务在用这个区）：不悄悄改，确认后加 --force 再跑
    console.error(`这个区的自定义主机名回源现在是 ${current}，不是 ${fallback}。改掉会影响已经指向它的自定义主机名；确认这个区只给 Kumi 用后，加 --force 重新运行。`);
    process.exit(3);
  } else {
    if (current) console.warn(`注意：回源原来是 ${current}，按 --force 改为 ${fallback}`);
    await api("PUT", `ROOT:/zones/${zone.id}/custom_hostnames/fallback_origin`, JSON.stringify({ origin: fallback }), json);
    console.log(`已设置回源：${fallback}`);
  }
  await ensureRecord(zone, { type: "CNAME", name: target, content: fallback, comment: "Kumi 客户域名的 CNAME 目标" });
  await ensureRoute(zone, "*/*");
  saas = { zoneId: zone.id, target };
}
const sub = (await api("GET", "/workers/subdomain")).subdomain;
const template = appsDomain ? `https://{name}.${appsDomain}/` : `https://${dispatcher}.${sub}.workers.dev/{name}/`;
console.log(`已部署 dispatch Worker：${dispatcher}`);
console.log("\n把下面几行写进 Kumi 服务端的 .env（平台内置，工作空间只需在「设置 → 应用发布」里打开开关）：");
console.log(`CF_ACCOUNT_ID=${account}`);
console.log("CF_API_TOKEN=<与本次使用的 CF_API_TOKEN 相同；需要 Workers Scripts 编辑权限>");
console.log(`CF_PUBLISH_NAMESPACE=${ns}`);
console.log(`CF_PUBLISH_URL_TEMPLATE=${template}`);
console.log(generated ? `CF_DISPATCH_SECRET=${dispatchSecret}` : "CF_DISPATCH_SECRET=<与本次使用的 CF_DISPATCH_SECRET 相同>");
console.log(`CF_DISPATCH_WORKER=${dispatcher}`);
// 边缘 KV 跟应用发布一起配（落地页的应用发布地址 alias:<slug> 要它），不论开不开客户域名都打印
console.log(`CF_EDGE_KV_NAMESPACE_ID=${kvId}`);
if (saas) {
  console.log("# 客户自定义域名（这两项要么都配、要么都不配）");
  console.log(`CF_SAAS_ZONE_ID=${saas.zoneId}`);
  console.log(`CF_SAAS_CNAME_TARGET=${saas.target}`);
} else console.log("# 客户自定义域名：SaaS 区配好后加 --saas-zone <区> 重新运行，会打印 CF_SAAS_ZONE_ID / CF_SAAS_CNAME_TARGET 两行");
console.log("# 可选：应用工具要回调 Kumi 时，Kumi 的公网地址");
console.log("# KUMI_PUBLIC_URL=https://kumi.example.com");
if (appsDomain && !zoneName) console.log(`\n子域名模式还需要：*.${appsDomain} 的通配 DNS 记录，以及把路由 *.${appsDomain}/* 指到 ${dispatcher}（加 --zone <域名> 可自动配置）`);
