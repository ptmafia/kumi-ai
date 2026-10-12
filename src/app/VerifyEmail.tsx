import { useEffect } from "react";
import { post } from "@/api";
import { t } from "@/lib/i18n";
import { replaceRoute } from "./useRoute";
import { BootScreen } from "./StatusScreens";

/**
 * 邮箱验证邮件里的链接 #/verify-email/<令牌>（server/email-verify.ts）。不是一个页面：提交令牌后就地换回首页（不留历史），
 * 结果（「邮箱已验证」或失败原因）交给 App 在外壳 / 登录页出来后用 toast 提示。不需要登录——令牌本身就是凭据。
 */
let flash: { ok: boolean; text: string } | null = null;
/** 取走待提示的验证结果（只取一次） */
export function takeVerifyEmailFlash(): { ok: boolean; text: string } | null {
  const f = flash;
  flash = null;
  return f;
}
// StrictMode 下 effect 会跑两次：同一个令牌只提交一次（令牌是一次性的，第二次会报「已经用过」）
const submitted = new Set<string>();

export function VerifyEmailLanding({ token }: { token: string }) {
  useEffect(() => {
    if (submitted.has(token)) return;
    submitted.add(token);
    post("/auth/verify-email", { token })
      .then(() => (flash = { ok: true, text: t("邮箱已验证") }))
      .catch((e) => (flash = { ok: false, text: (e as Error).message }))
      .finally(() => replaceRoute({ name: "home" }));
  }, [token]);
  return <BootScreen />;
}
