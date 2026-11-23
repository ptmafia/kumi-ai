// 站内触达新建链路的真实模型核对（计划 2026-11-22-ptengine-native Task 30 复核修正）：一句话复述、生成草稿（中 / 英）、画像推荐人群、给所有画像批量生成。
// 真实模型的地址与凭据只从环境变量读（source ~/.kumi-test-model.env，不落盘）；假 Ptengine 后端、临时库；不调任何真实 Ptengine 接口。
// 用法：set -a; source ~/.kumi-test-model.env; set +a; node --import tsx scripts/native-t30-real.mjs  → 结果写到 T30_OUT/real.json
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const { KUMI_TEST_MODEL_BASE_URL: MODEL_URL, KUMI_TEST_MODEL_API_KEY: MODEL_KEY, KUMI_TEST_MODEL_PROTOCOL: MODEL_PROTOCOL } = process.env;
if (!MODEL_URL || !MODEL_KEY) throw new Error("先 source ~/.kumi-test-model.env");
const OUT = process.env.T30_OUT || join(homedir(), "Downloads/kumi-mockups/ptengine-native/impl-t30");
mkdirSync(OUT, { recursive: true });

Object.assign(process.env, { ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "localhost,127.0.0.1", INTEGRATION_TIMEOUT_MS: "10000" });
const { startFakeBackend } = await import("../tests/helpers/fake-ptengine-backend.ts");
const { setupTestDb, teardownTestDb } = await import("../tests/helpers/db.ts");
const { startApp } = await import("../tests/helpers/scripted-model.ts");
const backend = await startFakeBackend();
process.env.PTENGINE_BACKEND_URL = backend.url;
await setupTestDb("t30-real");
await import("../server/assets/hooks");
const app = await startApp();
const ok = async (path, method = "GET", body, as) => {
  const r = await app.request(path, method, body, as);
  if (r.status !== 200 && r.status !== 201) throw new Error(`${method} ${path} → ${r.status} ${r.text.slice(0, 400)}`);
  return r.body;
};
await ok("/resources", "POST", { kind: "provider", name: "真实模型", data: { protocol: MODEL_PROTOCOL || "anthropic", baseUrl: MODEL_URL, model: process.env.T30_MODEL_ID || "claude-sonnet-5-5", contextWindow: 200000, maxRetries: 1 }, secret: MODEL_KEY });

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, PtengineProfiles } = await import("../server/db/entities.ts");
const { createAsset } = await import("../server/assets/repo.ts");
const { encrypt } = await import("../server/store");
const ws = app.workspace;
const owner = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" })).userId;
const ctx = { workspaceId: ws, userId: owner, role: "owner" };
const sid = `t30r${randomBytes(3).toString("hex")}`;
backend.profiles.push({ sid, name: "英国站", area: "EN", domain: "shop.cica-uk.com", primaryDomain: "shop.cica-uk.com", timeZone: "Europe/London" });
backend.accounts.find((a) => a.aid === "aid-ops").profiles.push(sid);
const nowSec = Math.floor(Date.now() / 1000);
const prof = await createAsset(ctx, "ptengine_profile", "英国站", { sid, area: "EN", status: "connected", domains: ["shop.cica-uk.com"] });
const t = Date.now();
await repo(PtengineProfiles).insert({ id: prof.id, workspaceId: ws, sid, area: "EN", accountId: "aid-ops", accountUid: "uid-ops", accountEmail: "ops@kumi.example", timeZone: "Europe/London", domains: JSON.stringify(["shop.cica-uk.com"]), status: "connected", statusReason: null, secret: encrypt(backend.sign("aid-ops", nowSec, nowSec + 86400)), tokenVer: 1, tokenIssuedAt: t, tokenExpiresAt: t + 86_400_000, renewingUntil: null, importedBy: owner, importedAt: t, connectedBy: owner, connectedAt: t, updatedAt: t });
backend.userGroups.set(sid, [
  { id: "ug-sens", name: "换季敏感 · 回访未领取", description: "来过 ≥ 2 次 · 看过 CICA 试用装 · 没提交领取表单" },
  { id: "ug-member", name: "会员", description: "已登录 · 有购买" },
  { id: "ug-meta", name: "Meta 广告新访客", description: "首次访问 · utm_source = meta" },
]);
{
  const { getOntology, saveDraft, ensureCore } = await import("../server/ontology/defs.ts");
  const { publish } = await import("../server/ontology/publish.ts");
  const { ptenginePack, AUDIENCE_TYPE } = await import("../server/ontology/packs/ptengine.ts");
  await ensureCore(ctx, "zh");
  const frag = ptenginePack.fragment({ integration: "ptengine", settings: { ptengine_profile_id: "seed" }, locale: "zh", timezone: "Europe/London" });
  const only = Object.fromEntries(Object.entries(frag).map(([k, v]) => [k, Array.isArray(v) ? (k === "types" ? v.filter((x) => x.name === AUDIENCE_TYPE) : []) : v]));
  await saveDraft(ctx, "core", { definition: only, expectedDraftHash: (await getOntology(ctx, "core")).data.draftHash });
  await publish(ctx, "core");
}
const aud = await ok(`/onsite-messages/audiences?profileId=${prof.id}`);
console.log("audiences", aud.ontology, aud.stale, aud.items.length);
const form = await ok("/forms", "POST", { name: "试用装领取", template: "lead_capture" });
await ok(`/forms/${form.id}/publish`, "POST", {});
const plan = await ok("/plans", "POST", { name: "CICA 秋季投放" });
const point = (key, bullet, details) => ({ key, bullet, point: details, details });
await ok(`/plans/${plan.id}/draft`, "PUT", {
  baseRev: plan.draftRev,
  messaging: {
    personas: [
      { name: "换季敏感", analysis: [point("situation", "要完成的任务", "换季时想要不刺激、马上能用的修护"), point("push", "推力", "一换季脸就泛红刺痛")] },
      { name: "春季干燥", analysis: [point("situation", "要完成的任务", "天一干就紧绷，想要一用就润的"), point("anxiety", "焦虑", "怕太油闷痘")] },
      { name: "成分党", analysis: [point("situation", "要完成的任务", "想先看懂成分和检测再决定"), point("pull", "拉力", "92% 积雪草提取物、第三方检测报告")] },
    ],
  },
});
const out = { at: new Date().toISOString(), model: process.env.T30_MODEL_ID || "claude-sonnet-5-5", interpret: [], generate: [], suggest: [], batch: [] };
const creativeText = async (id) => {
  const c = await ok(`/onsite-messages/${id}/creative`);
  const text = String(c.source).replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { text, form: /kumi-form/.test(c.source), basis: c.basis };
};
// 1. 一句话复述（中、英）
for (const [l, brief] of [
  ["zh", "给第一次来的 Meta 广告访客一个免运费的顶部条"],
  ["zh", "对回访但没领取试用装的人，离开时提醒库存不多了，顺便让他留邮箱领取"],
  ["en", "A bottom bar for returning visitors on phones: members get early access to the Black Friday sale"],
]) {
  const r = await app.request("/onsite-messages/interpret", "POST", { brief, profileId: prof.id }, { headers: { "x-locale": l } });
  out.interpret.push({ l, brief, status: r.status, body: r.body });
  console.log("interpret", l, r.status, JSON.stringify(r.body).slice(0, 300));
}
// 2. 生成草稿：本体人群 + 一句话（要留邮箱 → 应嵌表单）；英文界面
for (const [l, brief] of [
  ["zh", "对回访但没领取试用装的人，离开时提醒库存不多了，顺便让他留邮箱领取"],
  ["en", "Remind returning visitors who haven't claimed the trial that stock is low before they leave"],
]) {
  const d = await ok("/onsite-messages", "POST", { start: "segment", ref: aud.items.find((i) => i.segmentId === "ug-sens").ref, brief, target: { url: "https://shop.cica-uk.com/trial" }, profileId: prof.id, form: "popup" });
  const r = await app.request(`/onsite-messages/${d.id}/generate`, "POST", { baseRev: 0, brief }, { headers: { "x-locale": l } });
  const view = await ok(`/onsite-messages/${d.id}`);
  out.generate.push({ l, brief, status: r.status, error: r.status === 200 ? null : r.body, name: view.name, rules: view.rules, creative: r.status === 200 ? await creativeText(d.id) : null });
  console.log("generate", l, r.status, view.name, JSON.stringify(r.body?.basis ?? r.body).slice(0, 300));
}
// 3. 画像推荐人群
for (const persona of ["春季干燥", "成分党"]) {
  const r = await app.request("/onsite-messages/persona-suggestions", "POST", { planId: plan.id, persona, profileId: prof.id });
  out.suggest.push({ persona, status: r.status, body: r.body });
  console.log("suggest", persona, r.status, JSON.stringify(r.body).slice(0, 400));
}
// 4. 给所有画像批量生成
{
  const r = await ok("/onsite-messages/personas", "POST", { planId: plan.id, personas: ["换季敏感", "春季干燥", "成分党"], target: { url: "https://shop.cica-uk.com/trial" }, profileId: prof.id, form: "popup" });
  for (const v of r.items) {
    const g = await app.request(`/onsite-messages/${v.id}/generate`, "POST", { baseRev: 0 });
    const view = await ok(`/onsite-messages/${v.id}`);
    out.batch.push({ persona: v.personaRef?.name, status: g.status, name: view.name, audience: view.audience, creative: g.status === 200 ? await creativeText(v.id) : g.body });
    console.log("batch", v.personaRef?.name, g.status, view.name);
  }
}
writeFileSync(join(OUT, "real.json"), JSON.stringify(out, null, 2));
await app.close();
await backend.close();
await teardownTestDb();
console.log("写好", join(OUT, "real.json"));
