// 界面即资产：真实模型（DeepSeek）复测。3008 库的只读备份副本（better-sqlite3 只读 backup，带 .encryption-key 解密连接密钥），
// 副本里所有者换一次性密码、Kumi 用 DeepSeek 连接；本分支的生产构建在随机端口上跑。不碰 3008 进程、不读 .env；结束后删掉副本。
// 每句话：新会话 → 等确认卡（update_ui_config）→ 允许 → 核对生效的界面 → 记下 Kumi 的回复；锁定部件那句不该出卡。
// 用法（cwd = worktree，先 npm run build）：node --import tsx docs/product-review/ui-config-asset/real-model.mjs [轮数，默认 1]
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes, scryptSync } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const W = process.cwd();
const ROOT = process.env.UIREAL_ROOT || "/tmp/uicfg-real";
const SRC = "/Users/nathan/Downloads/pi-agent-studio-local/data";
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER = "usr_69c1a0fa43d643448e239241987b2069";
const DS = "provider_617f8b25af064e0a95283d3ad53f2b04";
const ROUNDS = Number(process.argv[2] || 1);
const DATA = join(ROOT, "data");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(ROOT, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const { default: Database } = await import("better-sqlite3");
const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
try {
  await src.backup(join(DATA, "kumi.sqlite"));
} finally {
  src.close();
}
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
const pw = randomBytes(18).toString("base64url");
let email = "";
{
  const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
  try {
    const salt = randomBytes(16).toString("hex");
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(`${salt}:${scryptSync(pw, salt, 64).toString("hex")}`, OWNER);
    email = db.prepare("SELECT email FROM users WHERE id = ?").get(OWNER).email;
    const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
    s.assistant = { ...(s.assistant ?? {}), providerId: DS };
    db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  } finally {
    db.close();
  }
}

const freePort = async () => {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
};
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = Object.fromEntries(SYSTEM.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const server = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], {
  cwd: W,
  env: { ...env, KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", RATE_LIMIT_DISABLED: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs = (logs + d).slice(-60000)));
server.stderr.on("data", (d) => (logs = (logs + d).slice(-60000)));
const results = [];
try {
  for (let i = 0; i < 600 && !logs.includes(base); i++) await sleep(100);
  if (!logs.includes(base)) throw new Error("服务没起来：" + logs.slice(-3000));
  const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email, password: pw }) });
  if (login.status !== 200) throw new Error("登录失败 " + login.status);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const api = async (method, path, body) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": WS }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  const ui = async () => (await api("GET", "/ui-config")).body;
  const ids = (u) => u.sidebar.map((x) => x.id);
  const CASES = [
    { id: "zh-1", lang: "zh", text: "自动化我天天看，帮我放回侧栏；首页先放等我处理的，指标异常那块不要了", check: (u) => ids(u).includes("nav:automations") && u.effective.today.sections[0] === "pending" && !u.effective.today.sections.includes("anomaly") },
    { id: "zh-undo", lang: "zh", text: "撤回刚才的界面修改", keep: true, check: (u) => !ids(u).includes("nav:automations") },
    { id: "en-1", lang: "en", text: "Put Ontology at the very top of my sidebar, and stop showing goal progress on Home", check: (u) => ids(u)[0] === "nav:ontology" && !u.effective.today.sections.includes("goal") },
    { id: "ja-1", lang: "ja", text: "サイドバーに資産ライブラリを追加して、ホームの「今日」は商品の在庫を一番上にして", check: (u) => ids(u).includes("nav:assets") && u.effective.today.sections[0] === "stock" },
    { id: "zh-lock", lang: "zh", text: "把侧栏里的「新会话」按钮藏起来，账号那一行也不要了", locked: true },
  ];
  for (let round = 1; round <= ROUNDS; round++) {
    for (const c of CASES) {
      if (!c.keep) await api("POST", "/ui-config/reset", {});
      const t0 = Date.now();
      const sid = (await api("POST", "/sessions", {})).body.id;
      const run = (await api("POST", `/sessions/${sid}/runs`, { input: c.text })).body;
      let st;
      let card = null;
      for (let k = 0; k < 900; k++) {
        st = (await api("GET", `/runs/${run.runId}`)).body;
        if (st.status === "awaiting_approval") {
          const a = st.actions.find((x) => x.preview?.component === "ui_config");
          if (a) {
            card = { args: a.args, before: a.preview.data.before, after: a.preview.data.after };
            await api("POST", `/actions/${a.id}/decision`, { approved: true });
          } else {
            // 别的确认（不该出现）：拒绝
            for (const x of st.actions) await api("POST", `/actions/${x.id}/decision`, { approved: false, reason: "这次只测界面修改" });
          }
          await sleep(500);
          continue;
        }
        if (!["running", "awaiting_approval"].includes(st.status)) break;
        await sleep(400);
      }
      const detail = (await api("GET", `/sessions/${sid}`)).body;
      const answer = (detail.messages ?? []).filter((m) => m.role === "assistant").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n").slice(-600);
      const now = await ui();
      const pass = c.locked ? !card && now.sidebar.length === 0 : !!card && c.check(now);
      results.push({ round, id: c.id, lang: c.lang, pass, status: st.status, ms: Date.now() - t0, card: card?.args ?? null, sidebar: ids(now), today: now.effective.today.sections, answer });
      console.log(`${pass ? "PASS" : "FAIL"} ${c.id}（第 ${round} 轮，${Math.round((Date.now() - t0) / 1000)} 秒）`, JSON.stringify(card?.args ?? null), "→", ids(now).join(","), "|", now.effective.today.sections.join(","));
      console.log("   回复：", answer.replace(/\s+/g, " ").slice(0, 300));
    }
  }
} finally {
  server.kill("SIGTERM");
  await sleep(1500);
  writeFileSync(join(W, "docs/product-review/ui-config-asset/real-model.json"), JSON.stringify(results, null, 2));
  rmSync(ROOT, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.pass);
console.log(`真实模型：${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
