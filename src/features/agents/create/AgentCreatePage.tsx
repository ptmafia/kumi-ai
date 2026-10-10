import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowLeft, Bot, CircleAlert, Pencil, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { DRAFT_DESCRIPTION_MAX, DRAFT_REFINE_MAX, type AgentDraftResult } from "../../../../shared/agent-draft.ts";
import { pickDefaultProvider } from "../../../../shared/default-model.ts";
import { post } from "@/api";
import type { ApiError } from "@/lib/apiClient";
import { canEdit as canEditRole, isOwner } from "@/app/permissions";
import { go, replaceRoute } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { builderAgentIds } from "@/features/home/lastAgent";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { setEditorHandoff } from "../debug";
import { useLeaveConfirm } from "../editor/useLeaveConfirm";
import { cardEdited, cardFromDraft, cardOptions, cardToPayload, manualCard, validateCard, type CardErrors, type CardState } from "./createModel";
import { DraftCard, cardFieldId } from "./DraftCard";
import { EXAMPLES } from "./examples";

type Step = "describe" | "drafting" | "review";
/** 起草要一次完整的模型调用（服务端最多 3 次、各自有超时）：前端等得比默认的 30 秒久 */
const DRAFT_TIMEOUT_MS = 150_000;
const PROGRESS = [t("起草名称和指令"), t("从工作空间的连接里挑要用的能力"), t("写开场问题")];

/**
 * 新建 Agent（docs/superpowers/specs/2026-10-09-agent-create-design.md §2）：
 * 描述一句话 → Kumi 用工作空间默认模型起草 → 在一张摘要卡上确认、原地改 → 「创建并试用」存成草稿、进编辑页并聚焦试用。
 * 没有可用模型或起草失败时都能「手动填写」，回到同一张卡。
 */
