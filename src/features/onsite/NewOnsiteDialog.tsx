// 新建站内触达（计划 2026-11-22-ptengine-native Task 30；设计 §9.5；静态稿 p5-02）：原地打开的对话框——
// 一句「想对谁、在什么时候、说什么？」+ 三个起点（从本体人群 / 从企划画像 / 一句话）+ 形式 + 投到哪（Kumi 落地页 / 客户站网址 + 追踪代码检测）→「生成草稿」。
// 生成中可以取消（已建的空白草稿留着，重新生成接着用；关掉对话框就移到回收站）；失败可以重试，或先建空白草稿自己写。做好打开编辑页「创意」。
// 各处入口（资产库、本体人群对象、企划画像卡（一个 / 全部）、落地页发布页、档案详情、「今天」方案卡）都打开它并预选（model.ts startPrefill）。
// 「给所有画像做站内触达」= 一个画像一条，共用投到哪与形式；生成完一张卡一起发布（PublishDialog 批量）。
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, CircleCheck, ExternalLink, Megaphone, PencilLine, Send, Sparkles, TriangleAlert, X } from "lucide-react";
import { del } from "@/api";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Combobox } from "@/components/Combobox";
import { SearchInput } from "@/components/SearchInput";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { OnsiteForm, OnsiteStart } from "../../../shared/onsite/schema.ts";
import type { OnsiteAudienceList, OnsiteListItem, OnsiteInterpretation, OnsitePersonaOption, OnsiteProfileFor, OnsiteProfileState, OnsiteSitePrecheck, OnsiteView } from "../../../shared/onsite/api.ts";
import { conditionsText } from "../../../shared/onsite/describe.ts";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AudiencePicker } from "./AudiencePicker";
import type { LandingPageSummary } from "../../../shared/landing-pages/api.ts";
import { listLandingPages } from "@/features/landing-pages/api";
import { listOnsite, interpretOnsiteBrief, setOnsiteTargeting, setOnsiteTargetingResult, checkOnsiteSite, createOnsite, createOnsiteForPersonas, generateOnsiteDraftAbortable, getOnsite, markOnsiteInstalled, onsiteAudiences, onsitePersonaOptions, onsiteProfileFor, onsiteProfiles, precheckOnsiteSite } from "./api";
import { InstallHelp, unreachableText } from "./SiteCheck";
import { PublishDialog } from "./PublishDialog";
import { generateBlocker, listColumns, startPrefill, type DialogTarget, type OnsiteTouchpoint } from "./model";

type Step = "interpret" | "create" | "site" | "targeting" | "generate";
type Phase =
  | { kind: "form"; note?: string }
  | { kind: "interpreting" }
  | { kind: "confirm"; interp: OnsiteInterpretation }
  | { kind: "working"; step: Step }
  | { kind: "failed"; message: string; detail: string | null }
  | { kind: "batch"; items: BatchItem[]; running: boolean };
type BatchItem = { id: string; name: string; state: "waiting" | "writing" | "done" | "failed" | "cancelled"; message?: string; /** 画像还没关联人群：发布前要选（列表里就地选） */ needsAudience?: boolean; view?: OnsiteView; /** 一行里写的人群 */ label?: string };

/** AI 没写成的说法：给人话，技术细节折叠（复核 6） */
export function aiFailure(e: { code?: string; message?: string }): { message: string; detail: string | null } {
  const raw = e.message ?? "";
  const human =
    e.code === "onsite_ai_failed"
      ? t("模型暂时没有响应，可以重试。")
      : e.code === "onsite_ai_invalid"
        ? t("AI 这次写的不合格，没有写进去，可以重试。")
        : e.code === "onsite_ai_no_model"
          ? t("工作空间还没有能用的模型连接：先在设置里连一个模型。")
          : raw || t("草稿没写完");
  return { message: human, detail: raw && raw !== human ? raw : null };
}

const PLACEMENTS: { form: OnsiteForm; placement: OnsiteInterpretation["placement"]; label: () => string }[] = [
  { form: "popup", placement: "center", label: () => t("弹窗 · 居中") },
  { form: "popup", placement: "bottom_right", label: () => t("弹窗 · 右下角") },
  { form: "sticky_bar", placement: "top", label: () => t("悬浮条 · 顶部") },
  { form: "sticky_bar", placement: "bottom", label: () => t("悬浮条 · 底部") },
];

const START_OPTIONS: { value: OnsiteStart; title: () => string; desc: () => string }[] = [
  { value: "segment", title: () => t("从本体人群"), desc: () => t("选一个人群") },
  { value: "persona", title: () => t("从企划画像"), desc: () => t("用画像的 JTBD 与诉求") },
  { value: "sentence", title: () => t("一句话"), desc: () => t("只用上面这句话") },
];

export function NewOnsiteDialog({ open, onClose, from, onImportProfile }: { open: boolean; onClose: () => void; from: OnsiteTouchpoint; /** 资产库里：没有档案时「导入 Ptengine 档案…」 */ onImportProfile?: () => void }) {
  return open ? <DialogInner from={from} onClose={onClose} onImportProfile={onImportProfile} /> : null;
}

