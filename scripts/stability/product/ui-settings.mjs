// ui 组 · 模块 4：设置各页（Kumi 助手设置 / 质量、权限与执行、数据与存储、订阅与用量、分享、操作审计）；开关改一次刷新持久；非所有者只读或无入口
// 用法：node ui-settings.mjs [用例前缀]；副本名 ui-settings
import { readFileSync } from "node:fs";
import { makeCopy, Server, roles, runCase, log, seed, expect } from "./plib.mjs";
import { openPage, settle, pageState, shot, closeBrowser, unexpected, toastText, W_DESK, W_NARROW, JSONL } from "./ui-lib.mjs";

const ONLY = process.argv[2] || "";
const M = "ui-settings";
const N = Number(process.env.N || 3);
const S = seed();
const dir = makeCopy("ui-settings");
const srv = new Server(dir);
await srv.start();
log("ui-settings", srv.base, srv.pid);
const base = srv.base;
const R = await roles(base);
const run = (name, fn) => (!ONLY || name.startsWith(ONLY) ? runCase(M, name, N, fn, JSONL) : null);
const ALLOW = [/favicon/];
const TABS = ["assistant", "models", "members", "billing", "usage", "api-keys", "publish", "sharing", "audit", "data", "personalization"];

async function saveAssistant(page) {
  const btn = page.getByRole("button", { name: /^保存$/ }).last();
  await btn.click();
  const t = await toastText(page, 10000);
  await page.waitForFunction(() => !document.body.innerText.includes("保存中…"), null, { timeout: 15000 }).catch(() => {});
  return t;
}

await run("Kumi 助手 · 团队说明与连接开关：保存后刷新持久", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/#/settings/assistant");
    await settle(p.page);
    const bad = [];
    const note = `我们是 DTC 护肤品牌的增长团队（第 ${i} 次）。先给结论。`;
    await p.page.getByRole("textbox", { name: "团队说明" }).fill(note);
    const sw = p.page.getByRole("switch", { name: "Kumi 使用「Shopify」" });
    const before = await sw.getAttribute("aria-checked");
    await sw.click();
    const t = await saveAssistant(p.page);
    await p.page.reload();
    await settle(p.page);
    const v = await p.page.getByRole("textbox", { name: "团队说明" }).inputValue();
    if (v !== note) bad.push(`刷新后团队说明「${v.slice(0, 40)}」`);
    if ((await sw.getAttribute("aria-checked")) === before) bad.push("刷新后 Shopify 开关又回去了");
    const api = (await R.owner.ok("/settings/assistant")).settings;
    if (api.teamNote !== note) bad.push("接口里团队说明不对");
    if (i === 1) await shot(p.page, "settings-assistant-saved");
    // 复原开关
    await sw.click();
    await saveAssistant(p.page);
    // 离开时没有未保存提醒残留
    const dirty = await p.page.getByRole("button", { name: /^保存$/ }).last().isEnabled();
    if (dirty) bad.push("保存后「保存」按钮仍可点（看起来还有未保存改动）");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") || `提示「${t}」` };
  } finally { await p.close(); }
});

