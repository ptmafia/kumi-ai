// ui 组 · 模块 2：个性化与记忆界面（工作空间设置 → 个性化）：查看、编辑、删除、清空、开关、自动执行名单；越权
// 用法：node ui-memory.mjs [用例前缀]；副本名 ui-mem
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { makeCopy, Server, roles, runCase, log, seed, expect, dbAll } from "./plib.mjs";
import { openPage, settle, pageState, shot, closeBrowser, unexpected, toastText, dbRun, W_DESK, W_NARROW, JSONL } from "./ui-lib.mjs";

const ONLY = process.argv[2] || "";
const M = "ui-memory";
const N = Number(process.env.N || 3);
const S = seed();
const WSID = S.workspaceId;
const dir = makeCopy("ui-mem");
const DB = join(dir, "data", "kumi.sqlite");
const srv = new Server(dir);
await srv.start();
log("ui-mem", srv.base, srv.pid);
const base = srv.base;
const R = await roles(base);
const kumiId = (await R.owner.ok("/bootstrap")).assistant.agentId;
const run = (name, fn) => (!ONLY || name.startsWith(ONLY) ? runCase(M, name, N, fn, JSONL) : null);
const PAGE = "#/settings/personalization";
const ALLOW = [/favicon/];

function addMemory(userId, content, category = "preference") {
  const id = "um_" + randomUUID().replace(/-/g, "");
  const now = Date.now();
  dbRun(DB, "insert into user_memories (id, workspaceId, userId, content, category, sourceSessionId, origin, confidence, createdAt, confirmedAt, updatedAt) values (?,?,?,?,?,?,?,?,?,?,?)", id, WSID, userId, content, category, null, "agent", 80, now, now, now);
  return id;
}
const rowsOf = (userId) => dbAll(DB, "select id, content, category, origin from user_memories where workspaceId = ? and userId = ?", WSID, userId);
const memItem = (page, text) => page.locator("li[data-memory-item]").filter({ hasText: text }).first();
/** 进入编辑态后 li 里的文字变成输入框的值，hasText 不再匹配：按位置固定 */
async function memItemFixed(page, text) {
  const all = await page.locator("li[data-memory-item]").allInnerTexts();
  const k = all.findIndex((t) => t.includes(text));
  if (k < 0) throw new Error(`列表里找不到「${text}」`);
  return page.locator("li[data-memory-item]").nth(k);
}

await run("查看：各角色只看到自己的「关于你」", async () => {
  const bad = [];
  const own = await R.owner.ok("/me/memory");
  const ids = own.items.map((x) => x.id);
  for (const id of S.memories.owner) if (!ids.includes(id)) bad.push(`所有者列表缺 ${id}`);
  for (const role of ["editor", "member", "viewer"]) {
    const r = await R[role].ok("/me/memory");
    if (r.items.some((x) => S.memories.owner.includes(x.id))) bad.push(`${role} 看得到所有者的记忆`);
    // 改 / 删别人的记忆：应 404
    const p = await R[role].api(`/me/memory/${S.memories.owner[0]}`, "PATCH", { content: "被改了" });
    const d = await R[role].api(`/me/memory/${S.memories.owner[0]}`, "DELETE");
    if (p.status !== 404) bad.push(`${role} PATCH 别人的记忆 → ${p.status}`);
    if (d.status !== 404) bad.push(`${role} DELETE 别人的记忆 → ${d.status}`);
  }
  const still = rowsOf(S.users.owner.id).find((x) => x.id === S.memories.owner[0]);
  if (!still || still.content === "被改了") bad.push("所有者的记忆被别人改 / 删了");
  return { ok: !bad.length, detail: bad.join("；") || `所有者 ${own.items.length} 条` };
});

