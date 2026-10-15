// ui 组 · 模块 1：⌘K 搜索与导航、侧栏每个入口、路由深链刷新（含不存在的 id、viewer 打开别人的私有内容）
// 用法：node ui-nav.mjs [只跑的用例前缀]；副本名 ui-nav
import { makeCopy, Server, roles, runCase, log, seed, sleep, expect } from "./plib.mjs";
import { openPage, settle, pageState, shot, closeBrowser, unexpected, W_DESK, W_NARROW, JSONL } from "./ui-lib.mjs";

const ONLY = process.argv[2] || "";
const M = "ui-nav";
const S = seed();
const N = Number(process.env.N || 3);
const dir = makeCopy("ui-nav");
const srv = new Server(dir);
await srv.start();
log("ui-nav", srv.base, srv.pid);
const base = srv.base;
const R = await roles(base);
const boot = await R.owner.ok("/bootstrap");
const kumiId = boot.assistant.agentId;
const ID = {
  session: "session_24d7759daf52487580566ebc071bac6e",
  agent: "agent_9d5f81d703a7402ab94b87278322c659",
  privAgent: "agent_6ccbdd9551b04b8bb7b8c2a7aa7225bb",
  integ: S.integrations.meta,
  folder: "folder_744102216c01494d825413c23ccde74e",
  table: S.assets["10 月投放表"],
  page: S.assets["双11复盘"],
  csv: S.assets["会员名单.csv"],
  privFile: "artifact_f73a4b475b024b0c8d8b135dadb10d03",
  app: "artifact_c42c89d8806b43648ba879400450e1c4",
  privApp: "artifact_f28dc17e375b4c80a1c5683f6c89ff8f",
  evrun: "evrun_5e20acd8c00f46c59b7e143f77191302",
  evset: "evalset_4e031dbd59a64e3e97cb434df5260459",
  scene: S.ontologies["双 11 投放"].id,
  rule: S.rules["ROAS 连续 3 天低于 1.5"],
};
// 金副本按当时的 3008 数据重建后，同名会话可能有好几个、侧栏「最近」也会变（稳定性 C4 复测）：同名的任一个都算对；侧栏取当前最近的一个会话
const META_SESSIONS = new Set(((await R.owner.ok(`/sessions?q=${encodeURIComponent("昨天 Meta 花了多少钱")}&limit=50`)).items ?? []).map((x) => x.id));
META_SESSIONS.add(ID.session);
const RECENT = ((await R.owner.ok("/sessions?limit=1")).items ?? [])[0];
const run = (name, fn) => (!ONLY || name.startsWith(ONLY) ? runCase(M, name, N, fn, JSONL) : null);
// 期望内：模型目录、版本探测之类的 4xx 不算（具体用例里另加）
const BASE_ALLOW = [/favicon/, /\/invoke\b/, /status of 404 \(Not Found\)$/];  // 应用自己的取数（invoke）属于应用内容，不算外壳问题

