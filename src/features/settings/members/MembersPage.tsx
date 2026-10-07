import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Plus, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { api, del, post } from "@/api";
import type { Bootstrap } from "../../../../shared/types";
import { ROLE_LABEL } from "@/app/permissions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { EmptyState } from "@/components/EmptyState";
import { Pick } from "@/components/Field";
import { FormRow } from "@/components/FormRow";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { LoadError, SettingsHeader } from "../SettingsHeader";
import { EMPTY_MEMBER, canRemoveMember, validateMember, type Member, type PendingInvite } from "./members";
import { formatDay } from "@/lib/format";
import { t } from "@/lib/i18n";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; members: Member[]; invites: PendingInvite[] };

/** Sheet 的退场动画时长（src/components/ui/sheet.tsx 的 duration-180），与 ProvidersPage.tsx 一致（F5）。 */
const DRAWER_EXIT_MS = 180;

/**
 * 设置 · 成员（spec §12.5）：列表、添加、移除，补上加载状态和空状态。只有所有者进得来。
 *
 * 抽屉关闭动画（与 ProvidersPage.tsx 同一套写法，F5）：open={adding} 先触发 Sheet 的退场动画，
 * mounted 延迟 180ms 才变 false，动画播完再真正卸载，`gone("drawer")` 等的就是这次真正的 detach。
 */
export function MembersPage({ data }: { data: Bootstrap }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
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

  const [removing, setRemoving] = useState<Member | null>(null);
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
      <SettingsHeader title={t("成员")} description={t("用邀请链接添加成员：对方打开链接后自己设置密码（已有账号的用该邮箱登录）即可加入。链接 7 天有效，只能使用一次。")} action={add} />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label={t("正在加载成员")}>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {load.status === "error" && <LoadError what={t("成员列表")} message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && (
        <>
          <ul aria-label={t("成员")} className="mx-8 mt-0 mb-4 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
            {load.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-ui font-medium text-ink-2">
                  {m.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 truncate text-ui font-semibold text-ink">
                    {m.name}
                    {m.id === data.user.id && <span className="font-normal text-ink-3">{t("（你）")}</span>}
                  </p>
                  <p className="m-0 truncate text-caption text-ink-3">{m.email}</p>
                </div>
                <StatusPill tone="neutral" icon={null}>
                  {ROLE_LABEL[m.role]}
                </StatusPill>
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
          {load.invites.length > 0 && (
            <section className="mx-8 mb-4">
              <h2 className="m-0 mb-2 text-ui font-semibold text-ink-2">{t("待接受的邀请")}</h2>
              <ul aria-label={t("待接受的邀请")} className="m-0 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
                {load.invites.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-ui text-ink">{i.email}</p>
                      <p className="m-0 truncate text-caption text-ink-3">{t("{date} 前有效", { date: formatDay(i.expiresAt) })}</p>
                    </div>
                    <StatusPill tone="neutral" icon={null}>
                      {ROLE_LABEL[i.role]}
                    </StatusPill>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={async () => {
                        try {
                          await del(`/members/invites/${i.id}`);
                          await reload();
                          toast.success(t("已撤销邀请"));
                        } catch (e) {
                          toast.error(t("撤销失败：{message}", { message: (e as Error).message }));
                        }
                      }}
                    >
                      {t("撤销")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {load.members.length <= 1 && (
            <EmptyState compact className="flex-none" icon={Users} title={t("还没有其他成员")} description={t("邀请成员后，他们可以用自己的账号登录这个工作空间。")} action={add} />
          )}
        </>
      )}
      {mounted && <MemberDrawer open={adding} onClose={closeAdd} onAdded={reload} />}
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={t("移除成员『{name}』？", { name: target?.name ?? "" })}
        description={t("移除后该账户立刻失去当前工作空间的访问权；需要恢复时可以重新邀请同一邮箱。")}
        confirmLabel={t("确认移除")}
        errorPrefix={t("移除成员失败：")}
        successMessage={t("已移除成员")}
        onConfirm={async () => {
          await del(`/members/${removing!.id}`);
          await reload();
        }}
      />
    </>
  );
}

/**
 * 邀请成员抽屉。`open` 由调用方传入（不是硬编码的常开）：关闭后调用方还会让这个组件继续渲染 180ms 播完退场
 * 动画，这期间 open 已经是 false——dirty、canSubmit 都要跟着立刻失效（与 ProviderDrawer.tsx 同一套写法）。
 * submit 用 ref 挡住重入。生成成功后抽屉切换成「复制邀请链接」。
 */
function MemberDrawer({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => Promise<void> }) {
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
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!);
      toast.success(t("邀请链接已复制"));
    } catch {
      toast.error(t("复制失败，请手动选中链接复制"));
    }
  };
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
      try {
        const r = await post<{ inviteUrl: string }>("/members", { email: draft.email.trim(), role: draft.role });
        setLink(r.inviteUrl);
        await onAdded();
      } catch (e) {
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
        description={link ? t("对方打开链接后自己设置密码（已有账号的用 {email} 登录）即可加入。链接 7 天有效、只能使用一次，不会发送邮件。", { email: draft.email.trim() }) : t("生成一个只能使用一次的邀请链接，由你发给对方。")}
        footer={
          <div className="flex w-full justify-end gap-2">
            {link ? (
              <Button onClick={onClose}>{t("完成")}</Button>
            ) : (
              <>
                <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
                  {t("取消")}
                </Button>
                <Button type="submit" form="member-form" disabled={!canSubmit}>
                  {saving && <Spinner label={t("生成中")} className="size-3.5" />}
                  {t("生成邀请链接")}
                </Button>
              </>
            )}
          </div>
        }
      >
        {link ? (
          <div className="flex flex-col gap-2">
            <Input readOnly aria-label={t("邀请链接")} value={link} onFocus={(e) => e.currentTarget.select()} />
            <Button variant="secondary" className="self-start" onClick={() => void copy()}>
              <Copy />
              {t("复制链接")}
            </Button>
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
            <FormRow id="member-role" label={t("角色")}>
              {(a) => (
                <Pick
                  {...a}
                  label={t("角色")}
                  value={draft.role}
                  onChange={(v) => set("role", v as "editor" | "viewer")}
                  options={[
                    { value: "editor", label: t("编辑者：构建 Agent、运行会话、管理技能与记忆") },
                    { value: "viewer", label: t("查看者：只能查看当前工作空间内容") },
                  ]}
                />
              )}
            </FormRow>
          </form>
        )}
      </Drawer>
      {guard.dialog}
    </>
  );
}
