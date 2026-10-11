import { useEffect, useState } from "react";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { isKumiProvider } from "@/features/agents/runtime";
import { useUpgradePrompt } from "@/features/billing/useUpgradePrompt";
import type { AgentConfig, Bootstrap, Resource } from "../../../shared/types";

/** 积分用完时输入框上方那一行的文案（设计 3.5） */
export const CREDITS_OUT_TEXT = () => t("本月积分已用完，新的问题暂时不能发送");

/**
 * 这个会话要不要显示「积分已用完」：Agent 用的是 Kumi 模型，并且 GET /api/billing/status 的 available ≤ 0（内部套餐是 null，不显示），
 * 或者刚才发送被 402 credits_exhausted 拒绝。自带 Key 的 Agent 不受积分影响，不显示。running 变了（运行结束）就重新查一次。
 */
export function useCreditsOut(data: Bootstrap, agent: Resource<AgentConfig> | undefined, rejected: boolean, running = false): boolean {
  const provider = agent ? data.resources.find((r) => r.kind === "provider" && r.id === agent.data.providerId) : undefined;
  const managed = isKumiProvider(provider);
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (!managed) return setOut(false);
    let live = true;
    api<{ available: number | null }>("/billing/status")
      .then((s) => live && setOut(s.available !== null && s.available <= 0))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [managed, rejected, running]);
  return managed && (out || rejected);
}

/**
 * 会话输入框上方的提示条（与「等你处理」同一处，设计 3.5）：「本月积分已用完，新的问题暂时不能发送」。
 * 所有者多两个按钮「购买积分」「升级」（交给 useUpgradePrompt：B7 起弹升级对话框，购买积分停在「购买积分」）；其他人多一句「已通知所有者」
 * （积分用完时所有者已收到提醒）。
 */
export function CreditsBar({ owner }: { owner: boolean }) {
  const prompt = useUpgradePrompt();
  const ask = (code: "credits_exhausted" | "plan_required") => prompt(Object.assign(new Error(CREDITS_OUT_TEXT()), { status: 402, code }));
  return (
    <div role="status" data-credits-bar className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg">
      <span className="min-w-0 flex-1 break-words">{CREDITS_OUT_TEXT()}</span>
      {owner ? (
        <span className="flex shrink-0 gap-1">
          <Button size="sm" variant="secondary" data-credits-buy onClick={() => ask("credits_exhausted")}>
            {t("购买积分")}
          </Button>
          <Button size="sm" variant="secondary" data-credits-upgrade onClick={() => ask("plan_required")}>
            {t("升级")}
          </Button>
        </span>
      ) : (
        <span className="shrink-0">{t("已通知所有者")}</span>
      )}
    </div>
  );
}
