/**
 * 诞生记录（孵化你的 Kumi 的小结卡，server/onboarding/hatch.ts birthRecord）：「{名字} 从 0 到 1 用了 m 分 s 秒」，
 * 按时间顺序列出长出来的资产（每项点开到资产库或对应页面；示例的写「（示例）」），下面最多 2 条「还能长出来的」，点了就在这段对话里接着做。
 * 留在「开始使用 Kumi」这段对话里，随时能回看。不庆祝，只交代清楚现在有什么。
 */
import { useId } from "react";
import { ChevronRight } from "lucide-react";
import { t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import type { Route } from "@/app/routes";
import { msg } from "../../../shared/i18n/index.ts";
import type { BirthItem, BirthRecord, BirthRoute } from "../../../shared/hatch";
import { formatHatchTime, offsetText } from "@/features/hatch/model";
import type { OnboardingApi } from "./OnboardingContext";
import { Chip, ChipRow } from "./Chips";

const KIND: Record<BirthItem["kind"], string> = { ui: msg("hatch::界面"), connection: msg("hatch::连接"), ontology: msg("hatch::本体"), answer: msg("第一个答案"), rule: msg("hatch::自动规则") };

function routeOf(r: BirthRoute): Route | null {
  switch (r.name) {
    case "asset":
      return { name: "asset", assetId: r.assetId };
    case "connection":
      return { name: "connections", tab: "integrations", id: r.id };
    case "ontologyCore":
      return { name: "ontologyCore" };
    case "rule":
      return { name: "ontologyScene", id: r.ontologyId, rules: r.ruleId };
    case "answer":
      return null;
  }
}

/** 第一个答案就在这段对话里：滚过去并把焦点放上去 */
function openAnswer() {
  const el = [...document.querySelectorAll<HTMLElement>("[data-onboarding-answer]")].at(-1);
  if (!el) return;
  el.tabIndex = -1;
  el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  el.focus({ preventScroll: true });
}

export function BirthCard({ birth, text, ob, onAsk }: { birth: BirthRecord; text: string; ob: OnboardingApi | null; onAsk?: (text: string) => void }) {
  // 同一段对话里可能有两张（回到接数据后重写一份）：标题 id 不能重复
  const titleId = useId();
  return (
    <section data-hatch-birth aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border-soft bg-surface px-4 py-3">
      <h3 id={titleId} className="m-0 font-serif text-title font-medium text-ink">
        {t("hatch::{name} 从 0 到 1 用了 {time}", { name: birth.name, time: formatHatchTime(birth.ms) })}
      </h3>
      <div className="flex flex-col gap-1">
        <p className="m-0 text-micro font-medium text-ink-3">{t("hatch::长出来的")}</p>
        <ol className="m-0 flex list-none flex-col gap-1 p-0">
          {birth.items.map((item) => {
            const route = routeOf(item.route);
            return (
              <li key={`${item.kind}:${item.at}`} data-birth-item={item.kind}>
                <button
                  type="button"
                  onClick={() => (route ? go(route) : openAnswer())}
                  className="flex w-full min-w-0 items-center gap-3 rounded-lg bg-surface-2 px-3 py-2 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus"
                >
                  {/* 窄时类别在上一行，宽时左边一列 */}
                  <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
                    <span className="shrink-0 text-caption text-ink-3 sm:w-32">{t(KIND[item.kind])}</span>
                    <span className="line-clamp-2 min-w-0 flex-1 text-ui font-medium break-words text-ink">
                      {item.label}
                      {item.sample && <span className="font-normal text-ink-3">{t("hatch::（示例）")}</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-micro text-ink-4 tabular-nums">{offsetText(item.at - birth.start)}</span>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-4" />
                </button>
              </li>
            );
          })}
        </ol>
      </div>
      {text && <p className="m-0 text-caption break-words text-ink-2">{text}</p>}
      {birth.next.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-micro font-medium text-ink-3">{t("hatch::还能长出来的")}</p>
          <ChipRow label={t("hatch::还能长出来的")}>
            {birth.next.map((n) => (
              <Chip
                key={n.label}
                label={n.label}
                busy={ob?.busy === "resume" && !!n.resume}
                disabled={!ob || !!ob.busy || !ob.canSend}
                onClick={() => (n.resume ? void ob?.act({ step: "connect", choice: "resume" }, "resume") : n.send && onAsk?.(n.send))}
              />
            ))}
          </ChipRow>
        </div>
      )}
    </section>
  );
}
