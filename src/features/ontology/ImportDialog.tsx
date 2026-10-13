import { useEffect, useMemo, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useDialogGuard } from "@/components/useDialogGuard";
import { t } from "@/lib/i18n";
import { diffDefs } from "../../../shared/ontology/diff.ts";
import { errorCode, importDefinition, loadOntology } from "./api";
import { DraftDiff } from "./DraftDiff";
import { COUNT, detailStatus, issueText, parseImport } from "./model";
import { LoadFailed } from "./parts";
import type { OntologyDetail } from "./types";

/** 文件最大 4 MB（服务端定义上限 2 MB，JSON 缩进与转义留余量） */
const MAX_FILE = 4_000_000;

/**
 * 导入定义（计划 M1-9）：粘贴或上传 JSON（导出的定义文件，或直接是定义）→ 先在本地校验形状、显示和当前草稿的差异 →
 * 「导入为草稿」。导入只改草稿，发布另外确认；当前有未发布的修改时写明会被替换。
 */
export function ImportDialog({
  ontologyRef,
  onClose,
  onImported,
}: {
  ontologyRef: string;
  onClose: () => void;
  onImported: (d: OntologyDetail) => void;
}) {
  const [detail, setDetail] = useState<OntologyDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [text, setText] = useState("");
  /** 选了文件：只显示文件名（几百行 JSON 放在框里没法看）；「改为粘贴」再显示输入框 */
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const load = () => {
    setLoadError("");
    loadOntology(ontologyRef).then(setDetail, (e) =>
      setLoadError((e as Error).message),
    );
  };
  useEffect(load, [ontologyRef]);
  const parsed = useMemo(
    () => (text.trim() ? parseImport(text) : null),
    [text],
  );
  const changes = useMemo(
    () => (detail && parsed?.ok ? diffDefs(detail.data.draft, parsed.def) : []),
    [detail, parsed],
  );
  const status = detail ? detailStatus(detail) : null;
  const replacesUnpublished =
    !!status &&
    (status.key === "dirty" || status.key === "draft") &&
    changes.length > 0;
  const guard = useDialogGuard({ busy, dirty: !!text.trim(), onClose });

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) {
      setError(t("文件太大：最多 4 MB"));
      return;
    }
    setError("");
    setText(await f.text());
    setFileName(f.name);
  };
  const submit = async () => {
    if (!detail || !parsed?.ok || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await importDefinition(
        ontologyRef,
        parsed.def,
        detail.data.draftHash,
      );
      toast.success(t("已导入为草稿"), {
        description: t("检查无误后点「发布」生效。"),
      });
      onClose();
      onImported(next);
    } catch (e) {
      if (errorCode(e) === "conflict") {
        setError(t("草稿刚被别人改过，已刷新。看一下差异再导入。"));
        load();
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={guard.onOpenChange}>
      {guard.dialog}
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t("导入定义")}</DialogTitle>
          <DialogDescription>
            {detail
              ? t("导入到「{name}」的草稿。只改草稿，发布前不影响 Kumi 的回答。", {
                  name: detail.name,
                })
              : t("导入后成为草稿，发布前不影响 Kumi 的回答。")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {loadError ? (
            <LoadFailed message={loadError} onRetry={load} />
          ) : !detail ? (
            <Spinner label={t("正在加载…")} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => file.current?.click()}
                >
                  <Upload />
                  {fileName ? t("换一个文件") : t("选择 JSON 文件")}
                </Button>
                {fileName ? (
                  <>
                    <span
                      data-user-content
                      className="min-w-0 truncate text-ui text-ink"
                      title={fileName}
                    >
                      {fileName}
                    </span>
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        setFileName("");
                        setText("");
                      }}
                    >
                      {t("改为粘贴")}
                    </Button>
                  </>
                ) : (
                  <span className="text-caption text-ink-3">
                    {t("或者把定义粘贴到下面")}
                  </span>
                )}
                <input
                  ref={file}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  aria-label={t("选择 JSON 文件")}
                  data-ontology-import-file
                  onChange={(e) => {
                    void pickFile(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </div>
              {!fileName && (
                <Textarea
                  aria-label={t("定义（JSON）")}
                  value={text}
                  rows={6}
                  className="max-h-48 font-mono text-caption"
                  placeholder={'{ "types": [ … ], "metrics": [ … ] }'}
                  onChange={(e) => setText(e.target.value)}
                />
              )}
              {parsed && !parsed.ok && (
                <div
                  role="alert"
                  className="flex flex-col gap-1 rounded-md bg-err-surface px-3 py-2 text-ui text-err-fg"
                >
                  <p className="m-0 font-medium">{parsed.error}</p>
                  {parsed.issues?.slice(0, 8).map((i, k) => (
                    <p key={k} className="m-0 text-caption">
                      <code className="font-mono">{i.path || "/"}</code>{" "}
                      {issueText(i)}
                    </p>
                  ))}
                  {(parsed.issues?.length ?? 0) > 8 && (
                    <p className="m-0 text-caption">
                      {COUNT.moreIssues(parsed.issues!.length - 8)}
                    </p>
                  )}
                </div>
              )}
              {parsed?.ok && (
                <section
                  aria-label={t("和当前草稿相比")}
                  className="flex flex-col gap-2 rounded-lg border border-border-soft p-3"
                >
                  <h3 className="m-0 text-caption font-medium text-ink-3">
                    {t("和当前草稿相比")}
                  </h3>
                  <DraftDiff
                    changes={changes}
                    def={parsed.def}
                    before={detail.data.draft}
                    emptyText={t("和当前草稿完全一样，不用导入")}
                  />
                </section>
              )}
              {replacesUnpublished && (
                <p className="m-0 rounded-md bg-warn-surface px-3 py-2 text-ui text-warn-fg">
                  {t(
                    "当前草稿里还有没发布的修改，导入后会被这份定义替换。需要的话先在 ⋯ 里导出定义。",
                  )}
                </p>
              )}
              {error && (
                <p role="alert" className="m-0 text-ui text-err-fg">
                  {error}
                </p>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={guard.requestClose}
          >
            {t("取消")}
          </Button>
          <Button
            disabled={!detail || !parsed?.ok || !changes.length || busy}
            onClick={() => void submit()}
            data-ontology-import-submit
          >
            {busy ? t("导入中…") : t("导入为草稿")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
