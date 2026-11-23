/**
 * 新建落地页的第三个起点「导入已有网页」（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §7「导入」；照 Ptengine
 * views/landing-pages/import/* 的检查与审阅流程，产物是可编辑的 v4 页）：
 *   - ImportStart：拖进 / 选 HTML 或 ZIP（前端先看前 4KB / 文件头）或填网址 → 上传（带进度、可取消）→ 进这次导入的地址；下面列我最近没转完的导入（可离开再回来）。
 *   - ImportFlow：这次导入的处理进度（服务端后台任务，轮询）/ 失败原因与重试 / 审阅。
 *   - 审阅：来源与识别结果、预览（沙箱、不执行脚本）、第三方代码逐个保留 / 丢弃、页面脚本整体保留 / 丢弃（默认丢）、还原风险、页面名称、版权确认（必须勾选）。
 *     提交后直接进编辑器：开场指令自动发给落地页搭建会话，AI 对照原页补齐与润色（与其它建页入口同一种进编辑器的交互）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { AlertTriangle, ArrowUpRight, CircleAlert, FileCode2, FileUp, Globe, Info, Monitor, RotateCcw, Smartphone, Trash2, Upload, X } from "lucide-react";
import { AssetFrame } from "@/components/AssetFrame";
import { StatusPill } from "@/components/StatusPill";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { go, replaceRoute } from "@/app/useRoute";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { markHandoffArrival } from "@/features/modules/moduleEvents";
import { IMPORT_LIMITS, isZipHead, looksLikeHtml, type ImportDomainSuggestion, type ImportScript, type ImportView } from "../../../../shared/landing-pages/import.ts";
import { normalizePath, validatePath } from "../../../../shared/domains/path.ts";
import { useDomainList } from "@/features/domains/DomainList";
import { displayHost, STATUS_LABEL } from "@/features/domains/model";
import { changeLandingAddress } from "../api";
import { DomainPathField } from "../publish/DomainPathField";
import { addressPicker, PATH_ERROR, pathPreview } from "../publish/addressModel";
import { checkDomainPath } from "@/features/domains/api";
import { commitImport, deleteImport, getImport, importPreview, listImports, retryImport, startUrlImport, uploadImport } from "./api";
import { phaseText, riskText, scriptKindText, sourceLabel } from "./importText";

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`);

/** 选的文件能不能导：类型（扩展名 + 文件头）、大小。能导返回 kind，不能导返回原因 */
async function checkFile(file: File): Promise<{ kind: "html" | "zip" } | { error: string }> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const zipName = /\.zip$/i.test(file.name) || /zip/.test(file.type);
  if (zipName || isZipHead(head)) {
    if (!isZipHead(head)) return { error: t("这不是有效的 ZIP 文件") };
    if (file.size > IMPORT_LIMITS.zipBytes) return { error: t("ZIP 不能超过 50MB（这个是 {size}）", { size: mb(file.size) }) };
    return { kind: "zip" };
  }
  if (!/\.html?$/i.test(file.name) && !/html/.test(file.type)) return { error: t("只支持 .html、.htm 或 .zip 文件") };
  if (file.size > IMPORT_LIMITS.htmlBytes) return { error: t("HTML 文件不能超过 10MB（这个是 {size}）", { size: mb(file.size) }) };
  const text = head[0] === 0xff && head[1] === 0xfe ? new TextDecoder("utf-16le").decode(head) : head[0] === 0xfe && head[1] === 0xff ? new TextDecoder("utf-16be").decode(head) : new TextDecoder().decode(head);
  if (!looksLikeHtml(text)) return { error: t("不是有效的 HTML 文件，请确认文件完整后重试") };
  return { kind: "html" };
}

// ── 起点：上传或网址 ───────────────────────────────────────────────────

