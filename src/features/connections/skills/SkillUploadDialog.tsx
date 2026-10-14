import { useState, type DragEvent } from "react";
import { Download, Upload } from "lucide-react";
import { toast } from "sonner";
import { download, post } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatKB } from "@/lib/format";
import { cn } from "@/lib/utils";
import { UPLOAD_LIMITS, bytesToBase64, checkSkillFile } from "./skills";
import { t } from "@/lib/i18n";

/**
 * 上传技能（spec §10.3：一次性动作，用居中弹窗，支持拖放）。前端先查扩展名与 4 MB；按块转 base64 后 POST /skills。
 * 服务端的其余限制在选择文件前就列出来；同名技能服务端返回 409，提示原样显示（spec §17 第 10 条）。
 * 没有 <form>：文件选择走 input[type=file]，导入靠「导入技能」按钮，Enter 不会隐式提交——`busy` 挡重入，
 * `!file || !!problem` 挡无效或未选择，`onOpenChange` 里 `busy` 挡住忙碌中关闭。
 */
export function SkillUploadDialog({ open, onClose, onUploaded }: { open: boolean; onClose: () => void; onUploaded: () => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const pick = (f: File | null | undefined) => {
    setFile(f ?? null);
    setProblem(f ? checkSkillFile(f) : null);
  };
  const reset = () => {
    setFile(null);
    setProblem(null);
    setOver(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    pick(e.dataTransfer.files?.[0]);
  };
  const submit = async () => {
    if (busy || !file || problem) return;
    setBusy(true);
    try {
      const base64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      await post("/skills", { filename: file.name, base64 });
      await onUploaded();
      toast.success(t("技能已上传，Kumi 做相关任务时会用上"));
      reset();
      onClose();
    } catch (e) {
      toast.error(t("上传技能失败：{error}", { error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v || busy) return;
        reset();
        onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{t("上传技能")}</DialogTitle>
          {/* 格式说明与示例从技能页工具栏挪到这里（UX 审查 #13）：要上传的人才需要 */}
          <DialogDescription>{t("每次上传一个技能。支持标准 SKILL.md 和 ZIP 技能包，保留 references/、assets/ 与 scripts/。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
            className={cn(
              "flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center transition-colors duration-fast",
              over ? "border-ink bg-selected" : "border-border-strong bg-surface-2 hover:bg-hover",
            )}
          >
            <Upload className="size-6 text-ink-3" aria-hidden />
            <span className="text-ui font-medium text-ink">{file ? file.name : t("把文件拖到这里，或点击选择")}</span>
            <span className="text-caption text-ink-3">{file ? formatKB(file.size) : t("SKILL.md 或 ZIP · 最大 4 MB")}</span>
            <input type="file" accept=".md,.zip" aria-label={t("上传技能文件")} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          {problem && (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {problem}
            </p>
          )}
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-caption text-ink-3">
            {UPLOAD_LIMITS.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <p className="m-0 text-caption text-ink-3">{t("技能不会自动获得工具权限。技能里的脚本在「执行服务」的隔离环境里运行；平台还没有开通执行服务时，脚本不会执行。")}</p>
          <Button
            variant="link"
            size="sm"
            className="self-start px-0"
            onClick={() => download("/skills/example", "SKILL.md").catch((e) => toast.error(t("下载失败：{error}", { error: (e as Error).message })))}
          >
            <Download />
            {t("下载示例 SKILL.md")}
          </Button>
        </DialogBody>
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              reset();
              onClose();
            }}
          >
            {t("取消")}
          </Button>
          <Button disabled={busy || !file || !!problem} onClick={() => void submit()}>
            {busy && <Spinner aria-hidden className="size-3.5" />}
            {busy ? t("上传中…") : t("上传技能")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
