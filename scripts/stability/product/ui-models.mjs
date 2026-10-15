// ui 组 · 模块 3：模型连接（新建参数校验、测试成功/失败文案、设为默认、删除保护、非所有者只读、无模型引导）
// 本地假模型服务（127.0.0.1）模拟成功 / 401 / 500 / 连不上；真实模型只在「测试已有 openrouter 连接」用（每次一句 Reply with OK）。
// 用法：node ui-models.mjs [用例前缀]；副本名 ui-models
import { createServer } from "node:http";
import { makeCopy, Server, roles, runCase, log, seed, expect, freePort, Client, sleep } from "./plib.mjs";
import { openPage, settle, pageState, shot, closeBrowser, unexpected, toastText, W_DESK, W_NARROW, JSONL } from "./ui-lib.mjs";

const ONLY = process.argv[2] || "";
const M = "ui-models";
const N = Number(process.env.N || 3);
const S = seed();

// ---- 假模型 ----
const mockHits = [];
const mock = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    mockHits.push(req.url);
    if (req.url.startsWith("/e401/")) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "Incorrect API key provided: sk-proj-AbCdEf1234567890. You can find your API key at https://platform.openai.com/account/api-keys.", type: "invalid_request_error", code: "invalid_api_key" } }));
    }
    if (req.url.startsWith("/e500/")) {
      res.writeHead(502, { "content-type": "text/html" });
      return res.end("<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>openresty/1.21 upstream deepseek-gw-03.internal:8443</center></body></html>");
    }
    if (req.url.startsWith("/e404/")) {
      res.writeHead(404, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: "The model `gpt-9-ultra` does not exist or you do not have access to it.", type: "invalid_request_error", code: "model_not_found" } }));
    }
    let j = {};
    try { j = JSON.parse(raw || "{}"); } catch {}
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" }); chunk({ content: "OK" }); chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const MOCK = `http://127.0.0.1:${mock.address().port}`;
const DEAD = `http://127.0.0.1:${await freePort()}`;

const dir = makeCopy("ui-models");
const srv = new Server(dir);
await srv.start();
log("ui-models", srv.base, srv.pid, "mock", MOCK);
const base = srv.base;
const R = await roles(base);
const run = (name, fn) => (!ONLY || name.startsWith(ONLY) ? runCase(M, name, N, fn, JSONL) : null);
const PAGE = "#/settings/models";
const P_SUB = "provider_783d893213474f6d8cafea9441ce6e51"; // 低价(sub2api)：默认、7 个 Agent 用
const P_TOK = "provider_30e99b44c9e840f8944cdc251bce16e9"; // tokenops：1 个 Agent 用
const P_OR = "provider_617f8b25af064e0a95283d3ad53f2b04"; // openrouter-claude：Kumi 在用（deepseek）
// 失败文案里不该出现的：厂商名、内部地址、原始错误码、密钥片段、英文原文
const LEAK = /openai|platform\.|deepseek|anthropic|openresty|invalid_api_key|invalid_request_error|model_not_found|sk-proj|ECONNREFUSED|fetch failed|127\.0\.0\.1|internal|<html|Incorrect API key|does not exist/i;
const ALLOW = [/favicon/];
const providerBody = (name, url, extra = {}) => ({ kind: "provider", name, data: { protocol: "openai", baseUrl: url, model: "mock-1", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0, ...extra }, secret: "sk-test-123456" });
const providers = async (c = R.owner) => (await c.ok("/bootstrap")).resources.filter((r) => r.kind === "provider");

