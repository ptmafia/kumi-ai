import { useState } from "react";
import { toast } from "sonner";
import { post } from "@/api";
import { t } from "@/lib/i18n";
import { AutoApproveItems } from "@/features/agents/editor/PermissionControls";
import type { Bootstrap } from "../../../../shared/types";

/**
 * 「个性化 → 自动执行的操作」（UX 审查 #17，用户拍板「授权按人生效」）：自己在 Kumi 会话的确认卡上勾过「以后自动执行」的操作，
 * 只对自己发起的会话生效；所有角色都能看、能恢复询问（立即生效，不用点保存）。所有者关了「允许成员设置自动执行」时照列、写明暂不生效。
 */
export function MyAutoApprove({ data, refresh }: { data: Pick<Bootstrap, "assistant" | "resources">; refresh?: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const kumiId = data.assistant?.agentId;
  if (!kumiId) return null;
  const list = data.assistant?.autoApprove ?? [];
  const remove = async (tool: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await post(`/agents/${kumiId}/auto-approve`, { tool, enabled: false });
      await refresh?.();
      toast.success(t("已恢复询问"));
    } catch (e) {
      toast.error(t("没能恢复询问：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="my-auto-approve" data-my-auto-approve className="flex flex-col gap-3 border-t border-divider pt-5">
      <h2 id="my-auto-approve" className="sr-only">
        {t("自动执行的操作")}
      </h2>
      <AutoApproveItems
        list={list}
        onRemove={(name) => void remove(name)}
        readOnly={false}
        resources={data.resources}
        description={
          data.assistant?.memberAutoApprove === false
            ? t("工作空间所有者关闭了「允许成员设置自动执行」，这里的操作暂不自动执行，每次都会询问；重新打开后恢复生效。")
            : t("在 Kumi 会话的确认卡上勾「以后自动执行」后出现在这里，只对你自己的会话生效；恢复询问立即生效。")
        }
      />
    </section>
  );
}
