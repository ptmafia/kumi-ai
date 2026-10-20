/**
 * 交互卡片第二轮真实模型走查（deepseek，2026-10-09，/tmp/kumi-real-model-walk/r2-*）的服务端修正：
 *   1. 对象参数写成不合法的 JSON 字符串：ask_user 与所有工具都报「<参数> 是字符串且不是合法 JSON（第 N 个字符附近），请直接传对象」；
 *   2. show_card 说明：不知道单位就不设 unit，unit 里不写说明文字；
 *   3. 回复语言：每次请求模型前，上下文最后都有一句短提醒（按用户的语言），不进会话记录；
 *   4. 文本出处：read_attachment（不需要沙箱）把 CSV / TSV / XLSX / JSON 附件读成行，$ref 精确引用；read_reference 读表格文件也返回行；
 *      纯文本出处用 $calc 写原文里的数字；
 *   6. 内置技能：kpi 只放数字、预算用 $ref 引用提问的回答、关键数字不预填；
 *  10. sources 里写了 show_card 的 id（自己或别的卡片）：静默忽略，不算无效出处。
 * （5. run_skill_script 的脚本不存在时在确认之前报错：tests/engine-tools.test.ts）
 */
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { jsonStringError, prepareJsonArgs } from "../shared/tool-args.ts";
import { prepareCardArgs } from "../shared/cards/schema.ts";

await setupTestDb("cards-polish");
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
// 自动起会话名的请求不带工具：直接给个名字，不走各个测试的脚本
model.setScript("polish-model", (i) => (i.tools.length ? script(i) : { text: "会话" }));
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "polish-model", contextWindow: 16000, maxRetries: 0 }, "k");
const agent = await created("agent", "卡片打磨", { prompt: "p", providerId: provider.id, model: "polish-model", memoryEnabled: false, status: "draft" });

/** 发一条消息、等运行结束，返回会话详情与这次运行里模型收到的请求 */
async function run(input: string, extra: Record<string, unknown> = {}) {
  const from = model.bodies.length;
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input, ...extra });
  assert.equal(r.status, 201, r.text);
  const done = await app.waitRun(r.body.runId);
  const detail = await app.request(`/sessions/${s.body.id}`);
  return { done, detail: detail.body, bodies: model.bodies.slice(from), sessionId: s.body.id as string };
}
const resultOf = (detail: any, toolCallId: string) => detail.messages.find((m: any) => m.role === "toolResult" && m.data.toolCallId === toolCallId)?.data;
/** 模型收到的全部消息文本（附件清单在用户消息里） */
const allText = (i: ScriptInput) => i.messages.map((m: any) => (typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((c: any) => c?.text ?? "").join("\n") : "")).join("\n");
const toolText = (bodies: any[], toolCallId: string) => JSON.stringify(bodies.at(-1).messages.find((m: any) => m.role === "tool" && m.tool_call_id === toolCallId)?.content ?? null);

// ---------------------------------------------------------------- 1

test("1. 通用：对象 / 数组参数写成不合法的 JSON 字符串时写清是哪个参数、第几个字符附近；合法的解析回来", () => {
  const schema = { type: "object", properties: { input: { type: "object" }, tags: { type: "array" }, note: { type: "string" }, any: {} } };
  assert.deepEqual(prepareJsonArgs(schema, { input: '{"a":1}', tags: '["x"]', note: '{"不":"动"}' }), { input: { a: 1 }, tags: ["x"], note: '{"不":"动"}' });
  assert.throws(() => prepareJsonArgs(schema, { input: '{"a": 1,' }), /^Error: input 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传对象$/);
  assert.throws(() => prepareJsonArgs(schema, { tags: "[1, 2" }), /tags 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传数组/);
  assert.throws(() => prepareJsonArgs(schema, '{"input": '), /参数是字符串且不是合法 JSON/);
  assert.deepEqual(prepareJsonArgs(schema, '{"input": {"a": 2}}'), { input: { a: 2 } });
  // TypeBox 的 Record / Optional 也认得
  assert.match(jsonStringError("data", "{x", "object", new Error("Unexpected token x in JSON at position 1")).message, /第 2 个字符附近/);
  // show_card 的 sources / actions 同一种说法
  assert.throws(() => prepareCardArgs({ type: "kpi", title: "x", data: {}, sources: '[{"stepId": ' }), /sources 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传数组/);
});

