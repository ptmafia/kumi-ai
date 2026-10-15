// 评估界面抽查：评估任务页（已完成 / 已取消 / kill 后恢复的）与评估集页（含重复题），1280 与 420 宽；在 evals-ontology.mjs 跑完后的 eo-evals 副本上起服务。
import { Server, runCase, log, sleep, seed, ownerPw, WS, dbAll, PROOT } from "./plib.mjs";
import { chromium } from "playwright-core";
import { join } from "node:path";
const FILE = `${PROOT}/runs-evals-ontology.jsonl`;
const SHOTS = `${PROOT}/eo-shots`;
const dir = `${PROOT}/eo-evals`;
const DB = join(dir, "data", "kumi.sqlite");
const AGENT = "agent_0352165c88c444f49e021b06205282bb";
const done = dbAll(DB, "select id from eval_runs where agentId=? and kind='dataset' and status='completed' order by createdAt desc limit 1", AGENT)[0]?.id;
const cancelled = dbAll(DB, "select id from eval_runs where agentId=? and status='cancelled' order by createdAt desc limit 1", AGENT)[0]?.id;
const dupSet = dbAll(DB, "select a.id from assets a where a.kind='evalset' and a.name like '稳定性%' order by a.createdAt desc limit 1")[0]?.id;
log("页面", done, cancelled, dupSet);
const srv = new Server(dir, {}, "ui-server");
await srv.start();
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" })).newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
await p.goto(srv.base);
const S = seed();
await p.locator('input[type="email"]').fill(S.users.owner.email);
await p.locator('input[type="password"]').fill(ownerPw());
await p.locator('button[type="submit"]').click();
await p.waitForURL(/#\//).catch(() => {});
await p.evaluate((w) => localStorage.setItem("kumi-workspace", w), WS);
const geom = () => p.evaluate(() => {
  const out = []; const vw = innerWidth;
  if (document.scrollingElement.scrollWidth > vw + 1) out.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
  let cut = 0; const ex = [];
  for (const el of document.querySelectorAll("main *")) { const cs = getComputedStyle(el); if (cs.textOverflow === "ellipsis" && el.getClientRects().length && el.scrollWidth > el.clientWidth + 1 && !el.closest("[title]")) { cut++; if (ex.length < 3) ex.push(el.textContent.trim().slice(0, 20)); } }
  if (cut) out.push(`${cut} 处截断无提示：${ex.join(" / ")}`);
  for (const el of document.querySelectorAll("main button, main a, main h1")) { const r = el.getBoundingClientRect(); if (r.width && (r.right > vw + 1 || r.left < -1)) { out.push("按钮 / 标题出界：" + el.textContent.trim().slice(0, 20)); break; } }
  return { out, text: document.querySelector("main")?.innerText ?? "" };
});
let n = 0;
for (const [label, hash, must] of [["已完成的评估任务", `#/evals/runs/${done}`, ["已完成|通过"]], ["已取消的评估任务", `#/evals/runs/${cancelled}`, ["已取消"]], ["评估集（含重复题）", `#/evals/sets/${dupSet}`, []]]) {
  for (const w of [1280, 420]) {
    await runCase("evals-ui", `EU ${label} · ${w} 宽`, 3, async (i) => {
      await p.setViewportSize({ width: w, height: w === 420 ? 860 : 800 });
      const t0 = Date.now();
      await p.goto(srv.base + "/" + hash); await p.reload();
      await p.locator("main h1, main [role=heading]").first().waitFor({ timeout: 15000 });
      await sleep(800);
      const ms = Date.now() - t0;
      const g = await geom();
      const bad = [...g.out];
      for (const m of must) if (!new RegExp(m).test(g.text)) bad.push(`页面上没有「${m}」`);
      if (/evrun_|evr_|c_[0-9a-f]{12}|provider_|agent_/.test(g.text)) bad.push("页面露出内部 id：" + (g.text.match(/(evrun_|evr_|c_[0-9a-f]{12}|provider_|agent_)\S*/) ?? [])[0]);
      if (i === 1) await p.screenshot({ path: join(SHOTS, `e${String(++n).padStart(2, "0")}-${label}-${w}.png`), fullPage: true });
      return { ok: !bad.length, detail: (bad.join("；") || "") + ` | 打开 ${ms}ms；正文前 160 字：${g.text.replace(/\s+/g, " ").slice(0, 160)}` };
    }, FILE);
  }
}
if (errs.length) log("页面错误", errs);
await b.close(); await srv.stop();
