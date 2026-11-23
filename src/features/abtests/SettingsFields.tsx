// A/B 测试设置里能复用的两块（计划 2026-11-22-ptengine-native Task 20 / 23 的测试设置抽屉里抽出来；Task 32 站内触达的「A/B 测试」卡复用）：
// 流量分配（TrafficSplit）与判胜条件（WinRuleFields）。
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AB_DEFAULT_TRAFFIC, AB_V5_FIXED_WIN, abWinRuleSchema, type AbTraffic, type AbWinRule } from "../../../shared/abtests/schema.ts";
import { trafficFromB, trafficLine } from "./model";

/**
 * 流量分配：两格写两边的百分比 + 滑杆（拖动时只改显示，松手才存）+ 一句话 +「改回 50 / 50」。
 * names 给了按它称呼两边（站内触达的可选 A/B：不显示 / 显示、原版 / 版本 B，Task 32 复用）；不给是落地页 A/B 的原版 / 版本 B。
 */
export function TrafficSplit({ id, traffic, editable, onChange, onCommit, names }: { id: string; traffic: AbTraffic; editable: boolean; onChange: (tr: AbTraffic) => void; onCommit: (tr: AbTraffic) => void; names?: { control: string; b: string } }) {
  const n = names ?? { control: t("原版"), b: t("版本 B") };
  return (
    <>
      <div className="flex items-center gap-2 text-caption text-ink tabular-nums" aria-hidden>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-border-soft px-2.5 py-1">
          <span className="truncate">{n.control}</span>
          <span className="font-medium">{traffic.control}%</span>
        </span>
        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-accent-ink/30 px-2.5 py-1">
          <span className="truncate">{n.b}</span>
          <span className="font-medium text-accent-ink">{traffic.b}%</span>
        </span>
      </div>
      <Slider
        id={id}
        min={1}
        max={99}
        step={1}
        value={[traffic.b]}
        disabled={!editable}
        aria-label={names ? t("「{name}」分到的流量", { name: n.b }) : t("版本 B 分到的流量")}
        aria-valuetext={names ? t("{control} {c}%，{b} {bp}%", { control: n.control, c: traffic.control, b: n.b, bp: traffic.b }) : t("原版 {c}%，版本 B {b}%", { c: traffic.control, b: traffic.b })}
        onValueChange={(v) => onChange(trafficFromB(v[0]))}
        onValueCommit={(v) => onCommit(trafficFromB(v[0]))}
        data-abtest-traffic
      />
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-micro text-ink-3">
        <span className="min-w-0 flex-1">{names ? (traffic.control === traffic.b ? t("均等分配：一半访客「{control}」、一半「{b}」。", { control: n.control, b: n.b }) : t("{c}% 的访客「{control}」、{bp}%「{b}」。", { c: traffic.control, control: n.control, bp: traffic.b, b: n.b })) : trafficLine(traffic)}</span>
        {editable && (traffic.b !== AB_DEFAULT_TRAFFIC.b || traffic.control !== AB_DEFAULT_TRAFFIC.control) && (
          <button type="button" className="relative hit-area rounded-xs text-micro text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => onCommit({ ...AB_DEFAULT_TRAFFIC })}>
            {t("改回 50 / 50")}
          </button>
        )}
      </p>
    </>
  );
}

/** 判胜条件三项：每项失焦 / 回车时校验，合法才存；不合法就地说范围并回到原值（站内触达的可选 A/B 复用，Task 32） */
export function WinRuleFields({ rule, disabled, fixed, onSave }: { rule: AbWinRule; disabled: boolean; /** 新版（5.0）测试：胜率门槛与天数由 Ptengine 固定，只读 */ fixed: boolean; onSave: (r: AbWinRule) => void }) {
  const [v, setV] = useState({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) });
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setV({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) }), [rule.minConversions, rule.minDays, rule.minWinRate]);
  const commit = () => {
    const next = { minConversions: Number(v.minConversions), minDays: Number(v.minDays), minWinRate: Number(v.minWinRate) };
    const r = abWinRuleSchema.safeParse(next);
    if (!r.success) {
      setErr(t("每版达成 30–1000000 次、运行 1–365 天、胜率 50–99%（整数）。"));
      setV({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) });
      return;
    }
    setErr(null);
    if (r.data.minConversions !== rule.minConversions || r.data.minDays !== rule.minDays || r.data.minWinRate !== rule.minWinRate) onSave(r.data);
  };
  const row = (k: keyof typeof v, label: string, unit: string, step: string) => (
    <label className="flex items-center gap-3 text-caption text-ink-2">
      <span className="min-w-0 flex-1">{label}</span>
      <span className="flex w-28 items-center gap-1">
        <Input
          type="number"
          inputMode="decimal"
          step={step}
          value={v[k]}
          disabled={disabled || (fixed && k !== "minConversions")}
          title={fixed && k !== "minConversions" ? t("新版测试的判胜门槛由 Ptengine 固定") : undefined}
          onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-7 text-right text-caption tabular-nums"
          data-abtest-winrule={k}
        />
        <span className="w-6 shrink-0 text-micro text-ink-3">{unit}</span>
      </span>
    </label>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-caption font-medium text-ink">{t("判胜条件")}</span>
      {row("minConversions", t("每个版本至少达成"), t("次"), "1")}
      {row("minDays", t("至少运行"), t("天"), "1")}
      {row("minWinRate", t("胜率达到"), "%", "1")}
      {fixed && (
        <p className="m-0 text-micro text-ink-3" data-abtest-winrule-fixed>
          {t("新版测试的判胜门槛由 Ptengine 固定：胜率 {rate}%、至少 {days} 天（与 Ptengine 里的报告同一口径）；每版至少达成可以改。", { rate: AB_V5_FIXED_WIN.minWinRate, days: AB_V5_FIXED_WIN.minDays })}
        </p>
      )}
      <p className="m-0 text-micro text-ink-3">{t("胜率：按现在的数据，一个版本比另一个更好的把握有多大。门槛越高越不容易判错，要的样本也越多。")}</p>
      <p className={cn("m-0 text-micro", err ? "text-err-fg" : "text-ink-3")} role={err ? "alert" : undefined}>
        {err ?? t("这些条件都满足才判出胜者。")}
      </p>
    </div>
  );
}

