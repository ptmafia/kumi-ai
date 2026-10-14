import { Bot } from "lucide-react";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/** save_agent 的结果里要的那一段（server/engine/agent-build-tools.ts）：保存了哪个 Agent、发布了没有、谁能用 */
export type SavedAgent = { id: string; name: string; status: "published" | "draft"; visibility: "workspace" | "private"; created: boolean };

/** 工具结果 → 结果卡的数据（纯函数，node 测试直接加载）；结果不是这个形状时 undefined */
export function parseSavedAgent(resultText: string | undefined): SavedAgent | undefined {
  if (!resultText) return undefined;
  try {
    const v = JSON.parse(resultText.replace(/^\[step:[^\]]*\]\n/, ""));
    const a = v?.agent;
    if (v?.saved !== true || !a || typeof a.id !== "string" || !a.id || typeof a.name !== "string") return undefined;
    return { id: a.id, name: a.name, status: a.status === "published" ? "published" : "draft", visibility: a.visibility === "private" ? "private" : "workspace", created: v.created === true };
  } catch {
    return undefined;
  }
}

/** 结果卡的标题与说明（纯函数）：发布了写怎么用（@ 它），草稿写发布后才能 @ */
export function savedAgentText(a: SavedAgent): { title: string; hint: string } {
  if (a.status === "draft") return { title: t("已存成草稿：{name}", { name: a.name }), hint: t("打开后点「发布」，团队就能在对话里 @ 它") };
  return {
    title: a.created ? t("已新建 Agent：{name}", { name: a.name }) : t("已更新 Agent：{name}", { name: a.name }),
    hint: a.visibility === "private" ? t("只有你能用：在输入框里输入 @，选「{name}」就由它回答", { name: a.name }) : t("团队都能用：在输入框里输入 @，选「{name}」就由它回答", { name: a.name }),
  };
}

/**
 * 会话里 save_agent 之后的卡片（Kumi 的「新建 Agent」搭建）：与「已发布应用」卡同一个样子——图标、名字、一行怎么用，右侧「打开」进
 * 「连接与能力 → Agent」里它的编辑页（查看、接着改、分享）。
 */
export function AgentSavedCard({ agent }: { agent: SavedAgent }) {
  const { title, hint } = savedAgentText(agent);
  return (
    <div data-agent-saved={agent.id} className="flex max-w-xl items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2.5">
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border-strong bg-surface-2">
        <Bot className="size-4 text-ink-3" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate text-ui font-medium text-ink" title={title}>
          {title}
        </p>
        <p className="m-0 text-caption text-ink-3">{hint}</p>
      </div>
      <Button variant="secondary" size="sm" className="shrink-0" onClick={() => go({ name: "agent", agentId: agent.id })}>
        {t("打开 Agent")}
      </Button>
    </div>
  );
}
