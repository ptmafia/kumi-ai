// 交互卡片走查（docs/superpowers/specs/2026-10-08-interactive-ui-design.md §13.3）：在临时数据目录上启动生产构建，
// 模型是脚本里起的假 OpenAI 兼容服务（按用户消息里的标记决定调什么工具），平台是本地假服务（报表、邮件列表、发信 / 建广告接口）。
//   1. 一个包含全部卡片类型的会话：12 列表格、8 个系列的折线、堆叠柱、12 项对比、50 条清单、排期、变更前后、长文案的 Meta 广告、
//      超限的 Google 广告、长 HTML 邮件、通用帖子、数字对不上出处的降级卡片、环形图；右侧分栏开 / 关；
//   2. 带预览与可编辑字段的确认卡（邮件、Meta、Google）：改了主题再执行，平台收到的是改后的值；
//   3. 卡片动作（选两个版本、打星、批注后点按钮 → 模型收到 <card_action>）、存为资产；
//   3b. 提问卡（7 个字段的表单）：填写后提交 → 模型拿到值，收起成「你的回答」；跳过；1280×640 下「提交」吸底可点；
//   3c. 评审单（区段 review）：在卡片上发起评审（对话框选评审人，关掉「接着改」）→ 评审人（查看者）在评审页逐项提交 →
//       自动关闭、会话里出现「评审结论」；模型调 start_review → 确认卡里改说明后执行 → 发起人在评审页提前结束 →
//       以发起人身份接着运行（模型收到 <review_result>）；评审页、确认卡、评审结论都在三种语言、三种视口下做几何检查并截图；
//   3d. 第二轮走查的修正：没有沙箱时 read_attachment 读 CSV 附件、降级卡片被同标题的卡片取代后收起成一行（可展开）、
//       侧栏「等你处理 N」与运行状态条同一个词和数；
//   4. 在 1280×800、1280×640 与窄屏（390×844）、中英日三种语言下做几何检查并截图：
//      页面与正文列不横向滚动；卡片在正文列内；卡片里的文字不被裁掉（只有带 title 的 truncate 单行可以省略）；
//      图表宽度等于容器、图例不溢出；1280×640 下确认卡的主按钮在卡片比视口高时仍可点（吸底）。
//      回复下面的操作行不出窗口与正文列、按钮不用滑动就整个看得见（另在 420×860 与 1280×800 × 中英日各查一次并截图）。
// 用法：npm run build && node scripts/cards-walkthrough.mjs
// 环境变量：CHROME_PATH（默认 macOS Chrome）、CARDS_WALK_OUT（默认 /tmp/kumi-cards-walkthrough/<时间戳>）
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { stripReminder, walkthroughEnv } from "./walkthrough-env.mjs";
import { geometry } from "./walkthrough-geometry.mjs";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (!existsSync("dist/server.js")) throw new Error("先运行 npm run build");
const out = process.env.CARDS_WALK_OUT || join("/tmp/kumi-cards-walkthrough", new Date().toISOString().replace(/[:.]/g, "-"));
mkdirSync(out, { recursive: true });

// ---- 假平台 ---------------------------------------------------------------------------------
const CHANNELS = ["Meta", "Google 搜索", "LINE", "TikTok", "小红书", "Yahoo!", "邮件", "联盟广告", "X", "YouTube", "Pinterest", "其他"];
const SERIES = ["Meta", "Google", "LINE", "TikTok", "小红书", "Yahoo", "邮件", "联盟"];
const report = {
  currency: "JPY",
  totals: { spend: 1234567, revenue: 4938268, clicks: 18320, impressions: 932100, conversions: 812 },
  previous: { spend: 1100000, revenue: 4100000, clicks: 16100, impressions: 880000, conversions: 760 },
  rows: CHANNELS.map((name, i) => ({ name, metrics: { spend: 100000 + i * 7919, impressions: 50000 + i * 3511, clicks: 1200 + i * 97, ctr: Number((0.012 + i * 0.0011).toFixed(4)), cpc: 80 + i * 3, conversions: 40 + i * 5, cpa: 2500 + i * 111, roas: Number((2.1 + i * 0.13).toFixed(2)), revenue: 210000 + i * 15000, frequency: Number((1.3 + i * 0.07).toFixed(2)), reach: 30000 + i * 2100 }, landing: `https://example.com/landing/${encodeURIComponent(name)}/super-long-path-segment-that-should-wrap-instead-of-overflowing?utm_source=${i}&utm_campaign=autumn_sale_2026` })),
  daily: Array.from({ length: 14 }, (_, d) => ({ day: new Date(Date.UTC(2026, 8, 24 + d)).toISOString().slice(0, 10), ...Object.fromEntries(SERIES.map((s, k) => [s, 1000 + ((d * 37 + k * 211) % 900) + k * 120])) })),
};
const sent = { email: [], meta: [], google: [] };
const platform = createHttp((req, res) => {
  const u = new URL(req.url, "http://x");
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = (status, v) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (u.pathname === "/mk/report") return json(200, report);
    if (u.pathname === "/mk/lists/main") return json(200, { id: "main", member_count: 48210 });
    if (u.pathname === "/mk/campaigns/c1") return json(200, { id: "c1", name: "秋季大促", daily_budget: 50000 });
    if (u.pathname === "/mk/campaigns" && req.method === "POST") {
      sent.email.push(JSON.parse(body));
      return json(200, { id: "cmp_1", status: "scheduled" });
    }
    if (u.pathname === "/mk/ads" && req.method === "POST") {
      sent.meta.push(JSON.parse(body));
      return json(200, { id: "ad_1" });
    }
    if (u.pathname === "/mk/rsa" && req.method === "POST") {
      sent.google.push(JSON.parse(body));
      return json(200, { resourceName: "customers/1/adGroupAds/2" });
    }
    json(404, { error: "not found" });
  });
});
await new Promise((r) => platform.listen(0, "127.0.0.1", r));
const PLATFORM = `http://127.0.0.1:${platform.address().port}/mk`;

