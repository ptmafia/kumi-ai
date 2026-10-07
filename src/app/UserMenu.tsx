import { useState } from "react";
import { Check, Languages, LogOut, MoreHorizontal, UserCog } from "lucide-react";
import { toast } from "sonner";
import { patch, post } from "@/api";
import { applyLocale, locale, t } from "@/lib/i18n";
import { LOCALES, LOCALE_LABEL, type Locale } from "../../shared/i18n/index.ts";
import type { Bootstrap } from "../../shared/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AccountDialog } from "./AccountDialog";
import { requestLeave } from "./leaveGuard";

export function UserMenu({ user, onSignedOut }: { user: Bootstrap["user"]; onSignedOut: () => void }) {
  const [account, setAccount] = useState(false);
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

  /** 切换界面语言：存到账号上（换设备也一样），再整页刷新 */
  const switchLocale = async (l: Locale) => {
    if (l === locale()) return;
    try {
      await patch("/auth/locale", { locale: l });
      applyLocale(l);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("个人菜单 · {name}", { name: user.name })}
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
        <p className="m-0 truncate px-2 pb-1.5 font-mono text-micro text-ink-3" title={t("用户 ID")}>
          ID {user.id}
        </p>
        <DropdownMenuItem onSelect={() => setAccount(true)}>
          <UserCog />
          {t("账号设置")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-1.5 text-micro text-ink-3">
          <Languages className="size-3.5" aria-hidden />
          {t("界面语言")}
        </DropdownMenuLabel>
        {LOCALES.map((l) => (
          <DropdownMenuItem key={l} onSelect={() => requestLeave(() => void switchLocale(l))} aria-checked={l === locale()} role="menuitemradio">
            <span lang={l} className="flex-1">
              {LOCALE_LABEL[l]}
            </span>
            {l === locale() && <Check aria-hidden />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => requestLeave(() => signOut())}>
          <LogOut />
          {t("退出登录")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
    <AccountDialog user={user} open={account} onClose={() => setAccount(false)} />
    </>
  );
}
