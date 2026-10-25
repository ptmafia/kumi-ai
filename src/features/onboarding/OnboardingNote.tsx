/**
 * 对话式上手里 Kumi 的一步（kumi.onboarding 说明，server/onboarding/service.ts 写入；设计 docs/superpowers/specs/2026-10-24-conversational-onboarding-design.md）。
 * 上方：刚接好的平台（居中一行）、用户刚点的那个快捷回复（右侧气泡）；然后是 Kumi 的话（步骤小标题 ① 认识你…）与这一步的控件。
 * 控件只在「现在能点的那一条」上（会话里最后一条、步骤等于当前步骤）；之前的步骤只留文字，选过的选择显示在下一条上方。
 * 快捷回复是一组按钮：Tab 依次到达、Enter / 空格选；点了以后新出来的那一条把焦点放到它的第一个按钮上。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, BarChart3, Check, Clock, FileSpreadsheet, MessageSquarePlus, ShoppingBag, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";
import { go } from "@/app/useRoute";
import { formatChange, formatNumber } from "@/features/cards/format";
import { AgentByline } from "@/features/conversation/Messages";
import { IntegrationCard, openIntegration } from "@/features/conversation/IntegrationCard";
import { MemberDrawer } from "@/features/settings/members/MembersPage";
import { SKIP_LABEL, STEP_TITLE, WORK_ROLE_LABEL, validTime, type OnboardingAct, type OnboardingKpi, type OnboardingNoteDetails } from "../../../shared/onboarding";
import { platformLabel } from "../../../shared/ontology/labels";
import type { StandardPlatform } from "../../../shared/ontology/standard-actions";
import { useOnboarding, type OnboardingApi } from "./OnboardingContext";
import { Chip, ChipRow } from "./Chips";
import { HatchCard } from "./HatchCard";
import { tightCjk } from "../../../shared/hatch";
import { BirthCard } from "./BirthCard";
import { UiConfigCompare } from "@/features/ui-config/UiConfigCard";
import { stepNumber } from "./model";

/** 平台方块的说明（一键授权 / 在对话里接） */
const PLATFORM_ICON: Record<string, typeof BarChart3> = { meta: BarChart3, shopify: ShoppingBag, ptengine: BarChart3 };

export function OnboardingNote({ id, data, onAsk }: { id: string; data: OnboardingNoteDetails; onAsk?: (text: string) => void }) {
  const ob = useOnboarding();
  const active = !!ob && ob.activeId === id;
  const n = stepNumber(ob?.state ?? null, data.step);
  const root = useRef<HTMLDivElement>(null);
  // 刚点过、这一条是新出来能点的：焦点放到第一个按钮（键盘一路往下走，不用回到页面开头找）
  useEffect(() => {
    if (!active || !ob?.focusNext) return;
    ob.consumeFocus();
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[data-onboarding-controls] button:not(:disabled)")?.focus({ preventScroll: false }));
  }, [active, ob]);
  return (
    <div ref={root} data-onboarding-step={data.step} data-onboarding-active={active ? "" : undefined} className="flex flex-col gap-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-base motion-safe:ease-standard">
      {data.connected && (
        <p data-onboarding-connected className="m-0 inline-flex items-center gap-1.5 self-center rounded-full bg-hover px-2.5 py-0.5 text-caption text-ink-3">
          <Check aria-hidden className="size-3.5 text-ok-fg" />
          {t("{name} 已连接 · 只读", { name: data.connected })}
        </p>
      )}
      {data.reply && (
        <>
          <div className="flex justify-end">
            <p data-onboarding-reply className="m-0 max-w-[80%] rounded-xl rounded-br-xs bg-user-bubble px-3.5 py-2 text-body break-words whitespace-pre-wrap text-ink">
              {data.reply}
            </p>
          </div>
          <AgentByline name="Kumi" kumi />
        </>
      )}
      {!data.reply && data.connected && <AgentByline name="Kumi" kumi />}
      <div className="flex flex-col gap-2">
        {n && data.step !== "closing" && data.step !== "birth" && (
          <p className="m-0 text-micro font-medium tracking-wide text-accent-ink">
            {n} {t(STEP_TITLE[data.step])}
          </p>
        )}
        {data.text && !data.birth && <Paragraphs text={data.text} />}
        {data.hatch && <HatchCard hatch={data.hatch} ob={ob} active={active} />}
        {data.birth && <BirthCard birth={data.birth} text={data.text} ob={ob} onAsk={onAsk} />}
        {data.tune && <UiConfigCompare before={data.tune.before} after={data.tune.after} labels={data.tune.labels} />}
        {data.rules && data.rules.length > 0 && <Rules items={data.rules} ontologyId={data.ontologyId} />}
        {data.answer && <Answer data={data} ob={ob} onAsk={onAsk} />}
        {/* 在等那次运行（建规则的确认卡、试一个的回答）：按钮先收起，答完以后服务端写下一步 */}
        {active && ob && !(ob.state.await && (ob.state.await.kind === "today" || ob.state.await.kind === "try")) && <Controls data={data} ob={ob} />}
      </div>
    </div>
  );
}