await run("新建参数校验（接口）：空名、空 key、坏 baseUrl、内网地址、超范围", async () => {
  const cases = [
    ["空名称", { ...providerBody("", MOCK + "/ok/v1") }],
    ["坏 baseUrl", providerBody("坏地址", "not a url")],
    ["ftp 协议", providerBody("ftp", "ftp://example.com/v1")],
    ["内网地址", providerBody("内网", "http://10.1.2.3/v1")],
    ["元数据地址", providerBody("元数据", "http://169.254.169.254/latest")],
    ["上下文超范围", providerBody("窗口", MOCK + "/ok/v1", { contextWindow: 10 })],
    ["空模型 ID", providerBody("空模型", MOCK + "/ok/v1", { model: "" })],
  ];
  const bad = [];
  const seen = [];
  const before = (await providers()).length;
  for (const [label, body] of cases) {
    const r = await R.owner.api("/resources", "POST", body);
    const msg = typeof r.body === "object" ? r.body?.error ?? JSON.stringify(r.body) : String(r.body);
    seen.push(`${label}→${r.status}「${String(msg).slice(0, 60)}」`);
    if (r.status !== 400) bad.push(`${label} → ${r.status}（期望 400）`);
    if (/zod|Expected|invalid_type|Required|ZodError|at \w+ \(/.test(String(msg))) bad.push(`${label} 的错误是内部原文：${String(msg).slice(0, 80)}`);
    if (r.status < 300) await R.owner.api(`/resources/${r.body.id}`, "DELETE");
  }
  // 空 key：先测试（草稿）应提示填 key
  const t = await R.owner.api("/providers/test", "POST", { name: "无 key", data: providerBody("x", MOCK + "/ok/v1").data, secret: "" });
  seen.push(`草稿测试空 key→${t.status}「${t.body?.error ?? ""}」`);
  if (t.status !== 400) bad.push(`空 key 草稿测试 → ${t.status}`);
  // 空 key 直接保存：允许（界面「仍然保存」也要求填 key），之后测试要说清楚
  const nokey = await R.owner.api("/resources", "POST", { ...providerBody("无 key 连接", MOCK + "/ok/v1"), secret: undefined });
  if (nokey.status === 201) {
    const tt = await R.owner.api(`/providers/${nokey.body.id}/test`, "POST", {});
    seen.push(`无 key 已保存→测试 ${tt.status}「${tt.body?.error ?? ""}」`);
    if (tt.status !== 400 || !/API Key/.test(tt.body?.error ?? "")) bad.push(`无 key 的连接测试 → ${tt.status} ${JSON.stringify(tt.body).slice(0, 80)}`);
    await R.owner.api(`/resources/${nokey.body.id}`, "DELETE");
  } else seen.push(`无 key 直接保存→${nokey.status}`);
  const after = (await providers()).length;
  if (after !== before) bad.push(`连接数 ${before}→${after}（坏请求留下了连接）`);
  return { ok: !bad.length, detail: (bad.join("；") || "") + " ‖ " + seen.join("；") };
});

async function openAdd(page) {
  await page.goto(base + "/#/settings/models?add=1");
  await settle(page, 600);
  const dlg = page.getByRole("dialog").filter({ hasText: "添加模型连接" }).first();
  await dlg.waitFor({ timeout: 8000 });
  return dlg;
}
async function pickProtocol(page, dlg, label) {
  const box = dlg.getByRole("combobox", { name: "接口协议" }).or(dlg.locator("#provider-protocol")).first();
  await box.click();
  await page.getByRole("option", { name: label }).first().click();
  await page.waitForTimeout(200);
}
async function fillForm(page, dlg, { name, url, model = "mock-1", key = "sk-test-123456" }) {
  await pickProtocol(page, dlg, "OpenAI / OpenAI 兼容接口");
  await dlg.locator("#provider-name").fill(name);
  await dlg.locator("#provider-baseurl").fill(url);
  const m = dlg.locator("#provider-model");
  if (await m.count()) await m.fill(model);
  else await dlg.getByLabel("模型 ID").fill(model);
  await dlg.getByLabel("API Key").fill(key);
}
const mainBtn = (dlg) => dlg.getByRole("button", { name: /^测试并保存$|^测试$/ }).last();

for (const [vpName, vp] of [["1280", W_DESK], ["420", W_NARROW]]) {
  await run(`表单校验：空表单与坏 baseUrl 就地报错、不发请求 @${vpName}`, async (i) => {
    const p = await openPage(R.owner, vp);
    try {
      const dlg = await openAdd(p.page);
      const bad = [];
      const hits = mockHits.length;
      const geo0 = await pageState(p.page);
      const box = await dlg.boundingBox();
      if (box && (box.x < -1 || box.x + box.width > vp.width + 1)) bad.push(`抽屉出了窗口 ${Math.round(box.x)}–${Math.round(box.x + box.width)}`);
      await mainBtn(dlg).click();
      await p.page.waitForTimeout(400);
      let txt = await dlg.innerText();
      if (!/请输入连接名称/.test(txt)) bad.push("空表单没提示「请输入连接名称」");
      if (!/请选择模型服务|请输入 Base URL/.test(txt)) bad.push("空表单没提示服务 / 地址");
      if (!/请填写 API Key/.test(txt)) bad.push("空表单没提示 API Key");
      await pickProtocol(p.page, dlg, "OpenAI / OpenAI 兼容接口");
      await dlg.locator("#provider-baseurl").fill("api.example.com/v1");
      await mainBtn(dlg).click();
      await p.page.waitForTimeout(300);
      txt = await dlg.innerText();
      if (!/Base URL 要以 http/.test(txt)) bad.push("坏 baseUrl 没就地提示");
      if (mockHits.length !== hits) bad.push("校验没过也发了请求");
      if (i === 1) await shot(p.page, `models-form-errors-${vpName}`);
      const st = await pageState(p.page);
      if (vp === W_NARROW) {
        const hard = st.cut.filter((c) => !c.includes("可滑动"));
        if (st.overflow) bad.push(st.overflow);
        if (hard.length) bad.push("截断：" + hard.join(","));
        // 底部按钮看得见
        const b = await mainBtn(dlg).boundingBox();
        if (!b || b.y + b.height > vp.height + 1 || b.x + b.width > vp.width + 1) bad.push(`主按钮不在窗口里 ${JSON.stringify(b)}`);
      }
      const e = unexpected(p.errs, ALLOW);
      if (e.length) bad.push("报错：" + e.join(" ; "));
      return { ok: !bad.length, detail: bad.join("；") };
    } finally { await p.close(); }
  });
}

await run("测试并保存：成功→保存、刷新仍在；删除（未被使用）", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  const name = `假模型 OK ${i}-${Date.now() % 10000}`;
  try {
    const dlg = await openAdd(p.page);
    await fillForm(p.page, dlg, { name, url: MOCK + "/ok/v1" });
    await mainBtn(dlg).click();
    // 保存后抽屉标题换成连接名：不再按「添加模型连接」找
    const st = p.page.getByRole("dialog").last().getByRole("status").first();
    await st.waitFor({ timeout: 30000 });
    const res = await st.innerText();
    const bad = [];
    if (!/连接成功/.test(res)) bad.push(`结果「${res}」`);
    if (i === 1) await shot(p.page, "models-test-ok");
    // 测试通过后的下一步按钮
    const nextBtn = await p.page.getByRole("dialog").last().getByRole("button").allInnerTexts();
    await p.page.keyboard.press("Escape");
    await p.page.reload();
    await settle(p.page);
    const row = p.page.getByRole("listitem").filter({ hasText: name });
    if (!(await row.count())) bad.push("刷新后列表里没有新连接");
    const pr = (await providers()).find((x) => x.name === name);
    if (!pr) bad.push("接口里没有新连接");
    else {
      // 删除：菜单 → 删除 → 确认
      await row.getByRole("button", { name: `更多操作 · ${name}` }).click();
      await p.page.getByRole("menuitem", { name: "删除" }).click();
      const cd = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).last();
      await cd.getByRole("button", { name: /^删除$/ }).click();
      const t = await toastText(p.page, 8000);
      await p.page.reload();
      await settle(p.page);
      if (await p.page.getByRole("listitem").filter({ hasText: name }).count()) bad.push("删除后刷新还在");
      if (!/已删除/.test(t)) bad.push(`删除提示「${t}」`);
    }
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") || `测试通过后按钮：${nextBtn.join("/")}` };
  } finally { await p.close(); }
});