export function ImportStart() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [fileError, setFileError] = useState("");
  const [upload, setUpload] = useState<{ name: string; size: number; loaded: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState("");
  const [urlBusy, setUrlBusy] = useState(false);
  const busy = !!upload || urlBusy;

  const startFile = async (file: File) => {
    if (busy) return;
    setFileError("");
    const c = await checkFile(file);
    if ("error" in c) return setFileError(c.error);
    const ac = new AbortController();
    abortRef.current = ac;
    setUpload({ name: file.name, size: file.size, loaded: 0 });
    try {
      const v = await uploadImport(file, c.kind, file.name, (loaded) => setUpload((u) => (u ? { ...u, loaded } : u)), ac.signal);
      go({ name: "landingPageNew", import: v.id });
    } catch (e) {
      if ((e as Error).name !== "AbortError") setFileError((e as Error).message);
      setUpload(null);
    }
  };
  const startUrl = async () => {
    const v = url.trim();
    if (!v) return setUrlError(t("填一个网页地址"));
    if (busy) return;
    setUrlError("");
    setUrlBusy(true);
    try {
      const r = await startUrlImport(v);
      go({ name: "landingPageNew", import: r.id });
    } catch (e) {
      setUrlError((e as Error).message);
      setUrlBusy(false);
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void startFile(f);
  };
  const pct = upload ? Math.min(99, Math.round((upload.loaded / Math.max(1, upload.size)) * 100)) : 0;

  return (
    <section aria-label={t("导入已有网页")} className="flex flex-col gap-4" data-lp-import-start>
      <div className="flex flex-col gap-4 rounded-lg border border-border-soft bg-surface p-4">
        {upload ? (
          <div className="flex flex-col gap-2 rounded-md border border-border-soft bg-surface-2 px-4 py-5" data-lp-import-uploading aria-live="polite">
            <div className="flex items-center gap-2 text-ui text-ink">
              <Spinner className="size-3.5" />
              <span className="min-w-0 flex-1 truncate">{t("正在上传「{name}」 {pct}%", { name: upload.name, pct })}</span>
              <Button size="sm" variant="ghost" onClick={() => abortRef.current?.abort()}>
                {t("取消")}
              </Button>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-border-soft" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t("上传进度")}>
              <div className="h-full w-full origin-left bg-ink transition-transform duration-fast ease-standard motion-reduce:transition-none" style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => (e.preventDefault(), setDrag(true))}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
            disabled={busy}
            data-lp-import-drop
            aria-describedby="lp-import-file-hint"
            className={cn(
              "relative hit-area flex flex-col items-center gap-1.5 rounded-md border border-dashed px-4 py-7 text-center outline-none transition-colors duration-fast ease-standard focus-visible:shadow-focus",
              drag ? "border-ink bg-hover" : "border-border-strong hover:bg-hover",
            )}
          >
            <FileUp aria-hidden className="size-5 text-ink-3" />
            <span className="text-ui font-medium text-ink">{t("拖进 HTML 或 ZIP，或点这里选文件")}</span>
            <span id="lp-import-file-hint" className="text-caption text-ink-3">
              {t("单个 HTML ≤ 10MB；整站另存为的文件夹压成 ZIP（≤ 50MB），图片、样式、字体一起带过来")}
            </span>
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".html,.htm,.zip,text/html,application/zip"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void startFile(f);
          }}
        />
        {fileError && (
          <p role="alert" className="m-0 flex items-start gap-1.5 text-caption text-err-fg" data-lp-import-file-error>
            <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            {fileError}
          </p>
        )}
        <div className="flex items-center gap-3 text-caption text-ink-3">
          <span className="h-px flex-1 bg-divider" />
          {t("或者")}
          <span className="h-px flex-1 bg-divider" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="lp-import-url" className="text-ui text-ink">
            {t("网页地址")}
          </Label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="lp-import-url"
              className="min-w-0 flex-1 basis-64"
              value={url}
              placeholder="https://example.com/campaign"
              aria-invalid={!!urlError || undefined}
              aria-describedby="lp-import-url-hint"
              disabled={busy}
              onChange={(e) => (setUrl(e.target.value), setUrlError(""))}
              onKeyDown={(e) => e.key === "Enter" && void startUrl()}
              data-lp-import-url
            />
            <Button onClick={() => void startUrl()} disabled={busy} data-lp-import-url-start>
              {urlBusy ? <Spinner className="size-3.5" /> : <Globe />}
              {t("读取网页")}
            </Button>
          </div>
          <p id="lp-import-url-hint" className={cn("m-0 text-caption", urlError ? "text-err-fg" : "text-ink-3")} role={urlError ? "alert" : undefined}>
            {urlError || t("读公开能访问的页面（不登录、不执行脚本）；靠脚本才显示内容的页面，改成在浏览器里「另存为」后上传 ZIP")}
          </p>
        </div>
      </div>
      <RecentImports />
    </section>
  );
}

