/**
 * 真实模型走查（deepseek，2026-10-08）发现的问题：
 *   1. data 是字符串但不是合法 JSON：错误写清是什么问题、在哪，而不是「must be object」；
 *   2. show_card 的说明：compare.value 是对比期原值；unit 的例子；选稿用 select、打分用 score，要求选择的按钮必须有 select；
 *      sources 只能取工具结果里的 [step:…]；卡片里已有的数字不要在回复里再列表；
 *   3. 降级时结果里明确告诉模型「部分数字未核对，请用 $ref 重新调用 show_card」；
 *   4. 系统提示词要求用用户的语言回复；
 *   7. 用户上传的数据文件：先用工具读出来（read_reference / 沙箱 read），这次工具结果就是合格的出处——端到端核对通过。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { prepareCardArgs } from "../shared/cards/schema.ts";

await setupTestDb("cards-real-model-fixes");
const model = await startScriptedModel();
const app = await startApp();
const { harnessRuns, abortRunCascade } = await import("../server/engine/concurrency");
after(async () => {
  // 停掉还在途的运行并等它们落定（用 requestRunCancel，见 stopInflightRuns 的说明），否则会让测试进程挂住
  await stopInflightRuns();
  await app.close();
  await model.close();
  await teardownTestDb();
});

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
let script: (i: ScriptInput) => any = () => ({ text: "好" });
model.setScript("fix-model", (i) => script(i));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "fix-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "数据卡片", { prompt: "p", providerId: provider.id, model: "fix-model", memoryEnabled: false, status: "draft" });

test("1. data 是字符串且不是合法 JSON：报错写清位置，叫模型直接传对象", () => {
  assert.throws(() => prepareCardArgs({ type: "kpi", title: "x", data: '{"items": [1, 2,' }), /data 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传对象/);
  // 合法 JSON 字符串照旧解析回来
  assert.deepEqual(prepareCardArgs({ type: "kpi", title: "x", data: '{"items":[]}' }), { type: "kpi", title: "x", data: { items: [] } });
});

test("2. show_card 的说明写清 compare、unit、select / score、sources 的来源与附件、回复里不重复列数字", async () => {
  const { showCardTool } = await import("../server/engine/cards/show-card.ts");
  const d = showCardTool().description;
  assert.match(d, /compare\.value 是对比期的原值（不是变化率，界面会自己算变化）/);
  assert.match(d, /unit[^\n]*例如「次」「人」[^\n]*不要猜币种/);
  assert.doesNotMatch(d, /currency:CNY \/ percent \/ 文字/);
  assert.match(d, /让用户挑版本用 select: single[^\n]*打分用 score: stars/);
  assert.match(d, /requires: selection 的按钮[^\n]*必须设 select/);
  assert.match(d, /sources 的 stepId 只能取工具结果开头 \[step:…\] 里的 id，不能用 show_card 自己的 id 或附件 id/);
  assert.match(d, /用户上传的数据文件[^\n]*本身不算出处：附件先用 read_attachment 读成行（引用的资产用 read_reference）/);
  assert.match(d, /卡片里已经有的数字，回复里不要再列成表/);
});

test("4. 系统提示词要求用用户的语言回复（包括第一句）", async () => {
  const { buildSystemPrompt } = await import("../server/runtime.ts");
  const { defaultAgent } = await import("../shared/types.ts");
  assert.match(buildSystemPrompt({ ...defaultAgent, prompt: "p" }, [], []), /用用户使用的语言回复（看用户最近一条消息，任何语言都照用；[^）]*），从第一句起全部用这一种语言/);
});

test("3. 降级时结果里明确要求用 $ref 重新调用", async () => {
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_bad_card", name: "show_card", args: { type: "kpi", title: "编的数", data: { items: [{ label: "收入", value: 99999 }] } } }] });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "看看" });
  await app.waitRun(r.body.runId);
  const tool = model.bodies.at(-1).messages.find((m: any) => m.role === "tool");
  assert.match(JSON.stringify(tool.content), /部分数字未核对，请用同一个标题、用 \$ref 重新调用 show_card/);
});

test("7. 上传的 CSV：用 read_reference 读出来后，这次结果就是出处，卡片核对通过", async () => {
  const csv = "渠道,花费,转化\nMeta,52000,96\nGoogle,61000,131\nLINE,18000,22\nTikTok,24000,41\n";
  // 用户上传到资产库的 CSV（与会话页 @ 一份文件相同）
  const me = (await app.request("/bootstrap")).body.user.id as string;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" as const };
  const { createAsset } = await import("../server/assets/repo");
  const { storeAssetBytes } = await import("../server/engine/assets");
  const bytes = Buffer.from(csv);
  const sha = await storeAssetBytes(ctx, bytes);
  const fileId = (await createAsset(ctx, "file", "walk-channels.csv", { fileName: "walk-channels.csv", mimeType: "text/csv", size: bytes.length, sha }, { parentId: null })).id;
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_read_csv", name: "read_reference", args: { id: fileId } }] };
    if (i.toolResults.length === 1)
      return {
        calls: [
          {
            id: "call_csv_card",
            name: "show_card",
            args: {
              type: "kpi",
              title: "上周投放总览",
              sources: [{ stepId: "call_read_csv" }],
              data: {
                items: [
                  { label: "总花费", value: { $calc: { op: "sum", args: [52000, 61000, 18000, 24000] } }, unit: "currency:CNY" },
                  { label: "总转化", value: { $calc: { op: "sum", args: [96, 131, 22, 41] } }, unit: "次" },
                  { label: "整体 CPA", value: { $calc: { op: "ratio", args: [{ $calc: { op: "sum", args: [52000, 61000, 18000, 24000] } }, { $calc: { op: "sum", args: [96, 131, 22, 41] } }] } }, unit: "currency:CNY" },
                ],
              },
            },
          },
        ],
      };
    return { text: "上周总花费 15.5 万。" };
  };
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "用这份数据做个总览", references: [fileId] });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  assert.equal(done.status, "completed", done.error);
  const detail = await app.request(`/sessions/${s.body.id}`);
  const card = detail.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_csv_card").data;
  assert.equal(card.details.verification.status, "verified", JSON.stringify(card.details.verification));
  assert.deepEqual(card.details.card.data.items.map((x: any) => Math.round(x.value * 100) / 100), [155000, 290, 534.48]);

  // 反例：没读文件，直接把附件 id 当出处、数字照抄——附件本身不算出处，整张卡片降级
  script = (i) =>
    i.toolResults.length
      ? { text: "好" }
      : { calls: [{ id: "call_csv_direct", name: "show_card", args: { type: "kpi", title: "直接抄", sources: [{ stepId: fileId }], data: { items: [{ label: "Meta 花费", value: 52000 }] } } }] };
  const s2 = await app.request("/sessions", "POST", { agentId: agent.id });
  const r2 = await app.request(`/sessions/${s2.body.id}/runs`, "POST", { input: "直接做", references: [fileId] });
  await app.waitRun(r2.body.runId);
  const d2 = await app.request(`/sessions/${s2.body.id}`);
  const direct = d2.body.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === "call_csv_direct").data;
  assert.equal(direct.details.verification.status, "degraded");
  assert.deepEqual(direct.details.verification.invalidSources, [fileId]);
});
