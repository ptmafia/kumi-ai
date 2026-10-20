/**
 * 能读不能改（fix/pause-readonly，r15 修复后复测第 3、4 项）：这一轮的本体动作（暂停、改预算……）因为集成里还没有写动作被服务端拦下时，
 * 回答下面固定一行「「Meta 广告」现在只能读，还不能暂停广告活动」+「开启写权限」。
 * 认的是工具结果里结构化的下一步（add_actions 且 write，shared/ontology/step-next.ts），不看句子；以前只在折叠的步骤详情里有按钮。
 * 「开启写权限」在这个对话里替用户说一句话：改集成本来就在对话里做（start_build），补上写动作保存时照旧要人确认、发布要人点。
 * 只挂在最后一轮、运行结束之后；不能发消息（查看者、分享页）时只有说明、没有按钮。
 */
import { LockOpen } from "lucide-react";
import { t } from "@/lib/i18n";
import { nextsInResult } from "../../../shared/ontology/step-next.ts";
import type { Turn } from "./types";

export type WriteGap = { integrationId: string; name: string; actionTitle: string };

/** 这一轮里因为缺写动作被拦下的本体动作：按集成去重 */
export function writeGapsOf(turn: Turn): WriteGap[] {
  const out: WriteGap[] = [];
  for (const i of turn.items) {
    if (i.type !== "steps") continue;
    for (const s of i.steps) {
      if (s.kind !== "ontology" || s.status !== "error" || s.result === undefined) continue;
      for (const n of nextsInResult(s.result)) {
        if (n.kind !== "add_actions" || n.write !== true || out.some((x) => x.integrationId === n.integrationId)) continue;
        out.push({ integrationId: n.integrationId, name: n.name || n.integration, actionTitle: n.actionTitle ?? "" });
      }
    }
  }
  return out;
}

/** 「开启写权限」替用户说的话 */
export function writeGapPrompt(g: WriteGap): string {
  return g.actionTitle ? t("帮我给「{name}」开启写权限，好能{action}", { name: g.name, action: g.actionTitle }) : t("帮我给「{name}」开启写权限", { name: g.name });
}

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border border-transparent bg-ink px-3 py-0.5 text-left text-ui break-words text-ink-inverse outline-none transition-colors duration-fast ease-standard hover:bg-ink/90 focus-visible:shadow-focus";

export function WriteGapBar({ gaps, onAsk }: { gaps: readonly WriteGap[]; onAsk?: (text: string) => void }) {
  if (!gaps.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {gaps.map((g) => (
        <div key={g.integrationId} data-write-gap={g.integrationId} className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span data-write-gap-note className="min-w-0 text-ui break-words text-ink-2">
            {g.actionTitle ? t("「{name}」现在只能读，还不能{action}", { name: g.name, action: g.actionTitle }) : t("「{name}」现在只能读，还不能改", { name: g.name })}
          </span>
          {onAsk && (
            <button type="button" data-write-gap-enable onClick={() => onAsk(writeGapPrompt(g))} className={BTN}>
              <LockOpen aria-hidden className="size-3.5 shrink-0" />
              <span>{t("开启写权限")}</span>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
