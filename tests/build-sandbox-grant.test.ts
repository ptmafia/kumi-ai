/**
 * 走查 s4b：「始终询问」下做一个最小应用要点 9 次「允许执行」。应用搭建里第一次沙箱操作的确认卡带「这次搭建里不再询问构建命令」，
 * 勾上允许后，本次搭建内同一沙箱的构建 / 预览类命令与文件读写不再逐条问；访问外部、发布仍逐次确认；搭建结束、换人、
 * 所有者关了「允许成员设置自动执行」时不放行。确认方式上限（ask）照旧：会话级确认方式不变，这是发起人对这次搭建的显式同意。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb, stopInflightRuns, eventsOfRun } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";

await setupTestDb("build-sandbox-grant");
await import("../server/assets/hooks");
const { createLocalExecutor } = await import("../sandbox/local-executor/server.mjs");
const rootDir = mkdtempSync(join(tmpdir(), "kumi-build-grant-"));
const executor: Server = createLocalExecutor({ rootDir, authToken: "tok" });
await new Promise<void>((r) => executor.listen(0, "127.0.0.1", r));
process.env.CF_SANDBOX_URL = `http://127.0.0.1:${(executor.address() as { port: number }).port}/`;
process.env.CF_SANDBOX_TOKEN = "tok";

const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await new Promise<void>((r) => executor.close(() => r()));
  await teardownTestDb();
});

const { externalCommand, writeSessionBuild, newBuild, readSessionBuild, endBuild } = await import("../server/engine/build-modes.ts");
const boot = (await app.request("/bootstrap")).body;
const ws: string = boot.workspace.id;
const owner = { workspaceId: ws, userId: boot.user.id as string, role: "owner" as const };
assert.equal((await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-grant", contextWindow: 32000, maxRetries: 0 }, secret: "k" })).status, 201);

test("externalCommand：访问外部 / 发布类命令认得出来，构建与预览类不算", () => {
  for (const c of ["curl -X POST https://example.com", "wget https://x", "git push origin main", "npm publish", "npx wrangler deploy", "ssh a@b", "scp a b:c", "cd p && npm run build && curl https://x"]) assert.equal(externalCommand(c), true, c);
  for (const c of ["npm install", "cd projects/app && npm run build", "(nohup npm run dev -- --host 0.0.0.0 --port 5173 > /tmp/app.log 2>&1 &)", "mkdir -p projects/a && cp -r skills/app-creator/templates/vite-ts/. projects/a/", "ls -la", "python3 -m http.server 8000 --bind 0.0.0.0", "cat package.json"]) assert.equal(externalCommand(c), false, c);
});

async function runBash(sessionId: string, commands: string[]) {
  model.setScript("kumi-grant", (i) => {
    if (!/做应用/.test(i.lastUser)) return { text: "标题" };
    const n = i.toolResults.length;
    if (n < commands.length) return { calls: [{ id: `c${n}`, name: "bash", args: { command: commands[n] } }] };
    return { text: "好了" };
  });
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input: "做应用" });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
/** 等下一张确认卡出现（或运行结束）；返回卡片 */
async function nextApproval(runId: string, seen: Set<string>) {
  for (let i = 0; i < 500; i++) {
    const cards = (await eventsOfRun(runId, "approval_required")).map((e: any) => JSON.parse(e.data)).filter((d: any) => !seen.has(d.actionId));
    if (cards.length) {
      seen.add(cards[0].actionId);
      return cards[0];
    }
    const run = (await app.request(`/runs/${runId}`)).body;
    if (!["running", "awaiting_approval"].includes(run.status)) return null;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("等不到确认卡");
}

test("应用搭建里：第一张沙箱确认卡带 buildScope；勾上「这次搭建里不再询问」后构建命令不再问，访问外部仍问；搭建结束后恢复逐条问", { timeout: 120_000 }, async () => {
  const s = await app.request("/sessions", "POST", { approvalMode: "ask" });
  assert.equal(s.status, 201, s.text);
  const sid: string = s.body.id;
  await writeSessionBuild(ws, sid, newBuild("app", { name: "最小应用" }));
  const runId = await runBash(sid, ["mkdir -p projects/a", "cd projects/a && echo '{}' > package.json", "ls projects/a", "curl -s -X POST https://example.com/hook || true", "echo done"]);
  const seen = new Set<string>();
  const first = await nextApproval(runId, seen);
  assert.ok(first, "第一条构建命令要确认");
  assert.equal(first.buildScope, "app", "确认卡给出「这次搭建里不再询问构建命令」");
  const ok = await app.request(`/actions/${first.actionId}/decision`, "POST", { approved: true, reason: "", scope: "build" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await readSessionBuild(ws, sid))?.sandboxGrant?.by, owner.userId, "授权记在这次搭建上、记下是谁");
  // 接下来两条构建命令不问；curl 访问外部仍问，且不再给 buildScope
  const ext = await nextApproval(runId, seen);
  assert.ok(ext, "访问外部的命令仍要确认");
  assert.match(JSON.stringify(ext.args), /curl/);
  assert.equal(ext.buildScope, undefined);
  assert.equal((await app.request(`/actions/${ext.actionId}/decision`, "POST", { approved: true, reason: "" })).status, 200);
  assert.equal(await nextApproval(runId, seen), null, "之后的构建命令不再问");
  const run = await app.waitRun(runId);
  assert.equal(run.status, "completed", JSON.stringify(run));
  assert.equal((await eventsOfRun(runId, "approval_required")).length, 2, "5 条命令只问了 2 次（第一次 + 访问外部）");

  // 搭建结束：恢复逐条问
  await endBuild(owner, sid, "ended");
  const again = await runBash(sid, ["echo again"]);
  const card = await nextApproval(again, new Set());
  assert.ok(card, "搭建结束后又要逐条确认");
  assert.equal(card.buildScope, undefined, "不在搭建里不给这个选项");
  await app.request(`/actions/${card.actionId}/decision`, "POST", { approved: false, reason: "" });
  await app.waitRun(again);
});

test("不放行的情况：没勾（只允许这一次）照旧逐条问；所有者关了「允许成员设置自动执行」时不给选项、已有授权也不放行；不在搭建里传 scope 不生效", { timeout: 120_000 }, async () => {
  const s = await app.request("/sessions", "POST", { approvalMode: "ask" });
  const sid: string = s.body.id;
  await writeSessionBuild(ws, sid, newBuild("app", { name: "最小应用 2" }));
  const runId = await runBash(sid, ["echo 1", "echo 2"]);
  const seen = new Set<string>();
  const a = await nextApproval(runId, seen);
  assert.equal((await app.request(`/actions/${a.actionId}/decision`, "POST", { approved: true, reason: "" })).status, 200);
  const b = await nextApproval(runId, seen);
  assert.ok(b, "只允许这一次时下一条仍要问");
  assert.equal((await app.request(`/actions/${b.actionId}/decision`, "POST", { approved: true, reason: "", scope: "build" })).status, 200);
  await app.waitRun(runId);
  assert.ok((await readSessionBuild(ws, sid))?.sandboxGrant);

  // 所有者关掉「允许成员设置自动执行」：已有的搭建授权也不放行，确认卡不给选项
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { memberAutoApprove: false } })).status, 200);
  const r2 = await runBash(sid, ["echo 3"]);
  const c = await nextApproval(r2, new Set());
  assert.ok(c, "关了总开关就逐条问");
  assert.equal(c.buildScope, undefined);
  await app.request(`/actions/${c.actionId}/decision`, "POST", { approved: false, reason: "" });
  await app.waitRun(r2);
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { memberAutoApprove: true } })).status, 200);

  // 不在搭建里：scope build 不写任何东西
  const plain = await app.request("/sessions", "POST", { approvalMode: "ask" });
  const r3 = await runBash(plain.body.id, ["echo 4"]);
  const d = await nextApproval(r3, new Set());
  assert.equal(d.buildScope, undefined);
  assert.equal((await app.request(`/actions/${d.actionId}/decision`, "POST", { approved: true, reason: "", scope: "build" })).status, 200);
  await app.waitRun(r3);
  assert.equal(await readSessionBuild(ws, plain.body.id), null);
});

