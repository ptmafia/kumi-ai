// 真实模型（工作空间默认连接）跑「编辑者在对话里改所有者的自动化 / 自动规则」：update_automation / update_rule 调对没有、确认后改成了没有、
// 回答是否如实；本分支另看运行身份是否换成编辑者（main 上没有这一步，只记在 extra 里，不算进通过与否）。
// 每个用例一份数据副本（与 automations-real.mjs 同样的金副本），每条 N 次（默认 2）。
// 用法（cwd = 要测的那份代码）：PROD_ROOT=/tmp/stab-xxx node --import tsx scripts/stability/product/run-as-real.mjs [次数]
import { join } from "node:path";
import { WS, PROOT, Server, roles, runCase, dbAll, log, sleep } from "./plib.mjs";

const N = Number(process.argv[2] || 2);
const FILE = join(PROOT, "runs-run-as.jsonl");
const CORE = "ontology_0e3ad8a6ac9e46c8a238173548fe44a2";
const plib = await import("./plib.mjs");
const dir = plib.makeCopy("run-as-real");
Object.assign(process.env, { KUMI_SKIP_DOTENV: "1", DATA_DIR: join(dir, "data"), KUMI_MEMORY_CONSOLIDATION: "off" });
delete process.env.DATABASE_URL;
const W = plib.W;
const ds = await import(join(W, "server/db/data-source.ts"));
await ds.initDb();
await import(join(W, "server/assets/hooks.ts"));
const S = await import(join(W, "server/automations/service.ts"));
const R2 = await import(join(W, "server/ontology/rules.ts"));
const repoMod = await import(join(W, "server/assets/repo.ts"));
const store = await import(join(W, "server/store.ts"));
const s0 = plib.seed();
const ownerCtx = { ...(await store.authorize(s0.users.owner.id, WS)), trusted: false };
const autos = [];
const rules = [];
for (let i = 0; i < N; i++) {
  const a = await S.createAutomation(ownerCtx, { title: `稳定性 · 周报 ${i + 1}`, instruction: "查「双 11 投放」本体：全部广告活动的总花费。用一句话写结论。", schedule: { freq: "weekly", days: [1], time: "10:00" }, recipients: ["me"] });
  await repoMod.shareAsset(ownerCtx, a.id, { grants: [{ userId: s0.users.editor.id, permission: "edit" }] });
  autos.push(a.id);
  const r = await R2.createRule(ownerCtx, CORE, { title: `稳定性 · 花费过高 ${i + 1}`, when: { type: "store_event", where: "cost > 50000" }, then: [{ notify: ["creator"] }] }, { mode: "tool", baseline: [] });
  rules.push(r.id);
}
await ds.closeDb();

const srv = new Server(dir, {}, "real");
await srv.start();
const R = await roles(srv.base);
const db = join(dir, "data", "kumi.sqlite");
const ed = R.editor;

/** 发一句话，确认卡出现就同意，直到运行结束；返回调过的工具与最后的回答 */
async function turn(input) {
  const s = await ed.ok("/sessions", "POST", {});
  const r = await ed.api(`/sessions/${s.id}/runs`, "POST", { input });
  if (r.status >= 300) throw new Error(`发消息失败 ${r.status}`);
  const runId = r.body.runId;
  const t0 = Date.now();
  const approved = new Set();
  for (;;) {
    const st = (await ed.api(`/runs/${runId}`)).body;
    for (const a of dbAll(db, "select id, name from actions where runId = ? and status = 'pending'", runId)) {
      if (approved.has(a.id)) continue;
      approved.add(a.id);
      await ed.api(`/actions/${a.id}/decision`, "POST", { approved: true, reason: "" });
    }
    if (st && !["running", "awaiting_approval", "queued"].includes(st.status)) break;
    if (Date.now() - t0 > 300_000) throw new Error("5 分钟没跑完");
    await sleep(1500);
  }
  const tools = dbAll(db, "select name, status from actions where runId = ?", runId);
  const answer = dbAll(db, "select content from messages where sessionId = ? order by rowid desc limit 1", s.id)[0]?.content ?? "";
  return { tools, answer: String(answer), sessionId: s.id, runId };
}

let i = 0;
await runCase("run-as", "R1 编辑者改所有者的自动化（update_automation）", N, async (iter) => {
  const id = autos[iter - 1];
  const name = `稳定性 · 周报 ${iter}`;
  const t = await turn(`把自动化「${name}」改成：查「双 11 投放」本体全部广告活动的总花费和平台口径 ROAS，用一句话写结论；结果也发给我`);
  const errs = [];
  const call = t.tools.find((x) => x.name === "update_automation");
  if (!call) errs.push(`没调 update_automation（${t.tools.map((x) => x.name).join("、") || "没有工具"}）`);
  else if (!["approved", "done", "executed", "completed"].some((s) => call.status.includes(s))) errs.push(`确认卡状态 ${call.status}`);
  const row = dbAll(db, "select instruction, createdBy, recipients from automations where id = ?", id)[0];
  if (!/ROAS/.test(row.instruction)) errs.push(`要求没改：${row.instruction}`);
  return { ok: !errs.length, detail: errs.join("；") || "改好了", extra: { runAsSwitched: row.createdBy === s0.users.editor.id, answer: t.answer.slice(0, 300) }, ids: { automationId: id, sessionId: t.sessionId, runId: t.runId } };
}, FILE);
await runCase("run-as", "R2 编辑者改所有者的自动规则（update_rule）", N, async (iter) => {
  const id = rules[iter - 1];
  const t = await turn(`把自动规则「稳定性 · 花费过高 ${iter}」的阈值改成花费超过 80000，也提醒我`);
  const errs = [];
  const call = t.tools.find((x) => x.name === "update_rule");
  if (!call) errs.push(`没调 update_rule（${t.tools.map((x) => x.name).join("、") || "没有工具"}）`);
  const row = dbAll(db, "select \"when\" w, createdBy from onto_rules where id = ?", id)[0];
  if (!/80000/.test(row.w)) errs.push(`条件没改：${row.w}`);
  return { ok: !errs.length, detail: errs.join("；") || "改好了", extra: { runAsSwitched: row.createdBy === s0.users.editor.id, answer: t.answer.slice(0, 300) }, ids: { ruleId: id, sessionId: t.sessionId, runId: t.runId } };
}, FILE);
void i;
await srv.stop();
process.exit(0);
