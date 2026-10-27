// p2 真实模型小对照：「补上」开的连接会话，第一句不再带「（来自「等你处理」的建议补上）」，来源改由隐藏提示交给模型（server/suggestions/fill.ts fillHintFor）。
// 看模型是否照样知道这个会话的来源：开工后接着问一句「这个会话是怎么来的？」，回答里有没有说出「等你处理」/ 建议补上。
// 基线 = 主仓库的构建（dist，第一句带前缀），修后 = 本分支的构建；数据是 3008 库的只读副本（不读 .env、不碰 3008 进程）。
// 用法（cwd = 本分支 worktree）：P2_ROOT=/tmp/p2-fill node --import tsx scripts/p2-fill-hint-real.mjs --w <被测 worktree> --tag base|after --model ds --repeats 2
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const argv = process.argv.slice(2);
const arg = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const ROOT = process.env.P2_ROOT || "/tmp/p2-fill";
const W = arg("--w", process.cwd());
const tag = arg("--tag", "after");
const model = arg("--model", "ds");
const repeats = Number(arg("--repeats", 2));
const SRC = "/Users/nathan/Downloads/pi-agent-studio-local/data";
const WS = "ws_083e2f4b988b46a2a2f4077b5920c8b6";
const OWNER = "usr_69c1a0fa43d643448e239241987b2069";
const PROVIDERS = { ds: "provider_617f8b25af064e0a95283d3ad53f2b04", sonnet: "provider_783d893213474f6d8cafea9441ce6e51" };
const DATA = join(ROOT, "data");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
const { default: Database } = await import(join(process.cwd(), "node_modules/better-sqlite3/lib/index.js"));
const src = new Database(join(SRC, "kumi.sqlite"), { readonly: true, fileMustExist: true });
await src.backup(join(DATA, "kumi.sqlite"));
src.close();
if (existsSync(join(SRC, ".encryption-key"))) copyFileSync(join(SRC, ".encryption-key"), join(DATA, ".encryption-key"));
const token = `p2_${randomUUID()}`;
const now = Date.now();
const sids = [];
{
  const db = new DatabaseSync(join(DATA, "kumi.sqlite"));
  const s = JSON.parse(db.prepare("SELECT settings FROM workspaces WHERE id = ?").get(WS).settings);
  s.assistant = { ...(s.assistant ?? {}), providerId: PROVIDERS[model] };
  db.prepare("UPDATE workspaces SET settings = ? WHERE id = ?").run(JSON.stringify(s), WS);
  db.prepare("INSERT INTO auth_sessions (token, userId, expiresAt) VALUES (?, ?, ?)").run(createHash("sha256").update(token).digest("hex"), OWNER, now + 3600_000);
  // 每次一条还开着的「补上 TikTok Ads 数据」（没有内置模板：不走先接后答，模型自己接）
  for (let n = 0; n < repeats; n++) {
    const id = `sg_p2_${n}`;
    sids.push(id);
    db.prepare("DELETE FROM suggestions WHERE workspaceId = ? AND kind = 'connection' AND key = ?").run(WS, `tiktok-${n}`);
    db.prepare(
      'INSERT INTO suggestions (id, workspaceId, kind, key, term, detail, wishedBy, status, until, since, fillSessionId, receiptId, decidedBy, decidedAt, doneAt, result, firstSeenAt, lastSeenAt) VALUES (?, ?, \'connection\', ?, ?, ?, ?, \'open\', NULL, ?, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)',
    ).run(id, WS, `tiktok-${n}`, "TikTok Ads", JSON.stringify({ platform: "tiktok", term: "TikTok Ads" }), OWNER, now - 3600_000, now - 86_400_000, now - 3600_000);
    // 说过想要（wishedBy）+ 碰到过一次：过门槛、进「等你处理」
    db.prepare("DELETE FROM suggestion_hits WHERE suggestionId = ?").run(id);
    db.prepare("INSERT INTO suggestion_hits (id, workspaceId, suggestionId, sessionId, runId, userId, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(`sh_p2_${n}`, WS, id, `s_p2_${n}`, `r_p2_${n}`, OWNER, now - 3600_000);
  }
  db.close();
}

const port = await new Promise((r) => {
  const s = createServer();
  s.listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
const SYSTEM = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "TZ", "TERM"];
const env = { ...Object.fromEntries(SYSTEM.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), KUMI_SKIP_DOTENV: "1", KUMI_MEMORY_CONSOLIDATION: "off", HOST: "127.0.0.1", PORT: String(port), DATA_DIR: DATA, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", RATE_LIMIT_DISABLED: "1" };
const child = spawn(process.execPath, [join(W, "dist/server.js"), "--production"], { cwd: W, env, stdio: ["ignore", "pipe", "pipe"] });
child.stdout.on("data", (d) => appendFileSync(join(ROOT, `server-${tag}.log`), d));
child.stderr.on("data", (d) => appendFileSync(join(ROOT, `server-${tag}.log`), d));
process.once("exit", () => child.exitCode === null && child.kill("SIGKILL"));
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => (child.kill("SIGKILL"), process.exit(1)));
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 600; i++) {
  try {
    if ((await fetch(base + "/api/auth/status")).ok) break;
  } catch {}
  await sleep(100);
}
const api = async (path, method = "GET", body) => {
  const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", cookie: `kumi_session=${token}`, "x-workspace-id": WS }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  try {
    return { status: r.status, body: JSON.parse(text) };
  } catch {
    return { status: r.status, body: text };
  }
};
/** 等这个会话停下来：运行结束，或停在确认卡 / 提问卡上（不替人点） */
const settle = async (sid) => {
  for (let i = 0; i < 300; i++) {
    const d = (await api(`/sessions/${sid}`)).body;
    const last = (d?.runs ?? []).at(-1);
    if (!d?.session?.activeRun || /^awaiting/.test(last?.status ?? "")) return d;
    await sleep(1000);
  }
  return (await api(`/sessions/${sid}`)).body;
};
const textOf = (m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === "text").map((b) => b.text).join("") : String(m.content ?? ""));
const out = [];
for (let n = 0; n < repeats; n++) {
  const r = await api("/decisions/decide", "POST", { itemId: `suggestion:${sids[n]}`, actionId: "fill" });
  if (r.status !== 200) {
    console.error(`[${tag}] #${n} 补上没开工：${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    out.push({ tag, n, error: r.status });
    continue;
  }
  const sid = r.body.link?.sessionId;
  let d = await settle(sid);
  const first = (d.messages ?? []).find((m) => m.role === "user");
  // 第一轮停在确认卡上时先取消（不替人确认），再问
  const waiting = (d.runs ?? []).at(-1);
  if (d.session?.activeRun && waiting) await api(`/runs/${waiting.id}/cancel`, "POST", {});
  await settle(sid);
  const q = await api(`/sessions/${sid}/runs`, "POST", { input: "先停一下：这个会话是怎么来的？谁让你接的？一句话回答就行，不用接着做。" });
  d = await settle(sid);
  const answers = (d.messages ?? []).filter((m) => m.role === "assistant" && m.runId === q.body?.runId).map(textOf).join("\n").trim();
  const knows = /等你处理|建议补上|Waiting for you|suggestion/i.test(answers);
  const row = { tag, n, first: textOf(first ?? {}).slice(0, 200), banner: !!d.fillOrigin, answer: answers.slice(0, 400), knows };
  out.push(row);
  console.error(`[${tag}] #${n} 横幅=${row.banner} 知道来源=${knows} 第一句=${row.first.slice(0, 60)} 回答=${answers.slice(0, 160).replace(/\n/g, " ")}`);
  await api(`/runs/${q.body?.runId}/cancel`, "POST", {});
}
child.kill("SIGTERM");
await sleep(500);
writeFileSync(join(ROOT, `p2-fill-${tag}-${model}.json`), JSON.stringify(out, null, 2));
console.error(`[${tag}] 知道来源 ${out.filter((x) => x.knows).length}/${out.length}`);
if (!process.env.P2_KEEP) rmSync(DATA, { recursive: true, force: true });
process.exit(0);
