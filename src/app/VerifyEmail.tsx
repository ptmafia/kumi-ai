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
// 同一个令牌在途时只提交一次（StrictMode 下 effect 跑两次；令牌是一次性的，第二次会报「已经用过」）。
// 提交完就从表里拿掉：同一个标签页里再点一次同一链接会重新提交，如实提示「已经用过」，不会停在加载页
const inflight = new Map<string, Promise<void>>();

export function VerifyEmailLanding({ token }: { token: string }) {
  useEffect(() => {
    let p = inflight.get(token);
    if (!p) {
      p = post("/auth/verify-email", { token })
        .then(() => void (flash = { ok: true, text: t("邮箱已验证") }))
        .catch((e) => void (flash = { ok: false, text: (e as Error).message }))
        .finally(() => inflight.delete(token));
      inflight.set(token, p);
    }
    void p.then(() => replaceRoute({ name: "home" }));
  }, [token]);
  return <BootScreen />;
}
