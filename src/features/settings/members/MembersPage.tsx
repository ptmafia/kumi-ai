import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, Trash2, Users } from "lucide-react";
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
import { EMPTY_MEMBER, canRemoveMember, validateMember, type Member } from "./members";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; members: Member[] };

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
    return api<Member[]>("/members")
      .then((members) => setLoad({ status: "ready", members }))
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
      添加成员
    </Button>
  );

  return (
    <>
      <SettingsHeader title="成员" description="已有账户会直接加入；新账户使用你设置的初始密码。不会发送邮件。" action={add} />
      {load.status === "loading" && (
        <div className="mx-8 flex flex-col gap-2" aria-label="正在加载成员">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
      {load.status === "error" && <LoadError what="成员列表" message={load.message} onRetry={() => void reload()} />}
      {load.status === "ready" && (
        <>
          <ul aria-label="成员" className="mx-8 mt-0 mb-4 list-none overflow-hidden rounded-lg border border-border-soft bg-surface p-0">
            {load.members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 border-b border-divider px-4 py-3 last:border-0">
                <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-selected text-ui font-medium text-ink-2">
                  {m.name.slice(0, 1)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="m-0 truncate text-ui font-semibold text-ink">
                    {m.name}
                    {m.id === data.user.id && <span className="font-normal text-ink-3">（你）</span>}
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
                    aria-label={`移除 ${m.name}`}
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
          {load.members.length <= 1 && (
            <EmptyState compact className="flex-none" icon={Users} title="还没有其他成员" description="添加成员后，他们可以用自己的账号登录这个工作空间。" action={add} />
          )}
        </>
      )}
      {mounted && <MemberDrawer open={adding} onClose={closeAdd} onAdded={reload} />}
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`移除成员『${target?.name ?? ""}』？`}
        description="移除后该账户立刻失去当前工作空间的访问权；需要恢复时可以用同一邮箱重新添加。"
        confirmLabel="确认移除"
        errorPrefix="移除成员失败："
        successMessage="已移除成员"
        onConfirm={async () => {
          await del(`/members/${removing!.id}`);
          await reload();
        }}
      />
    </>
  );
}

/**
 * 添加成员抽屉。`open` 由调用方传入（不是硬编码的常开）：关闭后调用方还会让这个组件继续渲染 180ms 播完退场
 * 动画，这期间 open 已经是 false——dirty、canSubmit 都要跟着立刻失效（与 ProviderDrawer.tsx 同一套写法）。
 * submit 用 ref 挡住重入：连按两次 Enter、按 Enter 又点「添加成员」，不该发出两次请求。
 */
function MemberDrawer({ open, onClose, onAdded }: { open: boolean; onClose: () => void; onAdded: () => Promise<void> }) {
  const [draft, setDraft] = useState(EMPTY_MEMBER);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = open && JSON.stringify(draft) !== JSON.stringify(EMPTY_MEMBER);
  const guard = useDiscardGuard({ active: dirty, onDiscard: onClose });
  const all = validateMember(draft);
  const errors = tried ? all : {};
  const canSubmit = open && !saving;
  const submitting = useRef(false);
  const set = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const submit = async () => {
    if (submitting.current || !canSubmit) return;
    submitting.current = true;
    try {
      setTried(true);
      const first = (["name", "email", "password"] as const).find((k) => all[k]);
      if (first) {
        document.getElementById(`member-${first}`)?.focus();
        return;
      }
      setSaving(true);
      try {
        await post("/members", { ...draft, name: draft.name.trim(), email: draft.email.trim() });
        await onAdded();
        toast.success("成员已添加");
        onClose();
      } catch (e) {
        toast.error(`添加成员失败：${(e as Error).message}`);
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
        eyebrow="成员"
        title="添加工作空间成员"
        description="已有账户会直接加入；新账户使用你设置的初始密码。不会发送邮件。"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={guard.requestClose}>
              取消
            </Button>
            <Button type="submit" form="member-form" disabled={!canSubmit}>
              {saving && <Spinner label="添加中" className="size-3.5" />}
              添加成员
            </Button>
          </div>
        }
      >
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
          <FormRow id="member-name" label="姓名" error={errors.name}>
            {(a) => <Input {...a} value={draft.name} onChange={(e) => set("name", e.target.value)} />}
          </FormRow>
          <FormRow id="member-email" label="邮箱" error={errors.email}>
            {(a) => <Input {...a} type="email" value={draft.email} onChange={(e) => set("email", e.target.value)} />}
          </FormRow>
          <FormRow id="member-password" label="初始密码" help="至少 10 个字符。如果邮箱已存在，不会修改其原密码。" error={errors.password}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={draft.password} onChange={(e) => set("password", e.target.value)} />}
          </FormRow>
          <FormRow id="member-role" label="角色">
            {(a) => (
              <Pick
                {...a}
                label="角色"
                value={draft.role}
                onChange={(v) => set("role", v as "editor" | "viewer")}
                options={[
                  { value: "editor", label: "编辑者：构建 Agent、运行会话、管理技能与记忆" },
                  { value: "viewer", label: "查看者：只能查看当前工作空间内容" },
                ]}
              />
            )}
          </FormRow>
        </form>
      </Drawer>
      {guard.dialog}
    </>
  );
}
