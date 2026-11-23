import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { PencilLine } from "lucide-react";
import type { LandingPagePublishResult, LandingPageRecord } from "../../../../shared/landing-pages/api.ts";
import type { DomainListItem, DomainPathCheck } from "../../../../shared/domains/api.ts";
import type { DomainEdge } from "../../../../shared/domains/path.ts";
import { SLUG_RE } from "../../../../shared/landing-pages/source.ts";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { OnsiteImpact } from "./OnsiteImpact";
import { CopyButton } from "@/components/CopyButton";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toHash } from "@/app/routes";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ApiError } from "@/lib/apiClient";
import { CopyField, Section } from "@/features/forms/publish/ui";
import { addFormAllowedOrigin } from "@/features/forms/api";
import { checkDomainPath, getDomain, listProfiles, type DomainView } from "@/features/domains/api";
import { AddDomainDialog } from "@/features/domains/AddDomainDialog";
import { useDomainList } from "@/features/domains/DomainList";
import { DomainStatus, Dot } from "@/features/domains/DomainStatus";
import { SetupGuideDialog, useGuideActions } from "@/features/domains/SetupGuide";
import { displayHost, hasSetupConflict, isConnecting } from "@/features/domains/model";
import { getPlan } from "@/features/plans/api";
import { changeLandingAddress, landingFormOrigins } from "../api";
import { addressPreview, hostingLabel } from "../model";
import { addressPicker, oldAddressCopy, PATH_ERROR, pathHolder, pathPreview, planDefaultDomain, slugCoolingCopy, type AddressEnd } from "./addressModel";
import { DomainPathField } from "./DomainPathField";
import { PublishResult } from "./PublishResult";
import { usePickRequest } from "./usePickRequest";
import { useAbPageLive } from "@/features/abtests/host";

/**
 * 地址行上还没保存的修改（发布按钮照它发：看到什么就发到哪）。target 是发布接口的 domainId / path；
 * 只改了 Kumi 地址里的名字时 target 为 null、slugPending（名字要先保存，这次发布仍用原地址）。
 */
export type PendingAddress = { target: { domainId: string | null; path?: string } | null; url: string | null; old: { text: string; breaks: boolean } | null; slugPending: boolean };

/**
 * slug 冷却倒计时（409 slug_cooling）：撞上时记下名字与到期时刻，每秒刷新剩余秒数；名字改了就不算。
 * ready = 倒计时走完、名字没变（提示「现在可以用了」，读屏播报）。announce = 开始冷却时的那一句（读屏只播这一次，秒数不逐秒播）
 */
