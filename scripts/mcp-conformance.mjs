#!/usr/bin/env node
// Kumi 作为 MCP 服务端的协议一致性检查（计划 T2.8 / T3.6 / T8.5）：用官方 SDK 客户端（@modelcontextprotocol/client v2）对一个**正在运行**的 Kumi 跑一遍。
//   - OAuth：SDK 自己走发现 → 动态注册 → PKCE + resource → 同意（用登录 Cookie 模拟浏览器提交同意页）→ 回调 iss 校验 → 换令牌；
//   - 两个协议版本（2026-07-28 / 2025-11-25）：server/discover / initialize、instructions、tools（resultType、ttlMs / cacheScope）、
//     resources / templates / prompts / skills（摘要与字节核对）、调用、进度、form elicitation 往返（选「拒绝」，不建任何东西）；
//   - HTTP 层：401 头、403 insufficient_scope、2026-07-28 的 GET 405、MCP-Protocol-Version 与 _meta 不一致 400、Origin 不合法 403。
// 用法：KUMI_URL=http://127.0.0.1:<端口> KUMI_EMAIL=… KUMI_PASSWORD=… [KUMI_WORKSPACE=ws_…] [KUMI_METRIC=spend] node scripts/mcp-conformance.mjs
// 只打结果表到标准输出；任何一项失败退出码 1。不读 .env。
import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";

const BASE = String(process.env.KUMI_URL || "").replace(/\/+$/, "");
if (!BASE || !process.env.KUMI_EMAIL || !process.env.KUMI_PASSWORD) {
  console.error("需要 KUMI_URL、KUMI_EMAIL、KUMI_PASSWORD");
  process.exit(2);
}
const results = [];
const check = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? "" });
  } catch (e) {
    results.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) });
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

// 登录（拿 Cookie）
const login = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: process.env.KUMI_EMAIL, password: process.env.KUMI_PASSWORD }) });
if (login.status !== 200) {
  console.error("登录失败：" + (await login.text()));
  process.exit(2);
}
const cookie = /^([^;]+)/.exec(login.headers.get("set-cookie") ?? "")[1];
const boot = await (await fetch(BASE + "/api/bootstrap", { headers: { cookie } })).json();
const WS = process.env.KUMI_WORKSPACE || boot.workspace.id;

/** 浏览器那一侧：打开授权地址 → 同意页接口 → 允许 */
async function approve(url, scopes) {
  const r = await fetch(url, { redirect: "manual" });
  const loc = r.headers.get("location") ?? "";
  if (r.status !== 302 || !loc.startsWith("/oauth/consent")) throw new Error(`授权地址没有跳到同意页（${r.status} ${loc.slice(0, 100)}）`);
  const browser = /^([^;]+)/.exec(r.headers.get("set-cookie") ?? "")?.[1] ?? "";
  const req = new URL(loc, BASE).searchParams.get("req");
  const h = { cookie: `${cookie}; ${browser}`, origin: BASE, "content-type": "application/json" };
  const view = await fetch(`${BASE}/api/oauth/requests/${req}`, { headers: h });
  if (view.status !== 200) throw new Error("同意页数据：" + view.status);
  const d = await fetch(`${BASE}/api/oauth/requests/${req}/decision`, { method: "POST", headers: h, body: JSON.stringify({ approve: true, workspaceId: WS, scopes }) });
  const body = await d.json();
  if (!body.redirect) throw new Error("同意没有返回回跳地址：" + JSON.stringify(body));
  return new URL(body.redirect);
}

function provider(scopes) {
  const store = {};
  return {
    store,
    get redirectUrl() {
      return "http://127.0.0.1:53682/callback";
    },
    get clientMetadata() {
      return { client_name: "Kumi MCP conformance", redirect_uris: ["http://127.0.0.1:53682/callback"], application_type: "native", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: scopes.join(" ") };
    },
    clientInformation: () => store.client,
    saveClientInformation: (c) => void (store.client = c),
    tokens: () => store.tokens,
    saveTokens: (t) => void (store.tokens = t),
    saveCodeVerifier: (v) => void (store.verifier = v),
    codeVerifier: () => store.verifier,
    redirectToAuthorization: async (url) => {
      store.authorizeUrl = url;
      store.callback = await approve(url.toString(), scopes);
    },
  };
}

