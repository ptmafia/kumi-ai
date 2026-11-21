import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ImagePlus, Lightbulb, Lock, Paperclip, PenLine, Sparkles, X } from "lucide-react";
import { post } from "@/api";
import type { Bootstrap, Session } from "../../../shared/types";
import { isBillingErrorCode } from "../../../shared/billing/errors.ts";
import { PLAN_LANGS, type PlanLang, type PlanRef } from "../../../shared/plans/schema.ts";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { canEdit as canEditRole } from "@/app/permissions";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { AttachmentChip, attachmentsBlocker } from "@/features/conversation/Composer";
import { useComposerAttachments } from "@/features/conversation/useComposerAttachments";
import { setOutbox } from "@/features/conversation/outbox";
import { DesignSpecPicker, useDesignSpecOptions, type SpecChoice } from "@/features/design-spec/DesignSpecPicker";
import { createPlan, methodologies } from "./api";
import { composeKickoff, filesSatisfied, LP_TYPE_OPTIONS, lpTypeLabel, SLOT_NAME, STARTS, startDef, type SentenceSlot, type SlotPick } from "./model";
import { SourcePicker, type PickedRef } from "./SourcePicker";
import { markKickoff } from "./kickoff";

// i18n-ignore：语言用它自己的写法显示（与语言切换器一致），不翻译
const LANG_LABEL: Record<PlanLang, string> = { zh: "中文", en: "English", ja: "日本語" };
const AUTO = "auto";

/**
 * 新建企划（#/plans/new；设计 §5.3「新建」、概念 §2.3 / §5-1，照 Ptengine views/planning/ai-create）：
 *   三种起点（想清楚了 / 从在投广告开始 / 从已有构思开始），默认都不选；选了以后是一句带槽位的话——
 *   槽位从本体（对象、背景记录、分群）与 Kumi 资产里挑，每项可以写「参考哪部分」；页面类型（五类 + 自己写）、补充说明、附件、
 *   产物语言、设计规范、方法。「开始」= 建企划（输入写进 intake）→ 开这份企划的搭建会话、第一句交给它 → 进企划，AI 先调研再写诉求设计。
 *   广告起点要带一张图、构思起点要带一个文件（句子里写着「我传了」，没有就不能开始）。
 */
