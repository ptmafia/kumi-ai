import { useId, useState } from "react";
import { toast } from "sonner";
import { api, setWorkspace } from "@/api";
import { replaceRoute } from "@/app/useRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";

/** 删除时一起删掉的内容（弹窗里逐条写清；服务端 server/workspace-delete.ts 逐表删除） */
export const deletedItems = (): string[] => [
  t("全部会话与运行记录"),
  t("资产库里的文件、页面、应用与数据表；已发布的应用会停用"),
  t("本体、自动规则与自动化"),
  t("模型连接、系统集成与它们的凭据"),
  t("成员、邀请与 API Key：成员会立即失去访问"),
  t("用量、账单与操作审计记录"),
];

/** 名称要与工作空间名完全一致才能删（服务端同样核对 confirmName） */
export const nameMatches = (typed: string, name: string): boolean => typed === name;

/**
 * 弹窗正文（纯展示，可静态渲染测试）：会删掉什么、输入名称确认、服务端拒绝的原因。
 */
export function DeleteWorkspaceBody({ name, typed, onType, error, busy }: { name: string; typed: string; onType: (v: string) => void; error: string | null; busy: boolean }) {
  const inputId = useId();
  const hintId = useId();
  return (
    <>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-ui text-ink-2">
        {deletedItems().map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={inputId} className="text-ui font-medium text-ink">
          {t("输入工作空间名称确认")}
        </label>
        <p id={hintId} className="m-0 text-caption break-words text-ink-3">
          {t("请输入「{name}」", { name })}
        </p>
        <Input id={inputId} value={typed} onChange={(e) => onType(e.target.value)} aria-describedby={hintId} autoComplete="off" spellCheck={false} disabled={busy} autoFocus />
      </div>
      {error && (
        <p role="alert" className="m-0 rounded-md bg-err-surface px-3 py-2 text-ui break-words text-err-fg">
          {error}
        </p>
      )}
    </>
  );
}

/** 删除工作空间的弹窗：删完切到服务端给的下一个工作空间（没有别的时服务端新建一个），回到首页 */
export function DeleteWorkspaceDialog({ open, onClose, workspace, refresh }: { open: boolean; onClose: () => void; workspace: { id: string; name: string }; refresh: () => Promise<void> }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    onClose();
    setTyped("");
    setError(null);
  };
  const ok = nameMatches(typed, workspace.name);
  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ deleted: { id: string; name: string }; next: { id: string; name: string }; ptengineRecordsLeft?: number }>(`/workspaces/${encodeURIComponent(workspace.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ confirmName: typed }),
      });
      setWorkspace(r.next.id);
      await refresh();
      replaceRoute({ name: "home" });
      setBusy(false);
      onClose();
      setTyped("");
      toast.success(t("已删除工作空间「{name}」", { name: r.deleted.name }));
      // A/B 测试在 Ptengine 里的记录没能全删（Ptengine 暂时不可用、档案要重新连接……）：告诉用户可以在 Ptengine 里删
      if (r.ptengineRecordsLeft) toast.info(t("还有 {n} 条 A/B 测试或站内触达的记录留在 Ptengine 里（都已停止或还是草稿，不影响访客），可以在 Ptengine 里删除", { n: r.ptengineRecordsLeft }), { duration: 12_000 });
    } catch (e) {
      // 服务端拒绝（名称不一致、有运行在跑、订阅还在续费…）：原因写在弹窗里，弹窗不关
      setError(t("删除失败：{error}", { error: (e as Error).message }));
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(v) => !v && close()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle className="break-words">{t("删除工作空间「{name}」？", { name: workspace.name })}</DialogTitle>
          <DialogDescription>{t("删除后不能恢复，下面这些会一起删除：")}</DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogBody>
            <DeleteWorkspaceBody name={workspace.name} typed={typed} onType={(v) => (setTyped(v), setError(null))} error={error} busy={busy} />
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={close}>
              {t("取消")}
            </Button>
            <Button type="submit" variant="danger" disabled={busy || !ok}>
              {busy && <Spinner aria-hidden />}
              {busy ? t("删除中…") : t("删除")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 「工作空间设置 → 数据与存储」底部的危险操作区：只给所有者（调用方判断） */
export function DeleteWorkspaceSection({ workspace, refresh }: { workspace: { id: string; name: string }; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <section id="delete-workspace" aria-labelledby="data-delete-workspace" className="mx-4 md:mx-8 mb-8 flex max-w-2xl flex-col gap-2">
      <h2 id="data-delete-workspace" className="m-0 text-ui font-semibold text-ink">
        {t("删除工作空间")}
      </h2>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-err-border px-4 py-3">
        <p className="m-0 min-w-0 flex-1 basis-64 text-ui text-ink-2">{t("删除这个工作空间和里面的全部内容，不能恢复。只有所有者能删除。")}</p>
        <Button size="sm" variant="danger-soft" onClick={() => setOpen(true)}>
          {t("删除工作空间")}
        </Button>
      </div>
      <DeleteWorkspaceDialog open={open} onClose={() => setOpen(false)} workspace={workspace} refresh={refresh} />
    </section>
  );
}