async function connect(mode, prov, o = {}) {
  const mk = () => {
    const c = new Client({ name: "kumi-conformance", version: "1.0.0" }, { capabilities: o.capabilities ?? {}, ...(mode === "modern" ? { versionNegotiation: { mode: "auto" } } : {}) });
    if (o.onElicit) c.setRequestHandler("elicitation/create", async (r) => o.onElicit(r.params));
    return { c, t: new StreamableHTTPClientTransport(new URL(BASE + "/mcp"), { authProvider: prov }) };
  };
  let { c, t } = mk();
  try {
    await c.connect(t);
  } catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
    await t.finishAuth(prov.store.callback.searchParams.get("code"), prov.store.callback.searchParams.get("iss") ?? undefined);
    ({ c, t } = mk());
    await c.connect(t);
  }
  return c;
}

const full = provider(["kumi:read", "kumi:run", "kumi:write"]);
await check("OAuth：SDK 发现、动态注册、PKCE S256、resource、同意、iss、换令牌", async () => {
  const c = await connect("modern", full);
  await c.close();
  const u = full.store.authorizeUrl;
  assert(u.searchParams.get("code_challenge_method") === "S256", "不是 S256");
  assert(u.searchParams.get("resource") === BASE + "/mcp", "resource 不对");
  assert(full.store.callback.searchParams.get("iss") === BASE, "回调没带 iss");
  assert(/^kat_/.test(full.store.tokens.access_token), "没有访问令牌");
  return `client_id ${full.store.client.client_id}`;
});
const token = () => full.store.tokens.access_token;

for (const mode of ["modern", "legacy"]) {
  const label = mode === "modern" ? "2026-07-28" : "2025-11-25";
  let c;
  await check(`[${label}] 连接、协议版本、instructions`, async () => {
    c = await connect(mode, full);
    const v = c.getNegotiatedProtocolVersion?.();
    assert(v === label, `协商到 ${v}`);
    const ins = c.getInstructions?.() ?? "";
    assert(ins.length > 0 && ins.length <= 4096 && ins.slice(0, 512).includes("kumi_compute_metric"), "instructions 不合格");
    return v;
  });
  if (!c) continue;
  await check(`[${label}] tools/list（title、注解；只读令牌外的工具都在）`, async () => {
    const r = await c.listTools();
    const names = r.tools.map((t) => t.name);
    for (const n of ["kumi_guide", "kumi_compute_metric", "ask_kumi", "kumi_create_automation", "search", "fetch"]) assert(names.includes(n), "缺 " + n);
    assert(r.tools.every((t) => t.title && t.annotations), "有工具没有 title / 注解");
    return `${names.length} 个工具`;
  });
  await check(`[${label}] tools/call kumi_guide`, async () => {
    const r = await c.callTool({ name: "kumi_guide", arguments: { topic: "metrics" } });
    assert(/kumi-metrics/.test(r.structuredContent?.markdown ?? ""), "内容不对");
  });
  await check(`[${label}] resources / templates / prompts`, async () => {
    const res = await c.listResources();
    assert(res.resources.some((x) => x.uri === "skill://kumi-basics/SKILL.md"), "资源里没有技能");
    const tpl = await c.listResourceTemplates();
    assert(tpl.resourceTemplates.length === 2, "模板数不对");
    const read = await c.readResource({ uri: "skill://kumi-basics/SKILL.md" });
    assert(/name: kumi-basics/.test(read.contents[0].text), "读技能失败");
    const ps = await c.listPrompts();
    assert(ps.prompts.length === 6, "prompts 数不对");
    const p = await c.getPrompt({ name: "check_metric", arguments: { question: "上周花费" } });
    assert(/skill:\/\/kumi-basics/.test(p.messages[0].content.text), "prompt 没引用技能");
  });
  await check(`[${label}] 写操作的 form elicitation 往返（选拒绝，不建任何东西）`, async () => {
    let seen = null;
    const e = await connect(mode, full, { capabilities: { elicitation: { form: {} } }, onElicit: (p) => ((seen = p), { action: "accept", content: { decision: "deny" } }) });
    const r = await e.callTool({ name: "kumi_create_automation", arguments: { title: "一致性检查（会被拒绝）", instruction: "只是协议检查，不会建", schedule: { freq: "weekly", days: [1], time: "09:00" } } });
    await e.close();
    assert(seen && (seen.mode ?? "form") === "form", "没有弹表单");
    assert(r.structuredContent?.status === "rejected", "状态不是 rejected：" + JSON.stringify(r.structuredContent));
    return r.structuredContent.actionId;
  });
  await check(`[${label}] 进度（算指标时带 progressToken）`, async () => {
    const seen = [];
    const metric = process.env.KUMI_METRIC || "spend";
    const r = await c.callTool({ name: "kumi_compute_metric", arguments: { metric, period: "last_30_days" } }, { onprogress: (p) => seen.push(p) });
    for (let i = 1; i < seen.length; i++) assert(seen[i].progress > seen[i - 1].progress, "progress 不递增");
    return `status ${r.structuredContent?.status ?? (r.isError ? "error" : "?")} · ${seen.length} 条进度`;
  });
  await c.close().catch(() => {});
}

