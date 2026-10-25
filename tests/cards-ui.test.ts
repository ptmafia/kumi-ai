/**
 * 交互卡片前端（spec §3.8、§13）：卡片外壳（出处、降级说明、动作、渠道提示）、各类型正文、会话里的位置（show_card 步骤变成独立卡片项）、
 * 步骤标记不显示、注册表接管了 Transcript 里按工具名硬编码的卡片。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardView, CARD_BODIES } from "../src/features/cards/CardView.tsx";
import { CardEnvContext } from "../src/features/cards/CardImage.tsx";
import { columnWidths, visibleColumns } from "../src/features/cards/bodies/Table.tsx";
import { niceTicks, barPath, labelEvery } from "../src/features/cards/charts/scale.ts";
import { TOOL_CARDS } from "../src/features/cards/registry.tsx";
import { buildTurns } from "../src/features/conversation/model.ts";
import { resolveCard } from "../shared/cards/resolve.ts";
import { parseCardSpec } from "../shared/cards/schema.ts";
import { CARD_TYPES, type CardDetails } from "../shared/cards/types.ts";
import { formatNumber } from "../src/features/cards/format.ts";

const src = { stepId: "call_m", label: "示例营销指标", ok: true, text: "", value: { a: 12000, b: 10000, rows: [{ ch: "Meta", spend: 100 }, { ch: "Google", spend: 200 }] } };
function details(raw: unknown): CardDetails {
  const p = parseCardSpec(raw);
  if (!p.ok) throw new Error(p.error);
  const r = resolveCard(p.spec, (id) => (id === "call_m" ? src : undefined));
  return { kind: "card", v: 1, ...r };
}
const render = (d: CardDetails, props: Record<string, unknown> = {}, env: Record<string, unknown> = {}) =>
  renderToStaticMarkup(h(CardEnvContext.Provider, { value: { sessionId: "s1", ...env } }, h(CardView, { details: d, ...props })));

test("注册表：11 种卡片都有正文组件；原来硬编码在 Transcript 里的工具卡片都进了注册表", () => {
  assert.deepEqual(Object.keys(CARD_BODIES).sort(), [...CARD_TYPES].sort());
  for (const tool of ["create_artifact", "save_asset", "publish_app", "preview_app", "save_integration", "test_integration"]) assert.ok(TOOL_CARDS[tool], tool);
  const transcript = readFileSync(new URL("../src/features/conversation/Transcript.tsx", import.meta.url), "utf8");
  // 发布失败的说明（PublishFailedCard）例外：不挂在步骤原位置，只在运行结束时仍没发布成功才出现在这一轮末尾（workLayout.unresolved）
  for (const name of ["PreviewCard", "AppPublishedCard", "IntegrationCard", "NeedsConnectionCard", "FileArtifactCard"]) assert.doesNotMatch(transcript, new RegExp(`<${name}\\b`), `${name} 应当从注册表渲染`);
});

test("核对通过的 KPI：显示数值、变化率、出处；没有降级说明", () => {
  const html = render(details({ type: "kpi", title: "近 7 天", data: { items: [{ label: "访问", value: { $ref: "call_m#/a" }, compare: { value: { $ref: "call_m#/b" }, label: "前 7 天" }, goodWhen: "up" }] } }));
  assert.match(html, /12,000/);
  assert.match(html, /\+20%/);
  assert.match(html, /来源：.*示例营销指标/);
  assert.doesNotMatch(html, /没有找到出处/);
  assert.match(html, /text-ok-fg/, "变好了用正向色");
});

test("降级的卡片：顶部说明、KPI 改成标签：值列表、不显示出处；图表不画图改成表格", () => {
  const kpi = render(details({ type: "kpi", title: "编的", data: { items: [{ label: "收入", value: 99999 }] } }));
  assert.match(kpi, /这些数字没有找到出处，只按文字显示/);
  assert.match(kpi, /<dl/);
  assert.doesNotMatch(kpi, /来源：/);
  const chart = render(details({ type: "chart", title: "趋势", data: { kind: "bar", x: { key: "ch", label: "渠道", type: "category" }, series: [{ key: "spend", label: "花费" }], rows: [{ ch: "Meta", spend: 999 }] } }));
  assert.doesNotMatch(chart, /<svg[^>]*role="img"/);
  assert.match(chart, /<table/);
});

test("核对通过的图表画 SVG，带「图表 / 表格」切换；单系列不显示图例", () => {
  const html = render(details({ type: "chart", title: "花费", data: { kind: "bar", x: { key: "ch", label: "渠道", type: "category" }, series: [{ key: "spend", label: "花费" }], rows: { $ref: "call_m#/rows" } } }));
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="花费"/);
  assert.match(html, /role="radiogroup" aria-label="显示方式"/);
  assert.doesNotMatch(html, /aria-label="图例"/);
});

test("动作：要求选择的按钮没选时不可点，并写明原因；查看者看不到 reply 按钮；save 只在能存时出现", () => {
  const d = details({ type: "compare", title: "选稿", data: { items: [{ id: "A", title: "A", body: "x" }, { id: "B", title: "B", body: "y" }] }, actions: [{ id: "use", label: "用这个", kind: "reply", requires: "selection", style: "primary" }, { id: "keep", label: "存起来", kind: "save" }] });
  const html = render(d, { onAction: async () => true, onSave: () => {} });
  assert.match(html, /<button[^>]*disabled=""[^>]*>用这个<\/button>/);
  assert.match(html, /先在卡片上选择，再点「用这个」/);
  assert.match(html, />存起来</);
  const viewer = render(d, {}, { readOnly: true });
  assert.doesNotMatch(viewer, />用这个</);
  assert.doesNotMatch(viewer, />存起来</);
  assert.doesNotMatch(viewer, /role="checkbox"/, "只读时不能选");
});

test("邮件：HTML 在无脚本的沙箱里（sandbox 为空、CSP 不加载外部资源），渠道提示标出退订缺失", () => {
  const html = render(details({ type: "email", title: "邮件", data: { fromName: "Kumi", fromAddress: "a@b.co", subject: "十月上新", html: '<p>hi</p><img src="https://cdn.example.com/x.png"><script>alert(1)</script>' } }));
  assert.match(html, /<iframe[^>]*sandbox=""/);
  assert.match(html, /default-src &#x27;none&#x27;|default-src 'none'|default-src &amp;#x27;none/);
  assert.match(html, /没有找到退订链接/);
  assert.match(html, /显示图片/);
});

test("Google 广告：超过 30 宽度的标题标出来；Meta 的按钮文字按界面语言", () => {
  const g = render(details({ type: "google_ad", title: "RSA", data: { type: "responsive_search", headlines: ["十月上新全场满三百减八十元限时三天", "b", "c"], descriptions: ["d1", "d2"], finalUrl: "https://example.com", path1: "sale" } }));
  assert.match(g, /第 1 条标题长度 34，超过上限 30/);
  const m = render(details({ type: "meta_ad", title: "Meta", data: { pageName: "Kumi", placement: "feed", primaryText: "上新", media: [{ url: "https://evil.example/a.png" }], cta: "SHOP_NOW", linkUrl: "https://example.com" } }));
  assert.match(m, /立即购买/);
  assert.match(m, /赞助内容/);
  assert.match(m, /evil\.example/, "没在会话里出现过的外链图片不加载，只显示主机名");
});

test("表格：放不下的列按 priority 收进「更多」，1280 宽下最多 6 列", () => {
  const cols = Array.from({ length: 12 }, (_, i) => ({ key: "c" + i, label: "列" + i, type: "text" as const, ...(i === 11 ? { priority: 1 as const } : {}) }));
  const wide = visibleColumns(cols, 720, false);
  assert.equal(wide.shown.length, 6);
  assert.ok(wide.shown.some((c) => c.key === "c11"), "priority 1 的列优先显示");
  assert.equal(visibleColumns(cols, 320, true).shown.length, 2);
});

test("表格：1280 宽时数字列不被文字列挤进「更多」（真实模型走查 8：单次互动成本、粉丝数、报价被收起来）", () => {
  const cols = [
    { key: "name", label: "达人", type: "text" as const },
    { key: "platform", label: "平台", type: "text" as const },
    { key: "tier", label: "级别", type: "text" as const },
    { key: "note", label: "备注", type: "text" as const },
    { key: "date", label: "合作日期", type: "date" as const },
    { key: "cpe", label: "单次互动成本", type: "currency" as const },
    { key: "fans", label: "粉丝数", type: "number" as const },
    { key: "price", label: "报价", type: "currency" as const },
  ];
  // 1280 宽视口下卡片正文约 650px
  const v = visibleColumns(cols, 650, false);
  for (const k of ["name", "cpe", "fans", "price"]) assert.ok(v.shown.some((c) => c.key === k), `${k} 应该显示：${v.shown.map((c) => c.key)}`);
  assert.ok(v.hidden.every((c) => c.type === "text" || c.type === "date"));
  // 显示顺序仍按原来的列顺序
  assert.deepEqual(v.shown.map((c) => c.key), cols.filter((c) => v.shown.includes(c)).map((c) => c.key));
});

test("表格：只有几个格子没找到出处时只标那几个格子，来源照常显示", () => {
  const d = details({ type: "table", title: "按平台", data: { columns: [{ key: "p", label: "平台", type: "text" }, { key: "cost", label: "费用", type: "currency" }], rows: [{ p: "小红书", cost: 100 }, { p: "抖音", cost: 200 }] } });
  const html = render({ ...d, card: { ...d.card, sources: [{ stepId: "s1", label: "合作费用" }] }, verification: { status: "degraded", checked: 2, unverified: ["data/rows/1/cost"], invalidSources: [] } });
  assert.ok(!html.includes("这些数字没有找到出处，只按文字显示"), "表格不再整张标降级");
  assert.match(html, /有 1 个数字没有找到出处/);
  assert.equal((html.match(/data-unverified/g) ?? []).length, 1, "只标出没找到出处的那个格子");
  assert.match(html, /合作费用/, "来源照常显示");
});

test("图表刻度与柱子路径", () => {
  assert.deepEqual(niceTicks(0, 12000, 4), [0, 5000, 10000, 15000]);
  assert.deepEqual(niceTicks(-5, 5, 4), [-5, -2.5, 0, 2.5, 5]);
  assert.deepEqual(niceTicks(0, 0), [0, 1]);
  assert.match(barPath(0, 100, 20, 10), /^M0,100V24Q0,20 4,20H6Q10,20 10,24V100Z$/);
  assert.equal(labelEvery(30, 300, 64), 7);
});

test("数字格式：百分比是比例（>1.5 按已是百分数）、币种来自数据", () => {
  assert.equal(formatNumber(0.025, "percent"), "2.5%");
  assert.equal(formatNumber(12.3, "percent"), "12.3%");
  assert.match(formatNumber(1234.5, "currency:USD"), /\$1,23[45]/);
  assert.equal(formatNumber(null), "—");
});

test("会话：show_card 的步骤变成独立的卡片项（前后步骤各成一组），结果里的 [step:id] 不显示", () => {
  const label = (name: string) => ({ kind: "tool" as const, kindLabel: "工具", name });
  const turns = buildTurns({
    messages: [
      { id: "u1", role: "user", content: "看看", data: { content: "看看" }, runId: "r", createdAt: 1 },
      {
        id: "a1",
        role: "assistant",
        content: "",
        data: { content: [{ type: "toolCall", id: "call_m", name: "tool_x", arguments: {} }, { type: "toolCall", id: "call_c", name: "show_card", arguments: { type: "kpi" } }, { type: "toolCall", id: "call_n", name: "tool_y", arguments: {} }] },
        runId: "r",
        createdAt: 2,
      },
      { id: "t1", role: "toolResult", content: "", data: { toolCallId: "call_m", content: [{ type: "text", text: "[step:call_m]" }, { type: "text", text: '{"a":1}' }] }, runId: "r", createdAt: 3 },
      { id: "t2", role: "toolResult", content: "", data: { toolCallId: "call_c", content: [{ type: "text", text: "已展示卡片" }], details: { kind: "card", v: 1 } }, runId: "r", createdAt: 4 },
      { id: "t3", role: "toolResult", content: "", data: { toolCallId: "call_n", content: [{ type: "text", text: "[step:call_n]" }, { type: "text", text: "ok" }] }, runId: "r", createdAt: 5 },
    ] as any,
    running: false,
    partial: "",
    tools: {},
    approvals: [],
    notices: [],
    error: null,
    label: label as any,
  });
  const items = turns[0].items;
  assert.deepEqual(items.map((i) => i.type), ["steps", "card", "steps"]);
  const first = items[0] as any;
  assert.equal(first.steps[0].result, '{"a":1}');
  const card = items[1] as any;
  assert.equal(card.step.resultEntryId, "t2");
  assert.deepEqual(card.step.details, { kind: "card", v: 1 });
});

test("确认卡带预览：影响面、渠道组件、提示；有可修改字段时给「修改」；编辑时只出现 editable 的输入框", async () => {
  const { ApprovalCard } = await import("../src/features/conversation/ApprovalCard.tsx");
  const { PreviewPanel } = await import("../src/features/cards/PreviewPanel.tsx");
  const preview = {
    component: "email" as const,
    data: { subject: "十月上新", fromName: "Kumi", fromAddress: "a@b.co", html: "<p>hi</p>", recipients: 4200 },
    impact: [
      { label: "收件人数", value: 4200, format: "count" as const },
      { label: "发送时间", value: null, failed: true },
    ],
    editable: ["/subject", "/send_at"],
    schema: { type: "object" },
    fields: { subject: "/subject", html: "/html", sendAt: "/send_at" },
    warnings: [{ path: "html", rule: "email_unsubscribe_missing" as const }],
  };
  const approval = { actionId: "act_1", name: "邮件 · 发送", tool: "int_x_send", agentId: "a", args: { subject: "十月上新", html: "<p>hi</p>", send_at: "2026-10-10T09:00:00+08:00" }, preview };
  const html = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "邮件 · 发送", timeoutSeconds: 1800, canEdit: true, onDecide: async () => {} }));
  assert.match(html, /aria-label="影响面"/);
  assert.match(html, /4,200/);
  assert.match(html, /没能取到/);
  assert.match(html, /没有找到退订链接/);
  assert.match(html, /<iframe[^>]*sandbox=""/);
  assert.match(html, />直接改</);
  assert.match(html, />允许执行</);
  assert.match(html, /sticky bottom-0/, "按钮栏在卡片底部吸住，卡片高于视口时仍可点");
  const editing = renderToStaticMarkup(h(PreviewPanel, { preview, args: approval.args, editing: true, onArgs: () => {} }));
  assert.match(editing, /只能修改下面这些内容/);
  assert.match(editing, /<input[^>]*value="十月上新"/);
  assert.match(editing, /type="datetime-local"[^>]*value="2026-10-10T09:00"/);
  assert.match(editing, /时区 \+08:00/);
  assert.doesNotMatch(editing, /<textarea/, "html 不在 editable 里，不给输入框");
  const viewer = renderToStaticMarkup(h(ApprovalCard, { approval, source: null, label: "x", timeoutSeconds: 1800, canEdit: false, onDecide: async () => {} }));
  assert.doesNotMatch(viewer, />直接改</);
});

test("真实模型走查 #5：有动作的卡片，动作栏吸在滚动区底部（长的对比卡片滚动时按钮一直看得见），「回到最新」不盖住它", () => {
  const d = details({ type: "compare", title: "选稿", data: { items: [{ id: "A", title: "A", body: "x" }, { id: "B", title: "B", body: "y" }], select: "single" }, actions: [{ id: "use", label: "用这个", kind: "reply", requires: "selection" }] });
  const html = render(d, { onAction: async () => true });
  assert.match(html, /<section[^>]*data-card-actions=""/);
  assert.match(html, /<footer data-sticky-actions="" class="[^"]*sticky bottom-0[^"]*"/, "吸底的按钮行标了 data-sticky-actions：提示（toast）会避开它（界面扫描 I1）");
  // 只读（存下来的卡片、查看者）没有动作：不吸底
  const ro = render(details({ type: "kpi", title: "k", sources: [{ stepId: "call_m" }], data: { items: [{ label: "a", value: { $ref: "call_m#/a" } }] } }), {}, { readOnly: true });
  assert.doesNotMatch(ro, /sticky bottom-0/);
  assert.doesNotMatch(ro, /data-card-actions/);
  // 「回到最新」放在输入框底栏（设计走查 C-02），不浮在滚动区上，盖不住吸底的动作栏
  assert.match(readFileSync("src/features/conversation/ConversationPage.tsx", "utf8"), /trailing=\{<JumpToLatest\b/);
});

test("真实模型走查 #6：存卡片先起名（默认卡片标题，可改）；资产详情页的 ⋯ 里能重命名（存下来的消息与页面 / 文件 / 应用都能）", () => {
  const card = readFileSync("src/features/cards/CardView.tsx", "utf8");
  assert.match(card, /<NameDialog[\s\S]*?initial=\{card\.title\}[\s\S]*?allowUnchanged/);
  assert.match(readFileSync("src/features/conversation/useConversation.ts", "utf8"), /\(entryId: string, name\?: string\)[\s\S]*?\/assets\/messages", \{ sessionId, entryId, \.\.\.\(name \? \{ name \} : \{\}\)/);
  const other = readFileSync("src/features/assets/OtherAssetPage.tsx", "utf8");
  assert.match(other, /onSelect=\{\(\) => setRenaming\(true\)\}>\{t\("重命名"\)\}/);
  assert.match(other, /<NameDialog[\s\S]*?patch\(`\/assets\/\$\{asset\.id\}`, \{ name \}\)/);
  assert.match(readFileSync("src/features/assets/AssetHeader.tsx", "utf8"), /onRename && <DropdownMenuItem onSelect=\{onRename\}>\{t\("重命名"\)\}/);
  assert.match(readFileSync("src/features/assets/AssetDetailPage.tsx", "utf8"), /onRename=\{canEdit && !old \?/);
  // 同一个对话框（资产库列表的重命名 / 新建目录也用它），不写第二份
  assert.match(readFileSync("src/features/assets/AssetsPage.tsx", "utf8"), /import \{ NameDialog \} from "@\/components\/NameDialog"/);
});

test("服务端生成的卡片按界面语言重写标题（N9a-2）：本体动作的评审卡「动作「对象」」由动作标题与对象名重拼；没有对象时就是动作标题", async () => {
  const { localizeServerCard } = await import("../src/features/cards/CardView.tsx");
  const card = (data: Record<string, unknown>) => ({ type: "ontology_action", title: "SERVER", data: { title: "调整日预算", ...data }, sources: [], actions: [], warnings: [] }) as any;
  assert.equal(localizeServerCard(card({ objectTitle: "品牌词 B" })).title, "调整日预算「品牌词 B」");
  assert.equal(localizeServerCard(card({})).title, "调整日预算");
});

test("表格的短列（状态）留够整段文字的宽度、不换行（演示走查：「在售」被竖着折成两行）；420 与 1280 宽都一样", () => {
  const cols = [
    { key: "title", label: "商品", type: "text" as const },
    { key: "status", label: "状态", type: "text" as const },
    { key: "price", label: "价格", type: "currency" as const },
    { key: "qty", label: "可售数量", type: "number" as const },
  ];
  const rows = [
    { title: "VIVAIA Regina Pro 尖头平底鞋（经典黑 · 防水再生材料 · 软底舒适）", status: "在售", price: 139, qty: 128 },
    { title: "VIVAIA Margot 2.0 方头玛丽珍鞋（燕麦色 · 可机洗针织鞋面）", status: "在售", price: 129, qty: 4 },
    { title: "VIVAIA Aria 5° 尖头单鞋（樱花粉 · 轻量防滑大底）", status: "草稿", price: 119, qty: 0 },
  ];
  for (const width of [340, 1100]) {
    const w = columnWidths(cols, rows, width);
    assert.equal(Math.round(w.reduce((a, b) => a + b, 0)), 100);
    const statusPx = (w[1] / 100) * width;
    // 「在售」两个全角字 ≈ 28px，加左右内边距 16px
    assert.ok(statusPx >= 44, `${width} 宽时「状态」列只有 ${statusPx.toFixed(1)}px：${w}`);
    assert.ok(w[0] > w[1], `商品名仍是最宽的列：${w}`);
  }
  // 短列不换行
  const html = render(details({ type: "table", title: "t", data: { columns: cols, rows } }));
  const statusCells = [...html.matchAll(/<td class="([^"]*)">(在售|草稿)<\/td>/g)].map((m) => m[1]);
  assert.equal(statusCells.length, 3, html.slice(0, 400));
  for (const c of statusCells) assert.match(c, /whitespace-nowrap/);
  assert.doesNotMatch([...html.matchAll(/<td class="([^"]*)">VIVAIA/g)].map((m) => m[1]).join(" "), /whitespace-nowrap/, "长商品名照常换行");
  // 数字列照旧可以折（带单位、没找到出处的提示图标，不换行会被裁掉）
  for (const m of html.matchAll(/<td class="([^"]*tabular-nums[^"]*)"/g)) assert.doesNotMatch(m[1], /whitespace-nowrap/);
});

test("表格列宽按内容分（复测 P2：活动名一列和「名次」一样宽，名字折 3–4 行）：名字列最宽，名次、金额列窄", () => {
  const cols = [
    { key: "rank", label: "名次", type: "number" as const },
    { key: "campaign", label: "广告活动", type: "text" as const },
    { key: "roas", label: "ROAS（平台口径）", type: "number" as const },
    { key: "spend", label: "花费", type: "currency" as const },
  ];
  const rows = [
    { rank: 1, campaign: "【常规】双十一预热-新客拉新-女装-ASC+", roas: 0, spend: 137.22 },
    { rank: 2, campaign: "【测试】直播间引流-女装-再营销-08", roas: 0, spend: 111.96 },
    { rank: 3, campaign: "【常规】秋冬新品-兴趣定向-广泛-02", roas: 0, spend: 105.41 },
  ];
  const w = columnWidths(cols, rows);
  assert.equal(Math.round(w.reduce((a, b) => a + b, 0)), 100);
  assert.ok(w[1] >= 50, `活动名占一半以上：${w}`);
  assert.ok(w[0] < 10 && w[3] < 15, `名次、花费窄：${w}`);
  // 渲染出 colgroup
  assert.ok(w[2] < 20, `ROAS 列表头可以折行，不按整个表头算宽：${w}`);
  const html = render(details({ type: "table", title: "t", data: { columns: cols, rows } }));
  const cg = [...(html.match(/<colgroup>(.*?)<\/colgroup>/)?.[1] ?? "").matchAll(/width:([\d.]+)%/g)].map((m) => Number(m[1]));
  assert.deepEqual(cg, w, "渲染出同样的 colgroup");
});
