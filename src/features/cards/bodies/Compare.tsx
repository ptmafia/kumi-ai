import { useState } from "react";
import { MessageSquarePlus, Star } from "lucide-react";
import type { BodyProps } from "./props";
import { toggleSelected } from "./props";
import { CardImage } from "../CardImage";
import { MarkdownBody } from "@/features/conversation/Messages";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { CARD_ACTION_COMMENT_MAX } from "../../../../shared/card-action";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

/**
 * 多版本对比（选稿）：两列网格，正文列宽 < 560 时单列；每项可以选中、打星、写批注；正文超过 8 行折叠。
 */
export function CompareBody({ card, state, setState, readOnly }: BodyProps<"compare">) {
  const d = card.data;
  const single = (d.select ?? "single") === "single";
  return (
    <div className="@container min-w-0">
      <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 @min-[560px]:grid-cols-2">
        {d.items.map((item) => (
          <CompareItem key={item.id} item={item} stars={d.score === "stars"} single={single} state={state} setState={setState} readOnly={readOnly} />
        ))}
      </ul>
    </div>
  );
}

function CompareItem({
  item,
  stars,
  single,
  state,
  setState,
  readOnly,
}: {
  item: BodyProps<"compare">["card"]["data"]["items"][number];
  stars: boolean;
  single: boolean;
  state: BodyProps["state"];
  setState: BodyProps["setState"];
  readOnly: boolean;
}) {
  const on = !!state.selected?.includes(item.id);
  const [expanded, setExpanded] = useState(false);
  const long = item.body.split("\n").length > 8 || item.body.length > 360;
  const comment = state.comments?.[item.id];
  const [commenting, setCommenting] = useState(false);
  const score = state.scores?.[item.id] ?? 0;
  return (
    <li className={cn("flex min-w-0 flex-col gap-2 rounded-md border bg-surface px-3 py-2.5 transition-colors duration-fast", on ? "border-ink" : "border-border-soft")}>
      <div className="flex items-start gap-2">
        {!readOnly && (
          <Checkbox
            checked={on}
            aria-label={t("选择「{name}」", { name: item.title })}
            onCheckedChange={() => setState((s) => toggleSelected(s, item.id, single))}
            className={cn("mt-0.5", single && "rounded-full")}
          />
        )}
        <h4 className="m-0 min-w-0 flex-1 break-words text-ui font-semibold text-ink">{item.title}</h4>
      </div>
      {item.image && <CardImage image={item.image} alt={item.title} className="aspect-video w-full rounded-md" />}
      <div className={cn("min-w-0 break-words text-ui", long && !expanded && "line-clamp-[8]")}>
        <MarkdownBody markdown={item.body} />
      </div>
      {long && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setExpanded(!expanded)}>
          {expanded ? t("收起") : t("展开全文")}
        </Button>
      )}
      {!!item.meta?.length && (
        <dl className="m-0 flex flex-wrap gap-x-3 gap-y-0.5 text-caption">
          {item.meta.map((m) => (
            <div key={m.label} className="flex min-w-0 gap-1">
              <dt className="text-ink-3">{m.label}</dt>
              <dd className="m-0 break-words text-ink-2">{m.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!item.tags?.length && (
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
          {item.tags.map((tag) => (
            <li key={tag} className="rounded-xs bg-surface-2 px-1.5 text-caption break-words text-ink-2">
              {tag}
            </li>
          ))}
        </ul>
      )}
      {(stars || !readOnly) && (
        <div className="flex flex-wrap items-center gap-2">
          {stars && (
            <div role="radiogroup" aria-label={t("给「{name}」打分", { name: item.title })} className="flex items-center">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={score === n}
                  aria-label={t("{n} 星", { n })}
                  disabled={readOnly}
                  onClick={() => setState((s) => ({ ...s, scores: { ...s.scores, [item.id]: score === n ? 0 : n } }))}
                  className="relative hit-area rounded-xs p-0.5 text-ink-4 outline-none transition-colors duration-fast hover:text-warn-fg focus-visible:shadow-focus disabled:pointer-events-none"
                >
                  <Star aria-hidden className={cn("size-4", n <= score && "fill-current text-warn-fg")} />
                </button>
              ))}
            </div>
          )}
          {!readOnly && !commenting && !comment && (
            <Button variant="ghost" size="sm" onClick={() => setCommenting(true)}>
              <MessageSquarePlus />
              {t("写批注")}
            </Button>
          )}
        </div>
      )}
      {!readOnly && (commenting || comment) && (
        <Textarea
          rows={2}
          maxLength={CARD_ACTION_COMMENT_MAX}
          autoFocus={commenting && !comment}
          aria-label={t("对「{name}」的批注", { name: item.title })}
          placeholder={t("批注会随按钮一起发给 Agent")}
          value={comment ?? ""}
          onChange={(e) => setState((s) => ({ ...s, comments: { ...s.comments, [item.id]: e.target.value } }))}
        />
      )}
    </li>
  );
}