for (const [label, url, key] of [["401 密钥错", MOCK + "/e401/v1", "sk-wrong"], ["502 网关错", MOCK + "/e500/v1", "sk-x"], ["模型不存在", MOCK + "/e404/v1", "sk-x"], ["连不上", DEAD + "/v1", "sk-x"]]) {
  await run(`测试失败文案：${label}（清楚、不露厂商名与内部错误、不保存）`, async (i) => {
    const p = await openPage(R.owner, W_DESK);
    try {
      const before = (await providers()).length;
      const dlg = await openAdd(p.page);
      await fillForm(p.page, dlg, { name: `失败 ${label} ${i}`, url, key });
      await mainBtn(dlg).click();
      const st = dlg.getByRole("status").first();
      await st.waitFor({ timeout: 40000 });
      await p.page.waitForFunction(() => !document.body.innerText.includes("测试中…"), null, { timeout: 40000 }).catch(() => {});
      const res = (await st.innerText()).replace(/\s+/g, " ");
      if (i === 1) await shot(p.page, `models-test-fail-${label}`);
      const bad = [];
      if (!/失败/.test(res)) bad.push(`没写失败：「${res}」`);
      const leak = res.match(LEAK);
      if (leak) bad.push(`文案露出「${leak[0]}」`);
      if (res.length > 260) bad.push(`文案太长（${res.length} 字）`);
      const after = (await providers()).length;
      if (after !== before) bad.push("测试失败也保存了");
      return { ok: !bad.length, detail: (bad.join("；") || "") + ` ‖ 实际文案：${res.slice(0, 240)}` };
    } finally { await p.close(); }
  });
}

