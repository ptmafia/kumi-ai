import { useEffect, useState } from "react";
import { Brain, Check, ChevronsUpDown, CreditCard, Languages, LogOut, Mail, Monitor, Moon, Plus, Settings, ShieldCheck, Sun, SunMoon, UserCog } from "lucide-react";
import { toast } from "sonner";
import { patch, post, setWorkspace, workspaceId } from "@/api";
import { applyLocale, locale, t } from "@/lib/i18n";
import { chooseTheme, useResolvedTheme, useThemePref, type ThemePref } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { LOCALES, LOCALE_LABEL, type Locale } from "../../shared/i18n/index.ts";
import type { Bootstrap } from "../../shared/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SETTINGS_ENTRY, PLATFORM_SECTION } from "@/features/settings/nav";
import { billingApi, type BillingStatus } from "@/features/billing/api";
import { accountPlanLine } from "@/features/billing/billingCopy";
import { onBillingChanged } from "@/features/billing/billingEvents";
import { AccountDialog } from "./AccountDialog";
import { requestLeave } from "./leaveGuard";
import { ROLE_LABEL } from "./permissions";
import { go, replaceRoute } from "./useRoute";

function WorkspaceTile({ name, current }: { name: string; current?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-[22px] shrink-0 items-center justify-center rounded-md text-caption font-semibold",
        current ? "bg-ink text-ink-inverse" : "bg-neutral-bg text-neutral-fg",
      )}
    >
      {name.slice(0, 1)}
    </span>
  );
}

function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full bg-selected font-medium text-ink-2", className)}>
      {name.slice(0, 1)}
    </span>
  );
}

/** 外观的三个选项（docs/superpowers/specs/2026-10-26-dk-design.md §二）：图标只是装饰 */
const THEME_OPTIONS: { value: ThemePref; label: () => string; Icon: typeof Monitor }[] = [
  { value: "system", label: () => t("跟随系统"), Icon: Monitor },
  { value: "light", label: () => t("浅色"), Icon: Sun },
  { value: "dark", label: () => t("深色"), Icon: Moon },
];

/**
 * 侧栏底部的账号行与账号菜单（docs/ui-patterns.md「侧栏结构」）：底部只有一行——头像、显示名、第二行小字是当前工作空间；
 * 收起的图标栏里只有头像（悬停提示名字）。点开（向上弹出、不出窗口）依次是：
 * 工作空间（名称 + 我的角色，› 子菜单：切换 / 新建）→ 工作空间设置 → 账号设置 → 个性化 → 外观 ›（跟随系统 / 浅色 / 深色）→ 语言 ›（中文 / English / 日本語）
 * → 平台管理（只给平台管理员）→ 退出登录。键盘：Enter / 空格打开、方向键移动、→ 打开子菜单、← 回到上一级，
 * Esc 关闭整个菜单，焦点回到账号行（Radix）。
 */