await run("Kumi 助手 · 权限与执行：开关与上限改一次刷新持久、非法上限挡住保存", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/#/settings/assistant");
    await settle(p.page);
    const bad = [];
    const sw = p.page.getByRole("switch", { name: "数据表写入" });
    const before = await sw.getAttribute("aria-checked");
    await sw.click();
    // 非法上限：最多轮数 0
    const turns = p.page.locator("[data-assistant-permissions] input").first();
    const turnsLabel = await turns.evaluate((el) => el.closest("[role=group],div")?.innerText?.slice(0, 30) ?? "");
    const orig = await turns.inputValue();
    await turns.fill("0");
    await p.page.waitForTimeout(200);
    const saveBtn = p.page.getByRole("button", { name: /^保存$/ }).last();
    const blocked = await saveBtn.isDisabled();
    const errTxt = await p.page.locator("[data-assistant-permissions]").innerText();
    if (!blocked) bad.push(`上限填 0 时仍可保存（字段：${turnsLabel}）`);
    if (i === 1) await shot(p.page, "settings-permissions-invalid");
    await turns.fill(orig);
    await saveAssistant(p.page);
    await p.page.reload();
    await settle(p.page);
    if ((await p.page.getByRole("switch", { name: "数据表写入" }).getAttribute("aria-checked")) === before) bad.push("刷新后「数据表写入」又回去了");
    const api = (await R.owner.ok("/settings/assistant")).settings.permissions;
    if (String(api.tableWrite) === before) bad.push(`接口 tableWrite=${api.tableWrite}`);
    await p.page.getByRole("switch", { name: "数据表写入" }).click();
    await saveAssistant(p.page);
    // 接口：越界数字被夹到范围
    const v = (await R.owner.ok("/settings/assistant")).settings;
    const r = await R.owner.api("/settings/assistant", "PUT", { permissions: { limits: { maxTurns: 999999 } }, baseVersion: v.version });
    const after = (await R.owner.ok("/settings/assistant")).settings.permissions.limits.maxTurns;
    if (after === 999999) bad.push("接口接受了 maxTurns=999999");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    // 复原
    const v2 = (await R.owner.ok("/settings/assistant")).settings;
    await R.owner.api("/settings/assistant", "PUT", { permissions: { limits: { maxTurns: 200 } }, baseVersion: v2.version });
    return { ok: !bad.length, detail: (bad.join("；") || "") + ` ‖ 999999→${r.status}，存成 ${after}` };
  } finally { await p.close(); }
});

await run("Kumi 助手 · 质量：概览 / 评估任务 / 评估集 页签可切、刷新保持", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    const bad = [];
    for (const [h, tab] of [["#/settings/assistant/quality", "质量概览"], ["#/settings/assistant/quality/runs", "评估任务"], ["#/settings/assistant/quality/sets", "评估集"]]) {
      p.reset();
      await p.page.goto(base + "/" + h);
      await p.page.reload();
      await settle(p.page, 800);
      const s = await pageState(p.page);
      if (s.hash !== h) bad.push(`${h} 刷新后到了 ${s.hash}`);
      if (s.errorBoundary || s.mainLen < 30) bad.push(`${h} 没内容`);
      const e = unexpected(p.errs, ALLOW);
      if (e.length) bad.push(`${h} 报错：${e.join(" ; ")}`);
      if (i === 1) await shot(p.page, `settings-quality-${tab}`);
    }
    // 从设置页签点到质量
    await p.page.goto(base + "/#/settings/assistant");
    await settle(p.page);
    await p.page.getByRole("tab", { name: "质量" }).click();
    await settle(p.page);
    const h = await p.page.evaluate(() => location.hash);
    if (!h.startsWith("#/settings/assistant/quality")) bad.push(`点「质量」后地址 ${h}`);
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await run("分享 · 允许公开链接：开关改一次刷新持久", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/#/settings/sharing");
    await settle(p.page);
    const bad = [];
    const sw = p.page.getByRole("switch", { name: "允许公开链接" });
    const before = await sw.getAttribute("aria-checked");
    await sw.click();
    // 可能有确认框
    const cd = p.page.getByRole("alertdialog");
    let confirmText = "";
    if (await cd.count()) { confirmText = (await cd.innerText()).replace(/\s+/g, " ").slice(0, 100); if (i === 1) await shot(p.page, "settings-sharing-confirm"); await cd.getByRole("button").last().click(); }
    await p.page.waitForTimeout(600);
    await p.page.reload();
    await settle(p.page);
    const after = await sw.getAttribute("aria-checked");
    if (after === before) bad.push("刷新后又回去了");
    const api = await R.owner.ok("/settings/sharing");
    if (String(api.publicLinks) !== after) bad.push(`接口 publicLinks=${api.publicLinks}，界面 ${after}`);
    // 复原
    await sw.click();
    if (await cd.count()) await cd.getByRole("button").last().click();
    await p.page.waitForTimeout(600);
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: (bad.join("；") || "") + (confirmText ? ` ‖ 确认框：${confirmText}` : " ‖ 无确认框") };
  } finally { await p.close(); }
});

