import { useEffect, useState } from "react";
import { api } from "@/api";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { RunTraceList, type TraceSpan } from "./RunTraceList";
import { t } from "@/lib/i18n";

/** 查看某次运行的追踪（会话页 ⋯ 菜单）。 */
export function RunTraceDialog({ runId, open, onClose }: { runId: string | null; open: boolean; onClose: () => void }) {
  const [spans, setSpans] = useState<TraceSpan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !runId) return;
    let live = true;
    setSpans(null);
    setError(null);
    api<{ spans: TraceSpan[] }>(`/runs/${runId}/spans`)
      .then((r) => live && setSpans(r.spans))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [open, runId]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("运行追踪")}</DialogTitle>
          <DialogDescription>{t("这次运行每一步的耗时和状态（敏感信息已隐藏）。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div>
            {error ? <p className="m-0 text-caption text-err-fg">{error}</p> : spans === null ? <p className="m-0 text-caption text-ink-3">{t("加载中…")}</p> : <RunTraceList spans={spans} />}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
