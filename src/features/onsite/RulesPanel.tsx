// 站内触达编辑页的「投放」页签（计划 2026-11-22-ptengine-native Task 30；设计 §9.7–§9.9；静态稿 p5-04）。
// 左边一列卡片：人群（AudiencePicker）、页面（Kumi 页按资产跟随地址 / 客户站地址规则 + 排除 + 追踪代码检测）、何时出现、频次与收起、位置·设备·排期、目标；
// 右边：「这条会这样投放」一句话、冲突提示、AI 为什么这样建议（采用建议）、发布前还差什么（前提检查）。
// 草稿 / 已停止：改了就存（同一份规则写口 PUT /targeting，带读到时的 updatedAt），⌘Z / 「撤销」一步步撤回；
// 投放中 / 已排期：改动先留在本地，底部一条「还没投出去的改动 · 放弃 · 更新投放…」，确认卡（PublishDialog update）上逐条列出。
// 「目标」卡之后是「A/B 测试」卡（Task 32；AbCard）：开关 +「显示 vs 不显示 / 两版创意」+ 流量 + 判胜条件（复用第 3 期的 TrafficSplit / WinRuleFields），
// 两版创意给「编辑版本 B」；套餐不含 A/B（useCampaignAbTest）时开关不可开、写明并给升级。与别的规则一样：草稿改了就存，投放中先留在本地、「更新投放…」确认。
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CircleCheck, ExternalLink, Plus, RefreshCw, RotateCcw, Sparkles, SquareSplitHorizontal, Trash2, TriangleAlert, Undo2, Users } from "lucide-react";
import { go } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Combobox } from "@/components/Combobox";
import { locale, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { conditionsText, noteText } from "../../../shared/onsite/describe.ts";
import { ONSITE_AB_KINDS, ONSITE_PLACEMENTS, abOf, defaultAb, defaultRules, rulesSchema, type OnsiteAbKind, type OnsitePageRule, type OnsiteRules, type OnsiteStartRule } from "../../../shared/onsite/rules.ts";
import { ONSITE_AB_KIND_DESC, ONSITE_AB_KIND_LABEL, ONSITE_AB_VARIANT_LABEL } from "../../../shared/onsite/ab.ts";
import { AB_DEFAULT_TRAFFIC } from "../../../shared/abtests/schema.ts";
import { TrafficSplit, WinRuleFields } from "@/features/abtests/SettingsFields";
import { Switch } from "@/components/ui/switch";
import { ONSITE_CARD_NOTE, ONSITE_PREREQ_TEXT } from "../../../shared/onsite/publish.ts";
import type { OnsiteAudience, OnsiteForm } from "../../../shared/onsite/schema.ts";
import type { OnsiteAudienceList, OnsitePrereq, OnsiteProfileState, OnsiteUpdateInput, OnsiteView } from "../../../shared/onsite/api.ts";
import type { OnsiteConflict } from "../../../shared/onsite/rules.ts";
import type { OnsiteBasis } from "../../../shared/onsite/creative.ts";
import type { LandingPageSummary } from "../../../shared/landing-pages/api.ts";
import { listLandingPages, profileGoals } from "@/features/landing-pages/api";
import { goalLabel } from "@/features/landing-pages/publish/ptengineModel";
import { ptengineProfile } from "@/features/ptengine/api";
import { getOnsite, getOnsiteCreative, onsiteAudiences, onsiteBackdrop, onsitePrereq, onsiteProfiles, recheckOnsitePrereq, setOnsiteTargetingResult } from "./api";
import { AudiencePicker, type AudiencePick } from "./AudiencePicker";
import { SiteCheck } from "./SiteCheck";
import { PublishDialog } from "./PublishDialog";
import { adoptSuggestion, deliverySentence, pendingChanges, rulesProblems, suggestionDiff, type RulesIssue } from "./model";

type Targeting = { audience: OnsiteAudience; rules: OnsiteRules };
const SAVE_DELAY_MS = 500;
/** 前提检查里说的是「投放的页面」的那几个原因（页面卡里就地写，不再在右侧重复） */
const PAGE_CODES = ["onsite_page_not_on_domain", "onsite_page_no_profile", "onsite_page_other_profile", "onsite_page_missing", "onsite_awaiting_registration"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 现在档案时区的当地时间 YYYY-MM-DDTHH:mm（判断结束时间已过） */
function nowLocal(tz: string | null): string | undefined {
  if (!tz) return undefined;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  } catch {
    return undefined;
  }
}

/** 页面的区块与按钮（页面事件选「看完哪一块」「点了哪个按钮」；按发布后带 data-pt-id 的元素） */
function pageTargets(html: string | null): { blocks: { id: string; label: string }[]; buttons: { id: string; label: string }[] } {
  if (!html) return { blocks: [], buttons: [] };
  const doc = new DOMParser().parseFromString(html, "text/html");
  const text = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  const blocks = Array.from(doc.querySelectorAll("section[data-pt-id], [data-pt-block][data-pt-id]")).map((el) => ({ id: el.getAttribute("data-pt-id")!, label: el.getAttribute("data-pt-name") || text(el.querySelector("h1, h2, h3") ?? el) || el.getAttribute("data-pt-id")! }));
  const buttons = Array.from(doc.querySelectorAll("a[data-pt-id], button[data-pt-id]")).map((el) => ({ id: el.getAttribute("data-pt-id")!, label: text(el) || el.getAttribute("data-pt-id")! }));
  const uniq = <T extends { id: string }>(xs: T[]) => xs.filter((x, i) => /^[A-Za-z0-9_-]{1,128}$/.test(x.id) && xs.findIndex((y) => y.id === x.id) === i);
  return { blocks: uniq(blocks), buttons: uniq(buttons) };
}

function Card({ title, hint, action, children, id, tone }: { title: string; hint?: string; action?: ReactNode; children: ReactNode; id: string; tone?: "err" }) {
  return (
    <section aria-labelledby={id} className={cn("flex min-w-0 flex-col gap-3 rounded-lg border bg-surface p-4", tone === "err" ? "border-err-border" : "border-border-soft")} data-onsite-rules-card={id}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 id={id} className="m-0 text-ui font-semibold text-ink">
          {title}
        </h2>
        {hint && <span className="text-caption text-ink-3">{hint}</span>}
        {action && <span className="ml-auto flex items-center gap-1">{action}</span>}
      </header>
      {children}
    </section>
  );
}

const Issue = ({ issues, field, index }: { issues: RulesIssue[]; field: RulesIssue["field"]; index?: number }) => {
  const hit = issues.find((i) => i.field === field && (index === undefined ? true : i.index === index));
  return hit ? (
    <p role="alert" className="m-0 text-caption text-err-fg">
      {hit.message}
    </p>
  ) : null;
};

/** 整数输入：边输边存文本，合法时交出数字（失焦时回到最后一个合法值） */
function NumberField({ value, onChange, min, max, label, suffix, disabled, step }: { value: number; onChange: (n: number) => void; min: number; max: number; label: string; suffix: string; disabled?: boolean; step?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <span className="inline-flex items-center gap-1">
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={step ?? 1}
        value={text}
        disabled={disabled}
        aria-label={label}
        className="h-7 w-20 px-2 tabular-nums"
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isInteger(n) && n >= min && n <= max) onChange(n);
        }}
        onBlur={() => setText(String(value))}
      />
      <span className="text-caption text-ink-3">{suffix}</span>
    </span>
  );
}

