import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, MoreHorizontal, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { api, del, patch, post } from "@/api";
import { REFRESH_EVENT } from "@/app/AccountDialog";
import { go } from "@/app/useRoute";
import { promptUpgrade } from "@/features/billing/useUpgradePrompt";
import { billingApi } from "@/features/billing/api";
import { seatNeed } from "@/features/billing/billingCopy";
import { SeatDialog } from "@/features/billing/SeatDialog";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Bootstrap } from "../../../../shared/types";
import { ROLE_LABEL } from "@/app/permissions";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { FilterRow } from "@/components/PageHeader";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { RemoveMemberDialog } from "./RemoveMemberDialog";
import {
  EMPTY_MEMBER,
  MEMBER_PAGE,
  canChangeRole,
  canRemoveMember,
  canTransferTo,
  filterInvites,
  filterMembers,
  memberRoleOptions,
  membersCountText,
  roleChangeCopy,
  transferConfirmed,
  validateMember,
  type Member,
  type PendingInvite,
  type RoleFilter,
} from "./members";
import { FilterChips } from "@/components/FilterChips";
import { SearchInput } from "@/components/SearchInput";
import { usePinyin } from "@/lib/search";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; members: Member[]; invites: PendingInvite[] };

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-base（180ms）），与 ProvidersPage.tsx 一致（F5）。 */
const DRAWER_EXIT_MS = 180;

/**
 * 设置 · 成员（spec §12.5）：列表、添加、移除，补上加载状态和空状态。只有所有者进得来。
 *
 * 抽屉关闭动画（与 ProvidersPage.tsx 同一套写法，F5）：open={adding} 先触发 Sheet 的退场动画，
 * mounted 延迟 180ms 才变 false，动画播完再真正卸载，`gone("drawer")` 等的就是这次真正的 detach。
 */
