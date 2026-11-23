// A/B 测试收尾的确认卡（计划 2026-11-22-ptengine-native Task 24；设计 §4.4、§4.6；docs/CARDS.md「A/B 测试收尾的确认卡」）：推全版本 B、保留原版并结束、删除测试。
// 正文：会话里 Agent 的 abtest_promote / abtest_keep_original / abtest_delete 确认卡（PreviewPanel，只读；MCP Apps 的确认卡也打包它，所以这里不引接口与对话框）
// 与测试面板上的对话框（EndDialogs.tsx）是同一份。推全卡写明三件事：版本 B 写成页面的新修订并重新发布；Ptengine 里这个测试停止投放；结论写进本体。界面只叫「A/B 测试 / 测试」。
import type { ReactNode } from "react";
import { CircleAlert, FileUp, Globe, NotebookPen, RotateCcw, Square, Trash2, TriangleAlert, Trophy } from "lucide-react";
import { t } from "@/lib/i18n";
import type { AbDeletePlan, AbKeepPlan, AbPromotePlan, AbResultNumbers } from "../../../shared/abtests/promote.ts";

export function promoteCardSummary(p: Pick<AbPromotePlan, "name" | "resumeFrom"> | null): { title: string; confirm: string } {
  if (p?.resumeFrom) return { title: t("接着推全 A/B 测试「{name}」", { name: p.name }), confirm: t("接着推全") };
  return { title: p?.name ? t("推全 A/B 测试「{name}」的版本 B", { name: p.name }) : t("推全版本 B"), confirm: t("推全版本 B") };
}
export function keepCardSummary(p: Pick<AbKeepPlan, "name" | "resumeFrom"> | null): { title: string; confirm: string } {
  if (p?.resumeFrom) return { title: t("接着结束 A/B 测试「{name}」", { name: p.name }), confirm: t("接着结束") };
  return { title: p?.name ? t("保留原版并结束 A/B 测试「{name}」", { name: p.name }) : t("保留原版并结束"), confirm: t("保留原版并结束") };
}
export function deleteCardSummary(p: Pick<AbDeletePlan, "name"> | null): { title: string; confirm: string } {
  return { title: p?.name ? t("删除 A/B 测试「{name}」", { name: p.name }) : t("删除 A/B 测试"), confirm: t("删除测试") };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number) => {
  const n = Math.round(x * 100);
  return n > 0 ? `+${n}%` : n < 0 ? `−${Math.abs(n)}%` : "±0%";
};

/** 判胜数一行：「版本 B 胜出 · 胜率 97% · 达成率 +12%」；还没判出时写领先的是谁 */
export function resultLine(r: AbResultNumbers): string {
  const parts: string[] = [];
  if (r.winner === "b") parts.push(t("abtest-conclusion::版本 B 胜出"));
  else if (r.winner === "control") parts.push(t("abtest-conclusion::原版胜出"));
  else parts.push(r.leader === "b" ? t("还没判出胜者（版本 B 领先）") : r.leader === "control" ? t("还没判出胜者（原版领先）") : t("abtest-conclusion::未判出胜者"));
  if (r.winRate != null) parts.push(t("胜率 {rate}", { rate: pct(r.winRate) }));
  if (r.uplift != null) parts.push(t("版本 B 达成率 {uplift}", { uplift: signed(r.uplift) }));
  if (r.days != null) parts.push(t("测了 {n} 天", { n: r.days }));
  return parts.join(" · ");
}

function Row({ icon, title, children }: { icon: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex min-w-0 gap-2.5">
      <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-xs bg-surface-2 text-ink-2 [&>svg]:size-3.5">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-caption font-medium break-words text-ink">{title}</span>
        {children && <div className="text-caption break-words text-ink-3">{children}</div>}
      </div>
    </li>
  );
}

