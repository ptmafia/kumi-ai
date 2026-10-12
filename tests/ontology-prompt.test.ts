// 系统提示词里的本体摘要（计划 M1-7，设计 §4.2）：位置在「## 运行约束」与 <available_skills> 之间；两次构建字节相同；
// 超预算按「指标 → 类型 → 关系 → 说明」降级成只列名字；只绑场景时只出现场景引用的公共类型；加载抛错时提示词照常生成。
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setupTestDb, teardownTestDb, seedWorkspace } from "./helpers/db.ts";
import { addFakeIntegrations, publishDtcCore, publishPromo } from "./helpers/ontology-live.ts";
import { startFakePlatforms } from "./helpers/fake-ad-platforms.ts";

await setupTestDb("ontology-prompt");
await import("../server/assets/hooks");
await import("../server/ontology/instance-hooks.ts");
const fake = await startFakePlatforms();
after(async () => {
  await fake.close();
  await teardownTestDb();
});
const { loadRuntime } = await import("../server/ontology/runtime.ts");
const { ontologySummary, estimateTokens, SUMMARY_TOKEN_BUDGET } = await import("../server/ontology/summary.ts");
const { buildSystemPrompt } = await import("../server/runtime.ts");
const { defaultAgent } = await import("../shared/types.ts");

const { ctx } = await seedWorkspace({ workspaceId: "ws_onto_prompt", userId: "u_prompt", name: "Prompt" });
await addFakeIntegrations(ctx, fake);
const coreId = await publishDtcCore(ctx);
const promoId = await publishPromo(ctx);

const skill = { id: "skill_x", kind: "skill", name: "campaign-brief", data: { description: "写投放简报", body: "", frontmatter: {}, files: [], version: "1", digest: "x" } } as any;

test("位置：在「## 运行约束」之后、技能目录之前；两次构建字节完全相同；不带时间与对象数", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId], actions: [] });
  const a = ontologySummary(rt, "zh");
  const b = ontologySummary(await loadRuntime(ctx, { ids: [coreId], actions: [] }), "zh");
  assert.equal(a, b);
  assert.match(a, /^<ontology core="v1">/);
  assert.match(a, /<\/ontology>$/);
  assert.match(a, /广告活动 `campaign`（同义词：广告系列、投放计划） · 实时/);
  assert.match(a, /营销活动 `marketing_initiative`.* · 团队维护/);
  assert.match(a, /营销活动 —包含→ 广告活动 `initiative_campaigns`/);
  assert.match(a, /ROAS（平台口径） `platform_roas`@1/);
  // 自有口径 ROAS 暂不可算，附原因与对照指标
  assert.match(a, /ROAS `roas`@1.*暂不可算：要先把数据同步存储下来才能算，这项功能还没开放 · 可以改用「ROAS（平台口径）」`platform_roas`/);
  // 挂在类型上的说明不进摘要（P1 E3：取数时随结果给出），只写条数
  assert.doesNotMatch(a, /平台口径的 ROAS 是各平台自报的转化价值除以花费/);
  assert.match(a, /## AI 指令\n- AI 指令 1 条：取数时随结果给出\n/);
  assert.match(a, /数字一律用 compute_metric 算/);
  assert.match(a, /context 传用户的原话）；coverage 为 full 时直接用第一个候选，并在回答里说明选的是哪个；partial 时用 ask_user/);
  assert.doesNotMatch(a, /\d{4}-\d{2}-\d{2}|对象数|数据截至/);
  assert.doesNotMatch(a, /## 可以执行的动作/, "没选动作时不列");

  const prompt = buildSystemPrompt({ ...defaultAgent, prompt: "你是投放分析助手" }, [skill], [], [], undefined, undefined, a);
  const run = prompt.indexOf("## 运行约束");
  const onto = prompt.indexOf("<ontology");
  const skills = prompt.indexOf("<available_skills>");
  assert.ok(run >= 0 && onto > run && skills > onto, `${run} < ${onto} < ${skills}`);
  assert.equal(prompt, buildSystemPrompt({ ...defaultAgent, prompt: "你是投放分析助手" }, [skill], [], [], undefined, undefined, ontologySummary(rt, "zh")));
  // 没有本体时与原来逐字符相同
  assert.equal(buildSystemPrompt({ ...defaultAgent, prompt: "x" }, [skill], []), buildSystemPrompt({ ...defaultAgent, prompt: "x" }, [skill], [], [], undefined, undefined, ""));
});

