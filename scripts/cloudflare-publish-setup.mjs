#!/usr/bin/env node
/**
 * 一键准备 Cloudflare Workers for Platforms 应用发布：建 dispatch namespace（已存在就复用）、
 * 部署 outbound Worker（sandbox/cloudflare-dispatch/outbound.js，应用工具的出网白名单）与 dispatch Worker
 * （sandbox/cloudflare-dispatch/worker.js，带 outbound 配置与工具调用验签密钥），开启 workers.dev，打印要写进服务端 .env 的几行。
 * 验签密钥取环境变量 CF_DISPATCH_SECRET，没有就生成一个（重新部署时传同一个，否则 Kumi 侧要同步改）。
 *
 *   CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/cloudflare-publish-setup.mjs [--namespace kumi-apps] [--dispatcher kumi-dispatch]
 *     [--apps-domain apps.example.com --zone example.com]   # 子域名形式：每个应用一个来源（生产推荐）
 *     [--domains-kv <KV 命名空间 id>]   # 客户自定义域名：把路径表 KV 绑成 DOMAINS（= Kumi 的 CF_DOMAINS_KV_NAMESPACE_ID；SaaS 区与全路径路由另配，见 docs/DEPLOY.md）
 * 给了 --zone 时自动建 *.<apps-domain> 的代理 DNS 记录（AAAA 100::）与路由 *.<apps-domain>/* → dispatch Worker，已存在就跳过。
 * 注意证书：Universal SSL 只覆盖 *.<zone> 一级；apps-domain 比 zone 深一级以上（如 *.apps.example.com）需要 Advanced Certificate Manager，
 * 或者直接用 zone 本身做 apps-domain（如单独为应用准备的域名 example-apps.com）。
 *   ... node scripts/cloudflare-publish-setup.mjs --teardown   # 删除 dispatch Worker、namespace 里 Kumi 发布的脚本与 namespace 本身
 *
 * 只操作参数指定的 namespace / Worker，不碰账号里其他资源。
 * 令牌权限：Workers Scripts:Edit（含 Workers for Platforms）；用 --zone 时还要 Zone:Read、DNS:Edit、Workers Routes:Edit。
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
const domainsKv = arg("domains-kv", "");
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

/** --zone 对应的 zone；校验 apps-domain 在它下面 */
async function zoneFor() {
  const zones = await api("GET", `ROOT:/zones?name=${encodeURIComponent(zoneName)}`);
  const zone = (zones ?? []).find((z) => z.name === zoneName);
  if (!zone) throw new Error(`账号里没有域名 ${zoneName}`);
  if (appsDomain !== zoneName && !appsDomain.endsWith(`.${zoneName}`)) throw new Error(`--apps-domain ${appsDomain} 不在 --zone ${zoneName} 下`);
  return zone;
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
    ...(domainsKv ? [{ type: "kv_namespace", name: "DOMAINS", namespace_id: domainsKv }] : []),
  ],
  // 没给 --domains-kv：请 Cloudflare 保留上一版已有的 KV 绑定（DOMAINS），重新部署不把客户自定义域名弄丢
  ...(domainsKv ? {} : { keep_bindings: ["kv_namespace"] }),
});
if (!domainsKv)
  console.warn(
    "注意：没有传 --domains-kv。已请求保留上一版的 KV 绑定；如果这个 Kumi 开了客户自定义域名（设置了 CF_DOMAINS_KV_NAMESPACE_ID），" +
      "请带上 --domains-kv <同一个命名空间 id> 重新运行，确认分发 Worker 绑着 DOMAINS，否则客户域名上的页面全部 404。",
  );
await api("POST", `/workers/scripts/${dispatcher}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }), { "Content-Type": "application/json" });
if (appsDomain && zoneName) {
  // 子域名形式：通配 DNS + 路由（幂等；已有的不一致时警告）
  const zone = await zoneFor();
  const pattern = `*.${appsDomain}/*`;
  const routes = (await api("GET", `ROOT:/zones/${zone.id}/workers/routes`)) ?? [];
  const route = routes.find((r) => r.pattern === pattern);
  if (!route) {
    await api("POST", `ROOT:/zones/${zone.id}/workers/routes`, JSON.stringify({ pattern, script: dispatcher }), { "Content-Type": "application/json" });
    console.log(`已创建路由：${pattern} → ${dispatcher}`);
  } else if (route.script !== dispatcher) console.warn(`警告：路由 ${pattern} 已存在，但指向 ${route.script}，不是 ${dispatcher}；请在 Cloudflare 控制台确认后手动修改`);
  else console.log(`路由已存在：${pattern}`);
  const record = `*.${appsDomain}`;
  const existing = (await api("GET", `ROOT:/zones/${zone.id}/dns_records?name=${encodeURIComponent(record)}`)) ?? [];
  if (!existing.length) {
    await api("POST", `ROOT:/zones/${zone.id}/dns_records`, JSON.stringify({ type: "AAAA", name: record, content: "100::", proxied: true, comment: "Kumi 应用（Workers 路由接管，地址不会被访问）" }), { "Content-Type": "application/json" });
    console.log(`已创建 DNS：${record}（代理）`);
  } else if (existing.some((r) => !r.proxied)) console.warn(`警告：DNS ${record} 已存在但没有开启代理（橙色云），Workers 路由不会生效；请在控制台开启代理`);
  else console.log(`DNS 已存在：${record}`);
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
console.log("# 可选：应用工具要回调 Kumi 时，Kumi 的公网地址");
console.log("# KUMI_PUBLIC_URL=https://kumi.example.com");
if (appsDomain && !zoneName) console.log(`\n子域名模式还需要：*.${appsDomain} 的通配 DNS 记录，以及把路由 *.${appsDomain}/* 指到 ${dispatcher}（加 --zone <域名> 可自动配置）`);
