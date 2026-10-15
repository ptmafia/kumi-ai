// 演示主线缺陷 5：新工作空间的公共本体时区默认 UTC（rule-mail.ts workspaceTz，自动化也用），「每天 9 点」实际是北京 17:00。
// 修：建工作空间时记下创建者浏览器的时区（x-time-zone），新公共本体与自动化、规则都按它；没带的所有者第一次打开时补上；
// 工作空间设置里可改（同时改公共本体）；公共本体还是空的时搭场景也确认一次时区（提问卡不去掉时区题）。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("demo-workspace-timezone");
await import("../server/assets/hooks");
const app = await startApp();
after(async () => {
  await app.close();
  await teardownTestDb();
});
const { workspaceTz } = await import("../server/ontology/rule-mail.ts");
const { getOntology } = await import("../server/ontology/defs.ts");
const { checkDraft } = await import("../server/automations/service.ts");
const { repairDecisionForm } = await import("../shared/ontology/decisions.ts");
const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");

const tzHeader = (tz: string) => ({ headers: { "x-time-zone": tz } });

test("新建工作空间带浏览器时区：公共本体与自动化都按它（每天 9 点 = 当地 9 点）", async () => {
  const r = await app.request("/workspaces", "POST", { name: "演示 · 时区" }, tzHeader("Asia/Shanghai"));
  assert.equal(r.status, 201, r.text);
  const ws = r.body.id ?? r.body.workspace?.id;
  const owner = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
  const ctx = { workspaceId: ws, userId: owner!.userId, role: "owner" as const };
  const core = await getOntology(ctx, "core");
  assert.equal(core.data.settings.timezone, "Asia/Shanghai");
  assert.equal(await workspaceTz(ws), "Asia/Shanghai");
  const d = await checkDraft(ctx, { title: "盯盘", instruction: "看一下 Meta 花费", schedule: { freq: "daily", time: "09:00" } } as never, Date.UTC(2026, 9, 15, 0, 0));
  assert.equal(d.timezone, "Asia/Shanghai");
  // 2026-10-15 08:00 北京时间之后的下一个 9 点 = 当天 01:00 UTC
  assert.equal(new Date(d.next!).toISOString(), "2026-10-15T01:00:00.000Z");
});

test("没带时区建的（脚本）：所有者第一次打开时记下浏览器时区，空的公共本体一起改；已有的不覆盖", async () => {
  const r = await app.request("/workspaces", "POST", { name: "演示 · 脚本建的" });
  const ws = r.body.id ?? r.body.workspace?.id;
  const as = { headers: { "x-workspace-id": ws, "x-time-zone": "Asia/Tokyo" } };
  assert.equal((await app.request("/bootstrap", "GET", undefined, as)).status, 200);
  assert.equal(await workspaceTz(ws), "Asia/Tokyo");
  await app.request("/bootstrap", "GET", undefined, { headers: { "x-workspace-id": ws, "x-time-zone": "Europe/London" } });
  assert.equal(await workspaceTz(ws), "Asia/Tokyo", "记过的不再被别的浏览器覆盖");
  // 工作空间设置里改：所有者能改，公共本体一起改
  const put = await app.request("/settings/timezone", "PUT", { timezone: "America/New_York" }, { headers: { "x-workspace-id": ws } });
  assert.equal(put.status, 200, put.text);
  assert.equal(await workspaceTz(ws), "America/New_York");
  assert.equal((await app.request("/settings/timezone", "GET", undefined, { headers: { "x-workspace-id": ws } })).body.timezone, "America/New_York");
  assert.equal((await app.request("/settings/timezone", "PUT", { timezone: "Mars/Base" }, { headers: { "x-workspace-id": ws } })).status, 400);
});

test("公共本体还是空的：搭场景时第 1 步的时区题不去掉；公共本体已有内容时照旧去掉", () => {
  const form = {
    type: "object",
    "x-kumi-step": 1,
    properties: {
      goal: { type: "string", title: "最想看什么", oneOf: [{ const: "a", title: "钱花得值不值" }, { const: "b", title: "哪些活动该停" }] },
      timezone: { type: "string", title: "报表时区", oneOf: [{ const: "Asia/Shanghai", title: "北京时间" }, { const: "UTC", title: "UTC" }] },
    },
  };
  const keep = repairDecisionForm(form, { step: 1, scenario: true, coreEmpty: true }).form as { properties: Record<string, unknown> };
  assert.ok(keep.properties.timezone, "公共本体空：保留时区题");
  const drop = repairDecisionForm(form, { step: 1, scenario: true }).form as { properties: Record<string, unknown> };
  assert.equal(drop.properties.timezone, undefined, "公共本体已有内容：去掉");
});
