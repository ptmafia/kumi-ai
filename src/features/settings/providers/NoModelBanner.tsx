import { useState } from "react";
import type { Bootstrap } from "../../../../shared/types";
import { toHash } from "@/app/routes";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { CopyProviderDialog } from "./CopyProviderDialog";
import { copyTargets, noModelBanner } from "./copyModel";

/**
 * 首页与对话输入框上方的「这个工作空间还没有接模型，Kumi 只能回示例话术」（copyModel.ts noModelBanner）：
 * 只在 Kumi 实际会落到演示模型时出现（bootstrap 的 assistant.demoModel；Kumi 行还没建时按有没有模型连接）。
 * 所有者：「添加模型连接」打开模型连接页的添加表单；还管着别的工作空间时多一个「从其他工作空间复制」，就地打开复制对话框，
 * 复制并设为默认后刷新，提示随之消失。其他角色只写请联系所有者。与「积分已用完」同一种提示条（CreditsBar）。
 */
export function NoModelBanner({ data, refresh, className }: { data: Bootstrap; refresh: () => Promise<void>; className?: string }) {
  const demoModel = data.assistant ? data.assistant.demoModel : !data.resources.some((r) => r.kind === "provider");
  const canCopy = copyTargets(data.workspaces, data.workspace).length > 0;
  const banner = noModelBanner({ demoModel, role: data.workspace.role, canCopy });
  const [copy, setCopy] = useState<{ key: number; open: boolean }>({ key: 0, open: false });
  if (!banner && !copy.open) return null;
  return (
    <>
      {banner && (
        <div role="status" data-no-model-banner className={"flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md bg-warn-bg px-3 py-2 text-caption text-warn-fg " + (className ?? "")}>
          <span className="min-w-0 flex-1 basis-56 break-words">{banner.text}</span>
          {banner.actions.length > 0 && (
            <span className="flex shrink-0 flex-wrap gap-1">
              {banner.actions.includes("add") && (
                <Button asChild size="sm" variant="secondary" data-no-model-add>
                  <a href={toHash({ name: "settings", tab: "models", add: true })}>{t("添加模型连接")}</a>
                </Button>
              )}
              {banner.actions.includes("copy") && (
                <Button size="sm" variant="secondary" data-no-model-copy onClick={() => setCopy((c) => ({ key: c.key + 1, open: true }))}>
                  {t("从其他工作空间复制")}
                </Button>
              )}
            </span>
          )}
        </div>
      )}
      {copy.key > 0 && <CopyProviderDialog key={copy.key} mode="pull" workspaceName={data.workspace.name} open={copy.open} onClose={() => setCopy((c) => ({ ...c, open: false }))} refresh={refresh} />}
    </>
  );
}
