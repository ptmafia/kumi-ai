import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ChevronRight, Info, RefreshCw, Sparkles, Undo2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime, formatListTime } from "@/lib/format";
import { t } from "@/lib/i18n";
import { buildOntology, ontologyTarget } from "./api";
import { loadDrift, removeAlias, runDriftCheck, undoAutoApply, type DriftStatusView } from "./driftApi";
import { assistantPrefill, driftSections, notePhrase, notifyPendingChanged, type DriftLine } from "./driftModel";
import { ManageRow, Say } from "./parts";
import type { OntologyDetail } from "./types";

/**
 * 概览「检查变化」（计划 M2-7；只在公共本体、已发布后出现）：
 * 按钮「检查变化」→ 对比平台现在返回的字段和映射；结果分「已自动应用 / 待处理 / 提醒」，每条是营销人员看得懂的一句话。
 * 待处理整批「让助手处理」（整理成本体变更清单、发起评审）；最近一次自动应用可以展开看改了什么、一键撤销。
 */
export function DriftSection({ detail, onChanged, onSettings, onGrouping }: { detail: OntologyDetail; onChanged: () => void; onSettings: () => void; onGrouping: () => void }) {
  const [view, setView] = useState<DriftStatusView | null>(null);
  const [running, setRunning] = useState(false);
  const [undoing, setUndoing] = useState(false);
  /** 展开细节：有待处理的默认展开；检查完自动展开看结果 */
  const [open, setOpen] = useState<boolean | null>(null);
  const reload = () => loadDrift().then(setView, () => setView({ report: null, pending: [], autoApply: null }));
  useEffect(() => {
    void reload();
  }, [detail.data.v, detail.data.draftHash]);

  const check = async () => {
    setRunning(true);
    try {
      const r = await runDriftCheck();
      toast.success(
        r.autoApplied
          ? t("检查完了：自动应用了 {n} 条（v{v}），待处理 {p} 条", { n: r.autoApplied.count, v: r.autoApplied.v, p: r.pending })
          : r.pending
            ? t("检查完了：待处理 {p} 条", { p: r.pending })
            : t("检查完了：没有要处理的变化"),
      );
      onChanged();
      notifyPendingChanged();
      await reload();
      setOpen(true);
    } catch (e) {
      toast.error(t("检查变化没完成：{error}", { error: (e as Error).message }));
    } finally {
      setRunning(false);
    }
  };

  /** 撤销自动加的别名（P1 E1）：删掉别名，30 天内不再自动加 */
  const undoAlias = async (aliasId: string) => {
    try {
      await removeAlias(aliasId);
      toast.success(t("已撤销，30 天内不会再自动加这个叫法"));
      notifyPendingChanged();
      await reload();
    } catch (e) {
      toast.error(t("没能撤销：{error}", { error: (e as Error).message }));
    }
  };
  const s = driftSections(view?.report ?? null, view?.pending ?? []);
  const rec = view?.autoApply ?? null;
  const canUndo = !!rec && !rec.undone && rec.v === detail.data.v && detail.canEdit;
  const status = !view ? null : !view.report ? (
    detail.canEdit ? t("还没检查过。平台改了字段或接口时，点「检查变化」就能发现。") : t("还没检查过。")
  ) : (
    <span data-ontology-drift-last>
      <span title={formatFullTime(view.report.at)}>{t("上次检查 {time}", { time: formatListTime(view.report.at) })}</span>
      {" · "}
      {s.pending.length ? t("待处理 {n} 条", { n: s.pending.length }) : s.clear ? t("没有发现变化") : t("查了 {n} 个来源", { n: view.report.sources })}
      {view.report.autoApplyOff ? <> · {t("自动应用已关闭")}</> : null}
    </span>
  );
  return (
    <ManageRow
      title={t("检查变化")}
      status={status}
      tone={s.pending.length ? "warn" : "neutral"}
      open={open ?? s.pending.length > 0}
      onOpenChange={setOpen}
      data-ontology-drift
      actions={
        detail.canEdit ? (
          <Button variant="secondary" size="sm" disabled={running} onClick={() => void check()} data-ontology-drift-check>
            {running ? <Spinner /> : <RefreshCw />}
            {running ? t("正在检查…") : t("检查变化")}
          </Button>
        ) : undefined
      }
    >
      <p className="m-0 text-caption text-ink-3">{t("检查广告平台和店铺返回的数据有没有新增或改动，也汇总大家问 Kumi 时没对上的叫法和指标。只是新增的（新的数据项、新的取值、新活动归类、新的叫法）自动加上，其余放进待处理由你确认。")}</p>
      {view?.report && (
        <>
          {s.clear && (
            <p className="m-0 flex items-center gap-1.5 text-ui text-ink-2">
              <CheckCircle2 aria-hidden className="size-4 shrink-0 text-ok-fg" />
              {t("没有发现变化")}
            </p>
          )}
          {s.pending.length > 0 && (
            <DriftGroup tone="warn" title={t("待处理 {n} 条", { n: s.pending.length })} lines={s.pending} data="pending" onSettings={onSettings} onGrouping={onGrouping}>
              {detail.canEdit && (
                <Button size="sm" variant="secondary" className="self-start" onClick={() => buildOntology(assistantPrefill(detail.name, detail.id, s.pending), ontologyTarget(detail))} data-ontology-drift-assistant>
                  <Sparkles />
                  {t("让助手处理")}
                </Button>
              )}
            </DriftGroup>
          )}
          {s.applied.length > 0 && <DriftGroup tone="ok" title={t("这次自动应用了 {n} 条", { n: s.applied.length })} lines={s.applied} data="applied" onSettings={onSettings} onGrouping={onGrouping} onUndoAlias={detail.canEdit ? undoAlias : undefined} />}
          {s.info.length > 0 && <DriftGroup tone="info" title={t("提醒 {n} 条", { n: s.info.length })} lines={s.info} data="info" onSettings={onSettings} onGrouping={onGrouping} />}
        </>
      )}
      {rec && (
        <details className="group rounded-lg border border-border-soft bg-surface px-3 py-2" data-ontology-auto-apply-record>
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 text-ui text-ink-2 outline-none focus-visible:shadow-focus [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-3 transition-transform duration-fast group-open:rotate-90" />
            <span className="font-medium text-ink">{t("最近一次自动应用")}</span>
            <span>
              <span className="font-mono">v{rec.v}</span>
              {" · "}
              <span title={formatFullTime(rec.at)}>{formatListTime(rec.at)}</span>
              {" · "}
              {rec.items.length === 1 ? t("1 条变更") : t("{n} 条变更", { n: rec.items.length })}
              {rec.undone ? <> · {t("已撤销")}</> : null}
            </span>
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 pl-6">
            {rec.items.map((n, i) => (
              <li key={i} className="text-ui text-ink-2">
                <Say p={notePhrase(n)} />
              </li>
            ))}
          </ul>
          {canUndo && (
            <Button size="sm" variant="ghost" className="mt-2 ml-5" onClick={() => setUndoing(true)} data-ontology-auto-apply-undo>
              <Undo2 />
              {t("撤销这次自动应用")}
            </Button>
          )}
        </details>
      )}
      {rec && (
        <ConfirmDialog
          open={undoing}
          onClose={() => setUndoing(false)}
          tone="primary"
          title={t("撤销 v{v} 的自动应用？", { v: rec.v })}
          description={t("回到 v{prev} 的定义，发布成新版本 v{next}。草稿里别的未发布修改会留着。", { prev: rec.v - 1, next: rec.v + 1 })}
          confirmLabel={t("undo::撤销")}
          errorPrefix={t("没能撤销：")}
          successMessage={t("已撤销，发布成了 v{v}", { v: rec.v + 1 })}
          onConfirm={async () => {
            await undoAutoApply(rec.v);
            onChanged();
            notifyPendingChanged();
            await reload();
          }}
        />
      )}
    </ManageRow>
  );
}

const TONE = {
  warn: { icon: AlertTriangle, cls: "text-warn-fg", border: "border-warn-border" },
  ok: { icon: CheckCircle2, cls: "text-ok-fg", border: "border-border-soft" },
  info: { icon: Info, cls: "text-ink-3", border: "border-border-soft" },
} as const;

function DriftGroup({ tone, title, lines, data, onSettings, onGrouping, onUndoAlias, children }: { tone: keyof typeof TONE; title: string; lines: DriftLine[]; data: string; onSettings: () => void; onGrouping: () => void; onUndoAlias?: (aliasId: string) => void; children?: React.ReactNode }) {
  const T = TONE[tone];
  return (
    <div className={`flex flex-col gap-2 rounded-lg border ${T.border} bg-surface p-3`} data-ontology-drift-group={data}>
      <h3 className="m-0 flex items-center gap-1.5 text-ui font-semibold text-ink">
        <T.icon aria-hidden className={`size-4 shrink-0 ${T.cls}`} />
        {title}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {lines.map((l) => (
          <li key={l.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-ui text-ink-2">
            <Say className="min-w-0 flex-[1_1_16rem] break-words" p={l.phrase} />
            {l.item.next?.kind === "connect" && (
              <Button variant="link" size="sm" onClick={() => (window.location.hash = (l.item.next as { connectUrl: string }).connectUrl)}>
                {t("去连接")}
              </Button>
            )}
            {l.item.next?.kind === "settings" && (
              <Button variant="link" size="sm" onClick={onSettings}>
                {t("去填写")}
              </Button>
            )}
            {l.item.alias && onUndoAlias && (
              <Button variant="link" size="sm" onClick={() => onUndoAlias(l.item.alias!)} data-ontology-alias-undo>
                {t("alias::撤销")}
              </Button>
            )}
            {l.item.next?.kind === "grouping" && (
              <Button variant="link" size="sm" onClick={onGrouping}>
                {t("看分组规则")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {children}
    </div>
  );
}