test("1. ask_user 的 form 写成不合法的 JSON 字符串：与 show_card 同一种提示；合法的照旧解析", async () => {
  const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
  const prep = askUserTool().prepareArguments!;
  assert.throws(() => prep({ title: "预算？", form: '{"type": "object", "properties": {' }), /form 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传对象/);
  assert.deepEqual((prep({ title: "预算？", form: '{"type":"object","properties":{}}' }) as any).form, { type: "object", properties: {} });
  assert.deepEqual((prep({ question: { title: "q", form: { type: "object", properties: {} } } }) as any).title, "q");
});

test("1. 所有编译出来的工具都有参数容错（没有自己 prepareArguments 的套上通用的）", async () => {
  const { withJsonArgs } = await import("../server/engine/tools.ts");
  const { Type } = await import("typebox");
  const own = (raw: unknown) => raw;
  const [mcpLike, builtin, withOwn] = withJsonArgs([
    { name: "mcp_x", parameters: Type.Unsafe({ type: "object", properties: { input: { type: "object" } } }) },
    { name: "test_integration", parameters: Type.Object({ input: Type.Optional(Type.Record(Type.String(), Type.Unknown())) }) },
    { name: "show_card", parameters: Type.Object({}), prepareArguments: own },
  ] as any[]);
  assert.throws(() => mcpLike.prepareArguments!({ input: "{oops" }), /input 是字符串且不是合法 JSON/);
  assert.deepEqual(builtin.prepareArguments!({ input: '{"q": 1}' }), { input: { q: 1 } });
  assert.equal(withOwn.prepareArguments, own);
});

// 只少了结尾括号的 form 现在会被保守修复后直接问出去（tests/ask-user-form-robust.test.ts）；这里用修不好的（截断在字符串中间）
test("1. 端到端：模型给 ask_user 传了修不好的 form 字符串，工具结果是这句提示（不是「must be object」）", async () => {
  script = (i) =>
    i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_bad_form", name: "ask_user", args: { title: "预算多少？", form: '{"type": "object", "properties": {"budget": {"type": "number", "title": "预' } }] };
  const { bodies } = await run("帮我做个活动 brief");
  const text = toolText(bodies, "call_bad_form");
  assert.match(text, /form 是字符串且不是合法 JSON（第 \d+ 个字符附近），请直接传对象/);
  assert.doesNotMatch(text, /must be object/);
});

// ---------------------------------------------------------------- 2

test("2. show_card 说明：不知道单位就不设 unit，unit 里不写说明文字", async () => {
  const { showCardTool } = await import("../server/engine/cards/show-card.ts");
  const d = showCardTool().description;
  assert.match(d, /不知道单位（例如数据里没写币种）就不设 unit/);
  assert.match(d, /unit 里也不要写说明文字（如「（币种未标注）」）/);
});

// ---------------------------------------------------------------- 3

test("3. 回复语言：每次请求模型时上下文最后都有同一句语言无关的提醒（含工具结果之后的那次），不进会话记录", async () => {
  const { LANGUAGE_REMINDER } = await import("../server/engine/language-reminder.ts");
  // 一次工具调用 + 一次回复 = 两次请求
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_lang_card", name: "show_card", args: { type: "checklist", title: "x", data: { items: [{ id: "a", text: "a" }] } } }] });
  for (const input of ["帮我看看上周的数据", "Show me last week's numbers", "先週のデータを見せて", "¿Cuánto gasté ayer en Meta?", "Shopify 매출 알려줘"]) {
    const { bodies: all, detail } = await run(input);
    // 只看 Agent 运行的请求（带工具定义）；自动起会话名的请求不算
    const bodies = all.filter((b) => b.tools?.length);
    assert.equal(bodies.length, 2);
    for (const b of bodies) {
      const last = b.messages.at(-1);
      assert.match(JSON.stringify(last.content), new RegExp(LANGUAGE_REMINDER.replace(/[()（）.]/g, "\\$&")), `${input}：${JSON.stringify(last)}`);
      // 提醒只有最后一条消息里有一句
      assert.equal(JSON.stringify(b.messages).split(LANGUAGE_REMINDER).length - 1, 1);
    }
    assert.doesNotMatch(JSON.stringify(detail.messages), /提醒：|Reminder:|リマインダー/);
  }
});

