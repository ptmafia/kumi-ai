import { useState } from "react";
import { Check, ChevronsUpDown, Plus, Settings } from "lucide-react";
import { toast } from "sonner";
import { post, setWorkspace, workspaceId } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { requestLeave } from "./leaveGuard";
import { isOwner, ROLE_LABEL } from "./permissions";
import { go, replaceRoute } from "./useRoute";
import { t } from "@/lib/i18n";
import { SETTINGS_ENTRY } from "@/features/settings/nav";

function WorkspaceTile({ name, current }: { name: string; current?: boolean }) {
  return (
    <span
      aria-hidden
      className={
        "inline-flex size-[22px] shrink-0 items-center justify-center rounded-sm text-caption font-semibold " +
        (current ? "bg-ink text-ink-inverse" : "bg-neutral-bg text-neutral-fg")
      }
    >
      {name.slice(0, 1)}
    </span>
  );
}

export function WorkspaceMenu({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  /** 编辑器有未保存的更改时，先确认再切换（spec §9.4）。把 Promise 交回去：切换失败时编辑器的一次性放行随之作废（终审 Minor 4） */
  const switchTo = (id: string) => {
    if (id === data.workspace.id) return;
    requestLeave(() => doSwitch(id));
  };
  const doSwitch = async (id: string) => {
    const prev = workspaceId;
    // 记下发起切换时的地址：refresh() 这段时间里用户可能已经自己跳到别处了（比如又点了一次别的链接），
    // 这时不能用回首页覆盖掉用户的新去处（修复 F5）
    const from = location.hash;
    setWorkspace(id);
    try {
      await refresh();
      // 这一步发生在用户已经通过离开确认的场合（switchTo 外层已经过 requestLeave），
      // 用 replaceRoute 绕开拦截、不留历史（修复 F2 的 bypass 机制）
      if (location.hash === from) replaceRoute({ name: "home" });
    } catch (e) {
      // 切换失败时恢复原来的工作空间，否则之后的请求都会带着切换失败的那个 id
      setWorkspace(prev);
      toast.error(t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }));
    }
  };

  const createWorkspace = async () => {
    setBusy(true);
    const from = location.hash;
    try {
      const w = await post("/workspaces", { name });
      setWorkspace(w.id);
      await refresh();
      if (location.hash === from) replaceRoute({ name: "home" });
      setCreating(false);
      setName("");
      toast.success(t("工作空间已创建"));
    } catch (err) {
      toast.error(t("创建工作空间失败：{error}，请检查名称后重试。", { error: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
          >
            <WorkspaceTile name={data.workspace.name} current />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-ui font-medium text-ink">{data.workspace.name}</span>
              <span className="block text-micro text-ink-3">{ROLE_LABEL[data.workspace.role]}</span>
            </span>
            <ChevronsUpDown className="size-3.5 text-ink-3" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-60">
          <DropdownMenuLabel>{t("工作空间")}</DropdownMenuLabel>
          {data.workspaces.map((w) => (
            <DropdownMenuItem key={w.id} onSelect={() => void switchTo(w.id)}>
              <WorkspaceTile name={w.name} current={w.id === data.workspace.id} />
              <span className="min-w-0 flex-1 truncate">{w.name}</span>
              <span className="text-micro text-ink-3">{ROLE_LABEL[w.role]}</span>
              {w.id === data.workspace.id && <Check className="size-4 text-ink" aria-label={t("当前")} />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setCreating(true)}>
            <Plus />
            {t("新建工作空间")}
          </DropdownMenuItem>
          <DropdownMenuItem className="items-start" onSelect={() => go({ name: "settings", tab: "models" })}>
            <Settings className="mt-0.5" />
            <span className="flex flex-col">
              {SETTINGS_ENTRY}
              {/* mockup 04 的说明行（M0 报告遗留第 10 条）；非所有者只看得到两个子页 */}
              <span className="text-micro text-ink-3">{isOwner(data.workspace.role) ? t("模型 · 成员 · API Key · 执行服务") : t("模型连接 · 数据与存储")}</span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={creating}
        onOpenChange={(v) => {
          if (v || busy) return;
          // 关掉时清空名称，下次打开是空的（M0 报告遗留第 9 条）
          setCreating(false);
          setName("");
        }}
      >
        <DialogContent className="w-[min(420px,calc(100vw-32px))]">
          <DialogHeader>
            <DialogTitle>{t("新建工作空间")}</DialogTitle>
            <DialogDescription>{t("每个工作空间独立保存 Agent、凭据、记忆与会话。")}</DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              requestLeave(() => createWorkspace());
            }}
          >
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t("工作空间名称")} aria-label={t("工作空间名称")} autoFocus />
            <DialogFooter>
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setName("");
                }}
              >
                {t("取消")}
              </Button>
              <Button type="submit" disabled={busy || !name.trim()}>
                {busy && <Spinner label={t("创建中")} />}
                {t("创建")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
