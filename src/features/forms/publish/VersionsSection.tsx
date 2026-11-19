import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import type { FormRecord, FormVersionDiff, FormVersionInfo } from "../../../../shared/forms/api.ts";
import { useConfirm } from "@/components/useConfirm";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFullTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { formVersions, rollbackForm, versionDiff } from "../api";
import { Hint, Section } from "./ui";

/**
 * 版本（设计 §7「发布」）：每次发布一个版本——第几版、什么时候谁发布、说明、收了几份完整答卷；
 * 展开看这一版比上一版改了什么；回滚 = 把那一版设为草稿并发布成新版本（草稿里没发布的修改会被覆盖）。
 */
export function VersionsSection({ record, canEdit, onRolledBack }: { record: FormRecord; canEdit: boolean; onRolledBack: () => Promise<void> }) {
  const [versions, setVersions] = useState<FormVersionInfo[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [diffs, setDiffs] = useState<Record<number, FormVersionDiff | "error">>({});
  const [confirmEl, ask] = useConfirm();
  useEffect(() => {
    let alive = true;
    formVersions(record.id)
      .then((r) => alive && setVersions(r.versions))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [record.id, record.publishedVersion]);
  const toggle = (v: number) => {
    setOpen((o) => (o === v ? null : v));
    if (diffs[v]) return;
    versionDiff(record.id, v)
      .then((d) => setDiffs((m) => ({ ...m, [v]: d })))
      .catch(() => setDiffs((m) => ({ ...m, [v]: "error" })));
  };
  const rollback = (v: number) =>
    ask({
      title: t("回滚到第 {v} 版？", { v }),
      description: record.hasUnpublishedChanges
        ? t("草稿里有还没发布的修改，回滚会把它们覆盖掉、找不回来。第 {v} 版的内容会发布成新版本，填写者立刻看到它；已收到的答卷不受影响。", { v })
        : t("会把第 {v} 版的内容发布成新版本，填写者立刻看到它；编辑器里的草稿也换成这一版。已收到的答卷不受影响。", { v }),
      confirmLabel: t("回滚并发布"),
      // 草稿里有没发布的修改时会被覆盖：按危险操作提示
      tone: record.hasUnpublishedChanges ? "danger" : "primary",
      successMessage: t("已回滚，发布成了新版本"),
      onConfirm: async () => {
        await rollbackForm(record.id, v);
        await onRolledBack();
      },
    });
  return (
    <Section title={t("版本")} description={t("每次发布生成一个版本。新增题目不影响已收到的答卷；删掉的题目，历史答卷仍保留在分析里并标为「已删除」。")}>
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
        <Hint>{t("还没发布过。第一次发布后，每个版本、它收到的答卷数和改了什么都会列在这里。")}</Hint>
      ) : (
        <ol className="m-0 flex list-none flex-col divide-y divide-divider rounded-md border border-border-soft p-0" data-form-versions>
          {versions.map((v) => {
            const d = diffs[v.version];
            const live = v.version === record.publishedVersion;
            return (
              <li key={v.version} className="flex min-w-0 flex-col">
                <div className="flex min-w-0 items-center gap-3 px-3 py-2">
                  <button
                    type="button"
                    className="relative hit-area flex min-w-0 flex-1 items-center gap-3 rounded-xs text-left outline-none focus-visible:shadow-focus"
                    aria-expanded={open === v.version}
                    onClick={() => toggle(v.version)}
                  >
                    {open === v.version ? <ChevronDown aria-hidden className="size-4 shrink-0 text-ink-3" /> : <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3" />}
                    <span className="w-14 shrink-0 text-ui font-medium text-ink tabular-nums">{t("第 {v} 版", { v: v.version })}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-caption text-ink-2">{v.note || t("（没写说明）")}</span>
                      <span className="block truncate text-micro text-ink-3">{t("{time} · {who}", { time: formatFullTime(v.publishedAt), who: v.publishedBy || t("已删除的成员") })}</span>
                    </span>
                  </button>
                  {live && <span className="shrink-0 rounded-full bg-ok-bg px-2 text-micro text-ok-fg">{t("线上")}</span>}
                  <span className="shrink-0 text-micro text-ink-3 tabular-nums">{t("{n} 份答卷", { n: v.responses })}</span>
                  {canEdit && !live && (
                    <Button variant="ghost" size="sm" onClick={() => rollback(v.version)}>
                      <RotateCcw />
                      {t("回滚")}
                    </Button>
                  )}
                </div>
                {open === v.version && (
                  <div className="border-t border-divider bg-surface-2 px-10 py-2">
                    {!d ? (
                      <Skeleton className="h-6" />
                    ) : d === "error" ? (
                      <Hint>{t("改动没取到，稍后再试。")}</Hint>
                    ) : d.summary.length === 0 ? (
                      <Hint>{d.against === null ? t("第一版。") : t("和上一版一样。")}</Hint>
                    ) : (
                      <>
                        <p className="m-0 text-micro text-ink-3">{d.against === null ? t("第一版的内容") : t("比第 {v} 版改了", { v: d.against })}</p>
                        <ul className="m-0 mt-1 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
                          {d.summary.map((x, i) => (
                            <li key={i}>{x}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {confirmEl}
    </Section>
  );
}
