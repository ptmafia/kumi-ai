// feat/skill-env 真实模型（DeepSeek，3008 库只读备份的副本里的连接）+ 本地执行器替身：用一个声明了环境变量的技能跑脚本。
// 用法：STAB_ROOT=… STAB_W=<tree> STAB_FAKE_URL=… KUMI_SKIP_DOTENV=1 node --import tsx real-env.mjs <side> <reps> <out.jsonl>
//   branch：缺变量 → 回答 → 填写（所有者共用值）→「填好了，继续」→ 第一次确认卡（skill_env）→ 批准 → 输出打码；
//   base：同样的技能与问题（基线没有环境变量功能：脚本直接跑、拿不到 Key）。
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const W = process.env.STAB_W;
const [side, reps, OUT] = process.argv.slice(2);
const { createLocalExecutor } = await import(W + "/sandbox/local-executor/server.mjs");
const ex = createLocalExecutor({ rootDir: mkdtempSync(join(tmpdir(), "feat-skill-env-sbx-")), authToken: "rt" });
await new Promise((r) => ex.listen(0, "127.0.0.1", r));
process.env.STAB_SERVER_ENV = JSON.stringify({ CF_SANDBOX_URL: `http://127.0.0.1:${ex.address().port}/`, CF_SANDBOX_TOKEN: "rt" });
const lib = await import(W + "/scripts/stability/lib.mjs");
const { Server, setModel, Client, seedInfo, turn, ROOT, sleep, dbRun, dbAll } = lib;
const { zipSync, strToU8 } = (await import("node:module")).createRequire(W + "/package.json")("fflate");
setModel("ds");
const srv = new Server();
await srv.start();
const seed = seedInfo();
const c = new Client(srv.base, "zh");
await c.login(seed.users.owner.email, readFileSync(join(ROOT, ".onetime-pw"), "utf8").trim(), seed.workspaceId);
const KEY = "deepl-real-check-6f1c2b9e8a7d4c3b";
const ACCT = "acct-marketing-team-01";
const zip = zipSync({
  "translate-copy-c/SKILL.md": strToU8(
    "---\nname: translate-copy-c\ndescription: 用 DeepL 把一段营销文案翻译成英文或日文。用户说「翻译文案」「把这句翻成英文」时使用。\nmetadata:\n  version: \"1.0\"\n  env: \"DEEPL_API_KEY, DEEPL_ACCOUNT\"\n---\n# 翻译文案\n\n用 run_skill_script 执行 scripts/translate.py <目标语言 EN|JA> <要翻译的文字>，把脚本输出的译文告诉用户。\n",
  ),
  "translate-copy-c/scripts/translate.py": strToU8('import os, sys\nprint("using key", os.environ.get("DEEPL_API_KEY"), "account", os.environ.get("DEEPL_ACCOUNT"))\nprint("EN:", " ".join(sys.argv[2:]), "(translated by DeepL)")\n'),
});
// 以前几次留下的同类技能先删掉（同样的描述，模型会挑错）
for (const r of dbAll("SELECT id FROM assets WHERE kind = 'skill' AND name LIKE 'translate-%'")) await c.api(`/resources/${r.id}`, "DELETE", undefined, { raw: true });
let skill = await c.api("/skills", "POST", { filename: "translate-copy-c.zip", base64: Buffer.from(zip).toString("base64") }, { raw: true });
const skillId = skill.body?.id ?? (await c.api("/resources?kind=skill")).find?.((r) => r.name === "translate-copy-c")?.id;
const textOf = (m) => (Array.isArray(m?.content) ? m.content.map((x) => x.text ?? "").join("") : String(m?.content ?? ""));
async function summary(sid, runId) {
  const d = await c.api(`/sessions/${sid}`);
  const msgs = (d.messages ?? []).filter((m) => m.runId === runId);
  const tools = msgs.filter((m) => m.role === "toolResult").map((m) => ({ tool: m.data?.toolName ?? m.toolName, error: !!(m.data?.isError ?? m.isError), text: textOf(m).slice(0, 400) }));
  const answer = msgs.filter((m) => m.role === "assistant").map(textOf).join("\n").trim();
  return { tools, answer, leak: JSON.stringify(d).includes(KEY) };
}
for (let i = 1; i <= Number(reps); i++) {
  if (side === "branch") {
    for (const n of ["DEEPL_API_KEY", "DEEPL_ACCOUNT"]) await c.api(`/skills/${skillId}/env/${n}?scope=workspace`, "DELETE", undefined, { raw: true });
    dbRun("DELETE FROM skill_env_consents");
  }
  const s = await c.api("/sessions", "POST", {});
  const t1 = await turn(c, s.id, "用翻译文案技能把「欢迎使用 Kumi，让营销数据自己说话」翻成英文", { onApproval: "approve", onAsk: "answer", timeoutMs: 5 * 60_000 });
  const r1 = await summary(s.id, t1.runId);
  const rec = { side, i, t1: { status: t1.status, approvals: t1.approvals.map((a) => a.tool), ...r1 } };
  if (side === "branch") {
    for (const [n, v] of [["DEEPL_API_KEY", KEY], ["DEEPL_ACCOUNT", ACCT]]) await c.api(`/skills/${skillId}/env/${n}`, "PUT", { scope: "workspace", value: v });
    const notices = [];
    const t2 = await turn(c, s.id, "DEEPL_API_KEY、DEEPL_ACCOUNT 已经填好了，继续", {
      onApproval: "approve",
      onAsk: "answer",
      timeoutMs: 5 * 60_000,
      hook: async (e) => {
        if (e.type === "approval_required") notices.push({ tool: e.data?.tool, notice: e.data?.notice ?? null, vars: e.data?.noticeVars ?? null });
      },
    });
    rec.t2 = { status: t2.status, notices, ...(await summary(s.id, t2.runId)) };
  }
  appendFileSync(OUT, JSON.stringify(rec) + "\n");
  console.log(JSON.stringify(rec).slice(0, 1500));
  await sleep(500);
}
await srv.stop();
ex.close();
process.exit(0);