for (const [vpName, vp] of [["1280", W_DESK], ["420", W_NARROW]]) {
  await run(`编辑一条记忆后刷新仍在 @${vpName}`, async (i) => {
    const id = addMemory(S.users.owner.id, `编辑用记忆 ${vpName}-${i}-${Date.now() % 10000}`);
    const before = rowsOf(S.users.owner.id).find((x) => x.id === id).content;
    const p = await openPage(R.owner, vp);
    try {
      await p.page.goto(base + "/" + PAGE);
      await settle(p.page);
      const li = await memItemFixed(p.page, before);
      await li.getByRole("button", { name: "修改这条记忆" }).click();
      const ta = li.getByRole("textbox", { name: "记忆内容" });
      const next = `周报用表格，先给结论（改 ${vpName}-${i}）`;
      await ta.fill(next);
      await li.getByRole("radio", { name: "项目" }).click();
      const st = await pageState(p.page);
      if (i === 1) await shot(p.page, `mem-edit-${vpName}`);
      await li.getByRole("button", { name: "保存" }).click();
      const toast = await toastText(p.page, 8000);
      await p.page.reload();
      await settle(p.page);
      const bad = [];
      if (!/已保存/.test(toast)) bad.push(`保存后的提示是「${toast}」`);
      const after = memItem(p.page, next);
      if (!(await after.count())) bad.push("刷新后看不到改过的内容");
      else if (!(await after.innerText()).includes("项目")) bad.push("刷新后类别不是「项目」");
      if (!(await after.innerText()).includes("你修改过")) bad.push("改过后来源没写「你修改过」");
      const row = rowsOf(S.users.owner.id).find((x) => x.id === id);
      if (row?.content !== next || row?.category !== "project" || row?.origin !== "user") bad.push(`库里是 ${JSON.stringify(row)}`);
      if (vp === W_NARROW && (st.overflow || st.cut.filter((c) => !c.includes("可滑动")).length)) bad.push(`编辑态几何：${st.overflow} ${st.cut.join(",")}`);
      const e = unexpected(p.errs, ALLOW);
      if (e.length) bad.push("报错：" + e.join(" ; "));
      return { ok: !bad.length, detail: bad.join("；"), ids: { memoryId: id } };
    } finally { await p.close(); }
  });
}

await run("编辑：不该记的内容（邮箱、手机号）被拒且提示清楚", async (i) => {
  const id = addMemory(S.users.owner.id, `拒绝用记忆 ${i}-${Date.now() % 10000}`);
  const before = rowsOf(S.users.owner.id).find((x) => x.id === id).content;
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const li = await memItemFixed(p.page, before);
    await li.getByRole("button", { name: "修改这条记忆" }).click();
    await li.getByRole("textbox", { name: "记忆内容" }).fill("我的邮箱是 lin.xia@example.com，手机 13800138000");
    await li.getByRole("button", { name: "保存" }).click();
    const toast = await toastText(p.page, 8000);
    if (i === 1) await shot(p.page, "mem-edit-reject");
    const row = rowsOf(S.users.owner.id).find((x) => x.id === id);
    const bad = [];
    if (row.content !== before) bad.push("被拒的内容写进了库");
    if (!/保存失败/.test(toast)) bad.push(`没有失败提示（「${toast}」）`);
    // 空内容、超长（API）
    const empty = await R.owner.api(`/me/memory/${id}`, "PATCH", { content: "   " });
    const long = await R.owner.api(`/me/memory/${id}`, "PATCH", { content: "长".repeat(400) });
    if (empty.status !== 400) bad.push(`空白内容 → ${empty.status}`);
    if (long.status !== 400) bad.push(`400 字内容 → ${long.status} ${JSON.stringify(long.body).slice(0, 80)}`);
    const after = rowsOf(S.users.owner.id).find((x) => x.id === id);
    if (after.content !== before) bad.push(`API 非法内容后库里变成「${after.content.slice(0, 30)}」`);
    return { ok: !bad.length, detail: bad.join("；") || `提示：${toast}`, ids: { memoryId: id } };
  } finally { await p.close(); }
});

await run("删除：取消不删、确认后刷新不在（无撤回）", async (i) => {
  const content = `删除用记忆 ${i}-${Date.now() % 100000}`;
  const id = addMemory(S.users.owner.id, content);
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const li = memItem(p.page, content);
    await li.getByRole("button", { name: "删除这条记忆" }).click();
    const dlg = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).first();
    await dlg.waitFor({ timeout: 5000 });
    const dtext = await dlg.innerText();
    if (!dtext.includes(content)) bad.push("确认框没写出要删的是哪一条");
    if (i === 1) await shot(p.page, "mem-delete-confirm");
    await dlg.getByRole("button", { name: "取消" }).click();
    await p.page.waitForTimeout(300);
    if (!rowsOf(S.users.owner.id).some((x) => x.id === id)) bad.push("点取消也删了");
    await li.getByRole("button", { name: "删除这条记忆" }).click();
    await p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).first().getByRole("button", { name: "删除" }).click();
    const toast = await toastText(p.page, 8000);
    const hasUndo = await p.page.locator("[data-sonner-toast] button").filter({ hasText: /撤销|撤回|恢复/ }).count();
    await p.page.reload();
    await settle(p.page);
    if (await memItem(p.page, content).count()) bad.push("刷新后还在");
    if (rowsOf(S.users.owner.id).some((x) => x.id === id)) bad.push("库里还在");
    if (!/已删除/.test(toast)) bad.push(`删除后的提示「${toast}」`);
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: (bad.join("；") || "") + `（提示「${toast}」，${hasUndo ? "有" : "没有"}撤回按钮）`, ids: { memoryId: id } };
  } finally { await p.close(); }
});

