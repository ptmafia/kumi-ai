import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Radar } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Combobox } from "@/components/Combobox";
import { useDialogGuard } from "@/components/useDialogGuard";
import { PtengineLoginDialog } from "@/features/ptengine/PtengineLoginDialog";
import { ptengineProfile, type PtengineProfileDetail } from "@/features/ptengine/api";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { ApiError } from "@/lib/apiClient";
import { addDomain, getDomain, listDomains, listProfiles, type DomainList, type DomainView } from "./api";
import { STATUS_LABEL, checkHostInput, coverageOf, displayHost, suggestProfile, viewChanged, type ProfileOption } from "./model";
import { CheckNowButton, GUIDE_LEAD, GuideFooterNote, GuideHeader, SetupGuideBody, useCelebration, useGuideActions, useGuidePolling } from "./SetupGuide";

/** 顶部对齐：输入时校验说明、档案区出现消失不让对话框上下跳 */
export const TOP = "top-[8vh] translate-y-0";

/** 提交失败的几种说法（409 冲突带去处） */
type SubmitError = { message: string; code?: string; existingId?: string };

/**
 * 添加域名（资产库「新建 → 域名…」「添加域名」、Task 8 发布页地址下拉、档案详情、导入完成页都打开它；原地打开、不跳页）：
 * 输入主机名即时校验（格式、Kumi 自己的域名、IP、Unicode 两种写法），选档案（一个时写成一句话、多个时出选择器并按域名推荐、没有时说明以后可以补绑），
 * 预判 Ptengine 采集范围；提交后在同一个对话框里展开接入指引，可以直接关（Kumi 会自动检测，好了会通知）。
 */
export function AddDomainDialog({
  open,
  onClose,
  onAdded,
  onChanged,
  initialHost = "",
  initialProfileId,
}: {
  open: boolean;
  onClose: () => void;
  /** 添加成功（只调一次）：列表刷新、发布页回填 */
  onAdded?: (v: DomainView) => void;
  /** 之后指引里状态真的变了（状态、检测结果码、Ptengine 登记、档案）才调；轮询本身不调 */
  onChanged?: (v: DomainView) => void;
  initialHost?: string;
  /** 从档案详情打开时预选这个档案 */
  initialProfileId?: string;
}) {
  if (!open) return null;
  return <AddDomainInner onClose={onClose} onAdded={onAdded} onChanged={onChanged} initialHost={initialHost} initialProfileId={initialProfileId} />;
}