// ---- 卡片规格（引用 call_report 的结果） ---------------------------------------------------------
const R = (p) => ({ $ref: `call_report#${p}` });
const LONG_META = "秋季大促开始啦！全场满 300 减 80，新客首单再送 50 元无门槛券。活动只到 10 月 15 日，库存有限先到先得。".repeat(3);
const LONG_HTML = `<!doctype html><html><body style="font-family:sans-serif;margin:0"><table width="100%" style="max-width:600px;margin:auto"><tr><td><h1>秋季大促 · 满 300 减 80</h1><img src="https://cdn.example.com/banner.png" width="600" alt="banner"><p>${"亲爱的会员，感谢一直以来的支持。本次活动覆盖全场商品，叠加会员折扣后最低五折。".repeat(12)}</p><a href="https://example.com/very/long/url/that/should/not/overflow/the/card/at/all?utm_source=newsletter&utm_medium=email&utm_campaign=autumn">立即选购</a><p style="font-size:12px;color:#888">如不想再收到此类邮件，可 <a href="{{unsubscribe}}">退订</a>。</p></td></tr></table><script>alert('不应执行')</script></body></html>`;
const CARDS_1 = [
  { type: "kpi", title: "近 7 天投放概览", subtitle: "10/1–10/7 · 对比前 7 天 · JPY", data: { items: [
    { label: "花费", value: R("/totals/spend"), unit: "currency:JPY", compare: { value: R("/previous/spend"), label: "前 7 天" }, goodWhen: "down" },
    { label: "收入", value: R("/totals/revenue"), unit: "currency:JPY", compare: { value: R("/previous/revenue"), label: "前 7 天" }, goodWhen: "up" },
    { label: "ROAS", value: { $calc: { op: "ratio", args: [R("/totals/revenue"), R("/totals/spend")] } } },
    { label: "CTR", value: { $calc: { op: "ratio", args: [R("/totals/clicks"), R("/totals/impressions")] } }, unit: "percent", compare: { value: { $calc: { op: "ratio", args: [R("/previous/clicks"), R("/previous/impressions")] } }, label: "前 7 天" }, goodWhen: "up" },
    { label: "转化", value: R("/totals/conversions"), compare: { value: R("/previous/conversions"), label: "前 7 天" }, goodWhen: "up" },
    { label: "CPA", value: { $calc: { op: "ratio", args: [R("/totals/spend"), R("/totals/conversions")] } }, unit: "currency:JPY" },
  ] }, sources: [{ stepId: "call_report" }], actions: [{ id: "why", label: "为什么 CPA 上涨", kind: "reply" }] },
  { type: "table", title: "渠道明细（12 列）", data: { select: "multi", columns: [
    { key: "name", label: "渠道", type: "text", priority: 1 }, { key: "spend", label: "花费", type: "currency", unit: "currency:JPY", priority: 1 }, { key: "impressions", label: "展示", type: "number" }, { key: "clicks", label: "点击", type: "number" },
    { key: "ctr", label: "CTR", type: "percent", priority: 1 }, { key: "cpc", label: "CPC", type: "currency", unit: "currency:JPY" }, { key: "conversions", label: "转化", type: "number", priority: 1 }, { key: "cpa", label: "CPA", type: "currency", unit: "currency:JPY", priority: 1 },
    { key: "roas", label: "ROAS", type: "number", priority: 1 }, { key: "revenue", label: "收入", type: "currency", unit: "currency:JPY", priority: 3 }, { key: "reach", label: "覆盖人数", type: "number", priority: 3 }, { key: "landing", label: "落地页", type: "link", priority: 3 },
  ], rows: { $ref: "call_report#/rows", map: { name: "/name", spend: "/metrics/spend", impressions: "/metrics/impressions", clicks: "/metrics/clicks", ctr: "/metrics/ctr", cpc: "/metrics/cpc", conversions: "/metrics/conversions", cpa: "/metrics/cpa", roas: "/metrics/roas", revenue: "/metrics/revenue", reach: "/metrics/reach", landing: "/landing" } } }, actions: [{ id: "dig", label: "分析选中的渠道", kind: "reply", requires: "selection", style: "primary" }] },
  { type: "chart", title: "每日花费趋势（8 个渠道）", subtitle: "JPY", data: { kind: "line", x: { key: "day", label: "日期", type: "time" }, series: SERIES.map((s) => ({ key: s, label: s })), rows: R("/daily"), unit: "currency:JPY" } },
  { type: "chart", title: "每日花费构成", data: { kind: "stacked_bar", x: { key: "day", label: "日期", type: "time" }, series: SERIES.slice(0, 4).map((s) => ({ key: s, label: s })), rows: R("/daily") } },
  { type: "compare", title: "12 版标题，选 2–3 版", data: { select: "multi", score: "stars", items: Array.from({ length: 12 }, (_, i) => ({ id: `v${i + 1}`, title: `版本 ${i + 1}${i === 0 ? "：一个非常非常长的版本标题，用来检查卡片里标题能不能正常换行而不是被截断或撑出卡片" : ""}`, body: i === 1 ? "**主打满减**。" + "这一版强调满 300 减 80 的力度，适合价格敏感的人群，文案更直接。".repeat(8) + "\n\n链接：https://example.com/a/really/long/url/without/any/spaces/that/must/wrap/inside/the/compare/card" : `第 ${i + 1} 版文案：秋季大促满 300 减 80，新客首单立减 50。`, meta: [{ label: "字数", value: String(20 + i) }, { label: "渠道", value: i % 2 ? "Meta" : "Google" }], tags: i % 3 === 0 ? ["促销", "新客"] : ["品牌"] })) }, actions: [{ id: "use", label: "用选中的版本", kind: "reply", style: "primary", requires: "selection" }, { id: "keep", label: "存起来", kind: "save" }] },
  { type: "checklist", title: "落地页问题清单（50 条）", data: { items: Array.from({ length: 50 }, (_, i) => ({ id: String(i + 1), text: i === 0 ? "首屏没有主行动按钮，用户需要向下滚动两屏才能看到「立即购买」，移动端尤其明显，建议把按钮移到首屏" : `第 ${i + 1} 个问题：图片缺少 alt 文本`, detail: i % 5 === 0 ? "影响无障碍与 SEO：https://developers.google.com/search/docs/appearance/google-images?hl=zh-cn#use-descriptive-alt-text" : undefined, severity: ["high", "medium", "low"][i % 3] })) }, actions: [{ id: "fix", label: "按采纳的改", kind: "reply", style: "primary" }] },
  { type: "timeline", title: "秋季大促排期", data: { items: [
    { id: "1", start: "2026-10-01", end: "2026-10-05", title: "预热：社媒种草与 KOL 合作", channel: "小红书", status: "进行中" },
    { id: "2", start: "2026-10-06", end: "2026-10-10", title: "主推：全渠道投放", channel: "Meta / Google", status: "待开始" },
    { id: "3", start: "2026-10-11", end: "2026-10-15", title: "返场：邮件召回与再营销", channel: "邮件", status: "待开始" },
  ] } },
  { type: "diff", title: "预算调整", sources: [{ stepId: "call_report" }], data: { rows: [
    { label: "Meta 日预算", before: 100000, after: 120000, unit: "currency:JPY" },
    { label: "出价策略", before: "最低成本", after: "目标 CPA（2,500 日元）" },
    { label: "投放时段", before: "全天", after: "9:00–23:00" },
  ] } },
];
const CARDS_2 = [
  { type: "meta_ad", title: "Meta 广告预览", data: { pageName: "Kumi 旗舰店（官方）", placement: "feed", primaryText: LONG_META, headline: "满 300 减 80 · 只到 10 月 15 日，库存有限先到先得", description: "新客首单再送 50 元券，叠加会员折扣", media: [{ url: "https://cdn.example.com/meta-1.png" }, { url: "https://cdn.example.com/meta-2.png" }], cta: "SHOP_NOW", linkUrl: "https://example.com/autumn?utm_source=meta&utm_campaign=autumn_sale_2026_very_long_campaign_name", displayUrl: "example.com" } },
  { type: "google_ad", title: "Google 搜索广告（含超长标题）", data: { type: "responsive_search", headlines: ["秋季大促满三百减八十元限时三天抓紧", "新客首单立减五十", "官方旗舰店", "Autumn Sale Up To 50% Off Everything Today", "包邮"], descriptions: ["全场满 300 减 80，新客首单再送 50 元无门槛券，活动只到 10 月 15 日，库存有限先到先得，快来选购吧。", "官方正品保障，七天无理由退换。"], finalUrl: "https://example.com/autumn", path1: "秋季大促", path2: "满减" } },
  { type: "email", title: "会员召回邮件", data: { fromName: "Kumi 会员中心", fromAddress: "members@news.example.com", subject: "【秋季大促】满 300 减 80 只剩最后 3 天，你的专属券还没用：新客首单再送 50 元", preheader: "叠加会员折扣最低五折，库存有限先到先得", html: LONG_HTML, text: "秋季大促满 300 减 80。退订请回复 TD。", recipients: R("/totals/conversions"), sendAt: "2026-10-10T09:00:00+09:00" }, sources: [{ stepId: "call_report" }] },
  { type: "channel_post", title: "LINE 推送", data: { platform: "LINE 官方账号", account: "@kumi_official_store_with_a_long_name", text: "秋季大促开始啦！\n全场满 300 减 80，点击下方链接领取专属券 👉 https://example.com/line/coupon/very-long-link-that-must-wrap", media: [{ url: "https://cdn.example.com/line.png" }], link: "https://example.com/line", scheduledAt: "2026-10-06T12:00:00+09:00" } },
  { type: "kpi", title: "没有出处的数字（应降级为文字）", data: { items: [{ label: "收入", value: 99999999 }, { label: "转化", value: 1234 }] } },
  // 第三轮真实模型走查：声明了 CPA 列却一个值都没给——工具结果告诉模型，界面不显示这一列
  { type: "table", title: "各渠道投放明细（CPA 没给）", data: { columns: [{ key: "name", label: "渠道", type: "text" }, { key: "spend", label: "花费", type: "currency", unit: "currency:JPY" }, { key: "cpa", label: "CPA", type: "currency", unit: "currency:JPY" }], rows: { $ref: "call_report#/rows", map: { name: "/name", spend: "/metrics/spend" } } } },
  { type: "chart", title: "花费占比", data: { kind: "donut", x: { key: "name", label: "渠道", type: "category" }, series: [{ key: "spend", label: "花费" }], rows: { $ref: "call_report#/rows", map: { name: "/name", spend: "/metrics/spend" } } } },
];
const ARTIFACT = `<!doctype html><html><body><h1>投放周报</h1><p>${"内容".repeat(200)}</p></body></html>`;

// 一张多字段的提问表单（7 个字段：按钮组、金额、日期、多选、多行、开关、长说明）
const QUESTION = {
  title: "双十一活动有几个关键信息要你确认一下，确认后我再写 brief 并分配各渠道的预算",
  description: "这些决定预算怎么在渠道之间分、文案往哪个方向写。能推断的我已经预填了，只改不对的地方即可。".repeat(2),
  form: {
    type: "object",
    properties: {
      goal: { type: "string", title: "目标", oneOf: [{ const: "acquire", title: "拉新" }, { const: "convert", title: "转化" }, { const: "brand", title: "品牌" }], "x-kumi-widget": "choice", default: "convert" },
      budget: { type: "number", title: "总预算", minimum: 1000, "x-kumi-unit": "currency:CNY", default: 50000 },
      start: { type: "string", title: "开始日期", format: "date" },
      channels: { type: "array", title: "渠道", items: { oneOf: [{ const: "meta", title: "Meta" }, { const: "google", title: "Google" }, { const: "email", title: "邮件" }, { const: "line", title: "LINE" }] }, minItems: 1, default: ["meta", "google"] },
      audience: { type: "string", title: "目标人群", "x-kumi-widget": "textarea", default: "25–40 岁、一二线城市、近 90 天浏览过但没有下单的用户" },
      rush: { type: "boolean", title: "需要加急上线" },
      // 第三轮真实模型走查：模型自己在标题里写了「（可选）」，界面不能再加一个
      banned: { type: "string", title: "禁用词 / 品牌要求（可选）", description: "例如不能出现「最」「第一」；品牌色只能用深蓝", maxLength: 500 },
    },
    required: ["goal", "budget", "channels"],
  },
};

const REVIEW_CARD = {
  type: "compare",
  title: "双十一主标题 · 三版",
  data: {
    items: [
      { id: "v1", title: "版本 1 · 主打折扣", body: "全场满 300 减 80，新客首单再减 50。**只到 11 月 11 日**。" },
      { id: "v2", title: "版本 2 · 主打品质", body: "官方旗舰店正品保障，七天无理由退换，" + "品质看得见。".repeat(6) },
      { id: "v3", title: "版本 3 · 紧迫感", body: "最后 72 小时！错过再等一年。" },
    ],
    select: "single",
    score: "stars",
  },
  actions: [{ id: "rv", label: "请同事评审", kind: "review" }, { id: "use", label: "用选中的版本", kind: "reply", style: "primary", requires: "selection" }],
};