// ---------------------------------------------------------------- 4

const CSV = "渠道,花费,转化\nMeta,52000,96\nGoogle,61000,131\nLINE,18000,22\nTikTok,24000,41\n";
const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");

/** 最小的 XLSX：一个工作表，表头是共享字符串，数字是数值格 */
function xlsx(rows: (string | number)[][], sheetName = "投放"): Uint8Array {
  const strings: string[] = [];
  const si = (s: string) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
  const col = (i: number) => String.fromCharCode(65 + i);
  const sheet = rows
    .map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`)).join("")}</row>`)
    .join("");
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "xl/workbook.xml": strToU8(`<workbook xmlns:r="r"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/><sheet name="说明" sheetId="2" r:id="rId2"/></sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`),
    "xl/sharedStrings.xml": strToU8(`<sst>${strings.map((s) => `<si><t>${s}</t></si>`).join("")}</sst>`),
    "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    "xl/worksheets/sheet2.xml": strToU8(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>备注</t></is></c></row></sheetData></worksheet>`),
  });
}

test("4. 表格解析：CSV（引号、BOM）、TSV、XLSX（共享字符串、多工作表）、JSON；超过行数上限时截断并写明怎么继续读", async () => {
  const { readTable } = await import("../server/engine/tabular.ts");
  const csv = readTable({ name: "a.csv", mimeType: "text/csv", bytes: Buffer.from('﻿渠道,花费,备注\nMeta,52000,"含,逗号 ""引号"""\n') });
  // 数值列附全表统计（稳定性审查 I2，tests/table-stats.test.ts）
  const { statsNote, ...csvRest } = csv as any;
  assert.match(statsNote, /全表 1 行/);
  assert.deepEqual(csvRest, { type: "table", columns: ["渠道", "花费", "备注"], columnStats: { 花费: { count: 1, sum: 52000, avg: 52000, min: 52000, max: 52000 } }, rows: [{ 渠道: "Meta", 花费: 52000, 备注: '含,逗号 "引号"' }], totalRows: 1, offset: 0, truncated: false });
  const tsv = readTable({ name: "a.tsv", mimeType: "text/tab-separated-values", bytes: Buffer.from("a\tb\n1\t2,5\n") });
  // 「2,5」只能是「,」作小数的 2.5：整列按「,」作小数读（审计 2026-10-17 第 2 项）
  assert.deepEqual((tsv as any).rows, [{ a: 1, b: 2.5 }]);
  const x = readTable({ name: "a.xlsx", mimeType: "application/octet-stream", bytes: xlsx([["渠道", "花费"], ["Meta", 52000], ["Google", 61000.5]]) }) as any;
  assert.deepEqual([x.columns, x.rows, x.sheet, x.sheets], [["渠道", "花费"], [{ 渠道: "Meta", 花费: 52000 }, { 渠道: "Google", 花费: 61000.5 }], "投放", ["投放", "说明"]]);
  assert.match(x.note, /其他工作表用 sheet 参数读/);
  assert.deepEqual((readTable({ name: "a.xlsx", mimeType: "", bytes: xlsx([["a"]]) }, { sheet: "说明" }) as any).columns, ["备注"]);
  assert.throws(() => readTable({ name: "a.xlsx", mimeType: "", bytes: xlsx([["a"]]) }, { sheet: "没有" }), /没有名为「没有」的工作表/);
  const json = readTable({ name: "a.json", mimeType: "application/json", bytes: Buffer.from(JSON.stringify({ data: [{ d: "10-01", v: 1 }, { d: "10-02", v: 2, x: true }] })) }) as any;
  assert.deepEqual([json.columns, json.rows[1]], [["d", "v", "x"], { d: "10-02", v: 2, x: true }]);
  assert.deepEqual(readTable({ name: "a.json", mimeType: "", bytes: Buffer.from('{"total": 5}') }), { type: "json", value: { total: 5 }, truncated: false });
  const big = "n,v\n" + Array.from({ length: 600 }, (_, i) => `r${i},${i}`).join("\n");
  const page = readTable({ name: "big.csv", mimeType: "text/csv", bytes: Buffer.from(big) }) as any;
  assert.deepEqual([page.rows.length, page.totalRows, page.truncated], [200, 600, true]);
  assert.match(page.note, /只返回了第 1–200 行（共 600 行），用 offset=200 继续读/);
  const next = readTable({ name: "big.csv", mimeType: "text/csv", bytes: Buffer.from(big) }, { offset: 550, limit: 500 }) as any;
  assert.deepEqual([next.rows[0], next.rows.length, next.offset], [{ n: "r550", v: 550 }, 50, 550]);
  // 一页超过 64 KB 时按字节再收紧
  const wide = "t\n" + Array.from({ length: 300 }, () => "x".repeat(400)).join("\n");
  const w = readTable({ name: "w.csv", mimeType: "text/csv", bytes: Buffer.from(wide) }, { limit: 300 }) as any;
  assert.ok(w.rows.length < 300 && JSON.stringify(w.rows).length <= 64 * 1024, String(w.rows.length));
  assert.equal(w.truncated, true);
});

