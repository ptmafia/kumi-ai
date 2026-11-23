// 换人群（计划 2026-11-22-ptengine-native Task 30；设计 §9.7；静态稿 p5-04「换人群（弹出层）」「画像还没关联人群 · AI 推荐」「条件人群」「套餐不含按人群投放」）。
// 四种来源一页一个：本体人群（这条所属档案的 Ptengine 分群）/ 企划画像（已关联人群直接用；没关联时 AI 推荐 1–3 个、采用 = 画像记下关联，可撤回）/
// 条件人群（只用 Kumi 能准确翻译的条件）/ 全部访客。规模本体里还没有指标，不写数字。套餐不含按人群投放时只能选全部访客，写明并给升级。
// 选好后交给调用方：草稿直接存（可撤回），投放中先留在本地、走「更新投放」。
import { useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Plus, Sparkles, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SearchInput } from "@/components/SearchInput";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { CONDITION_FIELDS, MAX_CONDITIONS, SOURCE_CHANNELS, conditionsSchema, type ConditionField, type OnsiteCondition } from "../../../shared/onsite/rules.ts";
import type { OnsiteAudience, OnsiteSegmentRef } from "../../../shared/onsite/schema.ts";
import type { OnsiteAudienceItem, OnsiteAudienceList, OnsitePersonaOption, OnsitePersonaSuggestions } from "../../../shared/onsite/api.ts";
import { linkOnsitePersona, onsiteAudiences, onsitePersonaOptions, onsitePersonaSuggestions } from "./api";
import { audiencePickerState, type AudienceTab } from "./model";

export type AudiencePick = { audience: OnsiteAudience; label: string };

const FIELD_LABEL: Record<ConditionField, () => string> = {
  visitor: () => t("访问次数"),
  source: () => t("流量来源"),
  utm_source: () => "utm_source",
  utm_medium: () => "utm_medium",
  utm_campaign: () => "utm_campaign",
  landing_page: () => t("着陆页"),
  device: () => t("设备"),
  country: () => t("国家 / 地区"),
};
const SOURCE_LABEL: Record<(typeof SOURCE_CHANNELS)[number], () => string> = { ad: () => t("广告"), referral: () => t("外部链接"), search: () => t("搜索"), social: () => t("社交媒体"), ai_search: () => t("AI 搜索"), direct: () => t("直接访问") };
const OP_LABEL: Record<string, () => string> = { is: () => t("onsite-op::是"), is_not: () => t("onsite-op::不是"), contains: () => t("onsite-op::包含"), not_contains: () => t("onsite-op::不含"), starts_with: () => t("onsite-op::开头是") };
const OPS: Partial<Record<ConditionField, string[]>> = { source: ["is", "is_not"], utm_source: ["is", "is_not", "contains", "not_contains"], utm_medium: ["is", "is_not", "contains", "not_contains"], utm_campaign: ["is", "is_not", "contains", "not_contains"], landing_page: ["is", "contains", "starts_with", "not_contains"], country: ["is", "is_not"] };

/** 新加一条条件时的默认值 */
function blankCondition(field: ConditionField): OnsiteCondition {
  if (field === "visitor") return { field, is: "new" };
  if (field === "source") return { field, op: "is", values: ["ad"] };
  if (field === "device") return { field, values: ["mobile"] };
  if (field === "landing_page") return { field, op: "contains", values: [""] };
  if (field === "country") return { field, op: "is", values: [""] };
  return { field, op: "is", values: [""] };
}