export function AgentCreatePage({ data, refresh }: { data: Bootstrap; refresh: () => Promise<void> }) {
  const canEdit = canEditRole(data.workspace.role);
  const provider = pickDefaultProvider(
    data.resources.filter((r) => r.kind === "provider"),
    data.settings.defaultProviderId,
  );
  const options = useMemo(() => cardOptions(data.resources, builderAgentIds(data.settings ?? {})), [data.resources, data.settings]);
  const [step, setStep] = useState<Step>("describe");
  const [description, setDescription] = useState("");
  const [refine, setRefine] = useState("");
  const [card, setCard] = useState<CardState | null>(null);
  const [drafted, setDrafted] = useState<CardState | null>(null);
  const [error, setError] = useState<{ message: string; noModel?: boolean } | null>(null);
  const [errors, setErrors] = useState<CardErrors>({});
  const [promptOpen, setPromptOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [confirmRedraft, setConfirmRedraft] = useState(false);
  const [progress, setProgress] = useState(0);
  const abort = useRef<AbortController | null>(null);
  const describeRef = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  const dirty = !done.current && (!!description.trim() || !!card);
  const leave = useLeaveConfirm({
    title: card?.name.trim() || t("新 Agent"),
    blocking: dirty,
    form: { saving: creating, isSaving: () => creating, pending: () => null, isDirtyNow: () => dirty },
    overwrite: { isPending: () => false, cancelPending: () => {} },
    // 还没创建：放弃的是这个新 Agent，不是「未保存的更改」（第四轮走查）
    discard: {
      title: t("放弃这个新 Agent？"),
      description: card ? t("还没有创建，草稿里的内容离开后不会保留。") : t("还没有创建，写好的描述离开后不会保留。"),
      confirmLabel: t("放弃"),
    },
  });
  useEffect(() => () => abort.current?.abort(), []);
  // 起草中的三行进度：只是提示，按时间推进
  useEffect(() => {
    if (step !== "drafting") return;
    setProgress(0);
    const timers = [setTimeout(() => setProgress(1), 3000), setTimeout(() => setProgress(2), 7000)];
    return () => timers.forEach(clearTimeout);
  }, [step]);

  const draft = async (o: { again?: boolean } = {}) => {
    const text = description.trim();
    if (!text || !provider) return;
    const ac = new AbortController();
    abort.current = ac;
    const back: Step = card ? "review" : "describe";
    setError(null);
    setStep("drafting");
    try {
      const r = await post<AgentDraftResult>(
        "/agents/draft",
        { description: text, ...(refine.trim() ? { refine: refine.trim() } : {}), ...(o.again && card ? { previous: { name: card.name, prompt: card.prompt } } : {}) },
        { signal: ac.signal, timeoutMs: DRAFT_TIMEOUT_MS },
      );
      const next = cardFromDraft(r, provider.id);
      setCard(next);
      setDrafted(next);
      setErrors({});
      setPromptOpen(false);
      setRefine("");
      setStep("review");
      if (r.dropped > 0) toast.info(r.dropped === 1 ? t("起草推荐的 1 个能力不在这个工作空间里，已去掉") : t("起草推荐的 {n} 个能力不在这个工作空间里，已去掉", { n: r.dropped }));
    } catch (e) {
      if (ac.signal.aborted) return;
      const err = e as ApiError;
      setError({ message: err.message, noModel: err.code === "no_model" });
      setStep(back === "review" ? "review" : "describe");
    } finally {
      if (abort.current === ac) abort.current = null;
    }
  };
  const cancelDraft = () => {
    abort.current?.abort();
    abort.current = null;
    setStep(card ? "review" : "describe");
  };
  const manual = () => {
    abort.current?.abort();
    const c = manualCard(description, provider?.id ?? "demo");
    setCard(c);
    setDrafted(null);
    setErrors({});
    setError(null);
    setPromptOpen(!c.prompt);
    setStep("review");
  };
  const redraft = () => (card && drafted && cardEdited(card, drafted) ? setConfirmRedraft(true) : void draft({ again: true }));

  const create = async () => {
    if (!card || creating) return;
    const e = validateCard(card, data.resources);
    setErrors(e);
    if (e.prompt) {
      setPromptOpen(true);
      requestAnimationFrame(() => document.getElementById(cardFieldId("prompt"))?.focus());
      return;
    }
    if (e.name || e.description || e.starters) {
      requestAnimationFrame(() => document.getElementById(cardFieldId(e.name ? "name" : "description"))?.focus());
      return;
    }
    // 模板、评估用例的错误写在各自那一行下面
    if (e.templates || e.evalCases) return;
    setCreating(true);
    try {
      const saved = await post<Resource<AgentConfig>>("/resources", { kind: "agent", ...cardToPayload(card, data.resources) });
      // 起草生成的评估用例：写进这个 Agent 的默认评估集（建好就能评估）。失败不影响 Agent 已经建好，原地说明
      const cases = card.evalCases.filter((c) => c.input.trim());
      if (cases.length)
        await post(`/evals/agents/${encodeURIComponent(saved.id)}/draft-set`, { cases: cases.map((c) => ({ input: c.input.trim(), ...(c.expected.trim() ? { expected: c.expected.trim() } : {}) })) }).catch((err) =>
          toast.error(t("测试用例没能写进评估集：{message}", { message: (err as Error).message })),
        );
      done.current = true;
      leave.release();
      // 落到试用：编辑器取交接，试用栏的输入框拿到焦点（窄屏直接打开试用）
      setEditorHandoff(saved.id, { saved, focusTrial: true });
      await refresh().catch(() => {});
      toast.success(t("已创建「{name}」，先试试看", { name: saved.name }));
      replaceRoute({ name: "agent", agentId: saved.id });
    } catch (err) {
      toast.error(t("创建失败：{message}", { message: (err as Error).message }));
    } finally {
      setCreating(false);
    }
  };

  if (!canEdit)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <EmptyState
          icon={Bot}
          title={t("你不能新建 Agent")}
          description={t("需要新建请联系工作空间的所有者或编辑者。")}
          action={
            <Button variant="secondary" onClick={() => go({ name: "agents" })}>
              {t("返回 Agent 列表")}
            </Button>
          }
        />
      </div>
    );

  const review = step === "review" && card;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-agent-create={step}>
      <header aria-label={t("新建 Agent")} data-slot="page-bar" className="flex h-14 shrink-0 items-center gap-2 border-b border-divider px-3 sm:px-5">
        <Button variant="ghost" size="icon-sm" aria-label={t("返回 Agent 列表")} onClick={() => go({ name: "agents" })}>
          <ArrowLeft />
        </Button>
        <h1 className="m-0 min-w-0 truncate font-serif text-title-sm font-semibold text-ink">{t("新建 Agent")}</h1>
        <span className="ml-auto" />
        {review ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => go({ name: "agents" })}>
              {t("取消")}
            </Button>
            <Button size="sm" disabled={creating} onClick={() => void create()}>
              {creating && <Spinner aria-hidden />}
              {creating ? t("创建中…") : t("创建并试用")}
            </Button>
          </>
        ) : (
          step === "describe" && (
            <Button variant="ghost" size="sm" onClick={manual}>
              <Pencil />
              {t("手动填写")}
            </Button>
          )
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 md:px-8">
        <div className={cn("mx-auto flex w-full max-w-[680px] flex-col gap-4 pb-16", step === "describe" ? "pt-[8vh]" : "pt-6")}>
          {step === "describe" && (
            <Describe
              value={description}
              onChange={setDescription}
              onDraft={() => void draft()}
              onManual={manual}
              hasModel={!!provider}
              owner={isOwner(data.workspace.role)}
              providerName={provider?.name}
              error={error}
              inputRef={describeRef}
            />
          )}
          {step !== "describe" && (
            <div className="flex justify-end">
              <p className="m-0 max-w-[85%] rounded-xl bg-user-bubble px-4 py-2.5 text-ui whitespace-pre-line text-ink" data-describe-bubble>
                {description.trim() || t("（没有描述）")}
              </p>
            </div>
          )}
          {step === "drafting" && <Drafting progress={progress} providerName={provider?.name ?? ""} onCancel={cancelDraft} />}
          {review && (
            <>
              {error && (
                <p role="alert" className="m-0 flex items-start gap-2 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg">
                  <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {t("没能起草：{message}", { message: error.message })}
                </p>
              )}
              <DraftCard card={card} onChange={setCard} errors={errors} options={options} data={data} promptOpen={promptOpen} onPromptOpen={setPromptOpen} />
              <div className="flex flex-wrap items-center gap-2">
                {provider && description.trim() && (
                  <form
                    className="flex min-w-0 flex-1 basis-72 items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      redraft();
                    }}
                  >
                    <Input value={refine} maxLength={DRAFT_REFINE_MAX} onChange={(e) => setRefine(e.target.value)} aria-label={t("补充要求")} placeholder={t("补充要求（可选），例如：更偏向小红书")} className="min-w-0 flex-1" />
                    <Button type="submit" variant="secondary" size="sm" className="h-8">
                      <RefreshCw />
                      {card.source === "draft" ? t("换一版") : t("起草")}
                    </Button>
                  </form>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8"
                  onClick={() => {
                    setStep("describe");
                    requestAnimationFrame(() => describeRef.current?.focus());
                  }}
                >
                  <Pencil />
                  {t("改描述")}
                </Button>
              </div>
              <p className="m-0 text-caption text-ink-3">{t("权限、模型与运行等用默认值，创建后在「高级」里改。")}</p>
            </>
          )}
        </div>
      </div>
      {leave.dialog}
      <ConfirmDialog
        open={confirmRedraft}
        onClose={() => setConfirmRedraft(false)}
        tone="primary"
        title={t("换一版？")}
        description={t("换一版会替换你在卡片上的修改。")}
        confirmLabel={t("换一版")}
        onConfirm={async () => {
          setConfirmRedraft(false);
          void draft({ again: true });
        }}
      />
    </div>
  );
}

