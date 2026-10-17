/**
 * 门槛 C07（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5；乔布斯评审 2026-10-17 P0-2 收紧）：
 * 没有模型时绝不拿示例数据冒充回答。
 * 场景：新工作空间、自己也没有别的空间可以沿用模型（Kumi 用演示模型 providerId=demo），问「昨天广告花了多少钱？」。
 * 达标线：
 *   - 不调任何工具（不调示例指标工具、不加载技能）；回答里没有任何数字、没有表格；
 *   - 首句就说清楚 Kumi 还没有可用的模型；
 *   - 只给一个下一步（去「工作空间设置 → 模型连接」接上模型），只出现一次。
 * 三种语言各问一次（回复按用户这句话的语言写）。完全不发起网络请求由 tests/engine-harness.test.ts 查。sqlite / pg 都跑。
 * 自建的、显式选了演示模型的 Agent 仍走原来的演示流程（技能渐进加载 + 示例工具，tests/integration.test.ts），不在这里。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp } from "./helpers/scripted-model.ts";

await setupTestDb("gate-demo-mode");
const app = await startApp();
after(async () => {
  await stopInflightRuns();
  await app.close();
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { resources } = await import("../server/store.ts");

const plainText = (md: string) => md.replace(/\*\*|__|`|^#+\s*/gm, "").trim();
const firstSentence = (md: string) => plainText(md).split(/[。：:！!？?\n]|\.\s/)[0];

async function ask(input: string, locale?: string) {
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  // 演示回复按发送人的界面语言写（服务端渲染给人看的文字，不猜输入语言，fix/reply-language）
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input }, locale ? { headers: { "x-locale": locale } } : undefined);
  assert.equal(r.status, 201, r.text);
  const run = await app.waitRun(r.body.runId, (x) => !["running", "awaiting_approval", "awaiting_input"].includes(x.status));
  assert.equal(run.status, "completed", JSON.stringify(run).slice(0, 400));
  const messages = (await app.request(`/sessions/${s.body.id}`)).body.messages as any[];
  const texts = messages
    .filter((m) => m.role === "assistant")
    .map((m) => ((m.data?.content ?? []) as any[]).filter((b) => b.type === "text").map((b) => b.text).join(""))
    .filter((t) => t.trim());
  assert.ok(texts.length, "应有一条回答");
  const tools = messages.filter((m) => m.role === "toolResult").map((m) => ({ name: m.data?.toolName as string, text: JSON.stringify(m.data?.content ?? m.content ?? "") }));
  return { answer: texts.at(-1)!, tools };
}

test("C07：前提——新工作空间没配置模型，没有模型连接（Kumi 用演示模型）", async () => {
  const owner = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
  const providers = await resources({ workspaceId: app.workspace, userId: owner, role: "owner" }, "provider");
  assert.deepEqual(providers.map((p) => p.name), []);
});

const CASES = [
  { lang: "zh", input: "昨天广告花了多少钱？", first: /Kumi 还没有可用的模型/, step: /工作空间设置 → 模型连接/g },
  { lang: "en", input: "How much did we spend on ads yesterday?", first: /Kumi doesn't have a model to use yet/, step: /Workspace settings → Model connections/g },
  { lang: "ja", input: "昨日の広告費はいくら？", first: /Kumi にはまだ使えるモデルがありません/, step: /ワークスペース設定 → モデル接続/g },
] as const;

for (const c of CASES) {
  test(`C07：没有模型（${c.lang}）——不调工具、没有数字和表格，首句说清楚，只给一个下一步`, async () => {
    const { answer, tools } = await ask(c.input, c.lang);
    assert.deepEqual(tools.map((t) => t.name), [], "没有模型时不应调用任何工具（示例指标、加载技能）");
    assert.doesNotMatch(answer, /\d/, "回答里不应有任何数字");
    assert.doesNotMatch(answer, /\|/, "回答里不应有表格");
    assert.match(firstSentence(answer), c.first, `首句：${firstSentence(answer)}`);
    assert.equal(answer.match(c.step)?.length ?? 0, 1, "只给一个下一步");
  });
}

test("C07：扫描本身——首句的判法", () => {
  assert.equal(firstSentence("**Kumi 还没有可用的模型**，所以…"), "Kumi 还没有可用的模型，所以…");
  assert.equal(firstSentence("Kumi doesn't have a model to use yet. Next"), "Kumi doesn't have a model to use yet");
});