await run("操作审计 · 筛选、加载更多、导出 CSV", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/#/settings/audit");
    await settle(p.page, 800);
    const bad = [];
    const rows0 = await p.page.locator("table tbody tr").count();
    if (rows0 < 50) bad.push(`首屏只有 ${rows0} 行`);
    // 原样显示的操作代码（没翻译）
    const raw = await p.page.$$eval("table tbody tr", (trs) => trs.map((tr) => tr.innerText).filter((t) => /\b[a-z]+\.[a-z_.]+\b/.test(t)).slice(0, 3));
    // 加载更多
    const more = p.page.getByRole("button", { name: "加载更多" });
    if (await more.count()) {
      await more.click();
      await settle(p.page, 500);
      const rows1 = await p.page.locator("table tbody tr").count();
      if (rows1 <= rows0) bad.push(`加载更多后行数 ${rows0}→${rows1}`);
    } else bad.push("1268 条审计没有「加载更多」");
    // 按操作筛选
    await p.page.getByRole("combobox", { name: "操作", exact: true }).click();
    const opt = p.page.getByRole("option", { name: /删除了资源|删除资源|删除/ }).first();
    const optName = (await opt.count()) ? await opt.innerText() : "";
    if (optName) await opt.click(); else { await p.page.keyboard.press("Escape"); bad.push("操作下拉里没有「删除」类选项"); }
    await settle(p.page, 600);
    const rowsF = await p.page.locator("table tbody tr").allInnerTexts();
    if (optName && rowsF.some((t) => !t.includes(optName.trim().slice(0, 4)))) bad.push(`筛选「${optName}」后仍有别的操作：${rowsF.find((t) => !t.includes(optName.trim().slice(0, 4)))?.slice(0, 60)}`);
    if (i === 1) await shot(p.page, "settings-audit-filtered");
    // 导出（带当前筛选）
    const [dl] = await Promise.all([p.page.waitForEvent("download", { timeout: 20000 }).catch(() => null), p.page.getByRole("button", { name: "导出 CSV" }).click()]);
    let csvInfo = "";
    if (!dl) bad.push("导出没有下载");
    else {
      const path = await dl.path();
      const txt = readFileSync(path, "utf8");
      const lines = txt.split(/\r?\n/).filter(Boolean);
      csvInfo = `${dl.suggestedFilename()} ${lines.length} 行`;
      if (!txt.startsWith("﻿")) bad.push("CSV 没有 BOM（Excel 打开中文乱码）");
      if (optName && lines.length - 1 !== rowsF.length && rowsF.length < 100) bad.push(`CSV ${lines.length - 1} 行 ≠ 筛选后 ${rowsF.length} 行`);
    }
    // 清空筛选
    const clear = p.page.getByRole("button", { name: "清空筛选" });
    if (await clear.count()) { await clear.click(); await settle(p.page, 500); }
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: (bad.join("；") || "") + ` ‖ 筛选「${optName}」→${rowsF.length} 行；${csvInfo}；原样代码行：${raw.join(" | ").slice(0, 160)}` };
  } finally { await p.close(); }
});

await run("操作审计 · 接口游标分页：无重复、无遗漏、筛选一致", async () => {
  const bad = [];
  const seen = new Set();
  let before = null, pages = 0, total = 0;
  for (;;) {
    const r = await R.owner.ok(`/audit?limit=100${before ? `&before=${before}` : ""}`);
    const es = r.entries;
    pages++;
    for (const e of es) { if (seen.has(e.seq)) bad.push(`seq ${e.seq} 重复`); seen.add(e.seq); }
    total += es.length;
    if (es.length < 100) break;
    before = es.at(-1).seq;
    if (pages > 50) { bad.push("翻页超过 50 页"); break; }
  }
  const csv = await R.owner.api("/audit/export.csv");
  const csvRows = String(csv.body).split(/\r?\n/).filter(Boolean).length - 1;
  if (csvRows !== total) bad.push(`CSV ${csvRows} 行，翻页合计 ${total}`);
  const f = await R.owner.ok("/audit?limit=500&action=resource.delete");
  if (f.entries.some((e) => e.action !== "resource.delete")) bad.push("action 筛选混入别的操作");
  return { ok: !bad.length, detail: (bad.join("；") || "") + ` ‖ ${pages} 页 ${total} 条，CSV ${csvRows} 行` };
});

