import { useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { fetchFullResource } from "@/lib/useFullResource";
import { del, post } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { go } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { copyPayload, deleteAgentDescription, subAgentParents, type AgentResource } from "./listModel";

/**
 * 复制与删除 Agent（列表卡片的 ⋯ 与编辑器页头的 ⋯ 共用）。dialogs 是删除确认框，调用方渲染在任意位置。
 * 写操作成功后刷新失败不能被报成"复制 / 删除失败"：刷新吞掉错误（与 M1 sessionActions 相同）。
 */
export function useAgentActions({
  data,
  refresh,
  onDeleted,
}: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  onDeleted?: (id: string) => void;
}): { copy: (agent: AgentResource) => Promise<AgentResource | null>; askDelete: (agent: AgentResource) => void; dialogs: ReactNode } {
  const [deleting, setDeleting] = useState<AgentResource | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题和正文要继续显示刚才那个 Agent，不能闪成空的
  const shown = useRef<AgentResource | null>(null);
  const agents = data.resources.filter((r) => r.kind === "agent") as AgentResource[];

  const copy = async (agent: AgentResource) => {
    try {
      // 列表里是摘要（不带提示词）：复制前取全文
      const created = await post<AgentResource>("/resources", copyPayload(await fetchFullResource(agent), data.resources));
      await refresh().catch(() => {});
      toast.success(t("已复制为「{name}」", { name: created.name }), {
        action: { label: t("打开"), onClick: () => go({ name: "agent", agentId: created.id }) },
      });
      return created;
    } catch (e) {
      toast.error(t("复制 Agent 失败：{message}", { message: (e as Error).message }));
      return null;
    }
  };

  const target = deleting ?? shown.current;
  const parents = target ? subAgentParents(target.id, agents).map((a) => a.name) : [];
  const dialogs = (
    <ConfirmDialog
      open={!!deleting}
      onClose={() => setDeleting(null)}
      title={t("删除 Agent「{name}」？", { name: target?.name ?? "" })}
      description={deleteAgentDescription(parents)}
      errorPrefix={t("删除 Agent 失败：")}
      successMessage={t("Agent 已删除")}
      onConfirm={async () => {
        const id = deleting!.id;
        await del(`/resources/${id}`);
        // 删除已经成功：先让调用方离开（编辑器回列表），再刷新
        onDeleted?.(id);
        await refresh().catch(() => {});
      }}
    />
  );

  return {
    copy,
    askDelete: (agent) => {
      shown.current = agent;
      setDeleting(agent);
    },
    dialogs,
  };
}