await run("测试已有连接（真实模型 openrouter→deepseek）：成功提示", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const row = p.page.getByRole("listitem").filter({ hasText: "openrouter-claude" });
    await row.getByRole("button", { name: "测试" }).click();
    // 测试中：其他行的「测试」应禁用
    await p.page.waitForTimeout(150);
    const others = await p.page.getByRole("listitem").filter({ hasText: "tokenops" }).getByRole("button", { name: "测试" }).isDisabled().catch(() => null);
    const t = await toastText(p.page, 40000);
    if (i === 1) await shot(p.page, "models-test-real");
    const bad = [];
    if (!/连接成功/.test(t)) bad.push(`提示「${t.slice(0, 200)}」`);
    const leak = t.match(LEAK);
    if (!/连接成功/.test(t) && leak) bad.push(`失败文案露出「${leak[0]}」`);
    if (others === false) bad.push("测试中其他行的「测试」没禁用");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") || t };
  } finally { await p.close(); }
});

await run("设为默认：标签移动、刷新持久、再设回", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const row = (n) => p.page.getByRole("listitem").filter({ hasText: n });
    await row("tokenops").getByRole("button", { name: "更多操作 · tokenops" }).click();
    await p.page.getByRole("menuitem", { name: "设为默认模型" }).click();
    const t = await toastText(p.page, 8000);
    await p.page.reload();
    await settle(p.page);
    if (!(await row("tokenops").innerText()).includes("默认模型")) bad.push("刷新后 tokenops 没有「默认模型」");
    if ((await row("低价(sub2api)").innerText()).includes("默认模型")) bad.push("原默认还挂着「默认模型」");
    const b = await R.owner.ok("/bootstrap");
    if (b.settings.defaultProviderId !== P_TOK) bad.push(`接口 defaultProviderId=${b.settings.defaultProviderId}`);
    if (!/设为默认模型/.test(t)) bad.push(`提示「${t}」`);
    // 设回
    await row("低价(sub2api)").getByRole("button", { name: "更多操作 · 低价(sub2api)" }).click();
    await p.page.getByRole("menuitem", { name: "设为默认模型" }).click();
    await toastText(p.page, 8000);
    if ((await R.owner.ok("/bootstrap")).settings.defaultProviderId !== P_SUB) bad.push("设回失败");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await run("删除保护：被 Agent 使用的连接（界面挡住 + 接口 409）", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const row = p.page.getByRole("listitem").filter({ hasText: "低价(sub2api)" });
    await row.getByRole("button", { name: "更多操作 · 低价(sub2api)" }).click();
    await p.page.getByRole("menuitem", { name: "删除" }).click();
    const cd = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).last();
    await cd.waitFor();
    const txt = (await cd.innerText()).replace(/\s+/g, " ");
    const delBtn = cd.getByRole("button", { name: /^删除$/ });
    const disabled = (await delBtn.count()) ? await delBtn.isDisabled() : true;
    if (!disabled) bad.push("被使用的连接，确认框里的「删除」仍可点");
    if (!/Agent/.test(txt)) bad.push(`确认框没说谁在用：${txt.slice(0, 120)}`);
    if (!/默认/.test(txt)) bad.push("确认框没提它是默认模型");
    if (i === 1) await shot(p.page, "models-delete-blocked");
    await p.page.keyboard.press("Escape");
    const r = await R.owner.api(`/resources/${P_SUB}`, "DELETE");
    if (r.status !== 409) bad.push(`接口删除 → ${r.status}`);
    return { ok: !bad.length, detail: (bad.join("；") || "") + ` ‖ 确认框：${txt.slice(0, 160)} ‖ 接口：${r.status} ${r.body?.error ?? ""}` };
  } finally { await p.close(); }
});

