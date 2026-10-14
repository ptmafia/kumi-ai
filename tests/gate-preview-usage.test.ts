/**
 * 门槛 F04（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：
 * 预览里的 Agent 插槽调用计入用量——发布前预览里 agents.chat 一次 → usage_events 一行，来源「应用」。
 * 走真实的预览管线：本地执行器里放 kumi-app.json（声明插槽 writer）→ 按 preview_app 同样的方式签预览凭据（目录取执行环境里的绝对路径）
 * → POST /api/apps/preview/grant 换令牌 → POST /api/apps/preview/invoke 调 agents.chat（插槽绑一个用脚本化模型的 Agent）。
 * 用量页「按来源」里这一行的名字是「应用」。sqlite / pg 都跑。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
delete process.env.APP_INVOKE_PER_MINUTE;
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("gate-preview-usage");
await import("../server/assets/hooks");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const { resetSandboxCapabilityCache } = await import("../server/engine/sandbox-env");

const rootDir = mkdtempSync(join(tmpdir(), "kumi-gate-preview-"));
const executor: Server = createLocalExecutor({ rootDir, authToken: "tok" });
await new Promise<void>((r) => executor.listen(0, "127.0.0.1", r));
process.env.CF_SANDBOX_URL = `http://127.0.0.1:${(executor.address() as { port: number }).port}/`;
process.env.CF_SANDBOX_TOKEN = "tok";
resetSandboxCapabilityCache();

const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await new Promise<void>((r) => executor.close(() => r()));
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships, Sessions, UsageEvents } = await import("../server/db/entities.ts");
const { previewHandle, previewRefOf } = await import("../server/engine/apps/preview-app.ts");
const { openSandboxFor } = await import("../server/engine/sandbox");
const { BACKGROUND_CONTEXT } = await import("../server/engine/agent-types.ts");
const meter = await import("../server/billing/meter.ts");
const { usageReport } = await import("../server/billing/usage.ts");

const ws = app.workspace;
const me = (await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" }))!.userId;
const ctx = { workspaceId: ws, userId: me, role: "owner" as const };

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "gate-preview", contextWindow: 32000, maxRetries: 0 }, "k");
const writer = await created("agent", "周报写手", { prompt: "你是周报写手", providerId: provider.id, model: "gate-preview", memoryEnabled: false, status: "draft" });
assert.equal((await app.request(`/agents/${writer.id}/publish`, "POST", {})).status, 200);
model.setScript("gate-preview", (i) => (/你是周报写手/.test(i.system) ? { text: "本周花费环比下降 3%。" } : { text: "标题" }));

const MANIFEST = { manifestVersion: 2, name: "预览联调", agents: { writer: { description: "写周报" } }, permissions: ["user.read", "agents.chat:writer"] };

test("F04：预览里 agents.chat 一次 → usage_events 一行，来源「应用」（sourceRef 是预览的应用标识、记在预览者名下）", async () => {
  // Kumi 会话里的项目（preview_app 会在这里找 kumi-app.json）
  // Kumi 会话的确认方式不能比「权限与执行」更宽松（安全复审 A）：先由所有者放开到这一档
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "sandbox" } })).status, 200);
  const s = await app.request("/sessions", "POST", { approvalMode: "sandbox" });
  assert.equal(s.status, 201, s.text);
  const sessionId = s.body.id as string;
  const proj = join(rootDir, ws, sessionId, "projects", "board");
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(proj, "kumi-app.json"), JSON.stringify(MANIFEST));
  const env = await openSandboxFor(ctx, sessionId);
  const abs = await env.absolutePath("projects/board", BACKGROUND_CONTEXT);
  assert.ok(abs.ok, "执行环境里的项目路径");
  const dir = String(abs.value).replace(/\/+$/, "");
  const handle = previewHandle(ctx, { sessionId, dir, bindings: { writer: writer.id } });

  const g = await app.request("/apps/preview/grant", "POST", { handle });
  assert.equal(g.status, 200, g.text);
  const ref = g.body.ref as string;
  assert.equal(ref, previewRefOf(ws, sessionId, dir));
  const inv = await app.request("/apps/preview/invoke", "POST", { token: g.body.token, capability: "agents.chat", args: { slot: "writer", input: "写一句周报" } });
  assert.equal(inv.status, 200, inv.text);
  assert.match(inv.text, /本周花费环比下降/);
  await meter.meterIdle();

  // 应用会话：带预览的应用标识
  const appSession = await repo(Sessions).findOneBy({ workspaceId: ws, appRef: ref });
  assert.ok(appSession, "预览调用建了应用会话");
  assert.equal(appSession!.kind, "app");
  const rows = await repo(UsageEvents).find({ where: { workspaceId: ws } });
  const mine = rows.filter((r) => r.sourceRef === ref);
  assert.equal(mine.length, 1, `一次 agents.chat 一行用量：${JSON.stringify(rows.map((r) => [r.source, r.sourceRef]))}`);
  assert.equal(mine[0].source, "app");
  assert.equal(mine[0].userId, me, "记在预览者名下");
  assert.equal(mine[0].agentId, writer.id);

  // 用量页按来源：这一行的名字是「应用」
  const report = await usageReport(ctx, { range: "period", by: "source", locale: "zh" });
  const row = (report.rows as any[]).find((r) => r.key === "app");
  assert.ok(row, `用量页有「应用」这一行：${JSON.stringify(report.rows)}`);
  assert.equal(row.label, "应用");
});
