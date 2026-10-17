import { detectTextLocale, type Locale } from "../shared/i18n/index.ts";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { getCurrentTools, type ProviderStreams, type AssistantMessage } from "@earendil-works/pi-ai";

/** 演示模型的流函数：装进工作空间 Models 的 demo provider（server/engine/durable/kumi-run.ts） */
export type DemoStreamFn = ProviderStreams["stream"];
import { randomUUID } from "node:crypto";

type Lang = Locale;
function langOf(message: unknown): Lang {
  const c = (message as { content?: unknown } | undefined)?.content;
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b: any) => (b?.type === "text" ? String(b.text ?? "") : "")).join(" ") : "";
  return detectTextLocale(text);
}

// i18n-ignore：以下是演示模式里「模型」的回复与工具参数，按用户消息的语言各写一份，不走界面字典
const DEMO_PERIOD: Record<Lang, string> = { zh: "最近 7 天 vs 前 7 天（示例）", en: "Last 7 days vs previous 7 days (sample)", ja: "過去 7 日間 vs その前の 7 日間（サンプル）" };

const DEMO_METRICS: Record<Lang, string> = {
  zh: `这是**演示模式**：以下数字来自已调用的示例指标工具，未调用真实大模型或连接你的业务数据。\n\n### 示例数据的变化\n\n| 指标 | 前 7 天 | 最近 7 天 |\n|---|---:|---:|\n| 访问次数 | 10,000 | 12,000 |\n| 转化次数 | 320 | 300 |\n| 转化率 | 3.2% | 2.5% |\n\n访问增加了 20%，转化率下降了 0.7 个百分点。示例数据中移动端转化率下降更明显，可以把设备差异作为下一步检查方向。\n\n### 下一步需要验证\n\n1. 确认转化事件、时区和统计口径一致。\n2. 按渠道和设备拆解，区分流量结构变化与页面表现变化。\n3. 补充页面内容与实际漏斗数据，再形成实验方案。\n\n当前信息不足以确定下降原因。在「工作空间设置 → 模型连接」里添加模型连接，测试通过后点「让 Kumi 用它」，就能开始真实分析。`,
  en: `This is **demo mode**: the numbers below come from the sample metrics tool that was just called. No real model was used and none of your business data was touched.\n\n### Changes in the sample data\n\n| Metric | Previous 7 days | Last 7 days |\n|---|---:|---:|\n| Visits | 10,000 | 12,000 |\n| Conversions | 320 | 300 |\n| Conversion rate | 3.2% | 2.5% |\n\nVisits rose 20% while the conversion rate fell 0.7 percentage points. In the sample data the drop is sharper on mobile, so device differences are a good next thing to check.\n\n### What to verify next\n\n1. Confirm the conversion event, time zone and metric definitions are consistent.\n2. Break the change down by channel and device to separate traffic-mix shifts from page performance.\n3. Add the page content and real funnel data, then design an experiment.\n\nThere isn't enough information yet to pin down the cause. Add a model connection in \"Workspace settings → Model connections\". Once the test passes, choose \"Let Kumi use it\" to start a real analysis.`,
  ja: `これは**デモモード**です。以下の数値は呼び出したサンプル指標ツールのもので、実際のモデルは使っておらず、業務データにも接続していません。\n\n### サンプルデータの変化\n\n| 指標 | その前の 7 日間 | 過去 7 日間 |\n|---|---:|---:|\n| 訪問数 | 10,000 | 12,000 |\n| コンバージョン数 | 320 | 300 |\n| コンバージョン率 | 3.2% | 2.5% |\n\n訪問数は 20% 増えた一方、コンバージョン率は 0.7 ポイント下がりました。サンプルデータではモバイルの低下が大きいため、デバイスの違いを次に確認するとよいでしょう。\n\n### 次に確認すること\n\n1. コンバージョンイベント、タイムゾーン、集計の定義が一致しているか確認する。\n2. チャネルとデバイスで分解し、流入構成の変化とページ自体の変化を切り分ける。\n3. ページの内容と実際のファネルデータを加えてから、実験案を作る。\n\n現時点の情報では低下の原因を特定できません。「ワークスペース設定 → モデル接続」でモデル接続を追加し、テストに成功したら「Kumi で使う」を選ぶと、実際の分析を始められます。`,
};

