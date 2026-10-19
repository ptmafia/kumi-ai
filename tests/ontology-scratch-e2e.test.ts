// 没有模板的场景，由构建助手从零搭建本体（计划 M2-11）：脚本化模型端到端，三库都跑。
// 场景：达人营销（没有模板、没有数据包）。
// 1. 上传「达人名单.csv」→ propose_type_from_data 长出「达人」（联系人微信标个人信息）→ changes 原样交给 save_ontology（确认）
//    → 所有者在「待处理」里同意保存个人信息、通过、发布（这里用接口代替界面）；
// 2. 上传「合作记录.xlsx」→ 发布后的「达人」用原来的文件导入（不用重新上传）→ 长出「合作」并按覆盖率识别和「达人」的关系 → 保存 → 发布；
// 3. 导入合作记录 → 用 preview_metric 给「单次互动成本 = 费用 ÷ 互动」算出带数字的选项 → 选择题 → 保存指标 → 基准问题 → 检查 → 发布；
// 4. 绑定的 Agent 回答「上个月各平台达人的单次互动成本」，卡片带来源；
// 5. 没有数据包的平台：假「小红书」，在同一个对话里用 integration-creator 建非标准读动作 list_notes → 从样本长出类型（map、分页建议）
//    → 保存、发布 → 实时查询（按游标翻页）；
// 6. apply_platform_pack 的 changes 原样交给 save_ontology 能用（带 id、group 不被拒）。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
process.env.INTEGRATION_TIMEOUT_MS = "5000";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { strToU8, zipSync } from "fflate";
import { setupTestDb, teardownTestDb, stopInflightRuns } from "./helpers/db.ts";
import { startApp, startScriptedModel, type ScriptInput } from "./helpers/scripted-model.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ontology-scratch-e2e");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const model = await startScriptedModel();
const app = await startApp();
const fake = await startFakePlatforms();

// ---- 假「小红书」：GET /xhs/notes?cursor=&page_size=，每页 2 条，游标翻页 ----
const XHS_TOKEN = "xhs-token-1";
const NOTES = Array.from({ length: 5 }, (_, i) => ({
  note_id: `n${i + 1}`,
  title: ["秋季穿搭", "中秋礼盒开箱", "护肤心得", "露营装备", "通勤包"][i],
  author: { nickname: ["小美", "桃子", "小美", "大熊", "柚子"][i] },
  stats: { liked_count: [120, 80, 300, 45, 66][i], collected_count: [30, 12, 90, 5, 9][i] },
  published_at: `2026-09-${String(3 + i * 4).padStart(2, "0")}T10:00:00Z`,
}));
const xhsCalls: { cursor?: string }[] = [];
const xhs = createServer((req, res) => {
  const u = new URL(req.url!, "http://x");
  if (req.headers.authorization !== `Bearer ${XHS_TOKEN}`) {
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ code: 401 }));
  }
  const start = Number(u.searchParams.get("cursor") || 0);
  const size = Math.min(Number(u.searchParams.get("page_size") || 2), 2);
  xhsCalls.push({ cursor: u.searchParams.get("cursor") ?? undefined });
  const notes = NOTES.slice(start, start + size);
  const more = start + size < NOTES.length;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: 0, data: { notes, cursor: more ? String(start + size) : "", has_more: more } }));
});
await new Promise<void>((r) => xhs.listen(0, "127.0.0.1", () => r()));
const xhsBase = `http://127.0.0.1:${(xhs.address() as any).port}/xhs`;

after(async () => {
  await stopInflightRuns();
  await app.close();
  await model.close();
  await fake.close();
  await new Promise((r) => xhs.close(r));
  await teardownTestDb();
});

const { repo } = await import("../server/db/data-source.ts");
const { Memberships } = await import("../server/db/entities.ts");
const { getOntology, patchOntology } = await import("../server/ontology/defs.ts");
const { setCredential } = await import("../server/integrations/credentials.ts");
const { growType } = await import("../shared/ontology/build/grow-type.ts");

const ws = app.workspace;
const ownerRow = await repo(Memberships).findOneBy({ workspaceId: ws, role: "owner" });
const owner = { workspaceId: ws, userId: ownerRow!.userId, role: "owner" as const };
// 第 1 步定下的报表时区与币种（本体设置）
await getOntology(owner, "core");
await patchOntology(owner, "core", { settings: { timezone: "Asia/Shanghai", currency: "CNY" } as never });

