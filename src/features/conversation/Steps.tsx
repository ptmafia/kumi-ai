import { createContext, memo, useContext, useState, type ReactNode } from "react";
import { Check, ChevronRight, Minus, X } from "lucide-react";
import { JsonView } from "@/components/JsonView";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { summarizeSteps } from "./model";
import { parseHttpFailure, stepSummary } from "./stepSummary";
import { stepAssetHref, stepAssets } from "./references";
import type { Step, StepStatus } from "./types";
import { joinList, t } from "@/lib/i18n";
import { NextButton } from "@/features/ontology/ProblemNote";
import { nextsInResult } from "../../../shared/ontology/step-next.ts";

export const DOT = "inline-flex size-4 shrink-0 items-center justify-center rounded-full [&>svg]:size-2.5";
const STATUS_TEXT: Record<StepStatus, string> = { running: t("进行中"), done: t("完成"), error: t("失败"), awaiting: t("等待确认"), stopped: t("未完成") };

/** neutral：收起的步骤组摘要用——有步骤失败也不标红（失败标记只在展开后的那一步上），只用灰色的完成标记 */
export function StatusDot({ status, neutral = false }: { status: StepStatus; neutral?: boolean }) {
  // 运行中是一个静态的小点：「在做什么、多久了」写在署名后面的状态行里，全屏只有那一处在动（docs/ui-patterns.md「运行中与等待」）
  if (status === "running")
    return (
      <span className={DOT} role="img" aria-label={STATUS_TEXT.running}>
        <span className="size-1.5 rounded-full bg-ink-3" />
      </span>
    );
  const cls = {
    done: "bg-ok-bg text-ok-fg",
    error: "bg-err-bg text-err-fg",
    awaiting: "bg-warn-bg text-warn-fg",
    stopped: "bg-neutral-bg text-neutral-fg",
  }[status];
  if (neutral)
    return (
      <span className={cn(DOT, "bg-neutral-bg text-neutral-fg")} role="img" aria-label={STATUS_TEXT.done}>
        <Check strokeWidth={3} />
      </span>
    );
  return (
    <span className={cn(DOT, cls)} role="img" aria-label={STATUS_TEXT[status]}>
      {status === "done" ? <Check strokeWidth={3} /> : status === "error" ? <X strokeWidth={3} /> : status === "awaiting" ? <span className="text-micro font-bold">!</span> : <Minus strokeWidth={3} />}
    </span>
  );
}

/** 技能脚本的「技能 / 路径」用等宽字；MCP 工具已经写成「服务名 · 工具名」的人话，不用等宽 */
const MONO = new Set(["script"]);

/**
 * 一个步骤：标题行点开后先一句人话摘要（stepSummary），HTTP 错误下面再写平台自己的说明；
 * 原始参数与返回折叠在「查看原始数据」里（等宽、可滚动、可复制，JsonView）。defaultOpen / defaultRaw 给测试与截图用。
 */
/** 等确认的步骤在等别人（只有运行发起人能确认，安全复审 K）：他的名字；会话页按这次运行提供 */
export const StepWaitingForContext = createContext<string | null>(null);

