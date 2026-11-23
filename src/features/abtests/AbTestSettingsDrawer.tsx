import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleX, Send, Sparkles, Trash2, X } from "lucide-react";
import type { AbChangedBlock, AbTestPrereq, AbTestView } from "../../../shared/abtests/api.ts";
import { AB_DEFAULT_TRAFFIC, AB_V5_FIXED_WIN, abWinRuleSchema, type AbGoal, type AbWinRule } from "../../../shared/abtests/schema.ts";
import type { LandingPageRecord } from "../../../shared/landing-pages/api.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { displayHost } from "@/features/domains/model";
import { usePageGoal } from "@/features/landing-pages/usePageGoal";
import { goalLabel, KUMI_FORM_SUBMIT } from "@/features/landing-pages/publish/ptengineModel";
import { ctaButtons, hasKumiForm } from "./dom";
import { PublishDialog } from "./PublishDialog";
import { PublishProgress } from "./PublishProgress";
import { AbTestView as RunningView } from "./AbTestView";
import { notifyAbTestsChanged } from "./useAbTests";
import { AB_STATUS_LABEL, type AbVariantHealth, goalHint, goalOptions, goalValue, prePublishChecks, publishBlocked, trafficFromB, trafficLine, type AbCheck } from "./model";

/**
 * 测试设置（编辑器右侧，和「页面检查」同一列，不跳页；设计 §4.2，静态稿 p3-02）：
 * 测试名与假设（从 AI 建议做成的测试已按建议预填）、流量（滑杆只拖版本 B，合计永远 100%）、转化目标（页面上的表单 / 按钮 + 档案里的 Ptengine 转化目标）、
 * 判胜条件、防闪烁；只读的「对象：全部访客」与档案一行（由域名推出）。草稿时改动自动保存（乐观更新，失败回滚）；发布后只读。
 * 下面是发布前检查：阻止项给就地修复的按钮，提醒不挡发布。「发布测试…」打开发布确认卡（PublishDialog，与 Agent 的确认卡同一份）；
 * 确认后顶上是发布进度（PublishProgress：逐步打勾，失败时给原因、「重试」「放弃发布」），这期间设置只读。
 */
