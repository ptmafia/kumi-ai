// 测试中改流量、停止的确认卡（计划 2026-11-22-ptengine-native Task 23；设计 §4.6；docs/CARDS.md「A/B 测试改流量 / 停止的确认卡」）。
// 正文：会话里 Agent 的 abtest_traffic / abtest_stop 确认卡（PreviewPanel，只读；MCP Apps 的确认卡也打包它，所以这里不引接口与对话框）
// 与面板上「改流量…」「停止测试…」的对话框（RunningDialogs.tsx）是同一份。界面只叫「A/B 测试 / 测试」。
import type { ReactNode } from "react";
import { CircleAlert, Gauge, Globe, NotebookPen, Square, Trophy } from "lucide-react";
import { t } from "@/lib/i18n";
import type { AbStopPlan, AbTrafficPlan } from "../../../shared/abtests/report.ts";

export function trafficCardSummary(p: Pick<AbTrafficPlan, "name"> | null): { title: string; confirm: string } {
  return { title: p?.name ? t("改 A/B 测试「{name}」的流量", { name: p.name }) : t("改 A/B 测试的流量"), confirm: t("改流量") };
}
export function stopCardSummary(p: Pick<AbStopPlan, "name"> | null): { title: string; confirm: string } {
  return { title: p?.name ? t("停止 A/B 测试「{name}」", { name: p.name }) : t("停止 A/B 测试"), confirm: t("停止测试") };
}

function Row({ icon, title, children }: { icon: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-2.5">
      <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-xs bg-surface-2 text-ink-2 [&>svg]:size-3.5">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-caption break-words text-ink">{title}</span>
        {children && <div className="text-caption break-words text-ink-3">{children}</div>}
      </div>
    </li>
  );
}

function Blocking({ items }: { items: { code: string; text: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 rounded-xs bg-err-surface p-2.5" data-abtest-running-blocking>
      {items.map((b) => (
        <li key={b.code} className="flex min-w-0 items-start gap-2 text-caption text-err-fg">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{b.text}</span>
        </li>
      ))}
    </ul>
  );
}

const Where = ({ plan }: { plan: { profile: { name: string }; url: string | null } }) => (
  <Row icon={<Globe />} title={t("在 Ptengine 档案「{name}」里生效", { name: plan.profile.name })}>
    {plan.url && <span data-user-content>{plan.url}</span>}
  </Row>
);

/** 改流量的确认卡正文 */
export function TrafficCard({ plan }: { plan: AbTrafficPlan }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-traffic-card={plan.testId}>
      <Blocking items={plan.blocking} />
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        <Row icon={<Gauge />} title={t("原版 {c1}% · 版本 B {b1}% → 原版 {c2}% · 版本 B {b2}%", { c1: plan.from.control, b1: plan.from.b, c2: plan.to.control, b2: plan.to.b })}>
          {t("之后进来的访客按新比例分；已经分到某个版本的访客保持不变。判胜照常按每个版本自己的人数算。")}
        </Row>
        <Where plan={plan} />
      </ul>
    </div>
  );
}

/** 停止的确认卡正文；conclusionSlot：对话框在这里放「记一条结论」的勾选。会话里的卡按工具参数（plan.conclusion）写记不记结论 */
export function StopCard({ plan, conclusionSlot }: { plan: AbStopPlan; conclusionSlot?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-stop-card={plan.testId}>
      <Blocking items={plan.blocking} />
      {plan.winner && (
        <p className="m-0 flex items-start gap-2 rounded-xs bg-ok-bg px-2.5 py-2 text-caption text-ok-fg" data-abtest-stop-winner>
          <Trophy aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {plan.winner === "b" ? t("这个测试已经判出版本 B 胜出：要把版本 B 用上，推全比停止更合适。停止不会记结论。") : t("这个测试已经判出原版胜出：保留原版并结束会把结论记下来，停止不会记。")}
          </span>
        </p>
      )}
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        <Row icon={<Square />} title={t("Ptengine 里这个测试停止投放")}>
          {t("访客不再被分到版本 B；页面恢复成只有原版，按单个版本重新部署一次。")}
          {plan.days !== null && <> {t("已经测了 {n} 天，数据都留着。", { n: plan.days })}</>}
        </Row>
        <Where plan={plan} />
        {plan.conclusion !== undefined && !plan.winner && (
          <Row icon={<NotebookPen />} title={plan.conclusion ? t("记一条结论：未判出胜者") : t("不记结论")}>
            {plan.conclusion ? t("记在这个测试上、进本体：以后做企划、提新假设时能查到「这样改没测出差别」。") : t("只停止投放，这个测试上不写结论。")}
          </Row>
        )}
      </ul>
      {conclusionSlot}
    </div>
  );
}
