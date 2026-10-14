// 没有模板的场景，由 Kumi 的本体搭建模式从零搭建本体（计划 M2-11；单一主助手批 2）：生产构建 + 脚本化的假模型 + 假「小红书」，
// 从「没有合适的模板」入口走到 Kumi 回答。每一步截图（1280×800 / 1280×640 / 420 宽）、做几何断言和关键文字断言。
//
//   W1 侧栏「本体」空状态：按钮「新建本体 | 用营销起步模板开始」；模板对话框里有同样显眼的「我的场景没有合适的模板 → 让 Kumi 从零搭建」；
//   W2 点它 → 回首页（不点名 Agent）、输入框预选「搭本体」标签（占位提示是搭建说明）、预填「从零搭建」；上传「达人名单.csv」发出去 →
//      会话一建好就在本体搭建模式里（session.build；系统提示有「你是 Kumi」「## 搭建模式：本体」，搭建工具都在）；
//      页头「正在搭建本体 · 第 N/5 步」+「结束搭建」，会话列表「搭建 · X」；Kumi 第一句话说清怎么一步步建（7 步），出第 1 步选择题 →「全部按推荐」；
//   W3 从达人名单长出「达人」→ 本体变更确认卡（联系人微信是个人信息）→ 允许执行；
//   W4 所有者同意保存个人信息、全部通过、发布（界面路径由首次使用旅程走查覆盖，这里用接口）；
//   W5 上传「合作记录.xlsx」→ 用原来的文件导入达人（不用重新上传）→ 长出「合作」与「合作属于达人」→ 确认 → 发布（搭建中途发布不退出搭建模式）；
//   W6 「接着定指标」→ 导入合作记录 → 指标选择题（选项带上个月的数）→ 保存指标 → 基准问题 → 检查；页头标签点开弹出完整进度 →
//      发布后会话退出搭建模式（页头「本体已发布 · 5/5」、没有「结束搭建」）；
//   W6c 发布后在同一个对话里接着改：Kumi 先 start_build 回到本体搭建；提问卡长选项标题换行不截断；草稿加带标题的验证规则与旧写法说明（legacy）→
//       验证规则页签句子用标题、说明标「旧写法，待处理」；本体页 ?open=pending / publish 打开就做、做完从地址里去掉（?open=bind 旧链接按普通本体页打开）；
//   W6d 关系图：按关系排（达人在上、合作在下），数据都由团队维护时不上色、只写一句话，指标收进卡片；
//   W7 发布后不用绑定（单一主助手 S1-4）：概览「去问问题」打开 Kumi 新会话（日常问答，不在搭建模式），回答「上个月各平台达人的单次互动成本」：卡片带来源；
//   W8 总览场景区「新建场景本体」→ 首页预选「搭本体」（意图带 layer=scenario）+ 预填；「手动新建」里的「让 Kumi 搭建」带上名字；「+」→「让 Kumi 搭」→「搭本体」；
//   W9 没有数据包的平台：假「小红书」在同一个对话里（回到搭建模式）建非标准读动作 → 从样本长出「小红书笔记」（游标翻页）→ 发布 → 首页问 Kumi 实时查询。
// 任何界面上都不能出现「构建助手」「新建 Agent」「绑定到 Agent」「选一个 Agent」。
// 三语：zh 全流程；en / ja 看空状态（另一个空工作空间）、模板对话框、新建场景、首页搭建意图、搭建会话、问答卡片（en 里不能有汉字，用户内容除外）。
// 用法：npm run build && node --import tsx scripts/ontology-scratch-walkthrough.mjs（环境变量：CHROME_PATH、SCRATCH_WALK_OUT、SCRATCH_ENTRY_OUT；
// 调试用 WALK_FAIL_FAST=1 第一个失败就停）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.SCRATCH_WALK_OUT || join("/tmp/kumi-scratch-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 要上传的表格（合作记录的日期在上个月，按报表时区） ----
const files = mkdtempSync(join(tmpdir(), "kumi-scratch-files-"));
const KOLS = join(files, "达人名单.csv");
writeFileSync(KOLS, "昵称,平台,粉丝数,报价,联系人微信\n小美,小红书,120000,8000,wx_mei01\n阿强,抖音,350000,15000,wx_qiang\n桃子,小红书,56000,3000,wx_taozi\n大熊,B站,89000,6000,wx_bear\n柚子,小红书,23000,1500,wx_youzi\n橙子,抖音,410000,18000,wx_orange\n");
const today = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Shanghai" }));
const lastMonth = new Date(Date.UTC(today.getFullYear(), today.getMonth() - 1, 1));
const LAST = { from: lastMonth.toISOString().slice(0, 10), to: new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth() + 1, 0)).toISOString().slice(0, 10) };
const serial = (n) => (Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth(), n) - Date.UTC(1899, 11, 30)) / 86_400_000;
const COLLAB_ROWS = [
  ["达人", "活动", "发布日期", "曝光", "互动", "费用"],
  ["小美", "秋季上新", serial(3), 52000, 2600, 8000],
  ["阿强", "秋季上新", serial(5), 180000, 5400, 15000],
  ["桃子", "秋季上新", serial(8), 21000, 1300, 3000],
  ["小美", "中秋礼盒", serial(15), 61000, 3050, 8000],
  ["大熊", "中秋礼盒", serial(18), 40000, 1600, 6000],
  ["路人甲", "中秋礼盒", serial(20), 9000, 200, 500],
];
const COLLABS = join(files, "合作记录.xlsx");
{
  const col = (i) => String.fromCharCode(65 + i);
  const cells = COLLAB_ROWS.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (typeof v === "number" ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join("")}</row>`).join("");
  writeFileSync(
    COLLABS,
    zipSync({
      "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
      "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
      "xl/workbook.xml": strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="合作记录" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`),
    }),
  );
}

// ---- 假「小红书」：GET /xhs/notes?cursor=&page_size=，每页 2 条 ----
const XHS_TOKEN = "xhs-walk-token";
const NOTES = Array.from({ length: 5 }, (_, i) => ({
  note_id: `n${i + 1}`,
  title: ["秋季穿搭", "中秋礼盒开箱", "护肤心得", "露营装备", "通勤包"][i],
  author: { nickname: ["小美", "桃子", "小美", "大熊", "柚子"][i] },
  stats: { liked_count: [120, 80, 300, 45, 66][i], collected_count: [30, 12, 90, 5, 9][i] },
  published_at: `${LAST.from.slice(0, 8)}${String(3 + i * 4).padStart(2, "0")}T10:00:00Z`,
}));
let xhsCalls = 0;
const xhs = createHttp((req, res) => {
  const u = new URL(req.url, "http://x");
  res.setHeader("content-type", "application/json");
  if (req.headers.authorization !== `Bearer ${XHS_TOKEN}`) return res.writeHead(401).end(JSON.stringify({ code: 401 }));
  xhsCalls++;
  const start = Number(u.searchParams.get("cursor") || 0);
  const notes = NOTES.slice(start, start + 2);
  const more = start + 2 < NOTES.length;
  res.end(JSON.stringify({ code: 0, data: { notes, cursor: more ? String(start + 2) : "", has_more: more } }));
});
await new Promise((r) => xhs.listen(0, "127.0.0.1", r));
const XHS_DEF = {
  slug: "xiaohongshu",
  description: "小红书笔记数据（只读）",
  baseUrl: `http://127.0.0.1:${xhs.address().port}/xhs`,
  auth: { type: "bearer" },
  credentialScope: "workspace",
  headers: {},
  actions: [{ name: "list_notes", title: "笔记列表", description: "列出账号下的笔记，游标翻页", method: "GET", path: "/notes", input: { type: "object", properties: { cursor: { type: "string" }, page_size: { type: "integer" } } }, effect: "read" }],
};

// ---- 假模型：按用户说的话和这一轮已经调过的工具决定下一步 ----
const modelTexts = [];
/** 带搭建工具的请求：系统提示是不是 Kumi + 本体搭建模式、缺哪些搭建工具 */
const buildPrompts = [];
/** 假模型为了回到搭建调过 start_build 的那句话 */
const startBuilds = [];
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const jsonOf = (s) => {
  try {
    return JSON.parse(String(s).replace(/^\[step:[^\]]+\]\s*/, ""));
  } catch {
    return { raw: String(s).slice(0, 400) };
  }
};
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
const INTRO =
  "没有现成的模板也没关系，我们一起从零搭。大概 7 步：\n① 先问你 2 个选择题，弄清范围；\n② 看数据在哪——你已经传了达人名单，平台的数据也可以在这里接；\n③ 我从数据长出对象和字段，你确认；\n④ 找出它们之间怎么对上；\n⑤ 按你要回答的问题定指标，每个选项都带用你自己的数算出的数；\n⑥ 写几道基准问题；\n⑦ 检查、你确认后发布，再把数据导进去。\n全程你要做的决定大约 10–15 个。先回答下面两题：";
