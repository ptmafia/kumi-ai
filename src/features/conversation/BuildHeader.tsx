import { useState } from "react";
import { CircleCheck, CirclePause, ListChecks } from "lucide-react";
import { toast } from "sonner";
import type { SessionBuild } from "../../../shared/types";
import { post } from "@/api";
import { StatusPill } from "@/components/StatusPill";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { locale, t } from "@/lib/i18n";
import { buildProgressText } from "../../../shared/ontology/build/progress.ts";
import type { BuildProgressView } from "./buildProgress";
import { buildBadge } from "./buildBadge";

/**
 * 搭建页头（单一主助手设计 §4.2、效果图 04 / 05）：标题旁的小标签「正在搭建本体 · 第 2/5 步」「本体已发布 · 5/5」，
 * 进行中时右侧一个小号次级按钮「结束搭建」。标签不换行，窄屏时由页头把这一行放到第二行（标题照常截断，右侧按钮不被挤出去）。
 * 本体搭建时点开标签看细的进度（「第 6 步 · 口径 · 已决定 12 / 约 22」与暂定项）。
 */
export function BuildHeader({
  sessionId,
  build,
  progress,
  canEdit,
  onChange,
}: {
  sessionId: string;
  build: SessionBuild | null | undefined;
  /** 会话里最近一次 update_build_progress / get_ontology 的结构化进度（本体搭建时点开标签显示） */
  progress?: BuildProgressView | null;
  canEdit: boolean;
  /** 结束搭建后：新的会话标记 */
  onChange: (b: SessionBuild | null) => void;
}) {
  const [ending, setEnding] = useState(false);
  const badge = buildBadge(build);
  if (!badge) return null;
  const detail = build?.active && build.kind === "ontology" && progress ? buildProgressText(progress, locale()) : null;
  const pill = (
    // 名字长（「正在接入 Shopify 海外旗舰店（日本站…）」）时标签自己省略、悬停看全文，不把「结束搭建」挤出窗口（420 宽走查）
    // 动作与名字分两段（UX 审查 #9）：动作不截断；名字截断、悬停看全文
    // 暂停（运行被停止或失败）：中性色 + 暂停图标，悬停与读屏都给「搭建已暂停，发消息接着搭」
    <StatusPill tone={badge.tone} icon={badge.tone === "ok" ? CircleCheck : badge.tone === "neutral" ? CirclePause : ListChecks} title={badge.hint ? `${badge.text}\n${badge.hint}` : badge.text} className="max-w-full min-w-0 shrink whitespace-nowrap sm:max-w-80">
      <span className={badge.name ? "shrink-0" : "min-w-0 truncate"} data-build-action>
        {badge.action}
      </span>
      {badge.name && (
        <span className="min-w-0 truncate" data-build-name title={badge.name}>
          {badge.name}
        </span>
      )}
      {badge.hint && <span className="sr-only">{` · ${badge.hint}`}</span>}
    </StatusPill>
  );
  /** 结束后提示里给「接着搭」：回到同一种搭建、同一个对象（步数由 Kumi 接着记），选错了点一下就撤回 */
  const resume = (b: SessionBuild) => {
    post<{ build: SessionBuild }>(`/sessions/${sessionId}/build/start`, { kind: b.kind, ...(b.target ? { target: b.target } : {}) })
      .then((r) => onChange(r.build))
      .catch((e) => toast.error(t("没能回到搭建：{message}", { message: (e as Error).message })));
  };
  const end = async () => {
    if (!build) return;
    const was = build;
    setEnding(true);
    try {
      const r = await post<{ build: SessionBuild | null }>(`/sessions/${sessionId}/build/end`, {});
      onChange(r.build);
      toast.success(t("已结束搭建，接下来是日常问答"), { action: { label: t("接着搭"), onClick: () => resume(was) } });
    } catch (e) {
      toast.error(t("没能结束搭建：{message}", { message: (e as Error).message }));
    } finally {
      setEnding(false);
    }
  };
  return (
    <div data-build-header className="flex min-w-0 shrink-0 items-center gap-1.5 max-sm:order-2 max-sm:basis-full">
      {detail ? (
        <Popover>
          <PopoverTrigger asChild>
            <button type="button" data-build-badge title={[detail.line, detail.pending].filter(Boolean).join("\n")} className="relative hit-area flex min-w-0 items-center rounded-full outline-none focus-visible:shadow-focus">
              {pill}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" data-build-progress-full className="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-1">
            <p className="m-0 text-ui break-words text-ink">{detail.line}</p>
            {detail.pending && <p className="m-0 text-caption break-words text-warn-fg">{detail.pending}</p>}
          </PopoverContent>
        </Popover>
      ) : (
        <span data-build-badge className="flex min-w-0">
          {pill}
        </span>
      )}
      {badge.canEnd && canEdit && (
        <Button variant="secondary" size="sm" data-build-end className="h-6 shrink-0 px-2" disabled={ending} title={t("退出搭建，回到日常问答；之后在输入框「+」里还能再选")} onClick={() => void end()}>
          {ending ? t("结束中…") : (badge.endLabel ?? t("结束搭建"))}
        </Button>
      )}
    </div>
  );
}