await run("删除保护：默认模型 / Kumi 正在用的连接（没有 Agent 引用）", async (i) => {
  const bad = [];
  const notes = [];
  // A：一条新连接设为默认，然后删
  const a = await R.owner.ok("/resources", "POST", providerBody(`默认待删 ${i}`, MOCK + "/ok/v1"));
  await R.owner.ok("/settings/default-model", "PATCH", { providerId: a.id });
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const row = p.page.getByRole("listitem").filter({ hasText: `默认待删 ${i}` });
    await row.getByRole("button", { name: `更多操作 · 默认待删 ${i}` }).click();
    await p.page.getByRole("menuitem", { name: "删除" }).click();
    const cd = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).last();
    // 去掉连接名再判断（名字里本身带「默认」「Kumi」，第一轮误判为通过）
    const txt = (await cd.innerText()).replace(/\s+/g, " ").replaceAll(`默认待删 ${i}`, "<名>");
    if (i === 1) await shot(p.page, "models-delete-default");
    if (!/默认/.test(txt)) bad.push("删除默认模型时确认框没提「这是默认模型、删后改用哪条」");
    notes.push(`默认：${txt.slice(0, 120)}`);
    await cd.getByRole("button", { name: /^删除$/ }).click();
    await toastText(p.page, 8000);
    const b = await R.owner.ok("/bootstrap");
    notes.push(`删后 defaultProviderId=${b.settings.defaultProviderId ?? "无"}`);
    if (b.settings.defaultProviderId === a.id) notes.push("defaultProviderId 留着已删除的 id（选取时回退到最早有密钥的连接，界面不受影响）");
    // B：Kumi 在用的（Kumi 助手里选的）
    const k = await R.owner.ok("/resources", "POST", providerBody(`Kumi 在用 ${i}`, MOCK + "/ok/v1"));
    const view = await R.owner.ok("/settings/assistant");
    const put = await R.owner.api("/settings/assistant", "PUT", { providerId: k.id, model: "mock-1", baseVersion: view.settings.version });
    if (put.status !== 200) notes.push(`设 Kumi 模型 → ${put.status} ${JSON.stringify(put.body).slice(0, 80)}`);
    await p.page.reload();
    await settle(p.page);
    const krow = p.page.getByRole("listitem").filter({ hasText: `Kumi 在用 ${i}` });
    const usage = (await krow.innerText()).replace(/\s+/g, " ");
    await krow.getByRole("button", { name: `更多操作 · Kumi 在用 ${i}` }).click();
    await p.page.getByRole("menuitem", { name: "删除" }).click();
    const cd2 = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).last();
    const txt2 = (await cd2.innerText()).replace(/\s+/g, " ").replaceAll(`Kumi 在用 ${i}`, "<名>");
    const dis2 = await cd2.getByRole("button", { name: /^删除$/ }).isDisabled().catch(() => true);
    if (i === 1) await shot(p.page, "models-delete-kumi");
    notes.push(`Kumi 行：${usage.slice(0, 80)}；确认框：${txt2.slice(0, 120)}；删除按钮${dis2 ? "禁用" : "可点"}`);
    if (!dis2 && !/Kumi/.test(txt2)) bad.push("Kumi 正在用的连接：确认框既不挡也不提醒 Kumi 会改用别的模型");
    await p.page.keyboard.press("Escape");
    const r = await R.owner.api(`/resources/${k.id}`, "DELETE");
    notes.push(`接口删 Kumi 在用的 → ${r.status}`);
    if (r.status < 300) {
      const v2 = await R.owner.ok("/settings/assistant");
      notes.push(`删后 Kumi providerId=${v2.settings.providerId ?? "无"}`);
      if (v2.settings.providerId === k.id) notes.push("Kumi 设置留着已删除的 id（运行时回退工作空间默认；设置页显示「已删除的模型连接」）");
      await p.page.goto(base + "/#/settings/assistant");
      await p.page.reload();
      await settle(p.page, 600);
      const ast = (await p.page.evaluate(() => document.querySelector("main")?.innerText || "")).replace(/\s+/g, " ");
      const m = ast.match(/默认模型 Kumi 默认用它.{0,80}/);
      notes.push(`删后「Kumi 助手」页模型处：${m ? m[0] : ast.slice(0, 120)}`);
      if (i === 1) await shot(p.page, "models-kumi-dangling-assistant");
    } else await R.owner.api("/settings/assistant", "PUT", { providerId: P_OR, model: "~deepseek/deepseek-flash-latest", baseVersion: (await R.owner.ok("/settings/assistant")).settings.version });
    // 复原
    await R.owner.api("/settings/default-model", "PATCH", { providerId: P_SUB });
    const v3 = await R.owner.ok("/settings/assistant");
    if (v3.settings.providerId !== P_OR) await R.owner.api("/settings/assistant", "PUT", { providerId: P_OR, model: "~deepseek/deepseek-flash-latest", baseVersion: v3.settings.version });
    return { ok: !bad.length, detail: (bad.join("；") || "") + " ‖ " + notes.join(" ‖ ") };
  } finally { await p.close(); }
});

