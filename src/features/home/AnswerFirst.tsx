import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  PencilLine,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { api, post } from "@/api";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import { formatChange, formatNumber } from "@/features/cards/format";
import { metricSourceLabel } from "../../../shared/ontology/labels.ts";
import type {
  AnswerFirstBlock,
  AnswerFirstChoice,
  AnswerFirstState,
  FirstAnswer,
} from "../../../shared/ontology/answer-first.ts";
import { Input } from "@/components/ui/input";
import { safeExternalUrl } from "@/lib/url";
import { openIntegration } from "@/features/conversation/inlineIntegration";
import { setBasisConfirmed } from "@/features/cards/basisState";
import {
  answerFirstView,
  choiceOptionLine,
  manualValueOk,
  periodText,
} from "./answerFirstModel";

const SourceMetricDrawer = lazy(() =>
  import("@/features/ontology/SourceMetricDrawer").then((m) => ({
    default: m.SourceMetricDrawer,
  })),
);

/**
 * 先答后建（server/ontology/default-core.ts）：接好有数据包的平台后，首页直接给第一个真实的数，旁边是接着问的问题与一条口径确认提示。
 * 人只出现在两处：卡点（多个广告账户 / 站点时选一个，一次点选就生成）与确认（「确认」口径，能发布公共本体的人）。
 * 打开首页时 POST /ontology/answer-first：该生成就生成（能发布公共本体的人），不能的人只读（GET）。
 * 不涉及首页「今天」那块；状态变了（生成了默认本体）通知首页重新取「试试」。
 */
