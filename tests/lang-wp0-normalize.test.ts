// WP0 / 审计 #88：比较用的规范化文本改用 fold()——拉丁字母去重音，「Promocion」=「Promoción」、「Ha Noi」=「Hà Nội」、
// 「Munchen」=「München」；泰文的组合符号不去。resolve_entity 端到端：不带重音的写法也能精确命中（sqlite 与 pg 都跑）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";
import { addFakeIntegrations, publishDtcCore } from "./helpers/ontology-live.ts";
import { normalizeText } from "../shared/ontology/normalize-text.ts";

test("normalizeText：原有规则不变（全角、空白、大小写、中文数字、标点、#）", () => {
  assert.equal(normalizeText("双 11"), "双11");
  assert.equal(normalizeText("双十一"), "双11");
  assert.equal(normalizeText("６１８ 年中"), "618年中");
  assert.equal(normalizeText("Black-Friday"), "blackfriday");
  assert.equal(normalizeText("#1001"), "#1001");
});

test("normalizeText：#88 的重音写法对上；泰文、日文浊点、谚文不受影响", () => {
  assert.equal(normalizeText("Promoción Verano"), normalizeText("promocion verano"));
  assert.equal(normalizeText("Hà Nội"), normalizeText("Ha Noi"));
  assert.equal(normalizeText("Hà Nội"), "hanoi");
  assert.equal(normalizeText("München"), normalizeText("Munchen"));
  assert.equal(normalizeText("Đà Nẵng"), "danang");
  assert.equal(normalizeText("Straße"), normalizeText("Strasse"));
  assert.equal(normalizeText("สัปดาห์"), "สัปดาห์");
  assert.notEqual(normalizeText("ガイド"), normalizeText("カイト"));
  assert.equal(normalizeText("서울 매출".normalize("NFD")), "서울매출");
});

await setupTestDb("lang-wp0-normalize");
await import("../server/assets/hooks");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { resolveEntity } = await import("../server/ontology/resolve.ts");
const { insertObject } = await import("../server/ontology/objects.ts");

const ws = "ws_lang_wp0";
const { ctx } = await seedWorkspace({ workspaceId: ws, userId: "u_lang_wp0", name: "Lang WP0" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const rt = await loadRuntime(ctx, { ids: [coreId] });
const { object: promo } = await insertObject(ctx, rt, "marketing_initiative", { code: "es1", name: "Promoción Verano" });
const { object: hanoi } = await insertObject(ctx, rt, "marketing_initiative", { code: "vi1", name: "Hà Nội Pop-up" });
const { object: munich } = await insertObject(ctx, rt, "marketing_initiative", { code: "de1", name: "München Store Opening" });

test("resolve_entity：不带重音的写法精确命中带重音的名字（Promocion / Ha Noi / Munchen），带重音的写法照旧", async () => {
  for (const [text, want] of [
    ["promocion verano", promo],
    ["PROMOCIÓN VERANO", promo],
    ["Ha Noi Pop-up", hanoi],
    ["Hà Nội Pop-up", hanoi],
    ["Munchen Store Opening", munich],
  ] as const) {
    const r = await resolveEntity(ctx, rt, { text, type: "marketing_initiative" });
    assert.equal(r.candidates[0]?._oid, want._oid, `「${text}」应命中 ${want._oid}：${JSON.stringify(r.candidates.map((c) => c.title))}`);
    assert.equal(r.candidates[0]?.exact, true, `「${text}」应是精确命中`);
    assert.equal(r.coverage, "full", text);
  }
});
