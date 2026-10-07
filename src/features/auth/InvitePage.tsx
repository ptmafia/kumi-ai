import { useCallback, useEffect, useState } from "react";
import { api, post } from "@/api";
import { BrandMark } from "@/app/Brand";
import { ROLE_LABEL } from "@/app/permissions";
import { Field } from "@/components/Field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { inviteStep, type InviteInfo } from "./invite";
import { t } from "@/lib/i18n";
import { LocaleSwitcher } from "./LocaleSwitcher";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; info: InviteInfo; me: { email: string } | null };

/**
 * 邀请页（#/invite/<token>，server/invites.ts）：新邮箱自己设姓名与密码建号并加入；已有账号用该邮箱登录后加入；
 * 登录着别的账号时先退出。成功后由调用方切到新空间（onDone 带上工作空间 id）。
 */
export function InvitePage({ token, onDone }: { token: string; onDone: (workspaceId: string) => void }) {
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      const [info, status] = await Promise.all([api<InviteInfo>(`/invites/${encodeURIComponent(token)}`), api<{ user: { email: string } | null }>("/auth/status")]);
      setLoad({ status: "ready", info, me: status.user });
    } catch (e) {
      setLoad({ status: "error", message: (e as Error).message });
    }
  }, [token]);
  useEffect(() => void reload(), [reload]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const accept = async (body: object = {}) => {
    const r = await post<{ workspaceId: string }>(`/invites/${encodeURIComponent(token)}/accept`, body);
    onDone(r.workspaceId);
  };

  return (
    <main className="relative flex min-h-dvh items-center justify-center bg-canvas p-6">
      <LocaleSwitcher className="absolute top-4 right-4" />
      <div className="flex w-[380px] flex-col">
        <div className="mb-5 flex items-center justify-center gap-2">
          <BrandMark className="size-7 text-ui" />
          <span className="font-brand text-heading font-semibold text-ink">Pi Studio</span>
        </div>
        {load.status === "loading" && (
          <div className="flex justify-center py-10">
            <Spinner label={t("正在读取邀请")} className="size-5" />
          </div>
        )}
        {load.status === "error" && (
          <div className="flex flex-col items-center gap-3 text-center">
            <h1 className="m-0 font-serif text-title-sm font-semibold text-ink">{t("邀请链接不可用")}</h1>
            <p className="m-0 text-ui text-ink-3">{load.message}</p>
            <Button variant="secondary" onClick={() => (window.location.hash = "#/")}>
              {t("前往 Pi Studio")}
            </Button>
          </div>
        )}
        {load.status === "ready" &&
          (() => {
            const { info, me } = load;
            const step = inviteStep(info, me);
            return (
              <>
                <h1 className="m-0 text-center font-serif text-title font-semibold text-ink">{t("加入「{name}」", { name: info.workspaceName })}</h1>
                <p className="mt-1 mb-5 text-center text-ui text-ink-3">
                  {info.inviterName
                    ? t("{inviter} 邀请 {email} 以{role}身份加入。", { inviter: info.inviterName, email: info.email, role: ROLE_LABEL[info.role].toLowerCase() })
                    : t("邀请 {email} 以{role}身份加入。", { email: info.email, role: ROLE_LABEL[info.role].toLowerCase() })}
                </p>
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (step === "create")
                      void run(async () => {
                        if (!name.trim()) throw new Error(t("请填写怎么称呼你"));
                        await accept({ name: name.trim(), password });
                      });
                    else if (step === "login")
                      void run(async () => {
                        await post("/auth/login", { email: info.email, password });
                        await accept();
                      });
                    else if (step === "accept") void run(() => accept());
                    else
                      void run(async () => {
                        await post("/auth/logout");
                        await reload();
                      });
                  }}
                >
                  {step === "create" && (
                    <>
                      <Field label={t("怎么称呼你")}>
                        <Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t("你的名字")} />
                      </Field>
                      <Field label={t("邮箱")}>
                        <Input type="email" value={info.email} readOnly />
                      </Field>
                      <Field label={t("设置密码")} help={t("至少 10 个字符。")}>
                        <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} maxLength={128} />
                      </Field>
                    </>
                  )}
                  {step === "login" && (
                    <>
                      <Field label={t("邮箱")}>
                        <Input type="email" autoComplete="username" value={info.email} readOnly />
                      </Field>
                      <Field label={t("密码")}>
                        <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required maxLength={128} />
                      </Field>
                    </>
                  )}
                  {step === "switch" && (
                    <Alert>
                      <AlertDescription>
                        {t("当前登录的是 {me}，这个邀请发给 {email}。请先退出，再用受邀邮箱继续。", { me: me?.email, email: info.email })}
                      </AlertDescription>
                    </Alert>
                  )}
                  {error && (
                    <Alert variant="destructive">
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  )}
                  <Button type="submit" size="lg" className="mt-1 w-full" disabled={busy}>
                    {busy && <Spinner label={t("处理中…")} className="size-3.5" />}
                    {step === "create" ? t("创建账户并加入") : step === "login" ? t("登录并加入") : step === "accept" ? t("加入工作空间") : t("退出当前账号")}
                  </Button>
                </form>
              </>
            );
          })()}
      </div>
    </main>
  );
}
