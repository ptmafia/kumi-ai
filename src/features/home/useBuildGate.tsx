import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { AppCreateReadiness, SessionBuildKind } from "../../../shared/types";
import { api } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { Readiness } from "@/features/apps/CreateAppDialog";
import { whenIdle } from "@/app/preload";

/** 预先取好的「能不能做应用」多久内算数（所有者刚开通应用发布时最多晚这么久反映出来；发送时服务端还会再拦） */
export const READINESS_TTL_MS = 60_000;
/** 缓存里的结论还能不能直接用 */
export const freshReadiness = (cached: { at: number; value: AppCreateReadiness } | null, now: number): AppCreateReadiness | null =>
  cached && now - cached.at < READINESS_TTL_MS ? cached.value : null;

/**
 * 「+ → 让 Kumi 搭 → 做应用」与应用页「新建应用」同一道前置检查：工作空间还不能做应用（没开通应用发布、执行服务）时，
 * 不选上标签、不让第一条消息才被服务端拒绝，而是弹出与「新建应用」同一个说明对话框（缺什么、所有者「去设置」）。其余搭建直接选上。
 * 结论在首页空闲时先取好（界面扫描 M14：以前点了「新建应用」要等这次请求，约 270ms 才有反应），点的时候直接用。
 */
/** prefetch：这个人能选「新建应用」时才预取（成员、查看者没有这个入口，也不该发这个请求） */
export function useBuildGate(prefetch = false): { gate: (kind: SessionBuildKind, proceed: () => void) => void; dialog: ReactNode } {
  const [notReady, setNotReady] = useState<AppCreateReadiness | null>(null);
  const cache = useRef<{ at: number; value: AppCreateReadiness } | null>(null);
  const fetchReadiness = () =>
    api<AppCreateReadiness>("/apps/create/readiness").then((r) => {
      cache.current = { at: Date.now(), value: r };
      return r;
    });
  useEffect(() => (prefetch ? whenIdle(() => void fetchReadiness().catch(() => {})) : undefined), [prefetch]);
  const gate = (kind: SessionBuildKind, proceed: () => void) => {
    if (kind !== "app") return proceed();
    const decide = (r: AppCreateReadiness) => (r.canCreate ? proceed() : setNotReady(r));
    const known = freshReadiness(cache.current, Date.now());
    if (known) return decide(known);
    fetchReadiness()
      .then(decide)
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