test("4a. 没有沙箱时上传 CSV 附件：read_attachment 读成行，KPI（$ref + $calc）与表格（整行 $ref）核对通过；卡片 sources 里写了卡片 id 被忽略（10）", async () => {
  let rid = "";
  script = (i) => {
    const up = /<file id="(up_[a-f0-9]{20})" name="channels\.csv"/.exec(allText(i))?.[1];
    const n = i.toolResults.length;
    if (n === 0) {
      assert.ok(i.tools.includes("read_attachment"), "有附件时提供 read_attachment");
      assert.ok(!i.tools.includes("bash"), "这个 Agent 没有沙箱");
      return { calls: [{ id: "call_read_att", name: "read_attachment", args: { id: up } }] };
    }
    if (n === 1) {
      rid = "call_read_att";
      const R = (p: string) => ({ $ref: `${rid}#${p}` });
      return {
        calls: [
          {
            id: "call_att_kpi",
            name: "show_card",
            args: {
              type: "kpi",
              title: "上周投放总览",
              sources: [{ stepId: rid }],
              data: {
                items: [
                  { label: "Meta 花费", value: R("/rows/0/花费") },
                  { label: "总花费", value: { $calc: { op: "sum", args: [R("/rows/0/花费"), R("/rows/1/花费"), R("/rows/2/花费"), R("/rows/3/花费")] } } },
                  { label: "整体 CPA", value: { $calc: { op: "ratio", args: [{ $calc: { op: "sum", args: [R("/rows/0/花费"), R("/rows/1/花费"), R("/rows/2/花费"), R("/rows/3/花费")] } }, { $calc: { op: "sum", args: [R("/rows/0/转化"), R("/rows/1/转化"), R("/rows/2/转化"), R("/rows/3/转化")] } }] } } },
                ],
              },
            },
          },
        ],
      };
    }
    if (n === 2)
      return {
        calls: [
          {
            id: "call_att_table",
            name: "show_card",
            args: {
              type: "table",
              title: "渠道明细",
              // 顺手写了自己的 id 和上一张卡片的 id：忽略，不算无效出处
              sources: [{ stepId: rid }, { stepId: "call_att_table" }, { stepId: "call_att_kpi" }],
              data: { columns: [{ key: "ch", label: "渠道", type: "text" }, { key: "spend", label: "花费", type: "number" }, { key: "cv", label: "转化", type: "number" }], rows: { $ref: `${rid}#/rows`, map: { ch: "/渠道", spend: "/花费", cv: "/转化" } } },
            },
          },
        ],
      };
    return { text: "上周总花费 15.5 万。" };
  };
  const { done, detail } = await run("用这份数据做个总览", { files: [{ name: "channels.csv", mimeType: "text/csv", data: b64(CSV) }] });
  assert.equal(done.status, "completed", done.error);
  const read = resultOf(detail, "call_read_att");
  assert.equal(read.isError, false, JSON.stringify(read.content));
  const kpi = resultOf(detail, "call_att_kpi").details;
  assert.equal(kpi.verification.status, "verified", JSON.stringify(kpi.verification));
  assert.deepEqual(kpi.card.data.items.map((x: any) => Math.round(x.value * 100) / 100), [52000, 155000, 534.48]);
  const table = resultOf(detail, "call_att_table").details;
  assert.equal(table.verification.status, "verified", JSON.stringify(table.verification));
  assert.deepEqual(table.verification.invalidSources, []);
  assert.deepEqual(table.card.data.rows[1], { ch: "Google", spend: 61000, cv: 131 });
  assert.deepEqual(table.card.sources.map((s: any) => s.stepId), ["call_read_att"]);
});

