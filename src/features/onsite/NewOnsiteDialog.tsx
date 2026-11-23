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
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { OnsiteForm, OnsiteStart } from "../../../shared/onsite/schema.ts";
import type { OnsiteAudienceList, OnsitePersonaOption, OnsiteProfileFor, OnsiteProfileState, OnsiteSitePrecheck, OnsiteView } from "../../../shared/onsite/api.ts";
import type { LandingPageSummary } from "../../../shared/landing-pages/api.ts";
import { listLandingPages } from "@/features/landing-pages/api";
import { checkOnsiteSite, createOnsite, createOnsiteForPersonas, generateOnsiteDraftAbortable, getOnsite, markOnsiteInstalled, onsiteAudiences, onsitePersonaOptions, onsiteProfileFor, onsiteProfiles, precheckOnsiteSite } from "./api";
import { InstallHelp, unreachableText } from "./SiteCheck";
import { PublishDialog } from "./PublishDialog";
import { generateBlocker, startPrefill, type DialogTarget, type OnsiteTouchpoint } from "./model";

type Phase = { kind: "form"; note?: string } | { kind: "working"; step: "create" | "generate" } | { kind: "failed"; message: string } | { kind: "batch"; items: BatchItem[]; running: boolean };
type BatchItem = { id: string; name: string; state: "waiting" | "writing" | "done" | "failed" | "cancelled"; message?: string };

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

  const generate = async () => {
    if (blocker) return;
    if (batch) return void generateBatch();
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
        const v: OnsiteView = await createOnsite({ start, ...(ref ? { ref } : {}), ...(brief.trim() ? { brief: brief.trim() } : {}), target: targetBody(), ...(profileId ? { profileId } : {}), form });
        id = v.id;
        created.current = id;
        await recordSite(id);
      }
      if (ctrl.signal.aborted) return;
      setPhase({ kind: "working", step: "generate" });
      await generateOnsiteDraftAbortable(id, { baseRev: 0, ...(brief.trim() ? { brief: brief.trim() } : {}) }, ctrl.signal);
      openEditor(id);
    } catch (e) {
      if (ctrl.signal.aborted) return setPhase({ kind: "form", note: t("已停下：草稿还没写好。可以重新生成，或先建空白草稿自己写。") });
      const err = e as { code?: string; message?: string; details?: { candidates?: { id: string }[] } };
      if (err.code === "onsite_profile_required") return setPhase({ kind: "form", note: t("看不出这条要投在哪个档案上：在下面选一个档案。") });
      setPhase({ kind: "failed", message: err.message ?? t("草稿没写完") });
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
      return setPhase({ kind: "failed", message: (e as Error).message });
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
    setPhase({ kind: "batch", items, running: false });
  };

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
          ) : phase.kind === "working" ? (
            <div role="status" aria-live="polite" className="flex flex-col gap-3 rounded-md border border-border-soft p-4" data-onsite-new-working={phase.step}>
              <span className="flex items-center gap-2 text-ui font-medium text-ink">
                <Spinner className="size-4" />
                {phase.step === "create" ? t("正在建草稿…") : t("AI 正在写草稿")}
                {phase.step === "generate" && <span className="text-caption font-normal text-ink-3">{t("约 20 秒")}</span>}
              </span>
              {phase.step === "generate" && (
                <span className="text-caption text-ink-2">
                  {t("按这些写文案、挑出现时机与频次，并写一句为什么这样投：{list}", { list: materials.join(t("onsite-list::、")) })}
                </span>
              )}
            </div>
          ) : phase.kind === "failed" ? (
            <div role="alert" className="flex flex-col gap-2 rounded-md bg-err-bg px-3 py-3 text-ui text-err-fg" data-onsite-new-failed>
              <span>
                <strong className="font-medium">{t("草稿没写完：")}</strong>
                {phase.message}
              </span>
              <span className="text-caption">{t("你写的那句话和选的都还在。")}</span>
            </div>
          ) : phase.kind === "batch" ? (
            <BatchProgress items={phase.items} running={phase.running} onOpen={openEditor} />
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
                    <label key={o.value} className={cn("relative flex cursor-pointer flex-col gap-0.5 rounded-lg border px-3 py-2.5 transition-colors duration-fast focus-within:shadow-focus", start === o.value ? "border-accent-ink bg-accent-soft/50" : "border-border-soft hover:bg-hover")} data-onsite-start={o.value}>
                      <input id={i === 0 ? `${briefId}-start` : undefined} type="radio" name="onsite-new-start" className="sr-only" checked={start === o.value} onChange={() => setStart(o.value)} />
                      <span className="text-ui font-medium text-ink">{o.title()}</span>
                      <span className="text-caption text-ink-3">{o.desc()}</span>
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
                    <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("本体里的「人群」类型还在草稿里：能发布公共本体的人发布后，这里就能选。")}</p>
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
                                  <span className="truncate text-caption text-ink-3" data-user-content>
                                    {it.rule}
                                  </span>
                                )}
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
                  {t("AI 按这句话写文案、挑出现时机。人群先按全部访客，生成后在「投放」里改。")}
                </p>
              )}

              {/* 形式 + 投到哪 */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink-2" id={`${titleId}-where`}>
                    {t("投到哪")}
                  </span>
                  <span className="flex items-center gap-2">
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
                  </span>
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
        <DialogFooter start={phase.kind === "form" && !noProfiles ? <span className="text-caption text-ink-3">{t("草稿不影响访客，可以删除")}</span> : undefined}>
          {phase.kind === "working" ? (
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
              <Button onClick={() => void generate()} disabled={!!blocker || working} title={blocker ?? undefined} aria-describedby={blocker ? `${titleId}-blocker` : undefined} data-onsite-new-generate>
                <Sparkles />
                {batch ? t("生成 {n} 条草稿", { n: batch.picked.length }) : t("生成草稿")}
              </Button>
              {blocker && (
                <span id={`${titleId}-blocker`} className="sr-only">
                  {blocker}
                </span>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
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

function BatchProgress({ items, running, onOpen }: { items: BatchItem[]; running: boolean; onOpen: (id: string) => void }) {
  const done = items.filter((i) => i.state === "done").length;
  return (
    <div className="flex flex-col gap-2" data-onsite-new-batch-progress={running ? "running" : "done"}>
      <p role="status" aria-live="polite" className="m-0 text-ui text-ink">
        {running ? t("AI 正在一条条写（{done} / {n}），可以随时停下。", { done, n: items.length }) : t("建好了 {done} / {n} 条草稿。逐条打开看看，或者一起发布。", { done, n: items.length })}
      </p>
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-lg border border-border-soft p-0">
        {items.map((i) => (
          <li key={i.id} className="flex items-center gap-2 border-b border-divider px-3 py-2 last:border-b-0" data-onsite-new-batch-item={i.state}>
            {i.state === "writing" ? <Spinner className="size-3.5" /> : i.state === "done" ? <Check aria-hidden className="size-3.5 text-ok-fg" /> : i.state === "failed" ? <X aria-hidden className="size-3.5 text-err-fg" /> : <Megaphone aria-hidden className="size-3.5 text-ink-4" />}
            <span className="min-w-0 flex-1 truncate text-ui text-ink" data-user-content>
              {i.name}
            </span>
            <span className="shrink-0 text-caption text-ink-3" title={i.message}>
              {i.state === "waiting" ? t("等着") : i.state === "writing" ? t("在写") : i.state === "done" ? t("写好了") : i.state === "failed" ? t("没写成，打开后可以让 AI 再写") : t("停下了：是空白草稿")}
            </span>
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

