// 任务标题（工作卡片，docs/ui-patterns.md「工作卡片」）：Kumi 开始做一件要几步才能做完的事时，和第一个动作放在同一次回复里调用，
// 给出「正在做什么 / 做完了什么」两句人话。界面拿它当工作卡片的标题与输入框下的状态行，不显示成步骤（shared/final-answer.ts TASK_TITLE_TOOL）。
// 参数就存在会话的工具调用里：刷新、续跑、旧会话都能从消息还原，不另存。执行只回一个 ok，不碰任何数据。
import { Type } from "typebox";
import type { KumiTool } from "./agent-types.ts";
import type { ToolContext } from "./tools";
import { TASK_TITLE_TOOL, taskTitleOf } from "../../shared/final-answer.ts";
import { refuseLeaks } from "./text-guard.ts";

const params = Type.Object({
  doing: Type.String({ description: "正在做的事，用户的语言、业务话，15 字以内，例如「正在修「图谱浏览器」」「正在查上周的投放效果」" }),
  done: Type.String({ description: "做完以后的说法，例如「修好了「图谱浏览器」」「查好了上周的投放效果」" }),
});

// i18n-ignore：给模型看的工具说明
const DESCRIPTION =
  "给这次要做的事起个标题，显示在用户看到的进度卡片上。这次要调用工具时（不确定要几步也算），在第一次调用工具的那条回复里和第一个动作一起调用（并列调用，不要单独占一轮、不用等它的结果）；" +
  "不调用工具、只回答一句话时不用调用。做的事变了可以再调一次。标题用用户的语言、业务话，写对象的名字，不写库名、命令、文件路径、内部机制。";

export function taskTitleTool(): KumiTool<ToolContext, typeof params> {
  return {
    name: TASK_TITLE_TOOL,
    label: "任务标题",
    description: DESCRIPTION,
    parameters: params,
    executionMode: "parallel",
    durableReplay: "safe",
    async execute(_toolCallId, raw, _onUpdate, tc) {
      // i18n-ignore：给模型看的工具错误
      if (!taskTitleOf(raw)) throw new Error("doing 不能为空：写正在做的事");
      // 标题露了实现细节（库名、工具名、字段名、路径……）：退回改写（工具层，不占运行保护的提醒名额；稳定性反馈 M4）
      const a = raw as { doing?: unknown; done?: unknown };
      refuseLeaks(tc, TASK_TITLE_TOOL, "任务标题", [{ text: typeof a.doing === "string" ? a.doing : "" }, { text: typeof a.done === "string" ? a.done : "" }]);
      return { content: [{ type: "text", text: "ok" }], details: undefined };
    },
  };
}