test("4a. read_attachment：XLSX 附件也能读；不是表格的附件、不存在的附件给出清楚的错误；没有附件的会话不提供这个工具", async () => {
  script = (i) => {
    const up = (name: string) => new RegExp(`<file id="(up_[a-f0-9]{20})" name="${name.replace(".", "\\.")}"`).exec(allText(i))?.[1];
    if (!i.toolResults.length)
      return {
        calls: [
          { id: "call_x1", name: "read_attachment", args: { id: up("plan.xlsx") } },
          { id: "call_x2", name: "read_attachment", args: { id: "notes.txt" } },
          { id: "call_x3", name: "read_attachment", args: { id: "up_00000000000000000000" } },
        ],
      };
    return { text: "好" };
  };
  const { detail } = await run("看看这两个文件", {
    files: [
      { name: "plan.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", data: b64(xlsx([["渠道", "预算"], ["Meta", 30000]])) },
      { name: "notes.txt", mimeType: "text/plain", data: b64("随便写写") },
    ],
  });
  const x1 = JSON.parse(resultOf(detail, "call_x1").content.at(-1).text);
  assert.deepEqual([x1.name, x1.columns, x1.rows], ["plan.xlsx", ["渠道", "预算"], [{ 渠道: "Meta", 预算: 30000 }]]);
  assert.match(resultOf(detail, "call_x2").content.at(-1).text, /只解析 CSV \/ TSV \/ XLSX \/ JSON 附件；「notes\.txt」/);
  assert.match(resultOf(detail, "call_x3").content.at(-1).text, /本会话里没有这个附件[\s\S]*plan\.xlsx（up_/);
  // 没有附件的会话
  let tools: string[] = [];
  script = (i) => ((tools = i.tools), { text: "好" });
  await run("你好");
  assert.ok(!tools.includes("read_attachment"));
});

async function fileAsset(name: string, mimeType: string, bytes: Buffer) {
  const me = (await app.request("/bootstrap")).body.user.id as string;
  const ctx = { workspaceId: app.workspace, userId: me, role: "owner" as const };
  const { createAsset } = await import("../server/assets/repo");
  const { storeAssetBytes } = await import("../server/engine/assets");
  const sha = await storeAssetBytes(ctx, bytes);
  return (await createAsset(ctx, "file", name, { fileName: name, mimeType, size: bytes.length, sha }, { parentId: null })).id;
}

