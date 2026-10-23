/**
 * 技能脚本缺环境变量（feat/skill-env）：run_skill_script 发现技能声明的变量没设置时不执行，工具结果里带结构化的下一步
 * （shared/ontology/step-next.ts 的 skill_env）。回答下面固定一行「「技能」需要环境变量 X、Y」+「填写」——认的是结构化的下一步，不看句子。
 * 「填写」就地打开抽屉（技能详情同一个 SkillEnvPanel，缺的变量排前面、直接打开输入框），不跳页；值只进技能的环境变量，不经过对话。
 * 都填好后这一行换成「已填好」+「继续」（替用户说一句接着做，Kumi 重新执行脚本，第一次带变量会出确认卡）。
 * 只挂在最后一轮、运行结束之后；不能发消息（查看者、分享页）时只有说明、没有按钮。
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "@/api";
import { Check, KeyRound, Play } from "lucide-react";
import { t } from "@/lib/i18n";
import { Drawer } from "@/components/Drawer";
import { Button } from "@/components/ui/button";
import { nextsInResult } from "../../../shared/ontology/step-next.ts";
import type { SkillEnvStatus } from "../../../shared/skill-env";
import { envVarSet, SkillEnvPanel } from "../connections/skills/SkillEnvPanel";
import type { Turn } from "./types";

/** skill 是标识；title 是显示名（SKILL.md 的一级标题，服务端给） */
export type SkillEnvGap = {
  skillId: string;
  skill: string;
  title: string;
  missing: string[];
};

/** 这一轮里因为缺环境变量没执行的技能脚本：按技能去重 */
export function skillEnvGapsOf(turn: Turn): SkillEnvGap[] {
  const out: SkillEnvGap[] = [];
  for (const i of turn.items) {
    if (i.type !== "steps") continue;
    for (const s of i.steps) {
      if (s.status !== "error" || s.result === undefined) continue;
      for (const n of nextsInResult(s.result)) {
        if (n.kind !== "skill_env") continue;
        const had = out.find((x) => x.skillId === n.skillId);
        if (had) had.missing = [...new Set([...had.missing, ...n.missing])];
        else
          out.push({
            skillId: n.skillId,
            skill: n.skill,
            title: n.title ?? n.skill,
            missing: [...n.missing],
          });
      }
    }
  }
  return out;
}

const BTN =
  "relative hit-area inline-flex max-w-full items-center gap-1.5 rounded-full border border-transparent bg-ink px-3 py-0.5 text-left text-ui break-words text-ink-inverse outline-none transition-colors duration-fast ease-standard hover:bg-ink/90 focus-visible:shadow-focus";

export function SkillEnvBar({
  gaps,
  onAsk,
}: {
  gaps: readonly SkillEnvGap[];
  onAsk?: (text: string) => void;
}) {
  if (!gaps.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {gaps.map((g) => (
        <GapRow key={g.skillId} gap={g} onAsk={onAsk} />
      ))}
    </div>
  );
}

function GapRow({
  gap,
  onAsk,
}: {
  gap: SkillEnvGap;
  onAsk?: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // 抽屉里读到 / 改完的状态：缺的变量都有值了就算填好（自己的或共用的）
  const [filled, setFilled] = useState(false);
  const onStatus = useCallback(
    (s: SkillEnvStatus) =>
      setFilled(
        gap.missing.every((n) =>
          s.vars.some((v) => v.name === n && envVarSet(v)),
        ),
      ),
    [gap.missing],
  );
  // 先读一次：别处已经填好了（回到这个对话、刷新）就直接给「继续」
  useEffect(() => {
    let live = true;
    api<SkillEnvStatus>(`/skills/${encodeURIComponent(gap.skillId)}/env`)
      .then((s) => live && onStatus(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [gap.skillId, onStatus]);
  const names = gap.missing.join(t("、"));
  const goOn = () => {
    setOpen(false);
    onAsk?.(t("{names} 已经填好了，继续", { names }));
  };
  return (
    <div
      data-skill-env-gap={gap.skillId}
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      <span
        data-skill-env-note
        className="min-w-0 text-ui break-words text-ink-2"
      >
        {filled
          ? t("「{skill}」需要的环境变量已填好", { skill: gap.title })
          : t("「{skill}」需要环境变量 {names}", { skill: gap.title, names })}
      </span>
      {onAsk &&
        (filled ? (
          <button
            type="button"
            data-skill-env-continue
            onClick={goOn}
            className={BTN}
          >
            <Play aria-hidden className="size-3.5 shrink-0" />
            <span>{t("继续")}</span>
          </button>
        ) : (
          <button
            type="button"
            data-skill-env-fill
            onClick={() => setOpen(true)}
            className={BTN}
          >
            <KeyRound aria-hidden className="size-3.5 shrink-0" />
            <span>{t("填写")}</span>
          </button>
        ))}
      {onAsk && (
        <Drawer
          open={open}
          onClose={() => setOpen(false)}
          eyebrow={t("环境变量")}
          title={gap.title}
          description={t(
            "填好后回到对话点「继续」，Kumi 会重新执行这个技能的脚本。",
          )}
          footer={
            filled ? (
              <Button onClick={goOn}>
                <Check />
                {t("填好了，继续")}
              </Button>
            ) : (
              <Button variant="secondary" onClick={() => setOpen(false)}>
                {t("关闭")}
              </Button>
            )
          }
        >
          {open && (
            <SkillEnvPanel
              skillId={gap.skillId}
              focus={gap.missing}
              onStatus={onStatus}
            />
          )}
        </Drawer>
      )}
    </div>
  );
}
