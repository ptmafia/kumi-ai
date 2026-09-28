import { useMemo, useRef, useState } from "react";
import { Archive, ArchiveRestore, Download, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { del, download, patch } from "@/api";
import type { Bootstrap, Session } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import {
  groupSessionsByDate,
  sessionActionDisabledReason,
  sessionBadges,
  sessionMenuActions,
  type SessionAction,
} from "./sessions";
import { go } from "./useRoute";
import type { Route } from "./routes";

const ACTION_LABEL: Record<SessionAction, string> = {
  rename: "重命名",
  export: "导出 JSON",
  archive: "归档",
  unarchive: "取消归档",
  delete: "删除…",
};
const ACTION_ICON = { rename: Pencil, export: Download, archive: Archive, unarchive: ArchiveRestore, delete: Trash2 };

export function SessionList({
  data,
  route,
  refresh,
}: {
  data: Bootstrap;
  route: Route;
  refresh: () => Promise<void>;
}) {
  const groups = useMemo(() => groupSessionsByDate(data.sessions, Date.now()), [data.sessions]);
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [deleting, setDeleting] = useState<Session | null>(null);
  // 关闭动画期间 deleting 已经是 null，标题要继续显示刚才那个会话的名称，不能闪成『』
  const deletingName = useRef("");
  const currentId = route.name === "chat" ? route.sessionId : null;

  const run = async (action: SessionAction, s: Session) => {
    if (action === "rename") return setRenaming(s);
    if (action === "delete") {
      deletingName.current = s.name;
      return setDeleting(s);
    }
    try {
      if (action === "export")
        await download(`/sessions/${s.id}/export`, `conversation-${s.id.slice(-6)}.json`);
      else {
        await patch(`/sessions/${s.id}`, { archived: action === "archive" });
        await refresh();
        toast.success(action === "archive" ? "已归档" : "已取消归档");
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-px">
      {/* 「全部会话 ›」放在固定的一行：会话全部归档、分组为空时也不能消失 */}
      <div className="flex items-center px-2.5 pt-3 pb-1 text-micro text-ink-3">
        最近
        <button type="button" onClick={() => go({ name: "sessions" })} className="ml-auto text-ink-3 hover:text-ink">
          全部会话 ›
        </button>
      </div>
      {groups.length === 0 && <p className="m-0 px-2.5 py-2 text-caption text-ink-4">还没有会话</p>}
      {groups.map((g) => (
        <div key={g.label} className="flex flex-col gap-px">
          <div className="px-2.5 pt-2 pb-1 text-micro text-ink-4">{g.label}</div>
          {g.items.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              active={s.id === currentId}
              badges={sessionBadges(s, data.runs)}
              actions={sessionMenuActions(s, data.workspace.role)}
              onAction={(a) => void run(a, s)}
            />
          ))}
        </div>
      ))}

      <RenameDialog
        session={renaming}
        onClose={() => setRenaming(null)}
        onSaved={async () => {
          setRenaming(null);
          await refresh();
        }}
      />
      <ConfirmDialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`删除会话『${deletingName.current}』？`}
        description="消息、运行记录和工具操作记录都将删除，无法撤销。"
        errorPrefix="删除会话失败："
        successMessage="会话已删除"
        onConfirm={async () => {
          const id = deleting!.id;
          await del(`/sessions/${id}`);
          // 删除已经成功：先离开被删的会话，再刷新；刷新失败不能被报成"删除失败"
          if (currentId === id) go({ name: "home" });
          await refresh().catch(() => {});
        }}
      />
    </div>
  );
}

function SessionRow({
  session,
  active,
  badges,
  actions,
  onAction,
}: {
  session: Session;
  active: boolean;
  badges: ReturnType<typeof sessionBadges>;
  actions: SessionAction[];
  onAction: (a: SessionAction) => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex h-8 items-center rounded-md text-ui text-ink-2 transition-colors hover:bg-selected/60 hover:text-ink",
        active && "bg-selected font-medium text-ink hover:bg-selected",
      )}
    >
      <button
        type="button"
        onClick={() => go({ name: "chat", sessionId: session.id })}
        aria-current={active ? "page" : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-md pr-1 pl-2.5 text-left outline-none focus-visible:shadow-focus"
      >
        {badges.running && <Spinner label="运行中" className="size-3 text-ink-3" />}
        <span className="min-w-0 flex-1 truncate">{session.name}</span>
        {badges.awaitingApproval && (
          <StatusPill tone="warn" icon={null} className="px-1.5 text-micro">
            待审批
          </StatusPill>
        )}
        {badges.debug && (
          <StatusPill tone="neutral" icon={null} className="px-1.5 text-micro">
            调试
          </StatusPill>
        )}
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`会话操作 · ${session.name}`}
            className="mr-0.5 size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {actions.map((a) => {
            const Icon = ACTION_ICON[a];
            const reason = sessionActionDisabledReason(a, session);
            const item = (
              <DropdownMenuItem
                key={a}
                disabled={!!reason}
                variant={a === "delete" ? "destructive" : "default"}
                onSelect={() => onAction(a)}
              >
                <Icon />
                {ACTION_LABEL[a]}
              </DropdownMenuItem>
            );
            return (
              <div key={a}>
                {a === "delete" && <DropdownMenuSeparator />}
                {reason ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div>{item}</div>
                    </TooltipTrigger>
                    <TooltipContent side="right">{reason}</TooltipContent>
                  </Tooltip>
                ) : (
                  item
                )}
              </div>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function RenameDialog({
  session,
  onClose,
  onSaved,
}: {
  session: Session | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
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
          <DialogTitle>重命名会话</DialogTitle>
          <DialogDescription>名称最多 120 个字。</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await patch(`/sessions/${session!.id}`, { name });
              await onSaved();
            } catch (err) {
              toast.error((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} aria-label="会话名称" autoFocus />
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
              取消
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Spinner label="保存中" />}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