const created = async (kind: string, name: string, data: unknown, secret?: string) => {
  const r = await app.request("/resources", "POST", { kind, name, data, ...(secret ? { secret } : {}) });
  assert.equal(r.status, 201, r.text);
  return r.body;
};
const provider = await created("provider", "Scripted", { protocol: "openai", baseUrl: model.base, model: "scratch-model", contextWindow: 64000, maxRetries: 0 }, "k");
// 本体搭建在 Kumi 的搭建模式里（S2-2）：Kumi 用这个模型连接，会话带 build 进入本体搭建
assert.equal((await app.request("/settings/assistant", "PUT", { providerId: provider.id })).status, 200);
const agentId = await (await import("../server/engine/kumi.ts")).kumiAgentId({ workspaceId: app.workspace });

// ---- 脚本：每次运行一串步骤，第 n 步看前面的工具结果 ----
type Step = (r: Record<string, any>, i: ScriptInput) => any;
let steps: Step[] = [];
let seen: Record<string, any> = {};
const jsonOf = (content: string) => {
  try {
    return JSON.parse(content.replace(/^\s*\[step:[^\]]+\]\s*/, "").replace(/^[^{]*/, ""));
  } catch {
    return { raw: content };
  }
};
model.setScript("scratch-model", (i) => {
  const r: Record<string, any> = {};
  for (const x of i.toolResults) r[x.id] = jsonOf(x.content);
  Object.assign(seen, r);
  seen.tools = i.tools;
  const step = steps[i.toolResults.length] ?? (() => ({ text: "好的。" }));
  return step(r, i);
});
const toolOf: Record<string, string> = {};
const call = (id: string, name: string, args: unknown) => {
  toolOf[id] = name;
  return { calls: [{ id, name, args }] };
};

async function upload(sessionId: string, name: string, type: string, body: string | Uint8Array): Promise<string> {
  const up = await fetch(app.base + `/api/sessions/${sessionId}/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { cookie: app.cookie, "x-workspace-id": ws, "content-type": type, origin: app.base },
    body: typeof body === "string" ? body : Buffer.from(body),
  });
  assert.equal(up.status, 201, await up.clone().text());
  return (await up.json()).id;
}
async function send(sessionId: string, input: string, attachments: string[] = []) {
  const r = await app.request(`/sessions/${sessionId}/runs`, "POST", { input, attachments });
  assert.equal(r.status, 201, r.text);
  return r.body.runId as string;
}
const pausedOrDone = (x: any) => x.status === "awaiting_approval" || !["running"].includes(x.status);
/** 一直放行确认卡、按推荐回答提问卡，直到运行结束；返回确认过的工具名 */
async function drive(runId: string, answers: Record<string, Record<string, unknown>> = {}): Promise<{ run: any; approved: string[] }> {
  const approved: string[] = [];
  for (let k = 0; k < 20; k++) {
    const run = await app.waitRun(runId, pausedOrDone);
    if (run.status !== "awaiting_approval") return { run, approved };
    for (const a of run.actions ?? []) {
      if (a.status !== "awaiting_approval" && a.status !== "awaiting_input") continue;
      if (a.kind === "question") {
        const r = await app.request(`/actions/${a.id}/answer`, "POST", { values: answers[a.toolCallId] ?? answers.default ?? {} });
        assert.equal(r.status, 200, r.text);
      } else {
        const r = await app.request(`/actions/${a.id}/decision`, "POST", { approved: true });
        assert.equal(r.status, 200, r.text);
        approved.push(toolOf[a.toolCallId]);
      }
    }
  }
  throw new Error("运行没结束");
}
/** 人要做的：所有者同意个人信息、在「待处理」里全部通过、发布（界面上的「全部通过」「检查并发布」） */
async function ownerPublish(consentTypes: string[] = []) {
  for (const type of consentTypes) {
    const c = await app.request("/ontology/consents", "POST", { ontology: "core", type });
    assert.equal(c.status, 201, c.text);
  }
  const list = (await app.request("/ontology/core/changes")).body;
  const ids = list.groups.flatMap((g: any) => g.items).filter((x: any) => x.mustReview && x.review?.verdict !== "approve").map((x: any) => x.id);
  if (ids.length) assert.equal((await app.request("/ontology/core/changes/decide", "POST", { ids, verdict: "approve" })).status, 200);
  const cur = (await app.request("/ontology/core")).body;
  const p = await app.request("/ontology/core/publish", "POST", { expectedDraftHash: cur.data.draftHash });
  assert.equal(p.status, 200, p.text);
  return p.body;
}

// ---- 数据：上个月（按报表时区）的合作记录 ----
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
const lastMonth = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 1, 1));
const twoAgo = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 2, 10));
const day = (n: number) => new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth(), n));
const serial = (d: Date) => (d.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;

const KOLS = "昵称,平台,粉丝数,报价,联系人微信\n小美,小红书,120000,8000,wx_mei01\n阿强,抖音,350000,15000,wx_qiang\n桃子,小红书,56000,3000,wx_taozi\n大熊,B站,89000,6000,wx_bear\n柚子,小红书,23000,1500,wx_youzi\n橙子,抖音,410000,18000,wx_orange\n";
const COLLAB_ROWS: (string | number)[][] = [
  ["达人", "活动", "发布日期", "曝光", "互动", "费用"],
  ["小美", "秋季上新", serial(day(3)), 52000, 2600, 8000],
  ["阿强", "秋季上新", serial(day(5)), 180000, 5400, 15000],
  ["桃子", "秋季上新", serial(day(8)), 21000, 1300, 3000],
  ["小美", "中秋礼盒", serial(day(15)), 61000, 3050, 8000],
  ["大熊", "中秋礼盒", serial(day(18)), 40000, 1600, 6000],
  ["路人甲", "中秋礼盒", serial(day(20)), 9000, 200, 500],
  ["橙子", "夏季清凉", serial(twoAgo), 300000, 9000, 18000],
];
function xlsx(rows: (string | number)[][]) {
  const col = (i: number) => String.fromCharCode(65 + i);
  // 日期列的格子设日期格式（和 Excel 存日期一样：序号 + numFmtId 14）；读表按格式认日期，不看列名（WP11）
  const dateCol = rows[0].indexOf("发布日期");
  const cells = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"${ci === dateCol ? ' s="1"' : ""}><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join("")}</row>`).join("");
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
    "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    "xl/workbook.xml": strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="合作记录" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    "xl/styles.xml": strToU8('<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`),
  });
}

