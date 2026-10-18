// WP15 · 质量把关的记录（设计 §3.7「记录」）：每条查过的回答、每项命中按天计数（quality_daily），平台管理员按天看命中率；
// 非平台管理员 403；计数里没有任何原文。
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { setupTestDb, teardownTestDb, seedWorkspace, insertRow } from "./helpers/db.ts";

await setupTestDb("lang-wp15-telemetry");
const { handleApi } = await import("../server/api.ts");
const { sha } = await import("../server/store");
const tel = await import("../server/engine/quality/telemetry.ts");
const lg = await import("../server/engine/loop-guard.ts");

const server: Server = createServer((req, res) => void handleApi(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = "http://127.0.0.1:" + (server.address() as any).port;
after(async () => {
  server.closeAllConnections();
  server.close();
  delete process.env.PLATFORM_ADMIN_USER_IDS;
  await teardownTestDb();
});

const ws = "ws_q15";
await seedWorkspace({ workspaceId: ws, userId: "u_q15", name: "Q15" });
await insertRow("auth_sessions", { token: sha("tok_u_q15"), userId: "u_q15", expiresAt: Date.now() + 3600_000 });
const get = async (path: string) => {
  const r = await fetch(base + "/api" + path, { headers: { cookie: "kumi_session=tok_u_q15", "x-workspace-id": ws, origin: base } });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test("按天计数：查过的回答数做分母，命中 / shadow / 判断失败分开记；同一天同一项累加", async () => {
  tel.recordChecked({ runId: "" } as never, null, false);
  tel.recordChecked({ runId: "" } as never, "copy_rule", false);
  tel.recordQuality({ runId: "" } as never, { check: "copy_rule", action: "hit", via: "rule", severity: "rewrite" });
  tel.recordQuality({ runId: "" } as never, { check: "leak_judged", action: "shadow", via: "decide", severity: "rewrite", mode: "shadow", p: 0.7 });
  await tel.flushQualityDaily();
  tel.recordChecked({ runId: "" } as never, null, false);
  const r = await tel.qualityDaily(7);
  assert.equal(r.days.length, 7);
  assert.equal(r.days.at(-1), tel.dayOf(Date.now()));
  const row = (c: string, a: string) => r.rows.find((x) => x.checkId === c && x.action === a)?.counts.at(-1);
  assert.equal(row("*", "checked"), 3);
  assert.equal(row("copy_rule", "hit"), 1);
  assert.equal(row("leak_judged", "shadow"), 1);
});

test("管线命中一次就记一次（不带原文）", async () => {
  const rec = { runId: "q-run", tc: { labels: new Map([["search_assets", "x"]]), approvalPolicy: new Map(), showCard: true, askUser: "on" } } as never;
  const before = (await tel.qualityDaily(1)).rows.find((x) => x.checkId === "copy_rule" && x.action === "hit")?.counts[0] ?? 0;
  const n = await lg.qualityNudgeFor(rec, [{ role: "assistant", content: [{ type: "text", text: "全网最低价，快来抢" }], stopReason: "stop" }] as never, { decide: (async () => ({})) as never, mode: () => "off" });
  assert.equal(n?.kind, "copyRule");
  const after = (await tel.qualityDaily(1)).rows.find((x) => x.checkId === "copy_rule" && x.action === "hit")?.counts[0] ?? 0;
  assert.equal(after, before + 1);
});

test("GET /api/admin/quality：平台管理员能看，别人 403", async () => {
  assert.equal((await get("/admin/quality?days=7")).status, 403);
  process.env.PLATFORM_ADMIN_USER_IDS = "u_q15";
  const r = await get("/admin/quality?days=7");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.days.length, 7);
  assert.ok(r.body.rows.some((x: { checkId: string }) => x.checkId === "*"));
});