const DEMO_INTRO: Record<Lang, (hasSkill: boolean) => string> = {
  zh: (hasSkill) =>
    `当前为**演示模式**，这是一段固定的流程说明，没有调用真实大模型。\n\n${hasSkill ? "已加载用得上的技能。" : "加一个技能后再试，可以看到 Kumi 用到时才加载它。"}\n\n要处理你的实际任务，请先在「工作空间设置 → 模型连接」里添加模型连接，测试通过后点「让 Kumi 用它」。运行时会用上团队说明、技能和记忆。`,
  en: (hasSkill) =>
    `You're in **demo mode**: this is a fixed walkthrough and no real model was called.\n\n${hasSkill ? "Loaded the skill that fits." : "Add a skill and try again to see Kumi load it only when it needs it."}\n\nTo work on real tasks, add a model connection in \"Workspace settings → Model connections\". Once the test passes, choose \"Let Kumi use it\". Runs use your team instructions, skills and memory.`,
  ja: (hasSkill) =>
    `現在は**デモモード**です。これは固定の流れを説明するもので、実際のモデルは呼び出していません。\n\n${hasSkill ? "必要なスキルを読み込みました。" : "スキルを追加してからもう一度試すと、Kumi が必要なときにだけ読み込む様子を確認できます。"}\n\n実際のタスクに取り組むには、「ワークスペース設定 → モデル接続」でモデル接続を追加し、テストに成功したら「Kumi で使う」を選んでください。実行には、チームへの指示、スキル、メモリが使われます。`,
};

/**
 * Kumi 没有可用模型时（新空间、自己也没有别的空间可以沿用，server/provider-inherit.ts）的唯一回复（乔布斯评审 P0-2）：
 * 不调工具、不拿示例数据凑答案；首句说清楚，只给一个下一步。门槛见 tests/gate-demo-mode.test.ts。
 */
const NO_MODEL: Record<Lang, string> = {
  zh: `**Kumi 还没有可用的模型**，所以这个问题现在回答不了——我不会拿示例数据来凑。\n\n下一步：在「工作空间设置 → 模型连接」里接上一个模型（需要工作空间所有者来接），接好后再问我一次。`,
  en: `**Kumi doesn't have a model to use yet.** So I can't answer this right now, and I won't make up sample numbers.\n\nNext step: connect a model in "Workspace settings → Model connections" (a workspace owner needs to do this), then ask me again.`,
  ja: `**Kumi にはまだ使えるモデルがありません。**そのため、いまはこの質問に答えられません。サンプルの数値でごまかすこともしません。\n\n次にやること：「ワークスペース設定 → モデル接続」でモデルを接続してください（ワークスペースのオーナーが行います）。接続できたら、もう一度質問してください。`,
};

export function demoStream(skillName?: string, metricsTool?: string, o: { noModel?: boolean } = {}): DemoStreamFn {
  return (model, context, options) => {
    const stream = new AssistantMessageEventStream();
    void (async () => {
      const m: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: "kumi-demo",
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
        if (o.noModel) call = undefined;
        else if (
          skillName &&
          !used("load_skill") &&
          getCurrentTools(context.messages).some((x) => x.name === "load_skill")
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
            arguments: { period: DEMO_PERIOD[langOf(context.messages[lastUser])] },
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
        // 演示回复像真实模型一样用用户这句话的语言：有假名是日文，有汉字是中文，其余英文
        const lang = langOf(context.messages[lastUser]);
        const answer = o.noModel ? NO_MODEL[lang] : metricsResult ? DEMO_METRICS[lang] : DEMO_INTRO[lang](!!skillName);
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
        m.errorMessage = e instanceof Error ? e.message : "演示运行失败"; // i18n-ignore：运行错误按原文存储，前端显示时翻译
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