test("4b. @ 一个 CSV 资产：read_reference 返回结构化的行，$ref 引用核对通过", async () => {
  const fileId = await fileAsset("ref-channels.csv", "text/csv", Buffer.from(CSV));
  script = (i) => {
    if (!i.toolResults.length) return { calls: [{ id: "call_ref_csv", name: "read_reference", args: { id: fileId } }] };
    if (i.toolResults.length === 1)
      return {
        calls: [
          {
            id: "call_ref_kpi",
            name: "show_card",
            args: { type: "kpi", title: "Google", data: { items: [{ label: "花费", value: { $ref: "call_ref_csv#/rows/1/花费" } }, { label: "CPA", value: { $calc: { op: "ratio", args: [{ $ref: "call_ref_csv#/rows/1/花费" }, { $ref: "call_ref_csv#/rows/1/转化" }] } } }] } },
          },
        ],
      };
    return { text: "好" };
  };
  const { detail } = await run("看看 Google", { references: [fileId] });
  const read = JSON.parse(resultOf(detail, "call_ref_csv").content.at(-1).text);
  assert.deepEqual([read.type, read.columns, read.totalRows, read.rows[0]], ["table", ["渠道", "花费", "转化"], 4, { 渠道: "Meta", 花费: 52000, 转化: 96 }]);
  const kpi = resultOf(detail, "call_ref_kpi").details;
  assert.equal(kpi.verification.status, "verified", JSON.stringify(kpi.verification));
  assert.deepEqual(kpi.card.data.items.map((x: any) => Math.round(x.value * 100) / 100), [61000, 465.65]);
});

test("4c. 纯文本出处：$calc 里写原文出现过的数字核对通过，原文里没有的数字降级；说明与技能都写清这种写法", async () => {
  const noteId = await fileAsset("周报.md", "text/markdown", Buffer.from("上周 Meta 花费 52,000 元，Google 花费 61,000 元，LINE 18000 元。"));
  const card = (id: string, args: unknown[]) => ({ id, name: "show_card", args: { type: "kpi", title: "总花费", sources: [{ stepId: "call_read_note" }], data: { items: [{ label: "总花费", value: { $calc: { op: "sum", args } } }] } } });
  script = (i) => {
    const n = i.toolResults.length;
    if (n === 0) return { calls: [{ id: "call_read_note", name: "read_reference", args: { id: noteId } }] };
    if (n === 1) return { calls: [card("call_text_ok", [52000, 61000, 18000])] };
    if (n === 2) return { calls: [card("call_text_bad", [52000, 61000, 99999])] };
    return { text: "好" };
  };
  const { detail } = await run("汇总一下", { references: [noteId] });
  const ok = resultOf(detail, "call_text_ok").details;
  assert.equal(ok.verification.status, "verified", JSON.stringify(ok.verification));
  assert.equal(ok.card.data.items[0].value, 131000);
  assert.equal(resultOf(detail, "call_text_bad").details.verification.status, "degraded");
  const { showCardTool } = await import("../server/engine/cards/show-card.ts");
  assert.match(showCardTool().description, /纯文本结果没法用 \$ref 指进去：把原文里的数字直接写进 \$calc 的参数，例如[^\n]*sum[^\n]*52000, 61000/);
  assert.match(showCardTool().description, /附件先用 read_attachment 读成行/);
  const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
  const skill = (name: string) => Object.values(BUILTIN_SKILL_FILES[name]).join("\n");
  assert.match(skill("kumi-cards"), /纯文本没法用 `\$ref` 指进去/);
  assert.match(skill("kumi-cards"), /read_attachment/);
});

// ---------------------------------------------------------------- 7

