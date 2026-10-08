import { useState, type ReactNode } from "react";
import { Archive, ArchiveRestore, Download, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { del, download, patch } from "@/api";
import type { Bootstrap, Session } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { toastTrashed } from "@/features/assets/assetUi";
import type { Role } from "./permissions";
import { sessionMenuActions, sessionMenuReasons, type SessionAction } from "./sessions";
import { go } from "./useRoute";
import { t } from "@/lib/i18n";

const ACTION_LABEL: Record<SessionAction, string> = {
  rename: t("重命名"),
  export: t("导出 JSON"),
  archive: t("归档"),
  unarchive: t("取消归档"),
  delete: t("移到回收站"),
};
const ACTION_ICON = { rename: Pencil, export: Download, archive: Archive, unarchive: ArchiveRestore, delete: Trash2 };

/**
 * 会话的重命名 / 导出 / 归档 / 删除（侧栏行菜单与会话页页头的 ⋯ 菜单共用，从 SessionList 原样搬来）。
 * dialogs 是重命名弹窗与删除确认框，调用方把它渲染在任意位置。
 */
export function useSessionActions(opts: {
  data: Bootstrap;
  refresh: () => Promise<void>;
  currentSessionId: string | null;
  /** 改名 / 归档成功后告诉调用方（会话不一定在 bootstrap 的「最近」里：会话页、全部会话页就地更新自己那一份） */
  onChanged?: (id: string, patch: Partial<Pick<Session, "name" | "archived">>) => void;
}): { run: (action: SessionAction, s: Session) => void; dialogs: ReactNode } {
  const { refresh, currentSessionId, onChanged } = opts;
  const [renaming, setRenaming] = useState<Session | null>(null);

  const run = async (action: SessionAction, s: Session) => {
    if (action === "rename") return setRenaming(s);
    try {
      // 删除 = 移到回收站（30 天内可恢复）：不弹确认，提示里带「撤销」（docs/superpowers/reviews/2026-10-07-confirmations.md）
      if (action === "delete") {
        await del(`/sessions/${s.id}`);
        // 先离开被删的会话，再刷新；刷新失败不能被报成"删除失败"
        if (currentSessionId === s.id) go({ name: "home" });
        toastTrashed(s, refresh);
        await refresh().catch(() => {});
      } else if (action === "export")
        await download(`/sessions/${s.id}/export`, `conversation-${s.id.slice(-6)}.json`);
      else {
        await patch(`/sessions/${s.id}`, { archived: action === "archive" });
        onChanged?.(s.id, { archived: action === "archive" ? 1 : 0 });
        await refresh();
        toast.success(action === "archive" ? t("已归档") : t("已取消归档"));
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const dialogs = (
    <>
      <RenameDialog
        session={renaming}
        onClose={() => setRenaming(null)}
        onSaved={async (name) => {
          if (renaming) onChanged?.(renaming.id, { name });
          setRenaming(null);
          await refresh();
        }}
      />
    </>
  );

  return { run: (action, s) => void run(action, s), dialogs };
}

/** 一组菜单项（含图标、禁用原因，"删除"前有分隔线），放进 DropdownMenuContent 里用。 */
export function SessionActionItems({
  session,
  role,
  onAction,
  exclude = [],
}: {
  session: Session;
  role: Role;
  onAction: (a: SessionAction) => void;
  exclude?: SessionAction[];
}) {
  const actions = sessionMenuActions(session, role).filter((a) => !exclude.includes(a));
  const reasonId = (a: SessionAction) => `session-action-${session.id}-${a}-reason`;
  return (
    <>
      {sessionMenuReasons(actions, session).map(({ action: a, reason, noteUnder }) => {
        const Icon = ACTION_ICON[a];
        return (
          <div key={a}>
            {a === "delete" && <DropdownMenuSeparator />}
            <DropdownMenuItem
              disabled={!!reason}
              aria-describedby={noteUnder ? reasonId(noteUnder) : undefined}
              variant={a === "delete" ? "destructive" : "default"}
              onSelect={() => onAction(a)}
            >
              <Icon />
              {ACTION_LABEL[a]}
            </DropdownMenuItem>
            {noteUnder === a && (
              <p id={reasonId(a)} className="m-0 px-2 pb-1.5 pl-8 text-micro text-ink-3">
                {reason}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}

function RenameDialog({
  session,
  onClose,
  onSaved,
}: {
  session: Session | null;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={!!session}
      onOpenChange={(v) => {
        if (v) return;
        if (!busy) onClose();
      }}
    >
      <DialogContent
        onOpenAutoFocus={() => setName(session?.name ?? "")}
        className="w-[min(420px,calc(100vw-32px))]"
      >
        <DialogHeader>
          <DialogTitle>{t("重命名会话")}</DialogTitle>
          <DialogDescription>{t("名称最多 120 个字。")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await patch(`/sessions/${session!.id}`, { name });
              await onSaved(name);
            } catch (err) {
              toast.error((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
        <DialogBody>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} aria-label={t("会话名称")} autoFocus />
        </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Spinner aria-hidden />}
              {busy ? t("保存中…") : t("保存")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
