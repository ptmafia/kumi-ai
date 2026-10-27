import { id, now, transaction, addResource, type Context } from "./store";
import { repo } from "./db/data-source.ts";
import { Workspaces, Memberships, Users } from "./db/entities.ts";
import { createInitialSubscription } from "./billing/subscriptions.ts";
import { importSkill } from "./skills";
import { translate, type Locale } from "../shared/i18n/index.ts";
import { EXAMPLE_SKILL_DESCRIPTION, EXAMPLE_TOOLS } from "../shared/example-content.ts";
import { ensureKumiAgent, pinRecommendedKumiModel } from "./engine/kumi.ts";
import { ensureKumiConnection } from "./billing/kumi-provider.ts";
import { validTimeZone } from "./workspace-timezone.ts";

export const exampleSkill = `---
name: landing-page-diagnosis
description: ${EXAMPLE_SKILL_DESCRIPTION.zh}
license: MIT
metadata:
  author: Kumi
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
description: ${EXAMPLE_SKILL_DESCRIPTION.en}
license: MIT
metadata:
  author: Kumi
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
description: ${EXAMPLE_SKILL_DESCRIPTION.ja}
license: MIT
metadata:
  author: Kumi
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
  /** plan = "internal"：平台管理员建的工作空间直接进「内部」套餐（不是平台管理员时忽略，计费 B4） */
  o: {
    plan?: "internal";
    /** 创建者浏览器的时区（请求头 x-time-zone）：新公共本体、自动化按它（server/workspace-timezone.ts） */ timezone?: string;
    /** 新空间沿用模型时优先看的空间（发起创建时所在的空间；只是提示，授权按所有者身份判断，server/provider-inherit.ts）。undefined = 不沿用 */
    inheritModelFrom?: string | null;
  } = {},
) {
  const tr = (s: string) => translate(locale, s);
  const wid = id("ws"),
    ctx: Context = { workspaceId: wid, userId, role: "owner" };
  await transaction(async () => {
    const createdAt = now();
    await repo(Workspaces).insert({
      id: wid,
      name,
      createdAt,
      settings: JSON.stringify(o.timezone && validTimeZone(o.timezone) ? { timezone: o.timezone } : {}),
    });
    await repo(Memberships).insert({ workspaceId: wid, userId, role: "owner" });
    // 订阅与余额（计费 B4）：按 KUMI_BILLING_DEFAULT_PLAN（非生产默认「内部」）
    const user = await repo(Users).findOne({ where: { id: userId }, select: { id: true, email: true } });
    await createInitialSubscription(null, { id: wid, createdAt }, { id: userId, email: user?.email ?? "" }, locale, o);
  });
  // Kumi 模型（计费 B1）：平台配了托管模型时建「Kumi 模型」连接并设成默认，新工作空间不用填 Key 就能真跑；没配时照旧演示模型
  const managed = await ensureKumiConnection(ctx, { locale });
  // 平台没有托管模型时：只读沿用创建者自己管着的别的空间正在用的模型（不复制 Key、不要人确认；server/provider-inherit.ts）。
  // 一个都没有时照旧是演示模型，首页给一句人话引导
  if (!managed && o.inheritModelFrom !== undefined) {
    const { inheritModel } = await import("./provider-inherit.ts");
    await inheritModel(ctx, locale, o.inheritModelFrom).catch((e) => console.warn("[workspace] 沿用模型失败：" + (e instanceof Error ? e.message : String(e))));
  }
  // 主助手 Kumi（单一主助手设计 §3.1）：每个工作空间自带一个；不再建示例 Agent，示例技能与示例工具留作工作空间能力（Kumi 直接能用）
  await ensureKumiAgent(ctx, locale);
  // Kumi 默认用推荐的模型（套餐含这一档时；写进「Kumi 助手 → 默认模型」，设置里能换）
  if (managed) await pinRecommendedKumiModel(wid, managed.id).catch((e) => console.warn("[workspace] Kumi 推荐模型没设上：" + (e instanceof Error ? e.message : String(e))));
  if (withExample) {
    await importSkill(ctx, "SKILL.md", Buffer.from(EXAMPLE_SKILL[locale]));
    await addResource(ctx, "tool", tr(EXAMPLE_TOOLS.metrics_demo.name), {
      description:
        tr(EXAMPLE_TOOLS.metrics_demo.description),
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
    await addResource(ctx, "tool", tr(EXAMPLE_TOOLS.calculator.name), {
      description: tr(EXAMPLE_TOOLS.calculator.description),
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
  }
  return { id: wid, name, role: "owner" };
}
