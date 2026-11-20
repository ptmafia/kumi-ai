import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, FileText, LayoutPanelTop, Loader2, Pencil, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import type { ResourceVersion } from "../../../shared/types";
import { go } from "@/app/useRoute";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmptyState } from "@/components/EmptyState";
import { StatusPill } from "@/components/StatusPill";
import { useDiscardGuard } from "@/components/useDiscardGuard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatFullTime, formatTime } from "@/lib/format";
import { joinList, t } from "@/lib/i18n";
import { msg } from "../../../shared/i18n/index.ts";
import { ImagePicker } from "@/features/images/ImagePicker";
import type { DesignSpecFields, SpecError } from "../../../shared/design-spec/schema.ts";
import { designSpecVersions, getDesignSpec, reparseDesignSpec, restoreDesignSpec, saveDesignSpec, type DesignSpecRecord } from "./api";
import { checkDraft, draftDirty, hasAnyContent, restorableVersion, toDraft, type Draft } from "./model";
import { ColorSection, FontSection, LogoSection, SpecSection, TextSection } from "./DesignSpecSections";
import { looksLikeSite } from "./NewDesignSpecDialog";

const POLL_MS = 2000;
/** 接口错误（src/lib/apiClient.ts：带状态码与错误码） */
type ApiErr = Error & { status?: number; code?: string };

const ERROR_TEXT: Record<SpecError, string> = {
  name_required: msg("名称不能为空"),
  brand_required: msg("品牌名不能为空"),
  allocation: msg("色彩占比合计要正好是 100%"),
};

/**
 * 设计规范页（资产类型 design_spec 的详情，设计 2026-11-19 §4，静态稿 03；照 Ptengine assets/DesignSpecView 的完整行为）：
 * 四节（标志、色彩、字体、图片风格）+ 语气与禁用；读态空节隐藏、编辑态全显；保存前归一（丢非法 hex、丢空字体行、占比取整）；
 * 名称 / 品牌名为空、占比合计不是 100 时不能保存（就地标出）；别处改过（乐观锁）提示重新载入；保存失败不退出编辑。
 * 解析中只锁这一条（轮询到完成）；解析失败给「重新解析 / 删除」，之前有内容的照常能看能改。右栏：来源、用在哪、以前的版本（回到某一版）。
 * 页头（名称、分享、删除、重命名）在 OtherAssetPage。
 */
