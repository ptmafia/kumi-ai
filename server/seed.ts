import { defaultAgent } from "../shared/types";
import { id, now, transaction, addResource, type Context } from "./store";
import { repo } from "./db/data-source.ts";
import { Workspaces, Memberships } from "./db/entities.ts";
import { importSkill } from "./skills";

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
- 涉及投放、预算、消息发送时，先提出建议并等待业务授权。
`;
export async function createWorkspace(
  userId: string,
  name: string,
  withExample = true,
) {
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
    const skill = await importSkill(ctx, "SKILL.md", Buffer.from(exampleSkill));
    const metrics = await addResource(ctx, "tool", "示例营销指标", {
      description:
        "返回明确标注为示例的落地页与渠道数据，用来验证工具调用流程。",
      type: "builtin",
      builtin: "metrics_demo",
      url: "",
      method: "POST",
      schema: {
        type: "object",
        properties: { period: { type: "string", description: "分析周期" } },
        additionalProperties: false,
      },
      headers: {},
      approval: false,
      enabled: true,
    });
    const calculator = await addResource(ctx, "tool", "指标计算器", {
      description: "对输入数字进行加减乘除、转化率和变化率计算。",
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
    await addResource(ctx, "agent", "落地页诊断助手", {
      ...defaultAgent,
      description: "分析转化漏斗与流量质量，给出有依据、可验证的优化建议。",
      skillIds: [skill.id],
      toolIds: [metrics.id, calculator.id],
      starters: ["诊断本周落地页的转化漏斗", "对比移动端和桌面端的跳出率"],
      status: "ready",
    });
  }
  return { id: wid, name, role: "owner" };
}