/** 我最近没转完的导入（处理中 / 待确认 / 失败）：可离开再回来 */
function RecentImports() {
  const [items, setItems] = useState<ImportView[] | null>(null);
  useEffect(() => {
    let live = true;
    listImports().then(
      (x) => live && setItems(x),
      () => live && setItems([]),
    );
    return () => void (live = false);
  }, []);
  if (!items?.length) return null;
  return (
    <section aria-labelledby="lp-import-recent" className="flex flex-col gap-1.5" data-lp-import-recent>
      <h2 id="lp-import-recent" className="m-0 text-caption font-medium text-ink-2">
        {t("最近的导入")}
      </h2>
      <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-lg border border-border-soft bg-surface p-0">
        {items.map((v) => (
          <li key={v.id} className="flex items-center gap-2 px-3 py-2">
            {v.source.kind === "url" ? <Globe aria-hidden className="size-3.5 shrink-0 text-ink-3" /> : <FileCode2 aria-hidden className="size-3.5 shrink-0 text-ink-3" />}
            <button type="button" className="relative hit-area flex min-w-0 flex-1 rounded-xs text-left text-ui text-ink outline-none hover:underline focus-visible:shadow-focus" onClick={() => go({ name: "landingPageNew", import: v.id })} title={sourceLabel(v)}>
              <span className="min-w-0 truncate">{sourceLabel(v)}</span>
            </button>
            <StatusPill tone={v.status === "failed" ? "err" : v.status === "ready" ? "info" : "warn"}>{v.status === "failed" ? t("没成功") : v.status === "ready" ? t("待确认") : t("处理中")}</StatusPill>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("删掉这次导入")}
              onClick={() =>
                void deleteImport(v.id).then(
                  () => setItems((cur) => cur?.filter((x) => x.id !== v.id) ?? null),
                  (e: Error) => toast.error(e.message),
                )
              }
            >
              <X />
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── 这次导入：进度 / 失败 / 审阅 ───────────────────────────────────────

export function ImportFlow({ id }: { id: string }) {
  const [view, setView] = useState<ImportView | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const startedAt = useRef(Date.now());
  const load = useCallback(async () => {
    try {
      setView(await getImport(id));
    } catch (e) {
      if ((e as { status?: number }).status === 404) setMissing(true);
    }
  }, [id]);
  useEffect(() => {
    setView(null);
    setMissing(false);
    startedAt.current = Date.now();
    void load();
  }, [load]);
  // 处理中：轮询（前 20 秒每秒一次，之后两秒一次）
  const running = view?.status === "queued" || view?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => void load(), Date.now() - startedAt.current > 20_000 ? 2000 : 1000);
    return () => clearTimeout(timer);
  }, [running, view, load]);
  // 已经转成页面（别的标签页提交了）：直接进编辑器
  useEffect(() => {
    if (view?.status === "committed" && view.pageId) replaceRoute({ name: "landingPageEdit", id: view.pageId });
  }, [view]);
  const backToStart = () => go({ name: "landingPageNew", way: "import" });
  const drop = async () => {
    setBusy(true);
    await deleteImport(id).catch(() => {});
    backToStart();
  };

  if (missing)
    return (
      <Alert data-lp-import-missing>
        <Info />
        <AlertTitle>{t("找不到这次导入（可能已过期）")}</AlertTitle>
        <AlertDescription>
          <Button className="mt-2" size="sm" variant="secondary" onClick={backToStart}>
            {t("重新导入")}
          </Button>
        </AlertDescription>
      </Alert>
    );
  if (!view) return <Skeleton className="h-40 w-full rounded-lg" />;
  if (running)
    return (
      <section aria-label={t("正在处理")} className="flex flex-col gap-3 rounded-lg border border-border-soft bg-surface p-4" data-lp-import-running aria-live="polite">
        <SourceLine v={view} />
        <div className="flex items-center gap-2 text-ui text-ink">
          <Spinner className="size-3.5" />
          <span className="flex-1">{phaseText(view)}</span>
          <Button size="sm" variant="ghost" onClick={() => void drop()} disabled={busy}>
            {t("取消导入")}
          </Button>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-border-soft" role="progressbar" aria-label={t("处理进度")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPct(view)}>
          <div className="h-full w-full origin-left bg-ink transition-transform duration-base ease-standard motion-reduce:transition-none" style={{ transform: `scaleX(${progressPct(view) / 100})` }} />
        </div>
        <p className="m-0 text-caption text-ink-3">{t("大页面要一两分钟。可以先离开，回到「新建落地页 → 导入已有网页」接着看。")}</p>
      </section>
    );
  if (view.status === "failed")
    return (
      <section className="flex flex-col gap-3" data-lp-import-failed>
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t("导入没有成功")}</AlertTitle>
          <AlertDescription>
            <p className="m-0">{view.error?.message}</p>
            <p className="m-0 mt-1 text-ink-3">{sourceLabel(view)}</p>
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap gap-2">
          {/* 换个时间再试也不会好的失败（内网地址、不安全的包、不是网页）：只给「换一个来源」，不给重试 */}
          {retryable(view) && (
            <Button
              onClick={() => {
                setBusy(true);
                void retryImport(id)
                  .then((v) => (setView(v), (startedAt.current = Date.now())))
                  .catch((e: Error) => toast.error(e.message))
                  .finally(() => setBusy(false));
              }}
              disabled={busy}
              data-lp-import-retry
            >
              <RotateCcw />
              {t("重试")}
            </Button>
          )}
          <Button variant={retryable(view) ? "secondary" : "primary"} onClick={() => void drop()} disabled={busy} data-lp-import-other>
            {t("换一个来源")}
          </Button>
        </div>
      </section>
    );
  if (view.status === "ready" && view.result) return <ImportReview view={view} onCancel={() => void drop()} />;
  return <Skeleton className="h-40 w-full rounded-lg" />;
}

