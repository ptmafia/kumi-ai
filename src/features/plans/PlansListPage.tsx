import { useCallback, useState } from "react";
import { toast } from "sonner";
import { Copy, MoreHorizontal, PencilLine, Share2, Trash2 } from "lucide-react";
import { del } from "@/api";
import type { Bootstrap } from "../../../shared/types";
import { canEdit } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import { ModuleListPage, type ModuleListRow } from "@/features/modules/ModuleListPage";
import { ShareDialog } from "@/features/assets/ShareDialog";
import { publicLinksEnabled } from "@/features/assets/library";
import { toastTrashed } from "@/features/assets/assetUi";
import { createPlan, listPlans, type PlanSummary } from "./api";
import { stageView } from "./model";

/** 企划的一行：进度（诉求设计中 / 构成中 / 线框中 / 已完成），坏数据照常列出、能删 */
function planRow(p: PlanSummary): ModuleListRow & { parentId: string | null; broken?: boolean } {
  const s = stageView(p.stage);
  return {
    id: p.id,
    name: p.name,
    status: p.broken ? { label: t("内容读不出来"), tone: "err" } : { label: s.label(), tone: s.tone },
    updatedAt: p.updatedAt,
    ownerName: p.ownerName,
    parentId: p.parentId,
    ...(p.broken ? { broken: true } : {}),
  };
}

/**
 * 企划列表（#/plans）：沿用 Kumi 自带模块的列表骨架（与表单、落地页同一个），列是名称、进度、更新时间、所有者；
 * 每行「更多」：复制（整份内容，进同一个文件夹）、共享（资产的成员与权限）、移到回收站（可撤销）。文件夹浏览、按创建者看在资产库里。
 */
export function PlansListPage({ data }: { data: Bootstrap }) {
  const editor = canEdit(data.workspace.role);
  const [sharing, setSharing] = useState<{ id: string; name: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(async () => (await listPlans()).map(planRow), []);

  const copy = async (row: ModuleListRow & { parentId?: string | null }, reload: () => Promise<void>) => {
    try {
      const p = await createPlan({ copyFrom: row.id, parentId: row.parentId ?? null });
      await reload();
      toast.success(t("已复制「{name}」", { name: row.name }), { action: { label: t("打开"), onClick: () => go({ name: "planEdit", id: p.id }) } });
    } catch (e) {
      toast.error(t("没能复制：{error}", { error: (e as Error).message }));
    }
  };
  const trash = async (row: ModuleListRow, reload: () => Promise<void>) => {
    try {
      await del(`/assets/${encodeURIComponent(row.id)}`);
      await reload();
      toastTrashed({ id: row.id, name: row.name }, () => setReloadKey((k) => k + 1));
    } catch (e) {
      toast.error(t("没能移到回收站：{error}", { error: (e as Error).message }));
    }
  };

  return (
    <>
      <ModuleListPage
        module="plan"
        load={load}
        canCreate={editor}
        newRoute={{ name: "planNew" }}
        rowRoute={(id: string) => ({ name: "planEdit", id })}
        newLabel={t("新建企划")}
        emptyTitle={t("还没有企划")}
        statusHeader={t("进度")}
        reloadKey={reloadKey}
        emptyDescription={t("做页面之前先想清楚写给谁、说什么、凭什么让人信：AI 先查资料写出诉求与文案，你逐项采用，再排构成、出线框，最后交给落地页。")}
        rowMenu={(row, reload) => (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t("「{name}」的更多操作", { name: row.name })} data-plan-row-menu={row.id}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onSelect={() => go({ name: "planEdit", id: row.id })}>
                <PencilLine />
                {t("打开")}
              </DropdownMenuItem>
              {editor && !(row as { broken?: boolean }).broken && (
                <DropdownMenuItem onSelect={() => void copy(row as ModuleListRow & { parentId?: string | null }, reload)} data-plan-copy>
                  <Copy />
                  {t("复制一份")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setSharing({ id: row.id, name: row.name })}>
                <Share2 />
                {t("共享…")}
              </DropdownMenuItem>
              {editor && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => void trash(row, reload)} data-plan-trash>
                    <Trash2 />
                    {t("移到回收站")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      />
      {sharing && (
        <ShareDialog
          assetId={sharing.id}
          name={sharing.name}
          kind="plan"
          publicLinksEnabled={publicLinksEnabled(data.settings)}
          isWorkspaceOwner={data.workspace.role === "owner"}
          onClose={() => setSharing(null)}
          onSaved={() => setReloadKey((k) => k + 1)}
        />
      )}
    </>
  );
}
