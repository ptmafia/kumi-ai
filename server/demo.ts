import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";

export function demoStream(skillName?: string, metricsTool?: string): StreamFn {
  return (model, context, options) => {
    const stream = new AssistantMessageEventStream();
    void (async () => {
      const m: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: "studio-demo",
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: Date.now(),
      };
      try {
        options?.signal?.throwIfAborted();
        const lastUser = context.messages
          .map((x) => x.role)
          .lastIndexOf("user");
        const since = context.messages.slice(lastUser + 1);
        const used = (name: string) =>
          since.some(
            (x: any) => x.role === "toolResult" && x.toolName === name,
          );
        let call: any;
        if (
          skillName &&
          !used("load_skill") &&
          context.tools?.some((x) => x.name === "load_skill")
        )
          call = {
            type: "toolCall",
            id: randomUUID(),
            name: "load_skill",
            arguments: { name: skillName },
          };
        else if (metricsTool && !used(metricsTool))
          call = {
            type: "toolCall",
            id: randomUUID(),
            name: metricsTool,
            arguments: { period: "最近 7 天 vs 前 7 天（示例）" },
          };
        stream.push({ type: "start", partial: structuredClone(m) });
        if (call) {
          m.content = [call];
          m.stopReason = "toolUse";
          stream.push({
            type: "toolcall_start",
            contentIndex: 0,
            partial: structuredClone(m),
          });
          stream.push({
            type: "toolcall_end",
            contentIndex: 0,
            toolCall: call,
            partial: structuredClone(m),
          });
          stream.push({ type: "done", reason: "toolUse", message: m });
          stream.end(m);
          return;
        }
        const metricsResult = since.find(
          (x: any) =>
            x.role === "toolResult" && x.toolName === metricsTool && !x.isError,
        );
        const answer = metricsResult
          ? `这是**演示模式**：以下数字来自已调用的示例指标工具，未调用真实大模型或连接你的业务数据。\n\n### 示例数据的变化\n\n| 指标 | 前 7 天 | 最近 7 天 |\n|---|---:|---:|\n| 访问次数 | 10,000 | 12,000 |\n| 转化次数 | 320 | 300 |\n| 转化率 | 3.2% | 2.5% |\n\n访问增加了 20%，转化率下降了 0.7 个百分点。示例数据中移动端转化率下降更明显，可以把设备差异作为下一步检查方向。\n\n### 下一步需要验证\n\n1. 确认转化事件、时区和统计口径一致。\n2. 按渠道和设备拆解，区分流量结构变化与页面表现变化。\n3. 补充页面内容与实际漏斗数据，再形成实验方案。\n\n当前信息不足以确定下降原因。你可以在「模型与设置」中添加模型连接，再在 Agent 设置中选用它，开始真实分析。`
          : `当前为**演示模式**，这是一段固定的流程说明，没有调用真实大模型。\n\n${skillName ? "已通过 Pi Core 的工具循环加载绑定的 Agent Skill。" : "你可以先绑定一个 Agent Skill，验证按需加载过程。"}\n\n要处理你的实际任务，请先在「模型与设置」中添加 OpenAI、Anthropic 或兼容服务，再为当前 Agent 选择该模型。你配置的提示词、已授权的 Skills、工具与记忆会共同参与运行。`;
        m.content = [{ type: "text", text: "" }];
        stream.push({
          type: "text_start",
          contentIndex: 0,
          partial: structuredClone(m),
        });
        for (let i = 0; i < answer.length; i += 10) {
          options?.signal?.throwIfAborted();
          const delta = answer.slice(i, i + 10);
          (m.content[0] as any).text += delta;
          stream.push({
            type: "text_delta",
            contentIndex: 0,
            delta,
            partial: structuredClone(m),
          });
          await new Promise((r) => setTimeout(r, 14));
        }
        stream.push({
          type: "text_end",
          contentIndex: 0,
          content: answer,
          partial: m,
        });
        stream.push({ type: "done", reason: "stop", message: m });
        stream.end(m);
      } catch (e) {
        m.stopReason = options?.signal?.aborted ? "aborted" : "error";
        m.errorMessage = e instanceof Error ? e.message : "演示运行失败";
        stream.push({
          type: "error",
          reason: m.stopReason as "error" | "aborted",
          error: m,
        });
        stream.end(m);
      }
    })();
    return stream;
  };
}
