import { useEffect, useRef, useState } from "react";
import { api, post } from "@/api";
import { KumiLogo } from "@/components/brand/KumiLogo";
import { Field } from "@/components/Field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { LocaleSwitcher } from "./LocaleSwitcher";

/** 登录 / 初始化失败时表单内的提示（基线 §7 的原文）：服务端给的原因加一句下一步。 */
export const authErrorText = (setup: boolean, reason: string) =>
  setup ? t("创建账号失败：{reason}，请检查填写内容后重试。", { reason }) : t("登录失败：{reason}，请确认邮箱与密码后重试。", { reason });

/**
 * 发送前整理表单：邮箱去掉首尾空格；初始化时姓名也去掉首尾空格（服务端 accountSchema 的 name 不 trim，
 * 全是空格也能建号，预检 M12），去掉后为空就返回表单内的错误、不发请求；密码原样，不 trim。登录不发姓名。
 */
export function authRequest(
  setup: boolean,
  f: { name: string; email: string; password: string; setupToken?: string },
): { body: { name?: string; email: string; password: string; setupToken?: string } } | { error: string } {
  const email = f.email.trim();
  if (!setup) return { body: { email, password: f.password } };
  const name = f.name.trim();
  if (!name) return { error: t("请填写怎么称呼你，不能只有空格。") };
  const setupToken = f.setupToken?.trim();
  return { body: { name, email, password: f.password, ...(setupToken ? { setupToken } : {}) } };
}

/**
 * 登录与初始化（spec §13）：画布底色上的居中单卡片，去掉左侧深色营销区。
 * 字段与服务端限制同基线 §7：初始化要姓名 1–60、邮箱、密码 10–128；登录要邮箱和密码。错误显示在表单内，不用 toast。
 * 成功后由调用方先 setWorkspace("") 再 init()（App.tsx）。
 * 提交前的整理见 authRequest。
 */
export function AuthPage({ setup, onDone, context }: { setup: boolean; onDone: () => void; /** 从外部 AI 客户端的授权页 / 确认页过来（设计 2026-10-25-m C4）：写清登录是为了什么、怎么获得账号 */ context?: "oauth" | "confirm" }) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center bg-canvas p-6">
      <LocaleSwitcher className="absolute top-4 right-4" />
      <div className="flex w-[360px] flex-col">
        <div className="mb-5 flex justify-center">
          <KumiLogo height={28} />
        </div>
        <h1 className="m-0 text-center font-serif text-title font-semibold text-ink">{setup ? t("创建你的账号") : t("欢迎回来")}</h1>
        <p className="mt-1 mb-5 text-center text-ui text-ink-3">{setup ? t("这个账号将成为第一个工作空间的所有者。") : context === "oauth" ? t("登录 Kumi，继续连接外部 AI 客户端。") : context === "confirm" ? t("登录 Kumi，确认外部 AI 客户端提交的操作。") : t("登录后继续构建和运行你的 Agent。")}</p>
        <AuthForm setup={setup} onDone={onDone} />
        {/* 从外部 AI 客户端来的新用户：Kumi 的账号由工作空间所有者邀请（没有公开注册） */}
        {context && !setup && <p className="mt-4 mb-0 text-center text-caption text-ink-3">{t("还没有 Kumi 账号？请让你们工作空间的所有者邀请你，接受邀请后再回来连接。")}</p>}
      </div>
    </main>
  );
}

/** 登录 / 初始化表单：登录页与"登录已过期"的重新登录对话框（app/ReauthDialog.tsx）共用。 */
export function AuthForm({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  // 生产环境首次初始化要填运维设置的 SETUP_TOKEN（server/api.ts checkSetupToken）
  const [setupToken, setSetupToken] = useState("");
  const [tokenRequired, setTokenRequired] = useState(false);
  useEffect(() => {
    if (!setup) return;
    void api<{ setupTokenRequired?: boolean }>("/auth/status")
      .then((s) => setTokenRequired(!!s.setupTokenRequired))
      .catch(() => undefined);
  }, [setup]);
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        const req = authRequest(setup, { name, email, password, setupToken });
        if ("error" in req) {
          setError(req.error);
          nameRef.current?.focus();
          return;
        }
        setBusy(true);
        setError("");
        try {
          await post(`/auth/${setup ? "setup" : "login"}`, req.body);
          onDone();
        } catch (err) {
          setError(authErrorText(setup, (err as Error).message));
        } finally {
          setBusy(false);
        }
      }}
    >
      {setup && (
        <Field label={t("怎么称呼你")}>
          <Input ref={nameRef} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder={t("你的名字")} />
        </Field>
      )}
      <Field label={t("邮箱")}>
        <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} placeholder="you@company.com" />
      </Field>
      <Field label={t("密码")} help={setup ? t("至少 10 个字符。") : undefined}>
        <Input
          type="password"
          autoComplete={setup ? "new-password" : "current-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={setup ? 10 : 1}
          maxLength={128}
          placeholder={setup ? t("设置登录密码") : t("输入密码")}
        />
      </Field>
      {setup && tokenRequired && (
        <Field label={t("初始化口令")} help={t("部署时设置的 SETUP_TOKEN，请向平台管理员索取。")}>
          <Input type="password" autoComplete="off" value={setupToken} onChange={(e) => setSetupToken(e.target.value)} required maxLength={200} />
        </Field>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button type="submit" size="lg" className="mt-1 w-full" disabled={busy}>
        {busy && <Spinner label={setup ? t("正在创建") : t("正在登录")} className="size-3.5" />}
        {setup ? t("创建账号并进入") : t("登录")}
      </Button>
    </form>
  );
}
