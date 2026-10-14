/**
 * Kumi 的沙箱按需打开（批 1 回归 S1-7 发现）：Kumi 的有效配置在平台开通执行服务时带 sandboxTools（设计 §3.1「沙箱跟平台执行服务」），
 * 但它是每个人默认的助手，大多数问题用不到文件和命令。沙箱按醒着的分钟计费（计费 B6），开着沙箱的 Agent 每次运行开始就打开它——
 * 放在 Kumi 上等于每问一句都多记至少 1 分钟执行服务、还要等冷启动。Kumi 改为第一次用到沙箱工具时才打开：
 *   - 只回答文字的运行：执行服务一次都不打开；
 *   - 模型调了 bash：这时才打开，命令照常跑出结果。
 * 普通 Agent（开了沙箱工具的）仍在运行开始时打开（系统提示词要沙箱里技能的真实路径），不在这里改。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel } from "./helpers/scripted-model.ts";
import { startFakeSandbox } from "./helpers/fake-sandbox.ts";

await setupTestDb("kumi-sandbox-lazy");
await import("../server/assets/hooks");
const sbx = await startFakeSandbox();
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await sbx.stop();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Runs } = await import("../server/db/entities.ts");

const waitRunRow = async (runId: string) => {
  for (let n = 0; n < 600; n++) {
    const row = await repo(Runs).findOneBy({ id: runId });
    if (row && !["running", "awaiting_approval"].includes(row.status)) return row;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error("运行没有结束");
};
const opens = () => sbx.requests.filter((r) => r.path.startsWith("/env/open")).length;

const p = await app.request("/resources", "POST", { kind: "provider", name: "测试模型", data: { protocol: "openai", baseUrl: model.base, model: "kumi-test", contextWindow: 32000, maxRetries: 0 }, secret: "k" });
assert.equal(p.status, 201, p.text);

test("Kumi 只回答文字的运行不打开沙箱；用到 bash 时才打开，命令照常执行", async () => {
  let sawBash = false;
  model.setScript("kumi-test", (i) => {
    if (!/你是 Kumi/.test(i.system)) return { text: "标题" };
    if (/跑一下/.test(i.lastUser)) {
      if (i.toolResults.length) return { text: "跑完了：" + i.toolResults[0].content };
      sawBash = i.tools.includes("bash");
      return { calls: [{ id: "b1", name: "bash", args: { command: "echo kumi-lazy" } }] };
    }
    return { text: "上周 Meta 最高。" };
  });
  // 沙箱内自动：bash 不用等确认（确认方式本身不在这里测）
  // Kumi 会话的确认方式不能比「权限与执行」更宽松（安全复审 A）：先由所有者放开到这一档
  assert.equal((await app.request("/settings/assistant", "PUT", { permissions: { approval: "sandbox" } })).status, 200);
  const s = await app.request("/sessions", "POST", { approvalMode: "sandbox" });
  assert.equal(s.status, 201, s.text);
  const r1 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "上周哪个渠道 ROAS 最高？" });
  assert.equal(r1.status, 201, r1.text);
  assert.equal((await waitRunRow(r1.body.runId)).status, "completed");
  assert.equal(opens(), 0, "只回答文字时不应打开执行服务");

  const r2 = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "跑一下脚本" });
  assert.equal(r2.status, 201, r2.text);
  const done = await waitRunRow(r2.body.runId);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.ok(sawBash, "Kumi 仍有 bash（平台开通了执行服务）");
  assert.ok(opens() >= 1, "用到 bash 时应打开执行服务");
  const detail = (await app.request(`/sessions/${s.body.id}`)).body;
  assert.ok(JSON.stringify(detail.messages).includes("kumi-lazy"), "命令的输出回到会话里");
});
