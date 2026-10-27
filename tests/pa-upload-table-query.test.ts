/**
 * 上传的表格能按列分组汇总（2026-10-27 本体实测 P0 第 1 条，~/Downloads/kumi-research/2026-10-27-本体实测.md §4 卡点 1）：
 * 模型很自然地用 query_table 查会话附件（id 填附件的 up_…），以前一律「找不到这项内容」，read_attachment 又只有全表合计，
 * 于是 B2B 线索、内容团队的「每个渠道的获客成本和成交」「哪类内容最有效」走不通，模型把人带去集成搭建。
 *   - query_table 认会话里的表格附件：筛选、分组（含日期按月分桶）、count / sum / avg / min / max，与数据表同一个查询引擎；
 *   - 实测原样的参数：groupBy 写成一个元素的数组、as 用中文、默认键名带中文列名，都能用；
 *   - 个人信息照旧打码（与 read_attachment 同一套），结果写明「这是上传时的那一份，不会自动更新」；
 *   - 结果能被卡片 $ref 核对；关了「读取工作空间资产」的 Agent 也有 query_table（会话里有表格附件时）。
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";

await setupTestDb("pa-upload-table-query");
const model = await startScriptedModel();
const app = await startApp();
after(async () => {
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
model.setScript("pa-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "pa-model", contextWindow: 64000, maxRetries: 0 }, "k");
const agent = await created("agent", "线索分析", { prompt: "p", providerId: provider.id, model: "pa-model", memoryEnabled: false, status: "draft" });
const closed = await created("agent", "只看 @ 的", { prompt: "p", providerId: provider.id, model: "pa-model", memoryEnabled: false, status: "draft", workspaceAssets: false });

async function run(input: string, extra: Record<string, unknown> = {}, agentId = agent.id) {
  const s = await app.request("/sessions", "POST", { agentId });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input, ...extra });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  return { done, detail: detail.body };
}
const resultOf = (detail: any, toolCallId: string) => detail.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === toolCallId)?.data;
const textOf = (detail: any, id: string) => String(resultOf(detail, id)?.content?.at(-1)?.text ?? "");
const jsonOf = (detail: any, id: string) => JSON.parse(textOf(detail, id));
const allText = (i: ScriptInput) => i.messages.map((m: any) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((c: any) => c?.text ?? "").join("\n") : "")).join("\n");
const upId = (i: ScriptInput, name: string) => new RegExp(`<file id="(up_[a-f0-9]{20})" name="${name.replace(/[.()]/g, "\\$&")}"`).exec(allText(i))?.[1] ?? "";
const b64 = (s: string) => Buffer.from(s).toString("base64");

// 实测 CRM 线索表的形状（列名、取值都是中文；成交金额只在赢单行有）
const CRM =
  "线索编号,创建日期,公司名称,联系人手机,来源渠道,当前阶段,成交金额(元)\n" +
  [
    ["L-1", "2026-09-28", "客户1", "13812345678", "Google Ads", "赢单", "60000"],
    ["L-2", "2026-10-06", "客户2", "13812345679", "Google Ads", "新线索", ""],
    ["L-3", "2026-10-14", "客户3", "13812345680", "Google Ads", "赢单", "90000"],
    ["L-4", "2026-10-02", "客户4", "13812345681", "LinkedIn", "赢单", "120000"],
    ["L-5", "2026-10-20", "客户5", "13812345682", "LinkedIn", "输单", ""],
    ["L-6", "2026-09-30", "客户6", "13812345683", "线下活动", "赢单", "75000.5"],
    ["L-7", "2026-10-21", "客户7", "13812345684", "线下活动", "方案沟通", ""],
    ["L-8", "2026-10-25", "客户8", "13812345685", "官网自然流量", "新线索", ""],
  ]
    .map((r) => r.join(","))
    .join("\n") +
  "\n";
const crmFile = { name: "CRM线索导出_10月.csv", mimeType: "text/csv", data: b64(CRM) };

test("实测原话：按「来源渠道」分组统计赢单数与成交金额（groupBy 写成数组、as 用中文）——以前是「找不到这项内容」", async () => {
  script = (i) => {
    const n = i.toolResults.length;
    const id = upId(i, "CRM线索导出_10月.csv");
    if (n === 0) {
      assert.ok(i.tools.includes("query_table"), "会话里有表格附件时提供 query_table");
      // 实测 turn 41 的原样参数（groupBy 是数组）
      return { calls: [{ id: "call_q1", name: "query_table", args: { id, where: { 当前阶段: "赢单" }, aggregate: { groupBy: ["来源渠道"], metrics: [{ op: "count", as: "赢单数" }, { op: "sum", column: "成交金额(元)", as: "成交金额" }], sort: "-成交金额" } } }] };
    }
    if (n === 1)
      return {
        calls: [
          {
            id: "call_card",
            name: "show_card",
            args: { type: "table", title: "各渠道成交", sources: [{ stepId: "call_q1" }], data: { columns: [{ key: "ch", label: "渠道", type: "text" }, { key: "won", label: "赢单", type: "number" }, { key: "amt", label: "成交金额", type: "number" }], rows: { $ref: "call_q1#/groups", map: { ch: "/group", won: "/赢单数", amt: "/成交金额" } } } },
          },
        ],
      };
    return { text: "LinkedIn 成交最多。" };
  };
  const { done, detail } = await run("这是我们 CRM 导出的线索表。帮我把这些数据理清楚，我要看每个渠道的获客成本和成交", { files: [crmFile] });
  assert.equal(done.status, "completed", done.error);
  const r = resultOf(detail, "call_q1");
  assert.equal(r.isError, false, textOf(detail, "call_q1"));
  const out = jsonOf(detail, "call_q1");
  assert.equal(out.name, "CRM线索导出_10月.csv");
  assert.deepEqual(out.groups, [
    { group: "Google Ads", 赢单数: 2, 成交金额: 150000 },
    { group: "LinkedIn", 赢单数: 1, 成交金额: 120000 },
    { group: "线下活动", 赢单数: 1, 成交金额: 75000.5 },
  ]);
  // 列类型按数据认：成交金额是数字、创建日期是日期
  const types = Object.fromEntries(out.columns.map((c: any) => [c.name, c.type]));
  assert.equal(types["成交金额(元)"], "number");
  assert.equal(types["创建日期"], "date");
  // 如实写明：上传时的那一份，只读这一次、不会自动更新
  assert.match(out.note, /不会自动更新/);
  const card = resultOf(detail, "call_card").details;
  assert.equal(card.verification.status, "verified", JSON.stringify(card.verification));
  assert.deepEqual(card.card.data.rows[0], { ch: "Google Ads", won: 2, amt: 150000 });
  // 卡片来源写「统计附件」，不写「查询数据表」
  assert.deepEqual(card.card.sources.map((x: any) => x.label), ["统计附件"], JSON.stringify(card.card.sources));
});

test("默认键名带中文列名、按月分桶、筛选日期范围、明细翻页；列名写错时列出有哪些列", async () => {
  script = (i) => {
    const id = upId(i, "CRM线索导出_10月.csv");
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_sum", name: "query_table", args: { id, aggregate: { metrics: [{ op: "sum", column: "成交金额(元)" }, { op: "count" }] } } },
          { id: "call_month", name: "query_table", args: { id, aggregate: { groupBy: { column: "创建日期", bucket: "month" }, metrics: [{ op: "count", as: "线索数" }] } } },
          { id: "call_range", name: "query_table", args: { id, where: { 创建日期: { gte: "2026-10-20" } }, sort: "-创建日期", limit: 2 } },
          { id: "call_bad", name: "query_table", args: { id, aggregate: { groupBy: "渠道", metrics: [{ op: "count" }] } } },
          // 实测：gemini 把附件 id 抄成更长的一串
          { id: "call_bad_id", name: "query_table", args: { id: id + "e6f3b071", aggregate: { metrics: [{ op: "count" }] } } },
          // 真实模型（gemini）原样的参数：某一项里写 where、把 as 写成 as1_——以前 where 被悄悄忽略，算成全表计数
          { id: "call_inner_where", name: "query_table", args: { id, aggregate: { groupBy: "来源渠道", metrics: [{ as: "赢单数", op: "count", where: { 当前阶段: "赢单" } }, { as: "线索数", op: "count" }] } } },
          { id: "call_as1", name: "query_table", args: { id, aggregate: { groupBy: "来源渠道", metrics: [{ as1_: "总成交金额", column: "成交金额(元)", op: "sum" }, { as1_: "线索总数", op: "count" }] } } },
        ],
      };
    return { text: "好" };
  };
  const { detail } = await run("看看这张表", { files: [crmFile] });
  assert.deepEqual(jsonOf(detail, "call_sum").groups, [{ "sum_成交金额(元)": 345000.5, count: 8 }]);
  assert.deepEqual(jsonOf(detail, "call_month").groups, [
    { group: "2026-09", 线索数: 2 },
    { group: "2026-10", 线索数: 6 },
  ]);
  const range = jsonOf(detail, "call_range");
  assert.equal(range.total, 3);
  assert.deepEqual(range.rows.map((r: any) => r.线索编号), ["L-8", "L-7"]);
  assert.ok(range.nextCursor, "还有一行：给 nextCursor");
  const bad = resultOf(detail, "call_bad");
  assert.equal(bad.isError, true);
  assert.match(textOf(detail, "call_bad"), /没有列「渠道」[\s\S]*来源渠道/);
  assert.match(textOf(detail, "call_bad_id"), /本会话里没有这个附件[\s\S]*CRM线索导出_10月\.csv（up_[a-f0-9]{20}）/);
  assert.equal(resultOf(detail, "call_inner_where").isError, true);
  assert.match(textOf(detail, "call_inner_where"), /不认识「where」[\s\S]*最外层的 where/);
  assert.match(textOf(detail, "call_as1"), /不认识「as1_」/);
});

test("个人信息照旧打码：按手机号分组、读明细都拿不到原值", async () => {
  script = (i) => {
    const id = upId(i, "CRM线索导出_10月.csv");
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_rows", name: "query_table", args: { id, limit: 3 } },
          { id: "call_by_phone", name: "query_table", args: { id, aggregate: { groupBy: "联系人手机", metrics: [{ op: "count" }] } } },
        ],
      };
    return { text: "好" };
  };
  const { detail } = await run("看看", { files: [crmFile] });
  for (const id of ["call_rows", "call_by_phone"]) {
    const text = textOf(detail, id);
    assert.equal(resultOf(detail, id).isError, false, text);
    assert.doesNotMatch(text, /1381234567\d/, `${id} 不带手机号原值`);
  }
});

test("关了「读取工作空间资产」的 Agent：会话里有表格附件时也有 query_table；没有附件时没有", async () => {
  let tools: string[] = [];
  script = (i) => ((tools = i.tools), { text: "好" });
  await run("看看", { files: [crmFile] }, closed.id);
  assert.ok(tools.includes("query_table"));
  await run("你好", {}, closed.id);
  assert.ok(!tools.includes("query_table"));
});

test("说明里写清：附件要分组、筛选、汇总时用 query_table（id 填附件 id）", async () => {
  let seen = "";
  let desc: Record<string, string> = {};
  script = (i) => {
    seen = allText(i);
    desc = Object.fromEntries((model.bodies.at(-1)?.tools ?? []).map((t: any) => [t.function?.name ?? t.name, String(t.function?.description ?? t.description ?? "")]));
    return { text: "好" };
  };
  await run("看看", { files: [crmFile] });
  assert.match(seen, /query_table/, "附件清单的说明里提到 query_table");
  assert.match(desc.read_attachment ?? "", /query_table/);
  assert.match(desc.query_table ?? "", /附件/);
});

test("列名看不出是个人信息（推荐人）：按它分组、按原值筛选都拿不到原值；别的会话的附件查不到", async () => {
  const csv = "渠道,推荐人,金额\n" + Array.from({ length: 12 }, (_, i) => `${["A", "B"][i % 2]},1390000${String(1000 + (i % 3))},${100 + i}`).join("\n") + "\n";
  let otherId = "";
  script = (i) => {
    const id = upId(i, "推荐.csv");
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_by_ref", name: "query_table", args: { id, aggregate: { groupBy: "推荐人", metrics: [{ op: "count" }, { op: "max", column: "推荐人", as: "最大" }] } } },
          { id: "call_raw_where", name: "query_table", args: { id, where: { 推荐人: "13900001000" } } },
        ],
      };
    return { text: "好" };
  };
  const { detail } = await run("看看", { files: [{ name: "推荐.csv", mimeType: "text/csv", data: b64(csv) }] });
  const grouped = textOf(detail, "call_by_ref");
  assert.equal(resultOf(detail, "call_by_ref").isError, false, grouped);
  assert.doesNotMatch(grouped, /1390000100\d/, "分组的取值、max 都是打码后的");
  assert.equal(jsonOf(detail, "call_raw_where").total, 0, "库里只有打码后的值：按原值筛不出东西");
  otherId = detail.messages.flatMap((m: any) => (typeof m.data?.content === "string" ? [...m.data.content.matchAll(/up_[a-f0-9]{20}/g)].map((x: any) => x[0]) : [])).at(0) ?? "";
  assert.ok(otherId, "拿到这份附件的 id");
  // 换一个会话拿着这个 id 查：不是这个会话的附件，查不到，也看不到别的会话有哪些附件
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_other", name: "query_table", args: { id: otherId, aggregate: { metrics: [{ op: "count" }] } } }] });
  const other = await run("查一下那张表", { files: [crmFile] });
  assert.equal(resultOf(other.detail, "call_other").isError, true);
  assert.match(textOf(other.detail, "call_other"), /本会话里没有这个附件/);
  assert.doesNotMatch(textOf(other.detail, "call_other"), /推荐\.csv/, "只列这个会话自己的附件");
});

test("大表（13 万行）：能分组汇总（以前画像整表会栈溢出）；同一份附件再查直接用装好的", async () => {
  // 直接调查询函数（走一遍对话要把 2 MB 的文件 base64 塞进运行请求，和这里要测的无关）
  const { saveUpload } = await import("../server/engine/uploads.ts");
  const { queryAttachment } = await import("../server/engine/attachment-query.ts");
  const { repo } = await import("../server/db/data-source.ts");
  const { Memberships } = await import("../server/db/entities.ts");
  const me = (await repo(Memberships).findOneBy({ workspaceId: app.workspace, role: "owner" }))!.userId;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" } as never;
  const sid = (await app.request("/sessions", "POST", { agentId: agent.id })).body.id as string;
  const n = 130_000;
  const csv = "渠道,日期,金额\n" + Array.from({ length: n }, (_, i) => `${["A", "B", "C"][i % 3]},2026-10-${String((i % 28) + 1).padStart(2, "0")},${i % 100}`).join("\n") + "\n";
  const meta = await saveUpload(ctx, sid, { name: "big.csv", mimeType: "text/csv", bytes: Buffer.from(csv) });
  let built = 0;
  const masksOf = async () => (built++, undefined);
  const q = { aggregate: { groupBy: "渠道", metrics: [{ op: "count" as const, as: "行数" }, { op: "sum" as const, column: "金额", as: "金额" }] } };
  const one = (await queryAttachment(ctx, sid, meta, q, { masksOf })) as any;
  assert.deepEqual(one.groups.map((g: any) => g.行数), [43334, 43333, 43333]);
  const t0 = Date.now();
  const two = (await queryAttachment(ctx, sid, meta, { ...q, where: { 日期: { gte: "2026-10-15" } } }, { masksOf })) as any;
  assert.ok(Date.now() - t0 < 2000, `第二次查用装好的：${Date.now() - t0}ms`);
  assert.equal(two.groups.reduce((a: number, g: any) => a + g.行数, 0), Array.from({ length: n }, (_, i) => (i % 28) + 1).filter((d) => d >= 15).length);
  assert.equal(built, 2, "第二次只重查打码判断，没有重新解析");
});