export function AbTestSettingsDrawer({
  test,
  changes,
  prereq,
  record,
  onRecord,
  source,
  canEdit,
  onPatch,
  onClose,
  onEditB,
  onFixPrereq,
  onPublishOriginal,
  onDelete,
  health,
  onAlign,
  aligning,
  onAskAi,
  onAdopt,
}: {
  test: AbTestView;
  changes: AbChangedBlock[] | null;
  prereq: AbTestPrereq | null;
  record: LandingPageRecord;
  onRecord: (r: LandingPageRecord) => void;
  /** 现在画布上的源（列出按钮、看有没有 Kumi 表单） */
  source: string;
  canEdit: boolean;
  onPatch: (body: { name?: string; settings?: Partial<AbTestView["settings"]> }) => Promise<boolean>;
  onClose: () => void;
  /** 「去改版本 B」：切到版本 B 并把焦点放到画布 */
  onEditB: () => void;
  onFixPrereq: () => void;
  onPublishOriginal: () => void;
  onDelete: () => void;
  /** 版本 B 自己的问题与对照组是否过时（GET /ab-tests/:id/changes）；还没取到为 null */
  health: AbVariantHealth | null;
  /** 对齐到新的线上版本 */
  onAlign: () => void;
  aligning: boolean;
  /** 「✦ 让 AI 写」：让 AI 按版本 B 的改动写测试名与假设（在 AI 面板里发出，AI 用 abtest_update 写回；Task 23） */
  onAskAi?: () => void;
  /** 进行中面板里拿到的新视图（改流量、停止之后）交给编辑器 */
  onAdopt?: (v: AbTestView) => void;
}) {
  // 发布开始后到编辑器重新取到之前，用发布接口与进度轮询拿到的那一份（更新的为准）
  const [live, setLive] = useState<AbTestView | null>(null);
  const view = live && live.id === test.id && live.updatedAt >= test.updatedAt ? live : test;
  const [publishing, setPublishing] = useState(false);
  const s = test.settings;
  const draft = view.status === "draft" && !view.publish;
  const editable = canEdit && draft;
  const root = useRef<HTMLElement>(null);
  // 打开时焦点移进抽屉，关掉时还给打开它的按钮（与页面检查同一种做法）
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = root.current;
    el?.focus({ preventScroll: true });
    return () => {
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || el?.contains(now))) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && (e.target as HTMLElement | null)?.closest?.("[data-abtest-settings]") && !(e.target as HTMLElement).closest("[role='listbox']") && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 名称、假设：边打边存（停 700ms），失焦立即存
  const [name, setName] = useState(test.name);
  const [hypo, setHypo] = useState(s.hypothesis);
  useEffect(() => setName(test.name), [test.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setHypo(s.hypothesis), [test.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveName = (v = name) => {
    const n = v.trim();
    if (!n) return setName(test.name);
    if (n !== test.name) void onPatch({ name: n });
  };
  const saveHypo = (v = hypo) => v !== s.hypothesis && void onPatch({ settings: { hypothesis: v } });
  useDebounced(name, 700, (v) => editable && v.trim() && v.trim() !== test.name && saveName(v));
  // 关掉抽屉（卸载）时还没存的名称 / 假设也存上（防抖还没到点、没失焦就关了）
  const pending = useRef({ name, hypo, editable, test, s, onPatch });
  pending.current = { name, hypo, editable, test, s, onPatch };
  useEffect(
    () => () => {
      const p = pending.current;
      if (!p.editable) return;
      const n = p.name.trim();
      const body: { name?: string; settings?: { hypothesis: string } } = {};
      if (n && n !== p.test.name) body.name = n;
      if (p.hypo !== p.s.hypothesis) body.settings = { hypothesis: p.hypo };
      if (body.name !== undefined || body.settings) void p.onPatch(body);
    },
    [],
  );
  useDebounced(hypo, 700, (v) => editable && v !== s.hypothesis && saveHypo(v));

  // 流量：拖动时只改显示，松手存
  const [b, setB] = useState(s.traffic.b);
  useEffect(() => setB(s.traffic.b), [s.traffic.b]);
  const traffic = b === s.traffic.b ? s.traffic : trafficFromB(b);

  // 转化目标：页面上的（Kumi 表单、两版都有的按钮）+ 档案里的 Ptengine 转化目标
  const pageGoal = usePageGoal(record, prereq?.profile ?? null, { canEdit: false, onRecord });
  const oneSided = useMemo(() => new Set((changes ?? []).filter((c) => c.change === "added" || c.change === "removed").map((c) => c.id)), [changes]);
  const hasForm = hasKumiForm(source);
  // 档案里的 kumi_form_submit 就是 Kumi 表单提交那个事件：页面上有表单时只留「页面上」那一项，不重复
  const profileGoals = Array.isArray(pageGoal.goals) ? pageGoal.goals : [];
  const options = useMemo(
    () =>
      goalOptions({
        hasForm,
        buttons: ctaButtons(source, oneSided),
        goals: profileGoals.filter((g) => !(hasForm && g.name === KUMI_FORM_SUBMIT)).map((g) => ({ id: g.id, label: goalLabel(g) })),
        current: s.goal,
      }),
    [source, hasForm, oneSided, profileGoals, s.goal],
  );
  const formGoal = s.goal?.kind === "ptengine_goal" && profileGoals.some((g) => g.id === (s.goal as { goalId: string }).goalId && g.name === KUMI_FORM_SUBMIT);
  const setGoal = (v: string) => {
    const o = options.find((x) => x.value === v);
    if (o) void onPatch({ settings: { goal: o.goal } });
  };
  // 「用页面的转化目标」：页面在 Ptengine 分析里选着的目标（没有时 Kumi 表单提交）
  // 与服务端新建时的默认同一个顺序：页面在 Ptengine 分析里选过的目标 > 页面上的 Kumi 表单 > 档案里的 kumi_form_submit
  const pageGoalOption = pageGoal.goal && pageGoal.label ? { goal: { kind: "ptengine_goal" as const, goalId: pageGoal.goal }, label: pageGoal.label } : null;
  const suggestedGoal: { goal: AbGoal; label: string } | null = record.settings.analysisGoal && pageGoalOption ? pageGoalOption : hasForm ? { goal: { kind: "form_submit" }, label: t("Kumi 表单提交") } : pageGoalOption;

  const checks = prePublishChecks({ changes: changes?.length ?? 0, settings: { ...s, traffic }, prereq, original: { unpublished: record.hasUnpublishedChanges, liveVersion: record.publishedVersion }, variant: health, baseVersion: test.baseVersion });
  const blocked = publishBlocked(checks) || changes === null;
  const host = record.domain ? displayHost(record.domain.host).primary : null;
  const ids = { name: useId(), hypo: useId(), goal: useId(), traffic: useId(), flicker: useId() };
  const changedNames = (changes ?? []).map((c) => c.name).filter(Boolean);

  const fix = (c: AbCheck): ReactNode => {
    if (!editable && c.key !== "prereq" && c.key !== "unpublished") return null;
    switch (c.key) {
      case "base_outdated":
        return (
          <FixButton onClick={onAlign} disabled={aligning}>
            {t("对齐到新线上版本")}
          </FixButton>
        );
      case "variant":
        return <FixButton onClick={onEditB}>{t("去改版本 B")}</FixButton>;
      case "no_changes":
        return <FixButton onClick={onEditB}>{t("去改版本 B")}</FixButton>;
      case "no_goal":
        return suggestedGoal ? (
          <FixButton onClick={() => void onPatch({ settings: { goal: suggestedGoal.goal } })}>{t("用页面的转化目标「{name}」", { name: suggestedGoal.label })}</FixButton>
        ) : (
          <FixButton onClick={() => document.getElementById(ids.goal)?.focus()}>{t("选一个目标")}</FixButton>
        );
      case "traffic":
        return <FixButton onClick={() => void onPatch({ settings: { traffic: { ...AB_DEFAULT_TRAFFIC } } })}>{t("改回 50 / 50")}</FixButton>;
      case "prereq":
        return <FixButton onClick={onFixPrereq}>{t("处理")}</FixButton>;
      case "unpublished":
        return canEdit ? <FixButton onClick={onPublishOriginal}>{t("去发布原版")}</FixButton> : null;
      case "no_hypothesis":
        return <FixButton onClick={() => document.getElementById(ids.hypo)?.focus()}>{t("写假设")}</FixButton>;
      case "anti_flicker_off":
        return <FixButton onClick={() => void onPatch({ settings: { antiFlicker: true } })}>{t("打开防闪烁")}</FixButton>;
      default:
        return null;
    }
  };

  return (
    <aside ref={root} tabIndex={-1} aria-label={t("测试设置")} className="flex min-h-0 w-full flex-1 flex-col bg-surface outline-none" data-abtest-settings={test.id}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider pr-2 pl-4">
        <span className="text-ui font-medium text-ink">{t("测试设置")}</span>
        <span className="min-w-0 flex-1 truncate text-micro text-ink-3">{draft ? (editable ? t("草稿 · 改动自动保存") : t("草稿 · 只能查看")) : AB_STATUS_LABEL[view.status]}</span>
        <Button variant="ghost" size="icon-sm" aria-label={t("关闭测试设置")} onClick={onClose} data-abtest-settings-close>
          <X />
        </Button>
      </div>
      {/* relative：检查项里读屏用的 sr-only 是绝对定位，包含块要落在这个滚动容器上——否则按静态位置越出抽屉、撑出外层滚动范围，scrollIntoView 时整个编辑器被带着滚 */}
      <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
        {view.publish && <PublishProgress test={view} canEdit={canEdit} onChange={setLive} />}
        {!draft && !view.publish && (
          <section aria-label={t("测试结果")} className="flex min-w-0 flex-col gap-2 border-b border-divider pb-4" data-abtest-drawer-running>
            <RunningView
              test={view}
              canEdit={canEdit}
              onChange={(v) => {
                setLive(v);
                onAdopt?.(v);
              }}
            />
            <p className="m-0 text-micro text-ink-3">{t("测试已经发布，下面的设置只能查看；流量在上面改。")}</p>
          </section>
        )}
        <Field label={t("测试名")} htmlFor={ids.name}>
          <Input id={ids.name} value={name} maxLength={200} disabled={!editable} onChange={(e) => setName(e.target.value)} onBlur={() => saveName()} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} data-abtest-name />
        </Field>
        <Field
          label={t("假设")}
          htmlFor={ids.hypo}
          aside={
            <span className="flex min-w-0 flex-1 items-center justify-end gap-2">
              {test.origin?.startsWith("lpbs:") && (
                <span className="flex items-center gap-1 text-micro text-ink-3">
                  <Sparkles aria-hidden className="size-3" />
                  {t("按 AI 建议写的，可改")}
                </span>
              )}
              {editable && onAskAi && (
                <button
                  type="button"
                  onClick={onAskAi}
                  disabled={!changes?.length}
                  title={!changes?.length ? t("先在版本 B 里改要测的块，AI 照改动写") : t("让 AI 按版本 B 的改动写测试名和假设")}
                  className="relative hit-area flex shrink-0 items-center gap-1 rounded-xs text-micro font-medium text-accent-ink outline-none hover:underline focus-visible:shadow-focus disabled:text-ink-3 disabled:no-underline"
                  data-abtest-ai-hypothesis
                >
                  <Sparkles aria-hidden className="size-3" />
                  {t("让 AI 写")}
                </button>
              )}
            </span>
          }
        >
          <Textarea
            id={ids.hypo}
            value={hypo}
            maxLength={2000}
            rows={3}
            disabled={!editable}
            placeholder={t("例如：敏感肌访客在首屏找不到「安不安全」的证据才离开；换成医生测试与试用人数后，领取试用装的比例会提高。")}
            onChange={(e) => setHypo(e.target.value)}
            onBlur={() => saveHypo()}
            className="min-h-20 resize-none text-caption"
            data-abtest-hypothesis
          />
        </Field>
        <Field label={t("流量分配")} htmlFor={ids.traffic}>
          <div className="flex items-center gap-2 text-caption text-ink tabular-nums" aria-hidden>
            <span className="flex flex-1 items-center justify-between rounded-md border border-border-soft px-2.5 py-1">
              {t("原版")}
              <span className="font-medium">{traffic.control}%</span>
            </span>
            <span className="flex flex-1 items-center justify-between rounded-md border border-accent-ink/30 px-2.5 py-1">
              {t("版本 B")}
              <span className="font-medium text-accent-ink">{traffic.b}%</span>
            </span>
          </div>
          <Slider
            id={ids.traffic}
            min={1}
            max={99}
            step={1}
            value={[traffic.b]}
            disabled={!editable}
            aria-label={t("版本 B 分到的流量")}
            aria-valuetext={t("原版 {c}%，版本 B {b}%", { c: traffic.control, b: traffic.b })}
            onValueChange={(v) => setB(trafficFromB(v[0]).b)}
            onValueCommit={(v) => {
              const tr = trafficFromB(v[0]);
              if (tr.b !== s.traffic.b || tr.control !== s.traffic.control) void onPatch({ settings: { traffic: tr } });
            }}
            data-abtest-traffic
          />
          <p className="m-0 flex flex-wrap items-center gap-x-2 text-micro text-ink-3">
            <span className="min-w-0 flex-1">{trafficLine(traffic)}</span>
            {editable && (traffic.b !== AB_DEFAULT_TRAFFIC.b || traffic.control !== AB_DEFAULT_TRAFFIC.control) && (
              <button type="button" className="relative hit-area rounded-xs text-micro text-accent-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => void onPatch({ settings: { traffic: { ...AB_DEFAULT_TRAFFIC } } })}>
                {t("改回 50 / 50")}
              </button>
            )}
          </p>
        </Field>
        <Field label={t("转化目标")} htmlFor={ids.goal}>
          <Select value={goalValue(s.goal) || undefined} onValueChange={setGoal} disabled={!editable}>
            <SelectTrigger id={ids.goal} className="w-full" data-abtest-goal>
              <SelectValue placeholder={pageGoal.goals === null && prereq?.profile ? t("正在取档案的转化目标…") : t("选一个目标")} />
            </SelectTrigger>
            <SelectContent>
              {options.some((o) => o.group === "page") && (
                <SelectGroup>
                  <SelectLabel>{t("页面上")}</SelectLabel>
                  {options
                    .filter((o) => o.group === "page")
                    .map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                </SelectGroup>
              )}
              {options.some((o) => o.group === "ptengine") && (
                <SelectGroup>
                  <SelectLabel>{t("Ptengine 转化目标")}</SelectLabel>
                  {options
                    .filter((o) => o.group === "ptengine")
                    .map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                </SelectGroup>
              )}
              {options.length === 0 && <p className="m-0 px-2 py-1.5 text-caption text-ink-3">{t("页面上没有表单或按钮，档案里也还没有转化目标。")}</p>}
            </SelectContent>
          </Select>
          <p className="m-0 text-micro text-ink-3">{pageGoal.goals === "error" ? t("档案的转化目标没取到，先从页面上的表单或按钮里选。") : goalHint(formGoal ? { kind: "form_submit" } : s.goal)}</p>
        </Field>
        <WinRuleFields rule={s.winRule} disabled={!editable} fixed={test.engageVersion === "v5"} onSave={(winRule) => void onPatch({ settings: { winRule } })} />
        <div className="flex items-start gap-3">
          <Switch id={ids.flicker} checked={s.antiFlicker} disabled={!editable} onCheckedChange={(v) => void onPatch({ settings: { antiFlicker: v } })} className="mt-0.5" data-abtest-antiflicker />
          <div className="min-w-0 flex-1">
            <Label htmlFor={ids.flicker} className="text-caption font-medium text-ink">
              {t("防闪烁")}
            </Label>
            <p className="m-0 mt-0.5 text-micro text-ink-3">{t("遮住访客先看到原版、再跳成版本 B 的那一下。追踪代码由 Kumi 放在页面最前面，满足开启条件。")}</p>
          </div>
        </div>
        <ReadRow label={t("对象")}>{t("全部访客 · A/B 测试不分人群。")}</ReadRow>
        <ReadRow label={t("abtest::档案")}>
          {prereq?.profile ? (
            <>
              <span data-user-content>{prereq.profile.name}</span>
              {host ? t(" · 由 {host} 推出，不用选", { host }) : null}
            </>
          ) : prereq ? (
            t("页面还没在档案的域名上")
          ) : (
            t("正在查…")
          )}
        </ReadRow>
        <section aria-label={t("发布前检查")} className="flex flex-col gap-1.5 border-t border-divider pt-3" data-abtest-checks={blocked ? "blocked" : "ok"}>
          <h3 className="m-0 text-caption font-medium text-ink">{t("发布前检查")}</h3>
          <ul className="m-0 flex list-none flex-col p-0">
            {checks.map((c) => (
              <li key={c.id ?? c.key} className="flex items-start gap-2 border-t border-divider py-2 first:border-t-0 first:pt-0.5" data-abtest-check={c.key} data-level={c.level}>
                {c.level === "block" ? <CircleX aria-hidden className="mt-0.5 size-3.5 shrink-0 text-err-fg" /> : <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />}
                <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className="text-caption text-ink">
                    <span className="sr-only">{c.level === "block" ? t("阻止发布：") : t("提醒：")}</span>
                    {c.title}
                  </span>
                  <span className="text-micro text-ink-3">{c.detail}</span>
                  {fix(c)}
                </div>
              </li>
            ))}
            {!checks.some((c) => c.level === "block") && changes !== null && (
              <li className="flex items-start gap-2 border-t border-divider py-2 first:border-t-0 first:pt-0.5" data-abtest-check="ok">
                <CircleCheck aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ok-fg" />
                <span className="text-caption text-ink">{t("版本 B 有改动 · 有转化目标 · 档案已连接 · 页面在你的域名上")}</span>
              </li>
            )}
          </ul>
        </section>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-divider px-4 py-2.5" data-abtest-settings-footer>
        <span className="min-w-0 flex-1 truncate text-micro text-ink-3" title={changedNames.join(" / ")}>
          {changes === null ? t("正在对比两个版本…") : changes.length === 0 ? t("版本 B 还没改") : (
            <>
              {t("改了 {n} 处", { n: changes.length })}
              {changedNames.length > 0 && <span data-user-content>{` · ${changedNames.join(" / ")}`}</span>}
            </>
          )}
        </span>
        {editable && (
          <Button variant="ghost" size="sm" onClick={onDelete} data-abtest-delete>
            <Trash2 />
            {t("删除测试")}
          </Button>
        )}
        {editable && (
          <Button size="sm" disabled={blocked} title={blocked ? t("先处理发布前检查里的阻止项") : undefined} onClick={() => setPublishing(true)} data-abtest-publish>
            <Send />
            {t("发布测试…")}
          </Button>
        )}
      </div>
      {publishing && (
        <PublishDialog
          testId={test.id}
          onClose={() => setPublishing(false)}
          onStarted={(v) => {
            setLive(v);
            notifyAbTestsChanged(v.pageId);
          }}
          onEditB={onEditB}
        />
      )}
    </aside>
  );
}

function FixButton({ onClick, children, disabled }: { onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="relative hit-area mt-0.5 rounded-xs text-left text-micro font-medium text-accent-ink outline-none hover:underline focus-visible:shadow-focus" data-abtest-fix>
      {children}
    </button>
  );
}

function Field({ label, htmlFor, aside, children }: { label: string; htmlFor: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Label htmlFor={htmlFor} className="text-caption font-medium text-ink">
          {label}
        </Label>
        {aside}
      </div>
      {children}
    </div>
  );
}

function ReadRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-caption font-medium text-ink">{label}</span>
      <span className="text-micro text-ink-3">{children}</span>
    </div>
  );
}

/** 判胜条件三项：每项失焦 / 回车时校验，合法才存；不合法就地说范围并回到原值 */
function WinRuleFields({ rule, disabled, fixed, onSave }: { rule: AbWinRule; disabled: boolean; /** 新版（5.0）测试：胜率门槛与天数由 Ptengine 固定，只读 */ fixed: boolean; onSave: (r: AbWinRule) => void }) {
  const [v, setV] = useState({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) });
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setV({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) }), [rule.minConversions, rule.minDays, rule.minWinRate]);
  const commit = () => {
    const next = { minConversions: Number(v.minConversions), minDays: Number(v.minDays), minWinRate: Number(v.minWinRate) };
    const r = abWinRuleSchema.safeParse(next);
    if (!r.success) {
      setErr(t("每版达成 30–1000000 次、运行 1–365 天、胜率 50–99%（整数）。"));
      setV({ minConversions: String(rule.minConversions), minDays: String(rule.minDays), minWinRate: String(rule.minWinRate) });
      return;
    }
    setErr(null);
    if (r.data.minConversions !== rule.minConversions || r.data.minDays !== rule.minDays || r.data.minWinRate !== rule.minWinRate) onSave(r.data);
  };
  const row = (k: keyof typeof v, label: string, unit: string, step: string) => (
    <label className="flex items-center gap-3 text-caption text-ink-2">
      <span className="min-w-0 flex-1">{label}</span>
      <span className="flex w-28 items-center gap-1">
        <Input
          type="number"
          inputMode="decimal"
          step={step}
          value={v[k]}
          disabled={disabled || (fixed && k !== "minConversions")}
          title={fixed && k !== "minConversions" ? t("新版测试的判胜门槛由 Ptengine 固定") : undefined}
          onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value }))}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-7 text-right text-caption tabular-nums"
          data-abtest-winrule={k}
        />
        <span className="w-6 shrink-0 text-micro text-ink-3">{unit}</span>
      </span>
    </label>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-caption font-medium text-ink">{t("判胜条件")}</span>
      {row("minConversions", t("每个版本至少达成"), t("次"), "1")}
      {row("minDays", t("至少运行"), t("天"), "1")}
      {row("minWinRate", t("胜率达到"), "%", "1")}
      {fixed && (
        <p className="m-0 text-micro text-ink-3" data-abtest-winrule-fixed>
          {t("新版测试的判胜门槛由 Ptengine 固定：胜率 {rate}%、至少 {days} 天（与 Ptengine 里的报告同一口径）；每版至少达成可以改。", { rate: AB_V5_FIXED_WIN.minWinRate, days: AB_V5_FIXED_WIN.minDays })}
        </p>
      )}
      <p className="m-0 text-micro text-ink-3">{t("胜率：按现在的数据，一个版本比另一个更好的把握有多大。门槛越高越不容易判错，要的样本也越多。")}</p>
      <p className={cn("m-0 text-micro", err ? "text-err-fg" : "text-ink-3")} role={err ? "alert" : undefined}>
        {err ?? t("这些条件都满足才判出胜者。")}
      </p>
    </div>
  );
}

/** 值停下 ms 毫秒后调一次 fn（值变了重新计时；卸载时不再调） */
function useDebounced<T>(value: T, ms: number, fn: (v: T) => void) {
  const f = useRef(fn);
  f.current = fn;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const timer = setTimeout(() => f.current(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
}

