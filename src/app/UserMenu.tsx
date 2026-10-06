import { LogOut, MoreHorizontal } from "lucide-react";
import { toast } from "sonner";
import { post } from "@/api";
import type { Bootstrap } from "../../shared/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { requestLeave } from "./leaveGuard";

export function UserMenu({ user, onSignedOut }: { user: Bootstrap["user"]; onSignedOut: () => void }) {
  const signOut = async () => {
    try {
      await post("/auth/logout");
      // 退出时清掉还挂着的提示：sonner 的提示存在模块级 store 里，不清就会带进下一个账号的界面（预检 M5）
      toast.dismiss();
      onSignedOut();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`个人菜单 · ${user.name}`}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
        >
          <span aria-hidden className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-selected text-caption font-medium text-ink-2">
            {user.name.slice(0, 1)}
          </span>
          <span className="min-w-0 flex-1 truncate text-ui text-ink">{user.name}</span>
          <MoreHorizontal className="size-4 text-ink-3" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-60">
        {/* 名字与邮箱同一行（mockup 04，M0 报告遗留第 10 条） */}
        <DropdownMenuLabel className="flex items-baseline gap-2">
          <span className="shrink-0 text-ui font-medium text-ink">{user.name}</span>
          <span className="ml-auto min-w-0 truncate text-micro">{user.email}</span>
        </DropdownMenuLabel>
        {/* 平台管理员按用户 ID 配置（PLATFORM_ADMIN_USER_IDS），这里给出自己的 ID */}
        <p className="m-0 truncate px-2 pb-1.5 font-mono text-micro text-ink-4" title="用户 ID">
          ID {user.id}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => requestLeave(() => signOut())}>
          <LogOut />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