export function AccountMenu({ data, refresh, onSignedOut, compact = false }: { data: Bootstrap; refresh: () => Promise<void>; onSignedOut: () => void; compact?: boolean }) {
  const user = data.user;
  const [account, setAccount] = useState(false);
  const [creating, setCreating] = useState(false);
  // 邮件里的「在 Kumi 里关闭邮件」链到 #/?account=mail：打开账户菜单，开关就在里面（本体 P1 N5）
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (/[?&]account=mail\b/.test(location.hash)) setOpen(true);
  }, []);
  // 套餐状态那一行：菜单打开时查一次（GET /billing/status，所有角色）；套餐变了（升级对话框里改过）清掉重查
  const [planStatus, setPlanStatus] = useState<BillingStatus | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    billingApi
      .status()
      .then((s) => live && setPlanStatus(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, data.workspace.id]);
  useEffect(() => onBillingChanged(() => setPlanStatus(null)), []);
  useEffect(() => setPlanStatus(null), [data.workspace.id]);
  const planLine = accountPlanLine(planStatus);
  const [ruleMailBusy, setRuleMailBusy] = useState(false);
  /** 自动规则的提醒同时发邮件（每天一封）：存在自己在这个工作空间的成员关系上 */
  const toggleRuleMail = async () => {
    if (ruleMailBusy || data.ruleMail === undefined) return;
    setRuleMailBusy(true);
    try {
      await patch("/me/membership", { ruleMail: !data.ruleMail });
      await refresh();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRuleMailBusy(false);
    }
  };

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

  /** 切换外观：立即生效（不刷新），存到账号上（换设备也一样）；存不上就退回原来的并提示 */
  const themeChoice = useThemePref();
  const themeNow = useResolvedTheme();
  const themeChoiceLabel = THEME_OPTIONS.find((o) => o.value === themeChoice)?.label() ?? "";
  const themeNowLabel = themeNow === "dark" ? t("深色") : t("浅色");
  const themeHint = themeChoice === "system" ? `${themeChoiceLabel} · ${themeNowLabel}` : themeChoiceLabel;
  const switchTheme = (p: ThemePref) =>
    void chooseTheme(p, { save: (p) => patch("/auth/theme", { theme: p }), notify: (e) => toast.error(t("外观没有换成：{error}", { error: e.message })) });

  /** 编辑器有未保存的更改时，先确认再切换（spec §9.4）。把 Promise 交回去：切换失败时编辑器的一次性放行随之作废（终审 Minor 4） */
  const switchTo = (id: string) => {
    if (id === data.workspace.id) return;
    requestLeave(() => doSwitch(id));
  };
  const doSwitch = async (id: string) => {
    const prev = workspaceId;
    // 记下发起切换时的地址：refresh() 这段时间里用户可能已经自己跳到别处了，这时不能用回首页覆盖掉用户的新去处（修复 F5）
    const from = location.hash;
    setWorkspace(id);
    try {
      await refresh();
      // 用户已经通过离开确认（switchTo 外层的 requestLeave），用 replaceRoute 绕开拦截、不留历史（修复 F2）
      if (location.hash === from) replaceRoute({ name: "home" });
    } catch (e) {
      // 切换失败时恢复原来的工作空间，否则之后的请求都会带着切换失败的那个 id
      setWorkspace(prev);
      toast.error(t("切换工作空间失败：{error}，请稍后重试或刷新页面。", { error: (e as Error).message }));
    }
  };

  const label = t("个人菜单 · {name}", { name: user.name });
  const trigger = compact ? (
    <button
      type="button"
      aria-label={label}
      className="inline-flex size-8 items-center justify-center rounded-md outline-none transition-colors duration-fast hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
    >
      <Avatar name={user.name} className="size-6 text-caption" />
    </button>
  ) : (
    <button
      type="button"
      aria-label={label}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-fast hover:bg-selected/60 focus-visible:shadow-focus data-[state=open]:bg-selected"
    >
      <Avatar name={user.name} className="size-7 text-ui" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium text-ink">{user.name}</span>
        <span className="block truncate text-micro text-ink-3">{data.workspace.name}</span>
      </span>
      <ChevronsUpDown className="size-3.5 shrink-0 text-ink-3" aria-hidden />
    </button>
  );

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        {compact ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="right">
              {user.name} · {data.workspace.name}
            </TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        )}
        <DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} collisionPadding={8} className="w-64 max-md:w-52">
          {/* 名字与邮箱同一行（mockup 04）；账号的内部标识不在菜单里露给业务用户（走查 K-30），在「账号设置」里 */}
          <DropdownMenuLabel className="flex items-baseline gap-2">
            <span className="shrink-0 text-ui font-medium text-ink">{user.name}</span>
            <span className="ml-auto min-w-0 truncate text-micro">{user.email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <WorkspaceTile name={data.workspace.name} current />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium text-ink">{data.workspace.name}</span>
                <span className="block text-micro text-ink-3">{ROLE_LABEL[data.workspace.role]}</span>
              </span>
            </DropdownMenuSubTrigger>
            {/* 窄屏：主菜单收窄、子菜单宽度取剩下的空间，子菜单在主菜单旁边放得下，不出窗口 */}
            <DropdownMenuSubContent className="w-64 max-md:w-[calc(100vw-236px)]">
              <DropdownMenuLabel>{t("工作空间")}</DropdownMenuLabel>
              {data.workspaces.map((w) => (
                <DropdownMenuItem key={w.id} role="menuitemradio" aria-checked={w.id === data.workspace.id} onSelect={() => void switchTo(w.id)}>
                  <WorkspaceTile name={w.name} current={w.id === data.workspace.id} />
                  <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  <span className="shrink-0 text-micro text-ink-3 max-md:hidden">{ROLE_LABEL[w.role]}</span>
                  <Check aria-hidden className={cn("size-4 text-ink", w.id === data.workspace.id ? "visible" : "invisible")} />
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setCreating(true)}>
                <Plus />
                {t("新建工作空间")}
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {/* 工作空间名下一行套餐状态（计费 B7；设计 7.3）：所有者点了去「套餐与账单」，其他人去「用量」；不计费的工作空间不显示 */}
          {planLine && (
            <DropdownMenuItem data-account-plan onSelect={() => go({ name: "settings", tab: data.workspace.role === "owner" ? "billing" : "usage" })}>
              <CreditCard />
              {/* 不截断：窄屏抽屉里「プロ トライアル · 残り 14 日」被截成「残り …」，剩几天正是要看的（B11 通读） */}
              <span className="min-w-0 flex-1 break-words">{planLine}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {/* 所有角色都能进：成员、查看者只看到能看的分区（模型连接、数据与存储） */}
          <DropdownMenuItem onSelect={() => go({ name: "settings", tab: "models" })}>
            <Settings />
            {SETTINGS_ENTRY}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAccount(true)}>
            <UserCog />
            {t("账号设置")}
          </DropdownMenuItem>
          {/* 个人记忆（工作空间设置里的「个性化」，所有角色都有）：只管自己的 */}
          <DropdownMenuItem data-account-personalization onSelect={() => go({ name: "settings", tab: "personalization" })}>
            <Brain />
            {t("个性化")}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-account-theme>
              <SunMoon />
              <span className="shrink-0">{t("外观")}</span>
              {/* 不打开也知道现在是什么；跟随系统时写出此刻实际是哪种（跟随系统 · 深色）。窄屏放不下时截断，悬停看全 */}
              <span className="ml-auto min-w-0 truncate text-right text-micro text-ink-3" title={themeHint}>
                {themeHint}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-48 max-md:w-[min(12rem,calc(100vw-236px))]">
              {THEME_OPTIONS.map(({ value: p, label, Icon }) => (
                <DropdownMenuItem key={p} role="menuitemradio" aria-checked={p === themeChoice} data-theme-option={p} onSelect={() => switchTheme(p)}>
                  <Icon aria-hidden />
                  <span className="min-w-0 flex-1">{label()}</span>
                  <Check aria-hidden className={cn("size-4 text-ink", p === themeChoice ? "visible" : "invisible")} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Languages />
              {t("语言")}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-44 max-md:w-[min(11rem,calc(100vw-236px))]">
              {LOCALES.map((l) => (
                <DropdownMenuItem key={l} role="menuitemradio" aria-checked={l === locale()} onSelect={() => requestLeave(() => void switchLocale(l))}>
                  <span lang={l} className="flex-1">
                    {LOCALE_LABEL[l]}
                  </span>
                  {l === locale() && <Check aria-hidden />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {/* 只在配了邮件服务、且这个工作空间有通知别人的自动规则时出现（计划 §I.2） */}
          {data.ruleMail !== undefined && (
            <DropdownMenuItem
              role="menuitemcheckbox"
              aria-checked={data.ruleMail}
              disabled={ruleMailBusy}
              data-account-rule-mail
              onSelect={(e) => {
                e.preventDefault();
                void toggleRuleMail();
              }}
            >
              <Mail />
              <span className="min-w-0 flex-1">{t("自动规则的提醒同时发邮件（每天一封）")}</span>
              <Check aria-hidden className={cn("size-4 text-ink", data.ruleMail ? "visible" : "invisible")} />
            </DropdownMenuItem>
          )}
          {data.isPlatformAdmin && (
            <DropdownMenuItem onSelect={() => go({ name: "store" })}>
              <ShieldCheck />
              {PLATFORM_SECTION}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => requestLeave(() => signOut())}>
            <LogOut />
            {t("退出登录")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AccountDialog user={user} platformAdmin={data.platformAdmin} open={account} onClose={() => setAccount(false)} />
      <NewWorkspaceDialog open={creating} onClose={() => setCreating(false)} refresh={refresh} platformAdmin={!!data.isPlatformAdmin} />
    </>
  );
}

/** 新建工作空间（从账号菜单的工作空间子菜单打开） */
function NewWorkspaceDialog({ open, onClose, refresh, platformAdmin }: { open: boolean; onClose: () => void; refresh: () => Promise<void>; platformAdmin: boolean }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // 平台管理员可以把新工作空间直接放进「内部」套餐（计费 B4）；其他人看不到这一项，服务端也会忽略
  const [internal, setInternal] = useState(false);
  const close = () => {
    // 关掉时清空名称，下次打开是空的（M0 报告遗留第 9 条）
    onClose();
    setName("");
    setInternal(false);
  };
  const createWorkspace = async () => {
    setBusy(true);
    const from = location.hash;
    try {
      const w = await post("/workspaces", { name, ...(platformAdmin && internal ? { plan: "internal" } : {}) });
      setWorkspace(w.id);
      await refresh();
      if (location.hash === from) replaceRoute({ name: "home" });
      close();
      toast.success(t("工作空间已创建"));
    } catch (err) {
      toast.error(t("创建工作空间失败：{error}，请检查名称后重试。", { error: (err as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && close()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("新建工作空间")}</DialogTitle>
          <DialogDescription>{t("每个工作空间独立保存本体、连接、记忆与会话。")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim() || busy) return;
            requestLeave(() => createWorkspace());
          }}
        >
          <DialogBody>
            <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t("工作空间名称")} aria-label={t("工作空间名称")} autoFocus />
            {platformAdmin && (
              <label className="mt-3 flex items-start gap-2 text-ui text-ink-2">
                <Checkbox className="mt-0.5" checked={internal} onCheckedChange={(v) => setInternal(!!v)} />
                {t("使用内部套餐：不计费、不设限（只有平台管理员能选）")}
              </label>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={close}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy && <Spinner aria-hidden />}
              {busy ? t("创建中…") : t("创建")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
