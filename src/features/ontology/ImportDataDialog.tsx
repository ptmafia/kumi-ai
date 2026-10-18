import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, FileSpreadsheet, ShieldCheck, Sparkles, Upload } from "lucide-react";
import { toast } from "sonner";
import { StatusPill } from "@/components/StatusPill";
import { SearchInput } from "@/components/SearchInput";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useDialogGuard } from "@/components/useDialogGuard";
import { joinList, t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { dropUpload, libraryTables, openImportAssistant, previewImport, startImport, uploadImportFile } from "./importApi";
import {
  ACCEPT,
  ACTION_LABEL,
  ACTION_TONE,
  assistantPrefill,
  blockingIssues,
  canSubmit,
  consentLineText,
  countsLine,
  isTableFileName,
  needsCheck,
  noteLine,
  propertyOptions,
  rowErrorText,
  submitLabel,
  waitingNote,
  type ImportFileRef,
  type ImportMapping,
  type ImportPreview,
  type ImportRun,
} from "./importModel";

/** 下拉里「不导入」的值（Radix Select 不能用空串） */
const SKIP = "__skip__";
const cellText = (v: unknown) => (v === null || v === undefined ? "" : Array.isArray(v) ? v.join("、") : typeof v === "object" ? JSON.stringify(v) : String(v));

/**
 * 上传文件导入（计划 §F.2「缺什么传什么」，M2-10）：对象页签与类型抽屉的「上传文件导入」。
 * ① 选文件：上传 CSV / Excel，或从资产库里选表格；② 对字段 + 预览：每列对应哪个属性（有建议、可改），前几行转换后的样子与逐行校验、
 * 按主键统计新增 / 更新 / 没变 / 有问题；含个人信息时写明同意书，所有者勾选同意，别人提交后等所有者同意；③ 结果。
 * 「让 Kumi 帮我对字段」打开 Kumi 的本体搭建，文件随首页附件一起带过去。
 */
export function ImportDataDialog({
  types,
  initialType,
  onClose,
  onImported,
  canBuild = true,
}: {
  /** 能导入的类型（团队维护、已发布、你能编辑的）：全名与标题 */
  types: { name: string; title: string }[];
  initialType?: string;
  onClose: () => void;
  onImported: (run: ImportRun) => void;
  /** 能不能让 Kumi 搭建（工作空间编辑者以上；成员进不了搭建模式，不给这个按钮） */
  canBuild?: boolean;
}) {
  const [type, setType] = useState(initialType ?? types[0]?.name ?? "");
  const typeTitle = types.find((x) => x.name === type)?.title ?? type;
  const [file, setFile] = useState<{ ref: ImportFileRef; name: string } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [sheet, setSheet] = useState<string | undefined>(undefined);
  // 小数点拿不准的列（只有「1.234」这种值）：用户选的写法
  const [numberFormats, setNumberFormats] = useState<Record<string, "." | ",">>({});
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ run: ImportRun; waiting: boolean } | null>(null);
  const [library, setLibrary] = useState<{ id: string; name: string }[] | null>(null);
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const keepUpload = useRef(false);
  const guard = useDialogGuard({ busy: busy || progress !== null, dirty: !!file && !result, onClose: () => close() });

  const close = () => {
    // 上传的文件只为这次导入：导入完、或放弃了就删掉（等所有者同意、交给助手的留着）
    if (file?.ref.kind === "upload" && !keepUpload.current && !result?.waiting) void dropUpload(file.ref.id);
    onClose();
  };

  useEffect(() => {
    let alive = true;
    const h = setTimeout(() => void libraryTables(q).then((l) => alive && setLibrary(l), () => alive && setLibrary([])), q ? 250 : 0);
    return () => {
      alive = false;
      clearTimeout(h);
    };
  }, [q]);

  const runPreview = useCallback(
    async (f: { ref: ImportFileRef }, m: ImportMapping | null, s?: string, nf: Record<string, "." | ","> = {}) => {
      setLoading(true);
      setError("");
      try {
        const p = await previewImport({ file: f.ref, type, ...(m ? { mapping: m } : {}), ...(s ? { sheet: s } : {}), ...(Object.keys(nf).length ? { numberFormats: nf } : {}) });
        setPreview(p);
        if (!m) setMapping(p.mapping);
      } catch (e) {
        setError((e as Error).message);
        setPreview(null);
      } finally {
        setLoading(false);
      }
    },
    [type],
  );

  // 改了对应关系 / 工作表 / 类型：稍等一下再预览
  const first = useRef(true);
  useEffect(() => {
    if (!file) return;
    if (first.current) {
      first.current = false;
      return;
    }
    const h = setTimeout(() => void runPreview(file, mapping, sheet, numberFormats), 300);
    return () => clearTimeout(h);
  }, [mapping, sheet, numberFormats]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!isTableFileName(f.name)) {
      setError(t("只能导入 CSV、Excel（.xlsx）或 JSON 表格"));
      return;
    }
    setError("");
    setProgress(0);
    try {
      const ref = await uploadImportFile(f, setProgress).promise;
      const next = { ref: { kind: "upload" as const, id: ref.id }, name: f.name };
      setFile(next);
      first.current = true;
      setMapping(null);
      setNumberFormats({});
      await runPreview(next, null);
    } catch (e) {
      if (!(e as { aborted?: boolean }).aborted) setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  };
  const pickAsset = async (a: { id: string; name: string }) => {
    const next = { ref: { kind: "asset" as const, id: a.id }, name: a.name };
    setFile(next);
    first.current = true;
    setMapping(null);
    setNumberFormats({});
    await runPreview(next, null);
  };
  const reset = () => {
    if (file?.ref.kind === "upload") void dropUpload(file.ref.id);
    setFile(null);
    setPreview(null);
    setMapping(null);
    setSheet(undefined);
    setNumberFormats({});
    setConsent(false);
    setError("");
  };

  const submit = async () => {
    if (!file || !preview || !mapping) return;
    setBusy(true);
    setError("");
    try {
      const r = await startImport({ file: file.ref, type, mapping, ...(sheet ? { sheet } : {}), ...(Object.keys(numberFormats).length ? { numberFormats } : {}), ...(preview.pii.needsConsent && preview.pii.owner ? { consent } : {}) });
      setResult(r);
      if (r.waiting) toast.success(t("已提交给工作空间所有者确认"));
      onImported(r.run);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const askAgent = () => {
    keepUpload.current = true;
    openImportAssistant(assistantPrefill(typeTitle, file?.name ?? ""));
    onClose();
  };

  const options = useMemo(() => (preview ? propertyOptions(preview) : []), [preview]);
  const mappedProps = useMemo(() => (preview && mapping ? preview.type.properties.filter((p) => Object.values(mapping).includes(p.name)) : []), [preview, mapping]);
  const issues = preview ? blockingIssues(preview) : [];
  const warnIssues = preview ? preview.problems.filter((i) => !i.blocking) : [];

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="xl" data-ontology-import-data>
        <DialogHeader>
          <DialogTitle>{t("上传文件导入")}</DialogTitle>
          <DialogDescription>{t("把 CSV 或 Excel 里的数据导入「{type}」：第一行是列名，下面每行一条。按主键对上已有的就更新，没有的就新增。", { type: typeTitle })}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {result ? (
            <ResultView result={result} />
          ) : !file ? (
            <div className="flex flex-col gap-4">
              {types.length > 1 && (
                <label className="flex flex-col gap-1 text-caption text-ink-3">
                  {t("导入到")}
                  <Select value={type} onValueChange={setType}>
                    <SelectTrigger size="sm" className="w-56" aria-label={t("导入到")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {types.map((x) => (
                        <SelectItem key={x.name} value={x.name}>
                          <span data-user-content>{x.title}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )}
              <div
                className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border-strong px-4 py-6 text-center"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void pick(e.dataTransfer.files?.[0]);
                }}
              >
                <Upload aria-hidden className="size-5 text-ink-3" />
                <p className="m-0 text-ui text-ink-2">{t("把文件拖到这里，或者")}</p>
                <Button size="sm" disabled={progress !== null} onClick={() => input.current?.click()} data-ontology-import-upload>
                  {progress !== null ? <Spinner label={t("上传中…")} /> : <Upload aria-hidden />}
                  {progress !== null ? t("上传中 {pct}%", { pct: Math.round(progress * 100) }) : t("选择文件")}
                </Button>
                <p className="m-0 text-caption text-ink-3">{t("CSV、Excel（.xlsx）或 JSON，最多 20 MB、5,000 行")}</p>
                <input
                  ref={input}
                  type="file"
                  accept={ACCEPT}
                  className="hidden"
                  aria-label={t("选择文件")}
                  data-ontology-import-input
                  onChange={(e) => {
                    void pick(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
              <section aria-label={t("从资产库选")} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="m-0 text-caption font-medium text-ink-3">{t("或者从资产库里选一份表格")}</h3>
                  <SearchInput className="ml-auto w-48" value={q} onChange={setQ} aria-label={t("搜索表格")} placeholder={t("搜索表格")} />
                </div>
                {library === null ? (
                  <Spinner label={t("正在加载…")} />
                ) : !library.length ? (
                  <p className="m-0 text-caption text-ink-3">{q ? t("没有找到这个名字的表格") : t("资产库里还没有表格文件")}</p>
                ) : (
                  <ul className="m-0 flex max-h-44 list-none flex-col overflow-y-auto rounded-md border border-border-soft p-1">
                    {library.map((a) => (
                      <li key={a.id}>
                        <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui text-ink hover:bg-hover focus-visible:shadow-focus focus-visible:outline-none" onClick={() => void pickAsset(a)}>
                          <FileSpreadsheet aria-hidden className="size-4 shrink-0 text-ink-3" />
                          <span data-user-content className="min-w-0 truncate">
                            {a.name}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <FileSpreadsheet aria-hidden className="size-4 shrink-0 text-ink-3" />
                <span data-user-content className="min-w-0 truncate text-ui font-medium text-ink" title={file.name}>
                  {file.name}
                </span>
                {preview && <span className="text-caption text-ink-3">{t("{n} 行 · {c} 列", { n: preview.file.rows, c: preview.file.columns.length })}</span>}
                {preview?.file.sheets && (
                  <Select value={sheet ?? preview.file.sheet} onValueChange={setSheet}>
                    <SelectTrigger size="sm" className="w-36" aria-label={t("工作表")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {preview.file.sheets.map((s) => (
                        <SelectItem key={s} value={s}>
                          <span data-user-content>{s}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Button variant="link" size="sm" disabled={busy} onClick={reset}>
                  {t("换一个文件")}
                </Button>
                {canBuild && (
                  <Button variant="ghost" size="sm" className="sm:ml-auto" onClick={askAgent} data-ontology-import-agent>
                    <Sparkles aria-hidden />
                    {t("让 Kumi 帮我对字段")}
                  </Button>
                )}
              </div>
              {!preview ? (
                loading ? <Spinner label={t("正在读取文件…")} /> : null
              ) : (
                <>
                  {preview.tooMany && (
                    <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg">
                      {t("文件有 {rows} 行，一次最多导入 {max} 行：请拆成几个文件分别导入。", { rows: preview.file.rows, max: preview.limits.maxRows })}
                    </p>
                  )}
                  <p className="m-0 text-ui text-ink" data-ontology-import-counts>
                    {t("全部 {rows} 行：{counts}", { rows: preview.file.rows, counts: countsLine(preview.counts) })}
                    {loading && <Spinner className="ml-2 inline-flex" label={t("正在更新预览…")} />}
                  </p>
                  {preview.pii.needsConsent && <ConsentBox preview={preview} consent={consent} onConsent={setConsent} />}
                  {/* 已经同意过保存的个人信息列：不再问一遍，写一句让人知道（走查 8：同一列前后同意 3 次） */}
                  {!!preview.pii.covered?.length && (
                    <p className="m-0 text-caption text-ink-3" data-ontology-import-consent-covered>
                      {t("「{columns}」已经同意过保存，这次不用再同意；界面和 Agent 只看到打码后的值。", { columns: joinList(preview.pii.covered.map((c) => c.column)) })}
                    </p>
                  )}
                  <MappingTable preview={preview} mapping={mapping ?? preview.mapping} options={options} onChange={(col, prop) => setMapping({ ...(mapping ?? preview.mapping), [col]: prop })} />
                  {(issues.length > 0 || warnIssues.length > 0) && (
                    <ul aria-label={t("对应关系的问题")} className="m-0 flex list-none flex-col gap-1 p-0">
                      {[...issues, ...warnIssues].map((i, k) => (
                        <li key={k} className={cn("flex items-start gap-1.5 text-caption break-words", i.blocking ? "text-err-fg" : "text-warn-fg")}>
                          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                          <span className="flex min-w-0 flex-col gap-1">
                            {noteLine(i.note)}
                            {/* 小数点拿不准：两种读法直接给按钮，选了就按它重新预览（不用离开对话框） */}
                            {i.code === "number_format" && i.column && (
                              <span className="flex flex-wrap gap-1.5" data-ontology-import-number-format={i.column}>
                                {([".", ","] as const).map((d) => (
                                  <Button key={d} variant="secondary" size="sm" disabled={loading} onClick={() => setNumberFormats({ ...numberFormats, [i.column!]: d })}>
                                    {d === "." ? t("小数点是「.」（{example} = {asDot}）", { example: String(i.note.params?.example ?? ""), asDot: String(i.note.params?.asDot ?? "") }) : t("小数点是「,」（{example} = {asComma}）", { example: String(i.note.params?.example ?? ""), asComma: String(i.note.params?.asComma ?? "") })}
                                  </Button>
                                ))}
                              </span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {/* 选过的小数点写法：写明并能撤回（选错了改回去重新选） */}
                  {Object.entries(numberFormats).map(([col, d]) => (
                    <p key={col} className="m-0 flex flex-wrap items-center gap-1.5 text-caption text-ink-3" data-ontology-import-number-chosen={col}>
                      {d === "." ? t("「{column}」按「.」作小数点读", { column: col }) : t("「{column}」按「,」作小数点读", { column: col })}
                      <Button
                        variant="link"
                        size="sm"
                        disabled={loading}
                        onClick={() => {
                          const { [col]: _drop, ...rest } = numberFormats;
                          setNumberFormats(rest);
                        }}
                      >
                        {t("重新选")}
                      </Button>
                    </p>
                  ))}
                  {!issues.length && <PreviewTable preview={preview} props={mappedProps} loading={loading} />}
                </>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {error}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {result ? (
            <Button onClick={close}>{t("完成")}</Button>
          ) : (
            <>
              <Button variant="secondary" disabled={busy} onClick={guard.requestClose}>
                {t("取消")}
              </Button>
              <Button disabled={!preview || loading || busy || !canSubmit(preview, consent)} onClick={() => void submit()} data-ontology-import-submit>
                {busy && <Spinner label={t("导入中…")} />}
                {preview ? submitLabel(preview) : t("导入")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 每一列对应哪个属性：列名 + 样例（个人信息打码）→ 属性下拉 + 把握 */
function MappingTable({ preview, mapping, options, onChange }: { preview: ImportPreview; mapping: ImportMapping; options: { value: string; label: string }[]; onChange: (col: string, prop: string | null) => void }) {
  return (
    <section aria-label={t("列和属性的对应关系")} className="flex min-w-0 flex-col gap-2">
      <h3 className="m-0 text-caption font-medium text-ink-3">{t("文件里的每一列，对应「{type}」的哪个属性", { type: preview.type.title })}</h3>
      <ul className="m-0 flex max-h-80 list-none flex-col divide-y divide-divider overflow-y-auto rounded-md border border-border-soft p-0">
        {preview.columns.map((c) => {
          const value = mapping[c.column] ?? "";
          const reason = c.candidates.find((x) => x.id === value)?.reasons[0];
          return (
            <li key={c.column} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2" data-ontology-import-column={c.column}>
              <div className="flex min-w-0 flex-1 basis-56 flex-col">
                <span data-user-content className="truncate text-ui font-medium text-ink" title={c.column}>
                  {c.column}
                </span>
                <span data-user-content className="truncate text-caption text-ink-3">
                  {c.samples?.length ? c.samples.join(" · ") : t("这一列是空的")}
                </span>
                {reason && <span className="truncate text-caption text-ink-3">{noteLine(reason)}</span>}
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <Select value={value || SKIP} onValueChange={(v) => onChange(c.column, v === SKIP ? null : v)}>
                  <SelectTrigger size="sm" className="w-52 max-w-full" aria-label={t("「{column}」对应的属性", { column: c.column })}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {options.map((o) => (
                      <SelectItem key={o.value || SKIP} value={o.value || SKIP}>
                        <span data-user-content={o.value ? true : undefined}>{o.label}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {needsCheck(c, value) && <StatusPill tone="warn">{t("import::请核对")}</StatusPill>}
                {c.pii && <StatusPill tone="info">{t("import::像个人信息")}</StatusPill>}
                {!c.pii && c.piiUnverified && <StatusPill tone="info">{t("import::没能确认")}</StatusPill>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 前几行导入后的样子（个人信息已打码）+ 逐行结果 + 计数 */
function PreviewTable({ preview, props, loading }: { preview: ImportPreview; props: ImportPreview["type"]["properties"]; loading: boolean }) {
  const errors = preview.errors;
  return (
    <section aria-label={t("预览")} className="flex min-w-0 flex-col gap-2" aria-busy={loading}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="m-0 text-caption font-medium text-ink-3">{t("预览前 {n} 行", { n: Math.min(preview.preview.length, preview.limits.previewRows) })}</h3>
      </div>
      <div className="max-h-64 min-w-0 overflow-auto rounded-md border border-border-soft">
        <table className="w-full border-collapse text-caption">
          <thead className="sticky top-0 bg-surface-2">
            <tr>
              <th className="px-2 py-1.5 text-left font-medium whitespace-nowrap text-ink-3">{t("行")}</th>
              <th className="px-2 py-1.5 text-left font-medium whitespace-nowrap text-ink-3">{t("结果")}</th>
              {props.map((p) => (
                <th key={p.name} className="px-2 py-1.5 text-left font-medium whitespace-nowrap text-ink-3" data-user-content>
                  {p.title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.preview.map((r) => (
              <tr key={r.row} className="border-t border-divider align-top">
                <td className="px-2 py-1.5 text-ink-3 tabular-nums">{r.row}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  <StatusPill tone={ACTION_TONE[r.action]}>{ACTION_LABEL[r.action]()}</StatusPill>
                </td>
                {props.map((p) => (
                  <td key={p.name} data-user-content className="max-w-48 truncate px-2 py-1.5 text-ink" title={cellText(r.value[p.name])}>
                    {cellText(r.value[p.name])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {errors.length > 0 && (
        <ul aria-label={t("有问题的行")} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {errors.slice(0, 5).map((e, k) => (
            <li key={k} className="flex items-start gap-1.5 text-caption break-words text-err-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {rowErrorText(e)}
            </li>
          ))}
          {preview.counts.error > 5 && <li className="text-caption text-ink-3">{t("还有 {n} 行有问题，导入时会跳过它们", { n: preview.counts.error - 5 })}</li>}
          {preview.counts.error <= 5 && <li className="text-caption text-ink-3">{t("有问题的行导入时会跳过，其余照常导入")}</li>}
        </ul>
      )}
    </section>
  );
}

/** 个人信息的同意书：所有者勾选同意；别人提交后等所有者同意 */
function ConsentBox({ preview, consent, onConsent }: { preview: ImportPreview; consent: boolean; onConsent: (v: boolean) => void }) {
  return (
    <section aria-label={t("个人信息")} className="flex flex-col gap-2 rounded-md border border-warn-border bg-warn-surface px-3 py-2.5" data-ontology-import-consent>
      <h3 className="m-0 flex items-center gap-1.5 text-ui font-semibold text-ink">
        <ShieldCheck aria-hidden className="size-4 text-warn-fg" />
        {t("含个人信息 · 要工作空间所有者同意才能保存")}
      </h3>
      <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-caption break-words text-ink-2">
        {preview.pii.text.map((l, k) => (
          <li key={k}>{consentLineText(l)}</li>
        ))}
      </ul>
      {preview.pii.owner ? (
        <label className="flex items-start gap-2 text-ui text-ink">
          <Checkbox className="mt-0.5" checked={consent} onCheckedChange={(v) => onConsent(!!v)} data-ontology-import-consent-check />
          {t("我已阅读以上内容，作为工作空间所有者同意保存这些个人信息")}
        </label>
      ) : (
        <p className="m-0 text-caption text-ink-2">{waitingNote(preview.pii.ownerName)}</p>
      )}
    </section>
  );
}

function ResultView({ result }: { result: { run: ImportRun; waiting: boolean } }) {
  const r = result.run;
  if (result.waiting)
    return (
      <p className="m-0 text-ui text-ink" data-ontology-import-result="waiting">
        {t("已提交：工作空间所有者同意后，「{file}」会自动导入「{type}」。你会在这里的「对象」页签里看到它们。", { file: r.file.name, type: r.typeTitle })}
      </p>
    );
  return (
    <div className="flex flex-col gap-2" data-ontology-import-result={r.status}>
      <p className="m-0 text-ui text-ink">{r.status === "done" ? t("已导入「{type}」：{counts}", { type: r.typeTitle, counts: countsLine(r.counts) }) : t("导入中断了：{error}", { error: r.error ?? "" })}</p>
      {r.errors.length > 0 && (
        <ul aria-label={t("有问题的行")} className="m-0 flex list-none flex-col gap-0.5 p-0">
          {r.errors.slice(0, 8).map((e, k) => (
            <li key={k} className="flex items-start gap-1.5 text-caption break-words text-err-fg">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {rowErrorText(e)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
