import { useRef, useState } from "react";
import { toast } from "sonner";
import { patch, post } from "@/api";
import type { Bootstrap } from "../../shared/types";
import { CopyButton } from "@/components/CopyButton";
import { FormActions } from "@/components/FormActions";
import { FormRow } from "@/components/FormRow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

/** 让外壳重新拉一次 bootstrap（改了名字之后侧栏、成员列表要跟着变）。useBootstrap 监听这个事件 */
export const REFRESH_EVENT = "kumi:refresh-bootstrap";

export const MIN_PASSWORD = 10;
export type PasswordDraft = { current: string; next: string; confirm: string };
/** 改密码表单的校验（与注册同一长度要求，服务端 accountSchema） */
export function validatePassword(d: PasswordDraft): Partial<Record<keyof PasswordDraft, string>> {
  const e: Partial<Record<keyof PasswordDraft, string>> = {};
  if (!d.current) e.current = t("请输入当前密码");
  if (d.next.length < MIN_PASSWORD) e.next = t("新密码至少 {n} 个字符", { n: MIN_PASSWORD });
  else if (d.next.length > 128) e.next = t("新密码最多 128 个字符");
  else if (d.next === d.current) e.next = t("新密码不能与当前密码相同");
  if (!e.next && d.confirm !== d.next) e.confirm = t("两次输入的新密码不一致");
  return e;
}

type PlatformAdmin = Bootstrap["platformAdmin"];

/**
 * 账号设置（日文评审第 20 条）：改显示名、改邮箱、改密码，显示邮箱与用户 ID（可复制）。从个人菜单打开。
 * 改密码成功后，这个账号在其他设备上的登录全部失效，当前这个保留（server/auth.ts changePassword）。SSO / 两步验证不在这里。
 * 邮箱验证（server/email-verify.ts）：没验证时邮箱旁显示「未验证 · 重新发送」；改邮箱后变回未验证。不阻止使用、不加页面。
 * 平台管理员：写清身份来源（用户 ID / 邮箱）；邮箱在名单里但没验证时提示「验证邮箱后成为平台管理员」。
 */
export function AccountDialog({ user, platformAdmin, open, onClose }: { user: Bootstrap["user"]; platformAdmin?: PlatformAdmin; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("账号设置")}</DialogTitle>
          <DialogDescription>{t("修改显示名、邮箱与登录密码。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {open && <AccountBody user={user} platformAdmin={platformAdmin} />}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/** 对话框正文（导出给渲染测试） */
export function AccountBody({ user, platformAdmin }: { user: Bootstrap["user"]; platformAdmin?: PlatformAdmin }) {
  const [name, setName] = useState(user.name);
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const saveName = async () => {
    const v = name.trim();
    if (!v || v.length > 60) {
      setNameError(t("名字需要 1–60 个字"));
      return;
    }
    setNameError(null);
    setSavingName(true);
    try {
      const r = await patch<{ name: string }>("/auth/profile", { name: v });
      setName(r.name);
      window.dispatchEvent(new Event(REFRESH_EVENT));
      toast.success(t("显示名已更新"));
    } catch (e) {
      toast.error(t("保存失败：{message}", { message: (e as Error).message }));
    } finally {
      setSavingName(false);
    }
  };

  const empty: PasswordDraft = { current: "", next: "", confirm: "" };
  const [pw, setPw] = useState(empty);
  const [tried, setTried] = useState(false);
  const [savingPw, setSavingPw] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const submitting = useRef(false);
  const all = validatePassword(pw);
  const errors = tried ? all : {};
  const changePassword = async () => {
    if (submitting.current) return;
    setTried(true);
    setPwError(null);
    const first = (["current", "next", "confirm"] as const).find((k) => all[k]);
    if (first) {
      document.getElementById(`account-${first}`)?.focus();
      return;
    }
    submitting.current = true;
    setSavingPw(true);
    try {
      const r = await post<{ signedOutSessions: number }>("/auth/password", { current: pw.current, next: pw.next });
      setPw(empty);
      setTried(false);
      toast.success(r.signedOutSessions > 0 ? t("密码已修改，其他设备上的登录已退出") : t("密码已修改"));
    } catch (e) {
      // 当前密码不对等：留在表单里显示，不清空输入
      setPwError((e as Error).message);
    } finally {
      setSavingPw(false);
      submitting.current = false;
    }
  };

  const [editingEmail, setEditingEmail] = useState(false);
  const changed = name.trim() !== user.name;
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-3">
        <dl className="m-0 grid grid-cols-[100px_1fr] items-center gap-x-3 gap-y-2 text-ui">
          <dt className="text-ink-3">{t("邮箱")}</dt>
          <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="min-w-0 truncate text-ink">{user.email}</span>
            <EmailStatus verified={user.emailVerified === true} />
            {!editingEmail && (
              <Button type="button" variant="link" className="text-caption" onClick={() => setEditingEmail(true)}>
                {t("修改")}
              </Button>
            )}
          </dd>
          <dt className="text-ink-3" title={t("联系平台管理员排查问题时提供")}>
            {t("用户 ID")}
          </dt>
          <dd className="m-0 flex min-w-0 items-center gap-1">
            <span className="min-w-0 truncate font-mono text-caption text-ink-2">{user.id}</span>
            <CopyButton text={user.id} />
          </dd>
          {platformAdmin && (
            <>
              <dt className="text-ink-3">{t("平台管理员")}</dt>
              <dd className="m-0 min-w-0 text-ui text-ink-2">
                {platformAdmin.via === "userId"
                  ? t("是 · 按用户 ID 指定")
                  : platformAdmin.via === "email"
                    ? t("是 · 按邮箱指定")
                    : t("验证邮箱后成为平台管理员")}
              </dd>
            </>
          )}
        </dl>
        {editingEmail && <ChangeEmailForm current={user.email} onDone={() => setEditingEmail(false)} />}
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed && name.trim() && !savingName) void saveName();
          }}
        >
          <FormRow id="account-name" label={t("显示名")} help={t("工作空间成员看到的名字。")} error={nameError ?? undefined}>
            {(a) => <Input {...a} autoFocus value={name} maxLength={60} autoComplete="name" onChange={(e) => setName(e.target.value)} />}
          </FormRow>
          {/* 分块表单：这一块的按钮右对齐放在块末尾（docs/ui-patterns.md「按钮位置」第 4 条）；两块都用次要样式，对话框里没有唯一的主操作 */}
          <FormActions>
            <Button type="submit" variant="secondary" disabled={!changed || !name.trim() || savingName}>
              {savingName && <Spinner aria-hidden className="size-3.5" />}
              {savingName ? t("保存中…") : t("保存")}
            </Button>
          </FormActions>
        </form>
      </section>
      <section className="flex flex-col gap-3 border-t border-divider pt-4">
        <h3 className="m-0 text-ui font-semibold text-ink">{t("修改密码")}</h3>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void changePassword();
          }}
        >
          {/* 帮密码管理器认出是哪个账号 */}
          <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />
          <FormRow id="account-current" label={t("当前密码")} error={errors.current}>
            {(a) => <Input {...a} type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />}
          </FormRow>
          <FormRow id="account-next" label={t("新密码")} help={t("至少 {n} 个字符。修改后，其他设备上的登录会退出。", { n: MIN_PASSWORD })} error={errors.next}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />}
          </FormRow>
          <FormRow id="account-confirm" label={t("再次输入新密码")} error={errors.confirm}>
            {(a) => <Input {...a} type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />}
          </FormRow>
          {pwError && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {pwError}
            </p>
          )}
          <FormActions>
            <Button type="submit" variant="secondary" disabled={savingPw || !pw.current || !pw.next || !pw.confirm}>
              {savingPw && <Spinner aria-hidden className="size-3.5" />}
              {savingPw ? t("保存中…") : t("修改密码")}
            </Button>
          </FormActions>
        </form>
      </section>
    </div>
  );
}