const FINAL_ERRORS = new Set(["fetch_refused", "zip_path", "not_html", "no_html_entry", "zip_unsupported", "zip_too_large", "too_large"]);
const retryable = (v: ImportView) => !v.error || !FINAL_ERRORS.has(v.error.code);

const progressPct = (v: ImportView) => {
  const base = { fetch: 8, unpack: 8, assets: 15, convert: 88 } as const;
  if (!v.phase) return 3;
  if (v.phase === "assets" && v.progress?.total) return Math.round(15 + (v.progress.done / v.progress.total) * 70);
  return base[v.phase];
};

function SourceLine({ v }: { v: ImportView }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-caption text-ink-2">
      {v.source.kind === "url" ? <Globe aria-hidden className="size-3.5 shrink-0 text-ink-3" /> : <FileCode2 aria-hidden className="size-3.5 shrink-0 text-ink-3" />}
      {v.source.url ? (
        <a href={v.source.url} target="_blank" rel="noreferrer noopener" className="relative hit-area flex min-w-0 rounded-xs text-ink-2 underline-offset-2 outline-none hover:underline focus-visible:shadow-focus">
          <span className="min-w-0 truncate">{v.source.url}</span>
        </a>
      ) : (
        <span className="min-w-0 truncate">{v.source.name}</span>
      )}
      {v.source.bytes ? <span className="shrink-0 text-ink-3 tabular-nums">{mb(v.source.bytes)}</span> : null}
    </div>
  );
}

// ── 审阅 ───────────────────────────────────────────────────────────────