await run("非所有者：只读查看、没有添加 / 测试 / 删除，接口 403", async (i) => {
  const bad = [];
  for (const role of ["editor", "member", "viewer"]) {
    const p = await openPage(R[role], W_DESK);
    try {
      await p.page.goto(base + "/" + PAGE);
      await settle(p.page);
      const st = await pageState(p.page);
      if (st.errorBoundary || st.mainLen < 15) bad.push(`${role} 页面没出来`);
      if (await p.page.getByRole("button", { name: "添加模型连接" }).count()) bad.push(`${role} 有「添加模型连接」`);
      if (await p.page.getByRole("button", { name: /^测试$/ }).count()) bad.push(`${role} 有「测试」`);
      const view = p.page.getByRole("button", { name: "查看" }).first();
      if (await view.count()) {
        await view.click();
        await p.page.waitForTimeout(400);
        const dlg = p.page.getByRole("dialog").last();
        const txt = await dlg.innerText();
        if (!/只有工作空间所有者/.test(txt)) bad.push(`${role} 查看抽屉没说只读`);
        const editable = await dlg.locator("input:not([readonly]):not([disabled]):not([type=hidden])").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden" && !e.closest("[aria-hidden=true]")).map((e) => `${e.type}#${e.id}[${e.getAttribute("aria-label") || e.name || ""}]`));
        if (editable.length) bad.push(`${role} 只读抽屉里有可编辑输入框：${editable.join(",")}`);
        if (i === 1) await shot(p.page, `models-readonly-${role}`);
      } else bad.push(`${role} 没有「查看」按钮`);
      // 加载这页时不该有 403 噪音
      const e = unexpected(p.errs, ALLOW);
      if (e.length) bad.push(`${role} 报错：${e.join(" ; ")}`);
    } finally { await p.close(); }
    const c = R[role];
    const post = await c.api("/resources", "POST", providerBody("越权", MOCK + "/ok/v1"));
    const test = await c.api(`/providers/${P_OR}/test`, "POST", {});
    const del = await c.api(`/resources/${P_TOK}`, "DELETE");
    const def = await c.api("/settings/default-model", "PATCH", { providerId: P_TOK });
    for (const [k, r] of Object.entries({ post, test, del, def })) if (r.status !== 403) bad.push(`${role} ${k} → ${r.status}`);
  }
  return { ok: !bad.length, detail: bad.join("；") };
});