function useSlugCooling(slug: string) {
  const [cool, setCool] = useState<{ slug: string; until: number; announce: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mine = !!cool && cool.slug === slug;
  const left = mine ? Math.max(0, Math.ceil((cool.until - now) / 1000)) : 0;
  useEffect(() => {
    if (!mine || left <= 0) return;
    // 下一次跳秒的时刻（剩余毫秒跨过整秒时 left 减一）
    const rem = cool!.until - Date.now();
    const timer = setTimeout(() => setNow(Date.now()), (rem % 1000 || 1000) + 5);
    return () => clearTimeout(timer);
  }, [mine, left, cool, now]);
  return {
    left,
    message: slugCoolingCopy(left),
    announce: mine && left > 0 ? cool!.announce : null,
    ready: mine && left <= 0,
    start: (name: string, seconds: number) => {
      const t0 = Date.now();
      const n = Math.max(1, seconds);
      setNow(t0);
      setCool({ slug: name, until: t0 + n * 1000, announce: slugCoolingCopy(n) ?? "" });
    },
    clear: () => setCool(null),
  };
}

/**
 * slug 冷却的提示：倒计时可见、但不进读屏的实时播报（aria-live="off"）；开始时播一次整句，走完播一次「现在可以用了」。
 * 不算错误：中性的提醒色，输入框不标 invalid
 */
function SlugCoolingNote({ cooling }: { cooling: ReturnType<typeof useSlugCooling> }) {
  if (cooling.message)
    return (
      <p className="m-0 text-caption text-warn-fg" data-lp-slug-cooling>
        <span aria-live="off">{cooling.message}</span>
        <span role="status" className="sr-only">
          {cooling.announce}
        </span>
      </p>
    );
  if (cooling.ready)
    return (
      <p role="status" className="m-0 text-caption text-ok-fg" data-lp-slug-ready>
        {t("现在可以用这个名字了")}
      </p>
    );
  return null;
}

/** 页面现在的地址是哪一种（确认框「旧地址」一行用） */
function currentEnd(record: LandingPageRecord): AddressEnd {
  const url = record.url ?? record.planned.url;
  if (record.domain) return { kind: "domain", url };
  return { kind: (record.url ? record.host : record.planned.host) === "edge" ? "edge" : "kumi", url };
}

/**
 * 地址（静态稿 07 左上；第 1 期加客户域名，静态稿 p1-05）。
 * 平台没配齐自定义域名时与原来一样：线上地址、托管方式、复制、「改地址」。配齐了换成一行 `[域名 ▾] / [路径]`：
 *   - 默认 Kumi 地址，不选域名时和原来一样（右边是地址里的名字），发布仍是一个按钮；
 *   - 选了域名：路径实时规范化、显示完整地址，占用（看得到的页面防抖查询、看不到的由服务端在保存时报）/ 非法 / 保留首段就地报错；
 *   - 有修改时出「保存地址」（已发布：「发到新地址」，先确认旧地址怎么处理）与「取消」；回车保存、Esc 改回；没发布的改了能撤销；
 *   - 已发布：地址可复制 / 打开 / 二维码，刚发布的写生效时间，客户域名上写 Ptengine 采集情况；表单允许来源不含新域名时提示并可一键加入。
 */
export function AddressSection({
  record,
  canEdit,
  onRecord,
  result,
  onResult,
  onPending,
  domains,
  pickRequest = 0,
  onPickHandled,
}: {
  record: LandingPageRecord;
  canEdit: boolean;
  onRecord: (r: LandingPageRecord) => void;
  result: LandingPagePublishResult | null;
  onResult: (r: LandingPagePublishResult | null) => void;
  onPending: (p: PendingAddress | null) => void;
  /** 域名列表（页面取一次，Ptengine 分析区也要知道能不能发到客户域名） */
  domains: ReturnType<typeof useDomainList>;
  /** 不是 0：滚到地址行、展开域名下拉并把焦点放上去（Ptengine 分析区「发布到我的域名」）；处理完调 onPickHandled 让发起方清零（切分区重新挂载时不再自动弹） */
  pickRequest?: number;
  onPickHandled?: () => void;
}) {
  if (!domains.data)
    return (
      <Section title={t("url::地址")} description={t("PC 与手机同一个地址，按屏幕宽度切换。")}>
        {domains.error ? (
          <p role="alert" className="m-0 flex flex-wrap items-center gap-2 text-caption text-err-fg" data-lp-address-load-error>
            {t("地址设置没取到：{error}", { error: domains.error })}
            <Button size="sm" variant="secondary" onClick={() => void domains.reload()}>
              {t("重试")}
            </Button>
          </p>
        ) : (
          <Skeleton className="h-8" />
        )}
      </Section>
    );
  if (!domains.enabled) return <KumiAddress record={record} canEdit={canEdit} onRecord={onRecord} />;
  return <DomainAddress record={record} canEdit={canEdit} onRecord={onRecord} items={domains.data.items} edge={domains.data.edge} atLimit={domains.data.used >= domains.data.limit} canAdd={domains.data.canAdd} reload={domains.reload} result={result} onResult={onResult} onPending={onPending} pickRequest={pickRequest} onPickHandled={onPickHandled} />;
}

function DomainAddress({
  record,
  canEdit,
  onRecord,
  items,
  edge,
  atLimit,
  canAdd,
  reload,
  result,
  onResult,
  onPending,
  pickRequest,
  onPickHandled,
}: {
  record: LandingPageRecord;
  canEdit: boolean;
  onRecord: (r: LandingPageRecord) => void;
  pickRequest: number;
  onPickHandled?: () => void;
  items: DomainListItem[];
  edge: DomainEdge;
  atLimit: boolean;
  canAdd: boolean;
  reload: () => Promise<void>;
  result: LandingPagePublishResult | null;
  onResult: (r: LandingPagePublishResult | null) => void;
  onPending: (p: PendingAddress | null) => void;
}) {
  // 这页正在 A/B 测试：换地址不行，确认框里就地写原因（Task 21 的 409 abtest_page_live）
  const pageLive = useAbPageLive();
  const current = record.domain?.id ?? null;
  const currentPath = record.domain?.path ?? null;
  const published = record.publishedVersion !== null && !!record.url;
  const [domainId, setDomainId] = useState<string | null>(current);
  const [path, setPath] = useState(() => (record.domain ? record.domain.path.replace(/^\//, "") : record.slug));
  const [slug, setSlug] = useState(record.slug);
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [guide, setGuide] = useState<string | null>(null);
  const [planHint, setPlanHint] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<Map<string, string>>(new Map());
  const [view, setView] = useState<DomainView | null>(null);
  // 路径实时检查（GET /domains/:id/path-check，防抖）：这一个域名 + 路径的结论
  const [check, setCheck] = useState<{ domainId: string; path: string; status: DomainPathCheck["status"] } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // 「发布到我的域名」：滚到地址行（平滑、停在视口中间）并展开域名下拉（下拉自己把焦点放进选项）；选好域名后焦点给「发到新地址 / 保存地址」，并写还差这一步
  const rowRef = useRef<HTMLDivElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const fromPick = useRef(false);
  const [nudge, setNudge] = useState(false);
  const focusSave = useRef(false);
  // 下拉关上时（DomainPathField onCloseAutoFocus）：从「发布到我的域名」来的，焦点给保存按钮（按钮这时已经渲染）
  const focusAfterPick = () => {
    if (!focusSave.current) return false;
    focusSave.current = false;
    const b = saveRef.current;
    if (!b) return false;
    b.focus();
    return true;
  };
  usePickRequest(pickRequest, onPickHandled, () => {
    rowRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
    fromPick.current = true;
    setPickerOpen(true);
  });

  // 保存了 / 别处改了地址：草稿换成页面记着的
  const reset = useCallback(() => {
    setDomainId(current);
    setPath(currentPath ? currentPath.replace(/^\//, "") : record.slug);
    setSlug(record.slug);
    setServerError(null);
    setPlanHint(null);
  }, [current, currentPath, record.slug]);
  useEffect(reset, [reset]);

  // 档案名（下拉右边、「计入档案」）：一次取全
  useEffect(() => {
    void listProfiles().then((ps) => setProfiles(new Map(ps.map((p) => [p.id, p.name]))), () => undefined);
  }, []);
  const profileName = (id: string | null) => (id ? (profiles.get(id) ?? null) : null);

  // 企划交接后的发布页：企划引用的档案下只有一个可用域名时默认选它（只在从没发布过、还没选过地址时，且只预选一次）
  const planTried = useRef(false);
  useEffect(() => {
    if (planTried.current || !record.plan || record.plan.missing || record.domain || record.url || record.publishedVersion !== null || !items.length) return;
    planTried.current = true;
    void getPlan(record.plan.planAssetId).then(
      (p) => {
        const ids = (p.draft.intake.refs ?? []).filter((r) => r.kind === "asset" && r.type === "ptengine_profile" && r.id).map((r) => r.id!);
        const d = planDefaultDomain(items, ids);
        if (!d) return;
        setDomainId(d.id);
        setPath(record.slug);
        setPlanHint(d.profileAssetId);
      },
      () => undefined,
    );
  }, [record.plan, record.domain, record.url, record.publishedVersion, record.slug, items]);

  const options = useMemo(() => addressPicker(items, current), [items, current]);
  const selected = domainId ? (items.find((d) => d.id === domainId) ?? null) : null;
  const usable = !!selected && options.usable.some((o) => o.id === selected.id);
  const pv = selected ? pathPreview(selected.host, path, edge) : null;

  // 选中的域名详情（所属档案、Ptengine 采集、看得到的页面——占用时说出是哪一页）：换域名时取
  useEffect(() => {
    if (!domainId) return setView(null);
    let live = true;
    void getDomain(domainId).then((v) => live && setView(v), () => live && setView(null));
    return () => void (live = false);
  }, [domainId]);
  // 路径占用：输入停下 300ms 后问服务端（看不到的页面占着也能准确知道，但不透露是哪一页）
  useEffect(() => {
    if (!domainId || !pv || pv.error) return;
    if (check && check.domainId === domainId && check.path === pv.path) return;
    let live = true;
    const timer = setTimeout(() => void checkDomainPath(domainId, pv.path, record.id).then((r) => live && setCheck({ domainId, path: r.path, status: r.status }), () => undefined), 300);
    return () => ((live = false), clearTimeout(timer));
  }, [domainId, pv?.path, pv?.error]); // eslint-disable-line react-hooks/exhaustive-deps
  const checked = !!pv && !!domainId && check?.domainId === domainId && check.path === pv.path ? check.status : null;
  const checking = !!domainId && !!pv && !pv.error && !checked;
  const domainView = view && view.id === domainId ? view : null;
  const actions = useGuideActions(domainView, setView);

  const taken = checked === "taken";
  // 占着的那一页你看得到：说出名字、给「打开它」；看不到只说被占用
  const holder = taken && pv && domainView ? pathHolder(pv.path, domainView.pages, record.id) : null;
  const slugNext = slug.trim().toLowerCase();
  const slugOk = SLUG_RE.test(slugNext);
  const cooling = useSlugCooling(slugNext);
  const dirty = domainId !== current || (domainId ? pv!.path !== currentPath : slugNext !== record.slug);
  const pendingStatus = selected && !usable ? (options.pending.find((o) => o.id === selected.id)?.status ?? "") : "";
  const localError = domainId
    ? pv!.error
      ? PATH_ERROR[pv!.error]()
      : taken
        ? holder
          ? t("{url} 已被「{name}」使用：换个路径，或先把那页下线", { url: pv!.url, name: holder.name })
          : t("{url} 已经有别的页面在用了，换一个路径", { url: pv!.url })
        : selected && !usable
          ? t("{host} 还没连上（{status}），连上之后才能发布到这里", { host: displayHost(selected.host, selected.unicode).primary, status: pendingStatus })
          : null
    : slug !== "" && !slugOk
      ? t("只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾")
      : null;
  const error = localError ?? serverError;
  // 名字在冷却：不算错误（不标红、不 invalid），倒计时走完才能保存
  const coolingNow = !domainId && cooling.left > 0;
  const valid = !localError && !coolingNow && (domainId ? usable : slugOk);
  const kumiUrl = addressPreview(record.kumi, record.slug, slugNext);
  const targetUrl = domainId ? pv!.url : kumiUrl;
  const from = currentEnd(record);
  const to: AddressEnd = domainId ? { kind: "domain", url: pv!.url } : { kind: record.kumi.host === "edge" ? "edge" : "kumi", url: kumiUrl };
  const old = published && dirty ? oldAddressCopy(from, to) : null;

  // 告诉发布按钮：有效的修改照它发
  const pendingRef = useRef(onPending);
  pendingRef.current = onPending;
  useEffect(() => {
    const send = pendingRef.current;
    if (!dirty || !valid) return send(null);
    if (domainId) send({ target: { domainId, path: pv!.path }, url: pv!.url, old, slugPending: false });
    else if (current) send({ target: { domainId: null }, url: slugNext === record.slug ? kumiUrl : null, old, slugPending: slugNext !== record.slug });
    else send({ target: null, url: null, old: null, slugPending: true });
  }, [dirty, valid, domainId, pv?.path, pv?.url, current, slugNext, record.slug, old?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => pendingRef.current(null), []);

  /** 保存：按草稿改地址（已发布的发到新地址）；失败就地报错并抛出（确认框里也显示） */
  const save = async (): Promise<void> => {
    setBusy(true);
    setServerError(null);
    const prev = { domain: record.domain, slug: record.slug };
    try {
      let r: Awaited<ReturnType<typeof changeLandingAddress>> | null = null;
      if (domainId) r = await changeLandingAddress(record.id, { domainId, path: pv!.path });
      else {
        if (current) r = await changeLandingAddress(record.id, { domainId: null });
        if (slugNext !== record.slug) r = await changeLandingAddress(record.id, { slug: slugNext });
      }
      if (!r) return;
      const { publish, ...rec } = r;
      onRecord(rec);
      if (publish) onResult(publish);
      if (published) toast.success(t("已发到新地址"), { description: rec.url ?? undefined });
      else
        toast.success(t("地址已改好"), {
          action: {
            label: t("undo::撤销"),
            onClick: () =>
              void (async () => {
                let back: Awaited<ReturnType<typeof changeLandingAddress>> | null = null;
                if (prev.domain) back = await changeLandingAddress(record.id, { domainId: prev.domain.id, path: prev.domain.path });
                else {
                  if (rec.domain) back = await changeLandingAddress(record.id, { domainId: null });
                  if (prev.slug !== rec.slug) back = await changeLandingAddress(record.id, { slug: prev.slug });
                }
                if (back) onRecord(back);
                toast.success(t("已改回原来的地址"));
              })().catch((e) => toast.error(t("没能改回：{error}", { error: (e as Error).message }))),
          },
        });
    } catch (e) {
      const err = e as ApiError;
      // 名字刚被别的页面释放：就地倒计时（不另报错），到 0 就能保存
      if (err.code === "slug_cooling") cooling.start(slugNext, Number(err.details?.retryAfter) || 60);
      else setServerError(err.message);
      if (err.code === "slug_cooling" || err.code === "lp_path_taken" || err.code === "lp_path_invalid" || err.code === "slug_taken") requestAnimationFrame(() => inputRef.current?.focus());
      throw e;
    } finally {
      setBusy(false);
    }
  };
  const apply = () => {
    if (!dirty || !valid || busy) return;
    if (published) setConfirming(true);
    else void save().catch(() => undefined);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), apply());
    if (e.key === "Escape" && dirty) (e.preventDefault(), e.stopPropagation(), reset());
  };
  const pickDomain = (id: string | null) => {
    // 从「发布到我的域名」来的：选好域名后焦点给保存按钮（下拉关闭时先把焦点放进路径格，这里排在它之后）
    if (fromPick.current && id) {
      fromPick.current = false;
      focusSave.current = true;
      setNudge(true);
    }
    setServerError(null);
    setPlanHint(null);
    // 换回页面记着的域名：用记着的路径；从 Kumi 地址换到一个域名：路径从页面名字开始（不默认占根路径）；域名之间换：路径不动
    if (id && id === current) setPath(currentPath!.replace(/^\//, ""));
    else if (id && !domainId) setPath(record.slug);
    setDomainId(id);
  };

  const hintId = `lp-address-hint-${record.id}`;
  // 还在接入的域名（等待 DNS / 证书签发中）：地址区常驻一行，点开接入指引（最多列 3 个）；卡在冲突上的等不来「已连接」，不列（在资产库「域名」里按「需要处理」显示）
  const connecting = options.pending.filter((o) => {
    const d = items.find((x) => x.id === o.id);
    return d && isConnecting(d.status) && !hasSetupConflict(d);
  });
  const attention = record.domain && selected?.id === current && selected.status === "attention" ? selected : null;
  const profileOf = domainView?.profile ?? null;
  return (
    <Section title={t("url::地址")} description={t("PC 与手机同一个地址，按屏幕宽度切换。")}>
      <div ref={rowRef} className="flex min-w-0 scroll-mt-20 flex-col gap-2" data-lp-address data-lp-address-mode="domain">
        {canEdit && (
          <DomainPathField
            ref={inputRef}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            focusAfterPick={focusAfterPick}
            options={options}
            value={domainId}
            onValue={pickDomain}
            onAdd={atLimit || !canAdd ? undefined : () => setAdding(true)}
            kumiHint={current ? undefined : t("现在")}
            profileName={profileName}
            input={domainId ? path : slug}
            onInput={(v) => (setServerError(null), domainId ? setPath(v) : setSlug(v))}
            onKeyDown={onKeyDown}
            invalid={!!error}
            describedBy={hintId}
            disabled={busy}
          />
        )}
        <div id={hintId} className="flex min-w-0 flex-col gap-1" aria-live="polite">
          {error ? (
            <p role="alert" className="m-0 text-caption text-err-fg [overflow-wrap:anywhere]" data-lp-address-error>
              {error}
              {holder && (
                <>
                  {" "}
                  <Button variant="link" size="sm" asChild>
                    <a href={toHash({ name: "landingPageEdit", id: holder.id, tab: "publish" })}>{t("打开它")}</a>
                  </Button>
                </>
              )}
            </p>
          ) : (dirty || !published) && targetUrl ? (
            <p className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-2" data-lp-address-preview>
              <span className="shrink-0">{dirty && published ? t("改后：") : t("发布后：")}</span>
              <code className="min-w-0 rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono [overflow-wrap:anywhere] text-ink" data-user-content>
                {targetUrl}
              </code>
              {domainId && valid && (checking ? <span className="text-ink-3">{t("正在检查…")}</span> : checked === "available" && (dirty || !published) && (
                <span className="inline-flex items-center gap-1 text-ok-fg" data-lp-path-ok>
                  <Dot tone="ok" />
                  {t("路径可用")}
                </span>
              ))}
            </p>
          ) : null}
          {!domainId && dirty && !error && <SlugCoolingNote cooling={cooling} />}
          {!domainId && !dirty && canEdit && (
            <p className="m-0 text-caption text-ink-3" data-lp-address-tip>
              {options.usable.length ? t("地址里的名字可以直接改；也可以在左边换成你的域名。") : canAdd ? t("地址里的名字可以直接改；想用自己的域名，在左边选「添加域名…」。") : t("地址里的名字可以直接改。")}
            </p>
          )}
          {pv?.normalized && !pv.error && (
            <p className="m-0 text-caption text-ink-3" data-lp-path-normalized>
              {t("会保存为")} <code className="rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono text-ink-2">{pv.path}</code>
            </p>
          )}
          {selected && !error && (dirty || !published) && (pv?.root || domainView || planHint) && (
            <p className="m-0 text-caption text-ink-3" data-lp-address-notes>
              {pv?.root && t("访客打开域名本身就是这页；一个域名只有一个根路径页面。") + " "}
              {domainView ? (profileOf ? t("计入档案「{name}」，自动带上 Ptengine 追踪代码。", { name: profileOf.name ?? t("看不到的档案") }) : t("这个域名没绑 Ptengine 档案：页面不带追踪代码。")) : null}
              {planHint && " " + t("按企划默认选了这个域名（企划引用了档案「{name}」）。", { name: profileName(planHint) ?? "" })}
            </p>
          )}
          {old && !error && (
            <p className={cn("m-0 text-caption", old.breaks ? "text-warn-fg" : "text-ink-3")} data-lp-address-old>
              {t("旧地址：")}
              {old.text}
            </p>
          )}
          {connecting.slice(0, 2).map((d) => (
            <p key={d.id} className="m-0 text-caption text-ink-3" data-lp-address-connecting={d.id}>
              <Dot tone={d.tone} className="mr-1.5 align-middle" />
              {t("{host} 接入中（{status}），连上后就能在这里选它。", { host: d.label, status: d.status })}{" "}
              <Button variant="link" size="sm" className="align-baseline" onClick={() => setGuide(d.id)}>
                {t("查看接入指引")}
              </Button>
            </p>
          ))}
          {connecting.length > 2 && (
            <p className="m-0 text-caption text-ink-3">
              <Button variant="link" size="sm" asChild>
                <a href={toHash({ name: "assets", kind: "domain" })}>{t("另有 {n} 个域名在接入，在资产库「域名」里看", { n: connecting.length - 2 })}</a>
              </Button>
            </p>
          )}
        </div>
        {canEdit && dirty && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1" data-lp-address-actions>
            <Button ref={saveRef} size="sm" disabled={!valid || busy} onClick={apply} data-lp-address-save>
              {busy && <Spinner className="size-3.5" />}
              {published ? t("发到新地址") : planHint ? t("用这个地址") : t("保存地址")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={reset} data-lp-address-cancel>
              {planHint ? t("换回 Kumi 地址") : t("取消")}
            </Button>
            {published && nudge && valid && domainId && <span className="min-w-0 text-caption text-ink-2" data-lp-address-nudge>{t("还差一步：点「发到新地址」，页面才会发到这个域名。")}</span>}
            {!published && valid && (domainId || (current && slugNext === record.slug)) && <span className="min-w-0 text-caption text-ink-3">{t("也可以直接点「发布」，会发到这个地址。")}</span>}
          </div>
        )}
        {attention && (
          <div className="rounded-md bg-warn-surface px-3 py-2" data-lp-domain-attention>
            <DomainStatus domain={attention} canEdit={attention.permission !== "view"} onAction={() => setGuide(attention.id)} />
          </div>
        )}
        {published && !dirty && <PublishResult url={record.url!} name={record.slug} result={result} domain={record.domain ? domainView : null} actions={record.domain ? actions : null} />}
        {published && !dirty && !record.domain && <HostLine record={record} />}
        {domainId && valid && <FormOriginsNotice pageId={record.id} domainId={domainId} host={selected ? displayHost(selected.host, selected.unicode).primary : ""} />}
      </div>
      {adding && (
        <AddDomainDialog
          open
          onClose={() => (setAdding(false), void reload())}
          onAdded={(v) => {
            void reload();
            if (v.status === "active") pickDomain(v.id);
          }}
          onChanged={() => void reload()}
        />
      )}
      {guide && <SetupGuideDialog domainId={guide} onClose={() => setGuide(null)} onChanged={() => void reload()} />}
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t("把线上第 {v} 版发到新地址？", { v: record.publishedVersion ?? 0 })}
        description={
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui" data-lp-address-confirm>
            <dt className="text-ink-3">{t("新地址")}</dt>
            <dd className="m-0 font-mono text-caption [overflow-wrap:anywhere] text-ink">{targetUrl}</dd>
            <dt className="text-ink-3">{t("旧地址")}</dt>
            <dd className={cn("m-0 [overflow-wrap:anywhere]", old?.breaks ? "text-warn-fg" : "text-ink")}>{old?.text}</dd>
            {!!record.adMatch?.count && old && (
              <>
                <dt className="text-ink-3">{t("广告")}</dt>
                <dd className="m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-warn-fg" data-lp-address-ads>
                  {old.breaks
                    ? t("本体里有 {n} 个广告的落地页还是旧地址，换过去后会打不开：先在广告平台把落地页改成新地址", { n: record.adMatch.count })
                    : t("本体里有 {n} 个广告的落地页还是旧地址，能跳转，但建议在广告平台改成新地址", { n: record.adMatch.count })}
                  {targetUrl && <CopyButton text={targetUrl} label={t("复制新地址")} />}
                </dd>
              </>
            )}
            {!!record.onsite?.length && current && (
              <>
                <dt className="text-ink-3">{t("站内触达")}</dt>
                <dd className="m-0 min-w-0">
                  <OnsiteImpact record={record} kind={domainId ? "follow" : "leave"} />
                </dd>
              </>
            )}
            {domainId && (
              <>
                <dt className="text-ink-3">Ptengine</dt>
                <dd className="m-0 text-ink">{profileOf ? t("带上档案「{name}」的追踪代码，开始采集", { name: profileOf.name ?? t("看不到的档案") }) : t("这个域名没绑档案：不带追踪代码")}</dd>
              </>
            )}
          </dl>
        }
        confirmLabel={t("发到新地址")}
        tone={old?.breaks ? "danger" : "primary"}
        errorPrefix={t("没能改地址：")}
        blockedReason={pageLive?.address ?? null}
        onConfirm={save}
      />
    </Section>
  );
}

/** 托管方式一行（Kumi 托管 / 应用发布），与原来一样 */
function HostLine({ record }: { record: LandingPageRecord }) {
  const host = hostingLabel(record.host ?? record.planned.host);
  const moving = record.host !== record.planned.host;
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-2" data-lp-host={record.host ?? record.planned.host}>
          {host.title}
        </span>
        <span className="min-w-0 flex-1 text-caption text-ink-3">{host.hint}</span>
      </div>
      {moving && <p className="m-0 text-caption text-warn-fg">{t("下次发布会发到新的地址：{url}；现在的地址随之下线。", { url: record.planned.url })}</p>}
    </>
  );
}

/**
 * 页面里内嵌表单的「允许来源」不含这个客户域名：发过去后会提交失败。能编辑表单的一键加入（表单设置的写接口），不能的请所有者加。
 */
function FormOriginsNotice({ pageId, domainId, host }: { pageId: string; domainId: string; host: string }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof landingFormOrigins>> | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void landingFormOrigins(pageId, domainId).then(setData, () => setData(null)), [pageId, domainId]);
  useEffect(load, [load]);
  const blocked = data?.forms.filter((f) => !f.allowed) ?? [];
  if (!data?.origin || !blocked.length) return null;
  const editable = blocked.filter((f) => f.canEdit);
  const addAll = async () => {
    setBusy(true);
    try {
      for (const f of editable) await addFormAllowedOrigin(f.id, data.origin!);
      toast.success(t("已把 {host} 加进允许来源", { host }));
      load();
    } catch (e) {
      toast.error(t("没能加入：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 rounded-md bg-warn-surface px-3 py-2.5 text-caption text-warn-fg" data-lp-form-origins>
      <p className="m-0 [overflow-wrap:anywhere]">
        {t("页面里的表单「{names}」只允许 {origins} 提交，发到 {host} 后会提交失败。", {
          names: joinList(blocked.map((f) => f.name)),
          origins: joinList([...new Set(blocked.flatMap((f) => f.allowedOrigins))].slice(0, 3)),
          host,
        })}
      </p>
      {editable.length > 0 ? (
        <div>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void addAll()} data-lp-form-origins-add>
            {busy && <Spinner className="size-3.5" />}
            {t("把 {host} 加进允许来源", { host })}
          </Button>
        </div>
      ) : (
        <p className="m-0">{t("你没有这些表单的编辑权限：请表单的所有者把 {host} 加进允许来源。", { host })}</p>
      )}
    </div>
  );
}

/**
 * 平台没配齐自定义域名时的地址（与原来一样）：线上地址（没发布时是发布后会用的地址）、托管方式（不写供应商名）、复制、改地址。
 * 改地址 = 已发布的把线上那一版发到新地址、旧地址下线（和应用一样）；没发布只改地址。
 */
function KumiAddress({ record, canEdit, onRecord }: { record: LandingPageRecord; canEdit: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const [editing, setEditing] = useState(false);
  const published = record.publishedVersion !== null && !!record.url;
  const url = published ? record.url! : record.planned.url;
  const host = hostingLabel(published && record.host ? record.host : record.planned.host);
  // 已发布在 Kumi 托管、但现在发布会去独立站点（工作空间刚开通应用发布）：下次发布换地址
  const moving = published && record.host !== record.planned.host;
  return (
    <Section
      title={t("url::地址")}
      description={published ? t("PC 与手机同一个地址，按屏幕宽度切换。") : t("发布后在这个地址打开；PC 与手机同一个地址。")}
      actions={
        canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing(true)} data-lp-address-edit>
            <PencilLine />
            {t("改地址")}
          </Button>
        )
      }
    >
      <div className="flex min-w-0 flex-col gap-2" data-lp-address>
        <CopyField value={url} label={t("落地页地址")} />
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-micro text-ink-2" data-lp-host={published && record.host ? record.host : record.planned.host}>
            {host.title}
          </span>
          <span className="min-w-0 flex-1 text-caption text-ink-3">{host.hint}</span>
        </div>
        {moving && <p className="m-0 text-caption text-warn-fg">{t("下次发布会发到新的地址：{url}；现在的地址随之下线。", { url: record.planned.url })}</p>}
      </div>
      {canEdit && <AddressDialog open={editing} onOpenChange={setEditing} record={record} published={published} onRecord={onRecord} />}
    </Section>
  );
}

function AddressDialog({ open, onOpenChange, record, published, onRecord }: { open: boolean; onOpenChange: (v: boolean) => void; record: LandingPageRecord; published: boolean; onRecord: (r: LandingPageRecord) => void }) {
  const pageLive = useAbPageLive();
  const [slug, setSlug] = useState(record.slug);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (open) {
      setSlug(record.slug);
      setError("");
    }
  }, [open, record.slug]);
  const next = slug.trim().toLowerCase();
  const cooling = useSlugCooling(next);
  const valid = SLUG_RE.test(next);
  const preview = addressPreview(record.planned, record.slug, next);
  /** 已发布：旧地址会马上失效，先危险确认（和「下线」一样）；没发布直接改 */
  const submit = () => {
    if (!valid || busy || next === record.slug || cooling.left > 0) return;
    if (published) setConfirming(true);
    else void save();
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      onRecord(await changeLandingAddress(record.id, { slug: next }));
      toast.success(published ? t("已发到新地址，旧地址已下线") : t("地址已改好"));
      onOpenChange(false);
    } catch (e) {
      const err = e as ApiError;
      // 名字刚被别的页面释放：就地倒计时；确认框里也要知道失败（抛出去由 ConfirmDialog 显示）
      if (err.code === "slug_cooling") cooling.start(next, Number(err.details?.retryAfter) || 60);
      else setError(err.message);
      if (confirming) throw e;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>{t("改地址")}</DialogTitle>
            <DialogDescription>{published ? t("线上那一版会重新发到新地址，旧地址马上失效：投出去的广告和发出去的链接要换成新地址。") : t("还没发布，只改发布后用的地址。")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="flex flex-col gap-2">
            <Label htmlFor="lp-slug" className="text-caption text-ink-2">
              {t("地址里的名字")}
            </Label>
            <Input
              id="lp-slug"
              autoFocus
              value={slug}
              maxLength={50}
              aria-invalid={(!valid && slug !== "") || !!error || undefined}
              aria-describedby="lp-slug-hint lp-slug-cooling"
              onChange={(e) => (setSlug(e.target.value), setError(""))}
              onKeyDown={(e) => e.key === "Enter" && submit()}
              className="font-mono"
            />
            <p id="lp-slug-hint" className={!valid && slug !== "" ? "m-0 text-caption text-err-fg" : "m-0 text-caption text-ink-3"} data-lp-slug-hint>
              {!valid && slug !== "" ? t("只能用小写字母、数字和连字符，3–50 位，不能以连字符开头或结尾") : <span className="font-mono break-all">{preview}</span>}
            </p>
            <div id="lp-slug-cooling">
              <SlugCoolingNote cooling={cooling} />
            </div>
            {error && (
              <p role="alert" className="m-0 text-caption text-err-fg">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
              {t("取消")}
            </Button>
            <Button disabled={busy || !valid || next === record.slug || cooling.left > 0} onClick={submit} data-lp-address-save>
              {busy && <Spinner className="size-3.5" />}
              {published ? t("发到新地址") : t("保存")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={t("发到新地址、旧地址下线？")}
        description={t("线上那一版发到 {url}，旧地址 {old} 马上打不开：投放中的广告、发出去的链接要换成新地址。", { url: preview, old: record.url ?? "" })}
        confirmLabel={t("发到新地址")}
        tone="danger"
        errorPrefix={t("没能改地址：")}
        blockedReason={pageLive?.address ?? null}
        onConfirm={save}
      />
    </>
  );
}