const scopeQuestion = {
  title: "先定范围",
  form: {
    type: "object",
    "x-kumi-accept-recommended": true,
    "x-kumi-step": 1,
    properties: {
      business: {
        type: "string",
        title: "这套本体主要回答什么？",
        default: "kol",
        oneOf: [
          { const: "kol", title: "达人合作的投入产出", description: "达人、合作、费用、互动", "x-kumi-recommended": true },
          { const: "content", title: "笔记内容表现", description: "点赞、收藏" },
        ],
      },
      data: {
        type: "string",
        title: "数据在哪？",
        default: "files",
        oneOf: [
          { const: "files", title: "我们自己的表格（达人名单、合作记录）", description: "上传 CSV / Excel", "x-kumi-recommended": true },
          { const: "platform", title: "小红书 / 抖音后台", description: "没有现成的数据包：在对话里接" },
        ],
      },
    },
    required: ["business", "data"],
  },
};

const LAST = { from: ymd(lastMonth), to: ymd(new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth() + 1, 0))) };
const MEASURES = [
  { name: "collab_cost", on: "collaboration", agg: "sum", property: "cost", time: "publish_date", title: "合作费用" },
  { name: "collab_engagements", on: "collaboration", agg: "sum", property: "engagements", time: "publish_date", title: "互动数" },
];
const CPE = {
  name: "cost_per_engagement",
  title: "单次互动成本",
  synonyms: ["CPE", "互动成本"],
  description: "单次互动成本 = 合作费用 ÷ 互动数，回答「花在达人身上的钱，平均换来一次互动要多少钱」。数据来自上传的合作记录，按发布日期算期间。",
  type: "ratio",
  numerator: "collab_cost",
  denominator: "collab_engagements",
  dimensions: ["influencer.platform", "influencer", "date"],
  grains: ["day", "week", "month"],
  timezone: "Asia/Shanghai",
  currency: "CNY",
  perspective: "ours",
  format: "currency",
};
let sessionId = "";

