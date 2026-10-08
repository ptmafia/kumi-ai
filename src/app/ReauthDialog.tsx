import { AuthForm } from "@/features/auth/AuthPage";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";

export const REAUTH_TEXT = {
  title: t("登录已过期"),
  description: t("重新登录后继续。当前页面和还没发送的内容都会保留。"),
} as const;

/**
 * 登录过期时的重新登录（F2）：叠在当前页面上，不卸载页面——输入框草稿、展开的面板都还在。
 * 任何接口返回 401 时由请求层发出 unauthorized 事件，App 打开它；登录成功后 App 刷新 bootstrap 并通知页面重试。
 * 可以先关掉它继续看页面，下一次 401 会再打开。
 */
export function ReauthDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="w-[min(400px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>{REAUTH_TEXT.title}</DialogTitle>
          <DialogDescription>{REAUTH_TEXT.description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <AuthForm setup={false} onDone={onDone} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