// ---------------------------------------------------------------- 2026-10-14 晚复测 P1-6
// 根因（3008 备份）：下午 16:29 在另一个会话的确认卡上勾了「以后自动执行」bash（settings.assistant.userAutoApprove[用户] 含 bash、write），
// 之后所有会话的 bash 都按个人授权自动放行（actions.decidedBy = auto），晚上应用搭建里 apt-get / npm install 一张卡都没弹；
// 那次搭建的会话标记里没有 sandboxGrant，不是「这次搭建里不再询问」延续下来的。

test("systemInstallCommand：apt-get、sudo、全局安装认得出来；项目里的 npm / pip install 不算", async () => {
  const { systemInstallCommand } = await import("../server/engine/build-modes.ts");
  for (const c of ["apt-get install -y libnss3", "cd /tmp && (apt-get install -y a 2>&1 | tail -3) ; node x.mjs", "apt update", "sudo rm -rf /x", "dpkg -i a.deb", "apk add chromium", "npm install -g puppeteer", "pnpm add --global x", "yarn global add x", "pip install --break-system-packages pillow", "npx playwright install-deps"]) assert.equal(systemInstallCommand(c), true, c);
  for (const c of ["npm install", "cd p && npm install --no-audit && npm run build", "pip install pillow", "pnpm add d3-force", "cat apt.txt", "echo aptitude-free"]) assert.equal(systemInstallCommand(c), false, c);
});

