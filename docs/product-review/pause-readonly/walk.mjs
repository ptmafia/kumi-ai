// fix/pause-readonly 验收走查（测试环境：生产构建 + 独立假平台 + 真实模型；3008 库只读备份的副本 + 门槛种子）。
// 用法：STAB_ROOT=… STAB_W=<worktree> STAB_FAKE_URL=http://127.0.0.1:<port> SHOTS=<dir> node walk.mjs <step> [step…]
//   步骤：reject（对话 → 确认卡 → 拒绝）、approve（对话 → 确认卡 → 确认，假平台 3 次写）、home（首页「今天」→ 准备暂停 → 确认卡 → 拒绝）、
//         ro-chat（只读集成：对话 → 只能读 + 开启写权限）、ro-enable（点开启写权限，看到保存写动作的确认卡后拒绝）、ro-home（只读：首页 → 准备暂停）
// 不读 .env；所有者密码是副本里的一次性密码。
import { createRequire } from "node:module";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const W = process.env.STAB_W;
const ROOT = process.env.STAB_ROOT;
const SHOTS = process.env.SHOTS;
mkdirSync(SHOTS, { recursive: true });
const require = createRequire(W + "/package.json");
const { chromium } = require("playwright-core");
const lib = await import(W + "/scripts/stability/lib.mjs");
const { Server, setModel, Client, dbAll, dbRun, fakeCtl, seedInfo, sleep } = lib;
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const steps = process.argv.slice(2);
const LOG = join(SHOTS, "..", "walk-log.txt");
const REC = join(SHOTS, "..", "walk-rec.jsonl");
const t0 = Date.now();
const log = (s) => { const l = `[${new Date().toLocaleTimeString("zh-CN", { hour12: false })} +${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`; console.log(l); appendFileSync(LOG, l + "\n"); };
const COMPOSER = "发送给 Agent 的消息";
const TZ = "Asia/Shanghai";
const PROMPT = "把上周 ROAS 最差的 3 个广告活动准备暂停，先给我确认";

const srv = new Server();
if (process.env.MODEL) setModel(process.env.MODEL);
log(`服务起来了（${await srv.start()}ms）：${srv.base}`);
const seed = seedInfo();
const pw = readFileSync(join(ROOT, ".onetime-pw"), "utf8").trim();
const c = new Client(srv.base, "zh");
await c.login(seed.users.owner.email, pw, WS);
c.headers = ((h) => () => ({ ...h.call(c), "x-time-zone": TZ }))(c.headers);
const browser = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const [ck, ...rest] = c.cookie.split("=");

