import { useCallback, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PreviewPanel } from "../cards/PreviewPanel";
import type { PreviewView } from "../../../shared/cards/types";
import { t } from "@/lib/i18n";

export type ToolConfirmRequest = { label: string; args: Record<string, unknown>; preview?: PreviewView };

/**
 * 界面发起的、需要用户确认的事（交互卡片 §5.6）：写工具的确认（与会话里的确认卡同一套预览，可改 editable 字段）、打开外部链接。
 * 都由 Kumi 页面渲染；界面只拿到结果，或被拒绝时的错误。
 *   - confirmTool(req) → 允许时返回（可能改过的）参数，拒绝时返回 null
 *   - confirmLink(url) → 是否打开
 */
export function useUiPrompts(): { prompts: ReactNode; confirmTool: (req: ToolConfirmRequest) => Promise<Record<string, unknown> | null>; confirmLink: (url: string) => Promise<boolean> } {
  const [tool, setTool] = useState<(ToolConfirmRequest & { resolve: (v: Record<string, unknown> | null) => void }) | null>(null);
  const [link, setLink] = useState<{ url: string; resolve: (v: boolean) => void } | null>(null);
  const confirmTool = useCallback((req: ToolConfirmRequest) => new Promise<Record<string, unknown> | null>((resolve) => setTool({ ...req, resolve })), []);
  const confirmLink = useCallback((url: string) => new Promise<boolean>((resolve) => setLink({ url, resolve })), []);
  const prompts = (
    <>
      {tool && (
        <ToolConfirmDialog
          req={tool}
          onDone={(v) => {
            tool.resolve(v);
            setTool(null);
          }}
        />
      )}
      {link && (
        <ConfirmDialog
          open
          title={t("打开外部链接？")}
          description={
            <span className="flex flex-col gap-1.5">
              <span>{t("应用想在新窗口打开这个地址：")}</span>
              <span className="break-all font-mono text-caption text-ink">{link.url}</span>
            </span>
          }
          confirmLabel={t("打开")}
          tone="primary"
          onClose={() => {
            link.resolve(false);
            setLink(null);
          }}
          onConfirm={async () => {
            link.resolve(true);
            setLink(null);
          }}
        />
      )}
    </>
  );
  return { prompts, confirmTool, confirmLink };
}

function ToolConfirmDialog({ req, onDone }: { req: ToolConfirmRequest; onDone: (args: Record<string, unknown> | null) => void }) {
  const [args, setArgs] = useState(req.args);
  const [editing, setEditing] = useState(false);
  const done = useRef(false);
  const finish = (v: Record<string, unknown> | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  const canModify = !!req.preview && req.preview.editable.length > 0;
  return (
    <Dialog open onOpenChange={(o) => !o && finish(null)}>
      <DialogContent className="max-w-lg" data-approval="ui">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="inline-flex size-5 items-center justify-center rounded-full bg-warn-bg text-warn-fg">
              <AlertTriangle className="size-3" />
            </span>
            {t("需要你确认：{name}", { name: req.label })}
          </DialogTitle>
          <DialogDescription>{t("应用要执行一个有副作用的操作，确认后才会执行。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {req.preview ? (
            <PreviewPanel preview={req.preview} args={args} editing={editing} onArgs={setArgs} />
          ) : (
            <pre className="m-0 max-h-64 overflow-auto rounded-md border border-border-soft bg-surface-2 p-3 font-mono text-caption break-all whitespace-pre-wrap text-ink-2">{JSON.stringify(args, null, 2)}</pre>
          )}
        </DialogBody>
        <DialogFooter
          start={
            canModify && (
              <Button variant="ghost" aria-pressed={editing} onClick={() => setEditing(!editing)}>
                <Pencil />
                {editing ? t("收起修改") : t("修改")}
              </Button>
            )
          }
        >
          <Button variant="secondary" onClick={() => finish(null)}>
            {t("拒绝")}
          </Button>
          <Button onClick={() => finish(args)}>{t("允许执行")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