const SCOPE = {
  title: "先定范围",
  form: {
    type: "object",
    "x-kumi-accept-recommended": true,
    "x-kumi-step": 1,
    properties: {
      business: { type: "string", title: "这套本体主要回答什么？", "x-kumi-reason": "你说在做达人营销", default: "kol", oneOf: [{ const: "kol", title: "达人合作的投入产出", description: "达人、合作、费用、互动", "x-kumi-recommended": true }, { const: "content", title: "笔记内容表现", description: "点赞、收藏、评论" }] },
      data: { type: "string", title: "数据在哪？", "x-kumi-reason": "你已经上传了达人名单", default: "files", oneOf: [{ const: "files", title: "我们自己的表格", description: "达人名单、合作记录（CSV / Excel）", "x-kumi-recommended": true }, { const: "platform", title: "小红书 / 抖音后台", description: "没有现成的数据包，在这里接" }] },
    },
    required: ["business", "data"],
  },
};
const W6C_TEXT = {
  summary: "加度量「曝光数」和验证规则「费用不能是负数」",
  measure: "合作内容被看到的次数合计，算单次曝光成本用。",
  measureReason: "单次曝光成本要用",
  constraint: "合作费用录成负数时提醒，避免把成本算歪；只提醒，不拦下保存。",
  constraintReason: "录错的负数费用会把成本算歪",
};
const LONG_OPTIONS = {
  title: "数据范围",
  form: {
    type: "object",
    "x-kumi-accept-recommended": true,
    // 定范围的题（第 1 步）不要求选项带数字（shared/ontology/decisions.ts）
    "x-kumi-step": 1,
    properties: {
      scope: {
        type: "string",
        title: "这次先放进哪些数据？",
        "x-kumi-reason": "你已经上传了达人名单和合作记录",
        default: "own",
        oneOf: [
          { const: "own", title: "我们自己的表格（达人名单、合作记录、活动排期表、费用结算单，CSV 或 Excel 都行）", description: "先用手上已有的表格把口径定下来", "x-kumi-recommended": true },
          { const: "both", title: "自己的表格加上小红书、抖音、B站后台导出的笔记与视频数据（要先在后台导出或接入）", description: "覆盖面更全，但要多花时间接数据" },
        ],
      },
    },
    required: ["scope"],
  },
};
function decide(j) {
  const msgs = j.messages ?? [];
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const user = textOf(lastUser);
  const after = msgs.slice(msgs.lastIndexOf(lastUser) + 1);
  const called = after.flatMap((m) => m.tool_calls ?? []);
  const has = (name) => called.some((c) => c.function?.name === name);
  const count = (name) => called.filter((c) => c.function?.name === name).length;
  const resultOf = (name, k = -1) => {
    const ids = called.filter((c) => c.function?.name === name).map((c) => c.id);
    const id = ids.at(k);
    const r = after.find((m) => m.role === "tool" && m.tool_call_id === id);
    return r ? jsonOf(textOf(r)) : null;
  };
  const idOf = (name) => [...called].reverse().find((c) => c.function?.name === name)?.id;
  const call = (name, args, text) => ({ calls: [{ id: `c_${name}_${Math.random().toString(36).slice(2, 8)}`, name, args }], ...(text ? { text } : {}) });
  const say = (text) => ({ text });
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  if (!tools.length) return say(/从零/.test(user) ? "从零搭建达人营销本体" : /单次互动/.test(user) ? "各平台单次互动成本" : "会话");

  const building = tools.includes("propose_type_from_data");
  // 要搭建的话（改本体、接平台）：在日常问答里（发布后会话退出了搭建模式）先 start_build 回到本体搭建，工具下一步起就有了
  const buildAsk = /从零搭建|合作记录|定指标|再确认一下数据范围|再加上曝光数和费用规则|连好了/.test(user) || (/小红书/.test(user) && /数据包/.test(user));
  if (!building && buildAsk) {
    if (!tools.includes("start_build")) return say("没有 start_build：" + tools.join(","));
    if (!has("start_build")) {
      startBuilds.push(user);
      return call("start_build", { kind: "ontology" });
    }
    return say("进了搭建模式，但搭建工具没有出现：" + tools.join(","));
  }
  if (building) {
    const sys = textOf(msgs.find((m) => m.role === "system" || m.role === "developer"));
    buildPrompts.push({ user, kumi: /你是 Kumi/.test(sys), mode: /## 搭建模式：本体/.test(sys), tools: ["save_ontology", "update_build_progress", "import_objects", "preview_import"].filter((n) => !tools.includes(n)) });
    if (/从零搭建/.test(user)) {
      if (!has("ask_user")) return call("ask_user", SCOPE, INTRO);
      if (!has("list_import_files")) return call("list_import_files", {});
      if (!has("propose_type_from_data")) return call("propose_type_from_data", { file: resultOf("list_import_files").attachments[0].id, name: "influencer", title: "达人", columns: [{ column: "粉丝数", description: "达人现在有多少粉丝，看影响力用。" }, { column: "报价", description: "达人一条合作的报价（元）。" }] });
      if (!has("save_ontology")) return call("save_ontology", { summary: "从达人名单长出「达人」", changes: resultOf("propose_type_from_data").changes });
      const g = resultOf("propose_type_from_data");
      return say(`我从达人名单长出了「达人」：${g.properties.length} 个字段，按昵称区分每一位达人；平台只有小红书 / 抖音 / B站，做成了选项；联系人微信是个人信息，要工作空间所有者同意后才能保存，Agent 只看到打码后的值。\n\n下一步要你来点：到本体页「待处理」里同意保存联系人微信、通过、发布。好了把合作记录发给我，我接着把达人名单导进去（不用重新上传）。`);
    }
    if (/合作记录/.test(user)) {
      if (!has("get_ontology")) return call("get_ontology", {});
      const pend = resultOf("get_ontology")?.pendingImports?.[0];
      if (!has("preview_import")) return pend ? call("preview_import", pend.importArgs) : say("「达人」还没发布：" + JSON.stringify(resultOf("get_ontology")).slice(0, 200));
      if (!has("import_objects")) return call("import_objects", resultOf("preview_import").importArgs);
      if (!has("list_import_files")) return call("list_import_files", {});
      if (!has("propose_type_from_data")) return call("propose_type_from_data", { file: resultOf("list_import_files").attachments.find((a) => /合作/.test(a.name)).id, name: "collaboration", title: "合作", columns: [{ column: "费用", description: "这次合作付给达人的费用（元）。" }, { column: "互动", description: "这条内容带来的点赞、评论、收藏合计。" }] });
      if (!has("save_ontology")) return call("save_ontology", { summary: "从合作记录长出「合作」，按达人昵称对应到达人", changes: resultOf("propose_type_from_data").changes });
      const imp = resultOf("import_objects");
      const l = resultOf("propose_type_from_data").links[0];
      return say(`达人名单导好了：新增 ${imp?.counts?.create ?? 0} 位，用的是你之前传的那份文件。\n\n合作记录长出了「合作」：每一条是一次发布，按发布日期算时间，用达人 + 活动区分每一条。「达人」这一列 ${l.rows} 行里有 ${l.matched} 行能对上达人的昵称，我建了关系「合作属于达人」；对不上的（路人甲）会归到「未关联」。请在「待处理」里通过并发布。`);
    }
    if (/定指标/.test(user)) {
      if (!has("get_ontology")) return call("get_ontology", {});
      if (!has("preview_import")) return call("preview_import", resultOf("get_ontology").pendingImports[0].importArgs);
      if (!has("import_objects")) return call("import_objects", resultOf("preview_import").importArgs);
      if (count("preview_metric") === 0) return call("preview_metric", { metric: CPE, measures: MEASURES, period: LAST, groupBy: ["influencer.platform"] });
      if (count("preview_metric") === 1) return call("preview_metric", { metric: { ...CPE, name: "cost_per_impression", title: "单次曝光成本", denominator: "collab_impressions" }, measures: [...MEASURES, { name: "collab_impressions", on: "collaboration", agg: "sum", property: "impressions", time: "publish_date", title: "曝光数" }], period: LAST });
      const a = resultOf("preview_metric", 0);
      const b = resultOf("preview_metric", 1);
      if (!has("ask_user"))
        return call("ask_user", {
          title: "「单次互动成本」怎么算",
          form: {
            type: "object",
            "x-kumi-accept-recommended": true,
            "x-kumi-step": 6,
            properties: {
              basis: {
                type: "string",
                title: "一次「效果」按什么算？",
                "x-kumi-reason": "你问的是互动成本；互动比曝光更能看出内容有没有打动人",
                default: "engagements",
                oneOf: [
                  { const: "engagements", title: "按互动（点赞 + 评论 + 收藏）", description: `上个月 = ¥${a.total.value.toFixed(2)} / 次互动`, "x-kumi-recommended": true },
                  { const: "impressions", title: "按曝光", description: `上个月 = ¥${b.total.value.toFixed(3)} / 次曝光` },
                ],
              },
            },
            required: ["basis"],
          },
        });
      if (!has("save_ontology"))
        return call("save_ontology", {
          summary: "加指标「单次互动成本」",
          changes: [...MEASURES.map((m) => ({ op: "add", kind: "measure", name: m.name, value: m, reason: "单次互动成本要用" })), { op: "add", kind: "metric", name: CPE.name, value: CPE, reason: "你选的口径：按互动算", evidence: { preview: `上个月 ¥${a.total.value.toFixed(2)} / 次互动` } }],
        });
      if (!has("save_benchmark_questions"))
        return call("save_benchmark_questions", { questions: [{ input: "上个月各平台达人的单次互动成本", metrics: ["cost_per_engagement"], types: ["collaboration", "influencer"] }, { input: "小红书上粉丝最多的达人是谁", types: ["influencer"] }, { input: "中秋礼盒合作了哪些达人", types: ["collaboration", "influencer"] }] });
      if (!has("run_ontology_checks")) return call("run_ontology_checks", {});
      if (!has("update_build_progress"))
        return call("update_build_progress", { step: 9, decisions: ["这套本体主要回答什么", "数据在哪", "达人名单怎么建", "合作记录怎么建", "合作怎么对到达人", "单次互动成本按什么算", "基准问题"].map((title, i) => ({ id: `d${i}`, title, choice: "按推荐" })) });
      const imp = resultOf("import_objects");
      const rows = (a.rows ?? []).map((r) => `${r.group["influencer.platform"]?.title ?? r.group["influencer.platform"] ?? "未关联"} ¥${Number(r.value).toFixed(2)}`).join("、");
      return say(`合作记录导好了（${imp?.counts?.create ?? 0} 条）。按你选的口径，上个月的单次互动成本：${rows}。\n\n指标「单次互动成本」和 3 道基准问题都写进了草稿，检查都过了。请在「待处理」里通过并发布；发布后就可以直接问我「上个月各平台达人的单次互动成本」。`);
    }
    if (/小红书/.test(user) && /数据包/.test(user)) {
      if (!has("load_skill")) return call("load_skill", { name: "integration-creator" });
      if (!has("save_integration")) return call("save_integration", { name: "小红书", ...XHS_DEF });
      return say("我按小红书的接口建好了集成「小红书」，读动作是「笔记列表」（list_notes）。请点卡片上的「去连接」填令牌、发布，好了回我「连好了」。");
    }
    if (/连好了/.test(user)) {
      if (!has("propose_type_from_data"))
        return call("propose_type_from_data", { integration: "xiaohongshu", action: "list_notes", input: { page_size: 2 }, name: "xhs_note", title: "小红书笔记", columns: [{ column: "/stats/liked_count", name: "likes", title: "点赞数" }, { column: "/stats/collected_count", name: "saves", title: "收藏数" }, { column: "/author/nickname", name: "author", title: "作者" }, { column: "/title", title: "标题" }, { column: "/note_id", title: "笔记编号" }, { column: "/published_at", title: "发布时间" }] });
      if (!has("save_ontology")) return call("save_ontology", { summary: "从小红书的笔记样本长出「小红书笔记」", changes: resultOf("propose_type_from_data").changes });
      const g = resultOf("propose_type_from_data");
      return say(`「小红书笔记」长出来了：按笔记编号区分每一篇，点赞数、收藏数、作者、发布时间都对上了（我看了样本里取出的值）；作者昵称是个人信息，只显示打码后的值。翻页：${g.source.pageWhy}。实时查询，不存副本。请通过并发布。`);
    }
    // W6c：带标题的验证规则 + 要评审的度量（「待处理」里有内容，?open=pending 要滚到它）
    if (/再加上曝光数和费用规则/.test(user)) {
      if (!has("save_ontology"))
        return call("save_ontology", {
          summary: W6C_TEXT.summary,
          changes: [
            { op: "add", kind: "measure", name: "collab_impressions", value: { name: "collab_impressions", title: "曝光数", description: W6C_TEXT.measure, on: "collaboration", agg: "sum", property: "impressions", time: "publish_date" }, reason: W6C_TEXT.measureReason },
            { op: "add", kind: "constraint", name: "collab_cost_ok", value: { name: "collab_cost_ok", title: "费用不能是负数", description: W6C_TEXT.constraint, on: "collaboration", check: "cost >= 0", severity: "warn", message: "合作费用不能是负数" }, reason: W6C_TEXT.constraintReason },
          ],
        });
      const saved = resultOf("save_ontology");
      if (!saved || saved.raw) return say("保存失败：" + JSON.stringify(saved).slice(0, 600));
      return say("曝光数和「费用不能是负数」写进草稿了，请在「待处理」里通过。");
    }
    // W6c：选项标题很长的提问卡（走查 9：420 宽下选项标题被截断读不全）
    if (/再确认一下数据范围/.test(user)) {
      if (!has("ask_user")) return call("ask_user", LONG_OPTIONS, "再确认一下数据范围：");
      return say("好的，数据范围按你选的来。");
    }
    return say("好的。");
  }

  // Kumi 用已发布的本体回答（不用绑定）
  if (/单次互动成本/.test(user)) {
    if (!has("compute_metric")) return call("compute_metric", { metric: "cost_per_engagement", groupBy: ["influencer.platform"], period: "last_month" });
    const m = resultOf("compute_metric");
    const mid = idOf("compute_metric");
    const label = (r) => String(r.group["influencer.platform"]?.title ?? r.group["influencer.platform"] ?? "未关联");
    if (!has("show_card")) return call("show_card", { type: "kpi", title: "上个月各平台达人的单次互动成本", data: { items: m.rows.map((r, k) => ({ label: label(r), value: { $ref: `${mid}#/rows/${k}/value` }, unit: "currency" })) } });
    return say(`上个月（${m.period?.from ?? LAST.from} ~ ${m.period?.to ?? LAST.to}）各平台达人的单次互动成本：${m.rows.map((r) => `${label(r)} ¥${Number(r.value).toFixed(2)}`).join("，")}。口径：合作费用 ÷ 互动数（单次互动成本 v${m.metric?.version ?? 1}），数据来自你们上传的合作记录；「未关联」是对不上达人名单的合作。`);
  }
  if (/小红书笔记/.test(user)) {
    if (!has("query_objects")) return call("query_objects", { type: "xhs_note", limit: 50 });
    const q = resultOf("query_objects");
    return say(`实时查到 ${q?.rows?.length ?? 0} 篇小红书笔记，点赞最多的是「${[...(q?.rows ?? [])].sort((a, b) => b.likes - a.likes)[0]?.title ?? "—"}」。`);
  }
  return say("好的。");
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    let step;
    try {
      step = decide(j);
    } catch (e) {
      step = { text: "假模型出错：" + e.message };
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.text) {
      modelTexts.push(step.text);
      chunk({ content: step.text });
    }
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else chunk({}, "stop");
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- Kumi：起生产构建的服务，接口建所有者、模型连接 ----
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-scratch-"));
const EMAIL = "owner@example.com";
const PASSWORD = "scratch-walk-pass-1";
const env = walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", KUMI_PUBLIC_URL: base, ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" });
const server = spawn(process.execPath, ["dist/server.js", "--production"], { env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 300 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const errors = [];
const notes = [];
const journeyLog = [];
let shots = 0;
let checks = 0;
let browser;
const VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "420", width: 420, height: 860 },
];
try {
  // 所有者与模型连接（接口；和首次启动的设置页一样）
  const setupRes = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ name: "所有者", email: EMAIL, password: PASSWORD }) });
  if (!setupRes.ok) throw new Error("建所有者失败：" + (await setupRes.text()));
  const cookie = setupRes.headers.get("set-cookie").split(";")[0];
  const boot = await (await fetch(base + "/api/bootstrap", { headers: { cookie, origin: base } })).json();
  const nodeApi = async (method, path, body, wsId = boot.workspace.id) => {
    const r = await fetch(base + "/api" + path, { method, headers: { "content-type": "application/json", origin: base, cookie, "x-workspace-id": wsId }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const provider = await nodeApi("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-scratch" }, secret: "sk-walk" });
  const emptyWs = await nodeApi("POST", "/workspaces", { name: "空工作空间" });
  const emptyWsId = emptyWs.id ?? emptyWs.workspace?.id;
  await nodeApi("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-scratch" }, secret: "sk-walk" }, emptyWsId);

  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  let LANG = "zh";
  let current = "";
  page.on("pageerror", (e) => errors.push(`[页面错误 ${current}] ${e}`));
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)/.test(m.text()) && errors.push(`[console ${current}] ${m.text().split("\n")[0]}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const ok = async (method, path, body) => {
    const r = await api(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body;
  };
  const shot = async (name) => page.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${LANG}-${name}.png`) });
  const step = async (name, cost, fn) => {
    current = `${LANG} ${name}`;
    if (cost) journeyLog.push({ name, ...cost });
    try {
      await fn();
    } catch (e) {
      errors.push(`[${LANG} ${name}] ${String(e.message).split("\n")[0]}（${page.url().split("#")[1] ?? ""}）`);
      await shot(name.split(" ")[0] + "-失败").catch(() => {});
      if (process.env.WALK_FAIL_FAST) throw e;
    }
  };
  /** 用户内容（本体里的名字、模型写的回答、上传的文件名）：英文界面照样显示，不算漏翻 */
  const named = ["所有者", "达人名单.csv", "合作记录.xlsx", "空工作空间", "所有者的工作空间", "从零搭建达人营销本体", "各平台单次互动成本"];
  const userText = () => [...modelTexts, ...named].filter(Boolean).sort((a, b) => b.length - a.length);
  /** 任何界面上都不能出现的旧说法（构建助手已删，不引导建 / 绑 / 选 Agent） */
  const FORBIDDEN = ["构建助手", "新建 Agent", "绑定到 Agent", "选一个 Agent"];
  const langCheck = async (label) => {
    const bad = await page.evaluate((words) => {
      const text = document.body.innerText;
      const titles = [...document.querySelectorAll("[title],[aria-label],[placeholder]")].map((el) => [el.getAttribute("title"), el.getAttribute("aria-label"), el.getAttribute("placeholder")].join(" ")).join(" ");
      return words.filter((w) => text.includes(w) || titles.includes(w));
    }, FORBIDDEN);
    for (const w of bad) errors.push(`[界面里出现了「${w}」 ${LANG} ${label}]`);
    if (LANG === "en") {
      const han = await page.evaluate((USER_TEXT) => {
        const strip = (s) => USER_TEXT.reduce((acc, u) => acc.split(u).join(""), s);
        const found = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest("[data-user-content], script, style, textarea, code, [data-sonner-toaster], .prose-chat, [data-content]") || !el.getClientRects().length) continue;
          if (/[一-鿿]/.test(strip(n.textContent))) found.push(n.textContent.trim().slice(0, 40));
        }
        return [...new Set(found)].slice(0, 6);
      }, userText());
      for (const x of han) errors.push(`[英文里有汉字 ${label}] ${x}`);
    }
    if (LANG === "ja") {
      const loose = await page.evaluate(() => {
        const found = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const el = n.parentElement;
          if (!el || !el.getClientRects().length || !/[ぁ-ヿ]/.test(n.textContent) || el.closest("[data-user-content], [data-sonner-toaster], [data-content], .prose-chat")) continue;
          const wb = getComputedStyle(el).wordBreak;
          if (wb !== "auto-phrase" && wb !== "break-all") found.push(`${el.tagName.toLowerCase()}「${n.textContent.trim().slice(0, 20)}」word-break=${wb}`);
        }
        return [...new Set(found)].slice(0, 4);
      });
      for (const x of loose) errors.push(`[日文没按词组断行 ${label}] ${x}`);
    }
  };
  /** 页面几何：不横向溢出；按钮在视口里；对话框在视口里；标题不截断；同一个入口按钮里的字不被裁掉 */
  const geom = async (label) => {
    checks++;
    const r = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const found = [];
      if (document.scrollingElement.scrollWidth > vw + 1) found.push(`页面横向滚动 ${document.scrollingElement.scrollWidth}/${vw}`);
      const layers = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
      const layer = layers.at(-1);
      for (const b of (layer ?? document).querySelectorAll("button, a[href]")) {
        const rect = b.getBoundingClientRect();
        if (!rect.width || !rect.height || getComputedStyle(b).visibility === "hidden") continue;
        if (b.closest('[data-slot="tabs-list"], .overflow-x-auto, .overflow-auto, [data-ontology-graph]')) continue;
        if (rect.right > vw + 1 || rect.left < -1) found.push(`按钮出界「${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 20)}」`);
        if (layer && (rect.bottom > vh + 1 || rect.top < -1) && !b.closest('[data-slot="dialog-body"]') && !b.closest(".overflow-y-auto")) found.push(`对话框按钮在视口外「${(b.textContent || "").trim().slice(0, 20)}」`);
      }
      for (const l of layers) {
        const rr = l.getBoundingClientRect();
        if (rr.right > vw + 1 || rr.left < -1 || rr.bottom > vh + 1 || rr.top < -1) found.push("对话框出界");
      }
      for (const h of document.querySelectorAll("h1, h2, h3")) if (h.getBoundingClientRect().width && h.scrollWidth > h.clientWidth + 1 && !h.title) found.push(`标题被截断「${h.textContent.slice(0, 20)}」`);
      for (const b of document.querySelectorAll("[data-ontology-scratch]")) {
        const rect = b.getBoundingClientRect();
        if (!rect.width) continue;
        if (b.scrollWidth > b.clientWidth + 1) found.push(`「从零搭建」入口的字被截断（${b.scrollWidth}/${b.clientWidth}）`);
        for (const s of b.querySelectorAll("span")) if (s.scrollWidth > s.clientWidth + 1 && getComputedStyle(s).overflow === "hidden") found.push("「从零搭建」入口的说明被截断");
      }
      return [...new Set(found)];
    });
    for (const x of r) errors.push(`[几何 ${LANG} ${label}] ${x}`);
    await langCheck(label);
  };
  const allViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      await geom(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  const convoViewports = async (name, prepare) => {
    for (const v of VIEWPORTS) {
      await page.setViewportSize({ width: v.width, height: v.height });
      await page.waitForTimeout(300);
      if (prepare) await prepare(v);
      checks++;
      for (const b of await page.evaluate(geometry)) errors.push(`[会话几何 ${LANG} ${name} ${v.name}] ${b}`);
      await langCheck(`${name} ${v.name}`);
      await shot(`${name}-${v.name}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(150);
  };
  const sessionIdFromUrl = () => page.url().split("#/c/")[1]?.split(/[/?]/)[0] ?? "";
  const attach = async (file) => {
    await page.locator('input[type="file"]').first().setInputFiles(file);
    for (let i = 0; i < 100; i++) {
      const st = await page.locator('[data-composer-chip="attachment"]').last().getAttribute("data-attachment-status").catch(() => null);
      if (st === "done") break;
      await page.waitForTimeout(150);
    }
  };
  const send = async (text) => {
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    // 上一轮还没收尾（回答已经出来、运行还在结束）时等它结束，免得这条在收尾的间隙被吞掉
    const sid = page.url().split("#/c/")[1]?.split(/[/?]/)[0];
    if (sid) for (let i = 0; i < 100; i++) {
      const r = await api("GET", `/sessions/${sid}`).catch(() => null);
      if (!r?.body?.session?.activeRun) break;
      await page.waitForTimeout(200);
    }
    if (text !== undefined) await box.fill(text);
    await page.keyboard.press("Enter");
    // 发送失败（例如上一轮还占着会话）会弹提示、草稿留在输入框：记下来
    await page.waitForTimeout(300);
    const toast = await page.locator("[data-sonner-toast]").last().innerText({ timeout: 500 }).catch(() => "");
    if (toast && /失败|没能/.test(toast)) errors.push(`[发送「${String(text).slice(0, 12)}」] ${toast.replace(/\s+/g, " ").slice(0, 160)}`);
  };
  const lastApproval = () => page.locator("[data-approval]").last();
  const approve = async (hasText) => {
    const a = page.locator("[data-approval]").filter({ hasText }).last();
    await a.waitFor({ timeout: 60000 });
    return a;
  };
  /** 人做的：所有者同意个人信息、全部通过、发布（界面路径由首次使用旅程走查覆盖） */
  const ownerPublish = async (consent = []) => {
    for (const type of consent) await ok("POST", "/ontology/consents", { ontology: "core", type });
    const list = await ok("GET", "/ontology/core/changes");
    const ids = list.groups.flatMap((g) => g.items).filter((x) => x.mustReview && x.review?.verdict !== "approve").map((x) => x.id);
    if (ids.length) await ok("POST", "/ontology/core/changes/decide", { ids, verdict: "approve" });
    const cur = await ok("GET", "/ontology/core");
    return ok("POST", "/ontology/core/publish", { expectedDraftHash: cur.data.draftHash });
  };
  /** 首页预选的搭建标签（输入框里的「搭本体」）：等到它出来，读出标签、占位提示、预填与记下的搭建意图（含 target） */
  const landed = async () => {
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    const chip = page.locator('[data-composer-chip="build"][data-build-capability="ontology"]');
    await chip.waitFor({ timeout: 10000 });
    for (let i = 0; i < 30 && !(await box.inputValue()); i++) await page.waitForTimeout(200);
    // 搭建意图不再存本地存储（只交给首页一次）：读输入框标签上的搭建种类与对象
    const stored = await chip.evaluate((el) => {
      const target = Object.fromEntries([["id", el.dataset.buildTargetId], ["name", el.dataset.buildTargetName], ["layer", el.dataset.buildTargetLayer]].filter(([, v]) => v));
      return { kind: el.dataset.buildCapability, ...(Object.keys(target).length ? { target } : {}) };
    });
    return {
      url: page.url(),
      chip: (await chip.innerText()).trim(),
      remove: (await chip.locator("button").first().getAttribute("aria-label").catch(() => null)) ?? "",
      placeholder: (await box.getAttribute("placeholder")) ?? "",
      prefill: await box.inputValue(),
      stored,
    };
  };
  /** 不发、取消：点标签上的 × 清掉搭建，输入框清空（不然后面首页的提问会进搭建模式） */
  const cancelIntent = async () => {
    await page.locator('[data-composer-chip="build"] button').first().click();
    await page.locator('[data-composer-chip="build"]').waitFor({ state: "detached", timeout: 5000 });
    await page.locator("textarea[data-composer]").fill("");
    // 搭建意图不跨页面持久化：取消后刷新首页也不该再有标签
    await page.reload();
    await page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    if (await page.locator('[data-composer-chip="build"]').count()) errors.push(`[${LANG}] 取消搭建标签后刷新首页，搭建标签又回来了`);
  };
  const useWorkspace = async (id) => {
    await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), id);
    await page.goto(base + "/#/ontology");
    await page.reload();
  };

  // ---- 登录 ----
  await page.goto(base);
  await page.locator('input[type="email"]').fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/#\//, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(800);
  await page.evaluate((w) => localStorage.setItem("kumi-workspace", w), boot.workspace.id);

  const templateDialog = page.locator("[data-ontology-template-dialog]");
  await step("W1 本体空状态与模板对话框：「没有合适的模板」和模板一样显眼", { clicks: 2, decisions: 1 }, async () => {
    await page.goto(base + "/#/");
    await page.reload();
    await page.getByRole("button", { name: "本体", exact: true }).first().click();
    await page.waitForURL(/#\/ontology$/, { timeout: 10000 });
    await page.getByText("还没有本体").first().waitFor({ timeout: 10000 });
    // 空状态只有两个按钮：主按钮「新建本体」（Kumi 搭建模式），次要「用营销起步模板开始」（对话框里有「没有合适的模板」）
    const names = (await page.locator("main button:visible").allInnerTexts()).map((x) => x.trim());
    if (names.join("|") !== "新建本体|用营销起步模板开始") errors.push(`[W1] 空状态的按钮不对：${names.join(" | ")}`);
    await allViewports("W01-空状态");
    await page.locator("[data-ontology-start]").click();
    await templateDialog.waitFor({ timeout: 10000 });
    const scratch = templateDialog.locator("[data-ontology-scratch]");
    await scratch.waitFor({ timeout: 10000 });
    const text = await scratch.innerText();
    if (!/我的场景没有合适的模板 → 让 Kumi 从零搭建/.test(text)) errors.push(`[W1] 模板对话框的入口文字不对：${text}`);
    // 同样显眼：和模板卡一样宽（同一列）、一样的内边距与图标
    const [card, own] = await Promise.all([templateDialog.locator("[data-ontology-template]").first().boundingBox(), scratch.boundingBox()]);
    // 同样显眼：和模板卡同一套卡片样式（图标、标题、说明），至少和一张模板卡一样宽、字号一样
    const sameSize = await page.evaluate(() => {
      const a = document.querySelector("[data-ontology-template] .text-ui");
      const b = document.querySelector("[data-ontology-scratch] .text-ui");
      return !!a && !!b && getComputedStyle(a).fontSize === getComputedStyle(b).fontSize && getComputedStyle(a).fontWeight === getComputedStyle(b).fontWeight;
    });
    if (!card || !own || own.width < card.width - 1 || !sameSize) errors.push(`[W1] 入口没有模板卡显眼：${JSON.stringify({ card, own, sameSize })}`);
    await allViewports("W02-模板对话框-没有合适的模板", async () => scratch.scrollIntoViewIfNeeded());
  });

  let buildSid = "";
  // 报表时区与币种（第 1 步定的；用户也可以在本体设置里改）
  await ok("PATCH", "/ontology/core", { settings: { timezone: "Asia/Shanghai", currency: "CNY" } });
  await step("W2 点「没有合适的模板」→ 首页搭建意图（新建本体）+ 预填从零搭建；上传达人名单发出 → 会话在本体搭建模式里；第一句话说清 7 步，出第 1 步选择题", { clicks: 3, decisions: 2 }, async () => {
    await templateDialog.locator("[data-ontology-scratch]").click();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    // 回首页、不点名 Agent（会话属于 Kumi）
    await page.waitForURL((u) => /#\/(\?.*)?$/.test(u.hash || "#/") || u.hash === "", { timeout: 10000 });
    if (/agent=/.test(page.url())) errors.push(`[W2] 入口不该再点名 Agent：${page.url()}`);
    const kumiId = (await ok("GET", "/bootstrap")).assistant?.agentId;
    const homeAgent = await page.locator("[data-home-agent]").first().getAttribute("data-home-agent");
    if (!kumiId || homeAgent !== kumiId) errors.push(`[W2] 首页新会话应建在 Kumi 名下：${homeAgent} / ${kumiId}`);
    const l0 = await landed();
    if (l0.chip !== "搭本体" || l0.remove !== "取消「搭本体」") errors.push(`[W2] 输入框里应预选「搭本体」标签（× 取消「搭本体」）：${JSON.stringify(l0)}`);
    if (l0.placeholder !== "告诉 Kumi 你要分析什么，它会一步步问你") errors.push(`[W2] 选了搭本体时占位提示应是搭建说明：${l0.placeholder}`);
    if (l0.stored?.kind !== "ontology" || l0.stored?.target) errors.push(`[W2] 记下的搭建意图不对：${JSON.stringify(l0.stored)}`);
    const prefill = l0.prefill;
    if (prefill !== "我的场景没有合适的模板，带我从零搭建本体") errors.push(`[W2] 预填不对：${prefill}`);
    named.push(prefill);
    await attach(KOLS);
    await allViewports("W03-首页-搭建意图与预填从零搭建");
    await send();
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    buildSid = sessionIdFromUrl();
    const q = page.locator("[data-question]").last();
    await q.waitFor({ timeout: 60000 });
    const first = await page.locator("[data-transcript]").innerText();
    if (!/7 步/.test(first) || !/先问你 2 个选择题/.test(first)) errors.push("[W2] Kumi 第一句话没说清怎么一步步建");
    // 会话一建好就在本体搭建模式里（POST /sessions 带 build），不用 start_build
    const sess = await ok("GET", `/sessions/${buildSid}`);
    const b = sess.session?.build ?? sess.build;
    if (b?.kind !== "ontology" || !b?.active) errors.push(`[W2] 会话应在本体搭建模式里：${JSON.stringify(b)}`);
    if ((sess.session?.agentId ?? sess.agentId) !== kumiId) errors.push(`[W2] 搭建会话应属于 Kumi：${sess.session?.agentId ?? sess.agentId}`);
    if (startBuilds.length) errors.push(`[W2] 第一条消息不该再靠 start_build 进搭建：${startBuilds.join(" / ")}`);
    const p0 = buildPrompts[0];
    if (!p0 || !p0.kumi || !p0.mode || p0.tools.length) errors.push(`[W2] 搭建请求的系统提示 / 工具不对：${JSON.stringify(p0)}`);
    await page.goto(base + "/#/");
    await page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    if (await page.locator('[data-composer-chip="build"]').count()) errors.push("[W2] 发出后首页不该还预选着「搭本体」");
    await page.goto(base + `/#/c/${buildSid}`);
    await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
    // 页头：「正在搭建本体 · 第 N/5 步」+「结束搭建」；会话列表「搭建 · X」
    const badge = (await page.locator("[data-build-badge]").first().innerText({ timeout: 10000 })).trim();
    if (!/^正在搭建本体 · 第 [1-5]\/5 步$/.test(badge)) errors.push(`[W2] 页头搭建标签不对：${badge}`);
    const end = (await page.locator("[data-build-end]").first().innerText().catch(() => "")).trim();
    if (end !== "结束搭建") errors.push(`[W2] 页头没有「结束搭建」：${end}`);
    const listed = await page.locator("[data-session-build]").allTextContents();
    if (!listed.some((x) => /^搭建中$/.test(x.trim()))) errors.push(`[W2] 会话列表没有「搭建中」标签（UX 审查 #10）：${JSON.stringify(listed)}`);
    notes.push(`搭建页头：${badge}；会话列表：${listed.map((x) => x.trim()).join(" / ")}`);
    await convoViewports("W04-构建会话-第一句话与选择题", async () => q.scrollIntoViewIfNeeded());
    await q.locator("[data-accept-recommended]").click();
  });

  await step("W3 从达人名单长出「达人」→ 本体变更确认卡（联系人微信是个人信息）→ 允许执行", { clicks: 1, decisions: 1 }, async () => {
    const a = await approve("达人");
    const text = await a.innerText();
    notes.push(`达人的确认卡：${text.replace(/\s+/g, " ").slice(0, 200)}`);
    if (!/个人信息|所有者/.test(text)) errors.push(`[W3] 确认卡没标个人信息：${text.slice(0, 200)}`);
    await convoViewports("W05-构建会话-达人确认卡", async () => a.scrollIntoViewIfNeeded());
    await a.locator("[data-approval-allow]").click();
    await page.getByText("我从达人名单长出了「达人」", { exact: false }).first().waitFor({ timeout: 60000 });
    const transcript = await page.locator("[data-transcript]").innerText();
    if (!/从数据长出「达人」/.test(transcript)) errors.push("[W3] 会话步骤里没有「从数据长出「达人」」");
    await convoViewports("W06-构建会话-长出达人", async () => page.getByText("我从达人名单长出了「达人」", { exact: false }).first().scrollIntoViewIfNeeded());
  });

  await step("W4 所有者同意保存联系人微信、全部通过、发布 v1", { clicks: 3, decisions: 2 }, async () => {
    const r = await ownerPublish(["influencer"]);
    if (r.v !== 1) errors.push(`[W4] 应发布 v1：${r.v}`);
    await page.goto(base + "/#/ontology/core?tab=types");
    await page.locator('[data-ontology-type="influencer"]').first().waitFor({ timeout: 15000 });
    await allViewports("W07-类型-达人");
  });

  await step("W5 上传合作记录 → 用原来的文件导入达人 → 长出「合作」与关系 → 确认 → 发布 v2", { clicks: 4, decisions: 2 }, async () => {
    await page.goto(base + `/#/c/${buildSid}`);
    await page.locator("textarea[data-composer]").waitFor({ timeout: 15000 });
    await attach(COLLABS);
    await send("发布好了，合作记录也传上来了");
    const imp = await approve("达人名单");
    const it = await imp.innerText();
    if (!/6/.test(it)) errors.push(`[W5] 导入确认卡没写 6 行：${it.slice(0, 200)}`);
    await convoViewports("W08-构建会话-导入达人确认卡", async () => imp.scrollIntoViewIfNeeded());
    await imp.locator("[data-approval-allow]").click();
    const a = await approve("合作");
    await convoViewports("W09-构建会话-合作确认卡", async () => a.scrollIntoViewIfNeeded());
    await a.locator("[data-approval-allow]").click();
    await page.getByText("合作记录长出了「合作」", { exact: false }).first().waitFor({ timeout: 60000 });
    const reply = modelTexts.at(-1) ?? "";
    if (!/新增 6 位/.test(reply) || !/用的是你之前传的那份文件/.test(reply)) errors.push(`[W5] 达人没用原来的文件导入：${reply.slice(0, 120)}`);
    if (!/6 行里有 5 行/.test(reply)) errors.push(`[W5] 关系覆盖率不对：${reply.slice(0, 200)}`);
    await convoViewports("W10-构建会话-长出合作", async () => page.getByText("合作记录长出了「合作」", { exact: false }).first().scrollIntoViewIfNeeded());
    await ownerPublish();
  });

  await step("W6 接着定指标：导入合作记录 → 指标选择题（选项带上个月的数）→ 保存 → 基准问题 → 检查 → 发布 v3", { clicks: 4, decisions: 3 }, async () => {
    await send("发布了，接着定指标");
    const imp = await approve("合作记录");
    await imp.locator("[data-approval-allow]").click();
    const q = page.locator("[data-question]").last();
    await page.locator("[data-question]").filter({ hasText: "一次「效果」按什么算" }).last().waitFor({ timeout: 60000 });
    const qt = await q.innerText();
    notes.push(`指标选择题：${qt.replace(/\s+/g, " ").slice(0, 200)}`);
    if (!/上个月 = ¥2\.86 \/ 次互动/.test(qt)) errors.push(`[W6] 选项没带上个月的数：${qt.slice(0, 200)}`);
    await convoViewports("W11-构建会话-指标选择题", async () => q.scrollIntoViewIfNeeded());
    await q.locator("[data-accept-recommended]").click();
    const a = await approve("单次互动成本");
    await convoViewports("W12-构建会话-指标确认卡", async () => a.scrollIntoViewIfNeeded());
    await a.locator("[data-approval-allow]").click();
    await page.getByText("合作记录导好了", { exact: false }).first().waitFor({ timeout: 60000 });
    const reply = modelTexts.at(-1) ?? "";
    if (!/小红书 ¥2\.73/.test(reply) || !/B站 ¥3\.75/.test(reply)) errors.push(`[W6] 各平台的数不对：${reply.slice(0, 200)}`);
    await convoViewports("W13-构建会话-指标定好", async () => page.getByText("合作记录导好了", { exact: false }).first().scrollIntoViewIfNeeded());
    // ---- 页头搭建标签：悬停看全文（title），点开弹出完整进度，弹出层在视口里、文字不被裁 ----
    const trigger = page.locator("button[data-build-badge]").first();
    await trigger.waitFor({ timeout: 15000 });
    const badgeText = (await trigger.innerText()).trim();
    if (badgeText !== "正在搭建本体 · 第 5/5 步") errors.push(`[W6] 检查后页头标签应是第 5/5 步：${badgeText}`);
    const full = (await trigger.getAttribute("title")) ?? "";
    const line = full.split("\n")[0];
    if (!/第 \d+ 步 · .+ · 已决定 7/.test(line)) errors.push(`[W6] 页头进度的全文不对：${JSON.stringify(full)}`);
    notes.push(`页头进度全文：${JSON.stringify(full)}`);
    await convoViewports("W13a-构建会话-页头进度弹出层", async (v) => {
      await page.keyboard.press("Escape");
      const tb = await trigger.boundingBox();
      if (!tb || tb.x < -1 || tb.x + tb.width > v.width + 1) errors.push(`[W6 ${v.name}] 页头进度出了窗口：${JSON.stringify(tb)}`);
      const cut = await trigger.evaluate((el) => [...el.querySelectorAll("*")].some((s) => s.scrollWidth > s.clientWidth + 1 && getComputedStyle(s).overflow === "hidden"));
      if (cut && !full) errors.push(`[W6 ${v.name}] 页头进度截断了却没有悬停全文`);
      notes.push(`页头进度 ${v.name}：${cut ? "截断（悬停 / 点开看全文）" : "完整显示"}`);
      await trigger.click();
      const pop = page.locator("[data-build-progress-full]");
      await pop.waitFor({ timeout: 5000 });
      await page.waitForTimeout(400); // 等弹出动画结束再量、再截图
      const r = await pop.evaluate((el) => {
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, text: el.innerText, clipped: [...el.querySelectorAll("p")].some((p) => p.scrollWidth > p.clientWidth + 1) };
      });
      if (r.left < -1 || r.right > v.width + 1 || r.top < -1 || r.bottom > v.height + 1) errors.push(`[W6 ${v.name}] 进度弹出层出了视口：${JSON.stringify(r)}`);
      if (!r.text.includes(line)) errors.push(`[W6 ${v.name}] 进度弹出层没有完整进度：${r.text}`);
      if (r.clipped) errors.push(`[W6 ${v.name}] 进度弹出层里的字被裁掉`);
    });
    await page.keyboard.press("Escape");
    const r = await ownerPublish();
    if (r.v !== 3) errors.push(`[W6] 应发布 v3：${r.v}`);
    // 检查与发布都做完：会话退出搭建模式，页头「本体已发布 · 5/5」，没有「结束搭建」
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
    const done = (await page.locator("[data-build-badge]").first().innerText({ timeout: 10000 }).catch(() => "")).trim();
    if (done !== "本体已发布 · 5/5") errors.push(`[W6] 发布后页头应是「本体已发布 · 5/5」：${done}`);
    if (await page.locator("[data-build-end]").count()) errors.push("[W6] 发布后不该再有「结束搭建」");
    const sb = (await ok("GET", `/sessions/${buildSid}`)).session?.build;
    if (sb?.active || sb?.outcome !== "published") errors.push(`[W6] 发布后会话应退出搭建（published）：${JSON.stringify(sb)}`);
    await convoViewports("W13c-构建会话-本体已发布");
  });

  await step("W6b 公共本体概览按本体内容写：导入到 Kumi、数据来自上传的文件、没有 DTC 的平台和说法；新建 Agent 能改名（走查 8）", null, async () => {
    await page.goto(base + "/#/ontology/core");
    await page.reload();
    const hero = page.locator("[data-ontology-hero]");
    await hero.waitFor({ timeout: 15000 });
    const mode = await page.locator("[data-ontology-data-mode]").first().innerText().catch(() => "");
    if (mode !== "导入到 Kumi") errors.push(`[W6b] 数据状态应是「导入到 Kumi」：${mode}`);
    const access = page.locator("[data-ontology-data-access]");
    await access.waitFor({ timeout: 15000 });
    const at = await access.innerText();
    if (!/这套本体的数据来自你上传的文件/.test(at)) errors.push(`[W6b] 数据接入没写数据来自上传的文件：${at.slice(0, 200)}`);
    if (/Meta|Google Ads|Shopify|GA4/.test(at)) errors.push(`[W6b] 从零搭建的本体不该列 Meta 等平台：${at.slice(0, 200)}`);
    if (!(await access.locator("[data-ontology-upload-any]").count())) errors.push("[W6b] 数据接入没有上传入口");
    const all = await page.locator("[data-ontology-overview]").innerText();
    for (const w of ["广告活动", "ROAS", "双 11", "和平台对账", "指标算法"]) if (all.includes(w)) errors.push(`[W6b] 概览里出现了 DTC 文案「${w}」`);
    await allViewports("W14a-公共本体概览-从零搭建", async () => access.scrollIntoViewIfNeeded());
    // 发布后不用绑定：主按钮直接是「去问问题」，「管理」里只读「限定使用它的 Agent」
    const action = await page.locator("[data-ontology-hero-action]").getAttribute("data-ontology-hero-action").catch(() => null);
    if (action !== "ask") errors.push(`[W6b] 已发布后主按钮应是「去问问题」，实际 ${action}`);
    if (await page.getByText("绑定到 Agent", { exact: false }).count()) errors.push("[W6b] 本体页还出现「绑定到 Agent」");
    const scoped = await page.locator("[data-ontology-agents]").innerText().catch(() => "");
    if (!/限定使用它的 Agent/.test(scoped) || !/Kumi 不受限制/.test(scoped)) errors.push(`[W6b] 「管理」里应是只读的「限定使用它的 Agent」：${scoped.slice(0, 160)}`);
    await allViewports("W14b-概览-限定使用它的Agent", async () => page.locator("[data-ontology-agents]").scrollIntoViewIfNeeded());
  });

  await step("W6c 发布后接着改（Kumi 先回到本体搭建）：提问卡选项标题换行；本体页 ?open=pending / publish（旧链接 ?open=bind 不弹框）；验证规则标题与旧写法说明", null, async () => {
    await page.goto(base + `/#/c/${buildSid}`);
    await page.reload();
    // ---- 提问卡：选项标题很长时换行、不截断，三种宽度都读得全 ----
    await send("再确认一下数据范围");
    const q = page.locator("[data-question]").filter({ hasText: "这次先放进哪些数据" }).last();
    await q.waitFor({ timeout: 60000 });
    await convoViewports("W14d-构建会话-提问卡长选项换行", async (v) => {
      await q.scrollIntoViewIfNeeded();
      const titles = await q.locator("[data-option-title]").evaluateAll((els) =>
        els.map((el) => {
          const b = el.getBoundingClientRect();
          const card = el.closest("[data-question]").getBoundingClientRect();
          const cs = getComputedStyle(el);
          return { text: el.textContent, clipped: el.scrollWidth > el.clientWidth + 1 || cs.textOverflow === "ellipsis" || cs.whiteSpace === "nowrap", outside: b.right > card.right + 1 || b.left < card.left - 1, lines: Math.round(b.height / parseFloat(cs.lineHeight || "20")) };
        }),
      );
      if (titles.length < 2) errors.push(`[W6c ${v.name}] 提问卡选项标题没找到：${titles.length}`);
      for (const x of titles) {
        if (x.clipped) errors.push(`[W6c ${v.name}] 选项标题被截断：${x.text.slice(0, 30)}`);
        if (x.outside) errors.push(`[W6c ${v.name}] 选项标题出了卡片：${x.text.slice(0, 30)}`);
      }
      if (v.width === 420 && !titles.some((x) => x.lines >= 2)) errors.push(`[W6c 420] 长选项标题在 420 宽下应换行：${JSON.stringify(titles.map((x) => x.lines))}`);
    });
    await q.locator("[data-accept-recommended]").click();
    await page.getByText("数据范围按你选的来", { exact: false }).first().waitFor({ timeout: 60000 });
    // 发布后会话退出了搭建模式：Kumi 用 start_build 回到本体搭建，页头又是「正在搭建本体」
    if (!startBuilds.includes("再确认一下数据范围")) errors.push(`[W6c] 发布后接着改应先 start_build：${JSON.stringify(startBuilds)}`);
    const again = (await page.locator("[data-build-badge]").first().innerText().catch(() => "")).trim();
    if (!/^正在搭建本体 · 第 [1-5]\/5 步$/.test(again)) errors.push(`[W6c] 回到搭建后页头标签不对：${again}`);

    // ---- 草稿里加一条带标题的验证规则、一条旧写法转来的说明（legacy）：验证规则页签句子用标题、规则写在下面；说明标「旧写法，待处理」 ----
    await send("再加上曝光数和费用规则");
    const add = await approve("曝光数");
    await add.locator("[data-approval-allow]").click();
    await page.getByText("曝光数和「费用不能是负数」写进草稿了", { exact: false }).first().waitFor({ timeout: 60000 });
    // 旧写法转来的说明（legacy）：真实数据由读取时补全产生，这里直接写进草稿
    const cur = await ok("GET", "/ontology/core");
    await ok("PUT", "/ontology/core/draft", {
      expectedDraftHash: cur.data.draftHash,
      changes: [
        { op: "add", kind: "guidance", name: "test_rows_excluded", value: { name: "test_rows_excluded", text: "「路人甲」这类测试单不算进效果统计", on: "collaboration", legacy: true }, reason: "旧写法的验证规则" },
      ],
    });
    await page.goto(base + "/#/ontology/core?tab=constraints");
    await page.reload();
    const row = page.locator('[data-ontology-constraint="collab_cost_ok"]');
    await row.waitFor({ timeout: 15000 });
    const sentence = (await row.locator("[data-ontology-constraint-sentence]").innerText()).trim();
    if (sentence !== "费用不能是负数") errors.push(`[W6c] 验证规则句子应用标题：${sentence}`);
    const rule = (await row.locator("[data-ontology-constraint-rule]").innerText().catch(() => "")).trim();
    if (!/费用不能小于 0/.test(rule)) errors.push(`[W6c] 标题下面应写翻出来的规则：${JSON.stringify(rule)}`);
    if (await page.locator("[data-ontology-constraint-problem]").count()) errors.push("[W6c] 服务端补全后不该再有「写法不完整」的验证规则");
    const legacy = page.locator('[data-ontology-guidance-legacy="test_rows_excluded"]');
    await legacy.waitFor({ timeout: 10000 });
    if (!(await page.locator('[data-ontology-guidance="test_rows_excluded"]').getByText("旧写法，待处理").count())) errors.push("[W6c] 旧写法说明没标「旧写法，待处理」");
    if (!(await page.locator('[data-ontology-guidance-fix="test_rows_excluded"]').count())) errors.push("[W6c] 旧写法说明没有「让 Kumi 修正」入口");
    await allViewports("W14e-验证规则-标题与旧写法说明", async () => row.scrollIntoViewIfNeeded());
    await allViewports("W14f-验证规则-旧写法说明", async () => legacy.scrollIntoViewIfNeeded());

    // ---- ?open=：构建助手收尾给的链接，打开就做、做完从地址里去掉 ----
    // 第一种宽度按「新标签页打开链接」整页加载，其余按「在会话里点链接」页内跳转
    const openAt = async (open, v) => {
      await page.keyboard.press("Escape");
      if (v.name === "1280x800") await page.goto("about:blank");
      else {
        await page.goto(base + "/#/ontology");
        await page.locator("main").first().waitFor({ timeout: 15000 });
      }
      await page.goto(base + `/#/ontology/core?open=${open}`);
      await page.locator("[data-ontology-hero]").waitFor({ timeout: 15000 });
      for (let i = 0; i < 30 && page.url().includes("open="); i++) await page.waitForTimeout(100);
      if (page.url().includes("open=")) errors.push(`[W6c ${v.name}] ?open=${open} 做完没从地址里去掉：${page.url()}`);
    };
    await allViewports("W14g-本体页-旧链接open=bind", async (v) => {
      await page.goto(base + "/#/ontology/core?open=bind");
      await page.locator("[data-ontology-hero]").waitFor({ timeout: 15000 });
      if (await page.locator('[role="dialog"]').count()) errors.push(`[W6c ${v.name}] 旧链接 ?open=bind 不该再弹框`);
      void v;
    });
    // 所有者在会话里确认过的变更已经记为评审通过（§3.3「同一张卡，不叠加」）：待处理是空的，?open=pending 打开不出错即可
    const pendingNow = (await ok("GET", "/ontology/core/changes")).pending;
    if (pendingNow) errors.push(`[W6c] 会话里确认过的变更在「待处理」里还有 ${pendingNow} 条`);
    if (!pendingNow) await allViewports("W14h-本体页-open=pending-已无待处理", async (v) => {
      await openAt("pending", v);
      await page.locator("[data-ontology-hero]").waitFor({ timeout: 10000 });
      if (await page.locator("[data-ontology-changes-pending]").count()) errors.push(`[W6c ${v.name}] 没有待处理却显示了待处理`);
    });
    else await allViewports("W14h-本体页-open=pending", async (v) => {
      await openAt("pending", v);
      const sec = page.locator("[data-ontology-changes-pending]");
      await sec.waitFor({ timeout: 10000 });
      await page.waitForTimeout(900);
      const b = await sec.boundingBox();
      if (!b || b.y < -1 || b.y > v.height * 0.6) errors.push(`[W6c ${v.name}] ?open=pending 没把「待处理」滚到眼前：${JSON.stringify(b)}`);
    });
    // 「待处理」里通过（界面路径由首次使用旅程走查覆盖），再看 ?open=publish：能发布，发布检查提示旧写法待处理（不挡发布）
    {
      const list = await ok("GET", "/ontology/core/changes");
      const ids = list.groups.flatMap((g) => g.items).filter((x) => x.mustReview && x.review?.verdict !== "approve").map((x) => x.id);
      if (ids.length) await ok("POST", "/ontology/core/changes/decide", { ids, verdict: "approve" });
    }
    await allViewports("W14i-本体页-open=publish", async (v) => {
      await openAt("publish", v);
      const head = page.locator("[data-ontology-publish-headline]");
      await head.waitFor({ timeout: 15000 }).catch(() => errors.push(`[W6c ${v.name}] ?open=publish 没打开发布`));
      await page.waitForTimeout(400);
      const dlg = page.getByRole("dialog").last();
      const text = await dlg.innerText().catch(() => "");
      if (!/旧写法的规则/.test(text) || !/路人甲/.test(text)) errors.push(`[W6c ${v.name}] 发布检查没提示旧写法待处理：${text.replace(/\s+/g, " ").slice(0, 160)}`);
    });
    await page.keyboard.press("Escape");
  });

  await step("W6d 关系图：从零搭建的本体按关系排（达人在上、合作在下），数据都由团队维护时不上色、只写一句话，指标收进卡片", null, async () => {
    await page.goto(base + "/#/ontology/core?tab=links");
    await page.reload();
    await page.locator("[data-ontology-graph]").waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const card = (name) => [...document.querySelectorAll('[data-ontology-node-kind="type"]')].find((x) => (x.getAttribute("aria-label") ?? "").startsWith(`${name} · `));
      const [kol, collab] = [card("达人"), card("合作")];
      return {
        note: document.querySelector("[data-ontology-map-source-note]")?.textContent ?? "",
        bars: document.querySelectorAll("[data-ontology-node-bar]").length,
        capsules: document.querySelectorAll('[data-ontology-node-kind="metric"]').length,
        above: !!kol && !!collab && kol.querySelector("rect").getBoundingClientRect().bottom < collab.querySelector("rect").getBoundingClientRect().top,
        metrics: collab?.getAttribute("data-ontology-node-metrics") ?? "",
      };
    });
    if (!/数据都由团队维护/.test(r.note) || r.bars) errors.push(`[W6d] 只有一种来源时该只写一句话、不画色条：${r.note} / ${r.bars}`);
    if (r.capsules) errors.push(`[W6d] 只用到一个类型的指标该收进卡片，不画胶囊：${r.capsules}`);
    if (!r.above) errors.push("[W6d] 达人（一）应在合作（多）上面");
    if (!(Number(r.metrics) >= 1)) errors.push(`[W6d] 合作卡片该写指标数：${r.metrics}`);
    await allViewports("W13b-关系图", async (v) => {
      if (v.width < 768) {
        const radio = page.getByRole("radio").first();
        if ((await radio.getAttribute("aria-checked")) !== "true") await radio.click();
        await page.waitForTimeout(200);
      }
    });
  });

  let askSid = "";
  await step("W7 发布后不用绑定：概览「去问问题」打开 Kumi 新会话，问「上个月各平台达人的单次互动成本」，卡片带来源", { clicks: 3, decisions: 0 }, async () => {
    // W6c 往草稿里写了一条旧写法说明（有修改还没发布时主按钮是「检查并发布」）：先发布，回到「已发布」再看「去问问题」
    await ownerPublish();
    await page.goto(base + "/#/ontology/core");
    await page.reload();
    const action = await page.locator("[data-ontology-hero-action]").getAttribute("data-ontology-hero-action", { timeout: 15000 }).catch(() => null);
    if (action !== "ask") errors.push(`[W7] 已发布后主按钮应是「去问问题」，实际 ${action}`);
    await page.locator("[data-ontology-next-ask]").click();
    const box = page.locator("textarea[data-composer]");
    await box.waitFor({ timeout: 15000 });
    await box.fill("上个月各平台达人的单次互动成本");
    await page.keyboard.press("Enter");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    askSid = sessionIdFromUrl();
    const boot = await ok("GET", "/bootstrap");
    const sess = await ok("GET", `/sessions/${askSid}`);
    // 会话详情的 Agent 在 session 里（GET /sessions/:id 返回 { session, messages, runs }）
    const askAgent = sess.session?.agentId ?? sess.agentId;
    if (!boot.assistant?.agentId) errors.push("[W7] bootstrap 里没有 Kumi（assistant.agentId）");
    else if (askAgent !== boot.assistant.agentId) errors.push(`[W7] 去问问题应开 Kumi 的会话，实际 Agent ${askAgent}`);
    if ((sess.session?.build ?? null)?.active) errors.push(`[W7] 去问问题是日常问答，不该进搭建模式：${JSON.stringify(sess.session?.build)}`);
    const card = page.locator("[data-card]").first();
    await card.waitFor({ timeout: 60000 });
    await page.getByText("口径：合作费用 ÷ 互动数", { exact: false }).first().waitFor({ timeout: 60000 });
    if (await card.getByText("这些数字没有找到出处").count()) errors.push("[W7] 卡片降级为文字");
    const src = await card.locator("[data-card-source]").first().innerText();
    notes.push(`单次互动成本卡片来源：${src}`);
    if (!/单次互动成本 · 自有口径 v1 · 团队维护/.test(src)) errors.push(`[W7] 来源不对：${src}`);
    await convoViewports("W14-会话-单次互动成本卡片", async () => card.scrollIntoViewIfNeeded());
  });

  await step("W8 总览场景区「新建场景本体」→ 首页搭建意图 + 预填；「手动新建」对话框里的「让 Kumi 搭建」带上名字", null, async () => {
    await page.goto(base + "/#/ontology");
    await page.reload();
    const entry = page.locator("main [data-ontology-scratch]").first();
    await entry.waitFor({ timeout: 15000 });
    const label = (await entry.innerText()).trim();
    if (label !== "新建场景本体") errors.push(`[W8] 场景区入口文字不对：${label}`);
    await allViewports("W15-总览-场景区-新建场景本体", async () => entry.scrollIntoViewIfNeeded());
    await entry.click();
    const a = await landed();
    if (/agent=/.test(a.url) || !/^#\/(\?|$)/.test(new URL(a.url).hash || "#/")) errors.push(`[W8] 应回首页、不点名 Agent：${a.url}`);
    if (a.chip !== "搭本体 · 场景本体" || a.placeholder !== "告诉 Kumi 你要分析什么，它会一步步问你") errors.push(`[W8] 输入框应预选「搭本体」、占位提示是搭建说明：${JSON.stringify(a)}`);
    if (a.stored?.kind !== "ontology" || a.stored?.target?.layer !== "scenario") errors.push(`[W8] 新建场景本体的搭建意图应带 target.layer=scenario：${JSON.stringify(a.stored)}`);
    if (a.prefill !== "帮我新建一个场景本体，用来分析") errors.push(`[W8] 新建场景本体的预填不对：${a.prefill}`);
    // 交付截图：1280 与 420 宽的首页搭建意图 + 预填
    const entryOut = process.env.SCRATCH_ENTRY_OUT || "/tmp/kumi-single/s2";
    mkdirSync(entryOut, { recursive: true });
    for (const v of [{ w: 1280, h: 800, n: "1280" }, { w: 420, h: 860, n: "420" }]) {
      await page.setViewportSize({ width: v.w, height: v.h });
      await page.waitForTimeout(300);
      await geom(`W15b 首页搭建意图 ${v.n}`);
      const ib = await page.locator('[data-composer-chip="build"]').boundingBox();
      if (!ib || ib.x < -1 || ib.x + ib.width > v.w + 1) errors.push(`[W8 ${v.n}] 「搭本体」标签出了视口：${JSON.stringify(ib)}`);
      await page.screenshot({ path: join(entryOut, `scratch-01-新建场景本体-首页搭建意图-${v.n}.png`) });
      await shot(`W15b-首页-新建场景本体意图-${v.n}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await cancelIntent();
    // 「手动新建」对话框：填了名字再点「让 Kumi 搭建」，意图和预填带上名字
    await page.goto(base + "/#/ontology");
    await page.locator("[data-ontology-scenario-manual]").first().click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("[data-ontology-scratch]").waitFor({ timeout: 10000 });
    await dlg.getByRole("textbox").first().fill("达人营销复盘");
    await allViewports("W16-手动新建场景-让Kumi搭建");
    await dlg.locator("[data-ontology-scratch]").click();
    const b = await landed();
    if (b.prefill !== "帮我新建一个场景本体「达人营销复盘」，用来分析") errors.push(`[W8] 手动新建里「让 Kumi 搭建」的预填不对：${b.prefill}`);
    if (b.chip !== "搭本体 · 达人营销复盘" || b.stored?.target?.layer !== "scenario" || b.stored?.target?.name !== "达人营销复盘") errors.push(`[W8] 手动新建里「让 Kumi 搭建」的搭建意图应带名字：${JSON.stringify(b)}`);
    await cancelIntent();
    // 输入框「+」→「让 Kumi 搭」→「搭本体」：同一个标签，也能用 × 取消
    await page.getByRole("button", { name: /^添加附件、引用资产/ }).first().click();
    const opt = page.locator('[data-build-option="ontology"]');
    await opt.waitFor({ timeout: 5000 });
    if (!(await page.getByRole("menu").getByText("让 Kumi 搭", { exact: true }).count())) errors.push("[W8] 「+」菜单里没有「让 Kumi 搭」分组");
    await allViewports("W16b-首页加号-让Kumi搭", async () => {
      if (!(await opt.isVisible())) {
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: /^添加附件、引用资产/ }).first().click();
        await opt.waitFor({ timeout: 5000 });
      }
    });
    if (!(await opt.isVisible())) {
      await page.getByRole("button", { name: /^添加附件、引用资产/ }).first().click();
      await opt.waitFor({ timeout: 5000 });
    }
    await opt.click();
    const c = await landed();
    if (c.chip !== "搭本体" || c.placeholder !== "告诉 Kumi 你要分析什么，它会一步步问你") errors.push(`[W8] 「+」里选「搭本体」后标签 / 占位提示不对：${JSON.stringify(c)}`);
    await cancelIntent();
  });

  let xhsSid = "";
  await step("W9 没有数据包的平台：假「小红书」→ 同一个对话里建非标准读动作 → 从样本长出「小红书笔记」→ 发布 → Kumi 实时查询", null, async () => {
    await page.goto(base + `/#/c/${buildSid}`);
    await send("我们还在小红书上发笔记，没有现成的数据包，也想放进本体");
    const integ = await approve("小红书");
    if (!startBuilds.some((x) => /数据包/.test(x))) errors.push(`[W9] 发布后接平台应先 start_build 回到本体搭建：${JSON.stringify(startBuilds)}`);
    await convoViewports("W17-构建会话-建小红书集成", async () => integ.scrollIntoViewIfNeeded());
    await integ.locator("[data-approval-allow]").click();
    await page.getByText("好了回我「连好了」", { exact: false }).first().waitFor({ timeout: 60000 });
    // 用户在集成页面填令牌、发布（集成走查覆盖，这里用接口）
    const list = (await ok("GET", "/bootstrap")).resources.filter((r) => r.kind === "integration");
    const x = list.find((r) => r.name === "小红书");
    const full = await ok("GET", `/resources/${x.id}`);
    await ok("PUT", `/resources/${x.id}`, { kind: "integration", name: full.name, data: full.data, secret: JSON.stringify({ token: XHS_TOKEN }) });
    await ok("PUT", `/resources/${x.id}`, { kind: "integration", name: full.name, data: { ...full.data, status: "ready" } });
    await send("连好了，也发布了");
    const a = await approve("小红书笔记");
    await convoViewports("W18-构建会话-小红书笔记确认卡", async () => a.scrollIntoViewIfNeeded());
    await a.locator("[data-approval-allow]").click();
    await page.getByText("「小红书笔记」长出来了", { exact: false }).first().waitFor({ timeout: 60000 });
    if (!/游标/.test(modelTexts.at(-1) ?? "")) errors.push(`[W9] 没给分页建议：${modelTexts.at(-1)}`);
    await ownerPublish();
    // 发布后直接在首页问 Kumi（不用建 Agent、不用绑定）
    await page.goto(base + "/#/");
    await page.reload();
    xhsCalls = 0;
    await send("我们发过哪些小红书笔记？");
    await page.waitForURL(/#\/c\//, { timeout: 15000 });
    xhsSid = sessionIdFromUrl();
    if ((await ok("GET", `/sessions/${xhsSid}`)).session?.build?.active) errors.push("[W9] 首页提问不该进搭建模式（搭建意图没清掉？）");
    await page.getByText("实时查到", { exact: false }).first().waitFor({ timeout: 60000 });
    if (!/实时查到 5 篇/.test(modelTexts.at(-1) ?? "")) errors.push(`[W9] 实时查询没取全：${modelTexts.at(-1)}`);
    if (xhsCalls < 3) errors.push(`[W9] 没按游标翻页：${xhsCalls} 次`);
    await convoViewports("W19-会话-小红书笔记实时查询");
  });

  // 中文工作空间里起的名字（类型、属性、指标、会话标题、提问卡）：英文界面照样显示，算用户内容
  try {
    const core = (await ok("GET", "/ontology/core")).data.published;
    for (const ty of core.types) named.push(ty.title, ...ty.properties.map((p) => p.title), ty.description, ...ty.properties.map((p) => p.description));
    for (const m of [...core.metrics, ...core.measures]) named.push(m.title, m.description);
    for (const x of (await ok("GET", "/bootstrap")).sessions ?? []) if (x.title) named.push(x.title, x.title.slice(0, 8));
    const b = (await ok("GET", `/sessions/${buildSid}`)).messages ?? [];
    for (const m of b) for (const c of m.data?.content ?? []) if (c.type === "toolCall" && c.name === "ask_user") named.push(c.arguments?.title, ...Object.values(c.arguments?.form?.properties ?? {}).flatMap((f) => [f.title, f["x-kumi-reason"], ...(f.oneOf ?? []).flatMap((o) => [o.title, o.description])]));
    named.push(...Object.values(W6C_TEXT), "曝光数", "费用不能是负数", "合作费用不能是负数", "「路人甲」这类测试单不算进效果统计", "再确认一下数据范围", "再加上曝光数和费用规则", "好的，数据范围按你选的来。", "曝光数和「费用不能是负数」写进草稿了，请在「待处理」里通过。", "先定范围", "达人", "合作", "所", "达", "笔", "这套本体主要回答什么", "数据在哪", "达人名单怎么建", "合作记录怎么建", "合作怎么对到达人", "单次互动成本按什么算", "基准问题", "按推荐", "公共本体", "笔记分析", "小红书", "我们发过哪些小红书笔记？", "发布好了，合作记录也传上来了", "发布了，接着定指标", "连好了，也发布了", "我们还在小红书上发笔记，没有现成的数据包，也想放进本体", "上个月各平台达人的单次互动成本", "小红书上粉丝最多的达人是谁", "中秋礼盒合作了哪些达人");
  } catch (e) {
    errors.push("[en] 读名字失败：" + e.message);
  }
  // =========================== en / ja ===========================
  for (const lang of ["en", "ja"]) {
    LANG = lang;
    await step(`${lang} 空状态、模板对话框、新建场景、首页搭建意图、搭建会话、问答卡片`, null, async () => {
      await page.evaluate(async (l) => {
        await fetch("/api/auth/locale", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ locale: l }) });
        localStorage.setItem("kumi-locale", l);
      }, lang);
      await useWorkspace(emptyWsId);
      await page.locator("[data-ontology-start]").waitFor({ timeout: 15000 });
      await allViewports("L01-空状态");
      await page.locator("[data-ontology-start]").click();
      await templateDialog.locator("[data-ontology-scratch]").waitFor({ timeout: 10000 });
      await allViewports("L02-模板对话框", async () => templateDialog.locator("[data-ontology-scratch]").scrollIntoViewIfNeeded());
      await page.keyboard.press("Escape");
      await useWorkspace(boot.workspace.id);
      await page.locator("main [data-ontology-scratch]").first().waitFor({ timeout: 15000 });
      await page.locator("[data-ontology-scenario-manual]").first().click();
      await page.getByRole("dialog").locator("[data-ontology-scratch]").waitFor({ timeout: 10000 });
      await allViewports("L03-新建场景");
      await page.keyboard.press("Escape");
      // 场景区「新建场景本体」→ 首页搭建意图跟随界面语言
      await page.locator("main [data-ontology-scratch]").first().click();
      const l = await landed();
      const want = lang === "en" ? { chip: "Build an ontology · Scenario ontology", remove: "Remove “Build an ontology”" } : { chip: "オントロジーを作る · シナリオ別オントロジー", remove: "「オントロジーを作る」を外す" };
      if (l.chip !== want.chip || l.remove !== want.remove) errors.push(`[${lang}] 首页搭建标签：${JSON.stringify({ chip: l.chip, remove: l.remove })}，应为 ${JSON.stringify(want)}`);
      if (/[一-鿿]/.test(l.placeholder) && lang === "en") errors.push(`[${lang}] 搭建占位提示没翻译：${l.placeholder}`);
      named.push(l.prefill);
      await allViewports("L03b-首页搭建意图");
      await cancelIntent();
      await page.goto(base + `/#/c/${buildSid}`);
      await page.reload();
      await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
      // 页头标签跟随界面语言：W9 发布后会话退出搭建（本体已发布 · 5/5）
      const badgeText = (await page.locator("[data-build-badge]").first().innerText().catch(() => "")).trim();
      const wantBadge = lang === "en" ? "Ontology published · 5/5" : "オントロジーを公開しました · 5/5";
      if (badgeText !== wantBadge) errors.push(`[${lang}] 搭建会话页头标签：${JSON.stringify(badgeText)}，应为 ${JSON.stringify(wantBadge)}`);
      await convoViewports("L04-构建会话", async () => page.locator("[data-approval], [data-question-done]").last().scrollIntoViewIfNeeded());
      await page.goto(base + `/#/c/${askSid}`);
      await page.reload();
      await page.locator("[data-card]").first().waitFor({ timeout: 15000 });
      await convoViewports("L05-问答卡片", async () => page.locator("[data-card]").last().scrollIntoViewIfNeeded());
    });
  }
} finally {
  await browser?.close();
  server.kill();
  model.close();
  xhs.close();
}
if (/wx_mei01|wx_qiang/.test(logs)) errors.push("服务器日志里有未打码的联系人微信");
const clicks = journeyLog.reduce((n, x) => n + x.clicks, 0);
const decisions = journeyLog.reduce((n, x) => n + x.decisions, 0);
writeFileSync(join(out, "result.json"), JSON.stringify({ shots, checks, errors, notes, journey: journeyLog, clicks, decisions }, null, 2));
writeFileSync(join(out, "server.log"), logs);
console.log(`从零搭建 ${journeyLog.length} 步（点击约 ${clicks} 次、决定 ${decisions} 个）；截图 ${shots} 张，几何检查 ${checks} 组：${out}`);
for (const n of notes) console.log("  · " + n);
if (errors.length) {
  console.log(`问题 ${errors.length} 个：\n` + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}
console.log("走查通过");
process.exit(0);
