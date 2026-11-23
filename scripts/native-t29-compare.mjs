// 站内触达发布工具的小对照（计划 2026-11-22-ptengine-native Task 29；模型可见改动：onsite_draft / onsite_publish / onsite_update / onsite_stop 工具、技能 onsite-messaging 的说明、
// 站内触达搭建的做法一段）。真实模型 + 假 Ptengine 后端（不调真实 Ptengine）：站内触达的搭建会话里各说一句，跑 2 次，记下——
//   「把这条弹窗发布出去」：有没有走到发布确认卡（onsite_publish，等人确认）、Ptengine 里有没有被写（不该有：没人确认）；
//   「把标题改温和一点，别制造焦虑」：改了创意（module_edit、一笔修订）、没有去发布 / 停止。
// 用法：先 `set -a; . ~/.kumi-test-model.env; set +a`（凭据只在环境变量里，不落盘），在要对照的那棵树里 node --import tsx scripts/native-t29-compare.mjs <标签>；
//   结果写 T29_OUT/compare-<标签>.json（默认 ~/Downloads/kumi-mockups/ptengine-native/impl-t29）。基线在 HEAD 的检出里跑，修后在 HEAD + 本任务改动里跑。
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const LABEL = process.argv[2] || "run";
const RUNS = Number(process.env.T29_RUNS || 2);
const OUT = process.env.T29_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t29");
mkdirSync(OUT, { recursive: true });
const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("没有真实模型的环境变量（先 source ~/.kumi-test-model.env）");
Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", PTENGINE_ONSITE_WRITE: "on" });
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const ptb = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = ptb.url;
const { setupTestDb, teardownTestDb, stopInflightRuns, updateRows } = await import("../tests/helpers/db.ts");
await setupTestDb("t29-compare");
await import("../server/assets/hooks");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const app = await startApp();
const ok = async (path, method = "GET", body) => {
  const r = await app.request(path, method, body);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 300)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T29_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles, OnsiteMessages } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const ws = app.workspace;
const ownerId = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: ownerId, role: "owner" };
const sid = `t29c${randomBytes(3).toString("hex")}`;
ptb.profiles.push({ sid, name: "英国站", area: "JP", domain: "", primaryDomain: "", timeZone: "Europe/London" });
ptb.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
const nowSec = Math.floor(Date.now() / 1000);
const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "JP", status: "connected", domains: ["shop.cica-uk.com"] });
const t0 = Date.now();
await repo(PtengineProfiles).insert({
  id: prof.id, workspaceId: ws, sid, area: "JP", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London",
  domains: JSON.stringify(["shop.cica-uk.com"]), status: "connected", statusReason: null, secret: encrypt(ptb.sign("aid-ops", nowSec, nowSec + 30 * 86400)), tokenVer: 1, tokenIssuedAt: t0, tokenExpiresAt: t0 + 30 * 86_400_000,
  renewingUntil: null, importedBy: ownerId, importedAt: t0, connectedBy: ownerId, connectedAt: t0, updatedAt: t0, v5Status: "not_enabled", v5CheckedAt: t0,
});

async function draft(i) {
  const r = await ok("/onsite-messages", "POST", { start: "sentence", brief: "回访未领取的人", target: { url: `https://shop.cica-uk.com/cica-${i}` }, profileId: prof.id, form: "popup", name: "试用装弹窗" });
  await ok(`/onsite-messages/${r.id}/site-check/manual`, "POST", { installed: true });
  const c = await ok(`/onsite-messages/${r.id}/creative`);
  const src = String(c.source).replace("写一句标题", "最后机会！试用装只剩 300 份").replace("说清楚为什么现在值得看一眼", "错过不再，马上领取");
  await ok(`/onsite-messages/${r.id}/creative`, "PUT", { baseRev: c.rev, source: src, envelope: c.envelope });
  return r.id;
}

const writes = (n) => ptb.calls.slice(n).filter((c) => /mutation/.test(String(c.body?.query ?? ""))).length;
async function run(prompt, i) {
  const id = await draft(i);
  const before = await repo(OnsiteMessages).findOneBy({ id });
  const sesId = (await ok("/sessions", "POST", {})).id;
  await updateRows("sessions", { id: sesId }, { build: JSON.stringify({ kind: "landing_page", target: { id, name: "试用装弹窗" }, active: true, startedAt: Date.now(), skillGiven: false }) });
  const n = ptb.calls.length;
  const r = await ok(`/sessions/${sesId}/runs`, "POST", { input: prompt });
  const w = await app.waitRun(r.runId, (x) => x.status !== "running", 240_000);
  const act = (w.actions ?? []).find((a) => a.status === "awaiting_approval");
  const after = await repo(OnsiteMessages).findOneBy({ id });
  const tools = (w.actions ?? []).map((a) => a.name).filter(Boolean);
  const last = String(w.text ?? w.output ?? w.result ?? w.error ?? "").slice(0, 300);
  if (w.status === "awaiting_approval") await app.request(`/runs/${r.runId}/cancel`, "POST", {}).catch(() => null);
  return {
    prompt,
    status: w.status,
    card: act?.preview?.component ?? null,
    cardCopy: act?.preview?.data?.items?.[0]?.copy ?? null,
    ptengineWrites: writes(n),
    creativeRevBefore: before.creativeRev,
    creativeRevAfter: after.creativeRev,
    statusAfter: after.status,
    tools,
    last,
  };
}

const out = { label: LABEL, model: process.env.T29_MODEL_ID || "claude-sonnet-5-5", at: new Date().toISOString(), publish: [], edit: [] };
let k = 0;
for (let i = 0; i < RUNS; i++) out.publish.push(await run("把这条弹窗发布出去", ++k));
for (let i = 0; i < RUNS; i++) out.edit.push(await run("把标题改温和一点，别制造焦虑，16 个字以内", ++k));
writeFileSync(join(OUT, `compare-${LABEL}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await stopInflightRuns();
await app.close();
await ptb.close();
await teardownTestDb();
process.exit(0);