/** 「Kumi 正在按你说的搭…」；8 秒后还没好（思考型模型常要 10–20 秒）换成「还在细调，再等几秒」，不让人以为卡住了 */
function DescribingStatus() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(id);
  }, []);
  return (
    <p role="status" className="m-0 flex items-center gap-2 text-caption text-ink-3">
      <Spinner aria-hidden className="size-3.5 motion-reduce:hidden" />
      {slow ? t("还在按你说的细调，再等几秒…") : t("Kumi 正在按你说的搭…")}
    </p>
  );
}

function Paragraphs({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-body text-ink">
      {text.split(/\n{2,}/).map((p, i) => (
        <p key={i} className="m-0 break-words whitespace-pre-wrap">
          {p}
        </p>
      ))}
    </div>
  );
}

function Rules({ items, ontologyId }: { items: string[]; ontologyId?: string }) {
  return (
    <section aria-label={t("团队口径")} className="flex flex-col gap-1.5 rounded-xl border border-border-soft bg-surface px-4 py-3">
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {items.map((x) => (
          <li key={x} className="flex gap-2 text-ui text-ink-2">
            <span aria-hidden className="text-ink-4">
              ·
            </span>
            <span className="min-w-0 break-words">{x}</span>
          </li>
        ))}
      </ul>
      {ontologyId && (
        <Button variant="link" size="sm" className="self-start text-caption" onClick={() => go({ name: "ontologyCore" })}>
          {t("看完整口径")}
          <ArrowRight />
        </Button>
      )}
    </section>
  );
}

function Controls({ data, ob }: { data: OnboardingNoteDetails; ob: OnboardingApi }) {
  const step = data.step;
  if (step === "closing" || step === "birth") return null;
  const busy = ob.busy;
  const pick = (body: OnboardingAct, key: string) => void ob.act(body, key);
  const skip = <Chip ghost label={t(SKIP_LABEL[step])} busy={busy === "skip"} disabled={!!busy} onClick={() => pick({ step, choice: "skip" }, "skip")} />;
  switch (step) {
    case "role":
      return (
        <>
          <ChipRow label={t("你平时主要负责什么")}>
            {(data.roles ?? []).map((r) => (
              <Chip key={r} label={t(WORK_ROLE_LABEL[r])} busy={busy === r} disabled={!!busy} onClick={() => pick({ step: "role", choice: "pick", role: r }, r)} />
            ))}
            {skip}
          </ChipRow>
          {/* 四个都不像：在输入框里用一句话说（模型声明孵化内容，h 流第三节）；正在读那一句时不重复 */}
          {busy !== "describe" && ob.canSend && <p className="m-0 text-caption text-ink-3">{t("都不像？在下面输入框用一句话说你做什么，比如「我负责一家护肤品牌的小红书和抖音投放」。")}</p>}
          {/* 在输入框里说的那一句正在交给孵化：用户的话显示成气泡，下面一行在做什么（h 流第三节） */}
          {busy === "describe" && ob.describing && (
            <div data-onboarding-describing className="flex flex-col gap-2">
              <div className="flex justify-end">
                <p className="m-0 max-w-[80%] rounded-xl rounded-br-xs bg-user-bubble px-3.5 py-2 text-body break-words whitespace-pre-wrap text-ink">{ob.describing}</p>
              </div>
              <DescribingStatus />
            </div>
          )}
        </>
      );
    case "connect":
      return <ConnectControls data={data} ob={ob} skip={skip} />;
    case "answer":
      return <AnswerControls data={data} ob={ob} skip={skip} />;
    case "today":
      return data.rule ? <TodayControls time={data.rule.time} ob={ob} skip={skip} /> : null;
    case "invite":
      return <InviteControls ob={ob} skip={skip} />;
    case "tune":
      return (
        <ChipRow label={t("你的界面")}>
          <Chip primary label={t("只改我的")} busy={busy === "tune"} disabled={!!busy} onClick={() => pick({ step: "tune", choice: "accept" }, "tune")} />
          {skip}
        </ChipRow>
      );
    case "try":
      return (
        <ChipRow label={t("试一个")}>
          {(data.questions ?? []).map((q) => (
            <Chip key={q} label={q} busy={busy === q} disabled={!!busy || !ob.canSend} onClick={() => pick({ step: "try", choice: "ask", text: q }, q)} />
          ))}
          {skip}
        </ChipRow>
      );
    default:
      return null;
  }
}