export function AnswerFirst({
  canBuild,
  onAsk,
  onChanged,
  onCustomize,
}: {
  canBuild: boolean;
  onAsk: (text: string) => void;
  onChanged: () => void;
  onCustomize: () => void;
}) {
  const [state, setState] = useState<AnswerFirstState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    let alive = true;
    const load = canBuild
      ? post<AnswerFirstState>("/ontology/answer-first", {})
      : api<AnswerFirstState>("/ontology/answer-first");
    void load
      .then((s) => {
        if (!alive) return;
        setState(s);
        if (s.state === "confirmed") setBasisConfirmed(true);
        if (s.published) changed.current();
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [canBuild]);

  const choose = async (c: AnswerFirstChoice, value: string) => {
    setBusy(value);
    try {
      const s = await post<AnswerFirstState>("/ontology/answer-first", {
        picks: { [c.key]: value },
      });
      setState(s);
      if (s.published) changed.current();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const confirm = async () => {
    setBusy("confirm");
    try {
      const s = await post<AnswerFirstState>(
        "/ontology/answer-first/confirm",
        {},
      );
      // 确认后数字卡留着（这次打开），口径提示收起；之后算的数出处不再写「默认口径」
      setState((cur) => (cur ? { ...cur, state: s.state } : s));
      setBasisConfirmed(true);
      toast.success(t("口径已确认：全团队都按这个算"));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const view = answerFirstView(state);
  if (!view) return null;
  if (view.kind === "choose")
    return (
      <div className="flex flex-col gap-3">
        <ChoicePicker
          choices={view.choices}
          busy={busy}
          onPick={(c, v) => void choose(c, v)}
        />
        {view.blocked.length > 0 && <BlockedPanel blocked={view.blocked} />}
      </div>
    );
  if (view.kind === "blocked") return <BlockedPanel blocked={view.blocked} />;
  return (
    <div className="flex flex-col gap-3">
      <FirstAnswerPanel
        state={state!}
        answer={view.answer}
        showBasis={view.kind === "default"}
        busy={busy === "confirm"}
        onConfirm={() => void confirm()}
        onAsk={onAsk}
        onCustomize={onCustomize}
        canBuild={canBuild}
      />
      {view.blocked.length > 0 && <BlockedPanel blocked={view.blocked} />}
    </div>
  );
}

/**
 * 卡点：连接的账号能看到几个广告账户 / 站点时选一个（一次点选就生成，不另设「确定」）。首页与对话里的集成卡片共用
 */
export function ChoicePicker({
  choices,
  busy,
  onPick,
}: {
  choices: AnswerFirstChoice[];
  busy: string | null;
  onPick: (c: AnswerFirstChoice, value: string) => void;
}) {
  return (
    <section
      data-answer-first="choose"
      className="flex flex-col gap-3 rounded-xl border border-border-soft bg-surface px-4 py-4"
    >
      {choices.map((c) =>
        c.manual ? (
          <ManualEntry key={c.key} choice={c} busy={busy} onPick={onPick} />
        ) : (
          <div
            key={c.key}
            role="group"
            aria-labelledby={`answer-first-choose-${c.key}`}
            className="flex flex-col gap-2"
          >
            <h2
              id={`answer-first-choose-${c.key}`}
              className="m-0 text-ui font-medium text-ink"
            >
              {t("{platform} 接好了：用哪个 {setting}？", {
                platform: c.label,
                setting: c.title,
              })}
            </h2>
            <p className="m-0 text-caption text-ink-3">
              {t(
                "这个账号能看到 {n} 个。选一个，马上就能问；之后可以在本体设置里换。",
                { n: c.options.length },
              )}
            </p>
            <ul
              role="list"
              className="m-0 flex max-h-72 list-none flex-col gap-1.5 overflow-y-auto p-0"
            >
              {c.options.map((o) => (
                <li key={o.value}>
                  <button
                    type="button"
                    data-answer-first-option={o.value}
                    disabled={!!busy}
                    onClick={() => onPick(c, o.value)}
                    className="flex w-full min-w-0 items-center gap-3 rounded-lg border border-border-soft bg-surface px-3 py-2 text-left hover:bg-surface-2 outline-none focus-visible:shadow-focus disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ui text-ink">
                        {o.label}
                      </span>
                      <span className="block truncate text-caption text-ink-3">
                        {choiceOptionLine(o)}
                      </span>
                    </span>
                    {busy === o.value ? (
                      <Spinner label={t("正在生成…")} />
                    ) : (
                      <ArrowRight
                        aria-hidden
                        className="size-4 shrink-0 text-ink-3"
                      />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
    </section>
  );
}

/**
 * 卡点：令牌列不出广告账户（列表是空的或取不到）时直接填编号。界面先查格式，服务端再查一次并用只读试调用验证，通过了才生成；
 * 没通过的原因写在输入框下面，值留着改
 */
function ManualEntry({
  choice: c,
  busy,
  onPick,
}: {
  choice: AnswerFirstChoice;
  busy: string | null;
  onPick: (c: AnswerFirstChoice, value: string) => void;
}) {
  const m = c.manual!;
  const [value, setValue] = useState(m.value ?? "");
  const [tried, setTried] = useState(false);
  useEffect(() => setValue(m.value ?? ""), [m.value, m.error]);
  const ok = manualValueOk(c, value);
  const id = `answer-first-manual-${c.key}`;
  const submit = () => {
    setTried(true);
    if (ok && !busy) onPick(c, value.trim());
  };
  const formatError =
    tried && value.trim() && !ok
      ? t("格式不对：要写成 {example} 这样", { example: m.example })
      : null;
  // 改了输入后，上次服务端的结论不再挂在新值上（设计复核 Minor）
  const stale = value.trim() !== (m.value ?? "").trim();
  const setupError = !formatError && !stale && m.errorKind === "setup" ? (m.error ?? null) : null;
  const error = formatError ?? (stale || m.errorKind === "setup" ? null : (m.error ?? null));
  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-2"
      data-answer-first-manual={c.key}
    >
      <h2 id={`${id}-title`} className="m-0 text-ui font-medium text-ink">
        {m.reason === "enter"
          ? t("接好了，再填一下 {setting}", { setting: c.title })
          : m.reason === "empty"
            ? c.platform === "meta"
              ? t("这个 {platform} 令牌列不出 {setting}，请直接填编号", {
                  platform: c.label,
                  setting: c.title,
                })
              : t("列不出可选的 {setting}，请直接填编号", { setting: c.title })
            : t("没能列出 {setting}，请直接填编号", { setting: c.title })}
      </h2>
      {/* 本来就只能填的（GA4 媒体资源编号）：不解释「列表为什么是空的」，下面的说明写了去哪找 */}
      {m.reason !== "enter" && (
        <p className="m-0 text-caption text-ink-2">
          {m.reason === "empty"
            ? c.platform === "meta"
              ? t("连接是好的，但广告账户列表是空的（常见于系统用户令牌还没分配广告账户）。")
              : t("连接是好的，但 {platform} 返回的列表是空的。", { platform: c.label })
            : t("列出账户时出错：{detail}", { detail: m.detail ?? "" })}
        </p>
      )}
      <form
        className="flex flex-wrap items-start gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex min-w-48 flex-1 flex-col gap-1">
          <label htmlFor={id} className="text-caption text-ink-2">
            {c.title}
          </label>
          <Input
            id={id}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={m.example}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!error}
            aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
            data-answer-first-manual-input
          />
          {error && (
            <p
              id={`${id}-error`}
              role="alert"
              className="m-0 text-caption text-err-fg"
            >
              {error}
            </p>
          )}
          {setupError && (
            <div role="alert" data-answer-first-setup-error className="flex flex-col gap-1.5 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg">
              <p className="m-0">{t("编号先不用改，卡在平台那边：{reason}", { reason: setupError })}</p>
              {m.integrationId && (
                <Button type="button" size="sm" variant="secondary" className="self-start" onClick={() => openIntegration(m.integrationId!)}>
                  {t("打开集成")}
                </Button>
              )}
            </div>
          )}
          {m.errorDetail && m.error && !formatError && !stale && (
            <details className="text-caption text-ink-3" data-answer-first-error-detail>
              <summary className="cursor-pointer select-none hover:text-ink-2">{t("技术细节")}</summary>
              <p className="m-0 mt-1 break-all whitespace-pre-wrap">
                <LinkedText text={m.errorDetail} />
              </p>
            </details>
          )}
          <p id={`${id}-help`} className="m-0 text-caption text-ink-3">
            {m.help}
          </p>
        </div>
        <Button
          type="submit"
          size="sm"
          className="mt-6"
          disabled={!!busy || !value.trim()}
          data-answer-first-manual-submit
        >
          {busy === value.trim() ? <Spinner label={t("正在验证…")} /> : null}
          {t("验证并使用")}
        </Button>
      </form>
    </div>
  );
}

/** 平台原文里的链接照原样可点（不截断）；其余是纯文字 */
function LinkedText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s，。、）)]+)/g);
  return (
    <>
      {parts.map((x, i) => {
        const url = i % 2 === 1 ? safeExternalUrl(x) : null;
        return url ? (
          <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline underline-offset-2">
            {x}
          </a>
        ) : (
          <span key={i}>{x}</span>
        );
      })}
    </>
  );
}

/** 接了平台却生成不了：每个平台一行，写明卡在哪里、点哪里去处理 */
export function BlockedPanel({ blocked }: { blocked: AnswerFirstBlock[] }) {
  return (
    <section
      data-answer-first="blocked"
      aria-label={t("还不能问数的平台")}
      className="flex flex-col gap-2 rounded-xl border border-warn-border bg-warn-surface px-4 py-3"
    >
      {blocked.map((b, i) => (
        <div
          key={`${b.platform}-${i}`}
          className="flex flex-wrap items-center gap-x-3 gap-y-1"
          data-answer-first-block={b.platform}
        >
          <p className="m-0 min-w-48 flex-1 text-caption text-ink-2">
            <span className="font-medium text-ink">
              {t("{platform} 还不能问数：", { platform: b.label })}
            </span>
            {b.message}
          </p>
          {b.next && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                b.next!.kind === "settings"
                  ? go({
                      name: "ontologyCore",
                      settings: b.next!.setting ?? "",
                    })
                  : go({
                      name: "connections",
                      tab: "integrations",
                      ...(b.next!.integrationId
                        ? { id: b.next!.integrationId }
                        : {}),
                      ...(location.hash.startsWith("#/")
                        ? { back: location.hash }
                        : {}),
                    })
              }
            >
              {b.next.kind === "connect"
                ? t("去连接")
                : b.next.kind === "settings"
                  ? t("去填写")
                  : t("打开集成")}
            </Button>
          )}
        </div>
      ))}
    </section>
  );
}

function FirstAnswerPanel({
  state,
  answer,
  showBasis,
  busy,
  onConfirm,
  onAsk,
  onCustomize,
  canBuild,
}: {
  state: AnswerFirstState;
  answer: FirstAnswer | null;
  showBasis: boolean;
  busy: boolean;
  onConfirm: () => void;
  onAsk: (text: string) => void;
  onCustomize: () => void;
  canBuild: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [explain, setExplain] = useState(false);
  const platforms = state.platforms
    .map((p) => p.label)
    .join(locale() === "en" ? ", " : "、");
  const decisions = state.decisions ?? [];
  // 提示行只写前两条要定的口径（「ROAS 用平台口径、日期按中国标准时间划分」），全部放进「看看」
  const short = decisions
    .filter(
      (d) =>
        d.id === "roas" ||
        d.id === "timezone" ||
        d.id === "sales" ||
        d.id === "visits",
    )
    .slice(0, 2);
  const unit = answer
    ? answer.format === "currency" && answer.currency
      ? `currency:${answer.currency}`
      : answer.format === "percent"
        ? "percent"
        : undefined
    : undefined;
  return (
    <section
      data-answer-first="answer"
      aria-labelledby="answer-first-title"
      className="flex flex-col gap-3"
    >
      <h2
        id="answer-first-title"
        className="m-0 flex items-center gap-1.5 px-1 text-ui font-medium text-ink"
      >
        <Sparkles aria-hidden className="size-4 text-accent-ink" />
        {t("{platforms} 接好了，现在就能问", { platforms })}
      </h2>
      {answer ? (
        <div
          data-first-answer
          className="flex flex-col gap-1 rounded-xl border border-border-soft bg-surface px-4 py-3.5"
        >
          <p className="m-0 text-caption text-ink-3">
            {[
              answer.title,
              periodText(answer),
              answer.provenance.platforms.join(locale() === "en" ? ", " : "、"),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="m-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span
              data-first-answer-value
              className="font-serif text-display font-medium text-ink tabular-nums"
            >
              {formatNumber(answer.value, unit)}
            </span>
            {answer.change !== null && (
              <span className="text-caption text-ink-2">
                {t("比前一天 {change}", {
                  change: formatChange(answer.change),
                })}
              </span>
            )}
          </p>
          <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
            <span data-first-answer-source className="min-w-0">
              {metricSourceLabel(
                {
                  ...answer.provenance,
                  ...(showBasis ? {} : { defaultBasis: undefined }),
                },
                locale(),
              )}
            </span>
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0 text-caption"
              onClick={() => setExplain(true)}
            >
              {t("怎么算的")}
            </Button>
          </p>
        </div>
      ) : (
        state.answerError && (
          <p
            data-first-answer-error
            className="m-0 rounded-xl border border-border-soft bg-surface px-4 py-3 text-caption text-ink-2"
          >
            {state.answerError}
          </p>
        )
      )}
      {!!state.questions?.length && (
        <div className="flex flex-wrap gap-2 px-1" aria-label={t("接着问")}>
          {state.questions.map((q) => (
            <Button
              key={q}
              variant="secondary"
              size="sm"
              data-first-answer-ask
              onClick={() => onAsk(q)}
            >
              {q}
            </Button>
          ))}
        </div>
      )}
      {showBasis && (
        <div
          data-basis-hint
          className="flex flex-col gap-2 rounded-xl border border-border-soft bg-surface-2 px-4 py-3"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <PencilLine aria-hidden className="size-4 shrink-0 text-ink-3" />
            <p className="m-0 min-w-48 flex-1 text-caption text-ink-2">
              <span className="font-medium text-ink">
                {t("口径已按数据包的默认用法起好")}
              </span>{" "}
              {t("{items}——确认后全团队都按这个算", {
                items: short
                  .map((d) => d.text)
                  .join(locale() === "en" ? "; " : "、"),
              })}
            </p>
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={open}
                aria-controls="basis-hint-list"
                onClick={() => setOpen((v) => !v)}
                data-basis-look
              >
                {open ? <ChevronUp /> : <ChevronDown />}
                {t("看看")}
              </Button>
              {state.canConfirm && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={onConfirm}
                  data-basis-confirm
                >
                  {busy ? <Spinner label={t("处理中…")} /> : <Check />}
                  {t("确认")}
                </Button>
              )}
            </div>
          </div>
          {open && (
            <div
              id="basis-hint-list"
              className="flex flex-col gap-2 border-t border-border-soft pt-2"
            >
              <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-2">
                {decisions.map((d) => (
                  <li key={d.id}>{d.text}</li>
                ))}
              </ul>
              <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-3">
                {state.canConfirm
                  ? t("哪一条不对，改了再确认：")
                  : t("确认要能发布公共本体的人来点；你也可以先照这个问。")}
                {state.canConfirm && (
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-caption"
                    onClick={() => go({ name: "ontologyCore", settings: "" })}
                  >
                    {t("改设置")}
                  </Button>
                )}
              </p>
            </div>
          )}
        </div>
      )}
      {canBuild && (
        <p className="m-0 px-1 text-caption text-ink-3">
          {t("要按你们自己的口径算、或者加上团队的数据？")}{" "}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-caption"
            onClick={onCustomize}
            data-answer-first-customize
          >
            {t("让 Kumi 帮你完善本体")}
          </Button>
        </p>
      )}
      {explain && answer && (
        <Suspense fallback={null}>
          <SourceMetricDrawer
            target={{
              ontology: answer.ontologyId,
              name: answer.metric,
              version: answer.provenance.version,
            }}
            onClose={() => setExplain(false)}
          />
        </Suspense>
      )}
    </section>
  );
}