await check("Skills 扩展：skills/list 的摘要与字节 = resources/read 实际返回", async () => {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "kumi-conformance", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const rpc = async (method, params = {}) => {
    const r = await fetch(BASE + "/mcp", { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(method === "resources/read" ? { "mcp-name": params.uri } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }) });
    return r.json();
  };
  const list = (await rpc("skills/list")).result;
  assert(list.resultType === "complete" && list.ttlMs > 0, "skills/list 缺 resultType / ttlMs");
  for (const s of list.skills) {
    const f = s.resources.find((x) => x.uri === s.uri);
    const text = (await rpc("resources/read", { uri: s.uri })).result.contents[0].text;
    const bytes = Buffer.from(text, "utf8");
    assert(f.size === bytes.length && f.digest === "sha256:" + createHash("sha256").update(bytes).digest("hex"), `${s.uri} 摘要对不上`);
  }
  return `${list.skills.length} 个技能`;
});

await check("HTTP：没令牌 401 + WWW-Authenticate；2026-07-28 的 GET 405；版本头不一致 400；Origin 不合法 403", async () => {
  const r401 = await fetch(BASE + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert(r401.status === 401 && /resource_metadata=/.test(r401.headers.get("www-authenticate") ?? ""), "401 头不对");
  const g = await fetch(BASE + "/mcp", { headers: { authorization: `Bearer ${token()}`, accept: "text/event-stream", "mcp-protocol-version": "2026-07-28" } });
  assert(g.status === 405, "GET 不是 405：" + g.status);
  const body = (v) => JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": v, "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } });
  const mm = await fetch(BASE + "/mcp", { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", "mcp-method": "tools/list" }, body: body("2026-07-28") });
  assert(mm.status === 400, "版本不一致不是 400：" + mm.status);
  const o = await fetch(BASE + "/mcp", { method: "POST", headers: { authorization: `Bearer ${token()}`, origin: "https://evil.example", "content-type": "application/json" }, body: body("2026-07-28") });
  assert(o.status === 403, "Origin 不是 403：" + o.status);
});

await check("HTTP：只读令牌调写工具 → 403 insufficient_scope（scope 写全）", async () => {
  const ro = provider(["kumi:read"]);
  const c = await connect("modern", ro);
  await c.close();
  const r = await fetch(BASE + "/mcp", { method: "POST", headers: { authorization: `Bearer ${ro.store.tokens.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "kumi_create_automation" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "kumi_create_automation", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "x", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } }) });
  const w = r.headers.get("www-authenticate") ?? "";
  assert(r.status === 403 && /insufficient_scope/.test(w) && /kumi:read kumi:write/.test(w), `${r.status} ${w}`);
});

const width = Math.max(...results.map((r) => r.name.length));
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name.padEnd(width)}  ${String(r.detail).slice(0, 160)}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} / ${results.length} 通过`);
process.exit(failed ? 1 : 0);