test("达人营销（没有模板）：两份表格长出「达人」「合作」与关系 → 导入 → 指标与基准问题 → 发布 → Agent 回答上个月各平台的单次互动成本", async () => {
  sessionId = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  const kols = await upload(sessionId, "达人名单.csv", "text/csv", KOLS);

  // ── 第 1 段：定范围 → 达人名单长出「达人」→ 保存 ──
  steps = [
    () => call("c_get0", "get_ontology", {}),
    () => call("c_prog1", "update_build_progress", { step: 1, decisions: [{ id: "business", title: "这套本体主要回答什么", recommended: "达人合作的投入产出" }, { id: "data", title: "数据在哪", recommended: "我们自己的表格" }] }),
    () => call("c_scope", "ask_user", scopeQuestion),
    () => call("c_files", "list_import_files", {}),
    (r) => call("c_grow1", "propose_type_from_data", { file: r.c_files.attachments[0].id, name: "influencer", title: "达人", columns: [{ column: "粉丝数", description: "达人现在有多少粉丝，看影响力用。" }] }),
    (r) => call("c_save1", "save_ontology", { summary: "从达人名单长出「达人」", changes: r.c_grow1.changes }),
    () => ({ text: "我从达人名单长出了「达人」：按昵称区分每一位，平台、粉丝数、报价都放进来了；联系人微信是个人信息，要工作空间所有者同意后才能保存。请在本体页「待处理」里同意并发布，然后把合作记录发给我。" }),
  ];
  let runId = await send(sessionId, "我们做达人营销，没有合适的模板，帮我从零搭建本体。达人名单在附件里。", [kols]);
  let d = await drive(runId, { c_scope: { business: "kol", data: "files" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(d.approved, ["save_ontology"], "保存要确认");
  for (const t of ["propose_type_from_data", "list_import_files", "preview_import", "import_objects", "save_ontology", "preview_metric"]) assert.ok(seen.tools.includes(t), `构建助手有 ${t}`);
  // 在会话里发布（效果图 05）：搭建模式里有 publish_ontology（要人确认）；同意存储仍不在会话里
  assert.ok(seen.tools.includes("publish_ontology"), "有 publish_ontology");
  assert.ok(!seen.tools.includes("grant_consent"), "没有 grant_consent");
  assert.match(seen.c_get0.next, /还没开始构建/);
  assert.equal(seen.c_scope.answered, true, "第 1 步定范围的题一次问出去（缺推荐理由自动补上，走查 9）");
  const g1 = seen.c_grow1;
  assert.equal(g1.type.kind, "entity");
  assert.deepEqual(g1.type.primaryKey, ["display_name"]);
  const wx = g1.properties.find((p: any) => p.column === "联系人微信");
  assert.equal(wx.personal, "contact", "联系人微信是个人信息");
  assert.ok(wx.why.length && wx.description, "带依据和业务说明");
  assert.equal(g1.properties.find((p: any) => p.column === "粉丝数").description, "达人现在有多少粉丝，看影响力用。");
  assert.equal(g1.importArgs.mapping["联系人微信"], "contact_wechat");
  assert.ok(!seen.c_save1.error && !seen.c_save1.raw, JSON.stringify(seen.c_save1).slice(0, 300));
  let draft = (await getOntology(owner, "core")).data.draft;
  const inf = draft.types.find((t: any) => t.name === "influencer");
  assert.ok(inf, "达人进了草稿");
  assert.equal(inf.properties.find((p: any) => p.name === "contact_wechat").pii, "contact");
  assert.ok((draft.build as any).scratch.imports.some((x: any) => x.type === "influencer" && x.file === kols), "文件记下了，发布后接着导入");
  assert.doesNotMatch(JSON.stringify(draft.profiles), /wx_mei01/, "画像里没有原值");

  // 人：所有者同意保存联系人微信、通过、发布
  const v1 = await ownerPublish(["influencer"]);
  assert.equal(v1.v, 1);

  // ── 第 2 段：用原来的文件导入达人 → 合作记录长出「合作」+ 关系 → 保存 ──
  const collabs = await upload(sessionId, "合作记录.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx(COLLAB_ROWS));
  steps = [
    () => call("c_get1", "get_ontology", {}),
    (r) => call("c_prev1", "preview_import", r.c_get1.pendingImports[0].importArgs),
    (r) => call("c_imp1", "import_objects", r.c_prev1.importArgs),
    () => call("c_files2", "list_import_files", {}),
    (r) => call("c_grow2", "propose_type_from_data", { file: r.c_files2.attachments.find((a: any) => /合作/.test(a.name)).id, name: "collaboration", title: "合作" }),
    (r) => call("c_save2", "save_ontology", { summary: "从合作记录长出「合作」，并按达人昵称对应到达人", changes: r.c_grow2.changes }),
    () => ({ text: "达人名单导好了（6 位）。合作记录长出了「合作」：每一条是一次发布，按达人 + 活动区分；「达人」这一列 7 行里有 6 行能对上达人的昵称（路人甲对不上，归到「未关联」）。请在「待处理」里通过并发布。" }),
  ];
  runId = await send(sessionId, "发布好了，合作记录也传上来了", [collabs]);
  d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(d.approved, ["import_objects", "save_ontology"]);
  assert.equal(seen.c_get1.pendingImports.length, 1, "发布后列出待导入");
  assert.equal(seen.c_get1.pendingImports[0].importArgs.file, kols, "用原来的文件，不用重新上传");
  assert.match(seen.c_get1.next, /不用重新上传/);
  assert.ok(seen.c_prev1.personalInfo, "导入前写明含个人信息");
  assert.equal(seen.c_imp1.status, "done", JSON.stringify(seen.c_imp1));
  assert.equal(seen.c_imp1.counts.create, 6);
  const g2 = seen.c_grow2;
  assert.equal(g2.type.kind, "event");
  assert.equal(g2.type.timeProperty, "publish_date");
  assert.deepEqual(g2.type.primaryKey, ["influencer", "campaign", "publish_date"]);
  assert.equal(g2.links.length, 1);
  assert.equal(g2.links[0].to, "influencer");
  assert.equal(g2.links[0].proposed, true);
  assert.equal(g2.links[0].matched, 6, "7 行里 6 行对上（路人甲对不上）");
  draft = (await getOntology(owner, "core")).data.draft;
  assert.ok(draft.links.some((l: any) => l.name === "collaboration_influencer" && l.basis === "foreign_key"));
  assert.ok((draft.build as any).scratch.imports.find((x: any) => x.type === "influencer").importedAt, "达人导过了，不再列为待导入");
  await ownerPublish();

  // ── 第 3 段：导入合作 → 试算指标（带数字的选项）→ 保存指标、基准问题 → 检查 ──
  const option = (basis: "engagements" | "impressions") =>
    basis === "engagements" ? { metric: CPE, measures: MEASURES } : { metric: { ...CPE, name: "cost_per_impression", title: "千次曝光成本", denominator: "collab_impressions" }, measures: [...MEASURES, { name: "collab_impressions", on: "collaboration", agg: "sum", property: "impressions", time: "publish_date", title: "曝光数" }] };
  steps = [
    () => call("c_get2", "get_ontology", {}),
    (r) => call("c_prev2", "preview_import", r.c_get2.pendingImports[0].importArgs),
    (r) => call("c_imp2", "import_objects", r.c_prev2.importArgs),
    () => call("c_pm1", "preview_metric", { ...option("engagements"), period: LAST, groupBy: ["influencer.platform"] }),
    () => call("c_pm2", "preview_metric", { ...option("impressions"), period: LAST }),
    (r) =>
      call("c_ask2", "ask_user", {
        title: "「单次互动成本」怎么算",
        form: {
          type: "object",
          "x-kumi-accept-recommended": true,
          "x-kumi-step": 6,
          properties: {
            basis: {
              type: "string",
              title: "按什么算一次「效果」？",
              default: "engagements",
              oneOf: [
                { const: "engagements", title: "按互动（点赞 + 评论 + 收藏）", description: `上个月 = ¥${r.c_pm1.total.value.toFixed(2)} / 次互动`, "x-kumi-recommended": true },
                { const: "impressions", title: "按曝光", description: `上个月 = ¥${r.c_pm2.total.value.toFixed(4)} / 次曝光` },
              ],
            },
          },
          required: ["basis"],
        },
      }),
    () =>
      call("c_save3", "save_ontology", {
        summary: "加指标「单次互动成本」",
        changes: [
          ...MEASURES.map((m) => ({ op: "add", kind: "measure", name: m.name, value: m, reason: "单次互动成本要用" })),
          { op: "add", kind: "metric", name: CPE.name, value: CPE, reason: "你选的口径：按互动算", evidence: { preview: "上个月 ¥2.83 / 次互动" } },
        ],
      }),
    () =>
      call("c_bench", "save_benchmark_questions", {
        questions: [
          { input: "上个月各平台达人的单次互动成本", metrics: ["cost_per_engagement"], types: ["collaboration", "influencer"] },
          { input: "小红书上粉丝最多的达人是谁", types: ["influencer"] },
          { input: "中秋礼盒合作了哪些达人", types: ["collaboration", "influencer"] },
        ],
      }),
    () => call("c_chk", "run_ontology_checks", {}),
    () =>
      call("c_prog9", "update_build_progress", {
        step: 9,
        decisions: [
          { id: "business", title: "这套本体主要回答什么", choice: "达人合作的投入产出" },
          { id: "data", title: "数据在哪", choice: "我们自己的表格" },
          { id: "influencer_type", title: "达人名单怎么建", choice: "按昵称区分" },
          { id: "collab_type", title: "合作记录怎么建", choice: "按达人 + 活动区分" },
          { id: "collab_link", title: "合作怎么对到达人", choice: "按达人昵称" },
          { id: "cpe_basis", title: "单次互动成本按什么算", choice: "按互动" },
          { id: "benchmark", title: "基准问题", choice: "3 道" },
        ],
      }),
    () => ({ text: "合作记录导好了。上个月单次互动成本：小红书 ¥2.73、抖音 ¥2.78、B站 ¥3.75。指标和 3 道基准问题都写进了草稿，检查都过了；请在「待处理」里通过并发布。" }),
  ];
  runId = await send(sessionId, "发布了，接着定指标");
  d = await drive(runId, { c_ask2: { basis: "engagements" } });
  assert.equal(d.run.status, "completed", d.run.error);
  assert.equal(seen.c_imp2.status, "done", JSON.stringify(seen.c_imp2));
  assert.equal(seen.c_imp2.counts.create, 7);
  // 试算：按平台分组（经「合作 → 达人」的关系）；路人甲对不上达人，单列「未关联」
  const rows = Object.fromEntries(seen.c_pm1.rows.map((x: any) => [typeof x.group["influencer.platform"] === "object" && x.group["influencer.platform"] ? x.group["influencer.platform"].title : x.group["influencer.platform"], x.value]));
  assert.equal(Math.round(rows["小红书"] * 1000) / 1000, Math.round((19000 / 6950) * 1000) / 1000, JSON.stringify(seen.c_pm1.rows));
  assert.equal(Math.round(rows["抖音"] * 1000) / 1000, Math.round((15000 / 5400) * 1000) / 1000);
  assert.equal(rows["B站"], 3.75);
  assert.equal(Math.round(seen.c_pm1.total.value * 10000) / 10000, Math.round((40500 / 14150) * 10000) / 10000, "两个月前的合作不算进上个月");
  assert.ok(!seen.c_save3.error && !seen.c_save3.raw, JSON.stringify(seen.c_save3).slice(0, 300));
  const build = (await getOntology(owner, "core")).data.draft.build as any;
  assert.ok(build.decisions.length <= 25, "人要做的决定 ≤ 25");
  await ownerPublish();
  const pub = (await getOntology(owner, "core")).data.published;
  assert.ok(pub.metrics.some((m: any) => m.name === "cost_per_engagement"));

  // ── 第 4 段：绑定的 Agent 回答「上个月各平台达人的单次互动成本」 ──
  const coreId = (await getOntology(owner, "core")).id;
  const analyst = await created("agent", "达人分析", { prompt: "你回答达人营销的数据问题", providerId: provider.id, model: "scratch-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
  steps = [
    () => call("c_m", "compute_metric", { metric: "cost_per_engagement", groupBy: ["influencer.platform"], periodKind: "calendar", period: "last_month" }),
    (r) =>
      call("c_card", "show_card", {
        type: "kpi",
        title: "上个月各平台达人的单次互动成本",
        data: { items: r.c_m.rows.map((row: any, k: number) => ({ label: String(row.group["influencer.platform"]?.title ?? row.group["influencer.platform"] ?? "未关联"), value: { $ref: `c_m#/rows/${k}/value` }, unit: "currency" })) },
      }),
    () => ({ text: "上个月小红书 ¥2.73、抖音 ¥2.78、B站 ¥3.75 一次互动。" }),
  ];
  const s2 = (await app.request("/sessions", "POST", { agentId: analyst.id })).body.id;
  runId = await send(s2, "上个月各平台达人的单次互动成本");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  const m = seen.c_m;
  assert.equal(m.metric.title, "单次互动成本");
  assert.equal(m.rows.length, 4, JSON.stringify(m.rows));
  const messages = (await app.request(`/sessions/${s2}`)).body.messages as any[];
  const card = messages.find((x) => x.role === "toolResult" && x.data.toolCallId === "c_card")?.data;
  assert.equal(card.isError, false);
  assert.equal(card.details.verification.status, "verified");
  assert.equal(card.details.card.sources[0].stepId, "c_m");
  assert.match(card.details.card.sources[0].label, /^单次互动成本 · 自有口径 · 团队维护/);
});

test("没有数据包的平台（假「小红书」）：同一个对话里用集成构建建非标准读动作 → 从样本长出类型（map、分页）→ 发布 → 实时查询", async () => {
  const def = {
    slug: "xiaohongshu",
    description: "小红书笔记数据（只读）",
    baseUrl: xhsBase,
    auth: { type: "bearer" },
    credentialScope: "workspace",
    headers: {},
    actions: [
      {
        name: "list_notes",
        title: "笔记列表",
        description: "列出账号下的笔记（按发布时间倒序），游标翻页",
        method: "GET",
        path: "/notes",
        input: { type: "object", properties: { cursor: { type: "string", description: "上一页返回的 cursor" }, page_size: { type: "integer", description: "每页条数" } } },
        effect: "read",
      },
    ],
  };
  const sid = (await app.request("/sessions", "POST", { build: { kind: "ontology" } })).body.id;
  steps = [
    () => call("x_skill", "load_skill", { name: "integration-creator" }),
    () => call("x_save", "save_integration", { name: "小红书", ...def }),
    () => ({ text: "小红书的集成建好了（能读笔记列表）。请点卡片上的「去连接」填令牌，然后发布，好了告诉我。" }),
  ];
  let runId = await send(sid, "我们还在小红书上发笔记，没有现成的数据包，也想放进本体");
  let d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  assert.deepEqual(d.approved, ["save_integration"]);
  assert.match(JSON.stringify(seen.x_skill), /integration-creator|集成/);
  const integrationId = seen.x_save.id as string;
  assert.ok(integrationId, JSON.stringify(seen.x_save));
  await setCredential(owner, integrationId, "workspace", { token: XHS_TOKEN });
  const integ = (await app.request(`/resources/${integrationId}`)).body;
  assert.equal((await app.request(`/resources/${integrationId}`, "PUT", { kind: "integration", name: integ.name, data: { ...integ.data, status: "ready" } })).status, 200);

  steps = [
    () => call("x_grow", "propose_type_from_data", { integration: "xiaohongshu", action: "list_notes", input: { page_size: 2 }, name: "xhs_note", title: "小红书笔记", columns: [{ column: "/stats/liked_count", name: "likes", title: "点赞数" }, { column: "/stats/collected_count", name: "saves", title: "收藏数" }, { column: "/author/nickname", name: "author", title: "作者" }, { column: "/title", title: "标题" }, { column: "/note_id", title: "笔记编号" }, { column: "/published_at", title: "发布时间" }] }),
    (r) => call("x_save2", "save_ontology", { summary: "从小红书的笔记样本长出「小红书笔记」", changes: r.x_grow.changes }),
    () => call("x_sample", "sample_source", { integration: "xiaohongshu", action: "list_notes", type: "xhs_note" }),
    () => ({ text: "「小红书笔记」长出来了：按笔记编号区分，点赞、收藏、作者、发布时间都对上了，按游标翻页。请通过并发布。" }),
  ];
  runId = await send(sid, "连好了，也发布了");
  d = await drive(runId);
  assert.equal(d.run.status, "completed", d.run.error);
  const g = seen.x_grow;
  assert.equal(g.type.kind, "event");
  assert.deepEqual(g.type.primaryKey, ["note_id"]);
  assert.equal(g.source.map.likes, "/stats/liked_count");
  assert.equal(g.source.items, "/data/notes");
  assert.deepEqual(g.source.page, { style: "cursor", param: "/cursor", next: "/data/cursor", hasNext: "/data/has_more", size: { param: "/page_size", value: 2 } });
  assert.match(g.source.pageWhy, /游标/);
  assert.equal(g.source.mapped[0].likes, 120, "映射后的值");
  assert.notEqual(g.source.mapped[0].author, "小美", "作者昵称打码");
  assert.ok(!seen.x_save2.error && !seen.x_save2.raw, JSON.stringify(seen.x_save2).slice(0, 300));
  assert.ok(seen.x_sample.fields.some((f: any) => f.field === "likes"), "保存后按类型的映射取样验证");
  await ownerPublish();

  // 实时查询：按游标翻页取全 5 条
  const coreId = (await getOntology(owner, "core")).id;
  const reader = await created("agent", "笔记分析", { prompt: "你回答小红书笔记的问题", providerId: provider.id, model: "scratch-model", memoryEnabled: false, status: "draft", ontology: { ids: [coreId], actions: [] } });
  xhsCalls.length = 0;
  steps = [() => call("x_q", "query_objects", { type: "xhs_note", limit: 50 }), () => ({ text: "共 5 篇笔记。" })];
  const s3 = (await app.request("/sessions", "POST", { agentId: reader.id })).body.id;
  runId = await send(s3, "我们发过哪些小红书笔记？");
  const done = await app.waitRun(runId);
  assert.equal(done.status, "completed", done.error);
  assert.equal(seen.x_q.rows.length, 5, JSON.stringify(seen.x_q).slice(0, 400));
  assert.ok(xhsCalls.length >= 3, `按游标翻了 ${xhsCalls.length} 页`);
  assert.equal(xhsCalls[1].cursor, "2");
});

test("变更条目原样交给 save_ontology：apply_platform_pack 与 propose_type_from_data 的输出带 id、group 也能用（服务端重算，不能靠 group 绕过评审）", async () => {
  const meta = fake.integrations().meta;
  const integ = await created("integration", meta.name, meta.data, meta.secret);
  assert.ok(integ.id);
  const kols = growType({ table: { columns: ["编号", "名字"], rows: [{ 编号: "a", 名字: "x" }, { 编号: "b", 名字: "y" }] }, name: "probe_type", title: "探针", sourceLabel: "t.csv", locale: "zh" });
  assert.ok(kols.changes.every((c) => c.id && c.group), "输出带 id 和 group");
  const metricWithFakeGroup = { op: "add", kind: "metric", name: "probe_metric", id: "whatever", group: "structure", value: { ...CPE, name: "probe_metric", title: "探针指标" } };
  steps = [
    () => call("p_pack", "apply_platform_pack", { platform: "meta" }),
    (r) => call("p_save", "save_ontology", { summary: "原样提交", changes: [...r.p_pack.changes, ...kols.changes, metricWithFakeGroup] }),
    () => ({ text: "好了" }),
  ];
  const sid = (await app.request("/sessions", "POST", { build: { kind: "ontology", target: { layer: "core" } } })).body.id;
  const runId = await send(sid, "把 Meta 套上");
  const run = await app.waitRun(runId, pausedOrDone);
  assert.equal(run.status, "awaiting_approval", run.error ?? JSON.stringify(seen.p_save ?? seen.p_pack).slice(0, 400));
  assert.ok(seen.p_pack.changes.length > 0 && seen.p_pack.changes[0].id && seen.p_pack.changes[0].group);
  const act = run.actions.find((a: any) => a.toolCallId === "p_save");
  assert.ok(act, "确认卡出来了（参数没被拒）");
  const items = act.preview?.data?.groups?.flatMap((g: any) => g.items.map((i: any) => ({ ...i, section: g.section }))) ?? [];
  const probe = items.find((i: any) => i.name === "probe_metric");
  assert.ok(probe, JSON.stringify(act.preview?.data?.groups?.map((g: any) => g.section)));
  assert.equal(probe.section, "metric", "group 由服务端按 kind 重算");
  assert.equal(probe.mustReview, true);
  await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "只是验证" });
  await app.waitRun(runId);
});

test("新建场景本体、场景还没建时套 Meta 数据包：数据包给的条目照常提交到公共本体（出确认卡）；自己写的指标被退回、写明先建场景", async () => {
  // Meta 集成上一条用例已经建好
  const own = { op: "add", kind: "metric", name: "probe_metric_2", value: { ...CPE, name: "probe_metric_2", title: "探针指标 2" } };
  steps = [
    () => call("q_pack", "apply_platform_pack", { platform: "meta" }),
    (r) => call("q_own", "save_ontology", { summary: "自己写的口径", changes: [own] }),
    (r) => call("q_save", "save_ontology", { summary: "数据包", changes: r.q_pack.changes }),
    () => ({ text: "好了" }),
  ];
  const sid = (await app.request("/sessions", "POST", { build: { kind: "ontology", target: { name: "Meta 投放复盘", layer: "scenario" } } })).body.id;
  const runId = await send(sid, "把 Meta 套上");
  const run = await app.waitRun(runId, pausedOrDone);
  assert.match(JSON.stringify(seen.q_own), /create_scenario/, "自己写的指标在场景建好前退回");
  assert.equal(run.status, "awaiting_approval", run.error ?? JSON.stringify(seen.q_save ?? seen.q_pack).slice(0, 400));
  const act = run.actions.find((a: any) => a.toolCallId === "q_save");
  assert.ok(act, "数据包的确认卡出来了");
  await app.request(`/actions/${act.id}/decision`, "POST", { approved: false, reason: "只是验证" });
  await app.waitRun(runId);
});