export function DesignSpecView({ assetId, onChanged, onDelete }: { assetId: string; onChanged: () => void; onDelete: () => void }) {
  const [rec, setRec] = useState<DesignSpecRecord | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [picking, setPicking] = useState(false);
  const [reparse, setReparse] = useState(false);
  const [versions, setVersions] = useState<ResourceVersion<DesignSpecFields & { status?: string }>[] | null>(null);
  const [restoring, setRestoring] = useState<ResourceVersion<DesignSpecFields> | null>(null);
  const wasParsing = useRef(false);
  const autoEdit = useRef(false);

  const load = useCallback(async () => {
    try {
      const r = await getDesignSpec(assetId);
      setRec(r);
      setLoadError("");
      setVersions(await designSpecVersions(assetId).catch(() => []));
      return r;
    } catch (e) {
      setLoadError((e as Error).message);
      return null;
    }
  }, [assetId]);
  useEffect(() => void load(), [load]);

  const canEdit = rec?.permission === "edit" || rec?.permission === "manage";
  const parsing = rec?.status === "generating";

  // 解析中：轮询到完成（离开这页再回来也接着显示进度）；完成或失败时提示一次
  useEffect(() => {
    if (!parsing) return;
    wasParsing.current = true;
    const timer = setTimeout(() => void load(), POLL_MS);
    return () => clearTimeout(timer);
  }, [parsing, rec, load]);
  useEffect(() => {
    if (!rec || parsing || !wasParsing.current) return;
    wasParsing.current = false;
    if (rec.status === "generated") toast.success(t("解析好了：「{name}」", { name: rec.name }));
    else if (rec.status === "failed") toast.error(t("解析没成功：{error}", { error: rec.error ?? "" }));
    onChanged();
  }, [rec, parsing]); // eslint-disable-line react-hooks/exhaustive-deps

  // 手填的新规范（还没存过内容）：能编辑的人直接进编辑
  useEffect(() => {
    if (!rec || autoEdit.current || draft) return;
    if (rec.status === "draft" && canEdit && !hasAnyContent(toDraft(rec).spec)) {
      autoEdit.current = true;
      startEdit(rec);
    }
  }, [rec, canEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (r: DesignSpecRecord) => {
    setDraft(toDraft(r));
    setLogoUrl(r.logoUrl);
    setShowErrors(false);
    setConflict(false);
  };
  const cancelEdit = () => {
    setDraft(null);
    setShowErrors(false);
    setConflict(false);
    setLogoUrl(rec?.logoUrl ?? null);
  };
  const dirty = !!draft && !!rec && draftDirty(draft, rec);
  const guard = useDiscardGuard({ active: dirty, onDiscard: cancelEdit, description: t("这次对设计规范的修改不会保存。") });
  const patch = (p: Partial<DesignSpecFields>) => setDraft((d) => (d ? { ...d, spec: { ...d.spec, ...p } } : d));

  const save = async () => {
    if (!draft || !rec || saving) return;
    const { spec, errors } = checkDraft(draft);
    if (errors.length) {
      setShowErrors(true);
      // 焦点放到第一个出错的地方
      requestAnimationFrame(() => {
        const sel = errors[0] === "name_required" ? "[data-ds-name]" : errors[0] === "brand_required" ? "[data-ds-brand]" : "[data-ds-total]";
        const el = document.querySelector<HTMLElement>(sel);
        el?.scrollIntoView({ block: "center" });
        if (el instanceof HTMLInputElement) el.focus();
      });
      return;
    }
    setSaving(true);
    try {
      const r = await saveDesignSpec(rec.id, { name: draft.name.trim(), data: spec, expectedVersion: rec.version });
      setRec(r);
      setDraft(null);
      setShowErrors(false);
      setLogoUrl(r.logoUrl);
      setVersions(await designSpecVersions(rec.id).catch(() => versions));
      onChanged();
      toast.success(t("设计规范已保存"));
    } catch (e) {
      // 保存失败不退出编辑：草稿留着，改了再存
      const err = e as ApiErr;
      if (err.status === 409 && err.code === "stale_version") setConflict(true);
      else if (err.code === "invalid_spec") setShowErrors(true);
      else toast.error(t("没保存上：{error}", { error: err.message }));
    } finally {
      setSaving(false);
    }
  };

  const reload = async () => {
    const r = await load();
    if (r) cancelEdit();
  };

  if (loadError)
    return (
      <p role="alert" className="m-0 text-ui text-err-fg">
        {loadError}
      </p>
    );
  if (!rec)
    return (
      <div className="mx-auto flex max-w-[1056px] flex-col gap-4" aria-busy>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );

  const editing = !!draft;
  const spec = draft?.spec ?? toDraft(rec).spec;
  const check = draft ? checkDraft(draft) : null;
  const errs = showErrors && check ? check.errors : [];
  const content = hasAnyContent(spec);
  const source = rec.source?.kind === "file" ? { kind: "file" as const, label: rec.source.name } : rec.sourceUrl ? { kind: "url" as const, label: rec.sourceUrl } : null;

  return (
    <div className="mx-auto flex max-w-[1056px] flex-col gap-4" data-design-spec-view={rec.status} data-editing={editing || undefined}>
      {/* 操作行：读态「编辑 / 重新解析 / 在落地页里用」，编辑态「取消 / 保存」 */}
      {/* 滚动区有 py-5：吸顶位置往上提同样多，贴住页头下沿，不在上面漏出一条正文 */}
      <div className="sticky -top-5 z-10 -mx-1 flex flex-col gap-2 bg-canvas px-1 py-1.5">
        <div className="flex flex-wrap items-center gap-2" data-ds-toolbar>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {parsing ? (
              <StatusPill tone="info" icon={Loader2}>
                {t("正在解析")}
              </StatusPill>
            ) : rec.status === "failed" ? (
              <StatusPill tone="err">{t("解析失败")}</StatusPill>
            ) : rec.status === "draft" && !editing ? (
              <StatusPill tone="neutral">{t("草稿")}</StatusPill>
            ) : null}
            {editing && errs.length > 0 && (
              <span role="alert" className="min-w-0 truncate text-caption text-err-fg" data-ds-errors>
                {t("还不能保存：{reasons}", { reasons: joinList(errs.map((e) => t(ERROR_TEXT[e]))) })}
              </span>
            )}
          </div>
          {editing ? (
            <>
              <Button variant="ghost" onClick={guard.requestClose} disabled={saving}>
                {t("取消")}
              </Button>
              <Button onClick={() => void save()} disabled={saving || conflict} data-ds-save>
                {saving && <Spinner className="size-3.5" />}
                {t("保存")}
              </Button>
            </>
          ) : (
            <>
              {canEdit && !parsing && (
                <Button variant="secondary" onClick={() => setReparse(true)} data-ds-reparse>
                  <RefreshCw />
                  {source?.kind === "file" ? t("重新解析") : source ? t("用官网更新") : t("从官网解析")}
                </Button>
              )}
              {canEdit && !parsing && (
                <Button variant="secondary" onClick={() => startEdit(rec)} data-ds-edit>
                  <Pencil />
                  {t("编辑")}
                </Button>
              )}
              {!parsing && content && (
                <Button onClick={() => go({ name: "landingPageNew", spec: rec.id })} data-ds-use>
                  <LayoutPanelTop />
                  {t("在落地页里用")}
                </Button>
              )}
            </>
          )}
        </div>
        {/* 别处改过：提示放在吸顶的操作行里，滚到哪都看得见 */}
        {conflict && (
          <Alert variant="warning" data-ds-conflict>
            <AlertTriangle />
            <AlertTitle>{t("这套设计规范在别处改过了")}</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{t("你的修改还在这里没有存。重新载入会换成最新的内容，你这次的修改会丢掉。")}</span>
              <Button variant="secondary" size="sm" onClick={() => void reload()}>
                {t("重新载入")}
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </div>

      {rec.status === "failed" && content && !editing && (
        <Alert variant="destructive" data-ds-failed-banner>
          <AlertTriangle />
          <AlertTitle>{t("上次解析没成功，下面是之前的内容")}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="[overflow-wrap:anywhere]">{rec.error}</span>
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={() => setReparse(true)}>
                {t("重新解析")}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {rec.parseNote && !editing && !parsing && (
        <Alert variant="warning" data-ds-parse-note>
          <AlertTriangle />
          <AlertDescription>{rec.parseNote}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-4">
          {parsing ? (
            <ParsingState source={source?.label ?? ""} />
          ) : rec.status === "failed" && !content && !editing ? (
            <FailedState error={rec.error ?? ""} canEdit={canEdit} onRetry={() => setReparse(true)} onManual={() => startEdit(rec)} onDelete={onDelete} />
          ) : !content && !editing ? (
            <EmptyState compact icon={Sparkles} title={t("这套设计规范还没有内容")} description={canEdit ? t("从官网解析，或者点「编辑」手动填写。") : t("编辑者填好之后会出现在这里。")} />
          ) : (
            <>
              {editing && (
                <SpecSection id="ds-basic" title={t("名称")}>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="ds-name" className="sr-only">
                      {t("名称")}
                    </Label>
                    <Input id="ds-name" value={draft!.name} aria-invalid={errs.includes("name_required") || undefined} onChange={(e) => setDraft({ ...draft!, name: e.target.value })} data-ds-name />
                    {errs.includes("name_required") ? (
                      <p role="alert" className="m-0 text-caption text-err-fg">
                        {t("名称不能为空")}
                      </p>
                    ) : (
                      <p className="m-0 text-caption text-ink-3">{t("资产库与选择器里显示的名字，例：「CICA Lab 主品牌」")}</p>
                    )}
                  </div>
                </SpecSection>
              )}
              {(editing || spec.brandName || spec.logoText || rec.logoUrl || spec.logoRules.donts.length > 0 || spec.logoRules.clearSpace || spec.logoRules.minSize) && (
                <LogoSection
                  spec={spec}
                  logoUrl={editing ? (spec.logoImageAssetId ? logoUrl : null) : rec.logoUrl}
                  {...(editing ? { onPatch: patch, onPickLogo: () => setPicking(true), errors: { brand: errs.includes("brand_required") ? t("品牌名不能为空") : null } } : {})}
                />
              )}
              {(editing || spec.colors.length > 0) && <ColorSection spec={spec} showErrors={showErrors} {...(editing ? { onPatch: patch } : {})} />}
              {(editing || spec.fonts.length > 0) && <FontSection spec={spec} {...(editing ? { onPatch: patch } : {})} />}
              {(editing || spec.imageryStyle) && (
                <TextSection id="ds-imagery" title={t("图片风格")} sub={t("照片 / 插画与版式的风格")} value={spec.imageryStyle} placeholder={t("例：柔和的自然光、大面积留白、人物不过度修图")} {...(editing ? { onChange: (v: string) => patch({ imageryStyle: v }) } : {})} />
              )}
              {(editing || spec.tone) && (
                <TextSection id="ds-tone" title={t("语气与禁用")} sub={t("AI 写文案时遵守；本体里的品牌背景另外也读，两处不同步")} value={spec.tone} placeholder={t("例：亲切、专业、不夸大。避免「最强」「100% 有效」等绝对用语；价格写含税。")} {...(editing ? { onChange: (v: string) => patch({ tone: v }) } : {})} />
              )}
            </>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4" aria-label={t("这套设计规范的信息")}>
          <SpecSection id="ds-source" title={t("来源")}>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-ui">
              <dt className="text-ink-3">{source?.kind === "file" ? t("品牌手册") : t("官网")}</dt>
              <dd className="m-0 min-w-0 truncate text-ink">
                {source?.kind === "url" ? (
                  <a href={source.label} target="_blank" rel="noreferrer" className="relative hit-area inline-flex max-w-full items-center gap-1 text-accent-ink hover:underline" title={source.label}>
                    <span className="truncate">{source.label.replace(/^https?:\/\//, "").replace(/\/$/, "")}</span>
                    <ExternalLink aria-hidden className="size-3 shrink-0" />
                  </a>
                ) : source?.kind === "file" ? (
                  <span className="inline-flex max-w-full items-center gap-1" title={source.label}>
                    <FileText aria-hidden className="size-3.5 shrink-0 text-ink-3" />
                    <span className="truncate">{source.label}</span>
                  </span>
                ) : (
                  t("手动填写")
                )}
              </dd>
              {rec.parsedAt ? (
                <>
                  <dt className="text-ink-3">{t("解析于")}</dt>
                  <dd className="m-0 text-ink" title={formatFullTime(rec.parsedAt)}>
                    {formatTime(rec.parsedAt)}
                  </dd>
                </>
              ) : null}
              <dt className="text-ink-3">{t("更新于")}</dt>
              <dd className="m-0 text-ink" title={formatFullTime(rec.updatedAt)}>
                {formatTime(rec.updatedAt)}
              </dd>
            </dl>
          </SpecSection>
          <SpecSection id="ds-used-by" title={t("用在哪")}>
            {rec.usedBy.length === 0 && rec.usedByHidden === 0 ? (
              <p className="m-0 text-caption text-ink-3">{t("还没有落地页用它。新建落地页时默认用最近的一套；编辑器的 AI 面板里也能「套用设计规范」。")}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                {rec.usedBy.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="relative hit-area flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-ui text-ink hover:bg-hover" onClick={() => go({ name: "landingPageEdit", id: p.id })}>
                      <LayoutPanelTop aria-hidden className="size-4 shrink-0 text-ink-3" />
                      <span className="truncate">{p.name}</span>
                    </button>
                  </li>
                ))}
                {rec.usedByHidden > 0 && <li className="px-2 text-caption text-ink-3">{t("另有 {n} 个你看不到的落地页也用着它", { n: rec.usedByHidden })}</li>}
              </ul>
            )}
            <p className="m-0 text-caption text-ink-3">{t("改了规范不会自动改已经做好的页面；页面编辑器里会提示「套用最新规范」。")}</p>
          </SpecSection>
          <SpecSection id="ds-versions" title={t("以前的版本")}>
            {!versions ? (
              <Skeleton className="h-10 w-full" />
            ) : versions.filter((v) => restorableVersion(v.data)).length === 0 ? (
              <p className="m-0 text-caption text-ink-3">{t("还没有以前的版本。每次保存、解析都会留一版。")}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-1 p-0" data-ds-version-list>
                {versions
                  .filter((v) => restorableVersion(v.data))
                  .map((v) => (
                    <li key={v.id} className="flex items-center gap-2 rounded-md border border-border-soft py-1 pr-1 pl-2.5 text-caption text-ink-2">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="whitespace-nowrap tabular-nums">{t("第 {v} 版", { v: v.version })}</span>
                        <span className="truncate text-micro text-ink-3" title={formatFullTime(v.createdAt)}>
                          {formatTime(v.createdAt)}
                        </span>
                      </span>
                      {canEdit && !parsing && (
                        <Button variant="ghost" size="sm" onClick={() => setRestoring(v)} data-ds-restore={v.version}>
                          <RotateCcw />
                          {t("回到这一版")}
                        </Button>
                      )}
                    </li>
                  ))}
              </ul>
            )}
          </SpecSection>
        </aside>
      </div>

      {guard.dialog}
      <ImagePicker
        open={picking}
        onClose={() => setPicking(false)}
        title={t("选 Logo 图片")}
        description={t("透明底的 PNG / WebP 最好；落地页的网站图标默认用它")}
        onPick={(img) => {
          patch({ logoImageAssetId: img.assetId });
          setLogoUrl(img.url);
        }}
      />
      <ReparseDialog open={reparse} onClose={() => setReparse(false)} rec={rec} onStarted={(r) => (setRec(r), setReparse(false), onChanged())} />
      <ConfirmDialog
        open={!!restoring}
        onClose={() => setRestoring(null)}
        title={t("回到第 {v} 版？", { v: restoring?.version ?? 0 })}
        description={t("用第 {v} 版的内容再存一次（现在的内容也会留成一版）。已经做好的落地页不会自动改。", { v: restoring?.version ?? 0 })}
        confirmLabel={t("回到这一版")}
        tone="primary"
        errorPrefix={t("没能回到这一版：")}
        onConfirm={async () => {
          if (!restoring) return;
          try {
            const r = await restoreDesignSpec(rec.id, restoring.version, rec.version);
            setRec(r);
            setVersions(await designSpecVersions(rec.id).catch(() => versions));
            onChanged();
            toast.success(t("已回到第 {v} 版", { v: restoring.version }));
          } catch (e) {
            if ((e as ApiErr).code === "stale_version") {
              await load();
              throw new Error(t("这套设计规范在别处改过了，已重新载入，请再试一次"));
            }
            throw e;
          }
        }}
      />
    </div>
  );
}

function ParsingState({ source }: { source: string }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-border-soft bg-surface px-6 py-12 text-center" role="status" data-ds-parsing>
      <Spinner className="size-6" />
      <p className="m-0 text-heading text-ink">{t("正在解析{source}", { source: source ? ` ${source.replace(/^https?:\/\//, "").replace(/\/$/, "")} ` : "" })}</p>
      <p className="m-0 max-w-md text-caption text-ink-3">{t("读样式与页面，整理出 Logo、色彩占比、字体和语气，一般不到一分钟。可以离开这页，解析完会出现在这里；别的设计规范照常能看能改。")}</p>
    </div>
  );
}

function FailedState({ error, canEdit, onRetry, onManual, onDelete }: { error: string; canEdit: boolean; onRetry: () => void; onManual: () => void; onDelete: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-err-border bg-err-surface px-6 py-10 text-center" role="alert" data-ds-failed>
      <AlertTriangle aria-hidden className="size-6 text-err-fg" />
      <p className="m-0 text-heading text-ink">{t("解析没成功")}</p>
      <p className="m-0 max-w-md text-ui text-ink-2 [overflow-wrap:anywhere]">{error}</p>
      {canEdit && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={onRetry} data-ds-retry>
            <RefreshCw />
            {t("重新解析")}
          </Button>
          <Button variant="secondary" onClick={onManual}>
            <Pencil />
            {t("手动填写")}
          </Button>
          <Button variant="ghost" onClick={onDelete} data-ds-delete>
            {t("删除")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** 重新解析 / 用官网更新：官网来源可以改地址；手册来源按原文件重新解析。结果替换现在的内容，现在的留成一版 */
function ReparseDialog({ open, onClose, rec, onStarted }: { open: boolean; onClose: () => void; rec: DesignSpecRecord; onStarted: (r: DesignSpecRecord) => void }) {
  const fileSource = rec.source?.kind === "file";
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) {
      setUrl(rec.sourceUrl ?? "");
      setError("");
      setBusy(false);
    }
  }, [open, rec.sourceUrl]);
  const ok = fileSource || looksLikeSite(url);
  const start = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await reparseDesignSpec(rec.id, fileSource ? undefined : url.trim());
      onStarted(r);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent size="md" data-ds-reparse-dialog>
        <DialogHeader>
          <DialogTitle>{fileSource ? t("重新解析品牌手册") : rec.sourceUrl ? t("用官网更新") : t("从官网解析")}</DialogTitle>
          <DialogDescription>{t("解析出来的内容会替换现在的内容；现在的内容留成一版，随时能回去。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {fileSource ? (
            <p className="m-0 text-ui text-ink-2">{t("按上次上传的「{name}」重新解析。", { name: rec.source?.kind === "file" ? rec.source.name : "" })}</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ds-reparse-url">{t("官网地址")}</Label>
              <Input id="ds-reparse-url" autoFocus value={url} placeholder={t("例：cica-lab.jp")} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void start()} />
            </div>
          )}
          {error && (
            <p role="alert" className="m-0 text-caption text-err-fg">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </Button>
          <Button onClick={() => void start()} disabled={!ok || busy} data-ds-reparse-start>
            {busy && <Spinner className="size-3.5" />}
            {t("解析")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