test("7. 运行中的会话带等你处理的数（确认 + 提问，含子 Agent 的）：侧栏「等你处理 N」与运行状态条同一个口径", async () => {
  const form = { type: "object", properties: { budget: { type: "number", title: "总预算" } } };
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_wait_q", name: "ask_user", args: { title: "预算多少？", form } }] });
  const s = await app.request("/sessions", "POST", { agentId: agent.id });
  const r = await app.request(`/sessions/${s.body.id}/runs`, "POST", { input: "做个 brief" });
  const waiting = await app.waitRun(r.body.runId, (x: any) => x.status === "awaiting_approval");
  const act = waiting.actions.find((a: any) => a.kind === "question");
  const active = (await app.request("/sessions/active")).body.active.find((x: any) => x.id === s.body.id);
  assert.equal(active.activeRunStatus, "awaiting_approval");
  assert.equal(active.pendingCount, 1);
  assert.equal((await app.request(`/actions/${act.id}/answer`, "POST", { skipped: true })).status, 200);
  assert.equal((await app.waitRun(r.body.runId)).status, "completed");
  assert.equal((await app.request("/sessions/active")).body.active.find((x: any) => x.id === s.body.id), undefined);
});

// ---------------------------------------------------------------- 6

test("6. 内置技能：kpi 只放数字（目标、周期写副标题或清单）；预算 $ref 引用提问的回答；关键数字不预填；其他技能没有与卡片规则冲突的写法", async () => {
  const { BUILTIN_SKILL_FILES } = await import("../server/engine/builtin-skills.generated.ts");
  const text = (name: string) => Object.values(BUILTIN_SKILL_FILES[name]).join("\n");
  const brief = text("campaign-brief");
  assert.match(brief, /顶部 `kpi` 卡片只放数字/);
  assert.match(brief, /目标、周期、渠道不是数字，不要放进 kpi[^\n]*subtitle[^\n]*checklist/);
  assert.match(brief, /#\/values\/budget/);
  assert.match(brief, /预算、目标值[^\n]*不要给默认值\*\*，留空让用户自己填/);
  assert.doesNotMatch(brief, /顶部 `kpi` 卡片\*\*：目标、总预算、周期/);
  const cards = text("kumi-cards");
  assert.match(cards, /关键数字不要猜着预填/);
  assert.doesNotMatch(cards, /"budget": \{[^}]*"default"/);
  assert.match(text("marketing-dashboard"), /CPM[^\n]*\$calc` 没有乘法/);
  assert.match(text("channel-preview"), /改后值是提议的新值，没有工具出处/);
  const { askUserTool } = await import("../server/engine/cards/ask-user.ts");
  assert.match(askUserTool().description, /预算、目标值这类关键数字不预填/);
});

// 真实复测 r15 p6-upload：中文问一份韩语客户表，整段答成韩语——附件内容随消息内联、韩文比中文多。
// 消息后面拼了附件块时，每次请求末尾的回复语言提醒附上用户自己打的那几句；没带附件的消息提醒原样
test("r15-4：带附件的消息——回复语言提醒附上用户原话（不含附件内容）；不带附件的照旧", async () => {
  const { LANGUAGE_REMINDER } = await import("../server/engine/language-reminder.ts");
  script = (i) => (i.toolResults.length ? { text: "好" } : { calls: [{ id: "call_r15_card", name: "show_card", args: { type: "checklist", title: "x", data: { items: [{ id: "a", text: "a" }] } } }] });
  const ask = "这个表里的购买金额合计是多少？金额最大的是哪一条？";
  const csv = "고객명,구매금액(원),구매일\n김민준,125000,2026-10-01\n박지후,342000,2026-10-03\n";
  const withFile = (await run(ask, { files: [{ name: "고객목록.csv", mimeType: "text/csv", data: b64(csv) }] })).bodies.filter((b) => b.tools?.length);
  assert.ok(withFile.length >= 1);
  for (const b of withFile) {
    const tail = JSON.stringify(b.messages.at(-1).content);
    assert.ok(tail.includes(LANGUAGE_REMINDER.slice(0, 40)), tail.slice(-400));
    assert.ok(tail.includes(`«${ask}»`), `提醒附上用户原话：${tail.slice(-400)}`);
  }
  const plain = (await run(ask)).bodies.filter((b) => b.tools?.length);
  for (const b of plain) assert.doesNotMatch(JSON.stringify(b.messages.at(-1).content), /The user's own latest message/);
});
