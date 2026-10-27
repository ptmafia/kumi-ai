/**
 * 上手的第一个答案与上传表格的预填（2026-10-27 本体实测 P0 第 6 条，~/Downloads/kumi-research/2026-10-27-本体实测.md §3 场景 2、3）：
 *   - B2B 线索团队只接了 Google Ads（平台没有转化价值，成交在 CRM 里）：以前第一个答案是「ROAS（平台口径） 0.00；最拖后腿的是 …（ROAS 0.00）」。
 *     按数据挑（不靠角色猜：B2B 团队会被判成「广告投放」）：上周、前一周都没有转化价值时不给 ROAS，改给单次转化成本，最拖后腿的按它挑（最高的）。
 *   - 内容团队选「上传表格」：以前输入框预填「上周网站的访问从哪些来源来？」，和表格无关。现在先只放「我上传了一份表格，帮我看看」，
 *     文件传上来后按表格的结构（分类列、数字列）换成和这份表格相关的问题。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.ONTOLOGY_LIVE_CACHE_TTL_MS = "0";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("pa-onboarding-first-answer");
await import("../server/assets/hooks");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await teardownTestDb();
});
await app.request("/settings/timezone", "PUT", { timezone: "Asia/Shanghai" });
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
const ctx = { workspaceId: app.workspace, userId: me, role: "owner" } as never;
const ymd = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + offset * 86_400_000));

// ---------------------------------------------------------------- 上传表格的预填

const CONTENT =
  "发布日期,平台,标题,内容类型,曝光,互动,转化\n" +
  Array.from({ length: 20 }, (_, i) => [`2026-09-${String(i + 1).padStart(2, "0")}`, ["小红书", "抖音", "微博", "B站"][i % 4], `第${i + 1}期`, ["测评", "教程", "穿搭", "促销", "幕后"][i % 5], 1000 + i * 37, 50 + i, 3 + (i % 4)].join(",")).join("\n") +
  "\n";

const p = await app.request("/resources", "POST", { kind: "provider", name: "m", data: { protocol: "openai", baseUrl: model.base, model: "kumi-pa", contextWindow: 64000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);
model.setScript("kumi-pa", () => ({ text: "好" }));

const upload = async (sid: string, name: string, body: string, headers: Record<string, string> = {}) => {
  const res = await fetch(`${app.base}/api/sessions/${sid}/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { origin: app.base, cookie: app.cookie, "x-workspace-id": app.workspace, "Content-Type": "text/csv", ...headers }, body });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()) as { id: string; prefill?: string };
};

test("内容团队选「上传表格」：先只放「我上传了一份表格，帮我看看」，传上来后按表格结构换成和它相关的问题", async () => {
  const start = await app.request("/onboarding/start", "POST", {});
  assert.equal(start.status, 200, start.text);
  const sid = start.body.sessionId as string;
  const pick = await app.request("/onboarding/act", "POST", { step: "role", choice: "pick", role: "content" });
  assert.equal(pick.status, 200, pick.text);
  // 孵化确认卡上点「上传表格」（实测就是这样走的）
  const r = await app.request("/onboarding/act", "POST", { step: "hatch", choice: "accept", name: "Kumi", then: "upload" });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.prefill, "我上传了一份表格，帮我看看", JSON.stringify({ pick: pick.body.state?.current, r: r.body }).slice(0, 600));
  assert.doesNotMatch(r.body.prefill, /网站的访问/);
  const u = await upload(sid, "内容数据_近两个月.csv", CONTENT);
  // 第一个分类列是「平台」，有数字列：问哪一类表现最好
  assert.equal(u.prefill, "我上传了一份表格，帮我看看：按「平台」看，哪一类表现最好？");
  assert.ok(u.prefill!.startsWith(r.body.prefill), "预填只往后补，界面认得出用户没改过");
  // 英文界面
  const en = await upload(sid, "content.csv", CONTENT, { "x-locale": "en" });
  assert.equal(en.prefill, 'I\'ve uploaded a spreadsheet. Take a look: Broken down by "平台", which one performs best?');
  // 不是表格、只有一列文字：不改预填（不给 prefill）或给通用的一问
  const plain = await upload(sid, "notes.csv", "备注\n随便写写\n再写一句\n");
  assert.equal(plain.prefill, "我上传了一份表格，帮我看看：这份表格里最值得注意的是什么？");
});

test("不在等上传的会话：上传结果不带预填", async () => {
  const sid = (await app.request("/sessions", "POST", {})).body.id as string;
  const u = await upload(sid, "内容数据_近两个月.csv", CONTENT);
  assert.equal(u.prefill, undefined);
});

// ---------------------------------------------------------------- 第一个答案

// 实测 B2B 的 Google Ads：四个活动每天都有花费和转化（线索），转化价值一直是 0；「搜索-竞品词」单次转化成本最高
const CAMPAIGNS = [
  { id: "2001", name: "搜索-品牌词", cost: 300, conv: 3 },
  { id: "2002", name: "搜索-竞品词", cost: 800, conv: 1 },
  { id: "2003", name: "搜索-行业通用词", cost: 500, conv: 2 },
  { id: "2004", name: "展示-再营销", cost: 200, conv: 1 },
];
fake.google.campaigns.splice(0, Infinity, ...CAMPAIGNS.map((c) => ({ campaign: { id: c.id, name: c.name, status: "ENABLED" } })));
for (let d = -20; d <= -1; d++)
  for (const c of CAMPAIGNS)
    fake.google.rows.push({ campaign: { id: c.id, name: c.name }, segments: { date: ymd(d) }, metrics: { costMicros: String(c.cost * 1_000_000), conversionsValue: 0, conversions: c.conv, clicks: c.conv * 20, impressions: c.conv * 900 } as never, customer: { currencyCode: "CNY" } });

const { roleAnswer } = await import("../server/onboarding/first-answer.ts");
async function answerFor(role: "ads") {
  let r = await roleAnswer(ctx, role, "zh");
  if (r.answer.kind === "choose") r = await roleAnswer(ctx, role, "zh", { picks: { [r.answer.choice.key]: FAKE_IDS.googleCustomer } });
  return r;
}

test("B2B 只接 Google Ads（没有转化价值）：第一个答案不给 ROAS 0.00，给单次转化成本，最拖后腿的按它挑", async () => {
  const d = fake.integrations();
  const g = await app.request("/resources", "POST", { kind: "integration", name: d.google_ads.name, data: d.google_ads.data, secret: d.google_ads.secret });
  assert.equal(g.status, 201, g.text);
  const r = await answerFor("ads");
  assert.equal(r.answer.kind, "result", JSON.stringify(r.answer));
  if (r.answer.kind !== "result") return;
  const labels = r.answer.kpis.map((k) => k.label);
  assert.ok(!labels.some((l) => /ROAS/.test(l)), labels.join("、"));
  assert.doesNotMatch(r.answer.sentence, /ROAS/);
  assert.deepEqual(labels, ["花费", "单次转化成本（平台口径）", "最拖后腿"]);
  assert.equal(r.answer.kpis[0].value, 7 * 1800, "上周 7 天 × 四个活动每天 1800");
  assert.ok(Math.abs((r.answer.kpis[1].value ?? 0) - 1800 / 7) < 1e-6, "单次转化成本 = 花费 ÷ 转化");
  assert.equal(r.answer.kpis[1].goodWhen, "down", "成本降了是好事");
  assert.equal(r.answer.kpis[2].text, "搜索-竞品词");
  assert.match(r.answer.sentence, /最拖后腿的是「搜索-竞品词」（单次转化成本 ¥800/, r.answer.sentence);
  assert.equal(r.real, true);
});

test("有转化价值时照旧看 ROAS（电商投放不受影响）", async () => {
  for (const row of fake.google.rows) (row.metrics as { conversionsValue: number }).conversionsValue = 1000;
  const ads = await answerFor("ads");
  assert.equal(ads.answer.kind, "result");
  if (ads.answer.kind === "result") assert.deepEqual(ads.answer.kpis.map((k) => k.label).slice(0, 2), ["花费", "ROAS（平台口径）"]);
});

test("输入框接预填：空的、或者还是选「上传表格」时那句开头就换成整句；用户改过就不动", async () => {
  const { adoptUploadPrefill } = await import("../shared/onboarding.ts");
  const full = "我上传了一份表格，帮我看看：按「平台」看，哪一类表现最好？";
  assert.equal(adoptUploadPrefill("我上传了一份表格，帮我看看", full), full);
  assert.equal(adoptUploadPrefill("", full), full);
  assert.equal(adoptUploadPrefill("每个渠道的成交是多少", full), "每个渠道的成交是多少");
});