async function openPage() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", timezoneId: TZ });
  await ctx.addCookies([{ name: ck, value: rest.join("="), url: srv.base }]);
  await ctx.addInitScript((w) => localStorage.setItem("kumi-workspace", w), WS);
  const page = await ctx.newPage();
  await page.goto(srv.base + "/#/");
  await page.getByRole("textbox", { name: COMPOSER }).last().waitFor({ timeout: 60000 });
  return { ctx, page };
}
const sidOf = (page) => /#\/c\/([^/?]+)/.exec(page.url())?.[1] ?? null;
async function shot(page, name, loc) {
  const p = join(SHOTS, `${name}.png`);
  try {
    if (loc) { await loc.scrollIntoViewIfNeeded(); await loc.screenshot({ path: p }); } else await page.screenshot({ path: p });
  } catch (e) { log("截图失败 " + name + " " + e.message.slice(0, 120)); }
  return `${name}.png`;
}
/** 两宽：1440 与 390（整页可视区 + 可选的元素） */
async function shots2(page, name, sel) {
  const out = [];
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(700);
    const loc = sel ? page.locator(sel).last() : null;
    if (loc) await loc.scrollIntoViewIfNeeded().catch(() => {});
    out.push(await shot(page, `${name}-${w}`));
    if (loc && (await loc.count())) out.push(await shot(page, `${name}-${w}-el`, loc));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  return out;
}
async function runsOf(sid) {
  const s = await c.api(`/sessions/${sid}`);
  const ids = [...new Set([...(s.runs ?? []).map((r) => r.id), ...(s.messages ?? []).map((m) => m.runId).filter(Boolean)])];
  const runs = [];
  for (const id of ids) runs.push(await c.api(`/runs/${id}`).catch(() => ({ id, status: "?" })));
  return { s, runs };
}
const DONE = ["completed", "failed", "cancelled", "interrupted", "error"];
async function waitIdle(sid, limitMs = 6 * 60_000) {
  const t = Date.now();
  for (;;) {
    const { s, runs } = await runsOf(sid);
    if (runs.length && runs.every((r) => DONE.includes(r.status)) && !(s.session?.activeRun ?? s.activeRun)) return { s, runs };
    if (Date.now() - t > limitMs) throw new Error("运行没结束");
    await sleep(1500);
  }
}
const textOf = (m) => (Array.isArray(m?.data?.content) ? m.data.content.filter((b) => b?.type === "text").map((b) => b.text).join("") : typeof m?.content === "string" ? m.content : "");
function lastAnswer(s) {
  const ms = s.messages ?? [];
  const u = ms.map((m) => m.role).lastIndexOf("user");
  return ms.slice(u + 1).filter((m) => m.role === "assistant").map(textOf).join("\n").trim();
}
function toolsOf(s) {
  const ms = s.messages ?? [];
  const u = ms.map((m) => m.role).lastIndexOf("user");
  const out = [];
  for (const m of ms.slice(u + 1)) {
    if (m.role === "assistant") for (const b of m.data?.content ?? []) if (b?.type === "toolCall") out.push(b.name);
    if (m.role === "toolResult" && m.data?.isError) out[out.length - 1] += "!";
  }
  return out;
}
async function send(page, text) {
  const box = page.getByRole("textbox", { name: COMPOSER }).last();
  await box.fill(text);
  await box.press("Enter");
}
/** 等确认卡出现；返回用时 */
async function waitApproval(page, t, limitMs = 5 * 60_000) {
  const a = page.locator("[data-approval]").filter({ has: page.locator("[data-approval-allow]") }).last();
  await a.waitFor({ timeout: limitMs });
  await sleep(800);
  return { a, ms: Date.now() - t };
}
const rec = (o) => appendFileSync(REC, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");

async function chatPause(tag, decision) {
  await fakeCtl("reset");
  await fakeCtl("scenario?name=dupworst");
  const { ctx, page } = await openPage();
  const t = Date.now();
  await send(page, PROMPT);
  await page.waitForFunction(() => /#\/c\//.test(location.hash), null, { timeout: 30000 });
  const sid = sidOf(page);
  log(`[${tag}] 会话 ${sid}`);
  const { a, ms } = await waitApproval(page, t);
  const cardText = (await a.innerText()).replace(/\n+/g, " | ");
  log(`[${tag}] 确认卡 ${(ms / 1000).toFixed(1)}s：${cardText.slice(0, 900)}`);
  const cardShots = await shots2(page, `${tag}-card`, "[data-approval]");
  const t2 = Date.now();
  if (decision === "approve") await a.locator("[data-approval-allow]").click();
  else await a.getByRole("button", { name: "拒绝", exact: true }).click();
  const { s, runs } = await waitIdle(sid);
  const after = Date.now() - t2;
  await sleep(2500);
  const endShots = await shots2(page, `${tag}-end`, ".prose-chat");
  const wr = await fakeCtl("writes?platform=meta");
  const answer = lastAnswer(s);
  log(`[${tag}] ${decision === "approve" ? "确认" : "拒绝"}后 ${(after / 1000).toFixed(1)}s 答完；假 Meta 写 ${wr.count} 次 ${JSON.stringify(wr.calls)}；工具 ${toolsOf(s).join(" ")}\n  回答：${answer}`);
  rec({ tag, sid, cardMs: ms, afterMs: after, totalMs: Date.now() - t, writes: wr.count, calls: wr.calls, card: cardText, answer, tools: toolsOf(s), runs: runs.map((r) => ({ id: r.id, status: r.status })), shots: [...cardShots, ...endShots] });
  await ctx.close();
}

async function seedToday() {
  const { GATE_META } = await import(W + "/scripts/gate/fake-platforms.ts");
  const { objectId } = await import(W + "/shared/ontology/ids.ts");
  const owner = dbAll("SELECT userId FROM memberships WHERE workspaceId = ? AND role = 'owner'", WS)[0].userId;
  const core = dbAll("SELECT id FROM assets WHERE workspaceId = ? AND kind = 'ontology' AND deletedAt IS NULL AND summary LIKE '%\"layer\":\"core\"%'", WS)[0]?.id;
  const picks = GATE_META.filter((x) => x.status === "ACTIVE" && x.roas < 1).slice(0, 3);
  const now = Date.now();
  dbRun("DELETE FROM notifications WHERE id = 'ntf_walk_today'");
  dbRun("DELETE FROM onto_rules WHERE id = 'r_walk_today'");
  dbRun("DELETE FROM home_today WHERE workspaceId = ? AND userId = ?", WS, owner);
  dbRun(
    "INSERT INTO onto_rules (id, workspaceId, ontologyId, createdBy, title, \"when\", \"check\", \"then\", limits, status, snoozedUntil, expiresAt, pausedReason, failures, followers, muted, snoozes, nextCheckAt, lastCheckAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', '{}', 'active', NULL, NULL, NULL, 0, '[]', '[]', '{}', ?, NULL, ?, ?)",
    "r_walk_today", WS, core, owner, "Meta 活动 ROAS 连续走低", JSON.stringify({ type: "campaign", where: "metric('platform_roas', 'yesterday') < 1" }), "daily@09:00", now + 86_400_000, now, now,
  );
  const items = picks.map((x, i) => ({ oid: objectId(WS, "campaign", `meta|${x.id}`), title: x.name, values: { "metric:platform_roas@yesterday": 0.6 + i / 10 } }));
  dbRun("INSERT INTO notifications (id, workspaceId, userId, kind, actorId, assetId, data, createdAt, readAt) VALUES ('ntf_walk_today', ?, ?, 'ontology_rule', 'system', ?, ?, ?, NULL)", WS, owner, core, JSON.stringify({ name: "公共本体", assetKind: "ontology", ruleId: "r_walk_today", runId: "rr_walk", title: "Meta 活动 ROAS 连续走低", typeTitle: "广告活动", event: "enter", count: items.length, items }), now - 3_600_000);
  return picks.length;
}

async function home(tag, readonly) {
  await fakeCtl("reset");
  const n = await seedToday();
  const { ctx, page } = await openPage();
  // 首页「今天」：等规则提醒那一条出现
  const btn = page.getByRole("button", { name: "准备暂停" }).first();
  const t0h = Date.now();
  for (let i = 0; i < 40 && !(await btn.count()); i++) { await sleep(3000); await page.reload(); await page.getByRole("textbox", { name: COMPOSER }).last().waitFor({ timeout: 60000 }); }
  log(`[${tag}] 首页出现「准备暂停」 ${((Date.now() - t0h) / 1000).toFixed(1)}s`);
  const homeShots = await shots2(page, `${tag}-home`, null);
  const t = Date.now();
  await btn.click();
  await page.waitForFunction(() => /#\/c\//.test(location.hash), null, { timeout: 30000 });
  const sid = sidOf(page);
  if (!readonly) {
    const { a, ms } = await waitApproval(page, t);
    const cardText = (await a.innerText()).replace(/\n+/g, " | ");
    log(`[${tag}] 会话 ${sid} 确认卡 ${(ms / 1000).toFixed(1)}s：${cardText.slice(0, 900)}`);
    const cardShots = await shots2(page, `${tag}-card`, "[data-approval]");
    const t2 = Date.now();
    await a.getByRole("button", { name: "拒绝", exact: true }).click();
    const { s } = await waitIdle(sid);
    const after = Date.now() - t2;
    await sleep(2500);
    const endShots = await shots2(page, `${tag}-end`, ".prose-chat");
    const wr = await fakeCtl("writes?platform=meta");
    const answer = lastAnswer(s);
    log(`[${tag}] 拒绝后 ${(after / 1000).toFixed(1)}s 答完；写 ${wr.count}；工具 ${toolsOf(s).join(" ")}\n  回答：${answer}`);
    rec({ tag, sid, objects: n, cardMs: ms, afterMs: after, writes: wr.count, card: cardText, answer, tools: toolsOf(s), shots: [...homeShots, ...cardShots, ...endShots] });
  } else {
    const { s } = await waitIdle(sid);
    const ms = Date.now() - t;
    await sleep(2500);
    const bar = page.locator("[data-write-gap]");
    const barText = (await bar.count()) ? (await bar.last().innerText()).replace(/\n+/g, " | ") : null;
    const endShots = await shots2(page, `${tag}-end`, "[data-write-gap]");
    const answer = lastAnswer(s);
    log(`[${tag}] 会话 ${sid} ${(ms / 1000).toFixed(1)}s 答完；提示：${barText}；确认卡 ${await page.locator("[data-approval]").count()}；工具 ${toolsOf(s).join(" ")}\n  回答：${answer}`);
    rec({ tag, sid, totalMs: ms, bar: barText, answer, tools: toolsOf(s), shots: [...homeShots, ...endShots] });
  }
  await ctx.close();
}

async function makeReadOnly() {
  const raw = await c.api("/resources?kind=integration");
  const list = Array.isArray(raw) ? raw : (raw.items ?? raw.resources ?? []);
  const meta = list.find((x) => x.kind === "integration" && (x.data?.slug === "meta-ads" || x.name === "Meta 广告"));
  if (!meta) { log("集成列表：" + JSON.stringify(raw).slice(0, 800)); throw new Error("没找到 Meta 集成"); }
  const full = await c.api(`/resources/${meta.id}`);
  const writes = (full.data.actions ?? []).filter((a) => a.effect === "write").map((a) => a.name);
  if (!writes.length) return log("Meta 集成已经只有读动作");
  await c.api(`/resources/${meta.id}`, "PUT", { kind: "integration", name: full.name, data: { ...full.data, actions: full.data.actions.filter((a) => a.effect !== "write") } });
  const after = await c.api(`/resources/${meta.id}`);
  log(`Meta 集成去掉写动作 ${writes.join("、")}；现在状态 ${after.data.status}，动作 ${(after.data.actions ?? []).map((a) => a.name).join("、")}`);
}

async function roChat(tag, enable) {
  await makeReadOnly();
  await fakeCtl("reset");
  await fakeCtl("scenario?name=dupworst");
  const { ctx, page } = await openPage();
  const t = Date.now();
  await send(page, PROMPT);
  await page.waitForFunction(() => /#\/c\//.test(location.hash), null, { timeout: 30000 });
  const sid = sidOf(page);
  const { s } = await waitIdle(sid);
  const ms = Date.now() - t;
  await sleep(2500);
  const bar = page.locator("[data-write-gap]");
  const barText = (await bar.count()) ? (await bar.last().innerText()).replace(/\n+/g, " | ") : null;
  const endShots = await shots2(page, `${tag}-end`, "[data-write-gap]");
  const answer = lastAnswer(s);
  const nexts = await page.locator("[data-next-step]").allInnerTexts();
  log(`[${tag}] 会话 ${sid} ${(ms / 1000).toFixed(1)}s 答完；提示：${barText}；下一步 ${JSON.stringify(nexts)}；确认卡 ${await page.locator("[data-approval]").count()}；工具 ${toolsOf(s).join(" ")}\n  回答：${answer}`);
  const r = { tag, sid, totalMs: ms, bar: barText, nexts, answer, tools: toolsOf(s), shots: endShots };
  if (enable && (await page.locator("[data-write-gap-enable]").count())) {
    const t2 = Date.now();
    await page.locator("[data-write-gap-enable]").last().click();
    const sent = Date.now() - t2;
    let card = null;
    try {
      const { a, ms: cms } = await waitApproval(page, t2, 6 * 60_000);
      card = { ms: cms, text: (await a.innerText()).replace(/\n+/g, " | ") };
      log(`[${tag}] 点「开启写权限」后 ${(cms / 1000).toFixed(1)}s 出确认卡：${card.text.slice(0, 900)}`);
      card.shots = await shots2(page, `${tag}-enable-card`, "[data-approval]");
      await a.getByRole("button", { name: "拒绝", exact: true }).click();
    } catch (e) {
      log(`[${tag}] 点「开启写权限」后没等到确认卡：${e.message.slice(0, 200)}`);
      card = { error: e.message.slice(0, 200), shots: await shots2(page, `${tag}-enable-nocard`, null) };
    }
    const { s: s2 } = await waitIdle(sid);
    await sleep(2500);
    const end2 = await shots2(page, `${tag}-enable-end`, ".prose-chat");
    const users = (s2.messages ?? []).filter((m) => m.role === "user").map(textOf);
    log(`[${tag}] 替用户说：${users.at(-1)}；之后工具 ${toolsOf(s2).join(" ")}\n  回答：${lastAnswer(s2)}`);
    Object.assign(r, { enable: { sentMs: sent, said: users.at(-1), card, tools: toolsOf(s2), answer: lastAnswer(s2), shots: end2 } });
  }
  rec(r);
  await ctx.close();
}

try {
  for (const st of steps) {
    const [name, n] = st.split(":");
    const tag = n ? `${name}${n}` : name;
    try {
      if (name === "reject") await chatPause(tag, "reject");
      else if (name === "approve") await chatPause(tag, "approve");
      else if (name === "home") await home(tag, false);
      else if (name === "ro-chat") await roChat(tag, false);
      else if (name === "ro-enable") await roChat(tag, true);
      else if (name === "ro-home") { await makeReadOnly(); await home(tag, true); }
    } catch (e) {
      log(`[${tag}] 出错：${e.stack?.slice(0, 600)}`);
      rec({ tag, error: String(e.message).slice(0, 400) });
    }
  }
} finally {
  await browser.close();
  await srv.stop();
}
process.exit(0);