/** 打开 → 断言页面正常 → reload → 再断言；返回问题列表 */
async function deep(p, hash, { expectHash, allow = [], wantText } = {}) {
  const bad = [];
  p.reset();
  await p.page.goto(base + "/" + hash);
  await settle(p.page, 700);
  const s1 = await pageState(p.page);
  await p.page.reload();
  await settle(p.page, 700);
  const s2 = await pageState(p.page);
  for (const [k, s] of [["首次", s1], ["刷新后", s2]]) {
    if (s.errorBoundary) bad.push(`${k}错误边界：${s.snippet}`);
    if (s.mainLen < 15 && !s.iframes) bad.push(`${k}主区几乎空白（${s.mainLen} 字）`);
    if (expectHash && !(expectHash instanceof RegExp ? expectHash.test(s.hash) : s.hash === expectHash)) bad.push(`${k}地址 ${s.hash}，期望 ${expectHash}`);
    if (wantText && !(await p.page.evaluate((w) => document.body.innerText.includes(w), wantText))) bad.push(`${k}页面里没有「${wantText}」`);
  }
  if (/^#\/apps\/res/.test(hash)) allow = [...allow, /status of 40[34] \(/];
  if (s1.h1 !== s2.h1 && !hash.includes("add=1")) bad.push(`刷新前后标题不同：「${s1.h1}」→「${s2.h1}」`);
  const e = unexpected(p.errs, [...BASE_ALLOW, ...allow]);
  if (e.length) bad.push("报错：" + [...new Set(e)].slice(0, 5).join(" ; "));
  return { bad, s1, s2 };
}

// ---------- 1. ⌘K ----------
async function openSearch(page, narrow) {
  // 首页 / 会话页输入框自动聚焦时 ⌘K 不抢（设计如此，另有用例专门记录）：这里先让焦点离开输入框
  await page.evaluate(() => document.activeElement?.blur?.());
  await page.keyboard.press(narrow ? "Control+k" : "Meta+k");
  const input = page.getByRole("combobox");
  await input.waitFor({ state: "visible", timeout: 5000 });
  return input;
}
const options = (page) => page.$$eval('[role="listbox"] [role="option"]', (els) => els.map((e) => ({ text: e.innerText.trim(), sel: e.getAttribute("aria-selected") })));
const groups = (page) => page.$$eval('[role="listbox"] p[role="presentation"]', (els) => els.map((e) => e.innerText.trim()));

for (const [vpName, vp] of [["1280", W_DESK], ["420", W_NARROW]]) {
  const narrow = vp === W_NARROW;
  await run(`⌘K 打开/聚焦/Esc 关闭 @${vpName}`, async (i) => {
    const p = await openPage(R.owner, vp);
    try {
      await p.page.goto(base + "/#/assets");
      await settle(p.page);
      const input = await openSearch(p.page, narrow);
      const focused = await p.page.evaluate(() => document.activeElement?.getAttribute("role"));
      expect(focused === "combobox", `打开后焦点不在搜索框（在 ${focused}）`);
      // 空搜索：最近会话 / Agent 分组
      const g0 = await groups(p.page);
      const geo = await p.page.evaluate(() => { const d = document.querySelector('[role="dialog"]'); const r = d.getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth, sw: document.scrollingElement.scrollWidth }; });
      if (i === 1) await shot(p.page, `nav-cmdk-empty-${vpName}`);
      await p.page.keyboard.press("Escape");
      await p.page.waitForTimeout(300);
      const still = await p.page.$('[role="dialog"] [role="combobox"]');
      const bad = [];
      if (still) bad.push("Esc 后对话框没关");
      if (geo.l < 0 || geo.r > geo.w + 1) bad.push(`对话框超出窗口 ${geo.l}–${geo.r}/${geo.w}`);
      if (!g0.length) bad.push("空搜索没有任何分组");
      // 关掉后焦点回到页面、地址不变
      const h = await p.page.evaluate(() => location.hash);
      if (h !== "#/assets") bad.push(`Esc 后地址变了 ${h}`);
      // 再按一次能重新打开（快捷键不失效）
      await openSearch(p.page, narrow);
      const e = unexpected(p.errs, BASE_ALLOW);
      if (e.length) bad.push("报错：" + e.join(" ; "));
      return { ok: !bad.length, detail: bad.join("；") || `空搜索分组：${g0.join("/")}` };
    } finally { await p.close(); }
  });

  await run(`⌘K 中文搜索「模型」回车跳到设置 @${vpName}`, async (i) => {
    const p = await openPage(R.owner, vp);
    try {
      await p.page.goto(base + "/#/");
      await settle(p.page);
      const input = await openSearch(p.page, narrow);
      await input.fill("模型");
      await p.page.waitForTimeout(700);
      const opts = await options(p.page);
      const g = await groups(p.page);
      if (i === 1) await shot(p.page, `nav-cmdk-zh-${vpName}`);
      const idx = opts.findIndex((o) => o.text.includes("模型连接"));
      expect(idx >= 0, `结果里没有「模型连接」：${opts.map((o) => o.text).join(" | ")}`);
      // 方向键移到那一项再回车
      const cur = opts.findIndex((o) => o.sel === "true");
      for (let k = cur; k < idx; k++) await p.page.keyboard.press("ArrowDown");
      const sel = (await options(p.page)).findIndex((o) => o.sel === "true");
      expect(sel === idx, `方向键后高亮在 ${sel}，期望 ${idx}`);
      await p.page.keyboard.press("Enter");
      await settle(p.page);
      const s = await pageState(p.page);
      const bad = [];
      if (s.hash !== "#/settings/models") bad.push(`回车后地址 ${s.hash}`);
      if (await p.page.$('[role="dialog"] [role="combobox"]')) bad.push("回车后对话框没关");
      const e = unexpected(p.errs, BASE_ALLOW);
      if (e.length) bad.push("报错：" + e.join(" ; "));
      return { ok: !bad.length, detail: bad.join("；") || `分组 ${g.join("/")}；${opts.length} 项` };
    } finally { await p.close(); }
  });

  await run(`⌘K 英文搜索「Meta」分组+点击会话结果 @${vpName}`, async (i) => {
    const p = await openPage(R.owner, vp);
    try {
      await p.page.goto(base + "/#/ontology");
      await settle(p.page);
      const input = await openSearch(p.page, narrow);
      await input.fill("Meta");
      // 等会话服务端结果（停顿 200ms 再请求）
      await p.page.waitForFunction(() => !document.body.innerText.includes("正在搜索会话"), null, { timeout: 8000 }).catch(() => {});
      await p.page.waitForTimeout(400);
      const opts = await options(p.page);
      const g = await groups(p.page);
      if (i === 1) await shot(p.page, `nav-cmdk-en-${vpName}`);
      const bad = [];
      if (!g.some((x) => x.includes("会话"))) bad.push(`没有会话分组（${g.join("/")}）`);
      if (!opts.some((o) => o.text.includes("Meta 广告"))) bad.push("没有搜到系统集成「Meta 广告」");
      // 方向键首尾循环：在第一项按↑到最后一项
      await p.page.keyboard.press("ArrowUp");
      const last = (await options(p.page)).findIndex((o) => o.sel === "true");
      if (last !== opts.length - 1) bad.push(`↑ 没有从第一项循环到最后一项（在 ${last}/${opts.length - 1}）`);
      // 点击第一个会话结果
      const sess = p.page.locator('[role="option"]').filter({ hasText: "昨天 Meta 花了多少钱" }).first();
      if (!(await sess.count())) bad.push("会话结果里没有「昨天 Meta 花了多少钱？」");
      else {
        await sess.click();
        await settle(p.page, 800);
        const s = await pageState(p.page);
        if (!META_SESSIONS.has(s.hash.replace(/^#\/c\//, "").replace(/\?.*$/, ""))) bad.push(`点会话后地址 ${s.hash}`);
        if (s.errorBoundary || s.mainLen < 15) bad.push("会话页没出来");
      }
      const e = unexpected(p.errs, BASE_ALLOW);
      if (e.length) bad.push("报错：" + e.join(" ; "));
      return { ok: !bad.length, detail: bad.join("；") || `分组 ${g.join("/")}` };
    } finally { await p.close(); }
  });
}

for (const h of ["#/", `#/c/${ID.session}`]) await run(`⌘K 在输入框有焦点的页面能打开（${h}）`, async () => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/" + h);
    await settle(p.page, 800);
    const focus = await p.page.evaluate(() => document.activeElement?.tagName + "[" + (document.activeElement?.getAttribute("aria-label") || "") + "]");
    await p.page.keyboard.press("Meta+k");
    await p.page.waitForTimeout(600);
    const opened = !!(await p.page.$('[role="dialog"] [role="combobox"]'));
    return { ok: opened, detail: opened ? `焦点 ${focus}` : `打开页面后焦点在 ${focus}，按 ⌘K 没有反应（侧栏写着 ⌘K）` };
  } finally { await p.close(); }
});

await run("⌘K 拼音/无结果/查看全部", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  try {
    await p.page.goto(base + "/#/");
    await settle(p.page);
    const input = await openSearch(p.page, false);
    const bad = [];
    await input.fill("shenji"); // 「操作审计」拼音
    await p.page.waitForTimeout(1200);
    let opts = await options(p.page);
    if (!opts.some((o) => o.text.includes("操作审计"))) bad.push(`拼音 shenji 搜不到「操作审计」：${opts.map((o) => o.text).slice(0, 5).join(" | ")}`);
    await input.fill("zzqq不存在的东西");
    await p.page.waitForTimeout(900);
    const empty = await p.page.evaluate(() => document.querySelector('[role="listbox"]').innerText);
    if (!/没有匹配/.test(empty)) bad.push(`无结果时没有提示：「${empty.slice(0, 60)}」`);
    if (i === 1) await shot(p.page, "nav-cmdk-noresult");
    // 搜「走查」：会话很多，应出现「查看全部」并带搜索词跳到全部会话
    await input.fill("走查");
    await p.page.waitForFunction(() => !document.body.innerText.includes("正在搜索会话"), null, { timeout: 8000 }).catch(() => {});
    await p.page.waitForTimeout(400);
    opts = await options(p.page);
    const more = opts.findIndex((o) => /查看全部/.test(o.text));
    if (more < 0) bad.push(`搜「走查」没有「查看全部」：${opts.length} 项`);
    else {
      await p.page.locator('[role="option"]').nth(more).click();
      await settle(p.page);
      const h = await p.page.evaluate(() => location.hash);
      if (!/q=/.test(h)) bad.push(`「查看全部」跳到 ${h}，没带搜索词`);
      const st = await pageState(p.page);
      if (st.errorBoundary || st.mainLen < 15) bad.push("「查看全部」目标页没出来");
    }
    const e = unexpected(p.errs, BASE_ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") };
  } finally { await p.close(); }
});

await run("⌘K 查看者：不列 Agent 新会话、不列所有者专属设置", async () => {
  const p = await openPage(R.viewer, W_DESK);
  try {
    await p.page.goto(base + "/#/");
    await settle(p.page);
    const input = await openSearch(p.page, false);
    const g0 = await groups(p.page);
    const bad = [];
    if (g0.some((x) => x.includes("开始新会话"))) bad.push("查看者空搜索里有「Agent · 开始新会话」");
    await input.fill("成员");
    await p.page.waitForTimeout(700);
    const opts = await options(p.page);
    if (opts.some((o) => o.text.includes("工作空间设置 → 成员"))) bad.push("查看者能搜到「工作空间设置 → 成员」");
    await input.fill("审计");
    await p.page.waitForTimeout(700);
    if ((await options(p.page)).some((o) => o.text.includes("操作审计"))) bad.push("查看者能搜到「操作审计」");
    const e = unexpected(p.errs, BASE_ALLOW);
    if (e.length) bad.push("报错：" + e.join(" ; "));
    return { ok: !bad.length, detail: bad.join("；") || `空搜索分组 ${g0.join("/")}` };
  } finally { await p.close(); }
});

// ---------- 2. 侧栏每个入口 ----------
const SIDEBAR = [
  { label: "本体", hash: "#/ontology" },
  { label: "资产库", hash: "#/assets" },
  { label: "自动化", hash: "#/automations" },
  { label: "连接与能力", hash: "#/connections/integrations" },
  { label: "探索应用", hash: "#/apps" },
  { label: "全部会话", hash: /^#\/sessions/ },
  { label: "Ontology Atlas", hash: /^#\/apps\/(res|store)(:|%3A)/ },
  { label: "ptengine 客户分析", hash: /^#\/apps\/(res|store)(:|%3A)/ },
  ...(RECENT ? [{ label: RECENT.name, hash: `#/c/${RECENT.id}` }] : []),
  { label: "新会话", hash: /^#\/(\?.*)?$/ },
];
for (const [vpName, vp] of [["1280", W_DESK], ["420", W_NARROW]]) {
  const narrow = vp === W_NARROW;
  await run(`侧栏每个入口 @${vpName}`, async (i) => {
    const p = await openPage(R.owner, vp);
    const bad = [];
    try {
      await p.page.goto(base + "/#/settings/data");
      await settle(p.page);
      for (const it of SIDEBAR) {
        p.reset();
        if (narrow) {
          await p.page.getByRole("button", { name: "打开菜单" }).click();
          await p.page.waitForTimeout(350);
        }
        const scope = narrow ? p.page.locator('[role="dialog"]') : p.page.locator("aside").first();
        const target = scope.getByText(it.label, { exact: false }).first();
        if (!(await target.count())) { bad.push(`找不到入口「${it.label}」`); if (narrow) await p.page.keyboard.press("Escape"); continue; }
        await target.click();
        await settle(p.page, 600);
        const s = await pageState(p.page);
        const okHash = it.hash instanceof RegExp ? it.hash.test(s.hash) : s.hash === it.hash;
        if (!okHash) bad.push(`「${it.label}」→ ${s.hash}`);
        if (s.errorBoundary) bad.push(`「${it.label}」错误边界`);
        if (s.mainLen < 15 && !s.iframes) bad.push(`「${it.label}」主区空白`);
        if (narrow && (await p.page.$('[role="dialog"] aside'))) bad.push(`「${it.label}」点了后菜单抽屉没收起`);
        if (s.overflow) bad.push(`「${it.label}」${s.overflow}`);
        const cutHard = s.cut.filter((c) => !c.includes("可滑动"));
        if (narrow && cutHard.length) bad.push(`「${it.label}」被截断：${cutHard.join(",")}`);
        const e = unexpected(p.errs, BASE_ALLOW);
        if (e.length) bad.push(`「${it.label}」报错：${[...new Set(e)].slice(0, 3).join(" ; ")}`);
        if (i === 1) await shot(p.page, `nav-sidebar-${vpName}-${it.label}`);
      }
      // 通知铃铛
      p.reset();
      const bell = p.page.getByRole("button", { name: /通知/ }).first();
      if (await bell.count()) {
        await bell.click();
        await settle(p.page, 500);
        const pop = await p.page.evaluate(() => { const d = document.querySelector('[role="dialog"],[data-radix-popper-content-wrapper]'); if (!d) return null; const r = d.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight, txt: d.innerText.slice(0, 80) }; });
        if (!pop) bad.push("点铃铛没弹出通知");
        else if (pop.l < -1 || pop.r > pop.w + 1 || pop.b > pop.h + 1) bad.push(`通知弹层出了窗口 ${Math.round(pop.l)}–${Math.round(pop.r)} / 底 ${Math.round(pop.b)}（窗口 ${pop.w}×${pop.h}）`);
        if (i === 1) await shot(p.page, `nav-sidebar-${vpName}-通知`);
        await p.page.keyboard.press("Escape");
        const e = unexpected(p.errs, BASE_ALLOW);
        if (e.length) bad.push(`通知报错：${e.join(" ; ")}`);
      } else bad.push("找不到通知铃铛");
      // 账号菜单 → 工作空间设置
      p.reset();
      if (narrow) { await p.page.getByRole("button", { name: "打开菜单" }).click(); await p.page.waitForTimeout(350); }
      const acct = (narrow ? p.page.locator('[role="dialog"]') : p.page.locator("aside").first()).getByText("Martech 工作空间").last();
      await acct.click();
      await p.page.waitForTimeout(400);
      const item = p.page.getByRole("menuitem", { name: /工作空间设置/ });
      if (!(await item.count())) bad.push("账号菜单里没有「工作空间设置」");
      else {
        await item.first().click();
        await settle(p.page);
        const s = await pageState(p.page);
        if (!s.hash.startsWith("#/settings")) bad.push(`「工作空间设置」→ ${s.hash}`);
        if (s.errorBoundary || s.mainLen < 15) bad.push("「工作空间设置」页没出来");
      }
      return { ok: !bad.length, detail: bad.join("；") };
    } finally { await p.close(); }
  });
}

// ---------- 3. 深链刷新 ----------
const OWNER_LINKS = [
  ["#/", "#/"], [`#/?agent=${ID.agent}`], [`#/c/${ID.session}`], ["#/sessions"], ["#/sessions?q=Meta"], ["#/sessions?kind=debug"], ["#/sessions?kind=app"],
  [`#/agents/${ID.agent}`], [`#/agents/${ID.agent}?tab=capabilities`], [`#/agents/${ID.agent}?tab=quality`], [`#/agents/${kumiId}`, /^#\/settings\/assistant/], ["#/agents", "#/connections/agents"],
  ["#/connections/integrations"], [`#/connections/integrations?id=${ID.integ}`], ["#/connections/skills"], ["#/connections/mcp"], ["#/connections/agents"],
  ["#/assets"], [`#/assets?folder=${ID.folder}`], [`#/assets/${ID.table}`], [`#/assets/${ID.page}`], [`#/assets/${ID.csv}`],
  ["#/apps"], ["#/apps/mine"], ["#/apps/installed"], [`#/apps/res:${ID.app}`], [`#/apps/res:${ID.app}/settings`], [`#/apps/res:${ID.app}/settings#sharing`],
  [`#/evals/runs/${ID.evrun}`], [`#/evals/sets/${ID.evset}`],
  ["#/ontology"], ["#/ontology/core"], ...["types", "links", "constraints", "metrics", "actions", "objects"].map((t) => [`#/ontology/core?tab=${t}`]), [`#/ontology/${ID.scene}`], [`#/ontology/${ID.scene}?tab=metrics`],
  ["#/automations"], ["#/automations?tab=mine"], ["#/automations?tab=paused"], [`#/automations/${ID.rule}`],
  ...["assistant", "models", "members", "billing", "usage", "api-keys", "publish", "sharing", "audit", "data", "personalization"].map((t) => [`#/settings/${t}`]),
  ["#/settings/assistant/quality"], ["#/settings/assistant/quality/runs"], ["#/settings/assistant/quality/sets"], ["#/settings/models?add=1", "#/settings/models"],
  ["#/store"], ["#/subscriptions"],
];
await run("深链刷新：所有者 × 全部路由 @1280", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  const bad = [];
  try {
    for (const [h, exp] of OWNER_LINKS) {
      const r = await deep(p, h, { expectHash: exp });
      if (r.bad.length) bad.push(`${h}：${r.bad.join("，")}`);
      if (i === 1 && /settings|ontology\/core$|assets\/|apps\/res|automations\/|evals/.test(h)) await shot(p.page, `deep-owner-1280-${h}`);
    }
    return { ok: !bad.length, detail: bad.join(" ‖ ") || `${OWNER_LINKS.length} 条` };
  } finally { await p.close(); }
});
await run("深链刷新：所有者 × 全部路由 @420（几何）", async (i) => {
  const p = await openPage(R.owner, W_NARROW);
  const bad = [];
  try {
    for (const [h, exp] of OWNER_LINKS) {
      const r = await deep(p, h, { expectHash: exp });
      const geo = [];
      if (r.s2.overflow) geo.push(r.s2.overflow);
      const hard = r.s2.cut.filter((c) => !c.includes("可滑动"));
      if (hard.length) geo.push("截断 " + hard.join(","));
      if (r.bad.length || geo.length) bad.push(`${h}：${[...r.bad, ...geo].join("，")}`);
      if (i === 1) await shot(p.page, `deep-owner-420-${h}`);
    }
    return { ok: !bad.length, detail: bad.join(" ‖ ") || `${OWNER_LINKS.length} 条` };
  } finally { await p.close(); }
});

const MISSING = [
  "#/c/session_doesnotexist0000", `#/assets/artifact_doesnotexist0000`, "#/agents/agent_doesnotexist0000", "#/ontology/ontology_doesnotexist0000",
  "#/automations/rule_doesnotexist0000", "#/automations/auto_doesnotexist0000", "#/evals/runs/evrun_doesnotexist0000", "#/evals/sets/evalset_doesnotexist0000",
  "#/apps/res:artifact_doesnotexist0000", "#/reviews/review_doesnotexist0000", "#/l/badtoken000", "#/invite/badtoken000", "#/assets?folder=folder_doesnotexist0000",
  "#/settings/nonexistent", "#/what/ever", "#/c/%E0%A4%A",
];
const ALLOW_MISSING = [/http 40[34] /, /console: Failed to load resource: the server responded with a status of 40[34]/];
await run("不存在的 id：友好提示、不白屏、刷新后一致", async (i) => {
  const p = await openPage(R.owner, W_DESK);
  const bad = [];
  const seen = [];
  try {
    for (const h of MISSING) {
      const r = await deep(p, h, { allow: ALLOW_MISSING });
      const s = r.s2;
      if (r.bad.length) bad.push(`${h}：${r.bad.join("，")}`);
      // 期望：要么回到合理页面（地址被改写），要么在原地写明「不存在 / 没有权限」
      const redirected = s.hash !== h;
      if (!redirected && !s.notFoundish) bad.push(`${h}：既没跳走也没说不存在（${s.snippet.slice(-80)}）`);
      seen.push(`${h}→${redirected ? s.hash : "原地"}${s.notFoundish ? "·有提示" : ""}`);
      if (i === 1) await shot(p.page, `missing-${h}`);
    }
    return { ok: !bad.length, detail: (bad.join(" ‖ ") || "") + " ‖ 表现：" + seen.join("；") };
  } finally { await p.close(); }
});

const PRIVATE = [`#/c/${ID.session}`, `#/assets/${ID.privFile}`, `#/apps/res:${ID.privApp}`, `#/apps/res:${ID.privApp}/settings`, `#/agents/${ID.privAgent}`, `#/evals/runs/${ID.evrun}`, `#/settings/audit`, `#/settings/members`, `#/settings/billing`, `#/settings/assistant`, `#/settings/assistant/quality`, "#/store", "#/subscriptions"];
for (const role of ["viewer", "member"]) {
  await run(`${role} 打开所有者私有内容 / 无权限页`, async (i) => {
    const p = await openPage(R[role], W_DESK);
    const bad = [];
    const seen = [];
    try {
      for (const h of PRIVATE) {
        const r = await deep(p, h, { allow: ALLOW_MISSING });
        const s = r.s2;
        if (r.bad.length) bad.push(`${h}：${r.bad.join("，")}`);
        const redirected = s.hash !== h;
        // 不能露出私有内容：会话名 / 文件名
        const leak = await p.page.evaluate(() => /昨天 Meta 花了多少钱|表单收集器-源码|ptengine-dashboard|\[走查\] 花费问答 1/.test(document.querySelector("main")?.innerText || ""));
        if (leak) bad.push(`${h}：主区露出了私有内容的名字`);
        if (!redirected && !s.notFoundish) bad.push(`${h}：既没跳走也没说没有权限（${s.snippet.slice(-80)}）`);
        seen.push(`${h}→${redirected ? s.hash : "原地"}${s.notFoundish ? "·有提示" : ""}`);
        if (i === 1) await shot(p.page, `private-${role}-${h}`);
      }
      return { ok: !bad.length, detail: (bad.join(" ‖ ") || "") + " ‖ 表现：" + seen.join("；") };
    } finally { await p.close(); }
  });
}

await closeBrowser();
await srv.stop();
log("ui-nav 完成");
