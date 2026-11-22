// 发布 A/B 测试的确认卡（计划 2026-11-22-ptengine-native Task 22；设计 §4.2、§4.6；docs/CARDS.md「发布 A/B 测试的确认卡」）。
// 正文 PublishCard：会话里 Agent 的 abtest_publish 确认卡（PreviewPanel，只读；MCP Apps 的确认卡也打包它，所以这里不引接口与对话框）
// 与编辑器测试设置里「发布测试…」的对话框（PublishDialog.tsx）是同一份——
// 页面会按两个版本的并集重新发布一次、在哪个档案发布、真实访客怎么分、改了哪几块、目标、生效时间、提醒；对话框里另外就地给阻止项的改法。
// 界面只叫「A/B 测试 / 测试」。
import type { ReactNode } from "react";
import { CircleAlert, Layers, SquareSplitHorizontal, Target, TriangleAlert } from "lucide-react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AB_EFFECT_NOTE, AB_STAGE_LABEL, type AbPublishBlock, type AbPublishPlan } from "../../../shared/abtests/publish.ts";


/** 确认卡的标题与主按钮（会话的 approvalSummary 与对话框共用） */
export function publishCardSummary(p: Pick<AbPublishPlan, "name" | "resumeFrom"> | null): { title: string; confirm: string } {
  const name = p?.name ?? "";
  return { title: name ? t("发布 A/B 测试「{name}」", { name }) : t("发布 A/B 测试"), confirm: p?.resumeFrom ? t("接着发布") : t("发布测试") };
}

/** 目标那一行：页面目标对上了 Ptengine 目标时写出对应的那个 */
function goalLine(p: AbPublishPlan): ReactNode {
  const g = p.goal;
  if (!g && p.goalLabel)
    return (
      <>
        <span className="font-medium text-ink" data-user-content>
          {p.goalLabel}
        </span>
        <span className="text-err-fg">
          {" · "}
          {t("还没对上 Ptengine 的转化目标")}
        </span>
      </>
    );
  if (!g) return <span className="text-ink-3">{t("还没定")}</span>;
  return (
    <>
      <span className="font-medium text-ink" data-user-content>
        {g.label}
      </span>
      {g.via === "event" && (
        <span className="text-ink-3">
          {" · "}
          {t("对应 Ptengine 目标「{name}」", { name: g.ptengine.name || g.ptengine.id })}
        </span>
      )}
    </>
  );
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

/**
 * 确认卡正文（只读部分）：会话里与对话框里同一份。blockingSlot：对话框在阻止项下面放就地修复（会话里有阻止项时服务端不出卡）。
 */
export function PublishCard({ plan, blockingSlot }: { plan: AbPublishPlan; blockingSlot?: (b: AbPublishBlock) => ReactNode }) {
  const p = plan;
  const shown = p.summary.slice(0, 10);
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-publish-card={p.testId}>
      {p.resumeFrom && (
        <p className="m-0 rounded-xs bg-surface-2 px-2.5 py-1.5 text-caption text-ink-2" data-abtest-resume>
          {t("上次停在「{stage}」：从这一步接着做，前面做完的不会重做。", { stage: t(AB_STAGE_LABEL[p.resumeFrom]) })}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        <Row icon={<Layers />} title={t("页面会按两个版本的并集重新发布一次")}>
          {t("页面上会多出版本 B 要用的样式、图片和组件脚本；访客照常先看到原版，版本 B 由 Ptengine 在浏览器里换上。")}
        </Row>
        <Row icon={<SquareSplitHorizontal />} title={t("A/B 测试在 Ptengine 档案「{profile}」发布", { profile: p.profile.name })}>
          <span>{t("真实访客（全部访客）按比例分到两个版本：")}</span>
          <TrafficBar control={p.traffic.control} b={p.traffic.b} />
        </Row>
        <Row icon={<Target />} title={<span>{t("转化目标：")}{goalLine(p)}</span>} />
      </ul>
      {shown.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1" data-abtest-publish-changes>
          <span className="text-caption font-medium text-ink">{t("版本 B 改了 {n} 处", { n: p.changeCount })}</span>
          <ul className="m-0 flex flex-col gap-0.5 pl-4 text-caption text-ink-2">
            {shown.map((s, i) => (
              <li key={i} className="break-words" data-user-content>
                {s}
              </li>
            ))}
            {p.summary.length > shown.length && <li className="list-none text-ink-3">{t("还有 {n} 处", { n: p.summary.length - shown.length })}</li>}
          </ul>
        </div>
      )}
      <p className="m-0 text-caption text-ink-3">
        {t(AB_EFFECT_NOTE)}
        {p.url && (
          <>
            {" "}
            <span className="font-mono break-all text-ink-2" data-user-content>
              {p.url}
            </span>
          </>
        )}
      </p>
      {p.warnings.length > 0 && (
        <div className="flex min-w-0 gap-2 rounded-md bg-warn-surface px-2.5 py-2 text-caption text-warn-fg" data-abtest-publish-warnings>
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0">
            {p.warnings.map((w, i) => (
              <li key={i} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}
      {p.blocking.length > 0 && (
        <div role="alert" className="flex min-w-0 gap-2 rounded-md bg-err-surface px-2.5 py-2 text-caption text-err-fg" data-abtest-publish-blocking>
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <ul className="m-0 flex min-w-0 list-none flex-col gap-1.5 p-0">
            <li className="font-medium">{t("先处理这些才能发布：")}</li>
            {p.blocking.map((b, i) => (
              <li key={i} className="flex min-w-0 flex-col gap-1 break-words" data-block={b.code}>
                <span>{b.text}</span>
                {blockingSlot?.(b)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** 流量比例条：原版 / 版本 B 各占多少（文字在条外，窄处也读得到） */
function TrafficBar({ control, b }: { control: number; b: number }) {
  return (
    <span className="mt-1 flex min-w-0 flex-col gap-1" data-abtest-traffic={`${control}/${b}`}>
      <span aria-hidden className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
        <span className="h-full bg-ink-4" style={{ width: `${control}%` }} />
        <span className="h-full bg-accent-ink" style={{ width: `${b}%` }} />
      </span>
      <span className="flex flex-wrap justify-between gap-x-3 text-micro text-ink-3">
        <span>{t("原版 {n}%", { n: control })}</span>
        <span className="text-accent-ink">{t("版本 B {n}%", { n: b })}</span>
      </span>
    </span>
  );
}

/** 进度里每一步前面的圆点（PublishProgress）：做完打勾、进行中、失败、还没到 */
export const stepDot = (state: "done" | "current" | "failed" | "todo") =>
  cn(
    "flex size-4 shrink-0 items-center justify-center rounded-full border text-[10px] leading-none",
    state === "done" && "border-ok-mark bg-ok-mark text-ink-inverse",
    state === "current" && "border-accent-ink bg-surface text-accent-ink",
    state === "failed" && "border-err-fg bg-err-fg text-ink-inverse",
    state === "todo" && "border-divider bg-surface text-ink-3",
  );