test("应用搭建里：个人「以后自动执行 bash」不放行，只认这次搭建里给的授权；apt-get 在任何授权下都要确认（不给自动执行选项）", { timeout: 120_000 }, async () => {
  // 下午在别处勾过「以后自动执行」bash
  assert.equal((await app.request(`/agents/${await kumiId()}/auto-approve`, "POST", { tool: "bash", enabled: true })).status, 200);
  // 不在搭建里：个人授权照旧放行普通命令，但 apt-get 仍要确认
  const plain = (await app.request("/sessions", "POST", { approvalMode: "ask" })).body.id as string;
  const r0 = await runBash(plain, ["echo plain", "apt-get install -y libnss3 || true"]);
  const seen0 = new Set<string>();
  const apt0 = await nextApproval(r0, seen0);
  assert.ok(apt0, "apt-get 要确认");
  assert.match(JSON.stringify(apt0.args), /apt-get/, "第一条普通命令按个人授权放行，卡片是 apt-get 的");
  assert.equal(apt0.alwaysAsk, true, "系统级安装不给「以后自动执行」");
  await app.request(`/actions/${apt0.actionId}/decision`, "POST", { approved: false, reason: "" });
  await app.waitRun(r0);

  // 新的应用搭建：个人授权不算数，第一条构建命令就要确认、并给「这次搭建里不再询问」
  const sid = (await app.request("/sessions", "POST", { approvalMode: "ask" })).body.id as string;
  await writeSessionBuild(ws, sid, newBuild("app", { name: "复测应用" }));
  const runId = await runBash(sid, ["cd /tmp && npm --version || true", "echo built", "apt-get install -y libnspr4 || true", "echo after"]);
  const seen = new Set<string>();
  const first = await nextApproval(runId, seen);
  assert.ok(first, "搭建里个人授权不放行");
  assert.equal(first.buildScope, "app");
  assert.equal((await app.request(`/actions/${first.actionId}/decision`, "POST", { approved: true, reason: "", scope: "build" })).status, 200);
  const apt = await nextApproval(runId, seen);
  assert.ok(apt, "有了这次搭建的授权，apt-get 仍要确认");
  assert.match(JSON.stringify(apt.args), /apt-get/);
  assert.equal(apt.buildScope, undefined);
  assert.equal(apt.alwaysAsk, true);
  await app.request(`/actions/${apt.actionId}/decision`, "POST", { approved: false, reason: "" });
  assert.equal(await nextApproval(runId, seen), null, "其余构建命令按这次搭建的授权放行");
  await app.waitRun(runId);

  // 搭建结束后重新进入（新的一次搭建）：上一次的授权不延续
  await endBuild(owner, sid, "ended");
  const { buildGrantCovers } = await import("../server/engine/build-modes.ts");
  assert.ok((await readSessionBuild(ws, sid))?.sandboxGrant, "结束的搭建标记里还留着授权记录");
  assert.equal(await buildGrantCovers(ws, sid, owner.userId, "bash", { command: "echo x" }), false, "搭建结束后不放行");
  // 重新进入（start_build 走 newBuild，与 startBuild 里「不在同一种进行中的搭建」分支同一份）
  await writeSessionBuild(ws, sid, { ...newBuild("app", { name: "复测应用" }), skillGiven: true });
  assert.equal((await readSessionBuild(ws, sid))?.sandboxGrant, undefined, "重新进入是新的一次搭建，不带上一次的授权");
  const again = await runBash(sid, ["echo again"]);
  const card = await nextApproval(again, new Set());
  assert.ok(card, "重新进入后又要在这次搭建里确认一次");
  assert.equal(card.buildScope, "app");
  await app.request(`/actions/${card.actionId}/decision`, "POST", { approved: false, reason: "" });
  await app.waitRun(again);
  await app.request(`/agents/${await kumiId()}/auto-approve`, "POST", { tool: "bash", enabled: false });
});

async function kumiId(): Promise<string> {
  const { kumiAgentId } = await import("../server/engine/kumi.ts");
  return kumiAgentId(owner);
}
