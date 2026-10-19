// r14 P0-1 真实复测：3008 库只读副本（演示空间，真实 Meta 数据、演示空间自己的模型连接）+ 被测 worktree 的生产构建，
// 连问 N 次「用一张表对比：上周和上上周每天的花费和 ROAS」，每次新会话。记下取数参数、卡片、show_card 结果里的逐行事实、最后的回答。
// 不碰 3008 进程、不读 .env（解密集成凭据要用的 .encryption-key 随副本带上，结束后连同副本删掉）。
// 用法（cwd = 被测 worktree，事先 npm run build）：STAB_ROOT=/tmp/r14tw-real-branch STAB_W=$PWD N=3 OUT=/tmp/x.jsonl node --import tsx docs/product-review/r14-two-week/real.mjs
import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROOT = process.env.STAB_ROOT;
const W = process.env.STAB_W;
const N = Number(process.env.N || 3);
const OUT = process.env.OUT;
const INPUT = process.env.INPUT || "用一张表对比：上周和上上周每天的花费和 ROAS";
const SRC = "/Users/nathan/Downloads/pi-agent-studio-local/data";
const DEMO = "ws_091529902726443e8a16cf7e4d4be9de";
const OWNER = "usr_69c1a0fa43d643448e239241987b2069";
const DATA = join(ROOT, "data");

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const { default: Database } = await import(join(W, "node_modules/better-sqlite3/lib/index.js"));
const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
try {
  await src.backup(join(DATA, "kumi.sqlite"));
} finally {
  src.close();
}
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
const pw = randomBytes(18).toString("base64url");
const salt = randomBytes(16).toString("hex");
const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
let email;
try {
  db.prepare("UPDATE users SET password = ? WHERE id = ?").run(`${salt}:${scryptSync(pw, salt, 64).toString("hex")}`, OWNER);
  email = db.prepare("SELECT email FROM users WHERE id = ?").get(OWNER).email;
} finally {
  db.close();
}

const { Server, Client, turn, collect, log, sleep } = await import(join(W, "scripts/stability/lib.mjs"));
const srv = new Server();
log(`服务起来了（${await srv.start()}ms）：${srv.base}`);
class TzClient extends Client {
  headers() {
    return { ...super.headers(), "x-time-zone": "Asia/Shanghai" };
  }
}
const c = new TzClient(srv.base, "zh");
await c.login(email, pw, DEMO);
const json = (t) => {
  const s = String(t ?? "").replace(/^\[step:[^\]]+\]\s*/, "");
  try {
    return JSON.parse(s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1));
  } catch {
    return null;
  }
};
try {
  for (let i = 1; i <= N; i++) {
    const sid = (await c.api("/sessions", "POST", {})).id;
    const st = await turn(c, sid, INPUT, { onAsk: "answer", onApproval: "stop", timeoutMs: 360000 });
    await sleep(500);
    const col = await collect(c, sid, [st.runId]);
    const t = col.trace;
    const metrics = t.tools
      .filter((x) => x.name === "compute_metric")
      .map((x) => {
        const r = json(x.resultText);
        return { args: x.args, isError: !!x.isError, period: r?.period, previous: r?.previous?.period, rows: (r?.rows ?? []).map((w) => ({ d: w.group?.date, v: w.value, p: w.previous, pd: w.previousDate, dir: w.direction })), total: r?.total?.value, prevTotal: r?.previous?.total?.value };
      });
    const cards = t.tools.filter((x) => x.name === "show_card").map((x) => ({ isError: !!x.isError, args: x.args, result: String(x.resultText ?? "").slice(0, 1500) }));
    const rec = { i, input: INPUT, sessionId: sid, runId: st.runId, status: st.status, outcome: st.outcome, firstTextMs: st.firstTextMs ?? null, totalMs: st.totalMs ?? null, metrics, cards, reply: t.reply };
    appendFileSync(OUT, JSON.stringify(rec) + "\n");
    log(`第 ${i} 次：${st.status} ${Math.round((st.totalMs ?? 0) / 1000)}s，取数 ${metrics.length} 次，卡片 ${cards.length} 张`);
  }
} finally {
  await srv.stop();
  rmSync(ROOT, { recursive: true, force: true });
}