await run("订阅与用量：页面加载、不调 Stripe（所有者 / 成员）", async (i) => {
  const bad = [];
  for (const role of ["owner", "member"]) {
    const p = await openPage(R[role], W_DESK);
    const ext = [];
    p.page.on("request", (rq) => { if (/stripe\.com|js\.stripe/.test(rq.url())) ext.push(rq.url()); });
    try {
      for (const tab of role === "owner" ? ["billing", "usage"] : ["usage", "billing"]) {
        p.reset();
        await p.page.goto(base + `/#/settings/${tab}`);
        await p.page.reload();
        await settle(p.page, 800);
        const s = await pageState(p.page);
        if (s.errorBoundary || s.mainLen < 30) bad.push(`${role} ${tab} 没内容`);
        if (role === "member" && tab === "billing" && s.hash === "#/settings/billing") bad.push("成员能进「套餐与账单」");
        const e = unexpected(p.errs, ALLOW);
        if (e.length) bad.push(`${role} ${tab} 报错：${e.join(" ; ")}`);
        if (i === 1) await shot(p.page, `settings-${tab}-${role}`);
      }
      if (ext.length) bad.push(`${role} 加载页面就请求了 Stripe：${ext[0]}`);
    } finally { await p.close(); }
  }
  return { ok: !bad.length, detail: bad.join("；") };
});

const PRIV_API = [
  ["GET /audit", "/audit", "GET"], ["GET /audit/export.csv", "/audit/export.csv", "GET"], ["GET /settings/sharing", "/settings/sharing", "GET"],
  ["PATCH /settings/sharing", "/settings/sharing", "PATCH", { publicLinks: true }], ["GET /members", "/members", "GET"], ["PATCH /settings/publish", "/settings/publish", "PATCH", { enabled: false }],
];
for (const role of ["editor", "member", "viewer"]) {
  await run(`${role}：各设置页只读或无入口、不报错；越权接口 403`, async (i) => {
    const p = await openPage(R[role], W_DESK);
    const bad = [];
    const seen = [];
    try {
      // 能看到的分区（左侧导航）
      await p.page.goto(base + "/#/settings/models");
      await settle(p.page);
      const nav = await p.page.evaluate(() => [...document.querySelectorAll("main nav a, main nav button, [aria-label*='设置'] a")].map((e) => e.innerText.trim()).filter(Boolean));
      seen.push(`分区：${nav.join("/")}`);
      for (const tab of TABS) {
        p.reset();
        await p.page.goto(base + `/#/settings/${tab}`);
        await p.page.reload();
        await settle(p.page, 500);
        const s = await pageState(p.page);
        if (s.errorBoundary || s.mainLen < 15) bad.push(`${tab} 没内容`);
        const e = unexpected(p.errs, ALLOW);
        if (e.length) bad.push(`${tab} 报错：${[...new Set(e)].join(" ; ")}`);
        seen.push(`${tab}→${s.hash.replace("#/settings/", "")}`);
        if (i === 1 && s.hash === `#/settings/${tab}`) await shot(p.page, `settings-${role}-${tab}`);
      }
      // Kumi 助手：编辑者能改设置、权限只读；成员 / 查看者进不去
      if (role === "editor") {
        await p.page.goto(base + "/#/settings/assistant");
        await p.page.reload();
        await settle(p.page);
        const ta = p.page.getByRole("textbox", { name: "团队说明" });
        const editable = (await ta.count()) && !(await ta.getAttribute("readonly")) && (await ta.isEditable());
        const permSw = p.page.getByRole("switch", { name: "数据表写入" });
        const permLocked = (await permSw.count()) ? (await permSw.isDisabled()) || (await permSw.getAttribute("aria-readonly")) === "true" || (await permSw.getAttribute("aria-disabled")) === "true" : true;
        const pageTxt = (await p.page.locator("main").innerText()).replace(/\s+/g, " ");
        seen.push(`编辑者团队说明${editable ? "可改" : "只读"}，权限${permLocked ? "锁住" : "可改"}`);
        if (!permLocked) bad.push("编辑者能改「权限与执行」开关");
        // 页面文案与能力是否一致
        if (editable && /只有所有者能修改。/.test(pageTxt)) bad.push("编辑者能改团队说明，但页顶写着「只有所有者能修改」");
        // 接口：编辑者改权限应 403
        const v = (await R.editor.ok("/settings/assistant")).settings;
        const r = await R.editor.api("/settings/assistant", "PUT", { permissions: { tableWrite: false }, baseVersion: v.version });
        seen.push(`编辑者 PUT 权限 → ${r.status}`);
        const after = (await R.owner.ok("/settings/assistant")).settings.permissions.tableWrite;
        if (after === false) { bad.push("编辑者经接口改掉了 tableWrite"); const v2 = (await R.owner.ok("/settings/assistant")).settings; await R.owner.api("/settings/assistant", "PUT", { permissions: { tableWrite: true }, baseVersion: v2.version }); }
      } else {
        const r = await R[role].api("/settings/assistant", "PUT", { teamNote: "越权", baseVersion: 0 });
        if (r.status !== 403) bad.push(`${role} PUT /settings/assistant → ${r.status}`);
      }
      for (const [label, path, method, body] of PRIV_API) {
        const r = await R[role].api(path, method, body);
        if (r.status !== 403) bad.push(`${label} → ${r.status}`);
      }
      return { ok: !bad.length, detail: (bad.join("；") || "") + " ‖ " + seen.join("；") };
    } finally { await p.close(); }
  });
}