function Notes({ blocking, warnings }: { blocking: { code: string; text: string }[]; warnings: string[] }) {
  return (
    <>
      {blocking.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 rounded-xs bg-err-surface p-2.5" data-abtest-end-blocking>
          {blocking.map((b) => (
            <li key={b.code} className="flex min-w-0 items-start gap-2 text-caption text-err-fg">
              <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">{b.text}</span>
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 rounded-xs border border-warn-border bg-warn-surface p-2.5" data-abtest-end-warnings>
          {warnings.map((w) => (
            <li key={w} className="flex min-w-0 items-start gap-2 text-caption text-ink">
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />
              <span className="min-w-0 break-words">{w}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Result({ r }: { r: AbResultNumbers }) {
  const won = r.winner != null;
  return (
    <p className={won ? "m-0 flex items-start gap-2 rounded-xs bg-ok-bg px-2.5 py-2 text-caption text-ok-fg" : "m-0 flex items-start gap-2 rounded-xs bg-surface-2 px-2.5 py-2 text-caption text-ink-2"} data-abtest-end-result={r.winner ?? "none"}>
      <Trophy aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 break-words tabular-nums">{resultLine(r)}</span>
    </p>
  );
}

const Conclusion = ({ sentence }: { sentence: string }) => (
  <Row icon={<NotebookPen />} title={t("结论写进本体")}>
    <span className="block text-ink-2" data-user-content data-abtest-end-sentence>
      {sentence}
    </span>
    <span className="mt-0.5 block">{t("以后做企划、改落地页、提新的测试假设时，Kumi 会按页面、商品和改的区块查到这条。")}</span>
  </Row>
);

/** 推全版本 B 的确认卡正文：三件事 */
export function PromoteCard({ plan }: { plan: AbPromotePlan }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-promote-card={plan.testId}>
      <Notes blocking={plan.blocking} warnings={plan.warnings} />
      <Result r={plan.result} />
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        <Row icon={<FileUp />} title={t("版本 B 写成页面的新修订并重新发布")}>
          <span className="block">{t("落地页「{page}」线上第 {v} 版 → 新的一版（就是版本 B）。之后访客直接拿到版本 B 的页面，不再靠浏览器里叠改动，没有闪烁。", { page: plan.page.name, v: plan.fromVersion })}</span>
          {plan.summary.length > 0 && (
            <ul className="m-0 mt-1 flex list-disc flex-col gap-0.5 pl-4 text-ink-2" data-abtest-promote-summary>
              {plan.summary.slice(0, 6).map((s) => (
                <li key={s} className="break-words" data-user-content>
                  {s}
                </li>
              ))}
            </ul>
          )}
          <span className="mt-1 flex items-center gap-1">
            <RotateCcw aria-hidden className="size-3 shrink-0" />
            {t("页面这笔修订可以撤回：撤回会再发布原版，测试不会重新开始。")}
          </span>
        </Row>
        <Row icon={<Square />} title={t("Ptengine 里这个测试停止投放")}>
          {t("先让所有访客都看到版本 B，等新页面在各地生效（约 5 分钟）后停掉；测试的数据都留着。")}
        </Row>
        <Conclusion sentence={plan.sentence} />
      </ol>
      <p className="m-0 flex min-w-0 items-center gap-1.5 text-micro text-ink-3">
        <Globe aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">
          {t("Ptengine 档案「{name}」", { name: plan.profile.name })}
          {plan.url && <span data-user-content> · {plan.url}</span>}
        </span>
      </p>
    </div>
  );
}

/** 保留原版并结束的确认卡正文 */
export function KeepCard({ plan }: { plan: AbKeepPlan }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-keep-card={plan.testId}>
      <Notes blocking={plan.blocking} warnings={plan.warnings} />
      <Result r={plan.result} />
      <ol className="m-0 flex list-none flex-col gap-3 p-0">
        <Row icon={<Square />} title={t("Ptengine 里这个测试停止投放")}>
          {t("访客不再被分到版本 B；测试的数据都留着。")}
        </Row>
        <Row icon={<FileUp />} title={t("页面恢复成只有原版")}>
          {t("落地页「{page}」按单个版本重新部署一次，和没做测试时一样。", { page: plan.page.name })}
        </Row>
        <Conclusion sentence={plan.sentence} />
      </ol>
      <p className="m-0 flex min-w-0 items-center gap-1.5 text-micro text-ink-3">
        <Globe aria-hidden className="size-3 shrink-0" />
        <span className="min-w-0 truncate">{t("Ptengine 档案「{name}」", { name: plan.profile.name })}</span>
      </p>
    </div>
  );
}

/** 删除测试的确认卡正文（不可逆） */
export function DeleteCard({ plan }: { plan: AbDeletePlan }) {
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-md border border-divider bg-surface p-3" data-abtest-delete-card={plan.testId}>
      <Notes blocking={plan.blocking} warnings={[]} />
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        <Row icon={<Trash2 />} title={t("删掉这个 A/B 测试和它的版本 B")}>
          {t("不进回收站，删了找不回来。")}
        </Row>
        {plan.remote && (
          <Row icon={<Square />} title={t("Ptengine 里这条测试记录随后删除")}>
            {t("Kumi 这边马上删；Ptengine 里的记录在后台删（暂时删不掉会自动再试），之后在 Ptengine 里也看不到这个测试和它的报告了。")}
          </Row>
        )}
        {plan.conclusion && (
          <Row icon={<NotebookPen />} title={t("写进本体的结论一起删掉")}>
            {t("以后做企划、提新假设时查不到这条结论了。")}
          </Row>
        )}
        {plan.page && (
          <Row icon={<Globe />} title={t("落地页「{page}」不受影响", { page: plan.page.name })}>
            {t("线上照常显示现在的版本。")}
          </Row>
        )}
      </ul>
    </div>
  );
}
