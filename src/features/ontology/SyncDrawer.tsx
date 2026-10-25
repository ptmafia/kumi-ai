import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Drawer } from "@/components/Drawer";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { go } from "@/app/useRoute";
import { joinList, t } from "@/lib/i18n";
import type { SyncView } from "../../../shared/ontology/sync";
import { loadSyncs, syncCommand, type SyncList } from "./api";
import { LoadFailed, ManageRow } from "./parts";
import { actionLabel, countText, sortSyncViews, syncActions, syncUserText, syncRangeText, syncRowStatus, syncState, SYNC_TITLE, type SyncAction } from "./syncModel";

/** 回填中时每隔几秒重读一次（抽屉开着、或这一行在页面上时） */
const POLL_MS = 5000;

function useSyncs(enabled: boolean): [SyncList | null, string, () => Promise<void>, (d: SyncList) => void] {
  const [data, setData] = useState<SyncList | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    loadSyncs().then(
      (d) => {
        setData(d);
        setError("");
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [enabled]);
  // 回填中、正在更新时每隔几秒重读，直到完成
  const filling = !!data?.syncs.some((v) => v.status === "backfilling" || v.updating);
  useEffect(() => {
    if (!enabled || !filling) return;
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [enabled, filling]);
  return [data, error, load, setData];
}

/**
 * 本体页「管理」里的「同步到 Kumi 的数据」（S 按需同步，设计 §4 第 7 步、§5）：没有同步的类型时不显示；
 * 有时一行现状（几类数据、几类回填中 / 要处理），点「查看」打开抽屉。open：通知点开（?sync=1）时直接打开。
 */
export function SyncRow({ ontologyName, open: openProp, onOpenDone, onSynced }: { ontologyName: string; open?: boolean; onOpenDone?: () => void; /** 读到后报上已同步的类型显示名（本体摘要用） */ onSynced?: (titles: string[]) => void }) {
  const [open, setOpen] = useState(!!openProp);
  const [data, , load] = useSyncs(true);
  const titles = (data?.syncs ?? []).map((v) => v.title).join("\n");
  useEffect(() => {
    onSynced?.(titles ? titles.split("\n") : []);
  }, [titles]);
  useEffect(() => {
    if (openProp) setOpen(true);
  }, [openProp]);
  const status = syncRowStatus(data?.syncs ?? null);
  const close = () => {
    setOpen(false);
    onOpenDone?.();
    void load();
  };
  return (
    <>
      {status && (
        <ManageRow
          title={t(SYNC_TITLE)}
          status={status.text}
          tone={status.warn ? "warn" : "neutral"}
          data-ontology-sync
          actions={
            <Button variant="secondary" size="sm" onClick={() => setOpen(true)} data-ontology-sync-open>
              {t("查看")}
            </Button>
          }
        />
      )}
      {open && <SyncDrawer ontologyName={ontologyName} onClose={close} />}
    </>
  );
}

export function SyncDrawer({ ontologyName, onClose }: { ontologyName: string; onClose: () => void }) {
  const [data, error, load, setData] = useSyncs(true);
  return (
    <Drawer open onClose={onClose} eyebrow={ontologyName} title={t(SYNC_TITLE)} description={data && !data.canManage ? t("需要历史、归因或跨平台对比的问题读这里的数据，其余问题照旧实时取数。要同步新的数据，请所有者或编辑者在对话里跟 Kumi 说一句。") : t("需要历史、归因或跨平台对比的问题读这里的数据，其余问题照旧实时取数。要同步新的数据，在对话里跟 Kumi 说一句。")} width={560}>
      <div data-sync-drawer className="flex flex-col gap-3">
        {error && <LoadFailed message={error} onRetry={() => void load()} />}
        {!data && !error && <Skeleton className="h-24 w-full" />}
        {data && !data.syncs.length && <p className="m-0 text-ui text-ink-3">{t("还没有同步到 Kumi 的数据。问到要先同步才能算的问题时，Kumi 会在对话里请你确认。")}</p>}
        {data && !data.canManage && data.syncs.length > 0 && <p className="m-0 text-caption text-ink-3">{t("同步由所有者或编辑者管理，你可以看状态。")}</p>}
        {data && data.syncs.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {sortSyncViews(data.syncs).map((v) => (
              <SyncItem key={v.type} v={v} canManage={data.canManage} onChanged={setData} />
            ))}
          </ul>
        )}
      </div>
    </Drawer>
  );
}

export function SyncItem({ v, canManage, onChanged }: { v: SyncView; canManage: boolean; onChanged: (d: SyncList) => void }) {
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const s = syncState(v);
  const acts = syncActions(v, canManage);
  const run = async (a: SyncAction) => {
    if (a === "stop") return setStopping(true);
    if (a === "connect") {
      const url = typeof v.error?.next?.connectUrl === "string" ? v.error.next.connectUrl : "#/connections/integrations";
      return void (window.location.hash = url.replace(/^#/, ""));
    }
    if (a === "plan") return go({ name: "settings", tab: "billing" });
    setBusy(true);
    try {
      onChanged(await syncCommand(v.type, a));
      toast.success(a === "refresh" ? t("开始更新") : a === "pause" ? t("sync::已暂停") : a === "takeover" ? t("改用你的连接，接着同步") : t("接着同步"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const pct = v.progress.total ? Math.round((v.progress.done / v.progress.total) * 100) : 0;
  return (
    <li data-sync-item={v.type} data-sync-status={v.status} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border-soft bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 flex-[1_1_12rem] break-words text-ui font-semibold text-ink" data-user-content>
          {v.title}
          {v.platforms.length > 0 && <span className="font-normal text-ink-3"> · {joinList(v.platforms)}</span>}
        </span>
        <StatusPill tone={s.tone} icon={null} className="shrink-0">
          {s.label}
        </StatusPill>
      </div>
      {s.detail && <p className={v.status === "error" ? "m-0 break-words text-caption text-err-fg" : "m-0 break-words text-caption text-ink-2"}>{s.detail}</p>}
      {v.status === "backfilling" && v.kind !== "snapshot" && (
        <div role="progressbar" aria-label={t("回填进度")} aria-valuemin={0} aria-valuemax={v.progress.total} aria-valuenow={v.progress.done} className="h-1.5 w-full overflow-hidden rounded-full bg-hover">
          {/* 只动 transform（门槛 M09）：整条按比例横向缩放，减少动态效果时不过渡 */}
          <div data-sync-progress-fill className="h-full w-full origin-left rounded-full bg-accent-ink transition-transform duration-base ease-standard motion-reduce:transition-none" style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
      )}
      <p className="m-0 break-words text-caption text-ink-3">
        {syncUserText(v) ? t("{range} · {who}", { range: syncRangeText(v), who: syncUserText(v) }) : syncRangeText(v)}
      </p>
      {(acts.primary || acts.more.length > 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {acts.primary && (
            <Button size="sm" disabled={busy} onClick={() => void run(acts.primary!)} data-sync-action={acts.primary}>
              {actionLabel(acts.primary, v)}
            </Button>
          )}
          {acts.more.map((a) => (
            <Button key={a} size="sm" variant={a === "stop" ? "ghost" : "secondary"} className={a === "stop" ? "text-err-fg" : undefined} disabled={busy} onClick={() => void run(a)} data-sync-action={a}>
              {actionLabel(a, v)}
            </Button>
          ))}
        </div>
      )}
      <ConfirmDialog
        open={stopping}
        onClose={() => setStopping(false)}
        title={t("停止同步「{type}」？", { type: v.title })}
        description={t("会删掉已同步的 {rows} 条数据，不影响平台里的数据。之后要用时再在对话里同步。", { rows: countText(v.rows) })}
        confirmLabel={t("停止并删除")}
        successMessage={t("已停止同步并删除")}
        onConfirm={async () => onChanged(await syncCommand(v.type, "stop"))}
      />
    </li>
  );
}