export function StepRow({ step, defaultOpen = false, defaultRaw = false, showModel = false, current = false }: { step: Step; defaultOpen?: boolean; defaultRaw?: boolean; /** 「思考」行只在用户自己展开的运行详情里出现（UX 审查 #5） */ showModel?: boolean; /** 工作卡片里的当前一步：名字加深（WorkCard.tsx） */ current?: boolean }) {
  const waitingFor = useContext(StepWaitingForContext);
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
    {showModel && stepDurationLabel(step.modelMs) && <ModelRow ms={step.modelMs!} />}
    <li className="flex flex-col" data-step-status={step.status} {...(current ? { "data-work-current": "" } : {})}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="relative hit-area -ml-2 flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-ui text-ink-2 outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
      >
        <StatusDot status={step.status} />
        <span className="shrink-0 text-caption text-ink-3">{step.kindLabel}</span>
        <span className={cn("min-w-0 truncate text-ink", MONO.has(step.kind) && "font-mono text-caption", current && "font-medium")} title={step.name}>
          {step.name}
        </span>
        {step.argsSummary && <span className="min-w-0 truncate text-caption text-ink-3">{step.argsSummary}</span>}
        {step.status === "awaiting" && <span className="shrink-0 text-caption text-warn-fg">{waitingFor ? t("等待 {name} 确认", { name: waitingFor }) : t("等待你确认")}</span>}
        {/* Kumi 自己改好又调了一次：这一步的失败不算进摘要（UX 审查 #4） */}
        {step.retried && (
          <span className="shrink-0 text-caption text-ink-3" data-step-retried>
            {t("已自行处理")}
          </span>
        )}
        {/* 运行保护：与之前某一步完全相同的调用没有再执行，平台直接复用了那一步的结果 */}
        {step.reused !== undefined && (
          <span className="shrink-0 text-caption text-ink-3" data-step-reused={step.reused}>
            {t("重复调用，已复用结果")}
          </span>
        )}
        <span className="ml-auto shrink-0 font-sans text-micro tabular-nums text-ink-3">{stepDurationLabel(step.durationMs)}</span>
        <ChevronRight className={cn("size-3.5 shrink-0 text-ink-4 transition-transform duration-fast", open && "rotate-90")} />
      </button>
      {open && <StepDetail step={step} defaultRaw={defaultRaw} />}
      {step.children.length > 0 && (
        <ul className="my-0.5 ml-2 flex list-none flex-col border-l border-dashed border-border-strong p-0 pl-3">
          {step.children.map((c) => (
            <StepRow key={c.id} step={c} showModel={showModel} />
          ))}
        </ul>
      )}
    </li>
    </>
  );
}

/**
 * 一个步骤点开后的详情：一句人话摘要（stepSummary）、HTTP 错误的平台说明、能打开的资产、本体的下一步、「查看原始数据」。
 * 步骤行（StepRow）与工作卡片（WorkCard.tsx）共用。className：外边距（步骤行缩进到图标后面，工作卡片里贴着这一步的文字）。
 */
export function StepDetail({
  step,
  defaultRaw = false,
  className = "my-1 ml-6",
  quiet = false,
  calm = false,
}: {
  step: Step;
  defaultRaw?: boolean;
  className?: string;
  /** 工作卡片里：摘要用小一号的浅色字，不和步骤行抢 */
  quiet?: boolean;
  /** 中途失败、Kumi 已经处理了（工作卡片的 FailureOutcome 不是 final）：失败摘要不用错误色 */
  calm?: boolean;
}) {
  const [raw, setRaw] = useState(defaultRaw);
  const http = step.status === "error" ? parseHttpFailure(step.result) : null;
  // 本体步骤的下一步（缺设置 →「去填写」，没连接 →「去连接」，缺集成 →「让 Kumi 接入」）：读工具结果里结构化的 next.kind，不匹配句子
  const nexts = step.kind === "ontology" && step.result !== undefined ? nextsInResult(step.result).filter((n) => n.kind !== "retry") : [];
  const gaps = nexts.flatMap((n) => (n.kind === "settings" ? [n.setting] : []));
  // 读了哪一项、搜到了哪些：能点开的资产链接（读取资产、搜索资产、查询数据表）
  const assets = step.status === "done" ? stepAssets(step.toolName, step.result) : [];
  return (
    <div data-step-detail className={cn("flex flex-col gap-1.5", className)}>
      <p className={cn("m-0 break-words", quiet ? "text-caption" : "text-ui", step.status === "error" && !calm ? "text-err-fg" : quiet ? "text-ink-3" : "text-ink-2")}>{stepSummary(step)}</p>
      {http?.platformMessage && <p className="m-0 text-caption break-words text-ink-3">{t("平台说明：{message}", { message: http.platformMessage })}</p>}
      {assets.length > 0 && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3" data-step-assets>
          <span>{t("打开：")}</span>
          {assets.map((a) => (
            <a key={a.id} href={stepAssetHref(a)} className="relative hit-area inline-flex max-w-full min-w-0 text-accent-ink underline-offset-2 hover:underline" data-step-asset={a.id}>
              <span className="min-w-0 truncate">{a.name}</span>
            </a>
          ))}
        </p>
      )}
      {nexts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" data-step-next {...(gaps.length ? { "data-step-setting-gaps": "" } : {})}>
          {gaps.length > 0 && <span className="text-caption text-ink-3">{t("本体设置里还没填：{keys}", { keys: joinList(gaps) })}</span>}
          {nexts
            .filter((n, i) => n.kind !== "settings" || nexts.findIndex((x) => x.kind === "settings") === i)
            .map((n) => (
              <NextButton key={JSON.stringify(n)} next={n} def={null} core={null} />
            ))}
        </div>
      )}
      <button
        type="button"
        aria-expanded={raw}
        onClick={() => setRaw(!raw)}
        className="relative hit-area -ml-1 inline-flex items-center gap-1 self-start rounded-md px-1 py-0.5 text-caption text-ink-3 outline-none hover:text-ink-2 focus-visible:shadow-focus"
      >
        <ChevronRight className={cn("size-3 transition-transform duration-fast", raw && "rotate-90")} />
        {t("查看原始数据")}
      </button>
      {raw && (
        <div className="flex flex-col gap-2">
          <JsonView label={t("参数")} value={step.args} />
          {step.result !== undefined && <JsonView label={step.status === "error" ? t("错误") : t("结果")} value={step.result} />}
        </div>
      )}
    </div>
  );
}

