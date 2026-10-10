import type { ReactNode } from "react";
import { Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { MARK_LABEL, MARK_TONE, dataModeLabel, statusOf, versionLabel, type Mark } from "./model";

/** 加载失败：原因 + 重试 */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
      <span className="min-w-0 flex-1">{t("加载失败：{error}", { error: message })}</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        {t("重试")}
      </Button>
    </div>
  );
}

/** 状态一行：发布状态 · 版本 · 数据状态（只实时查询） */
export function StatusLine({ v, dirty, empty, extra, className }: { v: number; dirty: boolean; empty: boolean; extra?: ReactNode; className?: string }) {
  const s = statusOf({ v, dirty, empty });
  return (
    <div data-ontology-status={s.key} className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <StatusPill tone={s.tone}>{s.label}</StatusPill>
      {v > 0 && (
        <StatusPill tone="neutral" icon={null} className="font-mono" title={t("当前生效的版本")}>
          {versionLabel(v)}
        </StatusPill>
      )}
      <StatusPill tone="info" icon={Radio} title={t("同意存储数据之前，来自集成的数据每次实时查询，不保存")}>
        {dataModeLabel()}
      </StatusPill>
      {extra}
    </div>
  );
}

/** 草稿差异的标记：新增 / 修改 / 删除 */
export function MarkPill({ mark }: { mark: Mark | undefined }) {
  if (!mark) return null;
  return (
    <StatusPill tone={MARK_TONE[mark]} icon={null} className="shrink-0" title={t("和已发布的版本相比")}>
      {MARK_LABEL[mark]}
    </StatusPill>
  );
}

/** 页签里的小节标题 + 说明 */
export function SectionHead({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
      <div className="min-w-0 flex-[1_1_16rem]">
        <h2 className="m-0 text-ui font-semibold text-ink">{title}</h2>
        {description && <p className="m-0 mt-0.5 text-caption text-ink-3">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** 等宽的名字（类型名、属性名、表达式） */
export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn("rounded-xs bg-surface-2 px-1 font-mono text-caption text-ink-2 break-all", className)}>{children}</code>;
}

/**
 * 译文里夹着用户写的名字（类型标题、关系名）：名字包进 data-user-content，英文界面的走查不把它当成没翻译的中文。
 * 用法：<UserText source="新建{type}" params={{ type: "营销活动" }} />（source 用 msg 字面量写在调用处）。
 */
export function UserText({ source, params }: { source: string; params: Record<string, string | number> }) {
  const marks: Record<string, string> = {};
  for (const k of Object.keys(params)) marks[k] = `\u0000${k}\u0000`;
  const parts = t(source, marks).split("\u0000");
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} data-user-content>
            {String(params[p] ?? "")}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}
