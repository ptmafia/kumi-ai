// 站内触达编辑页顶栏右侧的发布区（计划 2026-11-22-ptengine-native Task 29；静态稿 p5-03 / p5-05）：状态（草稿 / 发布中 / 已排期 / 投放中 / 更新投放中 / 已停止，
// 停在某一步时标出来、点开看进度）+ 主按钮（草稿「发布…」、已停止「重新开始…」、投放中「更新投放…」与「停止…」）+「在 Ptengine 里被改过」的两种处理。
// 所有影响访客的动作都先出确认卡（PublishDialog）；以 Ptengine 为准更新 Kumi 只改 Kumi 自己的设置（ConfirmDialog 写明后果）。投放页签与数据页签在 Task 30 / 31。
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CircleAlert, RefreshCw, Send, Square, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { t } from "@/lib/i18n";
import type { OnsiteUpdateInput, OnsiteView } from "../../../shared/onsite/api.ts";
import { ONSITE_STATUS_LABEL } from "../../../shared/onsite/publish.ts";
import { adoptOnsiteDrift, getOnsite } from "./api";
import { PublishDialog, type OnsiteDialogMode } from "./PublishDialog";

const POLL_MS = 3000;

/**
 * updateInput：「投放」页签里还没投出去的人群 / 规则改动（Task 30），「更新投放…」带上它出卡；onView：拿到新的视图（外壳的投放页签跟着刷新）。
 */
export function PublishControl({ id, canEdit, compact, refreshKey, updateInput, onView, hideUpdate }: { id: string; canEdit: boolean; compact: boolean; refreshKey?: number; updateInput?: OnsiteUpdateInput | null; onView?: (v: OnsiteView) => void; /** 「投放」页签底部已有「放弃改动 / 更新投放…」：顶栏不再重复 */ hideUpdate?: boolean }) {
  const [view, setView] = useState<OnsiteView | null>(null);
  const [dialog, setDialog] = useState<OnsiteDialogMode | null>(null);
  const [adopting, setAdopting] = useState(false);
  const viewRef = useRef(onView);
  viewRef.current = onView;
  const take = useCallback((v: OnsiteView) => {
    setView(v);
    viewRef.current?.(v);
  }, []);
  const load = useCallback(async () => {
    try {
      take(await getOnsite(id));
    } catch {
      /* 顶栏不打断编辑：下次再取 */
    }
  }, [id, take]);
  useEffect(() => void load(), [load, refreshKey]);
  // 后台在做（对话框关着时）：轮询，做完更新状态
  useEffect(() => {
    if (!view?.progress?.running || dialog) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [view?.progress?.running, dialog, load]);
  if (!view) return null;

  const p = view.progress;
  const failed = !!p?.failed;
  const status = view.status;
  const label = p?.running ? (p.action === "stop" ? t("正在停止…") : p.action === "publish" ? t("发布中…") : t("更新投放中…")) : failed ? t("停在了某一步") : t(ONSITE_STATUS_LABEL[status]);
  const tone = failed ? "err" : status === "live" ? "ok" : status === "scheduled" ? "info" : p?.running ? "info" : "neutral";
  const icon = compact ? "icon-sm" : "sm";
  const live = status === "live" || status === "scheduled";
  return (
    <div className="flex shrink-0 items-center gap-1.5" data-onsite-publish-control={status}>
      {p ? (
        <button type="button" onClick={() => setDialog({ kind: "progress", id })} className="relative hit-area rounded-full outline-none focus-visible:shadow-focus" title={failed ? p.failed!.message : t("看进度")} data-onsite-status-chip>
          <Badge variant={tone}>
            {failed && <CircleAlert />}
            {label}
          </Badge>
        </button>
      ) : (
        <Badge variant={tone} title={view.error?.message ?? undefined} data-onsite-status-chip>
          {label}
        </Badge>
      )}
      {view.drift && canEdit && !p && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="relative hit-area rounded-full outline-none focus-visible:shadow-focus" aria-label={t("在 Ptengine 里被改过：选一种处理")} data-onsite-drift>
              <Badge variant="warn">
                <TriangleAlert />
                {!compact && t("在 Ptengine 里被改过")}
              </Badge>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => setDialog({ kind: "update", id, input: { resync: true } })} data-onsite-drift-resync>
              <RefreshCw />
              {t("用 Kumi 的设置重新发布…")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setAdopting(true)} data-onsite-drift-adopt>
              {t("以 Ptengine 为准更新 Kumi…")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {canEdit && !p && (status === "draft" || status === "stopped") && (
        <Button size={icon} onClick={() => setDialog({ kind: "publish", ids: [id] })} aria-label={status === "draft" ? t("发布…") : t("重新开始…")} title={compact ? (status === "draft" ? t("发布…") : t("重新开始…")) : undefined} data-onsite-publish>
          <Send />
          {!compact && (status === "draft" ? t("发布…") : t("重新开始…"))}
        </Button>
      )}
      {canEdit && p?.failed && p.canStop && (
        <Button size={icon} variant="secondary" onClick={() => setDialog({ kind: "stop", id })} aria-label={t("停止投放…")} title={compact ? t("停止投放…") : t("不接着做了，直接停止投放")} data-onsite-stop>
          <Square />
          {!compact && t("停止投放…")}
        </Button>
      )}
      {canEdit && !p && live && (
        <>
          <Button size={icon} variant="secondary" onClick={() => setDialog({ kind: "stop", id })} aria-label={t("停止投放…")} title={compact ? t("停止投放…") : undefined} data-onsite-stop>
            <Square />
            {!compact && t("停止投放…")}
          </Button>
          {!hideUpdate && <Button size={icon} onClick={() => setDialog({ kind: "update", id, input: updateInput ?? {} })} aria-label={t("更新投放…")} title={t("把创意与「投放」里的改动投出去")} data-onsite-update>
            <RefreshCw />
            {!compact && t("更新投放…")}
          </Button>}
        </>
      )}
      {dialog && <PublishDialog mode={dialog} canEdit={canEdit} onClose={() => (setDialog(null), void load())} onChange={take} />}
      <ConfirmDialog
        open={adopting}
        onClose={() => setAdopting(false)}
        tone="primary"
        title={t("以 Ptengine 为准更新 Kumi？")}
        description={t("Kumi 里这条的名称、页面、人群、出现时机、频次、设备、排期改成 Ptengine 现在的设置；访客看到的不变。弹窗内容、目标在 Ptengine 里被改过的读不回来，会告诉你是哪些。")}
        confirmLabel={t("以 Ptengine 为准")}
        errorPrefix=""
        onConfirm={async () => {
          const v = await adoptOnsiteDrift(id);
          take(v);
          toast.success(t("已按 Ptengine 的设置更新 Kumi"));
        }}
      />
    </div>
  );
}