export function PlanNewPage({ data }: { data: Bootstrap }) {
  const canEdit = canEditRole(data.workspace.role);
  const [startId, setStartId] = useState<(typeof STARTS)[number]["id"] | null>(null);
  const start = startDef(startId);
  const [lpType, setLpType] = useState<string>("");
  const [refs, setRefs] = useState<Partial<Record<Exclude<SentenceSlot, "lpType">, PickedRef[]>>>({});
  const [notes, setNotes] = useState("");
  const [lang, setLang] = useState<PlanLang>(() => ((PLAN_LANGS as readonly string[]).includes(locale()) ? (locale() as PlanLang) : "zh"));
  const specs = useDesignSpecOptions(canEdit);
  const [spec, setSpec] = useState<SpecChoice>(null);
  const [method, setMethod] = useState<string>(AUTO);
  const [teamMethod, setTeamMethod] = useState<PickedRef | null>(null);
  const [methodPicker, setMethodPicker] = useState(false);
  const [presets, setPresets] = useState<{ id: string; name: string }[]>([]);
  const [picking, setPicking] = useState<Exclude<SentenceSlot, "lpType"> | null>(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const files = useComposerAttachments("/uploads");
  const fileInput = useRef<HTMLInputElement>(null);
  /** 已经建好的企划（建会话失败后重试：只补会话，不再建一份） */
  const created = useRef<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (canEdit) methodologies().then(setPresets, () => setPresets([]));
  }, [canEdit]);

  const picks = useMemo(() => {
    const out: Partial<Record<SentenceSlot, SlotPick[]>> = {};
    if (lpType) out.lpType = [{ key: lpType, title: lpTypeLabel(lpType) }];
    for (const [slot, list] of Object.entries(refs)) out[slot as SentenceSlot] = (list ?? []).map((r) => ({ key: r.key, title: r.title, ...(r.note ? { note: r.note } : {}) }));
    return out;
  }, [lpType, refs]);
  const uploaded = files.attachments.filter((a) => a.status === "done" && a.uploadId);
  const kickoff = composeKickoff({ start, picks, hasFiles: uploaded.length > 0, notes });
  const blocker =
    attachmentsBlocker(files.attachments) ??
    (!start && !notes.trim()
      ? t("先选一种起点，或者写几句想做什么")
      : !filesSatisfied(start, files.attachments.filter((a) => a.status === "done"))
        ? start?.needsFiles === "image"
          ? t("加一张在投广告的截图，AI 才知道广告承诺了什么")
          : t("附上以前的构思文件（文档、表格、截图都行）")
        : null);

  if (!canEdit)
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <PageHeader title={t("新建企划")} width="standard" />
        <EmptyState icon={Lock} title={t("新建企划要编辑者权限")} description={t("可以请工作空间所有者把你设为编辑者。")} />
      </div>
    );

  const begin = async () => {
    setTried(true);
    if (busy || blocker) return;
    setBusy(true);
    const allRefs: PlanRef[] = Object.entries(refs).flatMap(([slot, list]) => (list ?? []).map(({ key: _k, ...r }) => ({ ...r, slot: slot as PlanRef["slot"] })));
    const designSpecId = spec === "none" ? null : spec === null ? (specs.latestId ?? null) : spec;
    const methodology = method === AUTO ? null : method === "team" ? (teamMethod?.id ? `object:${teamMethod.id}` : null) : method;
    const products = (refs.product ?? []).map((r) => r.title).join(t("plan-sentence::、"));
    try {
      // 附件同时存成这份企划的资产（intake.attachments，之后的会话也读得到），会话再认领同一批随第一句发出
      const plan =
        created.current ??
        (created.current = await createPlan({
          ...(products ? { name: products.slice(0, 80) } : {}),
          initial: { intake: { start: start?.id, ...(lpType ? { lpType } : {}), refs: allRefs, notes: notes.trim(), language: lang, designSpecId, methodology } },
          ...(uploaded.length ? { uploads: uploaded.map((a) => a.uploadId!) } : {}),
        }));
      // 这份企划的搭建会话：第一句交给它（会话里先调研再写诉求设计），附件认领进会话、随第一句发给模型
      const session = await post<Session>("/sessions", {
        name: t("企划「{name}」", { name: plan.name }).slice(0, 120),
        build: { kind: "plan", target: { id: plan.id, name: plan.name } },
        ...(uploaded.length ? { attachments: uploaded.map((a) => a.uploadId!) } : {}),
      });
      setOutbox(session.id, kickoff || t("plan-sentence::帮我把这份企划想清楚。"), [], { reasoningLevel: null, ...(uploaded.length ? { attachments: uploaded } : {}) });
      files.handOff(new Set(uploaded.map((a) => a.id)));
      markKickoff(plan.id);
      go({ name: "planEdit", id: plan.id });
    } catch (e) {
      const err = e as { status?: number; code?: unknown; message?: string };
      if (!(err?.status === 402 && isBillingErrorCode(err.code)))
        toast.error(created.current ? t("企划已经建好，但 AI 会话没开起来：{error}。再点一次「开始」只补会话，不会多建一份。", { error: err.message ?? "" }) : t("没能开始：{error}", { error: err.message ?? "" }));
      setBusy(false);
    }
  };

  const slotChip = (slot: SentenceSlot) => {
    const list = picks[slot] ?? [];
    const filled = list.length > 0;
    const label = SLOT_NAME[slot]();
    const text = filled ? list.map((p) => p.title).join(t("plan-sentence::、")) : label;
    const chip = (
      <button
        type="button"
        data-plan-slot={slot}
        aria-label={filled ? t("{slot}：{value}（点了重新挑）", { slot: label, value: text }) : t("挑{slot}", { slot: label })}
        onClick={slot === "lpType" ? undefined : () => setPicking(slot)}
        disabled={busy}
        className={cn(
          "relative hit-area mx-0.5 inline-flex max-w-[280px] items-center gap-1 rounded-md border px-2 py-0.5 align-baseline text-ui outline-none transition-colors duration-fast focus-visible:shadow-focus disabled:opacity-60",
          filled ? "border-accent-ink/40 bg-accent-soft text-ink" : "border-dashed border-border-strong text-ink-3 hover:border-accent-ink/50 hover:text-ink",
        )}
      >
        <span className="truncate">{text}</span>
        <ChevronDown aria-hidden className="size-3 shrink-0 opacity-60" />
      </button>
    );
    const clear = filled && (
      <button
        type="button"
        aria-label={t("清掉「{slot}」", { slot: label })}
        onClick={() => (slot === "lpType" ? setLpType("") : setRefs((r) => ({ ...r, [slot]: [] })))}
        className="relative hit-area -ml-1 mr-0.5 inline-flex size-4 items-center justify-center rounded-full text-ink-3 outline-none hover:text-ink focus-visible:shadow-focus"
      >
        <X aria-hidden className="size-3" />
      </button>
    );
    if (slot !== "lpType")
      return (
        <span key={slot} className="inline-flex items-center">
          {chip}
          {clear}
        </span>
      );
    return (
      <span key={slot} className="inline-flex items-center">
        <LpTypePopover value={lpType} onChange={setLpType}>
          {chip}
        </LpTypePopover>
        {clear}
      </span>
    );
  };

  const filesHint = start?.needsFiles === "image" ? t("在投广告的截图") : start?.needsFiles === "file" ? t("以前的构思、草稿或竞品页截图") : t("附件（可选）");
  const showBlocker = blocker && (tried || (start?.needsFiles && files.attachments.length === 0));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-plan-new>
      <PageHeader title={t("新建企划")} description={t("先想清楚写给谁、说什么、凭什么让人信，再做页面。AI 先查资料写出诉求与文案，你逐项采用。")} width="standard" />
      <div className="flex flex-col gap-4 px-4 pb-10 md:px-8">
        <div role="radiogroup" aria-label={t("从哪开始")} className="grid grid-cols-1 gap-2 md:grid-cols-3">
          {STARTS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="radio"
              aria-checked={startId === s.id}
              onClick={() => setStartId(startId === s.id ? null : s.id)}
              data-plan-start={s.id}
              disabled={busy}
              className={cn(
                "relative hit-area flex items-start gap-3 rounded-lg border bg-surface px-4 py-3 text-left outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus",
                startId === s.id ? "border-accent-ink ring-1 ring-accent-ink" : "border-border-soft hover:border-border-strong",
              )}
            >
              {s.id === "ready" ? <Lightbulb aria-hidden className={cn("mt-0.5 size-4 shrink-0", startId === s.id ? "text-accent-ink" : "text-ink-3")} /> : s.id === "ad" ? <ImagePlus aria-hidden className={cn("mt-0.5 size-4 shrink-0", startId === s.id ? "text-accent-ink" : "text-ink-3")} /> : <PenLine aria-hidden className={cn("mt-0.5 size-4 shrink-0", startId === s.id ? "text-accent-ink" : "text-ink-3")} />}
              <span className="min-w-0 flex-1">
                <span className="block text-ui font-medium text-ink">{s.title()}</span>
                <span className="block text-caption text-ink-3">{s.desc()}</span>
              </span>
            </button>
          ))}
        </div>

        <section aria-label={t("这次的企划")} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-plan-new-card>
          {start ? (
            <p className="m-0 text-body leading-[2.1] text-ink" data-plan-sentence>
              {start.parts.map((part, i) => (
                <span key={i}>
                  {i === 0 ? part.lead().replace(/^[，,。.]/, "") : part.lead()}
                  {part.slot && slotChip(part.slot)}
                </span>
              ))}
              {start.tail()}
            </p>
          ) : (
            <p className="m-0 text-caption text-ink-3">{t("先选上面一种起点，句子里的空可以从本体里挑；也可以直接在下面说想做什么。")}</p>
          )}
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={start ? 2 : 4}
            maxLength={8000}
            disabled={busy}
            aria-label={start ? t("补充说明") : t("想做什么")}
            placeholder={start ? t("还要补充什么？例如：这次主打「7 天见效」，代言人是 Yui，不要比价（可选）") : t("想做什么，说说看：卖什么、给谁看、从哪来、要什么结果…")}
            data-plan-notes
          />
          {files.attachments.length > 0 && (
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={t("附件")}>
              {files.attachments.map((a) => (
                <AttachmentChip key={a.id} a={a} onRemove={files.remove} onRetry={files.retry} />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-divider pt-3">
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              accept={start?.needsFiles === "image" ? "image/*" : undefined}
              onChange={(e) => {
                files.attach(Array.from(e.target.files ?? []));
                e.target.value = "";
              }}
            />
            <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()} disabled={busy} data-plan-attach>
              <Paperclip />
              {filesHint}
            </Button>
            <div className="flex items-center gap-1.5">
              <Label htmlFor="plan-new-lang" className="text-caption text-ink-2">
                {t("产出语言")}
              </Label>
              <Select value={lang} onValueChange={(v) => setLang(v as PlanLang)} disabled={busy}>
                <SelectTrigger id="plan-new-lang" size="sm" className="w-28" data-plan-lang>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLAN_LANGS.map((l) => (
                    <SelectItem key={l} value={l}>
                      {LANG_LABEL[l]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-1.5">
              <Label htmlFor="plan-new-method" className="text-caption text-ink-2">
                {t("方法")}
              </Label>
              <Select
                value={method}
                onValueChange={(v) => {
                  if (v === "team") return void setMethodPicker(true);
                  setMethod(v);
                }}
                disabled={busy}
              >
                <SelectTrigger id="plan-new-method" size="sm" className="w-44" data-plan-method>
                  <SelectValue>{method === AUTO ? t("交给 AI 判断") : method === "team" ? (teamMethod?.title ?? t("团队的方法")) : (presets.find((p) => p.id === method)?.name ?? method)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO} hint={t("按资料与页面类型挑构成的写法")}>
                    {t("交给 AI 判断")}
                  </SelectItem>
                  <SelectItem value="team" hint={t("从本体的背景记录里挑团队自己的方法")}>
                    {teamMethod ? teamMethod.title : t("团队的方法…")}
                  </SelectItem>
                  {presets.length > 0 && (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel>{t("行业预设")}</SelectLabel>
                        {presets.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </>
                  )}
                </SelectContent>
              </Select>
            </div>
            {specs.specs && specs.specs.length > 0 && (
              <div className="flex items-center gap-1.5" data-plan-spec>
                <Label htmlFor="plan-new-spec" className="text-caption text-ink-2">
                  {t("设计规范")}
                </Label>
                <DesignSpecPicker id="plan-new-spec" className="w-56 max-w-full" value={spec} onChange={setSpec} specs={specs.specs} latestId={specs.latestId} allowNone />
              </div>
            )}
            <div className="min-w-0 flex-1" />
            <Button onClick={() => void begin()} disabled={busy || (tried && !!blocker)} aria-describedby={showBlocker ? "plan-new-blocker" : undefined} data-plan-begin>
              {busy ? <Spinner className="size-3.5" /> : <Sparkles />}
              {busy ? t("正在开始…") : t("开始写诉求")}
            </Button>
          </div>
          {showBlocker && (
            <p id="plan-new-blocker" role="status" className="m-0 text-caption text-warn-fg">
              {blocker}
            </p>
          )}
        </section>
        <p className="m-0 text-caption text-ink-3">{t("开始后进入企划：AI 先查资料（你挑的本体对象、背景记录和网上的公开信息），再写诉求设计；写好的是提案，由你逐项采用。")}</p>
      </div>
      {picking && (
        <SourcePicker
          open
          onClose={() => setPicking(null)}
          title={t("挑{slot}", { slot: SLOT_NAME[picking]() })}
          description={t("从本体里挑对象、背景记录或分群，也可以挑 Kumi 资产；挑中的会连同相关背景一起交给 AI。")}
          slot={picking}
          value={refs[picking] ?? []}
          onChange={(list) => setRefs((r) => ({ ...r, [picking]: list }))}
        />
      )}
      <SourcePicker
        open={methodPicker}
        onClose={() => setMethodPicker(false)}
        title={t("挑团队的方法")}
        description={t("团队记在本体里的做法（背景记录）：构成按它来写。")}
        value={teamMethod ? [teamMethod] : []}
        single
        contextOnly
        onChange={(list) => {
          const m = list[0] ?? null;
          setTeamMethod(m);
          setMethod(m ? "team" : AUTO);
        }}
      />
    </div>
  );
}

/** 页面类型：五类 + 其他，或者自己写一个（照 Ptengine LpTypeCards） */
function LpTypePopover({ value, onChange, children }: { value: string; onChange: (v: string) => void; children: React.ReactElement }) {
  const [open, setOpen] = useState(false);
  const known = LP_TYPE_OPTIONS.some((o) => o.id === value);
  const [custom, setCustom] = useState(known ? "" : value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-80 p-2" data-plan-lptype>
        <div role="radiogroup" aria-label={t("页面类型")} className="flex flex-col gap-0.5">
          {LP_TYPE_OPTIONS.map((o) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={value === o.id}
              onClick={() => (onChange(o.id), setOpen(false))}
              className={cn("relative hit-area flex flex-col items-start rounded-md px-2 py-1.5 text-left outline-none transition-colors duration-fast hover:bg-hover focus-visible:shadow-focus", value === o.id && "bg-selected")}
            >
              <span className="text-ui font-medium text-ink">{o.label()}</span>
              <span className="text-caption text-ink-3">{o.desc()}</span>
            </button>
          ))}
        </div>
        <form
          className="mt-2 flex items-center gap-1.5 border-t border-divider pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!custom.trim()) return;
            onChange(custom.trim().slice(0, 80));
            setOpen(false);
          }}
        >
          <Input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t("自己写，例如「招聘页」")} aria-label={t("自己写页面类型")} className="h-7 min-w-0 flex-1 text-caption" />
          <Button type="submit" size="sm" variant="secondary" disabled={!custom.trim()}>
            {t("用这个")}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
