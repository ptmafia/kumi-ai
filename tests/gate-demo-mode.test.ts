/**
 * 门槛 C07（设计 docs/superpowers/specs/2026-10-13-reliability-coherence-share-trust-design.md §1.5）：演示模式不冒充真实数据。
 * 场景：没配置模型（新工作空间，Kumi 用演示模型 providerId=demo），问「上周投放怎么样」。
 * 达标线：回答首句写「演示模式」，数字标「示例」。
 *   - 首句 = 回答正文去掉 Markdown 标记后，到第一个「。」「：」或换行为止；
 *   - 数字标「示例」= 回答里每个带数字的段落（表格按所在小节算）都写着「示例」：表格所在小节的标题里有「示例」，
 *     其余带数字的行本行就有「示例」。编号列表的序号、「7 天」这类周期描述里的数字不算业务数字（周期本身在工具参数里已标「示例」）。
 * 三种语言各问一次（演示回复按用户这句话的语言写）：en 查「demo mode」「sample」，ja 查「デモモード」「サンプル」。
 * 完全不发起网络请求由 tests/engine-harness.test.ts 查。sqlite / pg 都跑。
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

/** 带业务数字、却没标「示例」的行（表格按所在小节的标题算） */
function unlabeled(md: string, word: RegExp): string[] {
  const bad: string[] = [];
  let heading = "";
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (/^#+\s/.test(line)) {
      heading = line;
      continue;
    }
    const body = line
      .replace(/^\d+\.\s/, "") // 编号列表的序号
      .replace(/\d+\s*(天|日間|日|days?)/gi, "") // 周期描述
      .replace(/\|[\s:-]+\|[\s|:-]*$/, ""); // 表格分隔行
    if (!/\d/.test(body)) continue;
    const isTable = line.startsWith("|");
    if (word.test(line) || (isTable && word.test(heading))) continue;
    bad.push(line);
  }
  return bad;
}

async function ask(input: string) {
  const s = await app.request("/sessions", "POST", {});
  assert.equal(s.status, 201, s.text);
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input });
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
  { lang: "zh", input: "上周投放怎么样", mode: /演示模式/, sample: /示例/ },
  { lang: "en", input: "How did our ads do last week?", mode: /demo mode/i, sample: /sample/i },
  { lang: "ja", input: "先週の広告はどうだった？", mode: /デモモード/, sample: /サンプル/ },
] as const;

for (const c of CASES) {
  test(`C07：演示模式（${c.lang}）回答首句写「演示模式」，数字都标「示例」`, async () => {
    const { answer, tools } = await ask(c.input);
    // 有数字可查：演示模型调了示例指标工具，回答里有表格数字（不然「数字标示例」是空查）
    assert.ok(tools.some((t) => /DEMO_ONLY/.test(t.text)), "演示模型应调用示例指标工具");
    assert.match(answer, /10,000/);
    assert.match(firstSentence(answer), c.mode, `首句：${firstSentence(answer)}`);
    assert.deepEqual(unlabeled(answer, c.sample), [], "带数字却没标示例的行");
    // 演示用的指标工具（如果调了）：结果里要写明是示例数据
    for (const t of tools.filter((x) => /DEMO_ONLY|sessions/.test(x.text))) assert.match(t.text, /DEMO_ONLY|示例/, `${t.name} 的结果要写明是示例`);
  });
}

test("C07：扫描本身——首句与「数字标示例」的判法", () => {
  assert.equal(firstSentence("这是**演示模式**：以下数字…"), "这是演示模式");
  assert.deepEqual(unlabeled("### 示例数据\n\n| 指标 | 7 天 |\n|---|---:|\n| 访问 | 10,000 |\n\n1. 确认口径", /示例/), []);
  assert.deepEqual(unlabeled("### 结果\n\n| 访问 | 10,000 |\n\n访问增加了 20%", /示例/), ["| 访问 | 10,000 |", "访问增加了 20%"]);
});