export function RulesPanel({
  view,
  onView,
  canEdit,
  onPending,
  pending: pendingInit,
  onEditVariant,
}: {
  view: OnsiteView;
  onView: (v: OnsiteView) => void;
  canEdit: boolean;
  onPending: (input: OnsiteUpdateInput | null) => void;
  /** 投放中还没投出去的改动（换到别的页签再回来时接着用，不丢；Task 32：开两版创意后去改版本 B 再回来） */
  pending?: OnsiteUpdateInput | null;
  /** 去创意页签改 A/B「两版创意」的版本 B */
  onEditVariant?: () => void;
}) {
  const form = view.form as OnsiteForm;
  const parsed = rulesSchema.safeParse(view.rules);
  const saved: Targeting | null = parsed.success ? { audience: view.audience, rules: parsed.data } : null;
  const live0 = view.status === "live" || view.status === "scheduled";
  const [local, setLocal] = useState<Targeting | null>(() => (saved && live0 && pendingInit ? { audience: pendingInit.audience ?? saved.audience, rules: pendingInit.rules ?? saved.rules } : saved));
  const history = useRef<Targeting[]>([]);
  const future = useRef<Targeting[]>([]);
  const busy = !!view.progress;
  const live = view.status === "live" || view.status === "scheduled";
  const direct = canEdit && !busy && (view.status === "draft" || view.status === "stopped");
  const editable = direct || (canEdit && !busy && live);
  // 外面换了（发布 / 更新投放完成、同步、别人改了；不是自己刚存的那一笔）：草稿直接跟上；投放中没有本地改动时跟上，有就留着（底部一条提示）
  const ownSaves = useRef(new Set<number>());
  const applied = useRef<Targeting | null>(saved);
  useEffect(() => {
    if (ownSaves.current.has(view.updatedAt)) return;
    const prev = applied.current;
    applied.current = saved;
    setLocal((cur) => (direct || !cur || !prev || same(cur, prev) ? saved : cur));
    history.current = [];
    future.current = [];
  }, [view.updatedAt, view.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // 辅助数据：前提检查、创意（依据与表单）、档案（时区、套餐、Ptengine 地址）、页面列表、页面里的区块与按钮、人群名
  const [prereq, setPrereq] = useState<OnsitePrereq | null>(null);
  const loadPrereq = useCallback(() => onsitePrereq(view.id).then(setPrereq, () => setPrereq(null)), [view.id]);
  useEffect(() => void loadPrereq(), [loadPrereq, view.updatedAt, view.status]);
  const [basis, setBasis] = useState<OnsiteBasis | null>(null);
  const [forms, setForms] = useState<{ id: string; name: string }[]>([]);
  /** A/B「两版创意」的版本 B：还没有 / 和原版一样 / 有不同（null 还在取） */
  const [variantState, setVariantState] = useState<"missing" | "same" | "ready" | null>(null);
  useEffect(() => {
    getOnsiteCreative(view.id).then((c) => (setBasis(c.basis), setForms(c.forms ?? []), setVariantState(!c.variant ? "missing" : c.variant.source === c.source ? "same" : "ready")), () => undefined);
  }, [view.id, view.creativeRev]);
  const [tz, setTz] = useState<string | null>(null);
  useEffect(() => {
    ptengineProfile(view.profile.id).then((d) => setTz(d.timeZone || null), () => setTz(null));
  }, [view.profile.id]);
  const [profile, setProfile] = useState<OnsiteProfileState | null>(null);
  useEffect(() => {
    onsiteProfiles().then((r) => setProfile(r.items.find((p) => p.id === view.profile.id) ?? null), () => setProfile(null));
  }, [view.profile.id]);
  const [pages, setPages] = useState<LandingPageSummary[] | null>(null);
  useEffect(() => {
    listLandingPages().then((r) => setPages(r.pages), () => setPages([]));
  }, []);
  const kumi = !!local?.rules.pages.some((p) => p.kind === "kumi_page");
  const firstPage = local?.rules.pages.find((p): p is Extract<OnsitePageRule, { kind: "kumi_page" }> => p.kind === "kumi_page")?.pageId ?? null;
  const [targets, setTargets] = useState<ReturnType<typeof pageTargets>>({ blocks: [], buttons: [] });
  useEffect(() => {
    if (!firstPage) return setTargets({ blocks: [], buttons: [] });
    onsiteBackdrop(view.id).then((b) => setTargets(pageTargets(b.kind === "page" ? b.html : null)), () => undefined);
  }, [view.id, firstPage]);
  const [audiences, setAudiences] = useState<OnsiteAudienceList | null>(null);
  useEffect(() => {
    onsiteAudiences(view.profile.id).then(setAudiences, () => setAudiences(null));
  }, [view.profile.id]);
  const [goals, setGoals] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    if (!prereq?.profile) return;
    profileGoals(prereq.profile.id, prereq.profile.sid).then((g) => setGoals(g), () => setGoals([]));
  }, [prereq?.profile?.id, prereq?.profile?.sid]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── 存（草稿）/ 留在本地（投放中）──
  const [conflicts, setConflicts] = useState<OnsiteConflict[] | null>(null);
  const [save, setSave] = useState<{ state: "idle" | "saving" | "saved" | "error"; message?: string }>({ state: "idle" });
  const [, bump] = useState(0);
  const issues = useMemo(() => (local ? rulesProblems(local.rules, form, { nowLocal: nowLocal(tz) }) : []), [local, form, tz]);
  const baseUpdatedAt = useRef(view.updatedAt);
  useEffect(() => void (baseUpdatedAt.current = view.updatedAt), [view.updatedAt]);
  const pendingSave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const doSave = useCallback(
    async (next: Targeting) => {
      setSave({ state: "saving" });
      try {
        const body = { baseUpdatedAt: baseUpdatedAt.current, ...(same(next.audience, saved?.audience) ? {} : { audience: next.audience }), rules: next.rules };
        const r = await setOnsiteTargetingResult(view.id, body);
        baseUpdatedAt.current = r.view.updatedAt;
        ownSaves.current.add(r.view.updatedAt);
        onView(r.view);
        setConflicts(r.conflicts);
        setSave({ state: "saved" });
      } catch (e) {
        const err = e as { code?: string; message?: string };
        setSave({ state: "error", message: err.message });
        if (err.code === "onsite_stale") {
          // 别处改过：换成最新的（不是自己存的那一笔，上面的同步会把本地换掉），再提示
          await getOnsite(view.id).then(onView, () => undefined);
          toast.error(t("这条刚被别处改过：已换成最新的，再改一次"));
        }
      }
    },
    [view.id, saved, onView],
  );
  const change = useCallback(
    (fn: (cur: Targeting) => Targeting, o: { record?: boolean } = {}) => {
      if (!local || !editable) return;
      const next = fn(local);
      if (same(next, local)) return;
      if (o.record !== false) {
        history.current.push(local);
        future.current = [];
      }
      setLocal(next);
      bump((n) => n + 1);
      if (direct && !rulesProblems(next.rules, form, { nowLocal: nowLocal(tz) }).length) {
        if (pendingSave.current) clearTimeout(pendingSave.current);
        pendingSave.current = setTimeout(() => void doSave(next), SAVE_DELAY_MS);
      }
    },
    [local, editable, direct, form, tz, doSave],
  );
  useEffect(() => () => void (pendingSave.current && clearTimeout(pendingSave.current)), []);
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev || !local) return;
    future.current.push(local);
    change(() => prev, { record: false });
  }, [local, change]);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next || !local) return;
    history.current.push(local);
    change(() => next, { record: false });
  }, [local, change]);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.altKey) return;
      const tgt = e.target as HTMLElement | null;
      if (tgt?.closest("input, textarea, [role='dialog']")) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    el.addEventListener("keydown", onKey);
    return () => el.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // 投放中：本地改动交给顶栏「更新投放…」
  const pending = useMemo(() => (live && saved && local ? pendingChanges(saved, local) : []), [live, saved, local]);
  const updateInput: OnsiteUpdateInput | null = pending.length && local && saved ? { ...(same(local.audience, saved.audience) ? {} : { audience: local.audience }), ...(same(local.rules, saved.rules) ? {} : { rules: local.rules }) } : null;
  const updateKey = JSON.stringify(updateInput);
  useEffect(() => onPending(updateInput), [updateKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [updating, setUpdating] = useState(false);

  const [picker, setPicker] = useState(false);

  if (!saved || !local)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div role="alert" className="flex max-w-md flex-col items-center gap-3 text-center">
          <p className="m-0 text-ui text-ink">{t("这条的投放规则读不出来（可能被改坏了）。")}</p>
          {direct && (
            <Button
              onClick={() => {
                const pagesNow = view.pageRefs.length ? view.pageRefs.map((p) => ({ kind: "kumi_page" as const, pageId: p })) : view.siteUrl ? [{ kind: "url" as const, match: "equals" as const, value: view.siteUrl }] : [];
                if (pagesNow.length) void doSave({ audience: view.audience, rules: defaultRules(form, pagesNow) });
              }}
            >
              <RotateCcw />
              {t("恢复成默认规则")}
            </Button>
          )}
        </div>
      </div>
    );

  const r = local.rules;
  const pageName = (id: string) => pages?.find((p) => p.id === id)?.name ?? (prereq?.target.kind === "page" && prereq.target.pageId === id ? prereq.target.name : null) ?? t("你看不到的页面");
  const pageUrl = (id: string) => pages?.find((p) => p.id === id)?.url ?? null;
  const segItem = (oid: string | null | undefined) => (oid ? audiences?.items.find((i) => i.ref.oid === oid) : undefined);
  const a = local.audience;
  const audienceLabel = a.source === "all" ? t("全部访客") : a.source === "segment" ? (segItem(a.segment.oid)?.name ?? t("人群已不在")) : a.source === "persona" ? (a.segment ? (segItem(a.segment.oid)?.name ?? t("人群已不在")) : t("画像「{name}」（还没选人群）", { name: a.persona.name })) : conditionsText(locale(), a.conditions);
  const audienceSource =
    a.source === "all" ? t("不挑人：进到页面的访客都可能看到") : a.source === "segment" ? t("来自本体 · Ptengine 分群（谁属于这群人由 Ptengine 判断）") : a.source === "persona" ? t("来自企划画像「{name}」", { name: a.persona.name }) : t("条件人群 · 全部满足才算");
  const audienceRule = a.source === "segment" || a.source === "persona" ? (segItem(a.source === "segment" ? a.segment.oid : a.segment?.oid)?.rule ?? null) : null;
  const plan = prereq?.plan ?? null;
  const planAudience = plan ? plan.audience : null;
  const conflictList = conflicts ?? prereq?.conflicts ?? [];
  const diff = suggestionDiff(r, basis?.rules ?? null);
  // 第一次出草稿时 AI 的建议已经用上（服务端记了之前的）：说明并给「恢复我的设置」
  const appliedAi = !!basis?.prev && !!basis.rules && !diff.some((d) => d !== "placement");
  const placements = ONSITE_PLACEMENTS[form] as readonly ("center" | "bottom_right" | "top" | "bottom")[];
  const PLACE_LABEL: Record<string, string> = { center: t("居中"), bottom_right: t("右下角"), top: t("顶部"), bottom: t("底部") };
  const setStart = (s: OnsiteStartRule) => change((c) => ({ ...c, rules: { ...c.rules, start: s } }));
  const startKind = r.start.kind;
  const jsExcluded = plan ? !plan.jsTrigger : false;
  const pagesLabel = r.pages.map((p) => (p.kind === "kumi_page" ? pageName(p.pageId) : p.value.replace(/^https?:\/\//, "")));
  const prereqLine = prereq && !prereq.ok && prereq.code ? (ONSITE_PREREQ_TEXT[prereq.code] ? t(ONSITE_PREREQ_TEXT[prereq.code]!, { profile: prereq.profile?.name ?? view.profile.name ?? "—" }) : prereq.code) : null;

  const pickAudience = async (p: AudiencePick) => change((c) => ({ ...c, audience: p.audience }));

  return (
    <div ref={root} role="region" className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-canvas" data-onsite-rules={view.status} aria-label={t("投放设置")}>
      <div className="mx-auto grid w-full max-w-[1180px] grid-cols-1 gap-4 p-4 md:p-6 min-[1100px]:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-w-0 flex-col gap-3">
          {/* 状态一行：草稿存好了 / 撤销；投放中改动先留在本地；正在发布时只读 */}
          <div className="flex min-h-7 flex-wrap items-center gap-2 text-caption text-ink-3" data-onsite-rules-status>
            {busy ? (
              <span role="status">{t("正在发布或更新投放：做完之前不能改投放设置。")}</span>
            ) : !canEdit ? (
              <span>{t("你只能查看这条站内触达的投放设置。")}</span>
            ) : live ? (
              <span>{t("正在投放：在这里改的先留在本地，点「更新投放…」确认后才对访客生效。")}</span>
            ) : (
              <span role="status" aria-live="polite">
                {save.state === "saving" ? t("正在保存…") : save.state === "error" ? t("没存上：{error}", { error: save.message ?? "" }) : save.state === "saved" ? t("已保存 · 草稿不影响访客") : t("改了就保存 · 草稿不影响访客")}
              </span>
            )}
            {editable && (
              <span className="ml-auto flex items-center">
                <Button variant="ghost" size="sm" disabled={!history.current.length} onClick={undo} title={t("撤销（⌘Z）")} data-onsite-rules-undo>
                  <Undo2 />
                  {t("undo::撤销")}
                </Button>
              </span>
            )}
          </div>

          <Card
            id="onsite-rules-audience"
            title={t("onsite-col::人群")}
            hint={t("一条站内触达对一群人说话")}
            action={
              editable && (
                <Button size="sm" variant="secondary" onClick={() => setPicker(true)} data-onsite-audience-change>
                  <Users />
                  {t("换一个")}
                </Button>
              )
            }
          >
            <div className="flex flex-col gap-1" data-onsite-audience={a.source}>
              <span className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-ui font-medium text-ink" data-user-content>
                  {audienceLabel}
                </span>
                <span className="text-caption text-ink-3">{audienceSource}</span>
              </span>
              {audienceRule && (
                <span className="text-caption text-ink-2" data-user-content>
                  {audienceRule}
                </span>
              )}
              {a.source === "persona" && !a.segment && <span className="text-caption text-warn-fg">{t("发布前要给画像选一个人群：点「换一个」，AI 会按画像推荐最接近的。")}</span>}
            </div>
          </Card>

          <PagesCard r={r} kumi={kumi} editable={editable} pages={pages} pageName={pageName} pageUrl={pageUrl} issues={issues} onChange={(p) => change((c) => ({ ...c, rules: { ...c.rules, ...p } }))}>
            {!kumi && view.siteUrl && (
              <SiteCheck
                id={view.id}
                url={view.siteUrl}
                check={view.siteCheck}
                checkedAt={view.siteCheckedAt}
                editable={direct}
                profile={{ id: view.profile.id, name: view.profile.name, ptengineUrl: profile?.ptengineUrl ?? null }}
                awaiting={prereq?.code === "onsite_awaiting_registration"}
                onRecheck={async () => {
                  try {
                    setPrereq(await recheckOnsitePrereq(view.id));
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
                onChanged={(res) => (onView({ ...view, siteCheck: res.siteCheck, siteCheckedAt: res.checkedAt }), void loadPrereq())}
              />
            )}
            {kumi && prereq && !(prereq.code && PAGE_CODES.includes(prereq.code)) && prereq.profile && (
              <p className="m-0 flex items-center gap-1.5 text-caption text-ok-fg" data-onsite-page-ok>
                <CircleCheck aria-hidden className="size-3.5 shrink-0" />
                {t("在档案「{name}」的域名上，追踪代码已在", { name: prereq.profile.name })}
              </p>
            )}
            {kumi && prereq && prereq.code && PAGE_CODES.includes(prereq.code) && (
              <p className="m-0 flex items-start gap-1.5 text-caption text-warn-fg" data-onsite-page-problem={prereq.code}>
                <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {prereqLine}
              </p>
            )}
          </PagesCard>

          <Card id="onsite-rules-start" title={t("何时出现")}>
            <div role="radiogroup" aria-labelledby="onsite-rules-start" className="flex flex-col gap-2.5">
              <StartOption on={startKind === "delay"} disabled={!editable} onPick={() => setStart({ kind: "delay", seconds: form === "popup" ? 5 : 0 })} label={t("进入页面后")} value="delay">
                {startKind === "delay" && r.start.kind === "delay" ? <NumberField value={r.start.seconds} min={0} max={3600} label={t("进入页面后几秒")} suffix={t("秒（0 = 立即）")} disabled={!editable} onChange={(n) => setStart({ kind: "delay", seconds: n })} /> : null}
              </StartOption>
              <StartOption on={startKind === "scroll"} disabled={!editable} onPick={() => setStart({ kind: "scroll", percent: 50 })} label={t("滚动到")} value="scroll">
                {r.start.kind === "scroll" ? (
                  <Select value={String(r.start.percent)} onValueChange={(v) => setStart({ kind: "scroll", percent: Number(v) })} disabled={!editable}>
                    <SelectTrigger size="sm" className="w-24" aria-label={t("滚动到页面的百分之几")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {[10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((n) => (
                        <SelectItem key={n} value={String(n)}>{`${n}%`}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </StartOption>
              <StartOption
                on={startKind === "exit_intent"}
                disabled={!editable}
                onPick={() => setStart({ kind: "exit_intent", mobileSeconds: 15 })}
                label={t("想离开时")}
                value="exit_intent"
                note={
                  r.start.kind !== "exit_intent"
                    ? t("电脑上鼠标移出页面时出现；手机判断不了，改成停留几秒后出现")
                    : r.device === "pc"
                      ? t("电脑上鼠标移出页面时出现。")
                      : r.device === "mobile"
                        ? t("手机判断不了想离开：停留 {n} 秒后出现。", { n: r.start.mobileSeconds })
                        : t("电脑上：鼠标移出页面或停留 {n} 秒，先到的算；手机上：停留 {n} 秒后出现。", { n: r.start.mobileSeconds })
                }
              >
                {r.start.kind === "exit_intent" && r.device !== "pc" ? <NumberField value={r.start.mobileSeconds} min={1} max={3600} label={t("停留几秒")} suffix={t("秒（停留）")} disabled={!editable} onChange={(n) => setStart({ kind: "exit_intent", mobileSeconds: n })} /> : null}
              </StartOption>
              <StartOption on={startKind === "idle"} disabled={!editable} onPick={() => setStart({ kind: "idle", seconds: 20 })} label={t("没有操作")} value="idle">
                {r.start.kind === "idle" ? <NumberField value={r.start.seconds} min={1} max={3600} label={t("没有操作几秒")} suffix={t("秒")} disabled={!editable} onChange={(n) => setStart({ kind: "idle", seconds: n })} /> : null}
              </StartOption>
              <StartOption
                on={startKind === "page_event"}
                disabled={!editable || !kumi}
                onPick={() => setStart({ kind: "page_event", event: { type: "form_idle", seconds: 20 } })}
                label={t("页面里发生某件事")}
                value="page_event"
                note={!kumi ? t("只能用在 Kumi 落地页上") : jsExcluded ? t("档案的 Ptengine 套餐不含 JS 触发，这一项发布时会被拦下") : t("看完某块没点按钮、开始填表没提交、点了某个按钮")}
              >
                {r.start.kind === "page_event" ? <PageEventFields start={r.start} targets={targets} editable={editable} onChange={setStart} /> : null}
              </StartOption>
            </div>
            {r.start.kind === "page_event" && <p className="m-0 text-caption text-ink-3">{t("发布这条时，Kumi 会重新发布这一页，带上一小段触发代码；停止后再发布一次就去掉。")}</p>}
            <Issue issues={issues} field="start" />
          </Card>

          <Card id="onsite-rules-frequency" title={t("频次与收起")}>
            <span className="self-start">
            <Segmented
              aria-label={t("频次")}
              value={r.frequency}
              onChange={(v) => editable && change((c) => ({ ...c, rules: { ...c.rules, frequency: v } }))}
              options={[
                { value: "per_visit", label: t("每次访问最多 1 次") },
                { value: "per_visitor", label: t("每位访客只 1 次") },
                { value: "every_view", label: t("每次打开页面") },
              ]}
            />
            </span>
            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="mb-1 p-0 text-caption text-ink-2">{t("点关闭就收起。另外，这位访客做过下面的事之后不再看到：")}</legend>
              {(
                [
                  ["closed", t("关过一次")],
                  ["clicked", t("点过按钮")],
                  ["submitted", t("提交过表单")],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex w-fit cursor-pointer items-center gap-2 text-ui text-ink">
                  <Checkbox checked={r.stop[k]} disabled={!editable} onCheckedChange={(v) => change((c) => ({ ...c, rules: { ...c.rules, stop: { ...c.rules.stop, [k]: v === true } } }))} />
                  {label}
                </label>
              ))}
            </fieldset>
          </Card>

          <Card id="onsite-rules-schedule" title={t("位置、设备与排期")}>
            <div className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-3 text-ui">
              <span className="text-caption text-ink-2">{t("出现位置")}</span>
              <span>
                <Segmented aria-label={t("出现位置")} value={r.placement} onChange={(v) => editable && change((c) => ({ ...c, rules: { ...c.rules, placement: v } }))} options={placements.map((p) => ({ value: p, label: PLACE_LABEL[p] }))} />
              </span>
              <span className="text-caption text-ink-2">{t("设备")}</span>
              <span>
                <Segmented
                  aria-label={t("设备")}
                  value={r.device}
                  onChange={(v) => editable && change((c) => ({ ...c, rules: { ...c.rules, device: v } }))}
                  options={[
                    { value: "all", label: t("全部设备") },
                    { value: "pc", label: t("只 PC") },
                    { value: "mobile", label: t("只手机") },
                  ]}
                />
              </span>
              <span className="text-caption text-ink-2">{t("开始")}</span>
              <ScheduleField value={r.schedule.start} editable={editable} emptyLabel={t("立即开始")} setLabel={t("指定时间")} label={t("开始时间")} onChange={(v) => change((c) => ({ ...c, rules: { ...c.rules, schedule: { ...c.rules.schedule, start: v } } }))} />
              <span className="text-caption text-ink-2">{t("结束")}</span>
              <ScheduleField value={r.schedule.end} editable={editable} emptyLabel={t("一直投放")} setLabel={t("到某个时间")} label={t("结束时间")} onChange={(v) => change((c) => ({ ...c, rules: { ...c.rules, schedule: { ...c.rules.schedule, end: v } } }))} />
            </div>
            <p className="m-0 text-caption text-ink-3">{tz ? t("时间按档案时区（{tz}）。", { tz }) : t("时间按档案时区。")}</p>
            <Issue issues={issues} field="schedule" />
            <Issue issues={issues} field="placement" />
          </Card>

          <GoalCard r={r} forms={forms} goals={goals} editable={editable} onChange={(goal) => change((c) => ({ ...c, rules: { ...c.rules, goal } }))} />

          <AbCard
            r={r}
            forms={forms}
            editable={editable}
            planAb={plan ? plan.abTest : null}
            profileName={view.profile.name ?? "—"}
            ptengineUrl={profile?.ptengineUrl ?? null}
            variantState={variantState}
            ending={view.ab?.ending ?? null}
            issues={issues}
            onChange={(ab) => change((c) => ({ ...c, rules: { ...c.rules, ab } }))}
            onEditVariant={
              onEditVariant
                ? async () => {
                    // 草稿：还没存的那一笔（刚选了两版创意）先存上，再去创意页签（编辑页按存下的规则给「原版 | 版本 B」）
                    if (pendingSave.current && direct && local) {
                      clearTimeout(pendingSave.current);
                      pendingSave.current = null;
                      await doSave(local);
                    }
                    onEditVariant();
                  }
                : undefined
            }
          />
        </div>

        {/* 右栏：这条会这样投放、冲突、AI 的建议、发布前还差什么 */}
        <aside aria-label={t("投放概要")} className="flex min-w-0 flex-col gap-3 min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:self-start">
          <section aria-labelledby="onsite-rules-summary" className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4" data-onsite-summary>
            <h2 id="onsite-rules-summary" className="m-0 text-ui font-semibold text-ink">
              {t("这条会这样投放")}
            </h2>
            <p className="m-0 text-ui text-ink-2" data-user-content>
              {deliverySentence(r, { audience: audienceLabel, pages: pagesLabel, timeZone: tz })}
            </p>
            {r.start.kind === "exit_intent" && r.device === "all" && <p className="m-0 text-caption text-ink-3">{noteText(locale(), "exit_intent_pc_dwell", r)}</p>}
            <p className="m-0 text-caption text-ink-3" data-user-content>
              {t(ONSITE_CARD_NOTE.quota, { name: view.profile.name ?? "—" })}
            </p>
          </section>

          {conflictList.map((c) => (
            <section key={`${c.kind}:${c.with.id}`} role={c.level === "block" ? "alert" : "note"} className={cn("flex flex-col gap-2 rounded-lg border p-3 text-caption", c.level === "block" ? "border-err-border bg-err-bg text-err-fg" : "border-warn-border bg-warn-surface text-warn-fg")} data-onsite-conflict={c.kind}>
              <p className="m-0" data-user-content>
                {c.kind === "sticky_same_slot"
                  ? t("同一页的{place}已经有一条投放中的悬浮条「{name}」。同一位置只能有一条。", { place: PLACE_LABEL[r.placement], name: c.with.name })
                  : t("同一页已有一条投放中的弹窗「{name}」，两条可能在同一次访问里都出现。可以错开出现时机，或合并成一条。", { name: c.with.name })}
              </p>
              <span className="flex flex-wrap gap-2">
                {c.kind !== "sticky_same_slot" && editable && (
                  <Button size="sm" variant="secondary" onClick={() => change((cur) => ({ ...cur, rules: { ...cur.rules, start: cur.rules.start.kind === "exit_intent" ? { kind: "scroll", percent: 50 } : { kind: "exit_intent", mobileSeconds: 15 } } }))} data-onsite-conflict-stagger>
                    {r.start.kind === "exit_intent" ? t("错开：这条改成滚动到一半时出现") : t("错开：这条改成想离开时出现")}
                  </Button>
                )}
                {c.kind === "sticky_same_slot" && editable && (
                  <Button size="sm" variant="secondary" onClick={() => change((cur) => ({ ...cur, rules: { ...cur.rules, placement: cur.rules.placement === "top" ? "bottom" : "top" } }))}>
                    {r.placement === "top" ? t("放到底部") : t("放到顶部")}
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => go({ name: "onsiteEdit", id: c.with.id, tab: "rules" })}>
                  {t("打开那一条")}
                </Button>
              </span>
            </section>
          ))}

          {basis && (basis.line || basis.rules) && (
            <section aria-labelledby="onsite-rules-basis" className="flex flex-col gap-2 rounded-lg bg-surface-2 p-3 text-caption" data-onsite-basis>
              <h2 id="onsite-rules-basis" className="m-0 flex items-center gap-1.5 text-caption font-semibold text-ink">
                <Sparkles aria-hidden className="size-3.5 text-accent-ink" />
                {t("AI 为什么这样建议")}
              </h2>
              {basis.line && (
                <p className="m-0 text-ink-2" data-user-content>
                  {basis.line}
                </p>
              )}
              {appliedAi && editable && (
                <div className="flex flex-wrap items-center gap-2" data-onsite-ai-applied>
                  <span className="text-ink-3">{t("出现时机、频次与设备已按这个建议设好。")}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const prev = basis.prev!;
                      change((c) => ({ ...c, rules: { ...c.rules, start: prev.start, frequency: prev.frequency, device: prev.device } }));
                      toast.success(t("已恢复你的设置"), { duration: 8000, action: { label: t("undo::撤回"), onClick: undo } });
                    }}
                    data-onsite-restore-mine
                  >
                    {t("恢复我的设置")}
                  </Button>
                </div>
              )}
              {!appliedAi && basis.rules && diff.length > 0 && editable && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-ink-3">{t("建议的出现时机、频次、设备与位置和现在不一样。")}</span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      change((c) => ({ ...c, rules: adoptSuggestion(c.rules, basis.rules!, form) }));
                      toast.success(t("已采用 AI 的建议"), { duration: 8000, action: { label: t("undo::撤回"), onClick: undo } });
                    }}
                    data-onsite-adopt-suggestion
                  >
                    {t("采用建议")}
                  </Button>
                </div>
              )}
              {!appliedAi && basis.rules && diff.length === 0 && <span className="text-ink-3">{t("现在的设置就是 AI 建议的。")}</span>}
            </section>
          )}

          {prereq && !prereq.ok && prereqLine && !(prereq.code && (PAGE_CODES.includes(prereq.code) || (["onsite_site_unchecked", "onsite_site_no_tracking"].includes(prereq.code) && !kumi))) && (
            <section role="note" className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-3 text-caption" data-onsite-prereq={prereq.code}>
              <h2 className="m-0 text-caption font-semibold text-ink">{t("发布前还差一步")}</h2>
              <p className="m-0 text-ink-2">{prereqLine}</p>
              <PrereqActions prereq={prereq} onAudience={() => setPicker(true)} onAll={() => change((c) => ({ ...c, audience: { source: "all" } }))} onRecheck={async () => setPrereq(await recheckOnsitePrereq(view.id))} editable={editable} onAbOff={() => change((c) => ({ ...c, rules: { ...c.rules, ab: { enabled: false } } }))} />
            </section>
          )}
        </aside>
      </div>

      {/* 投放中：还没投出去的改动 */}
      {live && pending.length > 0 && (
        <div className="sticky bottom-0 z-10 mt-auto border-t border-divider bg-surface px-4 py-2.5 shadow-pop md:px-6" data-onsite-pending data-sticky-actions>
          <div className="mx-auto flex max-w-[1180px] flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 text-caption text-ink-2" role="status">
              {t("还没投出去的改动：{list}。确认更新投放后才对访客生效。", { list: pending.join(t("onsite-list::、")) })}
            </span>
            <Button variant="ghost" size="sm" onClick={() => (setLocal(saved), (history.current = []), bump((n) => n + 1))} data-onsite-pending-discard>
              {t("放弃改动")}
            </Button>
            <Button size="sm" disabled={issues.length > 0} title={issues[0]?.message} onClick={() => setUpdating(true)} data-onsite-pending-update>
              <RefreshCw />
              {t("更新投放…")}
            </Button>
          </div>
        </div>
      )}
      {updating && updateInput && (
        <PublishDialog
          mode={{ kind: "update", id: view.id, input: updateInput }}
          canEdit={canEdit}
          onClose={() => setUpdating(false)}
          onChange={(v) => {
            onView(v);
            history.current = [];
          }}
        />
      )}
      <AudiencePicker
        open={picker}
        onClose={() => setPicker(false)}
        onPick={pickAudience}
        current={a}
        profile={{ id: view.profile.id, name: view.profile.name }}
        planAudience={planAudience}
        ptengineUrl={profile?.ptengineUrl ?? null}
      />
    </div>
  );
}

function StartOption({ on, disabled, onPick, label, value, note, children }: { on: boolean; disabled: boolean; onPick: () => void; label: string; value: string; note?: string; children?: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1" data-onsite-start-option={value}>
      <span className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className={cn("flex items-center gap-2 text-ui", disabled ? "cursor-default text-ink-3" : "cursor-pointer text-ink")}>
          <input id={id} type="radio" name="onsite-start" className="size-4 shrink-0 accent-ink" checked={on} disabled={disabled && !on} onChange={() => !disabled && onPick()} />
          {label}
        </label>
        {children}
      </span>
      {note && <span className="pl-6 text-caption text-ink-3">{note}</span>}
    </div>
  );
}

function PageEventFields({ start, targets, editable, onChange }: { start: Extract<OnsiteStartRule, { kind: "page_event" }>; targets: ReturnType<typeof pageTargets>; editable: boolean; onChange: (s: OnsiteStartRule) => void }) {
  const e = start.event;
  const pe = (event: typeof e) => onChange({ kind: "page_event", event });
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Select
        value={e.type}
        disabled={!editable}
        onValueChange={(v) => pe(v === "form_idle" ? { type: "form_idle", seconds: 20 } : v === "block_idle" ? { type: "block_idle", blockId: targets.blocks[0]?.id ?? "", seconds: 10 } : { type: "click", elementId: targets.buttons[0]?.id ?? "" })}
      >
        <SelectTrigger size="sm" className="w-auto" aria-label={t("哪件事")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="form_idle">{t("开始填表，一段时间没提交")}</SelectItem>
          <SelectItem value="block_idle">{t("看完某一块，一段时间没点")}</SelectItem>
          <SelectItem value="click">{t("点了某个按钮")}</SelectItem>
        </SelectContent>
      </Select>
      {e.type === "block_idle" && (
        <Select value={e.blockId || undefined} disabled={!editable || !targets.blocks.length} onValueChange={(v) => pe({ ...e, blockId: v })}>
          <SelectTrigger size="sm" className="w-48" aria-label={t("哪一块")}>
            <SelectValue placeholder={targets.blocks.length ? t("选一块") : t("页面里没找到区块")} />
          </SelectTrigger>
          <SelectContent>
            {targets.blocks.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {e.type === "click" && (
        <Select value={e.elementId || undefined} disabled={!editable || !targets.buttons.length} onValueChange={(v) => pe({ type: "click", elementId: v })}>
          <SelectTrigger size="sm" className="w-48" aria-label={t("哪个按钮")}>
            <SelectValue placeholder={targets.buttons.length ? t("选一个按钮") : t("页面里没找到按钮")} />
          </SelectTrigger>
          <SelectContent>
            {targets.buttons.map((b) => (
              <SelectItem key={b.id} value={b.id}>
                {b.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {(e.type === "block_idle" || e.type === "form_idle") && <NumberField value={e.seconds} min={1} max={600} label={t("几秒")} suffix={t("秒")} disabled={!editable} onChange={(n) => pe({ ...e, seconds: n })} />}
    </span>
  );
}

/** 开始 / 结束：「立即 / 一直」或指定时间（档案时区的当地时间，datetime-local） */
function ScheduleField({ value, editable, emptyLabel, setLabel, label, onChange }: { value: string | null; editable: boolean; emptyLabel: string; setLabel: string; label: string; onChange: (v: string | null) => void }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Segmented
        aria-label={label}
        value={value ? "set" : "none"}
        onChange={(v) => {
          if (!editable) return;
          if (v === "none") return onChange(null);
          const d = new Date(Date.now() + 86_400_000);
          const pad = (n: number) => String(n).padStart(2, "0");
          onChange(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00`);
        }}
        options={[
          { value: "none", label: emptyLabel },
          { value: "set", label: setLabel },
        ]}
      />
      {value && (
        <Input
          type="datetime-local"
          className="h-7 w-auto px-2"
          aria-label={label}
          value={text}
          disabled={!editable}
          onChange={(e) => {
            setText(e.target.value);
            if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(e.target.value)) onChange(e.target.value);
          }}
        />
      )}
    </span>
  );
}

function PagesCard({
  r,
  kumi,
  editable,
  pages,
  pageName,
  pageUrl,
  issues,
  onChange,
  children,
}: {
  r: OnsiteRules;
  kumi: boolean;
  editable: boolean;
  pages: LandingPageSummary[] | null;
  pageName: (id: string) => string;
  pageUrl: (id: string) => string | null;
  issues: RulesIssue[];
  onChange: (p: Partial<Pick<OnsiteRules, "pages" | "exclude">>) => void;
  children?: ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  const used = new Set(r.pages.flatMap((p) => (p.kind === "kumi_page" ? [p.pageId] : [])));
  const options = (pages ?? []).filter((p) => !used.has(p.id)).map((p) => ({ value: p.id, label: p.name, description: p.url?.replace(/^https?:\/\//, "") ?? t("还没发布") }));
  return (
    <Card
      id="onsite-rules-pages"
      title={t("页面")}
      hint={kumi ? t("Kumi 落地页：页面换地址后，规则自动跟着改") : t("客户站：按地址匹配，任一条命中就投")}
      action={
        editable &&
        (kumi ? (
          <Combobox
            open={adding}
            onOpenChange={setAdding}
            label={t("加一个落地页")}
            searchPlaceholder={t("搜索落地页")}
            options={options}
            onChange={(v) => (onChange({ pages: [...r.pages, { kind: "kumi_page", pageId: v }] }), setAdding(false))}
            trigger={
              <Button size="sm" variant="secondary" disabled={!options.length} data-onsite-add-page>
                <Plus />
                {t("添加页面")}
              </Button>
            }
          />
        ) : (
          <Button size="sm" variant="secondary" onClick={() => onChange({ pages: [...r.pages, { kind: "url", match: "starts_with", value: "" }] })} data-onsite-add-url>
            <Plus />
            {t("添加地址")}
          </Button>
        ))
      }
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label={t("投放的页面")}>
        {r.pages.map((p, i) =>
          p.kind === "kumi_page" ? (
            <li key={p.pageId} className="flex min-w-0 flex-wrap items-center gap-2" data-onsite-page={p.pageId}>
              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-3">{t("Kumi 落地页")}</span>
              <span className="min-w-0 truncate text-ui font-medium text-ink" data-user-content>
                {pageName(p.pageId)}
              </span>
              <span className="min-w-0 truncate text-caption text-ink-3">{pageUrl(p.pageId)?.replace(/^https?:\/\//, "") ?? t("还没发布")}</span>
              {editable && r.pages.length > 1 && (
                <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label={t("不投「{name}」", { name: pageName(p.pageId) })} onClick={() => onChange({ pages: r.pages.filter((_, k) => k !== i) })}>
                  <Trash2 />
                </Button>
              )}
            </li>
          ) : (
            <li key={i} className="flex min-w-0 flex-col gap-1" data-onsite-url-rule={i}>
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <Select value={p.match} disabled={!editable} onValueChange={(m) => onChange({ pages: r.pages.map((x, k) => (k === i ? { ...p, match: m as typeof p.match } : x)) })}>
                  <SelectTrigger size="sm" className="w-auto min-w-28" aria-label={t("第 {n} 条地址怎么匹配", { n: i + 1 })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="equals">{t("地址等于")}</SelectItem>
                    <SelectItem value="starts_with">{t("地址开头是")}</SelectItem>
                    <SelectItem value="contains">{t("地址包含")}</SelectItem>
                  </SelectContent>
                </Select>
                <Input className="h-8 min-w-48 flex-1 font-mono text-caption" value={p.value} disabled={!editable} aria-label={t("第 {n} 条地址", { n: i + 1 })} placeholder="https://www.example.com/" onChange={(e) => onChange({ pages: r.pages.map((x, k) => (k === i ? { ...p, value: e.target.value } : x)) })} />
                {editable && r.pages.length > 1 && (
                  <Button variant="ghost" size="icon-sm" aria-label={t("删掉第 {n} 条地址", { n: i + 1 })} onClick={() => onChange({ pages: r.pages.filter((_, k) => k !== i) })}>
                    <Trash2 />
                  </Button>
                )}
              </span>
              <Issue issues={issues} field="pages" index={i} />
            </li>
          ),
        )}
      </ul>
      {!kumi && (
        <div className="flex flex-col gap-1.5">
          {r.exclude.map((e, i) => (
            <span key={i} className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="w-28 text-caption text-ink-2">{t("排除 · 地址包含")}</span>
              <Input className="h-8 min-w-48 flex-1 font-mono text-caption" value={e} disabled={!editable} aria-label={t("第 {n} 条排除", { n: i + 1 })} placeholder="/checkout" onChange={(ev) => onChange({ exclude: r.exclude.map((x, k) => (k === i ? ev.target.value : x)) })} />
              {editable && (
                <Button variant="ghost" size="icon-sm" aria-label={t("删掉第 {n} 条排除", { n: i + 1 })} onClick={() => onChange({ exclude: r.exclude.filter((_, k) => k !== i) })}>
                  <Trash2 />
                </Button>
              )}
              <Issue issues={issues} field="exclude" index={i} />
            </span>
          ))}
          {editable && r.exclude.length < 20 && (
            <span>
              <Button variant="ghost" size="sm" onClick={() => onChange({ exclude: [...r.exclude, ""] })} data-onsite-add-exclude>
                <Plus />
                {t("加一条排除")}
              </Button>
            </span>
          )}
        </div>
      )}
      {issues.some((i) => i.field === "pages" && i.index === undefined) && <Issue issues={issues} field="pages" />}
      {children}
    </Card>
  );
}

/** 目标（可选）：Kumi 表单提交（弹窗里嵌的表单默认）/ 档案已有的转化目标；按 Kumi 答卷计数时写明 */
function GoalCard({ r, forms, goals, editable, onChange }: { r: OnsiteRules; forms: { id: string; name: string }[]; goals: { id: string; name: string }[] | null; editable: boolean; onChange: (g: OnsiteRules["goal"]) => void }) {
  const value = !r.goal ? "none" : r.goal.kind === "form" ? `form:${r.goal.formId}` : `goal:${r.goal.goalId}`;
  const inPopup = r.goal?.kind === "form" && forms.some((f) => f.id === (r.goal as { formId: string }).formId);
  const options = [
    { value: "none", label: t("不设目标") },
    ...forms.map((f) => ({ value: `form:${f.id}`, label: t("提交「{name}」表单（弹窗里）", { name: f.name }) })),
    ...(r.goal?.kind === "form" && !inPopup ? [{ value, label: t("提交页面上的 Kumi 表单") }] : []),
    ...(goals ?? []).map((g) => ({ value: `goal:${g.id}`, label: t("Ptengine 目标：{name}", { name: goalLabel(g) }) })),
  ];
  return (
    <Card id="onsite-rules-goal" title={t("目标")} hint={t("可选 · 用来算达成率")}>
      <Select
        value={value}
        disabled={!editable}
        onValueChange={(v) => onChange(v === "none" ? null : v.startsWith("form:") ? { kind: "form", formId: v.slice(5) } : { kind: "ptengine_goal", goalId: v.slice(5) })}
      >
        <SelectTrigger size="sm" className="w-auto max-w-full" aria-label={t("目标")} data-onsite-goal>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {goals === null && <Skeleton className="h-3 w-40" />}
      {inPopup ? (
        <p className="m-0 text-caption text-ink-3">{t("按 Kumi 收到的答卷计数（来源记这条站内触达），不进 Ptengine 施策报告。")}</p>
      ) : r.goal?.kind === "form" ? (
        <p className="m-0 text-caption text-ink-3">{t("数的是这一页上任意 Kumi 表单的提交。")}</p>
      ) : !r.goal && forms.length ? (
        <p className="m-0 text-caption text-ink-3">{t("弹窗里有表单：选它就能看提交率。")}</p>
      ) : null}
    </Card>
  );
}

/**
 * 「A/B 测试」（Task 32；设计 §9.12）：开关「做成 A/B 测试」+ 两种（显示 vs 不显示 / 两版创意）+ 流量 + 判胜条件（复用第 3 期的 TrafficSplit / WinRuleFields）。
 * 判胜按 Ptengine 里的转化目标：「目标」不是档案的转化目标或页面上的 Kumi 表单时就地说明（发布 / 更新投放卡上同样阻止）。
 * 两版创意：写明版本 B 的状态（还没有 / 和原版一样 / 有不同）并给「编辑版本 B」。套餐不含 A/B 时开关不能打开（已经开着的可以关），写明并给升级。
 */
function AbCard({
  r,
  forms,
  editable,
  planAb,
  profileName,
  ptengineUrl,
  variantState,
  ending,
  issues,
  onChange,
  onEditVariant,
}: {
  r: OnsiteRules;
  forms: { id: string; name: string }[];
  editable: boolean;
  /** 档案套餐含不含 A/B（null 没读到，不拦） */
  planAb: boolean | null;
  profileName: string;
  ptengineUrl: string | null;
  variantState: "missing" | "same" | "ready" | null;
  /** 正在结束 A/B（只留一版）：做完之前不能改 */
  ending: "control" | "b" | null;
  issues: RulesIssue[];
  onChange: (ab: OnsiteRules["ab"]) => void;
  onEditVariant?: () => void | Promise<void>;
}) {
  const ab = abOf(r);
  const swId = useId();
  const trafficId = useId();
  const kindName = useId();
  const lastKind = useRef<OnsiteAbKind>(ab?.kind ?? "holdout");
  if (ab) lastKind.current = ab.kind;
  const [traffic, setTraffic] = useState(ab?.traffic ?? { ...AB_DEFAULT_TRAFFIC });
  useEffect(() => setTraffic(ab?.traffic ?? { ...AB_DEFAULT_TRAFFIC }), [ab?.traffic.b, ab?.traffic.control]); // eslint-disable-line react-hooks/exhaustive-deps
  const excluded = planAb === false;
  const can = editable && !ending;
  const goalOk = r.goal?.kind === "ptengine_goal" || (r.goal?.kind === "form" && !forms.some((f) => f.id === (r.goal as { formId: string }).formId));
  const names = (k: OnsiteAbKind) => ({ control: t(ONSITE_AB_VARIANT_LABEL[k].control), b: t(ONSITE_AB_VARIANT_LABEL[k].b) });
  return (
    <section aria-labelledby="onsite-rules-ab" className="flex min-w-0 flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-onsite-rules-card="onsite-rules-ab" data-onsite-ab-card={ab?.kind ?? "off"}>
      <header className="flex min-w-0 items-start gap-3">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 id="onsite-rules-ab" className="m-0 text-ui font-semibold text-ink">
            <label htmlFor={swId} className={cn(can && !(excluded && !ab) ? "cursor-pointer" : "cursor-default")}>
              {t("做成 A/B 测试")}
            </label>
          </h2>
          <span className="text-caption text-ink-3">{t("可选 · 拿不准时让数据决定：访客分成两组，判出胜者再收尾")}</span>
        </span>
        <Switch
          id={swId}
          checked={!!ab}
          disabled={!can || (excluded && !ab)}
          onCheckedChange={(on) => onChange(on ? defaultAb(lastKind.current) : { enabled: false })}
          title={excluded && !ab ? t("档案的 Ptengine 套餐不含 A/B 测试") : ending ? t("正在结束 A/B 测试，做完之后再改") : undefined}
          className="mt-0.5"
          data-onsite-ab-switch
        />
      </header>

      {excluded && (
        <div role="note" className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-onsite-ab-excluded>
          <span className="min-w-0 flex-1 break-words">
            {ab ? t("档案「{name}」的 Ptengine 套餐不含 A/B 测试：关掉 A/B 测试才能发布，或到 Ptengine 升级套餐。", { name: profileName }) : t("档案「{name}」的 Ptengine 套餐不含 A/B 测试：到 Ptengine 升级套餐后就能打开。", { name: profileName })}
          </span>
          {ptengineUrl && (
            <Button size="sm" variant="secondary" asChild>
              <a href={ptengineUrl} target="_blank" rel="noreferrer noopener">
                <ExternalLink />
                {t("到 Ptengine 升级")}
              </a>
            </Button>
          )}
        </div>
      )}

      {ab && (
        <>
          <div role="radiogroup" aria-label={t("A/B 测试比什么")} className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2" data-onsite-ab-kinds>
            {ONSITE_AB_KINDS.map((k) => {
              const on = ab.kind === k;
              const id = `${kindName}-${k}`;
              return (
                <label
                  key={k}
                  htmlFor={id}
                  className={cn("flex min-w-0 cursor-pointer gap-2 rounded-md border p-3 transition-colors duration-fast", on ? "border-ink bg-surface-2" : "border-border-soft hover:border-border-strong", !can && "cursor-default opacity-70")}
                  data-onsite-ab-kind={k}
                  data-on={on || undefined}
                >
                  <input id={id} type="radio" name={kindName} className="mt-0.5 size-4 shrink-0 accent-ink" checked={on} disabled={!can} onChange={() => can && onChange({ ...ab, kind: k })} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-ui font-medium text-ink">{t(ONSITE_AB_KIND_LABEL[k])}</span>
                    <span className="text-caption text-ink-3">{t(ONSITE_AB_KIND_DESC[k])}</span>
                  </span>
                </label>
              );
            })}
          </div>

          {ab.kind === "creative" && (
            <div className={cn("flex min-w-0 flex-wrap items-center gap-2 rounded-md px-3 py-2 text-caption", variantState === "ready" ? "bg-surface-2 text-ink-2" : "bg-warn-surface text-warn-fg")} data-onsite-ab-variant={variantState ?? "loading"}>
              {variantState === null ? (
                <Skeleton className="h-3 w-40" />
              ) : (
                <span className="min-w-0 flex-1 break-words">
                  {variantState === "ready" ? t("版本 B 已经改好：和原版有不同。") : variantState === "same" ? t("版本 B 和原版还一模一样：改出不一样的地方才能发布。") : t("还没有版本 B：从原版复制一份，改文案或图片。")}
                </span>
              )}
              {onEditVariant && (
                <Button size="sm" variant={variantState === "ready" ? "ghost" : "secondary"} onClick={onEditVariant} data-onsite-ab-edit-variant>
                  <SquareSplitHorizontal />
                  {variantState === "ready" ? t("看版本 B") : t("编辑版本 B")}
                </Button>
              )}
            </div>
          )}

          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor={trafficId} className="text-caption font-medium text-ink">
              {t("流量分配")}
            </label>
            <TrafficSplit
              id={trafficId}
              traffic={traffic}
              editable={can}
              names={names(ab.kind)}
              onChange={setTraffic}
              onCommit={(tr) => {
                setTraffic(tr);
                if (tr.b !== ab.traffic.b || tr.control !== ab.traffic.control) onChange({ ...ab, traffic: tr });
              }}
            />
            <Issue issues={issues} field="ab" />
          </div>

          {!goalOk && (
            <p role="alert" className="m-0 flex min-w-0 items-start gap-1.5 text-caption text-warn-fg" data-onsite-ab-goal>
              <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 break-words">
                {r.goal?.kind === "form"
                  ? t("A/B 测试按 Ptengine 里的转化目标判胜：弹窗里嵌的 Kumi 表单的提交进不了 Ptengine。在上面的「目标」里选档案的转化目标（或页面上的 Kumi 表单）。")
                  : t("A/B 测试按 Ptengine 里的转化目标判胜：先在上面的「目标」里选一个档案的转化目标（或页面上的 Kumi 表单）。")}
              </span>
            </p>
          )}

          <WinRuleFields rule={ab.winRule} disabled={!can} fixed={false} onSave={(winRule) => onChange({ ...ab, winRule })} />
          <p className="m-0 text-caption text-ink-3">{t("判出胜者时提醒建这条的人；看结果、留下胜出的那一版继续投放，都在「数据」页签。")}</p>
        </>
      )}
    </section>
  );
}

function PrereqActions({ prereq, onAudience, onAll, onRecheck, editable, onAbOff }: { prereq: OnsitePrereq; onAudience: () => void; onAll: () => void; onRecheck: () => Promise<void>; editable: boolean; /** 套餐不含 A/B：「不做 A/B 测试」（Task 32） */ onAbOff?: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <span className="flex flex-wrap gap-2">
      {prereq.actions.map((ac, i) => {
        if ((ac.kind === "upgrade_plan" || ac.kind === "open_ptengine_settings") && "href" in ac && ac.href)
          return (
            <Button key={i} size="sm" variant="secondary" asChild>
              <a href={ac.href} target="_blank" rel="noreferrer noopener">
                <ExternalLink />
                {ac.kind === "upgrade_plan" ? t("到 Ptengine 升级") : t("打开 Ptengine 档案设置")}
              </a>
            </Button>
          );
        if (ac.kind === "recheck_plan")
          return (
            <Button
              key={i}
              size="sm"
              variant="ghost"
              disabled={busy || !ac.allowed}
              onClick={async () => {
                setBusy(true);
                try {
                  await onRecheck();
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy && <Spinner className="size-3" />}
              {t("重新检查")}
            </Button>
          );
        if (ac.kind === "choose_audience" && editable)
          return (
            <Button key={i} size="sm" variant="secondary" onClick={onAudience}>
              {t("选人群")}
            </Button>
          );
        if (ac.kind === "turn_off_ab" && editable && onAbOff)
          return (
            <Button key={i} size="sm" variant="ghost" onClick={onAbOff}>
              {t("不做 A/B 测试")}
            </Button>
          );
        if (ac.kind === "use_all_visitors" && editable)
          return (
            <Button key={i} size="sm" variant="ghost" onClick={onAll}>
              {t("投给全部访客")}
            </Button>
          );
        if (ac.kind === "reconnect")
          return ac.allowed ? (
            <Button key={i} size="sm" variant="secondary" onClick={() => prereq.profile && go({ name: "asset", assetId: prereq.profile.id })}>
              {t("重新连接")}
            </Button>
          ) : ac.contact?.name ? (
            <span key={i} className="self-center text-ink-3">
              {t("请联系 {name}", { name: ac.contact.name })}
            </span>
          ) : null;
        if ("contact" in ac && !ac.allowed && ac.contact && "name" in ac.contact && ac.contact.name)
          return (
            <span key={i} className="self-center text-ink-3">
              {t("请联系 {name}", { name: ac.contact.name })}
            </span>
          );
        return null;
      })}
    </span>
  );
}