test("只绑场景：只出现场景引用的公共类型，场景各一句话；英文框架文字按界面语言", async () => {
  const rt = await loadRuntime(ctx, { ids: [promoId], actions: [] });
  const s = ontologySummary(rt, "zh");
  assert.match(s, /^<ontology core="v1" scenarios="promo@1">/);
  assert.match(s, /场景「大促复盘」（promo）v1：大促复盘场景/);
  assert.doesNotMatch(s, /公共本体「/, "公共本体没绑定时不写公共本体一句话");
  assert.match(s, /`marketing_initiative`/);
  assert.doesNotMatch(s, /`session_daily`|`shop`|`customer`/, "没引用的公共类型不出现");
  assert.match(s, /大促复盘只看营销活动关联的广告活动/);
  assert.match(s, /`platform_roas`@1/);
  assert.match(s, /`orders`@/, "度量落在场景引用的公共类型上的公共指标也出现（走查 10 阻断 2）");

  const en = ontologySummary(rt, "en");
  assert.match(en, /## Object types/);
  assert.match(en, /## Metrics/);
  assert.match(en, /Use compute_metric for every number/);
});

test("超预算：先把指标降级成只列名字，再降级类型；降级后仍然确定", async () => {
  const rt = await loadRuntime(ctx, { ids: [coreId], actions: [] });
  const full = ontologySummary(rt, "zh");
  assert.ok(estimateTokens(full) <= SUMMARY_TOKEN_BUDGET, `夹具本身不超预算：${estimateTokens(full)}`);
  assert.doesNotMatch(full, /本体较大/);
  // 预算刚好放不下完整的指标：指标降级成一行名字，类型保持完整
  const metricsShort = ontologySummary(rt, "zh", { budget: estimateTokens(full) - 1 });
  assert.match(metricsShort, /本体较大，部分内容只列名字/);
  assert.match(metricsShort, /## 指标\n订单金额 `net_sales`@1、/);
  assert.match(metricsShort, /广告活动 `campaign`（同义词：广告系列、投放计划） · 实时/);
  // 再小：类型也只列名字
  const typesShort = ontologySummary(rt, "zh", { budget: estimateTokens(metricsShort) - 1 });
  assert.match(typesShort, /## 对象类型\n广告账户 `ad_account`、/);
  assert.ok(estimateTokens(typesShort) < estimateTokens(metricsShort));
  assert.equal(typesShort, ontologySummary(rt, "zh", { budget: estimateTokens(metricsShort) - 1 }), "降级后仍然确定");
});

test("没有绑定 / 都没发布：空串；加载抛错时 harness 照常生成提示词（只是没有这一节）", async () => {
  assert.equal(ontologySummary(null, "zh"), "");
  assert.equal(ontologySummary(await loadRuntime(ctx, { ids: [], actions: [] }), "zh"), "");
  // 坏掉的运行时（types 不是 Map）：ontologySummary 抛错，harness 的 try/catch 兜住
  assert.throws(() => ontologySummary({ core: { v: 1 }, scenarios: [], types: { size: 1 } } as any, "zh"));
});

test("说明（P1 E3）：摘要只列全局说明；挂在类型 / 指标上的写一行「说明 N 条：取数时随结果给出」；输出确定", async () => {
  const base = await loadRuntime(ctx, { ids: [coreId], actions: [] });
  const def = base!.core!.def;
  const extra = [
    { name: "z_refund", on: "campaign", text: "退款按回写日期算，不是下单日期", triggers: ["退款"] },
    { name: "a_roas", metric: "platform_roas", text: "平台 ROAS 不含退款" },
    { name: "m_global", text: "金额不换算币种。" },
  ];
  const rt = { ...base!, core: { ...base!.core!, def: { ...def, guidance: [...def.guidance, ...extra] } } } as typeof base;
  const s = ontologySummary(rt, "zh");
  assert.doesNotMatch(s, /退款按回写日期算|平台 ROAS 不含退款|平台口径的 ROAS 是各平台自报/, "挂着的说明不进摘要");
  assert.match(s, /## AI 指令\n- 金额不换算币种。\n- AI 指令 3 条：取数时随结果给出\n## 规则/, "全局说明照列，最后一行写条数");
  const reversed = { ...rt!, core: { ...rt!.core!, def: { ...rt!.core!.def, guidance: [...rt!.core!.def.guidance].reverse() } } } as typeof rt;
  assert.equal(s, ontologySummary(reversed, "zh"), "说明的顺序不影响输出");
  assert.match(ontologySummary(rt, "en"), /\n- AI instructions: 3, given along with query results\n/);
  // 没有挂着的说明时不写这一行
  const none = { ...base!, core: { ...base!.core!, def: { ...def, guidance: [extra[2]] } } } as typeof base;
  assert.doesNotMatch(ontologySummary(none, "zh"), /取数时随结果给出/);
});
