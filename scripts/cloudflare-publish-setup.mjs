#!/usr/bin/env node
/**
 * 一键准备 Cloudflare Workers for Platforms 应用发布：建 dispatch namespace（已存在就复用）、
 * 通过 API 部署 dispatch Worker（sandbox/cloudflare-dispatch/worker.js）并开启 workers.dev，打印要写进服务端 .env 的几行。
 *
 *   CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/cloudflare-publish-setup.mjs [--namespace pi-studio-apps] [--dispatcher pi-studio-dispatch] [--apps-domain apps.example.com]
 *   ... node scripts/cloudflare-publish-setup.mjs --teardown   # 删除 dispatch Worker、namespace 里 Studio 发布的脚本与 namespace 本身
 *
 * 只操作参数指定的 namespace / Worker，不碰账号里其他资源。令牌需要 Workers Scripts:Edit 与 Workers for Platforms 权限。
 */
import { readFileSync } from "node:fs";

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
const ns = arg("namespace", "pi-studio-apps");
const dispatcher = arg("dispatcher", "pi-studio-dispatch");
const appsDomain = arg("apps-domain", "");
const base = (process.env.CF_API_BASE || "https://api.cloudflare.com/client/v4") + `/accounts/${account}`;

async function api(method, path, body, headers = {}) {
  const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, ...(body !== undefined ? { body } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === false) {
    const err = new Error(`${method} ${path} → ${r.status} ${JSON.stringify(j.errors ?? j)}`);
    err.status = r.status;
    throw err;
  }
  return j.result;
}

if (process.argv.includes("--teardown")) {
  await api("DELETE", `/workers/scripts/${dispatcher}?force=true`).catch((e) => console.warn("删除 dispatch Worker：", e.message));
  const scripts = await api("GET", `/workers/dispatch/namespaces/${ns}/scripts`).catch(() => []);
  for (const s of scripts ?? []) {
    if (!String(s.id).startsWith("a-")) continue; // 只删 Studio 发布的（脚本名 a-<工作空间>-<应用>）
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

const code = readFileSync(new URL("../sandbox/cloudflare-dispatch/worker.js", import.meta.url), "utf8");
const metadata = {
  main_module: "worker.js",
  compatibility_date: "2025-09-01",
  bindings: [{ type: "dispatch_namespace", name: "DISPATCHER", namespace: ns }, ...(appsDomain ? [{ type: "plain_text", name: "APPS_DOMAIN", text: appsDomain }] : [])],
};
const form = new FormData();
form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
form.append("worker.js", new Blob([code], { type: "application/javascript+module" }), "worker.js");
await api("PUT", `/workers/scripts/${dispatcher}`, form);
await api("POST", `/workers/scripts/${dispatcher}/subdomain`, JSON.stringify({ enabled: true, previews_enabled: false }), { "Content-Type": "application/json" });
const sub = (await api("GET", "/workers/subdomain")).subdomain;
const template = appsDomain ? `https://{name}.${appsDomain}/` : `https://${dispatcher}.${sub}.workers.dev/{name}/`;
console.log(`已部署 dispatch Worker：${dispatcher}`);
console.log("\n把下面几行写进 Studio 服务端的 .env（平台内置，工作空间只需在「设置 → 应用发布」里打开开关）：");
console.log(`CF_ACCOUNT_ID=${account}`);
console.log("CF_API_TOKEN=<与本次使用的 CF_API_TOKEN 相同；需要 Workers Scripts 编辑权限>");
console.log(`CF_PUBLISH_NAMESPACE=${ns}`);
console.log(`CF_PUBLISH_URL_TEMPLATE=${template}`);
if (appsDomain) console.log(`\n子域名模式还需要：*.${appsDomain} 的通配 DNS 记录，以及把路由 *.${appsDomain}/* 指到 ${dispatcher}`);