function AddDomainInner({ onClose, onAdded, onChanged, initialHost, initialProfileId }: { onClose: () => void; onAdded?: (v: DomainView) => void; onChanged?: (v: DomainView) => void; initialHost: string; initialProfileId?: string }) {
  const [host, setHost] = useState(initialHost);
  const [touched, setTouched] = useState(!!initialHost);
  const [list, setList] = useState<DomainList | null>(null);
  const [profiles, setProfiles] = useState<ProfileOption[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 选的档案：undefined = 还没选（多档案时按域名推荐预选，人改过之后不再跟着输入变）
  const [picked, setPicked] = useState<string | undefined>(initialProfileId);
  const [pickedByUser, setPickedByUser] = useState(!!initialProfileId);
  const [details, setDetails] = useState<Record<string, PtengineProfileDetail | "error">>({});
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<SubmitError | null>(null);
  const [view, setView] = useState<DomainView | null>(null);
  // 指引里最近一次看到的详情：只有状态真的变了才通知外面（轮询本身不通知）
  const last = useRef<DomainView | null>(null);
  const [importing, setImporting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [l, p] = await Promise.all([listDomains(), listProfiles()]);
      setList(l);
      setProfiles(p);
      return p;
    } catch (e) {
      setLoadError((e as Error).message);
      return null;
    }
  }, []);
  useEffect(() => void load(), [load]);

  const parsed = useMemo(() => checkHostInput(host, list?.rules ?? {}), [host, list]);
  const okHost = parsed.state === "ok" ? parsed.ascii : null;
  const editable = useMemo(() => (profiles ?? []).filter((p) => p.editable), [profiles]);
  const suggested = useMemo(() => (okHost && profiles ? suggestProfile(okHost, profiles) : null), [okHost, profiles]);
  // 只有一个能编辑的档案（且只有这一个档案）时不出选择器，直接写成一句话
  const single = profiles?.length === 1 && editable.length === 1 ? editable[0] : null;
  const profileId = single ? single.id : pickedByUser ? picked : (suggested ?? picked);
  const profile = profiles?.find((p) => p.id === profileId) ?? null;
  const needProfile = editable.length > 0;

  // 选中的档案取一次详情：全部采集域名（预判是否已覆盖）与「打开 Ptengine 档案设置」的地址
  useEffect(() => {
    if (!profileId || details[profileId]) return;
    ptengineProfile(profileId).then(
      (d) => setDetails((m) => ({ ...m, [profileId]: d })),
      () => setDetails((m) => ({ ...m, [profileId]: "error" })),
    );
  }, [profileId, details]);
  const detail = profileId && details[profileId] !== "error" ? (details[profileId] as PtengineProfileDetail | undefined) : undefined;
  const coverage = okHost && profile ? coverageOf(okHost, detail?.domains ?? profile.domains) : null;

  const existing = okHost ? list?.items.find((d) => d.host === okHost) : undefined;
  const atLimit = !!list && list.used >= list.limit;
  // 规则（Kumi 自己的域名、本地云的 *.localhost）取回之前不判错，免得先闪一个错误
  const hostError = parsed.state === "error" && touched && !!list ? parsed.message : null;
  const canSubmit = !busy && !!list && !atLimit && parsed.state === "ok" && !existing && (!needProfile || !!profileId);

  const submit = async () => {
    setAttempted(true);
    setTouched(true);
    if (!canSubmit || !okHost) {
      if (parsed.state !== "ok") inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const v = await addDomain({ host: okHost, profileAssetId: profileId ?? null, ...(list?.ptengineApi && coverage && !coverage.covered && register ? { registerPtengine: true } : {}) });
      last.current = v;
      setView(v);
      onAdded?.(v);
    } catch (e) {
      const err = e as ApiError;
      const existingId = typeof err.details?.id === "string" ? err.details.id : undefined;
      setError({ message: err.message, code: err.code, existingId });
    } finally {
      setBusy(false);
    }
  };

  const guard = useDialogGuard({ busy, dirty: false, onClose });
  // 已经添加过：原地打开它的接入指引
  const openExisting = async (id: string) => {
    setBusy(true);
    try {
      const v = await getDomain(id);
      last.current = v;
      setView(v);
    } catch (e) {
      setError({ message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  // 指引阶段：同一个对话框原地展开
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const update = useCallback((v: DomainView) => {
    const prev = last.current;
    last.current = v;
    setView(v);
    if (prev && viewChanged(prev, v)) changed.current?.(v);
  }, []);
  const actions = useGuideActions(view, update);
  useGuidePolling(view, update);
  const celebrate = useCelebration(view);
  const guideRef = useRef<HTMLDivElement>(null);
  const viewId = view?.id;
  // 展开指引后焦点落到第一条记录的「复制」上（键盘：添加 → 复制记录 → 立即检测 → 关闭）
  useEffect(() => {
    if (!viewId) return;
    const timer = setTimeout(() => guideRef.current?.querySelector<HTMLButtonElement>("[data-domain-records] button")?.focus(), 50);
    return () => clearTimeout(timer);
  }, [viewId]);

  if (view)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent size="xl" className={TOP} data-add-domain="guide">
          <GuideHeader view={view} lead={view.status === "dns_pending" ? GUIDE_LEAD() : undefined} />
          <DialogBody>
            <div ref={guideRef}>
              <SetupGuideBody view={view} actions={actions} celebrate={celebrate} onDone={onClose} />
            </div>
          </DialogBody>
          <DialogFooter start={<GuideFooterNote view={view} />}>
            <Button type="button" variant="secondary" onClick={onClose} data-guide-close>
              {view.status === "active" ? t("完成") : t("稍后再说")}
            </Button>
            <CheckNowButton view={view} actions={actions} />
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );

  const options = (profiles ?? []).map((p) => ({
    value: p.id,
    label: p.name,
    description: p.domains.slice(0, 3).join(" · ") + (p.domains.length > 3 ? " …" : ""),
    keywords: p.domains,
    disabled: !p.editable,
    tags: p.id === suggested ? <span className="rounded-full bg-info-bg px-1.5 text-micro text-info-fg">{t("按域名推荐")}</span> : undefined,
    aside: !p.editable ? <span className="text-micro text-ink-3">{t("只有查看权限")}</span> : undefined,
  }));
  const shownHost = parsed.state === "ok" ? displayHost(parsed.ascii, parsed.unicode) : null;

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="lg" className={TOP} data-add-domain="form" aria-busy={busy || undefined}>
        <DialogHeader>
          <DialogTitle>{t("添加域名")}</DialogTitle>
          <DialogDescription>{t("落地页会用这个地址打开，Kumi 会自动签发 HTTPS 证书。")}</DialogDescription>
        </DialogHeader>
        <form
          id="add-domain-form"
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            {loadError && (
              <div role="alert" className="flex items-center justify-between gap-2 rounded-md bg-err-surface px-3 py-2 text-caption text-err-fg">
                {t("加载失败：{error}", { error: loadError })}
                <Button type="button" size="sm" variant="secondary" onClick={() => void load()}>
                  {t("重试")}
                </Button>
              </div>
            )}
            {atLimit && list && (
              <p role="alert" className="m-0 rounded-md bg-warn-surface px-3 py-2 text-caption text-warn-fg" data-domain-limit>
                {t("已有 {used} 个域名，达到工作空间上限（{limit} 个）。删掉不用的域名后再添加。", { used: list.used, limit: list.limit })}
              </p>
            )}
            <Field>
              <FieldLabel htmlFor="add-domain-host">{t("域名")}</FieldLabel>
              <Input
                id="add-domain-host"
                ref={inputRef}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                inputMode="url"
                placeholder={t("例：lp.yoursite.com")}
                value={host}
                onChange={(e) => {
                  setHost(e.target.value);
                  setError(null);
                }}
                onBlur={() => host.trim() && setTouched(true)}
                aria-invalid={!!hostError || undefined}
                aria-describedby="add-domain-host-help"
                disabled={busy}
                data-add-domain-host
              />
              <div id="add-domain-host-help" className="flex flex-col gap-1">
                {hostError ? (
                  <FieldError data-host-error>{hostError}</FieldError>
                ) : parsed.state === "ok" && shownHost ? (
                  <>
                    {parsed.cleaned && (
                      <FieldDescription>
                        {t("会按 {host} 添加（只用域名，协议、路径和端口已去掉）", { host: shownHost.primary })}
                      </FieldDescription>
                    )}
                    {parsed.homograph ? (
                      <FieldDescription className="text-warn-fg">{t("这个域名里混用了外形相似的不同文字，Kumi 只显示 {ascii} 这种写法：请确认它就是你的域名。", { ascii: parsed.ascii })}</FieldDescription>
                    ) : parsed.punycode ? (
                      <FieldDescription data-host-punycode>{t("会按 {ascii} 添加，DNS 里也用这个写法。", { ascii: parsed.ascii })}</FieldDescription>
                    ) : null}
                    {!parsed.cleaned && !parsed.punycode && !parsed.homograph && <FieldDescription>{t("建议用子域名，例如 lp.yoursite.com；根域名也可以，需要 DNS 服务商支持 ALIAS 或 CNAME 拉平。")}</FieldDescription>}
                  </>
                ) : (
                  <FieldDescription>{t("建议用子域名，例如 lp.yoursite.com；根域名也可以，需要 DNS 服务商支持 ALIAS 或 CNAME 拉平。")}</FieldDescription>
                )}
                {existing && (
                  <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-caption text-ink-2" data-domain-exists>
                    {t("{host} 已经添加过了（{status}）", { host: displayHost(existing.host, existing.unicode).primary, status: STATUS_LABEL[existing.status] })}
                  </div>
                )}
              </div>
            </Field>

            {!existing && <ProfileSection
              profiles={profiles}
              single={single}
              profile={profile}
              options={options}
              profileId={profileId}
              onPick={(id) => {
                setPicked(id);
                setPickedByUser(true);
              }}
              missing={attempted && needProfile && !profileId}
              onImport={() => setImporting(true)}
              disabled={busy}
              suggestedPick={!!suggested && profileId === suggested && !pickedByUser}
            />}

            {!existing && profile && coverage && (
              <CoverageNote
                covered={coverage.covered ? coverage.domain : null}
                host={shownHost?.primary ?? ""}
                profileName={profile.name}
                settingsUrl={detail?.ptengineUrl ?? null}
                reconnect={detail?.status === "reconnect"}
                api={!!list?.ptengineApi}
                register={register}
                onRegister={setRegister}
              />
            )}

            {error && <SubmitErrorBox error={error} onRetry={() => void submit()} onOpen={error.existingId && error.code === "domain_exists" ? () => void openExisting(error.existingId!) : undefined} />}
          </DialogBody>
        </form>
        <DialogFooter start={list ? <span className="text-caption text-ink-3 tabular-nums" data-domain-usage>{t("已添加 {used} / {limit} 个域名", { used: list.used, limit: list.limit })}</span> : undefined}>
          <Button type="button" variant="secondary" onClick={guard.requestClose} disabled={busy}>
            {t("取消")}
          </Button>
          {existing ? (
            <Button type="button" onClick={() => void openExisting(existing.id)} disabled={busy} data-add-domain-open-existing>
              {t("打开它的接入指引")}
            </Button>
          ) : (
            <Button type="submit" form="add-domain-form" disabled={busy || !list || atLimit} data-add-domain-submit>
              {busy ? t("正在添加…") : t("添加并查看 DNS 设置")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
      <PtengineLoginDialog
        open={importing}
        mode={{ kind: "import", parentId: null }}
        onClose={() => setImporting(false)}
        onDone={(r) => {
          if (!r?.imported.length) return;
          // 导入完回到这里，档案已选好（导入了一个就选它）
          void load().then((p) => {
            if (p && r.imported.length === 1) {
              setPicked(r.imported[0].assetId);
              setPickedByUser(true);
            }
          });
        }}
      />
    </Dialog>
  );
}

function ProfileSection({
  profiles,
  single,
  profile,
  options,
  profileId,
  onPick,
  missing,
  onImport,
  disabled,
  suggestedPick,
}: {
  suggestedPick: boolean;
  profiles: ProfileOption[] | null;
  single: ProfileOption | null;
  profile: ProfileOption | null;
  options: Parameters<typeof Combobox>[0]["options"];
  profileId: string | undefined;
  onPick: (id: string) => void;
  missing: boolean;
  onImport: () => void;
  disabled: boolean;
}) {
  if (!profiles) return <p className="m-0 text-caption text-ink-3">{t("正在加载档案…")}</p>;
  // Q1：没有档案也能加，之后再归到档案
  if (!profiles.length)
    return (
      <div className="flex flex-col gap-2 rounded-md bg-info-bg px-3 py-2.5 text-caption text-info-fg" data-profile-none>
        <p className="m-0">{t("工作空间还没有 Ptengine 档案。域名照样能用来发布落地页；导入档案后可以把它归进去，那时页面才会带上追踪代码、计入 Ptengine 数据。")}</p>
        <div>
          <Button type="button" size="sm" variant="secondary" onClick={onImport}>
            <Radar />
            {t("先导入 Ptengine 档案…")}
          </Button>
        </div>
      </div>
    );
  if (single)
    return (
      <p className="m-0 rounded-md border border-border-soft px-3 py-2 text-ui text-ink-2" data-profile-single>
        {t("计入档案「{name}」，自动带上它的追踪代码", { name: single.name })}
      </p>
    );
  const editable = profiles.filter((p) => p.editable);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="add-domain-profile">{t("计入档案")}</Label>
      <Combobox
        id="add-domain-profile"
        label={t("计入档案")}
        placeholder={editable.length ? t("选择档案") : t("没有你能编辑的档案")}
        searchPlaceholder={t("搜索档案（名称、域名）")}
        options={options}
        value={profileId}
        onChange={onPick}
        disabled={disabled || !editable.length}
        aria-invalid={missing || undefined}
        data-add-domain-profile
      />
      {missing ? (
        <FieldError>{t("选一个档案才能添加")}</FieldError>
      ) : !editable.length ? (
        <FieldDescription>{t("你对现有档案都只有查看权限：可以先添加域名，之后请能编辑档案的人把它归到档案。")}</FieldDescription>
      ) : profile && suggestedPick ? (
        <FieldDescription data-profile-suggested>{t("按域名推荐「{name}」：这个域名上的落地页会计入它的 Ptengine 数据，并自动带上它的追踪代码。", { name: profile.name })}</FieldDescription>
      ) : profile ? (
        <FieldDescription>{t("这个域名上的落地页会计入档案「{name}」的 Ptengine 数据，并自动带上它的追踪代码。", { name: profile.name })}</FieldDescription>
      ) : (
        <FieldDescription>{t("落地页发布到这个域名后计入所选档案的 Ptengine 数据。")}</FieldDescription>
      )}
    </div>
  );
}

/** Ptengine 采集的三种情况：已覆盖 / 新接口到位后勾选登记 / 到位前引导手动添加（本期默认） */
function CoverageNote({ covered, host, profileName, settingsUrl, reconnect, api, register, onRegister }: { covered: string | null; host: string; profileName: string; settingsUrl: string | null; reconnect: boolean; api: boolean; register: boolean; onRegister: (v: boolean) => void }) {
  if (covered)
    return (
      <p className="m-0 rounded-md bg-ok-bg px-3 py-2 text-caption text-ok-fg" data-coverage="covered">
        {t("已在档案采集范围内（{domain}），不需要在 Ptengine 里改什么。", { domain: covered })}
      </p>
    );
  if (api && !reconnect)
    return (
      <div className="flex items-start gap-2 rounded-md border border-border-soft px-3 py-2.5" data-coverage="register">
        <Checkbox id="add-domain-register" checked={register} onCheckedChange={(v) => onRegister(v === true)} className="mt-0.5" />
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="add-domain-register" className="text-ui">
            {t("把这个域名的主域登记进档案「{name}」的采集范围", { name: profileName })}
          </Label>
          <span className="text-caption text-ink-3">{t("Kumi 用档案的连接凭证登记，记录在审计里；不勾也能添加，之后在域名详情里可以再登记。")}</span>
        </div>
      </div>
    );
  return (
    <div className={cn("flex flex-col gap-2 rounded-md bg-warn-surface px-3 py-2.5 text-caption text-warn-fg")} data-coverage="manual">
      <p className="m-0 font-medium">{t("添加后需要你在 Ptengine 里加上 {host} 或它的上级域名", { host })}</p>
      <p className="m-0">{t("档案「{name}」的采集范围里还没有它，不加的话这个域名上的页面不会被 Ptengine 采集。域名本身照常可用，你随时可以去加。", { name: profileName })}</p>
      {reconnect && <p className="m-0">{t("档案「{name}」需要重新连接：Ptengine 登记与重新检查暂停，页面上的追踪代码照常生效。", { name: profileName })}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {settingsUrl && (
          <Button size="sm" variant="secondary" asChild>
            <a href={settingsUrl} target="_blank" rel="noreferrer">
              {t("打开 Ptengine 档案设置")}
              <ExternalLink aria-hidden />
            </a>
          </Button>
        )}
        <span>{t("加好后在接入指引里点「我已添加，重新检查」")}</span>
      </div>
    </div>
  );
}

/** 提交失败：被别的工作空间占用 / 已添加过 / 在回收站 / 上限 / 其它（输入的内容还在，可以重试） */
function SubmitErrorBox({ error, onRetry, onOpen }: { error: SubmitError; onRetry: () => void; onOpen?: () => void }) {
  const conflict = error.code === "domain_taken_kumi";
  const known = conflict || error.code === "domain_exists" || error.code === "domain_in_trash" || error.code === "domain_limit" || error.code === "domain_host_invalid";
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-md bg-err-surface px-3 py-2.5 text-caption text-err-fg" data-add-domain-error={error.code ?? "unknown"}>
      <p className="m-0 font-medium">{known ? error.message : t("没能添加：{error}。输入的内容还在。", { error: error.message })}</p>
      {conflict && <p className="m-0">{t("谁先在 DNS 里证明所有权，主机名就归谁。如果这是你的域名，请让对方先删除；或者改用别的子域名。")}</p>}
      {error.code === "domain_in_trash" && <p className="m-0">{t("在资产库的「回收站」里恢复它，就能接着用。")}</p>}
      {onOpen && (
        <div>
          <Button type="button" size="sm" variant="secondary" onClick={onOpen}>
            {t("打开它")}
          </Button>
        </div>
      )}
      {!known && (
        <div>
          <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
            {t("重试")}
          </Button>
        </div>
      )}
    </div>
  );
}
