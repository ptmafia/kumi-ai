import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { exportFormJson } from "../api";

/**
 * 顶栏「导出」（照 survey-form 1.11 表单导出）：整份表单下载成 JSON，可带已完成的答卷（最多 5000 份）。
 * 文件拿到「新建 → 导入 JSON」能原样建回来；答卷转发与推送到 Shopify 的配置不导出。
 */
export function ExportDialog({ formId, name, open, onOpenChange }: { formId: string; name: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [withResponses, setWithResponses] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const checkId = useId();
  const download = async () => {
    setBusy(true);
    setError("");
    try {
      const file = await exportFormJson(formId, withResponses);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${name.replace(/[\\/:*?"<>|\s]+/g, "_") || "form"}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent size="sm" data-form-export-dialog>
        <DialogHeader>
          <DialogTitle>{t("导出表单")}</DialogTitle>
          <DialogDescription>{t("下载当前草稿的完整定义（JSON）。在「新建表单 → 导入 JSON」里选这个文件，就能原样建一份。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <Checkbox id={checkId} checked={withResponses} onCheckedChange={(v) => setWithResponses(v === true)} className="mt-0.5" />
            <div className="min-w-0">
              <Label htmlFor={checkId} className="text-ui text-ink">
                {t("包含答卷")}
              </Label>
              <p className="m-0 text-caption text-ink-3">{t("已完成的答卷，最新的 5000 份。答卷转发与推送到 Shopify 的设置不会导出。")}</p>
            </div>
          </div>
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void download()} disabled={busy} data-form-export-download>
            {busy && <Spinner className="size-3.5" />}
            {t("下载")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