export function AudiencePicker({
  open,
  onClose,
  onPick,
  current,
  profile,
  planAudience,
  ptengineUrl,
  onsiteId,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (p: AudiencePick) => Promise<void> | void;
  current: OnsiteAudience;
  profile: { id: string; name: string | null };
  /** 档案套餐含不含按人群投放（null 没读到，不拦） */
  planAudience: boolean | null;
  ptengineUrl: string | null;
  /** 采用画像推荐时一并改这一条（草稿 / 已停止才给；投放中只记画像关联，这条的人群留在本地等「更新投放」） */
  onsiteId?: string;
}) {
  const [list, setList] = useState<OnsiteAudienceList | null | "error">(null);
  const [listErr, setListErr] = useState("");
  const load = () => {
    setList(null);
    onsiteAudiences(profile.id).then(setList, (e) => (setList("error"), setListErr((e as Error).message)));
  };
  useEffect(() => {
    if (open) load();
  }, [open, profile.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const st = audiencePickerState(current, list, planAudience);
  const [tab, setTab] = useState<AudienceTab>(st.tab);
  useEffect(() => {
    if (open) setTab(audiencePickerState(current, null, planAudience).tab);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);
  const titleId = useId();

  // 本体人群
  const [segQ, setSegQ] = useState("");
  const curSeg = current.source === "segment" ? current.segment.oid : current.source === "persona" ? (current.segment?.oid ?? null) : null;
  const [seg, setSeg] = useState<string | null>(curSeg);
  const items = list && list !== "error" ? list.items : [];
  const shown = useMemo(() => (segQ.trim() ? items.filter((i) => `${i.name} ${i.rule ?? ""}`.toLowerCase().includes(segQ.trim().toLowerCase())) : items), [items, segQ]);
  // 画像
  const [personas, setPersonas] = useState<OnsitePersonaOption[] | null>(null);
  const [personaQ, setPersonaQ] = useState("");
  const [persona, setPersona] = useState<OnsitePersonaOption | null>(null);
  const [sugg, setSugg] = useState<OnsitePersonaSuggestions | null>(null);
  const [suggBusy, setSuggBusy] = useState(false);
  const [suggPick, setSuggPick] = useState<string | null>(null);
  useEffect(() => {
    if (!open || tab !== "persona") return;
    const timer = setTimeout(
      () =>
        onsitePersonaOptions(personaQ).then((r) => {
          setPersonas(r.items);
          // 这一条本来就是从某个画像来的（例如批量里还没关联人群的那条）：直接停在这个画像上，下一步就是「让 AI 推荐人群」
          if (current.source === "persona") setPersona((p) => p ?? r.items.find((x) => x.planId === current.persona.planId && x.persona === current.persona.name) ?? null);
        }, () => setPersonas([])),
      personaQ ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [open, tab, personaQ]); // eslint-disable-line react-hooks/exhaustive-deps
  // 条件
  const [conds, setConds] = useState<OnsiteCondition[]>(current.source === "condition" ? current.conditions : [blankCondition("visitor")]);
  const condOk = conditionsSchema.safeParse(conds).success;

  const pickSegment = async (it: OnsiteAudienceItem) => {
    setBusy(true);
    try {
      await onPick({ audience: { source: "segment", segment: it.ref }, label: it.name });
      onClose();
    } finally {
      setBusy(false);
    }
  };
  const suggest = async (p: OnsitePersonaOption) => {
    setSuggBusy(true);
    setSugg(null);
    try {
      const r = await onsitePersonaSuggestions({ planId: p.planId, persona: p.persona, profileId: profile.id });
      setSugg(r);
      setSuggPick(r.segments[0]?.ref.oid ?? null);
    } catch (e) {
      toast.error(t("AI 没推荐出来：{error}", { error: (e as Error).message }));
    } finally {
      setSuggBusy(false);
    }
  };
  /** 用画像：已关联的直接用；用推荐的人群 = 画像记下关联（回写企划，toast 可撤回） */
  const usePersona = async (p: OnsitePersonaOption, segment: { ref: OnsiteSegmentRef; name: string } | null) => {
    setBusy(true);
    try {
      if (segment && !p.linked) {
        await linkOnsitePersona({ planId: p.planId, persona: p.persona, segment: segment.ref, ...(onsiteId ? { onsiteId } : {}) });
        toast.success(t("画像「{persona}」关联了人群「{segment}」", { persona: p.persona, segment: segment.name }), {
          description: t("记在企划里，下次从这个画像出发直接用"),
          action: { label: t("undo::撤回"), onClick: () => void linkOnsitePersona({ planId: p.planId, persona: p.persona, segment: null, ...(onsiteId ? { onsiteId } : {}) }).catch((e: Error) => toast.error(e.message)) },
        });
      }
      const ref = segment?.ref ?? p.linked?.segment ?? null;
      await onPick({ audience: { source: "persona", persona: { planId: p.planId, name: p.persona }, segment: ref }, label: t("画像：{name}", { name: p.persona }) });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const apply = async (a: OnsiteAudience, label: string) => {
    setBusy(true);
    try {
      await onPick({ audience: a, label });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const excludedNote = st.excluded ? (
    <div role="note" className="flex flex-wrap items-center gap-2 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-onsite-audience-excluded>
      <span className="min-w-0 flex-1">{t("档案「{name}」的 Ptengine 套餐不含按人群投放，这条只能投给全部访客。", { name: profile.name ?? "—" })}</span>
      {ptengineUrl && (
        <Button size="sm" variant="secondary" asChild>
          <a href={ptengineUrl} target="_blank" rel="noreferrer noopener">
            <ExternalLink />
            {t("到 Ptengine 升级")}
          </a>
        </Button>
      )}
    </div>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="lg" aria-labelledby={titleId} data-onsite-audience-picker>
        <DialogHeader>
          <DialogTitle id={titleId}>{t("选人群")}</DialogTitle>
          <DialogDescription>{t("一条站内触达对一群人说话。谁属于这群人由 Ptengine 在访客浏览时判定。")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {excludedNote}
          <Tabs value={tab} onValueChange={(v) => setTab(v as AudienceTab)}>
            <TabsList aria-label={t("人群来源")}>
              <TabsTrigger value="segment" disabled={!st.enabled.segment} data-onsite-audience-tab="segment">
                {t("本体人群")}
              </TabsTrigger>
              <TabsTrigger value="persona" disabled={!st.enabled.persona} data-onsite-audience-tab="persona">
                {t("企划画像")}
              </TabsTrigger>
              <TabsTrigger value="condition" disabled={!st.enabled.condition} data-onsite-audience-tab="condition">
                {t("条件")}
              </TabsTrigger>
              <TabsTrigger value="all" data-onsite-audience-tab="all">
                {t("全部访客")}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="segment" className="flex flex-col gap-2 pt-3">
              {st.segments === "loading" ? (
                <div className="flex flex-col gap-2" aria-busy aria-label={t("正在读档案的人群…")}>
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                  <Skeleton className="h-10" />
                </div>
              ) : st.segments === "error" ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-caption text-err-fg">
                  {t("人群没取到：{error}", { error: listErr })}
                  <Button size="sm" variant="secondary" onClick={load}>
                    {t("重试")}
                  </Button>
                </div>
              ) : st.segments === "pending" ? (
                <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("本体里的「人群」类型还在草稿里：能发布公共本体的人发布后，这里就能选档案里的人群。")}</p>
              ) : st.segments === "empty" ? (
                <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("档案「{name}」在 Ptengine 里还没有分群。在 Ptengine 里建一个，回来就能选；也可以用条件人群。", { name: profile.name ?? "—" })}</p>
              ) : (
                <>
                  {items.length > 8 && <SearchInput value={segQ} onChange={setSegQ} placeholder={t("搜索人群")} />}
                  <div role="radiogroup" aria-label={t("档案「{name}」的人群", { name: profile.name ?? "—" })} className="flex max-h-72 flex-col overflow-y-auto rounded-md border border-border-soft">
                    {shown.map((it) => (
                      <label key={it.ref.oid} className={cn("flex cursor-pointer items-start gap-2.5 border-b border-divider px-3 py-2 last:border-b-0 hover:bg-hover", seg === it.ref.oid && "bg-accent-soft/60")} data-onsite-segment-option={it.name}>
                        <input type="radio" name="onsite-segment" className="mt-1 accent-current" checked={seg === it.ref.oid} onChange={() => setSeg(it.ref.oid)} />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="text-ui font-medium text-ink" data-user-content>
                            {it.name}
                          </span>
                          {it.rule && (
                            <span className="text-caption text-ink-3" data-user-content>
                              {it.rule}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 flex-col items-end text-caption text-ink-3">
                          <span data-user-content>{profile.name}</span>
                          <span title={t("Ptengine 没有给分群的人数，规模暂时看不到")}>{t("规模暂无")}</span>
                        </span>
                      </label>
                    ))}
                    {!shown.length && <p className="m-0 px-3 py-3 text-caption text-ink-3">{t("没有匹配「{q}」的人群", { q: segQ.trim() })}</p>}
                  </div>
                </>
              )}
              {st.stale && <p className="m-0 text-caption text-ink-3">{t("这次没读到 Ptengine 里最新的分群，下面是本体里已有的。")}</p>}
              <p className="m-0 flex flex-wrap items-center gap-x-2 text-caption text-ink-3">
                <span>{t("只列这条所属档案「{name}」的人群。", { name: profile.name ?? "—" })}</span>
                {ptengineUrl && (
                  <a href={ptengineUrl} target="_blank" rel="noreferrer noopener" className="relative hit-area inline-flex items-center gap-0.5 text-accent-ink">
                    {t("在 Ptengine 里建新分群")}
                    <ExternalLink aria-hidden className="size-3" />
                  </a>
                )}
              </p>
            </TabsContent>

            <TabsContent value="persona" className="flex flex-col gap-2 pt-3">
              {!persona ? (
                <>
                  <SearchInput value={personaQ} onChange={setPersonaQ} placeholder={t("搜索企划或画像")} />
                  {personas === null ? (
                    <Skeleton className="h-24" />
                  ) : personas.length ? (
                    <ul aria-label={t("企划画像")} className="m-0 flex max-h-72 list-none flex-col overflow-y-auto rounded-md border border-border-soft p-0">
                      {personas.map((p) => (
                        <li key={`${p.planId}:${p.persona}`} className="border-b border-divider last:border-b-0">
                          <button type="button" className="flex w-full items-start gap-2 px-3 py-2 text-left outline-none hover:bg-hover focus-visible:shadow-focus" onClick={() => (setPersona(p), setSugg(null))} data-onsite-persona-option={p.persona}>
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="text-ui font-medium text-ink" data-user-content>
                                {p.persona}
                              </span>
                              <span className="truncate text-caption text-ink-3" data-user-content>
                                {[p.job, p.planName].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-micro", p.linked ? "bg-ok-bg text-ok-fg" : "bg-surface-2 text-ink-3")}>{p.linked ? t("已关联人群") : t("未关联")}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{personaQ ? t("没有匹配「{q}」的画像", { q: personaQ }) : t("还没有带画像的企划。在企划的诉求设计里写好画像，就能从画像出发。")}</p>
                  )}
                </>
              ) : (
                <div className="flex flex-col gap-2" data-onsite-persona-picked={persona.persona}>
                  <div className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-ui font-medium text-ink" data-user-content>
                        {t("画像「{name}」", { name: persona.persona })}
                      </span>
                      {persona.job && (
                        <span className="text-caption text-ink-3" data-user-content>
                          {t("JTBD：{job}", { job: persona.job })}
                        </span>
                      )}
                    </span>
                    <Button size="sm" variant="ghost" onClick={() => (setPersona(null), setSugg(null))}>
                      {t("换一个画像")}
                    </Button>
                  </div>
                  {persona.linked ? (
                    <p className="m-0 text-caption text-ink-2">{t("已关联人群「{name}」：直接用它。", { name: persona.linked.name })}</p>
                  ) : !sugg ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-caption text-ink-2">{t("这个画像还没关联 Ptengine 人群。")}</span>
                      <Button size="sm" variant="secondary" onClick={() => void suggest(persona)} disabled={suggBusy} data-onsite-persona-suggest>
                        {suggBusy ? <Spinner className="size-3.5" /> : <Sparkles />}
                        {suggBusy ? t("AI 在找最接近的人群…") : t("让 AI 推荐人群")}
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2" data-onsite-persona-suggestions>
                      {sugg.segments.length ? (
                        <div role="radiogroup" aria-label={t("AI 推荐的人群")} className="flex flex-col overflow-hidden rounded-md border border-border-soft">
                          {sugg.segments.map((s) => (
                            <label key={s.ref.oid} className={cn("flex cursor-pointer items-start gap-2.5 border-b border-divider px-3 py-2 last:border-b-0 hover:bg-hover", suggPick === s.ref.oid && "bg-accent-soft/60")}>
                              <input type="radio" name="onsite-sugg" className="mt-1" checked={suggPick === s.ref.oid} onChange={() => setSuggPick(s.ref.oid)} />
                              <span className="flex min-w-0 flex-col">
                                <span className="text-ui font-medium text-ink" data-user-content>
                                  {s.name}
                                </span>
                                <span className="text-caption text-ink-3" data-user-content>
                                  {s.reason}
                                </span>
                              </span>
                            </label>
                          ))}
                        </div>
                      ) : (
                        <p className="m-0 text-caption text-ink-2">{t("档案里没有和这个画像对得上的人群。")}</p>
                      )}
                      {sugg.conditions ? (
                        <p className="m-0 text-caption text-ink-3" data-user-content>
                          {t("或者按画像建条件人群：{reason}", { reason: sugg.conditions.reason })}
                        </p>
                      ) : (
                        <p className="m-0 text-caption text-ink-3">{t("也可以按画像自己搭条件人群（「按画像建条件人群」）。")}</p>
                      )}
                      <p className="m-0 text-caption text-ink-3">{t("采用后画像记下这个人群（回写企划，可撤回），下次从这个画像出发直接用。")}</p>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            <TabsContent value="condition" className="flex flex-col gap-2 pt-3">
              <ConditionBuilder value={conds} onChange={setConds} />
              <p className="m-0 text-caption text-ink-3">{t("只用 Kumi 能准确翻译的条件：新访客 / 回访、来源与 UTM、着陆页、设备、国家 / 地区，全部满足才算。更细的条件在 Ptengine 里建分群，回来就能选。")}</p>
            </TabsContent>

            <TabsContent value="all" className="pt-3">
              <p className="m-0 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2">{t("不挑人：进到投放页面的访客都可能看到。套餐不含按人群投放时也能用。")}</p>
            </TabsContent>
          </Tabs>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          {tab === "segment" && (
            <Button disabled={busy || !seg || !items.some((i) => i.ref.oid === seg) || !st.enabled.segment} onClick={() => void pickSegment(items.find((i) => i.ref.oid === seg)!)} data-onsite-audience-apply="segment">
              {busy && <Spinner className="size-3.5" />}
              {t("用这个人群")}
            </Button>
          )}
          {tab === "persona" && persona && persona.linked && (
            <Button disabled={busy} onClick={() => void usePersona(persona, null)} data-onsite-audience-apply="persona">
              {t("用这个画像")}
            </Button>
          )}
          {tab === "persona" && persona && !persona.linked && sugg && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                // AI 给了条件就直接用；没给就到「条件」页自己搭（预填新访客 / 回访不猜）
                if (sugg.conditions) return void apply({ source: "condition", conditions: sugg.conditions.conditions }, t("条件人群"));
                setTab("condition");
              }}
              data-onsite-audience-apply="persona-conditions"
            >
              {t("按画像建条件人群")}
            </Button>
          )}
          {tab === "persona" && persona && !persona.linked && sugg && sugg.segments.length > 0 && (
            <Button disabled={busy || !suggPick} onClick={() => { const s = sugg.segments.find((x) => x.ref.oid === suggPick)!; void usePersona(persona, { ref: s.ref, name: s.name }); }} data-onsite-audience-apply="persona-link">
              {t("用这个人群，并关联到画像")}
            </Button>
          )}
          {tab === "condition" && (
            <Button disabled={busy || !condOk} title={condOk ? undefined : t("每条条件都要填好")} onClick={() => void apply({ source: "condition", conditions: conds }, t("条件人群"))} data-onsite-audience-apply="condition">
              {t("用这些条件")}
            </Button>
          )}
          {tab === "all" && (
            <Button disabled={busy} onClick={() => void apply({ source: "all" }, t("全部访客"))} data-onsite-audience-apply="all">
              {t("投给全部访客")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 条件人群：一行一条（字段 · 比较 · 值），全部满足；最多 8 条 */
function ConditionBuilder({ value, onChange }: { value: OnsiteCondition[]; onChange: (v: OnsiteCondition[]) => void }) {
  const set = (i: number, c: OnsiteCondition) => onChange(value.map((x, k) => (k === i ? c : x)));
  return (
    <div className="flex flex-col gap-2" data-onsite-conditions>
      {value.map((c, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2" data-onsite-condition={c.field}>
          <Select value={c.field} onValueChange={(f) => set(i, blankCondition(f as ConditionField))}>
            <SelectTrigger size="sm" className="w-36" aria-label={t("第 {n} 条条件的字段", { n: i + 1 })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CONDITION_FIELDS.map((f) => (
                <SelectItem key={f} value={f}>
                  {FIELD_LABEL[f]()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {c.field === "visitor" ? (
            <Select value={c.is} onValueChange={(v) => set(i, { field: "visitor", is: v as "new" | "returning" })}>
              <SelectTrigger size="sm" className="w-32" aria-label={t("访问次数")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="new">{t("新访客")}</SelectItem>
                <SelectItem value="returning">{t("回访")}</SelectItem>
              </SelectContent>
            </Select>
          ) : c.field === "device" ? (
            <span className="flex items-center gap-1.5" role="group" aria-label={t("设备")}>
              {(["pc", "mobile", "tablet"] as const).map((d) => {
                const on = c.values.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set(i, { field: "device", values: on ? c.values.filter((x) => x !== d) : [...c.values, d] })}
                    className={cn("relative hit-area rounded-full border px-2.5 py-0.5 text-caption outline-none focus-visible:shadow-focus", on ? "border-accent-ink bg-accent-soft text-ink" : "border-border-soft text-ink-3")}
                  >
                    {d === "pc" ? t("onsite-device::电脑") : d === "mobile" ? t("onsite-device::手机") : t("onsite-device::平板")}
                  </button>
                );
              })}
            </span>
          ) : (
            <>
              <Select value={c.op} onValueChange={(op) => set(i, { ...c, op } as OnsiteCondition)}>
                <SelectTrigger size="sm" className="w-24" aria-label={t("比较方式")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(OPS[c.field] ?? ["is"]).map((op) => (
                    <SelectItem key={op} value={op}>
                      {OP_LABEL[op]!()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {c.field === "source" ? (
                <span className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("流量来源")}>
                  {SOURCE_CHANNELS.map((s) => {
                    const on = c.values.includes(s);
                    return (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={on}
                        onClick={() => set(i, { ...c, values: on ? c.values.filter((x) => x !== s) : [...c.values, s] })}
                        className={cn("relative hit-area rounded-full border px-2.5 py-0.5 text-caption outline-none focus-visible:shadow-focus", on ? "border-accent-ink bg-accent-soft text-ink" : "border-border-soft text-ink-3")}
                      >
                        {SOURCE_LABEL[s]()}
                      </button>
                    );
                  })}
                </span>
              ) : (
                <Input
                  className="h-8 min-w-40 flex-1"
                  value={c.values.join(", ")}
                  onChange={(e) => set(i, { ...c, values: e.target.value.split(",").map((x) => x.trimStart()) } as OnsiteCondition)}
                  onBlur={(e) => set(i, { ...c, values: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) } as OnsiteCondition)}
                  placeholder={c.field === "country" ? t("按 Ptengine 里的写法，例如 United Kingdom") : c.field === "landing_page" ? "/cica" : "meta"}
                  aria-label={t("{field} 的值（多个用逗号隔开）", { field: FIELD_LABEL[c.field]() })}
                />
              )}
            </>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={t("删掉这条条件")} onClick={() => onChange(value.filter((_, k) => k !== i))} disabled={value.length <= 1}>
            <Trash2 />
          </Button>
        </div>
      ))}
      {value.length < MAX_CONDITIONS && (
        <div>
          <Button variant="ghost" size="sm" onClick={() => onChange([...value, blankCondition("source")])}>
            <Plus />
            {t("加一条条件")}
          </Button>
        </div>
      )}
    </div>
  );
}
