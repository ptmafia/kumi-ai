import { useState } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { toHash } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { noModelBanner } from "./copyModel";

/**
 * 首页与对话输入框上方的「Kumi 还没有可用的模型」（copyModel.ts noModelBanner；乔布斯评审 P0-2）：
 * 只在 Kumi 实际会落到演示模型时出现（bootstrap 的 assistant.demoModel；Kumi 行还没建时按有没有模型连接）。
 * 新空间默认已经沿用了创建者别的空间在用的模型（server/provider-inherit.ts），这里只兜真没有模型的情况，只给一个下一步：
 * 所有者能沿用时一键「用「X」在用的模型」（POST /providers/inherit，只读引用、不复制 Key），沿用后刷新、提示随之消失；
 * 哪里都没有时「接上模型」打开模型连接页的添加表单；其他角色只写请所有者接上。与「积分已用完」同一种提示条（CreditsBar）。
 */
export function NoModelBanner({ data, refresh, className }: { data: Bootstrap; refresh: () => Promise<void>; className?: string }) {
  const demoModel = data.assistant ? data.assistant.demoModel : !data.resources.some((r) => r.kind === "provider");
  const banner = noModelBanner({ demoModel, role: data.workspace.role, inheritFrom: data.assistant?.inheritFrom });
  const [busy, setBusy] = useState(false);
  if (!banner) return null;
  const inherit = async () => {
    setBusy(true);
    try {
      await post("/providers/inherit", {});
      await refresh();
      toast.success(t("好了，Kumi 现在用「{workspace}」在用的模型回答。", { workspace: data.assistant?.inheritFrom ?? "" }));
    } catch (e) {
      toast.error(t("没能沿用：{error}", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="status" data-no-model-banner className={"flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg " + (className ?? "")}>
      <span className="min-w-0 flex-1 basis-56 break-words">{banner.text}</span>
      {banner.actions.map((a) =>
        a.kind === "inherit" ? (
          <Button key={a.kind} size="sm" variant="secondary" data-no-model-inherit disabled={busy} onClick={() => void inherit()} className="shrink-0">
            {a.label}
          </Button>
        ) : (
          <Button key={a.kind} asChild size="sm" variant="secondary" data-no-model-add className="shrink-0">
            <a href={toHash({ name: "settings", tab: "models", add: true })}>{a.label}</a>
          </Button>
        ),
      )}
    </div>
  );
}