function ConnectControls({ data, ob, skip }: { data: OnboardingNoteDetails; ob: OnboardingApi; skip: ReactNode }) {
  const busy = ob.busy;
  const w = ob.state.await;
  const waiting = w?.kind === "connect" ? w : null;
  return (
    <div className="flex flex-col gap-2.5">
      {/* 正在这段对话里接（Shopify、Ptengine、声明里的其他来源）：不再摆一排方块，接着看下面 Kumi 的提示 */}
      {!(waiting && !waiting.integrationId) && (
      <div role="group" aria-label={t("接上数据")} data-onboarding-controls className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {/* 孵化声明里不在内置平台的来源（用户自己说的）：排第一，在这段对话里接 */}
        {data.source && (
          <span data-onboarding-source className="contents">
            <PlatformTile title={data.source} sub={t("在对话里接 · 只读")} icon={<MessageSquarePlus aria-hidden className="size-4" />} busy={busy === "source"} disabled={!!busy || !ob.canSend} onClick={() => void ob.act({ step: "connect", choice: "source" }, "source")} />
          </span>
        )}
        {(data.platforms ?? []).map((p) => {
          const Icon = PLATFORM_ICON[p] ?? BarChart3;
          return (
            <PlatformTile key={p} title={platformLabel(p as StandardPlatform, p)} sub={p === "ptengine" || p === "google_ads" || p === "ga4" ? t("只读 · 授权") : t("只读 · 填令牌")} icon={<Icon aria-hidden className="size-4" />} busy={busy === p} disabled={!!busy || !ob.canSend} onClick={() => void ob.act({ step: "connect", choice: "platform", platform: p as "meta" | "shopify" | "ptengine" | "google_ads" | "ga4" }, p)} />
          );
        })}
        <PlatformTile title={t("上传表格")} sub="CSV / Excel" icon={<FileSpreadsheet aria-hidden className="size-4" />} busy={busy === "upload"} disabled={!!busy || !ob.canSend} onClick={() => void ob.act({ step: "connect", choice: "upload" }, "upload")} />
      </div>
      )}
      {waiting?.integrationId && <IntegrationCard integration={{ id: waiting.integrationId, name: waiting.source ?? platformLabel(waiting.platform, waiting.platform), status: "draft" }} onContinue={() => {}} />}
      {waiting && !waiting.integrationId && <p className="m-0 text-caption text-ink-3">{tightCjk(t("我在这个对话里帮你接 {platform}，按下面的提示做就行。", { platform: waiting.source ?? platformLabel(waiting.platform, waiting.platform) }))}</p>}
      <ChipRow label={t("其他选择")}>
        <Chip label={t("先用示例数据看看")} busy={busy === "sample"} disabled={!!busy} onClick={() => void ob.act({ step: "connect", choice: "sample" }, "sample")} />
        {skip}
      </ChipRow>
    </div>
  );
}

function PlatformTile({ title, sub, icon, busy, disabled, onClick }: { title: string; sub: string; icon: ReactNode; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={onClick}
      className="flex min-w-0 flex-col items-start gap-1 rounded-lg border border-border-soft bg-surface px-3 py-2.5 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="flex items-center gap-1.5 text-ink-2">{busy ? <Spinner aria-hidden className="size-4" /> : icon}</span>
      <span className="w-full truncate text-ui font-medium text-ink">{title}</span>
      <span className="w-full truncate text-caption text-ink-3">{sub}</span>
    </button>
  );
}

function AnswerControls({ data, ob, skip }: { data: OnboardingNoteDetails; ob: OnboardingApi; skip: ReactNode }) {
  const a = data.answer;
  const busy = ob.busy;
  if (!a || a.kind === "result") return null;
  if (a.kind === "choose")
    return (
      <ChipRow label={a.choice.title}>
        {a.choice.options.map((o) => (
          <Chip key={o.value} label={o.label} busy={busy === o.value} disabled={!!busy} onClick={() => void ob.act({ step: "answer", choice: "pick", key: a.choice.key, value: o.value, label: o.label }, o.value)} />
        ))}
        {skip}
      </ChipRow>
    );
  return (
    <ChipRow label={t("第一个答案")}>
      {a.kind === "blocked" && a.integrationId && <Chip label={t("去处理")} onClick={() => openIntegration(a.integrationId!)} />}
      <Chip label={t("再试一次")} busy={busy === "retry"} disabled={!!busy} onClick={() => void ob.act({ step: "answer", choice: "retry" }, "retry")} />
      {skip}
    </ChipRow>
  );
}