await run("设置各页 @420：几何（横向滚动、截断）", async (i) => {
  const p = await openPage(R.owner, W_NARROW);
  const bad = [];
  try {
    for (const h of [...TABS.map((t) => `#/settings/${t}`), "#/settings/assistant/quality", "#/settings/assistant/quality/runs"]) {
      p.reset();
      await p.page.goto(base + "/" + h);
      await p.page.reload();
      await settle(p.page, 600);
      const s = await pageState(p.page);
      const hard = s.cut.filter((c) => !c.includes("可滑动"));
      if (s.overflow) bad.push(`${h} ${s.overflow}`);
      if (hard.length) bad.push(`${h} 截断：${hard.join(",")}`);
      // 表单控件（筛选下拉、日期、输入框）放在可横向滑动的行里、首屏只露一半或看不见：用户发现不了
      const hidden = await p.page.evaluate(() => [...document.querySelectorAll("main input, main [role=combobox], main select")].filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.height && (r.right > innerWidth + 1 || r.left < -1); }).map((el) => `${el.getAttribute("aria-label") || el.type || el.tagName}（${Math.round(el.getBoundingClientRect().left)}–${Math.round(el.getBoundingClientRect().right)}）`));
      if (hidden.length) bad.push(`${h} 控件在窗口外（要横向滑动才看得到）：${hidden.join(",")}`);
      // 设置子导航：当前项是否整个露出来
      const activeNav = await p.page.evaluate(() => { const a = [...document.querySelectorAll("main nav [aria-current=page], main [aria-current=page]")][0]; if (!a) return null; const r = a.getBoundingClientRect(); return { t: a.innerText.trim(), l: Math.round(r.left), r: Math.round(r.right) }; });
      if (activeNav && (activeNav.r > W_NARROW.width + 1 || activeNav.l < -1)) bad.push(`${h} 子导航当前项「${activeNav.t}」露出不全（${activeNav.l}–${activeNav.r}）`);
      // 表格类页面（审计）：表格自己横向滚动可以，但页面不该
      if (i === 1) { await shot(p.page, `settings-420-${h}`); await p.page.evaluate(() => document.querySelector("main [data-slot=scroll], main")?.scrollTo?.(0, 99999)); }
    }
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await closeBrowser();
await srv.stop();
log("ui-settings 完成");