/** 邮箱旁的验证状态：已验证；未验证 · 重新发送（服务端限频 1 分钟 1 次、24 小时 5 次，超了显示原因） */
function EmailStatus({ verified }: { verified: boolean }) {
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  if (verified) return <span className="text-caption text-ink-3">{t("已验证")}</span>;
  const resend = async () => {
    setSending(true);
    try {
      const r = await post<{ email: string; emailed: boolean }>("/auth/verify-email/resend", {});
      setSent(true);
      toast.success(r.emailed ? t("验证邮件已发送到 {email}", { email: r.email }) : t("这个部署没有配置发信，验证链接写在服务端日志里"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  return (
    <span className="flex items-center gap-1 text-caption">
      <span className="text-warn-fg">{t("未验证")}</span>
      <span aria-hidden className="text-ink-3">
        ·
      </span>
      {sent ? (
        <span className="text-ink-3">{t("已发送")}</span>
      ) : (
        <Button type="button" variant="link" className="text-caption" disabled={sending} onClick={() => void resend()}>
          {sending ? t("发送中…") : t("重新发送")}
        </Button>
      )}
    </span>
  );
}

/** 改邮箱：新邮箱 + 当前密码。改后变回未验证，验证邮件发到新邮箱（server/email-verify.ts changeEmail） */
function ChangeEmailForm({ current, onDone }: { current: string; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = email.trim().toLowerCase();
  const submit = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return setError(t("请输入有效的邮箱"));
    if (v === current.toLowerCase()) return setError(t("新邮箱和当前邮箱相同"));
    setError(null);
    setSaving(true);
    try {
      const r = await post<{ email: string; emailed: boolean }>("/auth/email", { email: v, password });
      window.dispatchEvent(new Event(REFRESH_EVENT));
      toast.success(r.emailed ? t("邮箱已改为 {email}，请查收验证邮件", { email: r.email }) : t("邮箱已改为 {email}。这个部署没有配置发信，验证链接写在服务端日志里", { email: r.email }));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      noValidate
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving) void submit();
      }}
    >
      <FormRow id="account-new-email" label={t("新邮箱")} help={t("改后需要验证新邮箱，验证前照常使用。")} error={error ?? undefined}>
        {(a) => <Input {...a} type="email" autoFocus autoComplete="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />}
      </FormRow>
      <FormRow id="account-email-password" label={t("当前密码")}>
        {(a) => <Input {...a} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </FormRow>
      <FormActions>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("取消")}
        </Button>
        <Button type="submit" variant="secondary" disabled={saving || !email.trim() || !password}>
          {saving && <Spinner aria-hidden className="size-3.5" />}
          {saving ? t("保存中…") : t("修改邮箱")}
        </Button>
      </FormActions>
    </form>
  );
}