function DialogInner({ from, onClose, onImportProfile }: { from: OnsiteTouchpoint; onClose: () => void; onImportProfile?: () => void }) {
  const init = useMemo(() => startPrefill(from), []); // eslint-disable-line react-hooks/exhaustive-deps
  const titleId = useId();
  const briefId = useId();
  const [brief, setBrief] = useState(init.brief);
  const [start, setStart] = useState<OnsiteStart>(init.start);
  const [form, setForm] = useState<OnsiteForm>("popup");
  const [segment, setSegment] = useState<{ oid: string; ontologyId: string | null; name: string } | null>(init.segment ? { ...init.segment, ontologyId: null } : null);
  const [persona, setPersona] = useState<{ planId: string; name: string } | null>(init.persona);
  const [batch, setBatch] = useState<{ planId: string; names: string[]; picked: string[] } | null>(init.personas ? { ...init.personas, picked: init.personas.names } : null);
  const [target, setTarget] = useState<DialogTarget>(init.target);
  const [urlText, setUrlText] = useState(init.target.kind === "url" ? init.target.url : "");
  const [manual, setManual] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const created = useRef<string | null>(null);
  const opened = useRef(false);
  const abort = useRef<AbortController | null>(null);

  // 档案（有没有、连接、套餐）
  const [profiles, setProfiles] = useState<OnsiteProfileState[] | null>(null);
  useEffect(() => {
    onsiteProfiles().then((r) => setProfiles(r.items), () => setProfiles([]));
  }, []);
  // 落地页
  const [pages, setPages] = useState<LandingPageSummary[] | null>(null);
  useEffect(() => {
    listLandingPages().then((r) => setPages(r.pages), () => setPages([]));
  }, []);
  // 投到哪 → 档案
  const [pageFor, setPageFor] = useState<OnsiteProfileFor | null>(null);
  const [site, setSite] = useState<OnsiteSitePrecheck | null>(null);
  const [siteBusy, setSiteBusy] = useState(false);
  const [siteErr, setSiteErr] = useState<string | null>(null);
  const [pickedProfile, setPickedProfile] = useState<string | null>(init.profileId);
  useEffect(() => {
    setPageFor(null);
    if (target.kind !== "page" || !target.pageId) return;
    let live = true;
    onsiteProfileFor({ pageId: target.pageId }).then((r) => live && setPageFor(r), () => live && setPageFor(null));
    return () => void (live = false);
  }, [target]);
  const runSiteCheck = useCallback(
    async (url: string, profileId?: string) => {
      if (!/^https?:\/\/[^\s/?#]+/i.test(url.trim())) return;
      setSiteBusy(true);
      setSiteErr(null);
      try {
        setSite(await precheckOnsiteSite({ url: url.trim(), ...(profileId ? { profileId } : {}) }));
      } catch (e) {
        setSite(null);
        setSiteErr((e as Error).message);
      } finally {
        setSiteBusy(false);
      }
    },
    [],
  );
  const derived = target.kind === "page" ? (pageFor?.profile ?? null) : (site?.profile && site.via ? site.profile : null);
  const candidates = target.kind === "page" ? (pageFor?.candidates ?? []) : (site?.candidates ?? []);
  const hidden = target.kind === "url" ? !!site?.hidden : false;
  const needProfile = !derived && candidates.length > 1;
  const profileId = derived?.id ?? (candidates.length === 1 ? candidates[0]!.id : pickedProfile && candidates.some((c) => c.id === pickedProfile) ? pickedProfile : null);
  // 本体人群列哪个档案的：投到哪推出来的 > 人选的 > 预选的 > 第一个
  const segProfileId = profileId ?? pickedProfile ?? profiles?.[0]?.id ?? null;
  const [segList, setSegList] = useState<OnsiteAudienceList | null | "error">(null);
  const [segQ, setSegQ] = useState("");
  useEffect(() => {
    if (start !== "segment" || !segProfileId) return;
    let live = true;
    setSegList(null);
    onsiteAudiences(segProfileId).then((r) => live && setSegList(r), () => live && setSegList("error"));
    return () => void (live = false);
  }, [start, segProfileId]);
  // 预选的人群：在列表里补上本体编号；投到哪换了档案、人群不属于它时清掉
  useEffect(() => {
    if (!segment || !segList || segList === "error") return;
    const hit = segList.items.find((i) => i.ref.oid === segment.oid);
    if (hit && !segment.ontologyId) setSegment({ oid: hit.ref.oid, ontologyId: hit.ref.ontologyId, name: hit.name });
    if (!hit && segList.profile.id === profileId) setSegment(null);
  }, [segList]); // eslint-disable-line react-hooks/exhaustive-deps
  // 画像
  const [personaQ, setPersonaQ] = useState("");
  const [personaList, setPersonaList] = useState<OnsitePersonaOption[] | null>(null);
  useEffect(() => {
    if (start !== "persona") return;
    const timer = setTimeout(() => onsitePersonaOptions(personaQ).then((r) => setPersonaList(r.items), () => setPersonaList([])), personaQ ? 250 : 0);
    return () => clearTimeout(timer);
  }, [start, personaQ]);

  const blocker = batch
    ? !batch.picked.length
      ? t("至少选一个画像")
      : generateBlocker({ start: "persona", brief, segment: null, persona: null, personas: { names: batch.picked }, target, needProfile, profileId, hidden })
    : generateBlocker({ start, brief, segment, persona, personas: null, target, needProfile, profileId, hidden });
  const noProfiles = profiles !== null && profiles.length === 0;
  const chosenProfile = profiles?.find((p) => p.id === (profileId ?? segProfileId)) ?? null;

  /** 建好但还没打开的草稿：关掉对话框时移到回收站（没给人看过，不留一条空的） */
  const close = useCallback(() => {
    abort.current?.abort();
    const id = created.current;
    if (id && !opened.current) void del(`/assets/${id}`).catch(() => undefined);
    onClose();
  }, [onClose]);
  const openEditor = (id: string) => {
    opened.current = true;
    onClose();
    go({ name: "onsiteEdit", id });
  };

  const targetBody = (): { pageId: string } | { url: string } => (target.kind === "page" ? { pageId: target.pageId! } : { url: urlText.trim() });
  /** 客户站：建好后按这条记一次检测结论（找到了 / 人说用标签管理器装好了） */
  const recordSite = async (id: string) => {
    if (target.kind !== "url") return;
    if (manual) await markOnsiteInstalled(id, true).catch(() => undefined);
    else if (site?.outcome === "found") await checkOnsiteSite(id).catch(() => undefined);
  };

  /** 一句话起点：先让 AI 复述理解（人群 / 形式·位置），人确认（可改）后再生成——人群按理解写进草稿，不静默换成全部访客 */
  const [interp, setInterp] = useState<OnsiteInterpretation | null>(null);
  const [pickAudience, setPickAudience] = useState(false);
  const interpret = async () => {
    setPhase({ kind: "interpreting" });
    try {
      const r = await interpretOnsiteBrief({ brief: brief.trim(), ...(profileId ? { profileId } : {}) });
      setInterp(r);
      setPhase({ kind: "confirm", interp: r });
    } catch (e) {
      setPhase({ kind: "failed", ...aiFailure(e as { code?: string; message?: string }) });
    }
  };
  const generate = async () => {
    if (blocker) return;
    if (batch) return void generateBatch();
    if (start === "sentence" && !created.current && phase.kind !== "confirm") return void interpret();
    const useInterp = start === "sentence" ? interp : null;
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      let id = created.current;
      if (id) {
        // 上次取消 / 失败后重试：服务端可能已经写完了（取消只是不等）
        const cur = await getOnsite(id);
        if (cur.creativeRev > 0) return openEditor(id);
      } else {
        setPhase({ kind: "working", step: "create" });
        const ref = start === "segment" && segment?.ontologyId ? { ontologyId: segment.ontologyId, oid: segment.oid } : start === "persona" && persona ? { planId: persona.planId, name: persona.name } : undefined;
        const v: OnsiteView = await createOnsite({ start, ...(ref ? { ref } : {}), ...(brief.trim() ? { brief: brief.trim() } : {}), target: targetBody(), ...(profileId ? { profileId } : {}), form: useInterp?.form ?? form });
        id = v.id;
        created.current = id;
        if (target.kind === "url") {
          setPhase({ kind: "working", step: "site" });
          await recordSite(id);
        }
        if (useInterp) {
          // 按确认过的理解写人群与位置
          setPhase({ kind: "working", step: "targeting" });
          const cur = await getOnsite(id);
          await setOnsiteTargeting(id, { baseUpdatedAt: cur.updatedAt, audience: useInterp.audience, rules: { ...(cur.rules as Record<string, unknown>), placement: useInterp.placement } as never });
        }
      }
      if (ctrl.signal.aborted) return;
      setPhase({ kind: "working", step: "generate" });
      await generateOnsiteDraftAbortable(id, { baseRev: 0, ...(brief.trim() ? { brief: brief.trim() } : {}) }, ctrl.signal);
      openEditor(id);
    } catch (e) {
      if (ctrl.signal.aborted) return setPhase({ kind: "form", note: t("已停下：草稿还没写好。可以重新生成，或先建空白草稿自己写。") });
      const err = e as { code?: string; message?: string; details?: { candidates?: { id: string }[] } };
      if (err.code === "onsite_profile_required") return setPhase({ kind: "form", note: t("看不出这条要投在哪个档案上：在下面选一个档案。") });
      setPhase({ kind: "failed", ...aiFailure(err) });
    }
  };

  const generateBatch = async () => {
    if (!batch) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({ kind: "working", step: "create" });
    let items: BatchItem[];
    try {
      const r = await createOnsiteForPersonas({ planId: batch.planId, personas: batch.picked, target: targetBody(), ...(profileId ? { profileId } : {}), form });
      items = r.items.map((v) => ({ id: v.id, name: v.personaRef?.name ?? v.name, state: "waiting" }));
      for (const v of r.items) await recordSite(v.id);
    } catch (e) {
      return setPhase({ kind: "failed", ...aiFailure(e as { code?: string; message?: string }) });
    }
    opened.current = true; // 批量建好的草稿都留着（列在完成页上，可以逐条打开）
    setPhase({ kind: "batch", items, running: true });
    for (let i = 0; i < items.length; i++) {
      if (ctrl.signal.aborted) {
        items = items.map((x) => (x.state === "waiting" ? { ...x, state: "cancelled" } : x));
        break;
      }
      items = items.map((x, k) => (k === i ? { ...x, state: "writing" } : x));
      setPhase({ kind: "batch", items, running: true });
      try {
        await generateOnsiteDraftAbortable(items[i]!.id, { baseRev: 0, ...(brief.trim() ? { brief: brief.trim() } : {}) }, ctrl.signal);
        items = items.map((x, k) => (k === i ? { ...x, state: "done" } : x));
      } catch (e) {
        items = items.map((x, k) => (k === i ? { ...x, state: ctrl.signal.aborted ? "cancelled" : "failed", message: (e as Error).message } : x));
      }
      setPhase({ kind: "batch", items, running: true });
    }
    // 写完：画像还没关联人群的标出来（发布会被拦），在列表里就地选
    const rows = new Map((await listOnsite().catch(() => ({ items: [] as OnsiteListItem[] }))).items.map((r) => [r.id, r]));
    items = await Promise.all(items.map(async (x) => {
      const v = await getOnsite(x.id).catch(() => null);
      const row = rows.get(x.id);
      return v ? { ...x, view: v, needsAudience: v.audience.source === "persona" && !v.audience.segment, label: row ? listColumns(row, { multiProfile: false }).audience.sub ?? undefined : undefined } : x;
    }));
    setPhase({ kind: "batch", items, running: false });
  };
  const [batchPick, setBatchPick] = useState<BatchItem | null>(null);

  const [publishIds, setPublishIds] = useState<string[] | null>(null);
  const working = phase.kind === "working" || (phase.kind === "batch" && phase.running);
  const materials = [
    start === "segment" && segment ? t("人群「{name}」", { name: segment.name }) : null,
    start === "persona" && persona ? t("画像「{name}」", { name: persona.name }) : null,
    batch ? t("{n} 个画像", { n: batch.picked.length }) : null,
    target.kind === "page" && target.pageId ? t("页面「{name}」", { name: pages?.find((p) => p.id === target.pageId)?.name ?? "—" }) : target.kind === "url" ? urlText.trim() : null,
    brief.trim() ? t("你写的那句话") : null,
  ].filter(Boolean) as string[];

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent size="lg" aria-labelledby={titleId} data-onsite-new onOpenAutoFocus={(e) => (e.preventDefault(), document.getElementById(init.focus === "brief" || from.from === "library" ? briefId : `${briefId}-start`)?.focus())}>
        <DialogHeader>
          <DialogTitle id={titleId}>{batch ? t("给画像做站内触达") : t("新建站内触达")}</DialogTitle>
          <DialogDescription>{t("说一句想对谁、什么时候、说什么。AI 出草稿，你看过、点了发布才会投放。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4">
          {noProfiles ? (
            <div className="flex flex-col items-start gap-2 rounded-md bg-surface-2 px-3 py-3 text-ui text-ink-2" data-onsite-new-no-profile>
              <span>{t("站内触达投在 Ptengine 档案的网站上（弹窗、悬浮条由档案的追踪代码显示）。先导入一个档案。")}</span>
              {onImportProfile && (
                <Button size="sm" onClick={() => (onClose(), onImportProfile())}>
                  {t("导入 Ptengine 档案…")}
                </Button>
              )}
            </div>
          ) : phase.kind === "interpreting" ? (
            <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-md border border-border-soft p-4 text-ui text-ink" data-onsite-new-interpreting>
              <Spinner className="size-4" />
              {t("AI 在理解这句话：对谁、什么形式、放在哪…")}
            </div>
          ) : phase.kind === "confirm" ? (
            <Restatement
              brief={brief}
              interp={phase.interp}
              pageLabel={target.kind === "page" ? (pages?.find((p) => p.id === target.pageId)?.name ?? "—") : urlText.trim().replace(/^https?:\/\//, "")}
              onAudience={() => setPickAudience(true)}
              onPlacement={(x) => {
                const next = { ...phase.interp, form: x.form, placement: x.placement };
                setInterp(next);
                setPhase({ kind: "confirm", interp: next });
              }}
              onPage={() => setPhase({ kind: "form" })}
            />
          ) : phase.kind === "working" ? (
            <WorkingSteps step={phase.step} url={target.kind === "url"} sentence={start === "sentence"} materials={materials} />
          ) : phase.kind === "failed" ? (
            <div role="alert" className="flex flex-col gap-2 rounded-md bg-err-bg px-3 py-3 text-ui text-err-fg" data-onsite-new-failed>
              <span>
                <strong className="font-medium">{t("草稿没写完：")}</strong>
                {phase.message}
              </span>
              <span className="text-caption">{t("你写的那句话和选的都还在。")}</span>
              {phase.detail && (
                <details className="text-caption text-ink-3">
                  <summary className="cursor-pointer">{t("技术细节")}</summary>
                  <span className="mt-1 block break-words">{phase.detail}</span>
                </details>
              )}
            </div>
          ) : phase.kind === "batch" ? (
            <BatchProgress items={phase.items} running={phase.running} onOpen={openEditor} onPickAudience={setBatchPick} />
          ) : (
            <>
              {phase.note && (
                <p role="status" className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-onsite-new-note>
                  {phase.note}
                </p>
              )}
              <label htmlFor={briefId} className="sr-only">
                {t("想对谁、在什么时候、说什么？")}
              </label>
              <Textarea
                id={briefId}
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                rows={2}
                maxLength={1000}
                placeholder={t("例：对回访但没领取试用装的人，离开时提醒库存不多了")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), void generate());
                }}
                data-onsite-new-brief
              />
              {!batch && (
                <div role="radiogroup" aria-label={t("从哪里出发")} className="grid grid-cols-3 gap-2" data-onsite-new-starts>
                  {START_OPTIONS.map((o, i) => (
                    <label key={o.value} className={cn("relative flex cursor-pointer gap-2 rounded-lg border px-3 py-2.5 transition-colors duration-fast focus-within:shadow-focus", start === o.value ? "border-accent-ink bg-accent-soft/50" : "border-border-soft hover:border-border-strong hover:bg-hover")} data-onsite-start={o.value}>
                      <input id={i === 0 ? `${briefId}-start` : undefined} type="radio" name="onsite-new-start" className="mt-0.5 size-4 shrink-0 accent-ink" checked={start === o.value} onChange={() => setStart(o.value)} />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className={cn("text-ui text-ink", start === o.value && "font-medium")}>{o.title()}</span>
                        <span className="text-caption text-ink-3">{o.desc()}</span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              {/* 起点的细节 */}
              {batch ? (
                <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0" data-onsite-new-batch>
                  <legend className="mb-1 p-0 text-caption font-medium text-ink-2">{t("给哪些画像各做一条（共用投到哪与形式，文案各写各的）")}</legend>
                  {batch.names.map((n) => (
                    <label key={n} className="flex w-fit cursor-pointer items-center gap-2 text-ui text-ink">
                      <Checkbox checked={batch.picked.includes(n)} onCheckedChange={(v) => setBatch({ ...batch, picked: v === true ? [...batch.picked, n] : batch.picked.filter((x) => x !== n) })} />
                      <span data-user-content>{n}</span>
                    </label>
                  ))}
                </fieldset>
              ) : start === "segment" ? (
                <div className="flex flex-col gap-2" data-onsite-new-segments>
                  {(profiles?.length ?? 0) > 1 && !profileId && (
                    <ProfileSelect profiles={profiles!} value={segProfileId} onChange={(v) => (setPickedProfile(v), setSegment(null))} label={t("哪个档案的人群")} />
                  )}
                  {segList === null ? (
                    <Skeleton className="h-28" />
                  ) : segList === "error" ? (
                    <p role="alert" className="m-0 text-caption text-err-fg">
                      {t("人群没取到，稍后再试；也可以用「一句话」起点。")}
                    </p>
                  ) : segList.ontology === "pending" ? (
                    <div className="flex flex-col items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-onsite-new-pending>
                      <span>{t("本体里的「人群」类型还在草稿里：能发布公共本体的人发布后，这里就能选。")}</span>
                      <span className="flex flex-wrap gap-2">
                        <Button size="sm" variant="secondary" onClick={() => (onClose(), go({ name: "ontologyCore" }))}>
                          {t("去本体发布")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setStart("sentence")}>
                          {t("先用一句话（条件人群 / 全部访客）")}
                        </Button>
                      </span>
                    </div>
                  ) : !segList.items.length ? (
                    <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("档案「{name}」在 Ptengine 里还没有分群。可以从「一句话」出发，生成后再定人群。", { name: segList.profile.name })}</p>
                  ) : (
                    <>
                      {segList.items.length > 6 && <SearchInput value={segQ} onChange={setSegQ} placeholder={t("搜索人群")} />}
                      <div role="radiogroup" aria-label={t("档案「{name}」的人群", { name: segList.profile.name })} className="flex max-h-56 flex-col overflow-y-auto rounded-lg border border-border-soft">
                        {segList.items
                          .filter((it) => !segQ.trim() || `${it.name} ${it.rule ?? ""}`.toLowerCase().includes(segQ.trim().toLowerCase()))
                          .map((it) => (
                            <label key={it.ref.oid} className={cn("flex cursor-pointer items-start gap-2.5 border-b border-divider px-3 py-2 last:border-b-0 hover:bg-hover", segment?.oid === it.ref.oid && "bg-accent-soft/50")} data-onsite-new-segment={it.name}>
                              <input type="radio" name="onsite-new-segment" className="mt-1 size-4 shrink-0 accent-ink" checked={segment?.oid === it.ref.oid} onChange={() => setSegment({ oid: it.ref.oid, ontologyId: it.ref.ontologyId, name: it.name })} />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="text-ui font-medium text-ink" data-user-content>
                                  {it.name}
                                </span>
                                {it.rule && (
                                  <span className="truncate text-caption text-ink-3" title={it.rule} data-user-content>
                                    {it.rule}
                                  </span>
                                )}
                              </span>
                              <span className="flex shrink-0 flex-col items-end text-caption text-ink-3">
                                <span data-user-content>{segList.profile.name}</span>
                                <span title={t("Ptengine 没有给分群的人数，规模暂时看不到")}>{t("规模暂无")}</span>
                              </span>
                            </label>
                          ))}
                      </div>
                    </>
                  )}
                </div>
              ) : start === "persona" ? (
                <div className="flex flex-col gap-2" data-onsite-new-personas>
                  <SearchInput value={personaQ} onChange={setPersonaQ} placeholder={t("搜索企划或画像")} />
                  {personaList === null ? (
                    <Skeleton className="h-28" />
                  ) : (
                    <div role="radiogroup" aria-label={t("企划画像")} className="flex max-h-56 flex-col overflow-y-auto rounded-lg border border-border-soft">
                      {persona && !personaList.some((p) => p.planId === persona.planId && p.persona === persona.name) && (
                        <PersonaRow p={{ planId: persona.planId, planName: "", persona: persona.name, job: null, linked: null }} on onPick={() => undefined} />
                      )}
                      {personaList.map((p) => (
                        <PersonaRow key={`${p.planId}:${p.persona}`} p={p} on={persona?.planId === p.planId && persona.name === p.persona} onPick={() => setPersona({ planId: p.planId, name: p.persona })} />
                      ))}
                      {!personaList.length && !persona && <p className="m-0 px-3 py-3 text-caption text-ink-3">{personaQ ? t("没有匹配「{q}」的画像", { q: personaQ }) : t("还没有带画像的企划。在企划的诉求设计里写好画像，就能从画像出发。")}</p>}
                    </div>
                  )}
                  <p className="m-0 text-caption text-ink-3">{t("画像的 JTBD、诉求轴与核心文案一起带入。没关联人群的画像，生成后在「投放」里让 AI 推荐最接近的人群。")}</p>
                </div>
              ) : (
                <p className="m-0 text-caption text-ink-3" data-onsite-new-sentence>
                  {t("AI 先复述它的理解（对谁、什么形式、放在哪），你确认或改过之后再写文案。")}
                </p>
              )}

              {/* 形式 + 投到哪 */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink-2" id={`${titleId}-where`}>
                    {t("投到哪")}
                  </span>
                  {start !== "sentence" && <span className="flex items-center gap-2">
                    <span className="text-caption text-ink-3" aria-hidden>
                      {t("形式")}
                    </span>
                    <Segmented
                      aria-label={t("形式")}
                      value={form}
                      onChange={setForm}
                      options={[
                        { value: "popup", label: t("弹窗") },
                        { value: "sticky_bar", label: t("悬浮条") },
                      ]}
                    />
                  </span>}
                </div>
                <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby={`${titleId}-where`}>
                  <Segmented
                    aria-label={t("投到哪")}
                    value={target.kind}
                    onChange={(k) => (setTarget(k === "page" ? { kind: "page", pageId: init.target.kind === "page" ? init.target.pageId : null } : { kind: "url", url: urlText }), setSite(null))}
                    options={[
                      { value: "page", label: t("Kumi 落地页") },
                      { value: "url", label: t("客户站网址") },
                    ]}
                  />
                  {target.kind === "page" ? (
                    <div className="min-w-0 flex-1">
                      <Combobox
                        label={t("落地页")}
                        placeholder={pages === null ? t("正在加载…") : pages.length ? t("选一个落地页") : t("还没有落地页")}
                        searchPlaceholder={t("搜索落地页")}
                        options={(pages ?? []).map((p) => ({ value: p.id, label: p.name, description: p.url?.replace(/^https?:\/\//, "") ?? t("还没发布") }))}
                        value={target.pageId ?? undefined}
                        onChange={(v) => setTarget({ kind: "page", pageId: v })}
                        data-onsite-new-page
                      />
                    </div>
                  ) : (
                    <Input
                      className="h-8 min-w-0 flex-1 font-mono text-caption"
                      value={urlText}
                      placeholder="https://www.example.com/"
                      aria-label={t("客户站网址")}
                      onChange={(e) => (setUrlText(e.target.value), setTarget({ kind: "url", url: e.target.value }), setSite(null))}
                      onBlur={() => void runSiteCheck(urlText, pickedProfile ?? undefined)}
                      onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void runSiteCheck(urlText, pickedProfile ?? undefined))}
                      data-onsite-new-url
                    />
                  )}
                </div>
                <TargetStatus target={target} pageFor={pageFor} site={site} siteBusy={siteBusy} siteErr={siteErr} manual={manual} onManual={setManual} profile={chosenProfile} onRecheck={() => void runSiteCheck(urlText, profileId ?? undefined)} />
                {needProfile && (
                  <ProfileSelect
                    profiles={(profiles ?? []).filter((p) => candidates.some((c) => c.id === p.id))}
                    value={profileId}
                    onChange={(v) => (setPickedProfile(v), target.kind === "url" && void runSiteCheck(urlText, v))}
                    label={t("这条投在哪个档案上")}
                    required
                  />
                )}
                {chosenProfile && chosenProfile.status === "reconnect" && (
                  <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg">
                    <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                    {chosenProfile.canReconnect ? t("档案「{name}」需要重新连接：草稿可以先做，发布前到档案详情重新连接。", { name: chosenProfile.name }) : t("档案「{name}」需要重新连接：草稿可以先做，发布前请联系 {contact} 重新连接。", { name: chosenProfile.name, contact: chosenProfile.contact ?? "—" })}
                  </p>
                )}
                {chosenProfile && chosenProfile.plan === "excluded" && (
                  <p className="m-0 flex flex-wrap items-center gap-1.5 text-caption text-warn-fg" data-onsite-new-plan-excluded>
                    <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
                    {t("档案「{name}」的 Ptengine 套餐不含站内触达（或已到可投放数量上限）：草稿可以先做，升级后就能发布。", { name: chosenProfile.name })}
                    <a href={chosenProfile.ptengineUrl} target="_blank" rel="noreferrer noopener" className="relative hit-area inline-flex items-center gap-0.5 text-accent-ink">
                      {t("到 Ptengine 升级")}
                      <ExternalLink aria-hidden className="size-3" />
                    </a>
                  </p>
                )}
              </div>
            </>
          )}
        </DialogBody>
        <DialogFooter
          start={
            phase.kind === "form" && !noProfiles ? (
              blocker ? (
                <span id={`${titleId}-blocker`} className="text-caption text-warn-fg" data-onsite-new-blocker>
                  {t("还差一步：{what}", { what: blocker })}
                </span>
              ) : (
                <span className="text-caption text-ink-3">{t("草稿不影响访客，可以删除")}</span>
              )
            ) : undefined
          }
        >
          {phase.kind === "interpreting" ? (
            <Button variant="secondary" onClick={() => setPhase({ kind: "form" })}>
              {t("取消")}
            </Button>
          ) : phase.kind === "confirm" ? (
            <>
              <Button variant="ghost" onClick={() => (setInterp(null), setPhase({ kind: "form" }))} data-onsite-new-back>
                {t("改一下那句话")}
              </Button>
              <Button onClick={() => void generate()} data-onsite-new-confirm>
                <Sparkles />
                {t("按这个理解生成")}
              </Button>
            </>
          ) : phase.kind === "working" ? (
            <Button variant="secondary" onClick={() => abort.current?.abort()} data-onsite-new-cancel>
              {t("取消")}
            </Button>
          ) : phase.kind === "failed" ? (
            <>
              <Button variant="ghost" onClick={close}>
                {t("关闭")}
              </Button>
              {created.current && (
                <Button variant="secondary" onClick={() => openEditor(created.current!)} data-onsite-new-blank>
                  <PencilLine />
                  {t("先建空白草稿")}
                </Button>
              )}
              <Button onClick={() => void generate()} data-onsite-new-retry>
                {t("重试")}
              </Button>
            </>
          ) : phase.kind === "batch" ? (
            phase.running ? (
              <Button variant="secondary" onClick={() => abort.current?.abort()}>
                {t("停下")}
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={onClose}>
                  {t("关闭")}
                </Button>
                {phase.items.some((i) => i.state === "done") && (
                  <Button onClick={() => setPublishIds(phase.items.filter((i) => i.state === "done").map((i) => i.id))} data-onsite-new-publish-all>
                    <Send />
                    {t("一起发布…")}
                  </Button>
                )}
              </>
            )
          ) : noProfiles ? (
            <Button variant="ghost" onClick={close}>
              {t("关闭")}
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={close}>
                {t("取消")}
              </Button>
              {created.current && phase.kind === "form" && phase.note && (
                <Button variant="secondary" onClick={() => openEditor(created.current!)} data-onsite-new-blank>
                  <PencilLine />
                  {t("先建空白草稿")}
                </Button>
              )}
              <Button onClick={() => void generate()} disabled={!!blocker || working} aria-describedby={blocker ? `${titleId}-blocker` : undefined} data-onsite-new-generate>
                <Sparkles />
                {batch ? t("生成 {n} 条草稿", { n: batch.picked.length }) : start === "sentence" ? t("看 AI 的理解") : t("生成草稿")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      {phase.kind === "confirm" && profileId && (
        <AudiencePicker
          open={pickAudience}
          onClose={() => setPickAudience(false)}
          current={phase.interp.audience}
          profile={{ id: profileId, name: chosenProfile?.name ?? null }}
          planAudience={null}
          ptengineUrl={chosenProfile?.ptengineUrl ?? null}
          onPick={(p) => {
            const next = { ...phase.interp, audience: p.audience, segmentName: p.audience.source === "segment" ? p.label : null };
            setInterp(next);
            setPhase({ kind: "confirm", interp: next });
          }}
        />
      )}
      {batchPick?.view && (
        <AudiencePicker
          open
          onClose={() => setBatchPick(null)}
          current={batchPick.view.audience}
          profile={{ id: batchPick.view.profile.id, name: batchPick.view.profile.name }}
          planAudience={null}
          ptengineUrl={chosenProfile?.ptengineUrl ?? null}
          onPick={async (p) => {
            const v = batchPick.view!;
            const r = await setOnsiteTargetingResult(v.id, { baseUpdatedAt: v.updatedAt, audience: p.audience });
            if (phase.kind === "batch") setPhase({ ...phase, items: phase.items.map((x) => (x.id === v.id ? { ...x, view: r.view, needsAudience: r.view.audience.source === "persona" && !r.view.audience.segment, label: p.label } : x)) });
          }}
        />
      )}
      {publishIds && <PublishDialog mode={{ kind: "publish", ids: publishIds }} canEdit onClose={() => (setPublishIds(null), onClose())} onChange={() => undefined} />}
    </Dialog>
  );
}

function PersonaRow({ p, on, onPick }: { p: OnsitePersonaOption; on: boolean; onPick: () => void }) {
  return (
    <label className={cn("flex cursor-pointer items-start gap-2.5 border-b border-divider px-3 py-2 last:border-b-0 hover:bg-hover", on && "bg-accent-soft/50")} data-onsite-new-persona={p.persona}>
      <input type="radio" name="onsite-new-persona" className="mt-1 size-4 shrink-0 accent-ink" checked={on} onChange={onPick} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-ui font-medium text-ink" data-user-content>
          {p.persona}
        </span>
        {(p.job || p.planName) && (
          <span className="line-clamp-2 text-caption text-ink-3" data-user-content>
            {[p.job ? `「${p.job}」` : null, p.planName ? t("企划 {name}", { name: p.planName }) : null].filter(Boolean).join(" · ")}
          </span>
        )}
      </span>
      {p.planName && <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-micro", p.linked ? "bg-ok-bg text-ok-fg" : "bg-surface-2 text-ink-3")}>{p.linked ? t("已关联人群") : t("未关联")}</span>}
    </label>
  );
}

function ProfileSelect({ profiles, value, onChange, label, required }: { profiles: OnsiteProfileState[]; value: string | null; onChange: (v: string) => void; label: string; required?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={cn("text-caption", required ? "text-warn-fg" : "text-ink-2")}>{label}</span>
      <Select value={value ?? undefined} onValueChange={onChange}>
        <SelectTrigger size="sm" className="w-auto min-w-40" aria-label={label} data-onsite-new-profile>
          <SelectValue placeholder={t("选一个档案")} />
        </SelectTrigger>
        <SelectContent>
          {profiles.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** 投到哪的结论一行：Kumi 页在不在档案域名上；客户站在不在采集范围、有没有追踪代码 */
function TargetStatus({
  target,
  pageFor,
  site,
  siteBusy,
  siteErr,
  manual,
  onManual,
  profile,
  onRecheck,
}: {
  target: DialogTarget;
  pageFor: OnsiteProfileFor | null;
  site: OnsiteSitePrecheck | null;
  siteBusy: boolean;
  siteErr: string | null;
  manual: boolean;
  onManual: (v: boolean) => void;
  profile: OnsiteProfileState | null;
  onRecheck: () => void;
}) {
  if (target.kind === "page") {
    if (!target.pageId || !pageFor) return null;
    if (pageFor.via === "page_domain" && pageFor.profile)
      return (
        <p className="m-0 flex items-center gap-1.5 text-caption text-ok-fg" data-onsite-new-target="ok">
          <CircleCheck aria-hidden className="size-3.5 shrink-0" />
          {t("在档案「{name}」的域名上，已带追踪代码", { name: pageFor.profile.name })}
        </p>
      );
    return (
      <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg" data-onsite-new-target="not_on_domain">
        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("这一页还没发布到绑了 Ptengine 档案的域名上：草稿可以先做，发布前把页面发布到你的域名。")}
      </p>
    );
  }
  if (siteBusy)
    return (
      <p role="status" className="m-0 flex items-center gap-1.5 text-caption text-ink-3">
        <Spinner className="size-3" />
        {t("正在检测这个页面的追踪代码…")}
      </p>
    );
  if (siteErr)
    return (
      <p role="alert" className="m-0 text-caption text-err-fg">
        {siteErr}
      </p>
    );
  if (!site) return null;
  if (site.hidden)
    return (
      <p role="alert" className="m-0 text-caption text-err-fg">
        {t("这个网址属于一个你看不到的 Ptengine 档案：请向档案的所有者要查看权限。")}
      </p>
    );
  if (!site.via)
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-warn-fg" data-onsite-new-target="not_covered">
        <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
        {t("{host} 不在任何档案的采集范围里：选一个档案，并在 Ptengine 的档案设置里加上这个域名。", { host: site.host })}
        {profile && (
          <a href={profile.ptengineUrl} target="_blank" rel="noreferrer noopener" className="relative hit-area inline-flex items-center gap-0.5 text-accent-ink">
            {t("打开 Ptengine 档案设置")}
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={onRecheck}>
          {t("我已添加，重新检查")}
        </Button>
      </p>
    );
  if (site.outcome === "found")
    return (
      <p className="m-0 flex items-center gap-1.5 text-caption text-ok-fg" data-onsite-new-target="found">
        <CircleCheck aria-hidden className="size-3.5 shrink-0" />
        {t("找到了档案「{name}」的追踪代码", { name: site.profile?.name ?? "—" })}
      </p>
    );
  if (site.outcome === "unreachable")
    return (
      <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-warn-fg" data-onsite-new-target="unreachable">
        {t("{reason}：草稿可以先做，发布前再检测。", { reason: unreachableText(site.reason) })}
        <Button variant="link" size="sm" className="h-auto p-0" onClick={onRecheck}>
          {t("重新检测")}
        </Button>
      </p>
    );
  return (
    <div className="flex flex-col gap-1 text-caption" data-onsite-new-target="missing">
      <p className="m-0 flex items-start gap-1.5 text-err-fg">
        <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("这个页面里没找到档案「{name}」的追踪代码。", { name: site.profile?.name ?? "—" })}
      </p>
      {site.tagManager && <p className="m-0 text-ink-3">{t("这个页面用了标签管理器：追踪代码可能装在里面，抓下来的页面里看不到。")}</p>}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {site.profile && <InstallHelp profileId={site.profile.id} />}
        <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
          <Checkbox checked={manual} onCheckedChange={(v) => onManual(v === true)} data-onsite-new-manual />
          {t("我已通过标签管理器安装")}
        </label>
        <Button variant="link" size="sm" className="h-auto p-0" onClick={onRecheck}>
          {t("重新检测")}
        </Button>
      </span>
      <p className="m-0 text-ink-3">{t("勾了就按已安装处理；发布 24 小时后还没有曝光会提醒「可能没装上」。")}</p>
    </div>
  );
}

/** 批量：一行一个画像（名字、写好的标题、人群）；画像还没关联人群的就地标出、就地选（不选发布会被拦） */
function BatchProgress({ items, running, onOpen, onPickAudience }: { items: BatchItem[]; running: boolean; onOpen: (id: string) => void; onPickAudience: (i: BatchItem) => void }) {
  const done = items.filter((i) => i.state === "done").length;
  const missing = items.filter((i) => i.needsAudience).length;
  return (
    <div className="flex flex-col gap-2" data-onsite-new-batch-progress={running ? "running" : "done"}>
      <p role="status" aria-live="polite" className="m-0 text-ui text-ink">
        {running ? t("AI 正在一条条写（{done} / {n}），可以随时停下。", { done, n: items.length }) : t("建好了 {done} / {n} 条草稿。逐条打开看看，或者一起发布。", { done, n: items.length })}
      </p>
      {!running && missing > 0 && (
        <p role="note" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-onsite-new-batch-missing>
          {t("{n} 条的画像还没关联人群，发布前要选：在下面那几行点「选人群」。", { n: missing })}
        </p>
      )}
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-lg border border-border-soft p-0">
        {items.map((i) => (
          <li key={i.id} className={cn("flex items-center gap-2 border-b border-divider px-3 py-2 last:border-b-0", i.needsAudience && "bg-warn-surface/50")} data-onsite-new-batch-item={i.state} data-onsite-batch-id={i.id} data-needs-audience={i.needsAudience ? "1" : undefined}>
            {i.state === "writing" ? <Spinner className="size-3.5" /> : i.state === "done" ? <Check aria-hidden className="size-3.5 text-ok-fg" /> : i.state === "failed" ? <X aria-hidden className="size-3.5 text-err-fg" /> : <Megaphone aria-hidden className="size-3.5 text-ink-4" />}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-ui font-medium text-ink" data-user-content>
                {i.name}
              </span>
              {i.view && (
                <span className="truncate text-caption text-ink-3" data-user-content>
                  {`「${i.view.name}」 · `}
                  {i.needsAudience ? <span className="text-warn-fg">{t("还没选人群")}</span> : (i.label ?? audienceShort(i.view))}
                </span>
              )}
            </span>
            {!i.view && (
              <span className="shrink-0 text-caption text-ink-3" title={i.message}>
                {i.state === "waiting" ? t("等着") : i.state === "writing" ? t("在写") : i.state === "done" ? t("写好了") : i.state === "failed" ? t("没写成，打开后可以让 AI 再写") : t("停下了：是空白草稿")}
              </span>
            )}
            {!running && i.needsAudience && (
              <Button size="sm" variant="secondary" onClick={() => onPickAudience(i)} data-onsite-new-batch-pick>
                {t("选人群")}
              </Button>
            )}
            {!running && (
              <Button size="sm" variant="ghost" onClick={() => onOpen(i.id)}>
                {t("打开")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 一行里的人群（短）：本体人群名 / 条件人群 / 全部访客 */
function audienceShort(v: OnsiteView): string {
  const a = v.audience;
  if (a.source === "all") return t("全部访客");
  if (a.source === "condition") return conditionsText(locale(), a.conditions);
  return t("人群已选好");
}

/** 一句话起点：AI 复述的理解（每项可点改；确认后才生成） */
function Restatement({
  brief,
  interp,
  pageLabel,
  onAudience,
  onPlacement,
  onPage,
}: {
  brief: string;
  interp: OnsiteInterpretation;
  pageLabel: string;
  onAudience: () => void;
  onPlacement: (x: (typeof PLACEMENTS)[number]) => void;
  onPage: () => void;
}) {
  const a = interp.audience;
  const audience = a.source === "segment" ? t("{name}（本体人群）", { name: interp.segmentName ?? "—" }) : a.source === "condition" ? t("{list}（条件人群）", { list: conditionsText(locale(), a.conditions) }) : t("全部访客");
  const place = PLACEMENTS.find((x) => x.form === interp.form && x.placement === interp.placement) ?? PLACEMENTS[0]!;
  const chip = "relative hit-area inline-flex max-w-full items-center gap-1 rounded-full border border-border-soft bg-surface px-2.5 py-1 text-caption text-ink outline-none hover:bg-hover focus-visible:shadow-focus";
  return (
    <div className="flex flex-col gap-3" data-onsite-new-restatement>
      <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-ui text-ink-2" data-user-content>
        「{brief}」
      </p>
      <div className="flex flex-col gap-1.5">
        <span className="text-caption text-ink-3">{t("AI 是这样理解的（点任一项可以改）：")}</span>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={chip} onClick={onAudience} data-onsite-interp-audience={a.source}>
            <span className="text-ink-3">{t("onsite-col::人群")}</span>
            <span className="truncate" data-user-content>
              {audience}
            </span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className={chip} data-onsite-interp-placement={`${interp.form}:${interp.placement}`}>
                <span className="text-ink-3">{t("形式")}</span>
                {place.label()}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {PLACEMENTS.map((x) => (
                <DropdownMenuItem key={x.placement} onSelect={() => onPlacement(x)}>
                  {x.label()}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" className={chip} onClick={onPage}>
            <span className="text-ink-3">{t("页面")}</span>
            <span className="truncate" data-user-content>
              {pageLabel}
            </span>
          </button>
        </div>
      </div>
      {interp.reason && (
        <p className="m-0 text-caption text-ink-3" data-user-content>
          {interp.reason}
        </p>
      )}
      {a.source === "all" && <p className="m-0 text-caption text-warn-fg">{t("这句话没说对谁，按全部访客投放。想只对一部分人说，点「人群」选一个。")}</p>}
      <p className="m-0 text-caption text-ink-3">{t("条件人群只用 Kumi 能准确翻译的条件（新访客 / 回访、来源与 UTM、着陆页、设备、国家 / 地区）。")}</p>
    </div>
  );
}

/** 生成中：真实的几步（做完一步打一个勾；没有的步骤不列） */
function WorkingSteps({ step, url, sentence, materials }: { step: Step; url: boolean; sentence: boolean; materials: string[] }) {
  const steps: { key: Step; label: string }[] = [
    { key: "create", label: t("建草稿") },
    ...(url ? [{ key: "site" as const, label: t("记下追踪代码的检测结果") }] : []),
    ...(sentence ? [{ key: "targeting" as const, label: t("按确认的理解设好人群与位置") }] : []),
    { key: "generate", label: t("AI 写文案、挑出现时机与频次（约 20 秒）") },
  ];
  const at = steps.findIndex((x) => x.key === step);
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-2 rounded-md border border-border-soft p-4" data-onsite-new-working={step}>
      <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
        {steps.map((x, i) => (
          <li key={x.key} className={cn("flex items-center gap-2 text-ui", i < at ? "text-ink-2" : i === at ? "font-medium text-ink" : "text-ink-4")} data-step-state={i < at ? "done" : i === at ? "doing" : "todo"}>
            {i < at ? <Check aria-hidden className="size-4 text-ok-fg" /> : i === at ? <Spinner className="size-4" /> : <span aria-hidden className="inline-block size-4 rounded-full border border-border-soft" />}
            {x.label}
          </li>
        ))}
      </ol>
      {step === "generate" && materials.length > 0 && <span className="text-caption text-ink-3">{t("按这些写：{list}", { list: materials.join(t("onsite-list::、")) })}</span>}
    </div>
  );
}
