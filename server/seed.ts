import { defaultAgent } from "../shared/types";
import { id, now, transaction, addResource, type Context } from "./store";
import { repo } from "./db/data-source.ts";
import { Workspaces, Memberships } from "./db/entities.ts";
import { importSkill } from "./skills";
import { translate, type Locale } from "../shared/i18n/index.ts";

export const exampleSkill = `---
name: landing-page-diagnosis
description: 分析落地页转化下降、广告流量质量与漏斗问题。当用户询问转化率、页面效果或营销优化时使用。
license: MIT
metadata:
  author: Pi Studio
  version: "1.0"
---
# 落地页诊断

## 分析顺序
1. 确认目标页面、转化事件、时间范围和比较周期。
2. 检查指标定义、样本量和数据完整性。
3. 使用已授权工具获取数据；明确区分示例数据与实际业务数据。
4. 按流量来源、设备和漏斗步骤拆解变化。
5. 输出已知事实、待验证假设、下一步实验与成功指标。

## 输出要求
- 每个结论给出依据，缺失信息要明确列出。
- 相关性不能直接当作因果关系。
- 没有页面内容时，不推断具体设计问题。
- 涉及投放、预算、消息发送时，先给出建议，等用户确认后再做。
`;
/** 示例技能的英文、日文版本（技能正文是给模型读的，按工作空间创建者的语言写） */
const exampleSkillEn = `---
name: landing-page-diagnosis
description: Analyze landing page conversion drops, ad traffic quality and funnel issues. Use when the user asks about conversion rates, page performance or marketing optimization.
license: MIT
metadata:
  author: Pi Studio
  version: "1.0"
---
# Landing page diagnosis

## Analysis order
1. Confirm the target page, conversion event, time range and comparison period.
2. Check metric definitions, sample size and data completeness.
3. Use authorized tools to fetch data; clearly separate sample data from real business data.
4. Break the change down by traffic source, device and funnel step.
5. Report known facts, hypotheses to verify, next experiments and success metrics.

## Output requirements
- Back every conclusion with evidence and list missing information explicitly.
- Do not treat correlation as causation.
- Without page content, do not infer specific design problems.
- For ad spend, budgets or outbound messages, give a recommendation first and act only after the user confirms.
`;
const exampleSkillJa = `---
name: landing-page-diagnosis
description: ランディングページのコンバージョン低下、広告流入の質、ファネルの問題を分析する。コンバージョン率、ページの成果、マーケティング改善について聞かれたときに使う。
license: MIT
metadata:
  author: Pi Studio
  version: "1.0"
---
# ランディングページ診断

## 分析の順序
1. 対象ページ、コンバージョンイベント、期間、比較期間を確認する。
2. 指標の定義、サンプル数、データの完全性を確認する。
3. 許可されたツールでデータを取得し、サンプルデータと実際の業務データを明確に区別する。
4. 流入元、デバイス、ファネルの段階ごとに変化を分解する。
5. 判明している事実、検証すべき仮説、次の実験、成功指標をまとめる。

## 出力の要件
- すべての結論に根拠を示し、不足している情報は明記する。
- 相関を因果関係として扱わない。
- ページの内容がない場合、具体的なデザインの問題を推測しない。
- 広告配信、予算、メッセージ送信に関わる場合は、まず提案し、ユーザーが確認してから実行する。
`;
const EXAMPLE_SKILL: Record<Locale, string> = { zh: exampleSkill, en: exampleSkillEn, ja: exampleSkillJa };

export async function createWorkspace(
  userId: string,
  name: string,
  locale: Locale = "zh",
  withExample = true,
) {
  const tr = (s: string) => translate(locale, s);
  const wid = id("ws"),
    ctx: Context = { workspaceId: wid, userId, role: "owner" };
  await transaction(async () => {
    await repo(Workspaces).insert({
      id: wid,
      name,
      createdAt: now(),
      settings: "{}",
      secret: null,
    });
    await repo(Memberships).insert({ workspaceId: wid, userId, role: "owner" });
  });
  if (withExample) {
    const skill = await importSkill(ctx, "SKILL.md", Buffer.from(EXAMPLE_SKILL[locale]));
    const metrics = await addResource(ctx, "tool", tr("示例营销指标"), {
      description:
        tr("返回明确标注为示例的落地页与渠道数据，用来验证工具调用流程。"),
      type: "builtin",
      builtin: "metrics_demo",
      url: "",
      method: "POST",
      schema: {
        type: "object",
        properties: { period: { type: "string", description: tr("分析周期") } },
        additionalProperties: false,
      },
      headers: {},
      approval: false,
      enabled: true,
    });
    const calculator = await addResource(ctx, "tool", tr("指标计算器"), {
      description: tr("计算加减乘除、转化率和变化率。"),
      type: "builtin",
      builtin: "calculator",
      url: "",
      method: "POST",
      schema: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            enum: ["add", "subtract", "multiply", "divide", "rate", "change"],
          },
          a: { type: "number" },
          b: { type: "number" },
        },
        required: ["operation", "a", "b"],
        additionalProperties: false,
      },
      headers: {},
      approval: false,
      enabled: true,
    });
    await addResource(ctx, "agent", tr("落地页诊断助手"), {
      ...defaultAgent,
      // 示例 Agent 的人设；新建 Agent 用 defaultAgent 的中性模板
      prompt: tr(
        "你是营销分析助手。\n\n先弄清用户要什么，再选技能和工具。\n结论要有数据或明确的依据，分清事实、推测和建议。\n缺信息就直说，不编数据。要写外部系统时，先给出建议，等用户确认后再做。",
      ),
      description: tr("分析转化漏斗与流量质量，给出有依据、可验证的优化建议。"),
      skillIds: [skill.id],
      toolIds: [metrics.id, calculator.id],
      starters: [tr("诊断本周落地页的转化漏斗"), tr("对比移动端和桌面端的转化率")],
      status: "ready",
    });
  }
  return { id: wid, name, role: "owner" };
}