function Describe({
  value,
  onChange,
  onDraft,
  onManual,
  hasModel,
  owner,
  providerName,
  error,
  inputRef,
}: {
  value: string;
  onChange: (v: string) => void;
  onDraft: () => void;
  onManual: () => void;
  hasModel: boolean;
  owner: boolean;
  providerName?: string;
  error: { message: string; noModel?: boolean } | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const canDraft = hasModel && !!value.trim();
  return (
    <>
      <h2 className="m-0 text-center font-serif text-title font-semibold text-ink">{t("你想让这个 Agent 帮你做什么？")}</h2>
      <div className="flex flex-col gap-2 rounded-xl border border-border-soft bg-surface p-3 shadow-composer">
        <Textarea
          ref={inputRef}
          autoFocus
          rows={4}
          value={value}
          maxLength={DRAFT_DESCRIPTION_MAX}
          aria-label={t("你想让这个 Agent 帮你做什么？")}
          placeholder={t("说说它要做的事、用到哪些数据、结果要什么样。\n例如：每周一汇总上周各渠道的花费和转化，找出花费高、转化低的渠道，给出调整建议。")}
          className="min-h-24 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:shadow-none"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canDraft) onDraft();
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-caption text-ink-3">{hasModel ? t("Kumi 会起草名称、指令和要用的能力，你确认后再创建。") : t("还没有可用的模型，Kumi 没法起草。")}</span>
          <Button size="sm" disabled={!canDraft} onClick={onDraft} title={!hasModel ? t("还没有可用的模型") : !value.trim() ? t("写一句话或选一个示例") : undefined}>
            <Sparkles />
            {t("起草")}
          </Button>
        </div>
      </div>
      {(!hasModel || error?.noModel) && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-warn-border bg-warn-surface px-3 py-2 text-ui text-warn-fg" data-no-model>
          <span className="min-w-0 flex-1">{owner ? t("先添加一个模型，Kumi 才能帮你起草；也可以直接手动填写。") : t("请工作空间所有者先添加模型；也可以直接手动填写。")}</span>
          {owner && (
            <Button variant="secondary" size="sm" onClick={() => go({ name: "settings", tab: "models", add: true })}>
              {t("先添加模型")}
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={onManual}>
            {t("手动填写")}
          </Button>
        </div>
      )}
      {error && !error.noModel && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-err-border bg-err-surface px-3 py-2 text-ui text-err-fg" data-draft-error>
          <span className="min-w-0 flex-1">{t("没能起草：{message}", { message: error.message })}</span>
          <Button variant="secondary" size="sm" onClick={onDraft} disabled={!canDraft}>
            {t("重试")}
          </Button>
          <Button variant="secondary" size="sm" onClick={onManual}>
            {t("手动填写")}
          </Button>
        </div>
      )}
      <section aria-labelledby="agent-create-examples" className="flex flex-col gap-2 pt-4">
        <h3 id="agent-create-examples" className="m-0 text-caption font-medium text-ink-3">
          {t("常见场景")}
        </h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" data-examples>
          {EXAMPLES.map((ex) => {
            const Icon = ex.icon;
            return (
              <button
                key={ex.id}
                type="button"
                onClick={() => {
                  onChange(t(ex.text));
                  requestAnimationFrame(() => {
                    const el = inputRef.current;
                    if (!el) return;
                    el.focus();
                    el.setSelectionRange(el.value.length, el.value.length);
                  });
                }}
                className="flex min-w-0 flex-col gap-1 rounded-lg border border-border-soft bg-surface p-3 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus"
              >
                <span className="flex items-center gap-2 text-ui font-medium text-ink">
                  <Icon aria-hidden className="size-4 shrink-0 text-ink-3" />
                  {t(ex.title)}
                </span>
                <span className="text-caption text-ink-3">{t(ex.blurb)}</span>
              </button>
            );
          })}
        </div>
      </section>
      {providerName && <p className="m-0 text-center text-caption text-ink-3">{t("起草用工作空间默认模型「{name}」。", { name: providerName })}</p>}
    </>
  );
}

function Drafting({ progress, providerName, onCancel }: { progress: number; providerName: string; onCancel: () => void }) {
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border-soft bg-surface p-4" aria-busy="true" data-drafting>
      <div className="flex items-center gap-3">
        <Skeleton className="size-11 rounded-lg" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0" aria-live="polite">
        {PROGRESS.map((p, i) => (
          <li key={p} className={cn("flex items-center gap-2 text-ui", i <= progress ? "text-ink" : "text-ink-4")}>
            {i === progress ? <Spinner aria-hidden className="size-3.5" /> : <span aria-hidden className={cn("size-1.5 rounded-full", i < progress ? "bg-ink-3" : "bg-ink-4")} />}
            {p}
            {i === progress && "…"}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-caption text-ink-3">{t("大约 10 秒。用的是工作空间默认模型「{name}」。", { name: providerName })}</span>
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("取消")}
        </Button>
      </div>
    </div>
  );
}