// ---- 无模型时的引导：全新工作空间 ----
await run("无模型引导：新工作空间首页出现「先添加模型连接」、可达；发消息看演示提示", async (i) => {
  const ws = await R.owner.ok("/workspaces", "POST", { name: `无模型 ${i}` });
  const wid = ws.id ?? ws.workspace?.id;
  const c = new Client(base);
  c.cookie = R.owner.cookie; c.workspace = wid;
  const bad = [];
  const notes = [];
  const provs = (await c.ok("/bootstrap")).resources.filter((r) => r.kind === "provider");
  if (provs.length) notes.push(`新工作空间已有 ${provs.length} 条连接`);
  for (const [vpName, vp] of [["1280", W_DESK], ["420", W_NARROW]]) {
    const p = await openPage(c, vp);
    try {
      await p.page.goto(base + "/#/");
      await settle(p.page, 800);
      // main c796de84 起首页第 0 步卡由「还没有接模型」提示条（NoModelBanner，data-no-model-banner）取代
      const card = p.page.locator("[data-no-model-banner]").first();
      if (!(await card.count())) { bad.push(`@${vpName} 首页没有「还没有接模型」提示`); continue; }
      const box = await card.boundingBox();
      if (box.y > vp.height) notes.push(`@${vpName} 引导卡在首屏以下（y=${Math.round(box.y)}）`);
      if (box.x < 0 || box.x + box.width > vp.width + 1) bad.push(`@${vpName} 引导卡出了窗口`);
      if (i === 1) await shot(p.page, `models-nomodel-home-${vpName}`);
      await card.getByRole("link", { name: "添加模型连接" }).click();
      await settle(p.page, 600);
      const dlg = p.page.getByRole("dialog").filter({ hasText: "添加模型连接" });
      if (!(await dlg.count())) bad.push(`@${vpName} 点了没打开添加表单`);
      const h = await p.page.evaluate(() => location.hash);
      if (h !== "#/settings/models") bad.push(`@${vpName} 地址 ${h}`);
      if (i === 1) await shot(p.page, `models-nomodel-add-${vpName}`);
      // 发一条消息：演示模式
      if (vp === W_DESK) {
        await p.page.keyboard.press("Escape");
        await p.page.goto(base + "/#/");
        await settle(p.page, 600);
        await p.page.locator("textarea[data-composer]").fill("昨天 Meta 花了多少钱？");
        await p.page.keyboard.press("Enter");
        await p.page.waitForURL(/#\/c\//, { timeout: 15000 }).catch(() => {});
        await settle(p.page, 4000);
        const body = await p.page.evaluate(() => document.querySelector("main")?.innerText || "");
        if (i === 1) await shot(p.page, `models-nomodel-chat`);
        const demoHint = /演示|添加模型连接|没有调用真实模型|模型连接/.test(body);
        if (!demoHint) bad.push("演示模式会话里看不出是演示、也没有去添加模型的入口");
        notes.push(`会话末尾：${body.replace(/\s+/g, " ").slice(-160)}`);
      }
      const e = unexpected(p.errs, ALLOW);
      if (e.length) bad.push(`@${vpName} 报错：${[...new Set(e)].slice(0, 4).join(" ; ")}`);
    } finally { await p.close(); }
  }
  return { ok: !bad.length, detail: (bad.join("；") || "") + " ‖ " + notes.join(" ‖ "), ids: { workspaceId: wid } };
});

await closeBrowser();
await srv.stop();
mock.close();
log("ui-models 完成");