/** 步骤行的时长：不到 0.1 秒的不显示（「0.0 秒」没有信息量，走查 10b）；没有时长是空串 */
export function stepDurationLabel(ms: number | undefined): string {
  return ms === undefined || !(ms >= 100) ? "" : formatDuration(ms);
}

/**
 * 「思考」这一步（pi-durable R4；和思考等级同一叫法）：发起下面这些调用之前，模型想了多久。与工具步骤同一列显示耗时、同样的缩进，
 * 没有可展开的内容；只有运行时给出了耗时（durationMs）才出现，旧运行没有这一行。
 */
function ModelRow({ ms }: { ms: number }) {
  return (
    <li className="flex flex-col" data-step-model>
      <div className="-ml-2 flex w-full min-w-0 items-center gap-2 px-2 py-1 text-ui text-ink-3">
        <span className={DOT} aria-hidden>
          <span className="size-1.5 rounded-full bg-border-strong" />
        </span>
        <span className="min-w-0 truncate text-caption">{t("step::思考")}</span>
        <span className="ml-auto shrink-0 font-sans text-micro tabular-nums">{formatDuration(ms)}</span>
        <span className="size-3.5 shrink-0" aria-hidden />
      </div>
    </li>
  );
}

/**
 * 折叠区（grid-template-rows 0fr ↔ 1fr）：高度直接切换，内容淡入淡出（panel 时长）——门槛 M09 只许动 transform / opacity，
 * 不过渡 grid-template-rows（逐帧重排）。收起时 inert：键盘与读屏都进不去；减少动态效果时直接切换（base.css）。
 */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div
      data-collapse={open ? "open" : "closed"}
      inert={!open}
      className={cn(
        "grid min-w-0 transition-opacity duration-panel ease-standard",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className,
      )}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}

/**
 * 同一轮里连续的工具调用（spec §7.3）：这一轮还在进行、后面还没有内容时展开；后面开始出文字（或运行结束）时
 * 折叠成一行摘要（摘要淡入、列表淡出，高度直接切换），点开能看每一步。
 * settled：后面已经有内容了，或这一轮已经结束。F6：steps 来自 stabilizeTurns，没变时是同一个数组，memo 跳过重渲染。
 */