// ---- 假模型 -------------------------------------------------------------------------------------
const bodies = [];
// 去掉请求末尾的回复语言提醒（只在请求里，不是用户说的话）
const textOf = (m) => stripReminder(typeof m?.content === "string" ? m.content : (m?.content ?? []).map((c) => c.text ?? "").join(""));
const pick = (tools, suffix) => tools.find((t) => t.endsWith(suffix)) ?? suffix;
const baseEmail = { list_id: "main", subject: "【秋季大促】满 300 减 80 只剩最后 3 天", preheader: "叠加会员折扣最低五折", content: { html: LONG_HTML }, from: { name: "Kumi 会员中心", email: "members@news.example.com" }, send_at: "2026-10-10T09:00:00+09:00" };
const baseMeta = { page_name: "Kumi 旗舰店（官方）", message: LONG_META, name: "满 300 减 80 · 只到 10 月 15 日", description: "新客首单再送 50 元券", picture: "https://cdn.example.com/meta-1.png", link: "https://example.com/autumn", cta: "SHOP_NOW" };
const baseRsa = { headlines: [{ text: "秋季大促满三百减八十元限时三天抓紧" }, { text: "新客首单立减五十" }, { text: "官方旗舰店" }], descriptions: [{ text: "全场满 300 减 80，新客首单再送 50 元无门槛券。" }, { text: "官方正品保障，七天无理由退换。" }], final_url: "https://example.com/autumn", path1: "秋季大促", path2: "满减" };
function decide(j) {
  const msgs = j.messages ?? [];
  const tools = (j.tools ?? []).map((t) => t.function?.name);
  const lastUserIdx = msgs.map((m) => m.role).lastIndexOf("user");
  const user = textOf(msgs[lastUserIdx]);
  const results = msgs.slice(lastUserIdx + 1).filter((m) => m.role === "tool").length;
  if (msgs.some((m) => (m.role === "system" || m.role === "developer") && /起标题|write titles|タイトル/.test(textOf(m)))) return { text: "秋季大促复盘" };
  const call = (id, name, args) => ({ calls: [{ id, name, args }] });
  if (user.includes("[全部卡片 1]")) {
    if (results === 0) return call("call_report", pick(tools, "_get_report"), {});
    if (results === 1) return { calls: CARDS_1.map((c, i) => ({ id: `call_c1_${i}`, name: "show_card", args: c })) };
    if (results === 1 + CARDS_1.length) return call("call_art", "create_artifact", { title: "投放周报", content: ARTIFACT });
    return { text: "以上是近 7 天的投放概览。CPA 比前 7 天高，主要来自 Meta；建议先看渠道明细，再选一版标题。" };
  }
  if (user.includes("[全部卡片 2]")) {
    if (results === 0) return { calls: CARDS_2.map((c, i) => ({ id: `call_c2_${i}`, name: "show_card", args: c })) };
    return { text: "渠道物料的预览如上。Google 第 1 条标题超出长度，发布前要缩短。" };
  }
  if (user.includes("[确认 邮件]")) return results === 0 ? call("call_send", pick(tools, "_send_campaign"), baseEmail) : { text: "邮件已按你确认的内容安排发送。" };
  if (user.includes("[确认 Meta]")) return results === 0 ? call("call_meta", pick(tools, "_create_ad"), baseMeta) : { text: "广告已创建。" };
  if (user.includes("[确认 Google]")) return results === 0 ? call("call_rsa", pick(tools, "_create_rsa"), baseRsa) : { text: "搜索广告已创建。" };
  if (user.includes("[确认 预算]")) return results === 0 ? call("call_budget", pick(tools, "_update_budget"), { campaign_id: "c1", daily_budget: 80000 }) : { text: "预算已调整。" };
  if (user.includes("[提问]")) return results === 0 ? call("call_ask", "ask_user", QUESTION) : { text: "收到：" + textOf(msgs.at(-1)).slice(0, 200) };
  if (user.includes("[附件]")) {
    // 第二轮走查的修正：read_attachment 读 CSV 附件（不需要沙箱）→ 一张数字写错（降级）→ 同标题用 $ref 重出（通过，前一张收起）
    const up = /<file id="(up_[a-f0-9]{20})" name="channels\.csv"/.exec(user)?.[1];
    const A = (p) => ({ $ref: `call_att#${p}` });
    if (results === 0) return call("call_att", "read_attachment", { id: up });
    if (results === 1) return call("call_att_bad", "show_card", { type: "kpi", title: "附件里的投放总览", sources: [{ stepId: "call_att" }, { stepId: "call_att_bad" }], data: { items: [{ label: "总花费", value: 999999, unit: "currency:JPY" }, { label: "Meta 花费", value: A("/rows/0/spend"), unit: "currency:JPY" }] } });
    if (results === 2)
      return call("call_att_ok", "show_card", {
        type: "kpi",
        title: "附件里的投放总览",
        sources: [{ stepId: "call_att" }, { stepId: "call_att_ok" }],
        data: { items: [{ label: "总花费", value: { $calc: { op: "sum", args: [A("/rows/0/spend"), A("/rows/1/spend"), A("/rows/2/spend")] } }, unit: "currency:JPY" }, { label: "Meta 花费", value: A("/rows/0/spend"), unit: "currency:JPY" }] },
      });
    return { text: "总花费见上方卡片。" };
  }
  if (user.includes("<review_result>")) return { text: "收到评审结论：按退回的意见改了版本 2，版本 1 保持不变。" };
  if (user.includes("[评审卡片]")) return results === 0 ? call("call_rv", "show_card", REVIEW_CARD) : { text: "三版标题如上，可以请同事评审。" };
  if (user.includes("[发起评审]")) return results === 0 ? call("call_sr", "start_review", { stepId: "call_rv", reviewerIds: ["reviewer@example.com"], instructions: "重点看有没有绝对化用语" }) : { text: "评审已发出，截止时间是 2 天后。" };
  if (user.includes("<card_action>")) return { text: "收到你的选择，我按选中的版本改。" };
  return { text: "好的。" };
}
const model = createHttp((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const j = JSON.parse(raw || "{}");
    bodies.push(j);
    const step = decide(j);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    chunk({ role: "assistant" });
    if (step.calls) {
      step.calls.forEach((c, index) => chunk({ tool_calls: [{ index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] }));
      chunk({}, "tool_calls");
    } else {
      chunk({ content: step.text });
      chunk({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));
const modelBase = `http://127.0.0.1:${model.address().port}/v1`;

// ---- 系统集成（带预览） ---------------------------------------------------------------------------
const obj = (properties, required = []) => ({ type: "object", properties, required });
const S = { type: "string" };
const integration = {
  slug: "marketing-walk",
  description: "走查用的营销平台",
  baseUrl: PLATFORM,
  auth: { type: "none" },
  credentialScope: "workspace",
  headers: {},
  status: "ready",
  actions: [
    { name: "get_report", title: "读取投放报表", description: "近 7 天各渠道数据", method: "GET", path: "/report", input: obj({}), effect: "read" },
    { name: "get_list", title: "读取收件列表", description: "", method: "GET", path: "/lists/{list_id}", input: obj({ list_id: S }, ["list_id"]), effect: "read" },
    { name: "get_campaign", title: "读取广告系列", description: "", method: "GET", path: "/campaigns/{campaign_id}", input: obj({ campaign_id: S }, ["campaign_id"]), effect: "read" },
    {
      name: "send_campaign", title: "发送营销邮件", description: "", method: "POST", path: "/campaigns", effect: "write",
      input: obj({ list_id: S, subject: { type: "string", maxLength: 150 }, preheader: S, content: obj({ html: S }), from: obj({ name: S, email: S }), send_at: S }, ["list_id", "subject"]),
      preview: {
        component: "email",
        fields: { subject: "/subject", preheader: "/preheader", html: "/content/html", fromName: "/from/name", fromAddress: "/from/email", recipients: "lookup:list#/member_count", sendAt: "/send_at" },
        lookups: [{ id: "list", action: "get_list", input: { list_id: "/list_id" } }],
        impact: [{ label: "收件人数", value: "lookup:list#/member_count", format: "count" }, { label: "发送时间", value: "/send_at", format: "datetime" }],
        editable: ["/subject", "/preheader", "/content/html", "/send_at"],
      },
    },
    {
      name: "create_ad", title: "创建 Meta 广告", description: "", method: "POST", path: "/ads", effect: "write",
      input: obj({ page_name: S, message: S, name: S, description: S, picture: S, link: S, cta: S }, ["message", "link"]),
      preview: { component: "meta_ad", fields: { pageName: "/page_name", placement: "feed", primaryText: "/message", headline: "/name", description: "/description", media: "/picture", cta: "/cta", linkUrl: "/link" }, editable: ["/message", "/name", "/description"] },
    },
    {
      name: "create_rsa", title: "创建 Google 搜索广告", description: "", method: "POST", path: "/rsa", effect: "write",
      input: obj({ headlines: { type: "array", items: obj({ text: S }) }, descriptions: { type: "array", items: obj({ text: S }) }, final_url: S, path1: S, path2: S }, ["headlines", "descriptions", "final_url"]),
      preview: { component: "google_ad", fields: { headlines: "/headlines", descriptions: "/descriptions", finalUrl: "/final_url", path1: "/path1", path2: "/path2" }, editable: ["/path1", "/path2"] },
    },
    {
      name: "update_budget", title: "修改日预算", description: "", method: "POST", path: "/campaigns/{campaign_id}/budget", effect: "write",
      input: obj({ campaign_id: S, daily_budget: { type: "number", minimum: 1000 } }, ["campaign_id", "daily_budget"]),
      preview: { component: "diff", fields: {}, lookups: [{ id: "cur", action: "get_campaign", input: { campaign_id: "/campaign_id" } }], impact: [{ label: "当前日预算", value: "lookup:cur#/daily_budget", format: "count" }, { label: "新的日预算", value: "/daily_budget", format: "count" }], editable: ["/daily_budget"] },
    },
  ],
};


/** 评审页的几何检查：页面不横向滚动；内容区里的块不超出视口；文字不被裁掉（带 title 的 truncate 单行除外） */
function pageGeometry() {
  const bad = [];
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) bad.push(`页面横向滚动 ${se.scrollWidth}>${se.clientWidth}`);
  const vw = document.documentElement.clientWidth;
  const main = document.querySelector("[data-review-page]");
  if (!main) return ["找不到评审页"];
  if (main.scrollWidth > main.clientWidth + 1) bad.push(`评审页横向溢出 ${main.scrollWidth}>${main.clientWidth}`);
  for (const el of main.querySelectorAll("*")) {
    if (el.closest("svg") || el.tagName === "IFRAME" || el.closest(".sr-only")) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (!r.width) continue;
    if (r.right > vw + 1) bad.push(`超出视口：${el.tagName.toLowerCase()}「${(el.textContent || "").trim().slice(0, 24)}」→${Math.round(r.right)}`);
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!hasText || cs.display === "inline") continue;
    const allowed = el.classList.contains("truncate") && el.getAttribute("title");
    if (!allowed && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) bad.push(`文字被裁掉：${el.tagName.toLowerCase()}「${el.textContent.trim().slice(0, 30)}」 ${el.scrollWidth}>${el.clientWidth}`);
  }
  return bad.slice(0, 8);
}

// ---- 启动 ---------------------------------------------------------------------------------------
const probe = createServer();
await new Promise((r) => probe.listen(0, "127.0.0.1", r));
const port = probe.address().port;
await new Promise((r) => probe.close(r));
const base = `http://127.0.0.1:${port}`;
const dataDir = mkdtempSync(join(tmpdir(), "kumi-cardswalk-"));
const server = spawn(process.execPath, ["dist/server.js", "--production"], {
  env: walkthroughEnv({ HOST: "127.0.0.1", PORT: String(port), DATA_DIR: dataDir, COOKIE_SECURE: "false", KUMI_PUBLIC_TUNNEL: "0", ALLOW_PRIVATE_INTEGRATIONS: "true", PRIVATE_INTEGRATION_HOSTS: "127.0.0.1" }),
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
server.stdout.on("data", (d) => (logs += d));
server.stderr.on("data", (d) => (logs += d));
for (let i = 0; i < 150 && !logs.includes(base); i++) await new Promise((r) => setTimeout(r, 100));

const ALL_VIEWPORTS = [
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1280x640", width: 1280, height: 640 },
  { name: "narrow", width: 390, height: 844 },
];
const VIEWPORTS = ALL_VIEWPORTS.filter((v) => !process.env.CARDS_WALK_VIEWPORTS || process.env.CARDS_WALK_VIEWPORTS.split(",").includes(v.name));
const LOCALES = (process.env.CARDS_WALK_LOCALES || "zh,en,ja").split(",");
/** 只跑部分（调试用）：CARDS_WALK_SECTIONS=cards,action,confirm,question,review,polish */
const SECTIONS = new Set((process.env.CARDS_WALK_SECTIONS || "cards,action,confirm,question,review,polish").split(","));
const errors = [];
let shots = 0;
let checks = 0;
let browser;
try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`[页面错误] ${e}`));
  // 邮件 HTML 在无脚本的沙箱里：浏览器报「Blocked script execution」正是预期
  page.on("console", (m) => m.type() === "error" && !/status of (400|401|403|404|409)|Content Security Policy|ERR_|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(`[console] ${m.text()}`));
  const api = (method, path, body) =>
    page.evaluate(
      async ({ method, path, body }) => {
        const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
        return { status: r.status, body: await r.json().catch(() => null) };
      },
      { method, path, body },
    );
  const shot = async (name, el) => {
    const path = join(out, `${String(++shots).padStart(3, "0")}-${name}.png`);
    if (el) await el.screenshot({ path }).catch(() => page.screenshot({ path }));
    else await page.screenshot({ path });
  };
  const step = async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`[${name}] ${e.message.split("\n")[0]}`);
      await shot(name + "-失败");
    }
  };
  const waitRun = async (runId, done = (r) => !["running", "awaiting_approval"].includes(r.status)) => {
    for (let i = 0; i < 400; i++) {
      const r = await api("GET", `/runs/${runId}`);
      if (r.status === 200 && done(r.body)) return r.body;
      await page.waitForTimeout(100);
    }
    throw new Error("运行没有到达预期状态");
  };
  const runIn = async (sid, input, done) => {
    const r = await api("POST", `/sessions/${sid}/runs`, { input });
    if (r.status !== 201) throw new Error("发起运行失败：" + JSON.stringify(r.body));
    return waitRun(r.body.runId, done);
  };
  // 账号语言与本机记下的不同时，应用加载后会自己整页刷新一次（src/lib/i18n.ts adoptAccountLocale）：
  // 本机也一起改掉，免得之后的操作做到一半页面被刷新、卡片上的选择被清空
  const setLocale = async (l) => {
    await api("PATCH", "/auth/locale", { locale: l });
    await page.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
  };
  /** 几何检查 + 每张卡片截图 */
  const inspect = async (label, sid) => {
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
    await page.locator("[data-card],[data-approval],[data-question]").first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(600);
    const cards = page.locator("[data-card],[data-approval],[data-question]");
    const count = await cards.count();
    for (let i = 0; i < count; i++) {
      const c = cards.nth(i);
      // 卡片顶端对齐视口顶端再检查、截图（比视口高的卡片截到的是用户看到的那一屏）
      await c.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(120);
      const bad = await page.evaluate(geometry);
      checks++;
      for (const b of bad) if (!errors.includes(`[${label}] ${b}`)) errors.push(`[${label}] ${b}`);
      const kind = (await c.getAttribute("data-card")) || "approval";
      await shot(`${label}-${String(i + 1).padStart(2, "0")}-${kind}`);
    }
    return count;
  };

  // ---- 账号、模型连接、集成、Agent
  await page.goto(base);
  await page.locator("input").first().fill("所有者");
  await page.locator('input[type="email"]').fill("owner@example.com");
  await page.locator('input[type="password"]').fill("cards-walk-pass-1");
  await page.locator('button[type="submit"]').click();
  await page.getByText("好，所有者", { exact: false }).first().waitFor({ timeout: 15000 });
  const prov = await api("POST", "/resources", { kind: "provider", name: "假模型", data: { protocol: "openai", baseUrl: modelBase, model: "fake-cards" }, secret: "sk-walk" });
  if (prov.status !== 201) throw new Error("建模型连接失败：" + JSON.stringify(prov.body));
  const intg = await api("POST", "/resources", { kind: "integration", name: "营销平台", data: integration });
  if (intg.status !== 201) throw new Error("建系统集成失败：" + JSON.stringify(intg.body));
  const boot = await api("GET", "/bootstrap");
  const demo = (await api("GET", `/resources/${boot.body.resources.find((r) => r.kind === "agent").id}`)).body;
  const agent = await api("POST", "/resources", { kind: "agent", name: "投放分析", data: { ...demo.data, providerId: prov.body.id, model: "", status: "draft", sandboxTools: false, memoryEnabled: false, integrationIds: [intg.body.id], toolIds: [] } });
  if (agent.status !== 201) throw new Error("建 Agent 失败：" + JSON.stringify(agent.body));
  const newSession = async () => (await api("POST", "/sessions", { agentId: agent.body.id })).body.id;

  // ---- 1. 全部卡片
  const sid = await newSession();
  await step("运行：全部卡片 1", async () => {
    const r = await runIn(sid, "[全部卡片 1] 上周投放怎么样");
    if (r.status !== "completed") throw new Error("运行没完成：" + r.status + " " + (r.error ?? ""));
  });
  await step("运行：全部卡片 2", async () => {
    const r = await runIn(sid, "[全部卡片 2] 把各渠道的物料给我看看");
    if (r.status !== "completed") throw new Error("运行没完成：" + r.status + " " + (r.error ?? ""));
  });
  await step("核对与降级", async () => {
    const d = (await api("GET", `/sessions/${sid}`)).body;
    const cards = d.messages.filter((m) => m.role === "toolResult" && m.data.toolName === "show_card");
    if (cards.length !== CARDS_1.length + CARDS_2.length) throw new Error(`卡片数 ${cards.length}`);
    const status = cards.map((m) => m.data.details?.verification?.status);
    const degraded = status.filter((s) => s === "degraded").length;
    if (degraded !== 1) throw new Error("只应有一张降级卡片：" + status.join(","));
    if (cards.some((m) => m.data.isError)) throw new Error("有卡片报错：" + cards.filter((m) => m.data.isError).map((m) => textOf(m.data)).join(" | "));
    // 整列为空：工具结果写明，界面不显示这一列
    const empty = cards.find((m) => m.data.details?.card?.title === "各渠道投放明细（CPA 没给）");
    const emptyText = String(empty?.content ?? "");
    if (!/列「CPA」没有任何值/.test(emptyText)) throw new Error("整列为空的表格，工具结果没告诉模型：" + emptyText.slice(0, 200));
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    const table = page.locator("[data-card]", { hasText: "各渠道投放明细（CPA 没给）" }).first();
    await table.scrollIntoViewIfNeeded();
    const heads = await table.locator("th").allInnerTexts();
    if (heads.some((h) => h.trim() === "CPA") || !heads.some((h) => h.trim() === "花费")) throw new Error("整列为空的 CPA 还在表头里：" + heads.join(" / "));
    await shot("整列为空的列不显示", table);
  });

  for (const l of SECTIONS.has("cards") ? LOCALES : []) {
    await setLocale(l);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await step(`卡片-${l}-${vp.name}`, async () => {
        const n = await inspect(`卡片-${l}-${vp.name}`, sid);
        if (n < CARDS_1.length + CARDS_2.length) throw new Error(`页面上只有 ${n} 张卡片`);
      });
    }
    // 右侧分栏开着
    await page.setViewportSize({ width: 1280, height: 800 });
    await step(`卡片-分栏-${l}`, async () => {
      await page.goto(base + `/#/c/${sid}`);
      await page.reload();
      await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
      const open = page.getByRole("button", { name: /^(打开|Open|開く)$/ }).first();
      await open.scrollIntoViewIfNeeded();
      await open.click();
      await page.waitForTimeout(600);
      const cards = page.locator("[data-card]");
      for (let i = 0; i < (await cards.count()); i++) {
        await cards.nth(i).scrollIntoViewIfNeeded();
        const bad = await page.evaluate(geometry);
        checks++;
        for (const b of bad) if (!errors.includes(`[分栏-${l}] ${b}`)) errors.push(`[分栏-${l}] ${b}`);
      }
      await cards.nth(1).scrollIntoViewIfNeeded();
      await shot(`分栏-${l}`);
    });
  }
  // 第七轮真实模型走查：回复下面的操作行（复制、存到资产库、重新生成、评估…）在 420×860 不出窗口、按钮不用滑动就整个看得见
  // （walkthrough-geometry.mjs 的操作行检查），1280×800 照旧带文字；中英日各截一张
  if (SECTIONS.has("cards")) {
    for (const l of LOCALES) {
      await setLocale(l);
      for (const [w, h] of [[420, 860], [1280, 800]]) {
        await page.setViewportSize({ width: w, height: h });
        await step(`回复操作行-${l}-${w}x${h}`, async () => {
          await page.goto(base + `/#/c/${sid}`);
          await page.reload();
          const row = page.locator('[data-message-actions="true"]').last();
          await row.waitFor({ timeout: 15000 });
          await row.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await page.waitForTimeout(300);
          checks++;
          for (const b of await page.evaluate(geometry)) if (!errors.includes(`[回复操作行-${l}-${w}x${h}] ${b}`)) errors.push(`[回复操作行-${l}-${w}x${h}] ${b}`);
          const labels = await row.evaluate((el) => [...el.querySelectorAll("button")].map((b) => b.innerText.trim()));
          if (labels.length < 4) throw new Error("最后一条回复的操作行少了按钮：" + labels.join(" / "));
          // 桌面照旧带文字；窄处只留图标（文字在读屏里）
          if (w >= 1280 && labels.some((x) => !x)) throw new Error("1280 宽时操作行的按钮没有文字：" + labels.join(" / "));
          await shot(`回复操作行-${l}-${w}x${h}`);
        });
      }
    }
    await setLocale(LOCALES.at(-1));
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // 设计走查 C-02：离开底部时「回到最新」在输入框底栏里，不浮在滚动区上——
  // 把每张卡片的底边贴到滚动区底边，滚动区里看得见的卡片按钮都不被任何东西盖住，「回到最新」与滚动区不相交
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await step(`回到最新不盖卡片-${vp.name}`, async () => {
      await page.goto(base + `/#/c/${sid}`);
      await page.reload();
      await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
      await page.locator("[data-card]").first().waitFor({ timeout: 15000 });
      const cards = page.locator("[data-card]");
      const n = await cards.count();
      let seen = 0;
      for (let i = 0; i < n; i++) {
        await cards.nth(i).evaluate((el) => el.scrollIntoView({ block: "end" }));
        await page.waitForTimeout(150);
        const r = await page.evaluate((i) => {
          const card = document.querySelectorAll("[data-card]")[i];
          const jump = document.querySelector("[data-slot=jump-to-latest]");
          const scroller = card.closest("[class*=overflow-y-auto]");
          const out = { jump: !!jump, overlap: 0, covered: [] };
          if (jump && scroller) out.overlap = Math.max(0, scroller.getBoundingClientRect().bottom - jump.getBoundingClientRect().top);
          const sr = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
          for (const b of card.querySelectorAll("button")) {
            const br = b.getBoundingClientRect();
            // 只看在滚动区里完整露出的按钮（滚到页头下面、滚动区外面的本来就看不见）
            if (br.width < 2 || br.top < sr.top || br.bottom > sr.bottom) continue;
            const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
            if (hit && !b.contains(hit) && !card.contains(hit)) out.covered.push(`${(b.textContent || b.getAttribute("aria-label") || "").trim().slice(0, 16)} ← ${(hit.textContent || hit.tagName).trim().slice(0, 16)}`);
          }
          return out;
        }, i);
        checks++;
        if (r.jump) seen++;
        if (r.overlap > 0) errors.push(`[回到最新-${vp.name}] 第 ${i + 1} 张卡片：「回到最新」与滚动区重叠 ${Math.round(r.overlap)}px`);
        for (const c of r.covered) errors.push(`[回到最新-${vp.name}] 第 ${i + 1} 张卡片的按钮被盖住：${c}`);
      }
      if (!seen) throw new Error("卡片底边贴到滚动区底边时，「回到最新」一次都没出现（应在离开底部时出现）");
      await shot(`回到最新-${vp.name}`);
    });
  }
  // 设计走查 C-06：日文界面的词组断行只管界面文案；对比卡片里的中文正文在中文、日文界面下折行一样（行数相同）
  await page.setViewportSize({ width: 1280, height: 800 });
  await step("日文界面不改变卡片里中文正文的折行", async () => {
    const heights = {};
    for (const l of ["zh", "ja"]) {
      await setLocale(l);
      await page.goto(base + `/#/c/${sid}`);
      await page.reload();
      const card = page.locator("[data-card=compare]").first();
      await card.waitFor({ timeout: 15000 });
      await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(300);
      // 第 2 版是长正文：量正文的行数（高度 / 行高），没展开时被 line-clamp 截在 8 行
      heights[l] = await card.evaluate((el) => {
        const p = [...el.querySelectorAll("p")].find((x) => /满 300 减 80 的力度/.test(x.textContent || ""));
        if (!p) return null;
        // 每一行开头是第几个字（按字符的位置量折行点），比较行数也比较折在哪
        const lines = () => {
          const starts = [];
          let lastTop = -1;
          let i = 0;
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            for (let k = 0; k < n.data.length; k++, i++) {
              const r = document.createRange();
              r.setStart(n, k);
              r.setEnd(n, k + 1);
              const top = Math.round(r.getBoundingClientRect().top);
              if (top > lastTop + 2) {
                starts.push(i);
                lastTop = top;
              }
            }
          }
          return starts.join(",");
        };
        const now = lines();
        // 对照：模拟修复前（日文界面的词组断行与严格禁则也套在内容上）
        p.style.wordBreak = "auto-phrase";
        p.style.lineBreak = "strict";
        const before = lines();
        p.style.wordBreak = "";
        p.style.lineBreak = "";
        return { now, before };
      });
      await shot(`对比卡片-中文正文-${l}`, card);
    }
    checks++;
    if (!heights.zh || !heights.ja) throw new Error("没找到对比卡片的长正文");
    // 日文界面用日文字体（字宽与标点宽度不同），折行点不会和中文界面完全一样；要求的是不再按日文词组提前折行：
    // 行数比「套用词组断行」少，并且和中文界面最多差一行
    const count = (x) => x.split(",").length;
    if (!(count(heights.ja.now) < count(heights.ja.before)) || Math.abs(count(heights.ja.now) - count(heights.zh.now)) > 1)
      errors.push(`[日文断行] 中文正文：中文界面 ${count(heights.zh.now)} 行，日文界面 ${count(heights.ja.now)} 行，套用词组断行 ${count(heights.ja.before)} 行`);
    console.log(`  对比卡片长正文的折行点（每行第一个字的序号）：中文界面 ${heights.zh.now}；日文界面 ${heights.ja.now}；日文界面若套用词组断行 ${heights.ja.before}`);
  });
  await setLocale("zh");
  await page.setViewportSize({ width: 1280, height: 800 });

  // ---- 2. 卡片动作与存为资产
  if (SECTIONS.has("action")) await step("卡片动作：选两版、打星、批注后点按钮", async () => {
    await page.goto(base + `/#/c/${sid}`);
    await page.reload();
    // 先像用户一样往上滚一下，离开「贴底跟随」，再滚到对比卡片
    await page.locator("[data-transcript]").hover();
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    const compare = page.locator('[data-card="compare"]');
    await compare.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(300);
    const act = async (what, fn) => {
      try {
        await fn();
      } catch (e) {
        throw new Error(`${what}：${e.message.split("\n")[0]}`);
      }
    };
    const btn = compare.getByRole("button", { name: "用选中的版本" });
    // 对比卡片比视口高：滚到卡片顶部时，吸底的动作栏仍在视口里
    {
      const card = await compare.boundingBox();
      const vh = page.viewportSize().height;
      const b = await btn.boundingBox();
      if (card && card.height > vh - 120 && (!b || b.y + b.height > vh)) throw new Error(`动作栏没有吸底：按钮底边 ${b && Math.round(b.y + b.height)}，视口高 ${vh}`);
    }
    if (!(await btn.isDisabled())) throw new Error("没选时按钮应该不可点");
    await act("提示没选", () => compare.getByText("先在卡片上选择，再点「用选中的版本」").waitFor({ timeout: 5000 }));
    await act("选版本 2", () => compare.getByRole("checkbox", { name: /选择「版本 2」/ }).click({ timeout: 5000 }));
    await act("选版本 3", () => compare.getByRole("checkbox", { name: /选择「版本 3」/ }).click({ timeout: 5000 }));
    // 窗口在宽窄档之间切换（外壳换布局）时，页面不能被重新挂载：卡片上的选择要还在
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForTimeout(300);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(300);
    await compare.evaluate((el) => el.scrollIntoView({ block: "start" }));
    const checked = await compare.getByRole("checkbox", { name: /选择「版本 [23]」/ }).evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
    if (checked.length !== 2 || checked.some((c) => c !== "true")) throw new Error("窗口宽窄切换后，卡片上的选择没了：" + checked.join(","));
    await act("打星", () => compare.getByRole("radio", { name: "4 星" }).nth(1).click({ timeout: 5000 }));
    await act("写批注", () => compare.getByRole("button", { name: "写批注" }).nth(1).click({ timeout: 5000 }));
    await act("填批注", () => compare.getByRole("textbox").first().fill("语气再强一点", { timeout: 5000 }));
    await shot("卡片动作-点之前", compare);
    const before = bodies.length;
    await act("点「用选中的版本」", async () => {
      await btn.scrollIntoViewIfNeeded();
      if (await btn.isDisabled()) throw new Error("选了两个版本后按钮仍不可点");
      await btn.click({ timeout: 5000 });
    });
    for (let i = 0; i < 100 && !bodies.slice(before).some((b) => (b.messages ?? []).some((m) => m.role === "user" && textOf(m).includes("<card_action>"))); i++) await page.waitForTimeout(100);
    const req = bodies.slice(before).find((b) => (b.messages ?? []).some((m) => m.role === "user" && textOf(m).includes("<card_action>")));
    if (!req) throw new Error("模型没收到 <card_action>");
    const u = textOf([...req.messages].reverse().find((m) => m.role === "user"));
    if (!/选了「版本 2」「版本 3」/.test(u) || !u.includes("语气再强一点")) throw new Error("消息内容不对：" + u.slice(0, 200));
    await page.getByText("点了「用选中的版本」", { exact: false }).first().waitFor({ timeout: 10000 });
    if (await page.getByText("<card_action>").count()) throw new Error("气泡里不应显示 <card_action> 块");
    await page.getByText("收到你的选择", { exact: false }).first().waitFor({ timeout: 15000 });
    await shot("卡片动作-发出后");
  });
  if (SECTIONS.has("action")) await step("存为资产并在资产库打开", async () => {
    const kpi = page.locator('[data-card="kpi"]').first();
    await kpi.scrollIntoViewIfNeeded();
    await kpi.getByRole("button", { name: "卡片操作" }).click();
    await page.getByRole("menuitem", { name: "存到资产库" }).click();
    // 先起名：默认是卡片标题，可以改
    const title = await kpi.locator("h3").first().innerText();
    const dialog = page.getByRole("dialog");
    const input = dialog.getByRole("textbox", { name: "名称" });
    if ((await input.inputValue()) !== title) throw new Error(`起名默认值不是卡片标题：${await input.inputValue()}`);
    await page.waitForTimeout(300); // 等对话框的入场动画播完再截图
    await shot("存卡片-起名");
    await input.fill(title + "（复盘）");
    await dialog.getByRole("button", { name: "保存" }).click();
    const must = (what, p) => p.catch((e) => { throw new Error(`${what}：${e.message.split("\n")[0]}`); });
    await must("保存后的提示", page.getByText("已存到资产库", { exact: false }).first().waitFor({ timeout: 10000 }));
    await page.locator("[data-sonner-toast]").getByRole("button", { name: "查看", exact: true }).first().click();
    await must("打开资产详情", page.waitForURL(/#\/(assets|a)\//, { timeout: 10000 }));
    await must("资产详情里的卡片", page.locator('[data-card="kpi"]').first().waitFor({ timeout: 10000 }));
    await must("资产名是起的名字", page.getByRole("heading", { level: 1, name: title + "（复盘）" }).waitFor({ timeout: 10000 }));
    await shot("资产详情-卡片");
    // 资产详情页 ⋯ 里重命名
    await page.getByRole("button", { name: "资产操作" }).click();
    await page.getByRole("menuitem", { name: "重命名" }).click();
    await page.getByRole("dialog").getByRole("textbox", { name: "名称" }).fill("上周总览");
    await page.getByRole("dialog").getByRole("button", { name: "保存" }).click();
    await must("重命名后的标题", page.getByRole("heading", { level: 1, name: "上周总览" }).waitFor({ timeout: 10000 }));
    await shot("资产详情-重命名后");
  });

  // ---- 3. 带预览的确认卡
  const confirm = async (input, label, verify) => {
    const s = await newSession();
    const r = await api("POST", `/sessions/${s}/runs`, { input });
    const run = await waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
    if (!run.actions[0]?.preview) throw new Error(`${label}：确认记录没有预览`);
    for (const l of LOCALES) {
      await setLocale(l);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await inspect(`确认-${label}-${l}-${vp.name}`, s);
        // 卡片比视口高时，主按钮仍在视口内（吸底）
        const card = page.locator("[data-approval]").first();
        await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(150);
        const allow = card.getByRole("button", { name: /^(允许执行|Allow|許可)$/ }).first();
        const box = await allow.boundingBox({ timeout: 5000 });
        const vh = vp.height;
        if (!box || box.y < 0 || box.y + box.height > vh + 1) errors.push(`[确认-${label}-${l}-${vp.name}] 主按钮不在视口内（${box ? Math.round(box.y) : "无"} / ${vh}）`);
        // 也不能被别的东西盖住（例如「回到最新」浮动按钮）
        const covered = await allow.evaluate((b) => {
          const r = b.getBoundingClientRect();
          for (const [x, y] of [[r.left + 4, r.top + r.height / 2], [r.right - 4, r.top + r.height / 2]]) {
            const hit = document.elementFromPoint(x, y);
            if (hit && !b.contains(hit)) return hit.textContent?.trim().slice(0, 20) || hit.tagName;
          }
          return null;
        });
        if (covered) errors.push(`[确认-${label}-${l}-${vp.name}] 主按钮被「${covered}」盖住`);
        await shot(`确认-${label}-${l}-${vp.name}-按钮`);
      }
    }
    await setLocale("zh");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base + `/#/c/${s}`);
    await page.reload();
    await verify(page.locator("[data-approval]").first(), r.body.runId);
  };
  if (SECTIONS.has("confirm")) await step("确认卡：邮件（改主题与时间后执行）", () =>
    confirm("[确认 邮件] 把召回邮件发出去", "邮件", async (card, runId) => {
      await card.getByText("48,210").first().waitFor({ timeout: 10000 });
      await card.getByRole("button", { name: "修改" }).click();
      await card.getByLabel("主题").fill("【秋季大促】最后 3 天 · 满 300 减 80");
      await card.getByRole("button", { name: "修改后执行" }).waitFor();
      await shot("确认-邮件-修改中", card);
      await card.getByRole("button", { name: "修改后执行" }).click();
      const done = await waitRun(runId);
      if (done.status !== "completed") throw new Error("运行没完成：" + done.status);
      if (sent.email.at(-1)?.subject !== "【秋季大促】最后 3 天 · 满 300 减 80") throw new Error("平台收到的主题不是改后的：" + sent.email.at(-1)?.subject);
      if (done.actions[0].args.subject !== baseEmail.subject) throw new Error("原参数应保留在 args");
      await page.getByText("邮件已按你确认的内容安排发送", { exact: false }).first().waitFor({ timeout: 10000 });
      await shot("确认-邮件-执行后");
    }),
  );
  if (SECTIONS.has("confirm")) await step("确认卡：Meta 广告", () =>
    confirm("[确认 Meta] 建广告", "Meta", async (card, runId) => {
      await card.getByText("立即购买").first().waitFor();
      await card.getByRole("button", { name: "允许执行" }).click();
      await waitRun(runId);
      if (sent.meta.length !== 1) throw new Error("平台没收到建广告请求");
    }),
  );
  if (SECTIONS.has("confirm")) await step("确认卡：Google 搜索广告", () =>
    confirm("[确认 Google] 建搜索广告", "Google", async (card, runId) => {
      await card.getByText("第 1 条标题长度 34，超过上限 30", { exact: false }).first().waitFor();
      await card.getByRole("button", { name: "允许执行" }).click();
      await waitRun(runId);
      if (sent.google.length !== 1) throw new Error("平台没收到建广告请求");
    }),
  );
  if (SECTIONS.has("confirm")) await step("确认卡：改预算（只有影响面）", async () => {
    const s = await newSession();
    const r = await api("POST", `/sessions/${s}/runs`, { input: "[确认 预算] 把日预算降到 8 万" });
    const run = await waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
    if (run.actions[0].preview.impact[0].value !== 50000) throw new Error("没查到当前预算");
    await page.goto(base + `/#/c/${s}`);
    await page.reload();
    const card = page.locator("[data-approval]").first();
    await card.getByText("50,000").first().waitFor({ timeout: 10000 });
    await shot("确认-预算", card);
    await card.getByRole("button", { name: "拒绝" }).click();
    await waitRun(r.body.runId);
  });
  // ---- 4. 提问卡
  if (SECTIONS.has("question")) await step("提问卡：几何检查、吸底的提交按钮、填写后提交", async () => {
    const s = await newSession();
    const r = await api("POST", `/sessions/${s}/runs`, { input: "[提问] 帮我策划双十一活动" });
    await waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
    for (const l of LOCALES) {
      await setLocale(l);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await inspect(`提问-${l}-${vp.name}`, s);
        const card = page.locator("[data-question]").first();
        await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(150);
        const submit = card.getByRole("button", { name: /^(提交|Submit|送信)$/ });
        const box = await submit.boundingBox({ timeout: 5000 });
        if (!box || box.y < 0 || box.y + box.height > vp.height + 1) errors.push(`[提问-${l}-${vp.name}] 「提交」不在视口内（${box ? Math.round(box.y) : "无"} / ${vp.height}）`);
        const covered = await submit.evaluate((b) => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit && !b.contains(hit) ? hit.textContent?.trim().slice(0, 20) || hit.tagName : null;
        });
        if (covered) errors.push(`[提问-${l}-${vp.name}] 「提交」被「${covered}」盖住`);
        await shot(`提问-${l}-${vp.name}-按钮`);
      }
    }
    await setLocale("zh");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(base + `/#/c/${s}`);
    await page.reload();
    const card = page.locator("[data-question]").first();
    // 标题自己写了「（可选）」的字段不再加一个
    const qText = await card.innerText();
    if (/品牌要求（可选）\s*（可选）/.test(qText)) throw new Error("「（可选）」重复了");
    await card.getByRole("radio", { name: "拉新" }).click();
    await card.getByLabel("总预算").fill("80000");
    await card.getByLabel("开始日期").fill("2026-11-01");
    await card.getByRole("checkbox", { name: "邮件" }).click();
    await shot("提问-填写中", card);
    const before = bodies.length;
    await card.getByRole("button", { name: "提交" }).click();
    const done = await waitRun(r.body.runId);
    if (done.status !== "completed") throw new Error("运行没完成：" + done.status);
    const got = textOf(bodies.slice(before).flatMap((b) => b.messages ?? []).filter((m) => m.role === "tool").at(-1));
    if (!/"goal":"acquire"/.test(got) || !/"budget":80000/.test(got) || !/"channels":\["meta","google","email"\]/.test(got)) throw new Error("模型拿到的回答不对：" + got.slice(0, 300));
    await page.getByText("你的回答：", { exact: false }).first().waitFor({ timeout: 10000 });
    await shot("提问-回答后");
  });
  if (SECTIONS.has("question")) await step("提问卡：跳过，让 Agent 自己判断", async () => {
    const s = await newSession();
    const r = await api("POST", `/sessions/${s}/runs`, { input: "[提问] 再策划一个" });
    await waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
    await page.goto(base + `/#/c/${s}`);
    await page.reload();
    await page.locator("[data-question]").getByRole("button", { name: "跳过，让 Agent 自己判断" }).click();
    await waitRun(r.body.runId);
    await page.getByText("已跳过，Agent 按自己的判断继续").first().waitFor({ timeout: 10000 });
    await shot("提问-跳过后");
  });
  // ---- 5. 评审单
  if (SECTIONS.has("review")) {
    // 评审人：查看者（任何角色都能评审），用邀请链接建号，用另一个浏览器上下文
    const rctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const rpage = await rctx.newPage();
    rpage.on("pageerror", (e) => errors.push(`[评审人页面错误] ${e}`));
    const rapi = (method, path, body) =>
      rpage.evaluate(
        async ({ method, path, body }) => {
          const r = await fetch("/api" + path, { method, credentials: "same-origin", headers: { "content-type": "application/json", "x-workspace-id": localStorage.getItem("kumi-workspace") || "" }, body: body === undefined ? undefined : JSON.stringify(body) });
          return { status: r.status, body: await r.json().catch(() => null) };
        },
        { method, path, body },
      );
    const rshot = async (name) => rpage.screenshot({ path: join(out, `${String(++shots).padStart(3, "0")}-${name}.png`) });
    let rvSession = "";
    let rvId = "";
    await step("评审：评审人接受邀请（查看者）", async () => {
      const invite = await api("POST", "/members", { email: "reviewer@example.com", role: "viewer" });
      if (!invite.body?.inviteUrl) throw new Error("邀请失败：" + JSON.stringify(invite.body));
      await rpage.goto(base + "/" + new URL(invite.body.inviteUrl).hash);
      await rpage.getByPlaceholder("你的名字").fill("王评审");
      await rpage.locator('input[type="password"]').fill("cards-walk-pass-2");
      await rpage.locator('button[type="submit"]').click();
      await rpage.locator("body").waitFor();
      for (let i = 0; i < 100 && !(await rpage.evaluate(() => localStorage.getItem("kumi-workspace"))); i++) await rpage.waitForTimeout(100);
    });
    await step("评审：在卡片上发起评审（对话框，关掉「接着改」）", async () => {
      rvSession = await newSession();
      const r = await runIn(rvSession, "[评审卡片] 双十一主标题给三版");
      if (r.status !== "completed") throw new Error("运行没完成：" + r.status);
      await page.goto(base + `/#/c/${rvSession}`);
      await page.reload();
      const card = page.locator('[data-card="compare"]').first();
      await card.waitFor({ timeout: 15000 });
      await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await card.getByRole("button", { name: "请同事评审" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("combobox", { name: "添加评审人" }).click();
      await page.getByRole("option", { name: /王评审/ }).click();
      await dialog.getByText("王评审").first().waitFor({ timeout: 5000 });
      await dialog.getByRole("textbox").last().fill("看看语气和有没有绝对化用语");
      await dialog.getByRole("checkbox", { name: "评审结束后让 Agent 接着改" }).click();
      await page.waitForTimeout(300);
      await shot("评审-发起对话框");
      await dialog.getByRole("button", { name: "发起评审" }).click();
      await page.getByText("评审中 · 0/1").first().waitFor({ timeout: 10000 });
      await shot("评审-卡片下方状态条");
      const list = (await api("GET", `/sessions/${rvSession}/reviews`)).body.reviews;
      rvId = list[0]?.id;
      if (!rvId) throw new Error("没有评审单");
      // 资产库能按「评审单」筛选到它
      const lib = await api("GET", "/assets?kind=review");
      if (!lib.body.items.some((x) => x.id === rvId)) throw new Error("资产库按评审单筛选找不到");
    });
    // 评审页：三种语言 × 三种视口的几何检查与截图（评审人视角）
    for (const l of LOCALES)
      for (const vp of VIEWPORTS)
        await step(`评审页-${l}-${vp.name}`, async () => {
          await rapi("PATCH", "/auth/locale", { locale: l });
          await rpage.evaluate((l) => localStorage.setItem("kumi-locale", l), l);
          await rpage.setViewportSize({ width: vp.width, height: vp.height });
          await rpage.goto(base + `/#/reviews/${rvId}`);
          await rpage.reload();
          await rpage.locator("[data-review-page]").waitFor({ timeout: 15000 });
          await rpage.locator('[data-review-item="overall"]').waitFor({ timeout: 15000 });
          await rpage.waitForTimeout(400);
          const bad = await rpage.evaluate(pageGeometry);
          checks++;
          for (const b of bad) errors.push(`[评审页-${l}-${vp.name}] ${b}`);
          await rshot(`评审页-${l}-${vp.name}`);
          await rpage.locator('[data-review-item="overall"]').scrollIntoViewIfNeeded();
          await rshot(`评审页-${l}-${vp.name}-底部`);
        });
    await step("评审：评审人逐项提交 → 自动关闭 → 会话里出现评审结论", async () => {
      await rapi("PATCH", "/auth/locale", { locale: "zh" });
      await rpage.evaluate(() => localStorage.setItem("kumi-locale", "zh"));
      await rpage.setViewportSize({ width: 1280, height: 800 });
      await rpage.goto(base + `/#/reviews/${rvId}`);
      await rpage.reload();
      const item = (n) => rpage.locator(`[data-review-item^="${n}"]`).first();
      await item("版本 1").getByRole("radio", { name: "通过" }).click();
      await item("版本 1").getByRole("radio", { name: "5 星" }).click();
      await item("版本 2").getByRole("radio", { name: "退回" }).click();
      await item("版本 2").getByRole("textbox").fill("「品质看得见」重复太多");
      await item("版本 3").getByRole("radio", { name: "弃权" }).click();
      const overall = rpage.locator('[data-review-item="overall"]');
      await overall.getByRole("radio", { name: "通过" }).click();
      await overall.getByRole("textbox").fill("整体可以，版本 2 再改改");
      await rshot("评审页-填写中");
      await rpage.getByRole("button", { name: "提交" }).click();
      await rpage.locator('[data-review-page="closed"]').waitFor({ timeout: 10000 });
      await rpage.getByText("评审结论 · ", { exact: false }).first().waitFor({ timeout: 10000 });
      await rshot("评审页-结束后");
      const d = (await api("GET", `/sessions/${rvSession}`)).body;
      if (!d.messages.some((m) => m.role === "custom" && m.data?.customType === "kumi.review_result")) throw new Error("会话里没有评审结论消息");
      if (d.runs.length !== 1) throw new Error("关掉「接着改」时不该发起运行");
    });
    // 会话里的评审结论与状态条：三种语言 × 三种视口
    for (const l of LOCALES) {
      await setLocale(l);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await step(`评审结论-${l}-${vp.name}`, async () => {
          await inspect(`评审结论-${l}-${vp.name}`, rvSession);
          const res = page.locator("[data-review-result]").first();
          await res.waitFor({ timeout: 10000 });
          await res.evaluate((el) => el.scrollIntoView({ block: "start" }));
          await page.waitForTimeout(150);
          const bad = await page.evaluate(geometry);
          checks++;
          for (const b of bad) if (!errors.includes(`[评审结论-${l}-${vp.name}] ${b}`)) errors.push(`[评审结论-${l}-${vp.name}] ${b}`);
          await shot(`评审结论-${l}-${vp.name}`);
          if (!(await page.locator('[data-review-status="closed"]').count())) throw new Error("卡片下方没有「评审已结束」");
        });
      }
    }
    await setLocale("zh");
    await page.setViewportSize({ width: 1280, height: 800 });
    // 模型发起：start_review 需要确认，确认卡里改说明后执行；发起人提前结束 → 以发起人身份接着运行
    let srSession = "";
    let srRun = "";
    await step("评审：start_review 的确认卡（三种语言 × 三种视口）", async () => {
      srSession = await newSession();
      const r0 = await runIn(srSession, "[评审卡片] 再来三版");
      if (r0.status !== "completed") throw new Error("运行没完成");
      const r = await api("POST", `/sessions/${srSession}/runs`, { input: "[发起评审] 请王评审看一下" });
      srRun = r.body.runId;
      const run = await waitRun(srRun, (x) => x.status === "awaiting_approval");
      if (run.actions[0]?.preview?.component !== "review") throw new Error("确认记录没有评审单预览");
      for (const l of LOCALES) {
        await setLocale(l);
        for (const vp of VIEWPORTS) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await inspect(`确认-发起评审-${l}-${vp.name}`, srSession);
          const card = page.locator("[data-approval]").first();
          await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
          await page.waitForTimeout(150);
          const allow = card.getByRole("button", { name: /^(允许执行|Allow|許可)$/ }).first();
          const box = await allow.boundingBox({ timeout: 5000 });
          if (!box || box.y < 0 || box.y + box.height > vp.height + 1) errors.push(`[确认-发起评审-${l}-${vp.name}] 主按钮不在视口内`);
          await shot(`确认-发起评审-${l}-${vp.name}`);
        }
      }
      await setLocale("zh");
      await page.setViewportSize({ width: 1280, height: 800 });
    });
    await step("评审：确认卡里改说明后执行 → 评审单按改后的说明建好", async () => {
      await page.goto(base + `/#/c/${srSession}`);
      await page.reload();
      const card = page.locator("[data-approval]").first();
      await card.getByText("王评审").first().waitFor({ timeout: 10000 });
      await card.getByRole("button", { name: "修改" }).click();
      await card.getByLabel("说明（可选）").fill("重点看版本 3 的紧迫感是否过头");
      await shot("确认-发起评审-修改中", card);
      await card.getByRole("button", { name: "修改后执行" }).click();
      const done = await waitRun(srRun);
      if (done.status !== "completed") throw new Error("运行没完成：" + done.status);
      const list = (await api("GET", `/sessions/${srSession}/reviews`)).body.reviews;
      const rv = (await api("GET", `/reviews/${list[0].id}`)).body;
      if (rv.instructions !== "重点看版本 3 的紧迫感是否过头") throw new Error("说明不是改后的：" + rv.instructions);
      await page.getByText("评审中 · 0/1").first().waitFor({ timeout: 10000 });
      // 发起人在评审页提前结束
      await page.goto(base + `/#/reviews/${list[0].id}`);
      await page.locator("[data-review-page]").waitFor({ timeout: 10000 });
      await shot("评审页-发起人视角");
      const before = bodies.length;
      await page.getByRole("button", { name: "结束评审" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "结束评审" }).click();
      await page.locator('[data-review-page="closed"]').waitFor({ timeout: 10000 });
      for (let i = 0; i < 150 && !bodies.slice(before).some((b) => (b.messages ?? []).some((m) => m.role === "user" && textOf(m).includes("<review_result>"))); i++) await page.waitForTimeout(100);
      if (!bodies.slice(before).some((b) => (b.messages ?? []).some((m) => m.role === "user" && textOf(m).includes("<review_result>")))) throw new Error("模型没收到 <review_result>");
      await page.goto(base + `/#/c/${srSession}`);
      await page.reload();
      await page.getByText("收到评审结论", { exact: false }).first().waitFor({ timeout: 15000 });
      await page.locator("[data-review-result]").first().waitFor({ timeout: 10000 });
      if (await page.getByText("<review_result>").count()) throw new Error("气泡里不应显示 <review_result> 块");
      await page.locator("[data-review-result]").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await shot("评审-接着运行后");
    });
    await rctx.close().catch(() => {});
  }
  // ---- 6. 第二轮走查的修正：read_attachment 的步骤、被取代的降级卡片收起成一行、侧栏「等你处理」
  if (SECTIONS.has("polish")) await step("附件读成行、被取代的卡片收起", async () => {
    const s = await newSession();
    const csv = "channel,spend,conversions\nMeta,52000,96\nGoogle Search with a very long campaign name that should wrap,61000,131\nLINE,18000,22\n";
    const r = await api("POST", `/sessions/${s}/runs`, { input: "[附件] 用附件做个总览", files: [{ name: "channels.csv", mimeType: "text/csv", data: Buffer.from(csv).toString("base64") }] });
    if (r.status !== 201) throw new Error("发起运行失败：" + JSON.stringify(r.body));
    const done = await waitRun(r.body.runId);
    if (done.status !== "completed") throw new Error("运行没完成：" + done.status + " " + (done.error ?? ""));
    const d = (await api("GET", `/sessions/${s}`)).body;
    const res = (id) => d.messages.find((m) => m.role === "toolResult" && m.data.toolCallId === id)?.data;
    if (res("call_att")?.isError) throw new Error("read_attachment 失败：" + textOf(res("call_att")));
    const st = ["call_att_bad", "call_att_ok"].map((id) => res(id)?.details?.verification?.status).join(",");
    if (st !== "degraded,verified") throw new Error("核对结果不对：" + st);
    if ((res("call_att_ok")?.details?.verification?.invalidSources ?? []).length) throw new Error("卡片自己的 id 不应算无效出处");
    for (const l of LOCALES) {
      await setLocale(l);
      for (const vp of VIEWPORTS) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const label = `附件-${l}-${vp.name}`;
        await page.goto(base + `/#/c/${s}`);
        await page.reload();
        await page.locator("[data-transcript]").waitFor({ timeout: 15000 });
        const row = page.locator("[data-superseded]").first();
        await row.waitFor({ timeout: 15000 });
        if ((await page.locator("[data-superseded] [data-card]").count()) !== 0) throw new Error(`[${label}] 被取代的卡片应默认收起`);
        const step = page.getByText(/「channels\.csv」を読み込み|读取「channels\.csv」|Read "channels\.csv"/).first();
        await step.waitFor({ timeout: 10000 });
        await step.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(150);
        const check = async (tag) => {
          const bad = await page.evaluate(geometry);
          checks++;
          // 收起的一行与步骤行：在正文列里、文字没被裁（只有带 title 的 truncate 可以省略）
          bad.push(
            ...(await page.evaluate(() => {
              const out = [];
              const col = document.querySelector("[data-transcript]").getBoundingClientRect();
              const els = [...document.querySelectorAll("[data-superseded] button, [data-step-status]")];
              for (const el of els) {
                const r = el.getBoundingClientRect();
                if (r.left < col.left - 1 || r.right > col.right + 1) out.push(`「${el.textContent.trim().slice(0, 24)}」超出正文列`);
                for (const t of [el, ...el.querySelectorAll("*")]) {
                  const cs = getComputedStyle(t);
                  if (cs.display === "inline" || !t.clientWidth) continue;
                  const ok = t.classList.contains("truncate") && t.getAttribute("title");
                  if (!ok && t.scrollWidth > t.clientWidth + 1 && [...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) out.push(`「${t.textContent.trim().slice(0, 24)}」被裁掉 ${t.scrollWidth}>${t.clientWidth}`);
                }
              }
              return out;
            })),
          );
          for (const b of bad) if (!errors.includes(`[${label}-${tag}] ${b}`)) errors.push(`[${label}-${tag}] ${b}`);
        };
        await check("收起");
        await shot(`${label}-收起`);
        await row.getByRole("button").first().click();
        await page.locator("[data-superseded] [data-card]").first().waitFor({ timeout: 5000 });
        await row.evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(150);
        await check("展开");
        await shot(`${label}-展开`);
      }
    }
    await setLocale("zh");
    await page.setViewportSize({ width: 1280, height: 800 });
  });
  if (SECTIONS.has("polish")) await step("侧栏「等你处理」：与运行状态条同一个词、同一个数", async () => {
    const s = await newSession();
    const r = await api("POST", `/sessions/${s}/runs`, { input: "[提问] 帮我策划双十一活动" });
    await waitRun(r.body.runId, (x) => x.status === "awaiting_approval");
    await page.goto(base + `/#/c/${s}`);
    await page.reload();
    await page.locator("[data-question]").first().waitFor({ timeout: 15000 });
    // 等你确认时底栏写「等你确认」、不显示计时（UX 审查 #23）
    await page.getByRole("button", { name: "等你确认" }).first().waitFor({ timeout: 10000 });
    await page.locator("[data-run-status]").getByText("等你确认").first().waitFor({ timeout: 10000 });
    if (await page.getByText("待确认", { exact: true }).count()) throw new Error("侧栏还在写「待确认」");
    // 标题规则（docs/ui-patterns.md「运行中与等待」）：等你处理在前；别的会话在你离开时跑完的，同一个括号里再写「M 个新结果」
    if (!/^（1 项等你处理(?: · \d+ 个新结果)?）/.test(await page.title())) throw new Error("标签页标题不对：" + (await page.title()));
    await shot("等你处理-侧栏与状态条");
    await page.locator("[data-question]").getByRole("button", { name: "跳过，让 Agent 自己判断" }).click();
    await waitRun(r.body.runId);
  });
} catch (e) {
  errors.push("走查中断：" + e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill("SIGTERM");
  model.close();
  platform.close();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(`截图：${out}（${shots} 张；几何检查 ${checks} 次；模型请求 ${bodies.length} 次）`);
if (errors.length) {
  console.log("问题：\n" + errors.map((e) => " - " + e).join("\n"));
  process.exitCode = 1;
} else console.log("交互卡片走查通过");