const PREVIEW_W = { pc: 1280, mobile: 390 } as const;

function ImportReview({ view, onCancel }: { view: ImportView; onCancel: () => void }) {
  const r = view.result!;
  const [name, setName] = useState(r.title || view.source.name.replace(/\.(?:html?|zip)$/i, ""));
  const [decisions, setDecisions] = useState<Record<string, boolean>>(() => Object.fromEntries(r.scripts.map((s) => [s.id, s.keepable && s.keepDefault])));
  const [keepPage, setKeepPage] = useState(false);
  const [copyright, setCopyright] = useState(false);
  const [committing, setCommitting] = useState(false);
  // 源网址落在工作空间的客户域名上：预选那个域名与原路径（域名已连接才预设；还在接入的只提示）
  const sugg = view.domainSuggestion ?? null;
  // 原路径不合 Kumi 路径规则（path 为 null）时不预选：不悄悄落到根路径，让人自己选域名、写路径
  const [addr, setAddr] = useState<{ domainId: string | null; path: string }>(() => ({ domainId: sugg && sugg.status === "active" && sugg.path !== null ? sugg.domainId : null, path: (sugg?.path ?? "").replace(/^\//, "") }));
  // 只要规范化后的路径与校验结果（完整地址在 ImportAddress 里按域名列表的 edge 拼）
  const addrPath = normalizePath(addr.path);
  const addrPv = addr.domainId ? { path: addrPath, error: validatePath(addrPath) } : null;
  const addrOk = !addr.domainId || !addrPv?.error;
  // 路径被这个域名上别的在线页面占着：不挡转换，只是不预设地址（在发布页再选）
  const [addrTaken, setAddrTaken] = useState(false);
  const nameOk = name.trim().length > 0;
  const canSubmit = nameOk && copyright && !committing && addrOk;
  const reason = !nameOk ? t("先填页面名称") : !copyright ? t("勾选版权确认后才能转换") : "";

  const submit = async () => {
    if (!canSubmit) return;
    setCommitting(true);
    try {
      const out = await commitImport(view.id, { name: name.trim(), decisions, keepPageScripts: keepPage, copyright: true });
      // 预设地址（选了客户域名时）：记在新页面上，发布时照它发；没成就在发布页再选
      if (addr.domainId && addrPv && !addrTaken)
        await changeLandingAddress(out.pageId, { domainId: addr.domainId, path: addrPv.path }).catch((e) => toast.warning(t("地址没能预设：{error}。在发布页的「地址」里再选一次。", { error: (e as Error).message })));
      // 进编辑器：和其它建页入口一样，开场指令直接发给 AI（编辑器认「刚建好过来」）
      markHandoffArrival(out.pageId, { kind: "created" });
      go({ name: "landingPageEdit", id: out.pageId });
    } catch (e) {
      toast.error(t("没能转成页面：{error}", { error: (e as Error).message }));
      setCommitting(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" data-lp-import-review>
      <div className="flex min-w-0 flex-col gap-5">
        <section aria-labelledby="lp-import-src" className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4">
          <h2 id="lp-import-src" className="m-0 text-ui font-medium text-ink">
            {t("来源")}
          </h2>
          <SourceLine v={view} />
          {r.entry && <p className="m-0 text-caption text-ink-3">{t("入口文件：{entry} · 包里 {n} 个文件", { entry: r.entry, n: r.files ?? 0 })}</p>}
          <p className="m-0 text-caption text-ink-2" data-lp-import-summary>
            {t("识别出 {sections} 个区块；图片 {images} 张，转换后存进图片资产", { sections: r.sections, images: r.images.stored })}
            {r.fonts.families.length ? t("；字体：{list}", { list: r.fonts.families.slice(0, 4).join("、") }) : ""}
          </p>
        </section>

        <section aria-labelledby="lp-import-scripts" className="flex flex-col gap-2" data-lp-import-scripts>
          <h2 id="lp-import-scripts" className="m-0 text-ui font-medium text-ink">
            {t("第三方代码")}
          </h2>
          <p className="m-0 text-caption text-ink-3">{t("保留的放进这一页的「代码」，发布后才运行；之后在编辑器左栏「代码」里还能改。")}</p>
          {r.scripts.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("没有识别到统计、广告像素或外部表单的代码")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col divide-y divide-divider rounded-lg border border-border-soft bg-surface p-0">
              {r.scripts.map((s) => (
                <ScriptRow key={s.id} s={s} checked={!!decisions[s.id]} onChange={(v) => setDecisions((d) => ({ ...d, [s.id]: v }))} />
              ))}
            </ul>
          )}
        </section>

        {r.pageScripts.count > 0 && (
          <section aria-labelledby="lp-import-page-scripts" className="flex flex-col gap-1.5" data-lp-import-page-scripts>
            <h2 id="lp-import-page-scripts" className="m-0 text-ui font-medium text-ink">
              {t("页面自己的脚本")}
            </h2>
            <label className="flex items-start gap-2 text-ui text-ink">
              <Checkbox className="mt-0.5" checked={keepPage} disabled={r.pageScripts.keepable === 0} onCheckedChange={(c) => setKeepPage(c === true)} data-lp-import-keep-page />
              <span>{t("保留页面自己的脚本（{n} 个）", { n: r.pageScripts.keepable })}</span>
            </label>
            <p className="m-0 text-caption text-ink-3">
              {t("页面会按可编辑的结构重建，原来的脚本依赖旧结构，保留可能报错；轮播、折叠这类交互可以让 AI 换成内置组件。")}
              {r.pageScripts.keepable < r.pageScripts.count ? " " + t("另有 {n} 个太大或取不到，不能保留。", { n: r.pageScripts.count - r.pageScripts.keepable }) : ""}
            </p>
          </section>
        )}

        <section aria-labelledby="lp-import-risks" className="flex flex-col gap-1.5" data-lp-import-risks>
          <h2 id="lp-import-risks" className="m-0 text-ui font-medium text-ink">
            {r.risks.length ? t("还原风险（{n}）", { n: r.risks.length }) : t("还原风险")}
          </h2>
          {r.risks.length === 0 ? (
            <p className="m-0 text-caption text-ink-3">{t("没有发现还原不了的地方")}</p>
          ) : (
            <>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {r.risks.map((k, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-caption text-ink-2">
                    <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn-fg" />
                    <span className="min-w-0 flex-1">
                      {riskText(k)}
                      {k.section ? <span className="text-ink-3">{t("（{section}）", { section: k.section })}</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="m-0 text-caption text-ink-3">{t("这些会列在编辑器的「页面检查」里，不挡发布。")}</p>
            </>
          )}
        </section>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <PreviewPane id={view.id} />
        {sugg && <ImportAddress view={view} sugg={sugg} value={addr} onChange={setAddr} onTaken={setAddrTaken} />}
        <div className="flex flex-col gap-1">
          <Label htmlFor="lp-import-name" className="text-ui text-ink">
            {t("页面名称")}
          </Label>
          <Input id="lp-import-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} aria-invalid={!nameOk || undefined} data-lp-import-name />
        </div>
        <label className="flex items-start gap-2 text-ui text-ink" data-lp-import-copyright>
          <Checkbox className="mt-0.5" checked={copyright} onCheckedChange={(c) => setCopyright(c === true)} aria-required />
          <span>{t("我确认拥有这个页面内容（文字、图片、字体）的所有权或合法使用权，导入产生的版权责任由我承担。")}</span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void submit()} disabled={!canSubmit} aria-describedby={reason ? "lp-import-reason" : undefined} data-lp-import-commit>
            {committing ? <Spinner className="size-3.5" /> : <Upload />}
            {committing ? t("正在转成页面…") : t("转成可编辑页面")}
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={committing}>
            <Trash2 />
            {t("不导了")}
          </Button>
          <p id="lp-import-reason" className="m-0 min-w-0 flex-1 basis-48 text-caption text-ink-3" aria-live="polite">
            {reason || t("转换后进入编辑器，AI 会对照原页补齐细节")}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * 导入审阅「发布到哪里」（设计 2026-11-22-domains.md §7 F-4；静态稿 p1-06）：源网址的主机就在工作空间的域名上（或同主域）时出现，预选那个域名与原路径，
 * 写明「发布后会替换这个地址上的原页面，DNS 已指向 Kumi 才会生效」。也可以换成 Kumi 地址先预览。转成页面后记在页面上。
 */
function ImportAddress({ view, sugg, value, onChange, onTaken }: { view: ImportView; sugg: ImportDomainSuggestion; value: { domainId: string | null; path: string }; onChange: (v: { domainId: string | null; path: string }) => void; onTaken: (taken: boolean) => void }) {
  const domains = useDomainList(false);
  // 路径占用：问服务端（只读检查，看不到的页面占着也准）
  const [check, setCheck] = useState<{ key: string; taken: boolean } | null>(null);
  const items = domains.data?.items ?? [];
  const options = useMemo(() => addressPicker(items, null), [items]);
  const selected = value.domainId ? items.find((d) => d.id === value.domainId) : null;
  const pv = selected && domains.data ? pathPreview(selected.host, value.path, domains.data.edge) : null;
  const key = value.domainId && pv && !pv.error ? `${value.domainId}:${pv.path}` : "";
  useEffect(() => {
    if (!key) return;
    let live = true;
    const timer = setTimeout(() => void checkDomainPath(value.domainId!, pv!.path).then((r) => live && setCheck({ key, taken: r.status === "taken" }), () => undefined), 300);
    return () => ((live = false), clearTimeout(timer));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const taken = !!key && check?.key === key && check.taken;
  useEffect(() => onTaken(taken), [taken]); // eslint-disable-line react-hooks/exhaustive-deps
  const host = displayHost(sugg.host, sugg.unicode).primary;
  const src = view.source.url ?? "";
  let note: string;
  if (!sugg.exact) note = t("原网页在 {src}，和 {host} 在同一个主域下，先预选了它；也可以换成 Kumi 地址先预览。", { src: (() => { try { return new URL(src).host; } catch { return src; } })(), host });
  else if (sugg.status !== "active") note = t("{host} 还没连上 Kumi（{status}）：先转成页面，连上后在发布页的「地址」里选它；发布后会替换原网页 {url}。", { host, status: STATUS_LABEL[sugg.status], url: src });
  else note = t("原网页就在 {url}。发布后会替换这个地址上的原页面——{host} 的 DNS 已指向 Kumi 才会生效。", { url: pv?.url ?? src, host });
  return (
    <section aria-labelledby="lp-import-address" className="flex flex-col gap-2 rounded-lg border border-border-soft bg-surface p-4" data-lp-import-address={sugg.exact ? "exact" : "same-site"}>
      <h2 id="lp-import-address" className="m-0 text-ui font-medium text-ink">
        {t("发布到哪里")}
      </h2>
      <DomainPathField
        options={options}
        value={value.domainId}
        onValue={(id) => onChange({ domainId: id, path: value.path || (sugg.path ?? "").replace(/^\//, "") })}
        profileName={() => null}
        input={value.path}
        onInput={(v) => onChange({ ...value, path: v })}
        onKeyDown={() => undefined}
        invalid={!!pv?.error}
        describedBy="lp-import-address-note"
        kumiPlaceholder={t("转成页面后自动生成")}
      />
      <div id="lp-import-address-note" className="flex flex-col gap-1">
        {pv?.error ? (
          <p role="alert" className="m-0 text-caption text-err-fg">
            {PATH_ERROR[pv.error]()}
          </p>
        ) : taken ? (
          <p role="alert" className="m-0 text-caption text-warn-fg [overflow-wrap:anywhere]" data-lp-import-address-taken>
            {t("{url} 已经有别的页面在用了：换个路径；不换的话转成页面后先不设地址，在发布页再选。", { url: pv!.url })}
          </p>
        ) : pv ? (
          <p className="m-0 text-caption text-ink-2">
            {t("发布后：")} <code className="rounded-xs bg-surface-2 px-1.5 py-0.5 font-mono [overflow-wrap:anywhere] text-ink">{pv.url}</code>
          </p>
        ) : null}
        <p className="m-0 rounded-md bg-info-bg px-3 py-2 text-caption [overflow-wrap:anywhere] text-info-fg">{note}</p>
        {sugg.path === null && <p className="m-0 text-caption text-ink-3">{t("原网页的路径里有 Kumi 路径不支持的字符，所以没有预选：选上域名后写一个英文路径。")}</p>}
      </div>
    </section>
  );
}

function ScriptRow({ s, checked, onChange }: { s: ImportScript; checked: boolean; onChange: (v: boolean) => void }) {
  const id = `lp-import-script-${s.id}`;
  return (
    <li className="flex items-start gap-2.5 px-3 py-2" data-lp-import-script={s.kind}>
      <Checkbox id={id} className="mt-0.5" checked={checked} disabled={!s.keepable} onCheckedChange={(c) => onChange(c === true)} />
      <label htmlFor={id} className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui text-ink" title={s.label}>
          {s.label}
        </span>
        <span className="text-caption text-ink-3">
          {scriptKindText(s.kind)} · {s.position === "head" ? t("放在 head") : t("放在 body 结尾")}
          {s.kind === "gtm" ? " · " + t("按容器 ID 保留") : ""}
          {!s.keepable ? " · " + t("太大，不能保留") : ""}
        </span>
      </label>
    </li>
  );
}

/** 原页预览：沙箱、不执行脚本（图片已内联成 data:）；桌面按 1280 宽缩放，手机按 390 宽 */
function PreviewPane({ id }: { id: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [device, setDevice] = useState<"pc" | "mobile">("pc");
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    let live = true;
    importPreview(id).then(
      (r) => live && setHtml(r.html),
      () => live && setFailed(true),
    );
    return () => void (live = false);
  }, [id]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const native = PREVIEW_W[device];
  const scale = width ? Math.min(1, width / native) : 1;
  const HEIGHT = 480;
  const frame = useMemo(() => (html ? <AssetFrame title={t("原页预览")} content={html} scripts={false} /> : null), [html]);
  return (
    <section aria-labelledby="lp-import-preview" className="flex flex-col gap-2" data-lp-import-preview>
      <div className="flex items-center gap-2">
        <h2 id="lp-import-preview" className="m-0 flex-1 text-ui font-medium text-ink">
          {t("原页预览")}
        </h2>
        <Segmented
          aria-label={t("预览宽度")}
          value={device}
          onChange={setDevice}
          options={[
            { value: "pc", label: <span className="inline-flex items-center gap-1"><Monitor aria-hidden className="size-3.5" />{t("桌面")}</span> },
            { value: "mobile", label: <span className="inline-flex items-center gap-1"><Smartphone aria-hidden className="size-3.5" />{t("手机")}</span> },
          ]}
        />
      </div>
      <div ref={box} className="relative overflow-hidden rounded-lg border border-border-soft bg-surface-2" style={{ height: HEIGHT }}>
        {failed || html === "" ? (
          <p className="m-0 flex h-full items-center justify-center px-6 text-center text-caption text-ink-3">{failed ? t("预览没加载出来，不影响转换") : t("页面太大，没有生成预览，不影响转换")}</p>
        ) : !frame ? (
          <Skeleton className="size-full" />
        ) : (
          <div
            className={cn("absolute top-0 origin-top-left", device === "mobile" && "left-1/2")}
            style={{ width: native, height: HEIGHT / scale, transform: device === "mobile" ? `translateX(-50%) scale(${scale})` : `scale(${scale})`, transformOrigin: device === "mobile" ? "top center" : "top left" }}
          >
            {frame}
          </div>
        )}
      </div>
      <p className="m-0 flex items-center gap-1 text-caption text-ink-3">
        <ArrowUpRight aria-hidden className="size-3.5" />
        {t("预览是原来的页面（不运行脚本）；转换后在编辑器里看可编辑的版本")}
      </p>
    </section>
  );
}