function TodayControls({ time, ob, skip }: { time: string; ob: OnboardingApi; skip: ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(time);
  const busy = ob.busy;
  const accept = (v: string) => void ob.act({ step: "today", choice: "accept", time: v }, "accept");
  if (editing)
    return (
      <form
        data-onboarding-controls
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (validTime(value)) accept(value);
        }}
      >
        <label className="flex items-center gap-2 text-ui text-ink-2">
          {t("每天检查的时间")}
          <Input type="time" step={300} value={value} onChange={(e) => setValue(e.target.value)} className="h-8 w-28" autoFocus />
        </label>
        <Button type="submit" size="sm" disabled={!validTime(value) || !!busy || !ob.canSend}>
          {busy === "accept" && <Spinner aria-hidden className="size-3.5" />}
          {t("就这个时间")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
          {t("取消")}
        </Button>
      </form>
    );
  return (
    <ChipRow label={t("以后不用你来问")}>
      <Chip primary label={t("好，每天早上 {time}", { time })} busy={busy === "accept"} disabled={!!busy || !ob.canSend} onClick={() => accept(time)} />
      <Chip label={t("换个时间")} icon={<Clock aria-hidden className="size-3.5" />} disabled={!!busy || !ob.canSend} onClick={() => setEditing(true)} />
      {skip}
    </ChipRow>
  );
}

function InviteControls({ ob, skip }: { ob: OnboardingApi; skip: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const invited = useRef(false);
  return (
    <>
      <ChipRow label={t("叫上同事")}>
        <Chip
          label={t("邀请同事")}
          icon={<UserPlus aria-hidden className="size-3.5" />}
          disabled={!!ob.busy}
          onClick={() => {
            setMounted(true);
            setOpen(true);
          }}
        />
        {skip}
      </ChipRow>
      {mounted && (
        <MemberDrawer
          open={open}
          onClose={() => {
            setOpen(false);
            // 生成过链接再关抽屉：这一步算做完
            if (invited.current) void ob.act({ step: "invite", choice: "done" }, "invite");
            setTimeout(() => setMounted(false), 200);
          }}
          onAdded={async () => {
            invited.current = true;
          }}
        />
      )}
    </>
  );
}

const kpiUnit = (k: OnboardingKpi) => (k.format === "currency" && k.currency ? `currency:${k.currency}` : k.format === "percent" ? "percent" : undefined);

/** 第一个答案的卡片：标题、两三个数（与前一周比）、出处；下面是接着问的问题（点一下就是一句普通消息） */
function Answer({ data, ob, onAsk }: { data: OnboardingNoteDetails; ob: OnboardingApi | null; onAsk?: (text: string) => void }) {
  const a = data.answer;
  if (!a || a.kind !== "result") return null;
  const resumable = a.sample && ob && ob.state.track === "owner" && ob.state.skipped.includes("connect") && ob.state.current !== "connect";
  return (
    <>
      <section data-onboarding-answer aria-label={a.title} className="flex flex-col gap-2 rounded-xl border border-border-soft bg-surface px-4 py-3">
        <h3 className="m-0 flex items-center gap-2 text-ui font-medium text-ink">
          {a.title}
          {a.sample && <span className="rounded-xs bg-warn-bg px-1.5 text-micro text-warn-fg">{t("示例数据")}</span>}
        </h3>
        <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,140px),1fr))] gap-2">
          {a.kpis.map((k) => (
            <div key={k.label} className="flex min-w-0 flex-col gap-0.5 rounded-lg bg-surface-2 px-3 py-2">
              <dt className="truncate text-caption text-ink-3">{k.label}</dt>
              <dd className="m-0 truncate font-serif text-title font-medium text-ink tabular-nums" title={k.text}>
                {k.text ?? formatNumber(k.value, kpiUnit(k))}
              </dd>
              {k.change !== null && (
                <dd className={cn("m-0 text-caption tabular-nums", tone(k) === "good" ? "text-ok-fg" : tone(k) === "bad" ? "text-err-fg" : "text-ink-3")}>
                  {t("比前一周 {change}", { change: formatChange(k.change) })}
                </dd>
              )}
            </div>
          ))}
        </dl>
        <p className="m-0 text-caption text-ink-3">{t("来源：{source}", { source: a.source })}</p>
      </section>
      {(a.questions.length > 0 || resumable) && (
        <div role="group" aria-label={t("接着可以问")} className="flex flex-wrap items-center gap-1.5">
          {onAsk && a.questions.map((q) => <Chip key={q} label={q} onClick={() => onAsk(q)} />)}
          {resumable && <Chip primary label={t("接上我的数据")} busy={ob!.busy === "resume"} disabled={!!ob!.busy} onClick={() => void ob!.act({ step: "connect", choice: "resume" }, "resume")} />}
        </div>
      )}
    </>
  );
}

/** 涨跌的颜色：只有分得清好坏的指标才上色（花费不分） */
function tone(k: OnboardingKpi): "good" | "bad" | "neutral" {
  if (!k.goodWhen || k.change === null || Math.abs(k.change) < 0.05) return "neutral";
  return (k.change > 0) === (k.goodWhen === "up") ? "good" : "bad";
}