export function MembersPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [confirmEl, ask] = useConfirm();
  const reload = useCallback(() => {
    setLoad((l) => (l.status === "ready" ? l : { status: "loading" }));
    return Promise.all([api<Member[]>("/members"), api<PendingInvite[]>("/members/invites")])
      .then(([members, invites]) => setLoad({ status: "ready", members, invites }))
      .catch((e) => setLoad({ status: "error", message: (e as Error).message }));
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  const [adding, setAdding] = useState(false);
  const [mounted, setMounted] = useState(false);
  const unmountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUnmountTimer = () => {
    if (unmountTimer.current) {
      clearTimeout(unmountTimer.current);
      unmountTimer.current = null;
    }
  };
  useEffect(() => clearUnmountTimer, []);
  const openAdd = () => {
    clearUnmountTimer();
    setMounted(true);
    setAdding(true);
  };
  const closeAdd = () => {
    setAdding(false);
    clearUnmountTimer();
    unmountTimer.current = setTimeout(() => setMounted(false), DRAWER_EXIT_MS);
  };

  // 人多时：按名字 / 邮箱搜、按角色筛；200 人以内全部显示，再多时分批「再显示」
  const [query, setQuery] = useState("");
  const [role, setRole] = useState<RoleFilter>("all");
  const [limit, setLimit] = useState(MEMBER_PAGE);
  useEffect(() => setLimit(MEMBER_PAGE), [query, role]);
  const allMembers = load.status === "ready" ? load.members : [];
  const allInvites = load.status === "ready" ? load.invites : [];
  // 拼音库加载完（第一次输入字母时才拉）重算一次
  const pinyin = usePinyin(query);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- pinyin 只用来触发重算
  const shownMembers = useMemo(() => filterMembers(allMembers, query, role), [allMembers, query, role, pinyin]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 同上
  const shownInvites = useMemo(() => filterInvites(allInvites, query, role), [allInvites, query, role, pinyin]);
  const filtering = !!query.trim() || role !== "all";

  const [removing, setRemoving] = useState<Member | null>(null);
  const [changing, setChanging] = useState<{ member: Member; role: Member["role"] } | null>(null);
  /** 升为编辑者 / 所有者但席位已满、能自助加席位：直接弹席位确认框（改角色 + 加席位一步确认，计费 B11） */
  const [seatFor, setSeatFor] = useState<{ member: Member; role: Member["role"]; seats: number; current: number } | null>(null);
  const pickRole = async (m: Member, role: Member["role"]) => {
    const promotes = (role === "editor" || role === "owner") && (m.role === "member" || m.role === "viewer");
    if (promotes) {
      const need = await billingApi
        .overview()
        .then((o) => seatNeed(o.subscription))
        .catch(() => null);
      if (need) return setSeatFor({ member: m, role, ...need });
    }
    setChanging({ member: m, role });
  };
  const [transferring, setTransferring] = useState<Member | null>(null);
  const [reissuing, setReissuing] = useState<PendingInvite | null>(null);
  // 移除确认框关闭动画期间 removing 已经是 null，标题要继续显示刚才那一项
  const shown = useRef<Member | null>(null);
  const target = removing ?? shown.current;
  const add = (
    <Button onClick={openAdd}>
      <Plus />
      {t("邀请成员")}
    </Button>
  );

  return (
    <>
      {confirmEl}
      <SettingsHeader
        title={t("成员")}
        description={t("用邀请链接添加成员，链接 7 天有效、只能使用一次。")}
        action={add}
      >
        {/* 搜索与角色筛选在吸顶页头里（docs/ui-patterns.md「页头与表头吸顶」） */}
        {load.status === "ready" && (
          <FilterRow>
            <SearchInput value={query} onChange={setQuery} placeholder={t("搜索姓名或邮箱")} className="w-60" />
            <FilterChips aria-label={t("按角色筛选")} value={role} onChange={setRole} options={memberRoleOptions(allMembers)} />
            <span className="ml-auto text-caption tabular-nums text-ink-3">{membersCountText(allMembers.length, allInvites.length)}</span>
          </FilterRow>
        )}
      </SettingsHeader>
      {load.status === "loading" && (
        <div className="mx-4 md:mx-8 flex flex-col gap-2" aria-label={t("正在加载成员")}>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {load.status === "error" && <LoadError what={t("成员列表")} message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && (
        <>
          {filtering && !shownMembers.length && !shownInvites.length && (
            <div className="mx-4 md:mx-8 mb-4 rounded-lg border border-border-soft bg-surface px-4 py-6 text-center">
              <p className="m-0 text-ui text-ink-2">{query.trim() ? t("没有匹配「{q}」的成员", { q: query.trim() }) : t("没有这个角色的成员")}</p>
              <Button
                variant="ghost"
                size="sm"
                className="mt-1"
                onClick={() => {
                  setQuery("");
                  setRole("all");
                }}
              >
                {t("清空筛选")}
              </Button>
            </div>
          )}
          {shownMembers.length > 0 && (
          <ul aria-label={t("成员")} className="mx-4 md:mx-8 mt-0 mb-4 list-none shrink-0 overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
            {shownMembers.slice(0, limit).map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-ui font-medium text-ink-2">
                  {m.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 truncate text-ui font-semibold text-ink" title={m.name}>
                    {m.name}
                    {m.id === data.user.id && <span className="font-normal text-ink-3">{t("（你）")}</span>}
                  </p>
                  <p className="m-0 truncate text-caption text-ink-3" title={m.email}>
                    {m.email}
                  </p>
                </div>
                <MemberRoleControl member={m} selfId={data.user.id} onPick={(role) => void pickRole(m, role)} />
                {canTransferTo(m, data.user.id) ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={t("{name} 的更多操作", { name: m.name })}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-[200px]">
                      <DropdownMenuItem onSelect={() => setTransferring(m)}>{t("转让所有者身份…")}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : (
                  <span className="size-7" />
                )}
                {canRemoveMember(m, data.user.id) ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("移除 {name}", { name: m.name })}
                    onClick={() => {
                      shown.current = m;
                      setRemoving(m);
                    }}
                  >
                    <Trash2 />
                  </Button>
                ) : (
                  <span className="size-7" />
                )}
              </li>
            ))}
          </ul>
          )}
          {shownMembers.length > limit && (
            <div className="mx-4 md:mx-8 -mt-2 mb-4 flex items-center gap-3 text-caption text-ink-3">
              <span className="tabular-nums">{t("已显示 {shown} / 共 {total} 项", { shown: limit, total: shownMembers.length })}</span>
              <Button variant="secondary" size="sm" onClick={() => setLimit((n) => n + MEMBER_PAGE)}>
                {t("再显示 {n} 个", { n: Math.min(MEMBER_PAGE, shownMembers.length - limit) })}
              </Button>
            </div>
          )}
          {shownInvites.length > 0 && (
            <section className="mx-4 md:mx-8 mb-4 shrink-0">
              <h2 className="m-0 mb-2 text-ui font-semibold text-ink-2">{t("待接受的邀请")}</h2>
              <ul aria-label={t("待接受的邀请")} className="m-0 list-none shrink-0 overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
                {shownInvites.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-ui text-ink" title={i.email}>
                        {i.email}
                      </p>
                      <p className={cn("m-0 truncate text-caption", i.expiresAt <= Date.now() ? "text-warn-fg" : "text-ink-3")}>
                        {i.expiresAt <= Date.now() ? t("链接已过期，重新生成后再发给对方") : t("{date} 前有效", { date: formatDay(i.expiresAt) })}
                      </p>
                    </div>
                    <StatusPill tone="neutral" icon={null}>
                      {ROLE_LABEL[i.role]}
                    </StatusPill>
                    <Button variant="ghost" size="sm" onClick={() => setReissuing(i)}>
                      <RefreshCw />
                      {t("重新生成链接")}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        // 对方手里的链接会立刻失效：确认一次（重新生成链接同样有确认）
                        ask({
                          title: t("撤销邀请？"),
                          description: t("发给 {email} 的邀请链接会立刻失效；之后要邀请需要重新生成并再发一次。", { email: i.email }),
                          confirmLabel: t("撤销邀请"),
                          errorPrefix: t("撤销失败："),
                          successMessage: t("已撤销邀请"),
                          onConfirm: async () => {
                            await del(`/members/invites/${i.id}`);
                            await reload();
                          },
                        })
                      }
                    >
                      {t("撤销")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {/* 有待接受的邀请时不再说「还没有其他成员」：页头的「邀请成员」已经够用 */}
          {load.members.length <= 1 && load.invites.length === 0 && (
            <EmptyState compact className="flex-none" icon={Users} title={t("还没有其他成员")} description={t("邀请成员后，对方可以用自己的账号登录这个工作空间。")} action={add} />
          )}
        </>
      )}
      {mounted && <MemberDrawer open={adding} onClose={closeAdd} onAdded={reload} />}
      {reissuing && <ReissueDialog invite={reissuing} onClose={() => setReissuing(null)} onDone={reload} />}
      {changing && <RoleChangeDialog member={changing.member} role={changing.role} onClose={() => setChanging(null)} onDone={reload} />}
      {seatFor && (
        <SeatDialog
          seats={seatFor.seats}
          current={seatFor.current}
          title={t("把「{name}」改为{role}，并增加 1 个编辑者席位？", { name: seatFor.member.name, role: ROLE_LABEL[seatFor.role] })}
          lead={roleChangeCopy(seatFor.member, seatFor.role).description}
          doneMessage={t("已增加编辑者席位，并把「{name}」改为{role}", { name: seatFor.member.name, role: ROLE_LABEL[seatFor.role] })}
          retry={async () => {
            await patch(`/members/${encodeURIComponent(seatFor.member.id)}`, { role: seatFor.role });
            await reload();
          }}
          onClose={() => setSeatFor(null)}
        />
      )}
      {transferring && <TransferOwnerDialog member={transferring} workspaceName={data.workspace.name} onClose={() => setTransferring(null)} />}
      <RemoveMemberDialog open={!!removing} member={target} members={load.status === "ready" ? load.members : []} onClose={() => setRemoving(null)} onRemoved={reload} />
    </>
  );
}

/** 成员行的角色：自己是静态标签（自己的所有者身份用「转让」交出）；别人是下拉，选了新角色先确认 */
export function MemberRoleControl({ member, selfId, onPick }: { member: Member; selfId: string; onPick: (role: Member["role"]) => void }) {
  if (!canChangeRole(member, selfId))
    return (
      <StatusPill tone="neutral" icon={null}>
        {ROLE_LABEL[member.role]}
      </StatusPill>
    );
  return (
    <Select value={member.role} onValueChange={(v) => v !== member.role && onPick(v as Member["role"])}>
      <SelectTrigger size="sm" className="w-auto min-w-24" aria-label={t("{name} 的角色", { name: member.name })}>
        <SelectValue>{ROLE_LABEL[member.role]}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        {(["owner", "editor", "member", "viewer"] as const).map((r) => (
          <SelectItem key={r} value={r}>
            {ROLE_LABEL[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** 改角色前确认：说清对方会多 / 少什么权限（降级时 API Key 同步降级） */
function RoleChangeDialog({ member, role, onClose, onDone }: { member: Member; role: Member["role"]; onClose: () => void; onDone: () => Promise<void> }) {
  const copy = roleChangeCopy(member, role);
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={copy.title}
      description={copy.description}
      confirmLabel={copy.confirmLabel}
      tone={copy.tone}
      errorPrefix={t("修改角色失败：")}
      onConfirm={async () => {
        const apply = async () => {
          await patch(`/members/${encodeURIComponent(member.id)}`, { role });
          await onDone();
          toast.success(t("已把 {name} 改为{role}", { name: member.name, role: ROLE_LABEL[role] }));
        };
        try {
          await apply();
        } catch (e) {
          // 编辑者席位用完 / 套餐不够（计费 B7）：交给统一的升级处理（席位确认框确认后重试这次改角色）
          if (!promptUpgrade(e, { retry: apply })) throw e;
        }
      }}
    />
  );
}

/** 转让所有者身份：说明影响，输入工作空间名称确认；成功后自己变成编辑者，刷新权限并离开成员页 */
function TransferOwnerDialog({ member, workspaceName, onClose }: { member: Member; workspaceName: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={t("把所有者身份转让给「{name}」？", { name: member.name })}
      description={
        <span className="flex flex-col gap-2">
          <span>{t("对方会成为所有者；你会改为编辑者，不能再管理成员、模型连接、API Key 和工作空间设置。你名下的资产和 API Key 不变。")}</span>
          <label className="flex flex-col gap-1.5">
            <span className="text-caption font-medium text-ink-2">{t("输入工作空间名称「{name}」确认", { name: workspaceName })}</span>
            <Input value={typed} autoFocus aria-label={t("工作空间名称")} onChange={(e) => setTyped(e.target.value)} />
          </label>
        </span>
      }
      confirmLabel={t("转让")}
      confirmDisabled={!transferConfirmed(typed, workspaceName)}
      errorPrefix={t("转让失败：")}
      onConfirm={async () => {
        const apply = async () => {
          await post(`/members/${encodeURIComponent(member.id)}/transfer-owner`, { confirmName: typed });
          toast.success(t("已把所有者身份转让给 {name}", { name: member.name }));
          window.dispatchEvent(new Event(REFRESH_EVENT));
          go({ name: "settings", tab: "models" });
        };
        try {
          await apply();
        } catch (e) {
          // 转给成员 / 查看者要多一个编辑者席位（计费 B7）
          if (!promptUpgrade(e, { retry: apply })) throw e;
        }
      }}
    />
  );
}

/**
 * 邀请成员抽屉。`open` 由调用方传入（不是硬编码的常开）：关闭后调用方还会让这个组件继续渲染 180ms 播完退场
 * 动画，这期间 open 已经是 false——dirty、canSubmit 都要跟着立刻失效（与 ProviderDrawer.tsx 同一套写法）。
 * submit 用 ref 挡住重入。生成成功后抽屉切换成「复制邀请链接」。
 */
export function MemberDrawer({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => Promise<void> }) {
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const dirty = open && !link && JSON.stringify(draft) !== JSON.stringify(EMPTY_MEMBER);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateMember(draft);
  const errors = tried ? all : {};
  const canSubmit = open && !saving && !link;
  const submitting = useRef(false);
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const submit = async () => {
    if (submitting.current || !canSubmit) return;
    submitting.current = true;
    try {
      setTried(true);
      if (all.email) {
        document.getElementById("member-email")?.focus();
        return;
      }
      setSaving(true);
      const invite = async () => {
        const r = await post<{ inviteUrl: string }>("/members", { email: draft.email.trim(), role: draft.role });
        setLink(r.inviteUrl);
        await onAdded();
      };
      try {
        await invite();
      } catch (e) {
        // 编辑者席位用完 / 免费版成员满了（计费 B7）：交给统一的升级处理，加了席位后重试这次邀请
        if (promptUpgrade(e, { retry: invite })) return;
        toast.error(t("邀请失败：{message}", { message: (e as Error).message }));
      } finally {
        setSaving(false);
      }
    } finally {
      submitting.current = false;
    }
  };
  return (
    <>
      <Drawer
        open={open}
        onClose={guard.requestClose}
        busy={saving}
        eyebrow={t("成员")}
        title={link ? t("把邀请链接发给对方") : t("邀请工作空间成员")}
        description={link ? t("对方打开链接后自己设置密码（已有账号的用 {email} 登录）即可加入。链接 7 天有效、只能使用一次。", { email: draft.email.trim() }) : t("生成一个只能使用一次的邀请链接。Kumi 不会发送邮件，请自己把链接发给对方。")}
        footer={
          <>
            {link ? (
              <Button onClick={onClose}>{t("完成")}</Button>
            ) : (
              <>
                <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
                  {t("取消")}
                </Button>
                <Button type="submit" form="member-form" disabled={!canSubmit}>
                  {saving && <Spinner aria-hidden className="size-3.5" />}
                  {saving ? t("生成中…") : t("生成邀请链接")}
                </Button>
              </>
            )}
          </>
        }
      >
        {link ? (
          <div className="flex flex-col gap-2">
            <InviteLink link={link} />
          </div>
        ) : (
          <form
            id="member-form"
            noValidate
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canSubmit) return;
              void submit();
            }}
          >
            <FormRow id="member-email" label={t("邮箱")} error={errors.email}>
              {(a) => <Input {...a} type="email" value={draft.email} onChange={(e) => set("email", e.target.value)} />}
            </FormRow>
            <RoleCards value={draft.role} onChange={(v) => set("role", v)} />
          </form>
        )}
      </Drawer>
      {guard.dialog}
    </>
  );
}

/** 角色单选卡片：每个角色一行说明，不再截断在下拉框里（日文评审第 19 条） */
export const INVITE_ROLES: { value: "editor" | "member" | "viewer"; title: string; description: string }[] = [
  { value: "editor", title: t("编辑者"), description: t("新建本体与应用、接入数据、管理技能与记忆，可以创建和分享资产。") },
  { value: "member", title: t("role::成员"), description: t("问 Kumi、使用团队的应用、保存与分享自己的产出，不能新建或修改本体、技能、连接等配置。") },
  { value: "viewer", title: t("查看者"), description: t("只能查看分享给对方的内容，不能运行或修改。") },
];
export function RoleCards({ value, onChange }: { value: "editor" | "member" | "viewer"; onChange: (v: "editor" | "member" | "viewer") => void }) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1.5 p-0 text-ui font-medium text-ink">{t("角色")}</legend>
      <div role="radiogroup" aria-label={t("角色")} className="flex flex-col gap-2">
        {INVITE_ROLES.map((r) => {
          const on = value === r.value;
          return (
            <button
              key={r.value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onChange(r.value)}
              className={cn(
                "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus",
                on ? "border-ink bg-selected" : "border-border-soft bg-surface hover:bg-hover",
              )}
            >
              <span aria-hidden className={cn("mt-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border", on ? "border-ink" : "border-border-strong")}>
                {on && <span className="size-1.5 rounded-full bg-ink" />}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ui font-medium text-ink">{r.title}</span>
                <span className="text-caption text-ink-3">{r.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/** 生成好的邀请链接：只读输入框 + 复制按钮；说明不会发邮件 */
function InviteLink({ link }: { link: string }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t("邀请链接已复制"));
    } catch {
      toast.error(t("复制失败，请手动选中链接复制"));
    }
  };
  return (
    <>
      <Input readOnly aria-label={t("邀请链接")} value={link} onFocus={(e) => e.currentTarget.select()} />
      <Button variant="secondary" className="self-start" onClick={() => void copy()}>
        <Copy />
        {t("复制链接")}
      </Button>
    </>
  );
}

/** 重新生成邀请链接：先确认（旧链接会作废），生成后显示新链接 */
function ReissueDialog({ invite, onClose, onDone }: { invite: PendingInvite; onClose: () => void; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const reissue = async () => {
    setBusy(true);
    try {
      const r = await post<{ inviteUrl: string }>(`/members/invites/${encodeURIComponent(invite.id)}/reissue`);
      setLink(r.inviteUrl);
      await onDone();
    } catch (e) {
      toast.error(t("重新生成失败：{message}", { message: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{link ? t("把新的邀请链接发给对方") : t("重新生成邀请链接？")}</DialogTitle>
          <DialogDescription>
            {link
              ? t("新链接 7 天有效、只能使用一次。之前发出的链接已经作废。")
              : t("将为 {email} 生成新的邀请链接，之前发出的链接会立即作废。", { email: invite.email })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {link && (
            <div className="flex flex-col gap-2">
              <InviteLink link={link} />
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {link ? (
            <Button onClick={onClose}>{t("完成")}</Button>
          ) : (
            <>
              <Button variant="secondary" disabled={busy} onClick={onClose}>
                {t("取消")}
              </Button>
              <Button disabled={busy} onClick={() => void reissue()}>
                {busy && <Spinner aria-hidden className="size-3.5" />}
                {busy ? t("生成中…") : t("重新生成链接")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