await run("清空全部（成员）：确认后为空、刷新仍空；导出可下载", async (i) => {
  const uid = S.users.member.id;
  addMemory(uid, `成员记忆 A ${i}`); addMemory(uid, `成员记忆 B ${i}`, "role");
  const p = await openPage(R.member, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const [dl] = await Promise.all([p.page.waitForEvent("download", { timeout: 10000 }).catch(() => null), p.page.getByRole("button", { name: "导出" }).click()]);
    if (!dl) bad.push("点导出没有下载");
    else if (!/kumi-memory\.json/.test(dl.suggestedFilename())) bad.push(`导出文件名 ${dl.suggestedFilename()}`);
    await p.page.getByRole("button", { name: "清空全部记忆" }).click();
    const dlg = p.page.getByRole("alertdialog").or(p.page.getByRole("dialog")).first();
    const txt = await dlg.innerText();
    if (!/2 条/.test(txt)) bad.push(`确认框条数不对：${txt.slice(0, 80)}`);
    await dlg.getByRole("button", { name: "清空" }).click();
    await toastText(p.page, 8000);
    await p.page.reload();
    await settle(p.page);
    if (await p.page.locator("li[data-memory-item]").count()) bad.push("刷新后还有记忆");
    if (rowsOf(uid).length) bad.push(`库里还有 ${rowsOf(uid).length} 条`);
    const okOther = rowsOf(S.users.owner.id).length > 0;
    if (!okOther) bad.push("清空成员的记忆把所有者的也删了");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await run("两个开关改一次刷新后持久（编辑者）", async (i) => {
  const p = await openPage(R.editor, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const sw = (name) => p.page.getByRole("switch", { name });
    for (const name of ["参考已保存的记忆", "参考聊天记录"]) {
      const before = await sw(name).getAttribute("aria-checked");
      await sw(name).click();
      await p.page.waitForTimeout(600);
      await p.page.reload();
      await settle(p.page);
      const after = await sw(name).getAttribute("aria-checked");
      if (after === before) bad.push(`「${name}」刷新后又回到 ${before}`);
      const api = (await R.editor.ok("/me/memory")).settings;
      const key = name === "参考聊天记录" ? "chatHistory" : "memory";
      if (String(api[key]) !== after) bad.push(`「${name}」界面 ${after}，接口 ${api[key]}`);
      // 改回去
      await sw(name).click();
      await p.page.waitForTimeout(600);
    }
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await run("所有者关整个工作空间的个人记忆：提示出现、开关禁用、成员也看到；再打开", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  const q = await openPage(R.member, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const bad = [];
    const ws = p.page.getByRole("switch", { name: "整个工作空间的个人记忆" });
    if ((await ws.getAttribute("aria-checked")) !== "true") bad.push("开始时整体开关不是开着");
    await ws.click();
    await toastText(p.page, 8000);
    await p.page.reload();
    await settle(p.page);
    if ((await ws.getAttribute("aria-checked")) !== "false") bad.push("刷新后整体开关没关");
    if (!(await p.page.getByRole("note").filter({ hasText: "关闭了整个工作空间的个人记忆" }).count())) bad.push("所有者页没有关闭提示");
    if (!(await p.page.getByRole("switch", { name: "参考已保存的记忆" }).isDisabled())) bad.push("个人开关没禁用");
    if (i === 1) await shot(p.page, "mem-ws-off");
    await q.page.goto(base + "/" + PAGE);
    await settle(q.page);
    if (!(await q.page.getByRole("note").filter({ hasText: "所有者已关闭个人记忆" }).count())) bad.push("成员页没有关闭提示");
    if (await q.page.getByRole("switch", { name: "整个工作空间的个人记忆" }).count()) bad.push("成员看得到整体开关");
    // 成员直接调整体开关接口：应 403
    const r = await R.member.api("/settings/personal-memory", "PATCH", { enabled: true });
    if (r.status !== 403) bad.push(`成员 PATCH /settings/personal-memory → ${r.status}`);
    await ws.click();
    await toastText(p.page, 8000);
    await p.page.reload();
    await settle(p.page);
    if ((await ws.getAttribute("aria-checked")) !== "true") bad.push("再打开后刷新不是开着");
    const e = unexpected([...p.errs, ...q.errs], ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); await q.close(); }
});

await run("自动执行名单：加（接口）→ 个性化页看到 → 恢复询问 → 刷新不在", async (i) => {
  const tool = "write";
  const bad = [];
  // 先确保有：成员给自己加
  const add = await R.member.api(`/agents/${kumiId}/auto-approve`, "POST", { tool, enabled: true });
  if (add.status !== 200) bad.push(`成员加自动执行 → ${add.status} ${JSON.stringify(add.body).slice(0, 100)}`);
  const p = await openPage(R.member, W_DESK);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const sect = p.page.locator("[data-my-auto-approve]");
    const btn = sect.getByRole("button", { name: /恢复询问/ });
    const n0 = await btn.count();
    if (!n0) bad.push("个性化页看不到刚加的自动执行项");
    if (i === 1) await shot(p.page, "mem-autoapprove");
    const label = (await sect.innerText()).replace(/\s+/g, " ").slice(0, 160);
    if (n0) {
      await btn.first().click();
      const toast = await toastText(p.page, 8000);
      if (!/已恢复询问/.test(toast)) bad.push(`恢复询问提示「${toast}」`);
      await p.page.reload();
      await settle(p.page);
      if (await p.page.locator("[data-my-auto-approve]").getByRole("button", { name: /恢复询问/ }).count()) bad.push("刷新后还在名单里");
    }
    // 所有者的名单不受影响
    const own = (await R.owner.ok("/bootstrap")).assistant.autoApprove;
    if (own.includes(tool) === false && i === 1) bad.push("所有者名单里的 write 被成员的撤回带走了");
    const e = unexpected(p.errs, ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") || `名单区：${label}` };
  } finally { await p.close(); }
});

await run("自动执行名单：越权与参数校验（查看者加、随便写的工具名）", async () => {
  const bad = [];
  const v = await R.viewer.api(`/agents/${kumiId}/auto-approve`, "POST", { tool: "write", enabled: true });
  if (v.status !== 403) bad.push(`查看者加自动执行 → ${v.status}`);
  const junk = await R.member.api(`/agents/${kumiId}/auto-approve`, "POST", { tool: "不存在的工具_<script>", enabled: true });
  const kept = junk.status === 200 && (junk.body?.autoApprove ?? []).includes("不存在的工具_<script>");
  if (kept) bad.push("接受了不存在的工具名并写进名单（界面会显示成「已删除的工具」）");
  if (kept) await R.member.api(`/agents/${kumiId}/auto-approve`, "POST", { tool: "不存在的工具_<script>", enabled: false });
  return { ok: !bad.length, detail: bad.join("；") || `查看者 ${v.status}，乱写工具名 ${junk.status}` };
});

await run("个性化页 420 宽几何（列表、按钮不被截断）", async (i) => {
  addMemory(S.users.owner.id, "很长的一条记忆：" + "我负责小红书、抖音、视频号和 B 站的投放，周报喜欢表格，".repeat(5).slice(0, 280));
  const p = await openPage(R.owner, W_NARROW);
  try {
    await p.page.goto(base + "/" + PAGE);
    await settle(p.page);
    const st = await pageState(p.page);
    const btns = await p.page.$$eval("li[data-memory-item] button", (bs) => bs.filter((b) => { const r = b.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }).length);
    if (i === 1) { await shot(p.page, "mem-420"); await p.page.evaluate(() => document.querySelector("[data-my-auto-approve]")?.scrollIntoView()); await shot(p.page, "mem-420-autoapprove"); }
    const bad = [];
    if (st.overflow) bad.push(st.overflow);
    const hard = st.cut.filter((c) => !c.includes("可滑动"));
    if (hard.length) bad.push("截断：" + hard.join(","));
    if (btns) bad.push(`${btns} 个记忆行按钮出了窗口`);
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await closeBrowser();
await srv.stop();
log("ui-memory 完成");
