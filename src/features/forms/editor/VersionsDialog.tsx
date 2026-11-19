import { useEffect, useState } from "react";
import type { FormVersionDiff, FormVersionInfo } from "../../../../shared/forms/api.ts";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { draftDiff, formVersions } from "../api";

/**
 * 顶栏「版本」：发布过的版本（第几版、什么时候、谁、说明、收了几份完整答卷）+ 草稿比最新发布版改了什么。
 * 回滚、发布在发布页做；没发布过时说清楚第一次发布后这里会有什么。
 */
export function VersionsDialog({ formId, open, onOpenChange }: { formId: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  const [versions, setVersions] = useState<FormVersionInfo[] | null>(null);
  const [diff, setDiff] = useState<FormVersionDiff | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setError("");
    setVersions(null);
    setDiff(null);
    formVersions(formId)
      .then(async (v) => {
        if (!alive) return;
        setVersions(v.versions);
        if (v.versions.length) {
          const d = await draftDiff(formId).catch(() => null);
          if (alive) setDiff(d);
        }
      })
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [open, formId]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{t("版本")}</DialogTitle>
          <DialogDescription>{t("每次发布生成一个版本；编辑器里的改动先存在草稿里，发布后填写者才看到。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {error ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("版本没取到：{error}", { error })}
            </p>
          ) : !versions ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-10" />
              <Skeleton className="h-10" />
            </div>
          ) : versions.length === 0 ? (
            <p className="m-0 text-ui text-ink-2">{t("还没发布过。第一次发布后，每个版本、它收到的答卷数和改了什么都会列在这里。")}</p>
          ) : (
            <>
              {diff && (
                <section className="flex flex-col gap-1">
                  <h3 className="m-0 text-caption font-medium text-ink-2">{t("草稿比第 {v} 版改了", { v: versions[0]!.version })}</h3>
                  {diff.summary.length ? (
                    <ul className="m-0 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
                      {diff.summary.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="m-0 text-caption text-ink-3">{t("和最新发布的版本一样")}</p>
                  )}
                </section>
              )}
              <ol className="m-0 flex list-none flex-col divide-y divide-divider rounded-lg border border-border-soft p-0">
                {versions.map((v) => (
                  <li key={v.version} className="flex items-center gap-3 px-3 py-2">
                    <span className="w-12 shrink-0 text-ui font-medium text-ink tabular-nums">{t("第 {v} 版", { v: v.version })}</span>
                    <div className="min-w-0 flex-1">
                      <p className="m-0 truncate text-caption text-ink-2">{v.note || t("（没写说明）")}</p>
                      <p className="m-0 text-micro text-ink-3">{t("{time} · {who}", { time: formatFullTime(v.publishedAt), who: v.publishedBy || t("已删除的成员") })}</p>
                    </div>
                    <span className="shrink-0 text-micro text-ink-3 tabular-nums">{t("{n} 份答卷", { n: v.responses })}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
