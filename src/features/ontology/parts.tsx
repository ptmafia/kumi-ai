import { useState, type ReactNode } from "react";
import { ChevronRight, Database, Radio } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/StatusPill";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { MARK_LABEL, MARK_TONE, statusOf, versionLabel, type Mark } from "./model";
import { fromMsg, phraseParts, type Phrase, type TextMsg } from "./readable";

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

/** 状态一行：发布状态 · 版本 · 数据怎么存（按实际内容：只实时查询 / 导入到 Kumi / 两种都有，contentModel.dataModeOf；不知道时不写） */
export function StatusLine({ v, dirty, empty, mode, extra, className }: { v: number; dirty: boolean; empty: boolean; mode?: { key: string | null; label: string; hint: string } | null; extra?: ReactNode; className?: string }) {
  const s = statusOf({ v, dirty, empty });
  return (
    <div data-ontology-status={s.key} className={cn("flex flex-wrap items-center gap-1.5", className)}>
      <StatusPill tone={s.tone}>{s.label}</StatusPill>
      {v > 0 && (
        <StatusPill tone="neutral" icon={null} className="font-mono" title={t("当前生效的版本")}>
          {versionLabel(v)}
        </StatusPill>
      )}
      {mode?.label && (
        <span className="inline-flex" data-ontology-data-mode={mode.key}>
          <StatusPill tone="info" icon={mode.key === "stored" ? Database : Radio} title={mode.hint}>
            {mode.label}
          </StatusPill>
        </span>
      )}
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

/**
 * 概览下半部分「管理」里的一行（计划 M2-9 第 1 条）：标题 + 一句现状（收起时也看得见），右边是这一项的按钮；
 * 点标题展开细节。低频的管理功能（设置、检查变化、分组规则、同意、版本）都收在这里，不压过上面的主行动区。
 * 要人处理时（tone="warn"）现状写成提醒色，并默认展开。open / onOpenChange 可以由外面控制（例如检查完自动展开结果）。
 */
export function ManageRow({
  title,
  status,
  tone = "neutral",
  actions,
  open: controlled,
  onOpenChange,
  defaultOpen = false,
  children,
  ...rest
}: {
  title: string;
  status?: ReactNode;
  tone?: "neutral" | "warn";
  actions?: ReactNode;
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
  defaultOpen?: boolean;
  children?: ReactNode;
} & Record<`data-${string}`, string | boolean | undefined>) {
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOwn(v));
  const body = !!children;
  return (
    <section className="border-b border-divider last:border-b-0" data-ontology-manage-row data-open={open && body ? "true" : "false"} {...rest}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <button
          type="button"
          aria-expanded={body ? open : undefined}
          disabled={!body}
          onClick={() => setOpen(!open)}
          className="relative hit-area -mx-1 flex min-w-0 flex-[1_1_14rem] items-start gap-2 rounded-md px-1 py-0.5 text-left outline-none focus-visible:shadow-focus disabled:cursor-default"
        >
          <ChevronRight aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-ink-3 transition-transform duration-fast", open && body && "rotate-90", !body && "invisible")} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <h3 className="m-0 text-ui font-semibold text-ink">{title}</h3>
            {status && <span className={cn("text-caption", tone === "warn" ? "text-warn-fg" : "text-ink-3")}>{status}</span>}
          </span>
        </button>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {open && body && <div className="flex flex-col gap-3 px-4 pb-4 sm:pl-10">{children}</div>}
    </section>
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

/** 一句「人话」（readable.ts 的 Phrase）：模板按界面语言翻译，夹在里面的名字标成用户内容 */
export function Say({ p, className }: { p: Phrase; className?: string }) {
  return (
    <span className={className}>
      {phraseParts(p).map((x, i) =>
        x.user ? (
          <span key={i} data-user-content>
            {x.text}
          </span>
        ) : (
          x.text
        ),
      )}
    </span>
  );
}

/**
 * 「技术细节」折叠区（计划 §F.1）：标识、表达式、键、JSON Pointer 这些给搭建的人和 Agent 看的东西，放在抽屉底部，默认收起。
 * rows：标签 → 值（值是等宽的标识或表达式）。
 */
export function TechDetails({ rows, children, className }: { rows?: { label: string; value: ReactNode }[]; children?: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const shown = (rows ?? []).filter((r) => r.value !== null && r.value !== undefined && r.value !== "");
  if (!shown.length && !children) return null;
  return (
    <section className={cn("flex flex-col gap-2", className)} data-ontology-tech>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="relative hit-area -ml-1 inline-flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-caption text-ink-3 outline-none hover:text-ink-2 focus-visible:shadow-focus"
      >
        <ChevronRight aria-hidden className={cn("size-3.5 transition-transform duration-fast", open && "rotate-90")} />
        {t("技术细节")}
      </button>
      {open && (
        <div className="flex flex-col gap-3 rounded-md bg-surface-2 px-3 py-2.5">
          <p className="m-0 text-caption text-ink-3">{t("给搭建本体的人和 Kumi 看的标识与写法；日常使用不用管。")}</p>
          {shown.length > 0 && (
            <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-caption">
              {shown.map((r) => (
                <div key={r.label} className="contents">
                  <dt className="text-ink-3">{r.label}</dt>
                  <dd className="m-0 min-w-0 text-ink-2">{typeof r.value === "string" ? <Code>{r.value}</Code> : r.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {children}
        </div>
      )}
    </section>
  );
}

/** 落库的结构化句子（TextMsg，N9a-2）：按当前界面语言显示，切换语言后跟着变 */
export function SayMsg({ m, className }: { m: TextMsg; className?: string }) {
  return <Say p={fromMsg(m)} className={className} />;
}
