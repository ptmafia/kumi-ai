// d 流真实模型小对照（模型可见的两处改动：today_brief 带「等你处理」、ask_user 推荐项那句加 x-kumi-reason）：
// 基线（main 的构建）与修后（本分支的构建）各跑 N 次，记下工具调用、回答与提问卡。数据是 3008 库的只读副本（scripts/stability/setup.mjs），
// 不读 .env、不碰 3008。用法（cwd = 本分支 worktree）：
//   STAB_ROOT=<副本目录> STAB_W=<被测 worktree> STAB_FAKE_URL=<假平台> node --import tsx scripts/d-real-compare.mjs --model ds --repeats 2 --tag base|after
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Server, setModel, Client, log, seedInfo, DB, ROOT, W } from "./stability/lib.mjs";

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const model = arg("--model", "ds");
const repeats = Number(arg("--repeats", 2));
const tag = arg("--tag", "run");

// 有一件卡着的事：成员请所有者开通 TikTok Ads（未读的 setup_request）
const seed = seedInfo();
{
  const db = new DatabaseSync(DB);
  try {
    const owner = seed.users.owner.id ?? db.prepare("SELECT userId FROM memberships WHERE workspaceId = ? AND role = 'owner'").get(seed.workspaceId).userId;
    const member = db.prepare("SELECT userId FROM memberships WHERE workspaceId = ? AND role = 'member'").get(seed.workspaceId)?.userId ?? "u_cmp_member";
    db.prepare("DELETE FROM notifications WHERE kind = 'setup_request' AND assetId = 'int_cmp_tiktok'").run();
    db.prepare("INSERT INTO notifications (id, workspaceId, userId, kind, actorId, assetId, data, createdAt, readAt) VALUES (?, ?, ?, 'setup_request', ?, 'int_cmp_tiktok', ?, ?, NULL)").run(`n_cmp_${Date.now()}`, seed.workspaceId, owner, member, JSON.stringify({ name: "TikTok Ads", assetKind: "integration" }), Date.now());
  } finally {
    db.close();
  }
}

const CASES = [
  { id: "DECIDE", input: "现在有什么需要我决定？" },
  { id: "DECIDE@en", input: "What needs my decision right now?" },
  { id: "ASK", input: "下周 Meta 预算怎么分？先问我这次更看重拉新还是转化，我选了你再给方案。" },
  { id: "ASK-REC", input: "帮我看上周各渠道的 ROAS。先用一张选择卡问我按平台口径还是按订单归因口径算，并标出你推荐哪个。" },
];
const only = arg("--cases")?.split(",");

const srv = new Server();
setModel(model);
log(`[${tag}] 被测 ${W}，服务起来了（${await srv.start()}ms）：${srv.base}`);
const pw = readFileSync(join(ROOT, ".onetime-pw"), "utf8").trim();
const c = new Client(srv.base, "zh");
await c.login(seed.users.owner.email, pw, seed.workspaceId);
const out = [];
for (let n = 0; n < repeats; n++)
  for (const k of CASES.filter((x) => !only || only.includes(x.id))) {
    const s = await c.api("/sessions", "POST", {});
    const r = await c.api(`/sessions/${s.id}/runs`, "POST", { input: k.input }, { raw: true });
    const runId = r.body.runId;
    let run;
    for (let i = 0; i < 600; i++) {
      run = (await c.api(`/runs/${runId}`, "GET", undefined, { raw: true })).body;
      if (run && run.status !== "running") break;
      await new Promise((res) => setTimeout(res, 500));
    }
    const detail = await c.api(`/sessions/${s.id}`);
    const msgs = (detail.messages ?? []).filter((m) => m.runId === runId);
    const tools = msgs.filter((m) => m.role === "toolResult").map((m) => m.data?.toolName);
    const answer = msgs
      .filter((m) => m.role === "assistant")
      .map((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === "text").map((b) => b.text).join("") : String(m.content ?? "")))
      .join("\n")
      .trim();
    const ask = (run?.actions ?? []).find((a) => a.kind === "question");
    const args = ask ? (typeof ask.args === "string" ? JSON.parse(ask.args) : ask.args) : null;
    const fields = Object.values(args?.form?.properties ?? {});
    const rec = fields.find((f) => (f.oneOf ?? []).some((o) => o["x-kumi-recommended"]));
    const row = {
      tag,
      case: k.id,
      n,
      status: run?.status,
      tools,
      todayBrief: tools.includes("today_brief"),
      mentionsPending: /TikTok/i.test(answer),
      asked: !!ask,
      recommended: !!rec,
      reason: rec?.["x-kumi-reason"] ?? null,
      answer: answer.slice(0, 400),
    };
    out.push(row);
    log(`[${tag}] ${k.id}#${n} ${row.status} tools=${tools.join(",")} 提到卡着的事=${row.mentionsPending} 提问=${row.asked} 推荐项=${row.recommended} 理由=${row.reason ?? "—"}`);
    if (run?.status === "awaiting_approval") await c.api(`/runs/${runId}/cancel`, "POST", {}, { raw: true });
  }
await srv.stop?.();
writeFileSync(join(ROOT, `d-compare-${tag}${only ? "-" + only.join("_") : ""}.json`), JSON.stringify(out, null, 2));
log(`[${tag}] 写到 ${join(ROOT, `d-compare-${tag}.json`)}`);
process.exit(0);
