import { useRef, useState } from "react";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import { copyText } from "@/components/CopyButton";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";

/**
 * 新建 API Key 后的明文弹窗（spec §12.3）：明文只显示这一次。
 * - 按 ✕、Esc、点遮罩，以及浏览器后退、刷新，都先确认"关闭后无法再次查看这个 Key"（后两者是裁定 M3-10）；「我已保存」直接关；
 * - 没有 navigator.clipboard（非安全上下文）或浏览器拒绝时，自动选中文本并提示按 Cmd/Ctrl+C。
 *
 * 关闭后（无论走哪条路径）父组件都会把 secret 置空、这个组件随之整个卸载——明文不留在内存里，
 * 不套 ProvidersPage.tsx 那种"延迟卸载播完退场动画"的写法：那套写法要把上一次的值留到动画播完，
 * 对这里的明文来说是不必要的额外驻留时间。
 */
export function KeyRevealDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [manual, setManual] = useState(false);
  const guard = useDiscardGuard({
    active: true,
    onDiscard: onClose,
    title: t("关闭后无法再次查看这个 Key"),
    description: t("这个 Key 只显示这一次。确认已经存进密钥管理器后再关闭。"),
    confirmLabel: t("仍要关闭"),
  });
  const copy = async () => {
    if (await copyText(secret)) {
      setManual(false); // 之前失败时留下的"请手动复制"说明，复制成功后不再显示
      toast.success(t("已复制到剪贴板"));
      return;
    }
    box.current?.focus();
    box.current?.select();
    setManual(true);
  };
  return (
    <>
      <Dialog open onOpenChange={(v) => !v && guard.requestClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("保存好这个 API Key")}</DialogTitle>
            <DialogDescription>{t("这个 Key 只显示这一次，关闭后无法再次查看，请立刻存进你的密钥管理器。")}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <textarea
              ref={box}
              readOnly
              rows={2}
              aria-label={t("新的 API Key")}
              value={secret}
              onFocus={(e) => e.currentTarget.select()}
              className="w-full resize-none rounded-md border border-border-strong bg-surface-2 px-2.5 py-2 font-mono text-caption break-all text-ink outline-none focus-visible:shadow-focus"
            />
            {manual && (
              <p role="status" className="m-0 text-caption text-warn-fg">
                {t("浏览器没有开放剪贴板：已经选中 Key，请按 Cmd/Ctrl+C 复制。")}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={() => void copy()}>
              <Copy />
              {t("复制")}
            </Button>
            <Button onClick={onClose}>{t("我已保存")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}
