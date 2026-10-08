import { useState } from "react";
import { ChevronDown, ChevronRight, Shuffle } from "lucide-react";
import type { BodyProps } from "./props";
import { googleWidth } from "../../../../shared/channel-rules";
import { DeviceFrame, Warned, WarnIcon } from "./channel";
import { hostOf } from "../format";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/** Google 搜索广告（自适应搜索广告）：轮换展示一种标题 / 描述组合，下面列出全部素材与长度 */
export function GoogleAdBody({ card, warnAt }: BodyProps<"google_ad">) {
  const d = card.data;
  const [combo, setCombo] = useState(0);
  const [all, setAll] = useState(false);
  const h = (k: number) => d.headlines[(combo * 3 + k) % d.headlines.length];
  const desc = (k: number) => d.descriptions[(combo * 2 + k) % d.descriptions.length];
  const path = [hostOf(d.finalUrl), d.path1, d.path2].filter(Boolean).join(" › ");
  const hi = (k: number) => (combo * 3 + k) % d.headlines.length;
  const di = (k: number) => (combo * 2 + k) % d.descriptions.length;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <DeviceFrame device="desktop">
        <div className="flex flex-col gap-1 px-4 py-3">
          <span className="flex min-w-0 items-center gap-1.5 text-caption text-ink">
            <span className="font-semibold">{t("赞助")}</span>
            <span className="min-w-0 truncate text-ink-3" title={path}>{path}</span>
          </span>
          <span className="text-heading break-words text-accent-ink">
            {[0, 1, 2].map((k) => (
              <span key={k}>
                {k > 0 && " | "}
                <Warned w={warnAt?.(`headlines/${hi(k)}`)}>{h(k)}</Warned>
              </span>
            ))}
          </span>
          <span className="text-ui break-words text-ink-2">
            <Warned w={warnAt?.(`descriptions/${di(0)}`)}>{desc(0)}</Warned> <Warned w={warnAt?.(`descriptions/${di(1)}`)}>{desc(1)}</Warned>
          </span>
          {!!d.sitelinks?.length && (
            <span className="flex flex-wrap gap-x-3 text-ui text-accent-ink">
              {d.sitelinks.slice(0, 4).map((s) => (
                <span key={s.url + s.text} className="break-words">{s.text}</span>
              ))}
            </span>
          )}
        </div>
      </DeviceFrame>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" onClick={() => setCombo((c) => c + 1)}>
          <Shuffle />
          {t("换一种组合")}
        </Button>
        <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? <ChevronDown /> : <ChevronRight />}
          {t("全部素材（{h} 条标题、{d} 条描述）", { h: d.headlines.length, d: d.descriptions.length })}
        </Button>
      </div>
      {all && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(
            [
              ["headlines", t("标题"), d.headlines, 30],
              ["descriptions", t("描述"), d.descriptions, 90],
            ] as const
          ).map(([key, title, list, max]) => (
            <div key={key} className="flex min-w-0 flex-col gap-1">
              <span className="text-caption font-medium text-ink-3">{title}</span>
              <ol className="m-0 flex list-none flex-col gap-1 p-0">
                {list.map((s, i) => {
                  const w = warnAt?.(`${key}/${i}`);
                  return (
                    <li key={i} className="flex items-start gap-2 text-ui">
                      <span className="min-w-0 flex-1 break-words text-ink">{s}</span>
                      <span className={cn("shrink-0 text-caption tabular-nums", w ? "text-warn-fg" : "text-ink-4")}>
                        <WarnIcon w={w} /> {googleWidth(s)}/{max}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