export const StepGroup = memo(function StepGroup({
  steps,
  settled,
  defaultExpanded,
  notes,
}: {
  steps: Step[];
  settled: boolean;
  /** 初始就当作用户展开过（测试、截图用） */
  defaultExpanded?: boolean;
  /** 运行详情里的平台记录（提醒 Kumi 提问 / 收尾这类内部机制，UX 审查 #7）：只在用户展开后出现，不进转录正文 */
  notes?: readonly string[];
}) {
  const active = steps.some((s) => s.status === "running" || s.status === "awaiting");
  const [expanded, setExpanded] = useState<boolean | null>(defaultExpanded ?? null);
  // 用户自己点开的才是「运行详情」：「思考」的耗时、平台记录只在这里出现；运行中自动展开的列表只列步骤
  const details = expanded === true;
  const open = expanded ?? (active || !settled);
  const sum = summarizeSteps(steps);
  const stopped = steps.filter((s) => s.status === "stopped").length;
  const head =
    sum.failed || stopped
      ? sum.count === 1 ? t("1 个步骤") : t("{n} 个步骤", { n: sum.count })
      : sum.count === 1 ? t("完成 1 个步骤") : t("完成 {n} 个步骤", { n: sum.count });
  const tail = [
    sum.names,
    stepDurationLabel(sum.durationMs ?? undefined),
    sum.failed ? t("{n} 个失败", { n: sum.failed }) : "",
    sum.recovered ? t("{n} 个已自行处理", { n: sum.recovered }) : "",
    stopped ? t("{n} 个未完成", { n: stopped }) : "",
    sum.reused ? t("{n} 个重复调用已复用结果", { n: sum.reused }) : "",
  ].filter(Boolean);
  // 还在进行（展开且有步骤在跑）时不给摘要：摘要只在收起时出现
  const showSummary = !open;
  return (
    <div data-step-group-ids={steps.map((s) => s.id).join(" ")} className="flex max-w-full min-w-0 flex-col" data-step-status={!open && sum.failed ? "error" : undefined}>
      <Collapse open={showSummary}>
        <div className="flex max-w-full min-w-0 flex-col gap-0.5">
          <button
            type="button"
            aria-expanded={false}
            onClick={() => setExpanded(true)}
            className="relative hit-area -ml-1.5 inline-flex max-w-full items-center gap-2 self-start rounded-md px-1.5 py-1 text-ui text-ink-3 outline-none transition-colors duration-fast hover:bg-hover hover:text-ink-2 focus-visible:shadow-focus"
          >
            {/* 摘要统一中性色：「N 个失败」与其他计数同色同字重，不让人以为整个运行失败了；失败标记与原因在展开后那一步上 */}
            <StatusDot status={stopped ? "stopped" : active ? "running" : "done"} neutral={!!sum.failed && !stopped && !active} />
            <span className="truncate" title={[head, ...tail].join(" · ")}>{[head, ...tail].join(" · ")}</span>
            <ChevronRight className="size-3.5 shrink-0" />
          </button>
        </div>
      </Collapse>
      <Collapse open={open}>
        <div className="flex flex-col gap-1">
          {!active && settled && (
            <button type="button" onClick={() => setExpanded(false)} className="relative hit-area self-start text-caption text-ink-3 hover:text-ink-2">
              {t("收起步骤")}
            </button>
          )}
          <ul className="m-0 ml-2 flex list-none flex-col border-l border-border-strong p-0 pl-3.5">
            {steps.map((s) => (
              <StepRow key={s.id} step={s} showModel={details} />
            ))}
            {details &&
              notes?.map((n) => (
                <li key={n} data-step-note className="flex items-center gap-2 py-1 text-caption text-ink-3">
                  <span className={DOT} aria-hidden>
                    <span className="size-1.5 rounded-full bg-border-strong" />
                  </span>
                  <span className="min-w-0 break-words">{n}</span>
                </li>
              ))}
          </ul>
        </div>
      </Collapse>
    </div>
  );
});
