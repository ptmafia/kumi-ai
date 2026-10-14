import { useState } from "react";
import { useDialogGuard } from "@/components/useDialogGuard";
import { toast } from "sonner";
import { post } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { AppDetail } from "../../../shared/types";
import { t } from "@/lib/i18n";

/** 存为团队模板（§5）：名字 + 说明；源码来自当前版本 */
export function SaveTemplateDialog({ detail, onClose }: { detail: AppDetail; onClose: () => void }) {
  const [name, setName] = useState(t("{name} 模板", { name: detail.name }));
  const [prompt, setPrompt] = useState(detail.description);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await post(`/apps/${encodeURIComponent(detail.ref)}/template`, { name: name.trim(), prompt: prompt.trim() });
      toast.success(t("已存为团队模板"), { description: t("成员在「创建应用 → 从模板」里就能用它起步。") });
      onClose();
    } catch (e) {
      toast.error(t("保存失败：{error}", { error: (e as Error).message }));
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
          <DialogTitle>{t("存为团队模板")}</DialogTitle>
          <DialogDescription>{t("把这个应用当前版本的源码存成模板，工作空间成员都能从它起步做自己的应用；原应用不受影响。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">{t("模板名")}</span>
              <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-ink-2">{t("说明（适合做什么、怎么改）")}</span>
              <Textarea rows={4} maxLength={8000} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            </label>
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button disabled={busy || !name.trim()} onClick={() => void submit()}>
            {busy ? t("保存中…") : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
