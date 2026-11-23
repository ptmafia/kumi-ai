import { useState } from "react";
import { useDialogGuard } from "@/components/useDialogGuard";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { isImeComposing } from "@/lib/ime";
import { t } from "@/lib/i18n";

/**
 * 输入一个名字的对话框：资产库的新建目录、重命名，资产详情页的重命名，把交互卡片存进资产库时起名。
 * 提交成功后关闭；失败时提示（整句翻译）并留在对话框里。
 */
export function NameDialog({
  title,
  initial,
  confirm,
  failure,
  onClose,
  onSubmit,
  allowUnchanged = false,
}: {
  title: string;
  initial: string;
  confirm: string;
  /** 失败提示（整句翻译，不拼接标题） */
  failure: (error: string) => string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
  /** 名字没改也能提交（起名：默认值本身就可以用）；重命名时没改不提交 */
  allowUnchanged?: boolean;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const unchanged = !allowUnchanged && name.trim() === initial;
  const submit = async () => {
    if (!name.trim() || unchanged || busy) return;
    setBusy(true);
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (e) {
      toast.error(failure((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const guard = useDialogGuard({ busy, dirty: false, onClose });
  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{t("输入名称")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <Input
              autoFocus
              aria-label={t("名称")}
              placeholder={t("名称")}
              value={name}
              maxLength={200}
              onChange={(e) => setName(e.target.value)}
              // 输入法变换中按 Enter 是确定候选，不能提交表单
              onKeyDown={(e) => e.key === "Enter" && isImeComposing(e) && e.preventDefault()}
            />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
              {t("取消")}
            </Button>
            <Button type="submit" disabled={!name.trim() || busy || unchanged}>
              {busy ? t("保存中…") : confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
