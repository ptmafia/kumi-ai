// 测试中「改流量…」「停止测试…」的对话框（计划 2026-11-22-ptengine-native Task 23）：正文是 RunningCards（与 Agent 的确认卡同一份），
// 确认带卡上的指纹（期间测试变了服务端退回新卡，这里换上并提示一句）。之后在后台做，进度在面板上（AbTestView）。
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Gauge } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import type { AbTestView } from "../../../shared/abtests/api.ts";
import type { AbStopPlan, AbTrafficPlan } from "../../../shared/abtests/report.ts";
import { abStopPlan, abTrafficPlan, startAbStop, startAbTraffic } from "./api";
import { StopCard, TrafficCard, stopCardSummary, trafficCardSummary } from "./RunningCards";
import { trafficFromB } from "./model";

type Err = { code?: string; message?: string; details?: { plan?: unknown } };

/** 改流量：滑杆只拖版本 B（合计永远 100%），停下 300ms 取这个比例的确认卡 */
export function TrafficDialog({ test, onClose, onStarted }: { test: AbTestView; onClose: () => void; onStarted: (v: AbTestView) => void }) {
  // 从现在的比例开始拖；和现在一样时不取确认卡、不能确认
  const current = test.settings.traffic.b;
  const [b, setB] = useState(current);
  const [plan, setPlan] = useState<AbTrafficPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const sliderId = useId();
  const seq = useRef(0);
  const load = useCallback(
    async (v: number) => {
      const n = ++seq.current;
      setError(null);
      try {
        const p = await abTrafficPlan(test.id, v);
        if (n === seq.current) setPlan(p);
      } catch (e) {
        if (n === seq.current) setError((e as Err).message ?? t("没能取到确认卡，稍后重试"));
      }
    },
    [test.id],
  );
  useEffect(() => {
    if (b === current) {
      seq.current++;
      setPlan(null);
      setError(null);
      return;
    }
    const timer = setTimeout(() => void load(b), 300);
    return () => clearTimeout(timer);
  }, [b, load, current]);
  const confirm = async () => {
    if (!plan || plan.to.b !== b) return;
    setBusy(true);
    try {
      onStarted(await startAbTraffic(test.id, b, plan.fingerprint));
      onClose();
    } catch (e) {
      const err = e as Err;
      if (err.code === "abtest_plan_changed" && err.details?.plan) {
        setPlan(err.details.plan as AbTrafficPlan);
        toast.info(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
      } else toast.error(err.message ?? t("没能开始改流量，稍后重试"));
    } finally {
      setBusy(false);
    }
  };
  const tr = trafficFromB(b);
  const s = trafficCardSummary(plan ?? { name: test.name });
  const ready = !!plan && plan.to.b === b && !plan.blocking.length;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="md" aria-labelledby={titleId} data-abtest-traffic-dialog>
        <DialogHeader>
          <DialogTitle id={titleId}>{s.title}</DialogTitle>
          <DialogDescription>{t("改的是真实访客分到两个版本的比例。确认后在后台生效，通常几秒内完成。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={sliderId} className="text-caption font-medium text-ink">
              {t("新的比例")}
            </Label>
            <div className="flex items-center gap-2 text-caption text-ink tabular-nums" aria-hidden>
              <span className="flex flex-1 items-center justify-between rounded-md border border-border-soft px-2.5 py-1">
                {t("原版")}
                <span className="font-medium">{tr.control}%</span>
              </span>
              <span className="flex flex-1 items-center justify-between rounded-md border border-accent-ink/30 px-2.5 py-1">
                {t("版本 B")}
                <span className="font-medium text-accent-ink">{tr.b}%</span>
              </span>
            </div>
            <Slider id={sliderId} min={1} max={99} step={1} value={[b]} aria-label={t("版本 B 分到的流量")} aria-valuetext={t("原版 {c}%，版本 B {b}%", { c: tr.control, b: tr.b })} onValueChange={(v) => setB(trafficFromB(v[0]).b)} data-abtest-traffic-slider />
          </div>
          {b === current ? (
            <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-abtest-traffic-same>
              {t("现在是原版 {c}% · 版本 B {b}%：拖动滑杆（或用方向键）选新的比例。", { c: 100 - current, b: current })}
            </p>
          ) : plan ? (
            <TrafficCard plan={plan.to.b === b ? plan : { ...plan, to: tr, blocking: [] }} />
          ) : error ? (
            <div role="alert" className="flex flex-col items-start gap-2 text-caption text-err-fg">
              <span>{error}</span>
              <Button size="sm" variant="secondary" onClick={() => void load(b)}>
                {t("重新取")}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 py-4 text-caption text-ink-3" role="status">
              <Spinner className="size-4" />
              {t("正在核对测试与档案…")}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void confirm()} disabled={!ready || busy} data-abtest-traffic-confirm>
            {busy ? <Spinner className="size-3.5" /> : <Gauge />}
            {s.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 停止：危险操作，走 ConfirmDialog；正文是确认卡（StopCard）+ 可选记一条结论「未判出胜者」（默认记；判出胜者时卡上提醒推全 / 保留原版更合适，不给这个勾选）。
 * 期间测试变了：换上服务端退回的新卡、提示一句，对话框不关。
 */
export function StopDialog({ test, onClose, onStarted }: { test: AbTestView; onClose: () => void; onStarted: (v: AbTestView) => void }) {
  const [plan, setPlan] = useState<AbStopPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conclude, setConclude] = useState(true);
  const checkId = useId();
  const load = useCallback(async () => {
    setError(null);
    try {
      setPlan(await abStopPlan(test.id));
    } catch (e) {
      setError((e as Err).message ?? t("没能取到确认卡，稍后重试"));
    }
  }, [test.id]);
  useEffect(() => void load(), [load]);
  const s = stopCardSummary(plan ?? { name: test.name });
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={s.title}
      confirmLabel={s.confirm}
      tone="danger"
      confirmDisabled={!plan || plan.blocking.length > 0}
      errorPrefix={t("没能开始停止：")}
      onConfirm={async () => {
        if (!plan) return;
        try {
          onStarted(await startAbStop(test.id, plan.fingerprint, !plan.winner && conclude));
        } catch (e) {
          const err = e as Err;
          if (err.code === "abtest_plan_changed" && err.details?.plan) {
            setPlan(err.details.plan as AbStopPlan);
            throw new Error(t("确认卡上的内容刚变了，已换成最新的，请再看一遍"));
          }
          throw e;
        }
      }}
      description={
        <div className="flex min-w-0 flex-col gap-3" data-abtest-stop-dialog>
          <span>{t("停止后访客只看到原版，这个测试不能再开始；要再测就新建一个。")}</span>
          {plan ? (
            <StopCard
              plan={plan}
              conclusionSlot={
                !plan.winner && (
                  <div className="flex items-start gap-2.5 border-t border-divider pt-3">
                    <Checkbox id={checkId} checked={conclude} onCheckedChange={(v) => setConclude(v === true)} className="mt-0.5" data-abtest-stop-conclude />
                    <div className="min-w-0 flex-1">
                      <Label htmlFor={checkId} className="text-caption font-medium text-ink">
                        {t("记一条结论：未判出胜者")}
                      </Label>
                      <p className="m-0 mt-0.5 text-micro text-ink-3">{t("记在这个测试上、进本体：以后做企划、提新假设时能查到「这样改没测出差别」。")}</p>
                    </div>
                  </div>
                )
              }
            />
          ) : error ? (
            <span role="alert" className="flex flex-col items-start gap-2 text-caption text-err-fg">
              <span>{error}</span>
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                {t("重新取")}
              </Button>
            </span>
          ) : (
            <span className="flex items-center gap-2 py-4 text-caption text-ink-3" role="status">
              <Spinner className="size-4" />
              {t("正在核对测试与档案…")}
            </span>
          )}
        </div>
      }
    />
  );
}
