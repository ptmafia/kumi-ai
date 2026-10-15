// 真实模型（工作空间默认连接）跑「立即运行一次」：副本里进程内建自动化 → 关库 → 起生产服务 → 接口运行 3 次，
// 看摘要是否带对数字（双 11 总花费 291600、平台 ROAS 2.26）、通知、会话可打开、记账。用法：node --import tsx automations-real.mjs
import { join } from "node:path";
import { WS, PROOT, Server, roles, runCase, dbAll, log, sleep } from "./plib.mjs";

const FILE = join(PROOT, "runs-automations.jsonl");
const dir = (await import("./plib.mjs")).makeCopy("automations-2");
Object.assign(process.env, { KUMI_SKIP_DOTENV: "1", DATA_DIR: join(dir, "data"), KUMI_MEMORY_CONSOLIDATION: "off" });
delete process.env.DATABASE_URL;
const W = (await import("./plib.mjs")).W;
const ds = await import(join(W, "server/db/data-source.ts"));
await ds.initDb();
await import(join(W, "server/assets/hooks.ts"));
const S = await import(join(W, "server/automations/service.ts"));
const store = await import(join(W, "server/store.ts"));
const s0 = (await import("./plib.mjs")).seed();
const ownerCtx = { ...(await store.authorize(s0.users.owner.id, WS)), trusted: false };
const rec = await S.createAutomation(ownerCtx, {
  title: "稳定性 · 双 11 投放日报",
  instruction: "查「双 11 投放」本体：全部广告活动的总花费和平台口径 ROAS（平台归因收入 ÷ 花费）。用一句话写结论，带上这两个数字。",
  schedule: { freq: "daily", time: "10:00" },
  recipients: ["me", s0.users.viewer.email],
});
log("建好", rec.id);
await ds.closeDb();

const srv = new Server(dir, {}, "real");
await srv.start();
const R = await roles(srv.base);
const db = join(dir, "data", "kumi.sqlite");
let used = 0;
try {
  await runCase("automations", "T10 真实模型：立即运行一次（摘要数字、通知、会话）", 3, async (i) => {
    const t0 = Date.now();
    const r = await R.owner.api(`/automations/${rec.id}/run`, "POST");
    if (r.status !== 200) return { ok: false, detail: `run → ${r.status} ${JSON.stringify(r.body)}` };
    let d;
    for (;;) {
      d = await R.owner.ok(`/automations/${rec.id}`);
      const run = d.runs.find((x) => x.id === r.body.runId);
      if (run && !["queued", "running"].includes(run.status)) break;
      if (Date.now() - t0 > 600_000) return { ok: false, detail: "10 分钟没跑完" };
      await sleep(2000);
    }
    const run = d.runs.find((x) => x.id === r.body.runId);
    const row = dbAll(db, "select runId, sessionId from automation_runs where id = ?", r.body.runId)[0];
    const tok = dbAll(db, "select inputTokens, cacheReadTokens, status from runs where id = ?", row.runId)[0];
    used += Number(tok?.inputTokens ?? 0) - Number(tok?.cacheReadTokens ?? 0);
    const errs = [];
    if (run.status !== "done") errs.push(`状态 ${run.status} ${JSON.stringify(run.note)}`);
    const sum = run.summary ?? "";
    const plain = sum.replace(/[,，\s]/g, "");
    if (!/291600|29\.16万|29\.2万/.test(plain)) errs.push(`摘要里没有总花费 291600：「${sum}」`);
    if (!/2\.26/.test(plain)) errs.push(`摘要里没有平台 ROAS 2.26：「${sum}」`);
    const on = (await R.owner.ok("/notifications?limit=50")).items.find((x) => x.kind === "automation" && x.data.runId === r.body.runId);
    const vn = (await R.viewer.ok("/notifications?limit=50")).items.find((x) => x.kind === "automation" && x.data.runId === r.body.runId);
    if (!on?.data.sessionId) errs.push("创建者没收到带会话的通知");
    if (!vn || vn.data.sessionId) errs.push("收件人（查看者）没收到通知或带了会话");
    if (on?.data.sessionId) { const s = await R.owner.api(`/sessions/${on.data.sessionId}`); if (s.status !== 200) errs.push(`会话打不开 ${s.status}`); }
    return { ok: !errs.length, detail: errs.join("；") || `摘要：${sum}`, ids: { automationId: rec.id, runRowId: r.body.runId, runId: row.runId, sessionId: row.sessionId, missTokens: Number(tok?.inputTokens) - Number(tok?.cacheReadTokens) } };
  }, FILE);
} finally {
  log("未命中缓存输入合计", used);
  await srv.stop();
}
process.exit(0);
