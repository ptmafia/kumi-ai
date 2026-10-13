import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { AppCreateReadiness, SessionBuildKind } from "../../../shared/types";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { Readiness } from "@/features/apps/CreateAppDialog";

/**
 * 「+ → 让 Kumi 搭 → 做应用」与应用页「新建应用」同一道前置检查：工作空间还不能做应用（没开通应用发布、执行服务）时，
 * 不选上标签、不让第一条消息才被服务端拒绝，而是弹出与「新建应用」同一个说明对话框（缺什么、所有者「去设置」）。其余搭建直接选上。
 */
export function useBuildGate(): { gate: (kind: SessionBuildKind, proceed: () => void) => void; dialog: ReactNode } {
  const [notReady, setNotReady] = useState<AppCreateReadiness | null>(null);
  const gate = (kind: SessionBuildKind, proceed: () => void) => {
    if (kind !== "app") return proceed();
    api<AppCreateReadiness>("/apps/create/readiness")
      .then((r) => (r.canCreate ? proceed() : setNotReady(r)))
      .catch((e) => toast.error(t("加载失败：{error}", { error: (e as Error).message })));
  };
  const dialog = notReady ? (
    <Dialog open onOpenChange={(o) => !o && setNotReady(null)}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("entry::新建应用")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Readiness ready={notReady} onClose={() => setNotReady(null)} />
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" onClick={() => setNotReady(null)}>
            {t("关闭")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ) : null;
  return { gate, dialog };
}
