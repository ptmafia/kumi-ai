import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, put } from "@/api";
import type { AgentConfig, Resource } from "../../../../shared/types";
import { EmptyState } from "@/components/EmptyState";
import { Button } from "@/components/ui/button";
import { ChoiceList } from "@/components/ChoiceList";
import { useBuilderAgentIds } from "@/app/builderAgents";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { bindOptions, bindPayload, boundToast, type BindOption } from "./bind";

/**
 * 「绑定到 Agent…」对话框（K-12）：列出看得到的 Agent（多选），有编辑权限的才能勾；保存时逐个按最新配置追加这个集成。
 * 集成详情与会话里的集成卡片共用。
 */
export function BindAgentsDialog({
  integration,
  draft,
  perUser,
  open,
  onClose,
  onBound,
}: {
  integration: { id: string; name: string };
  /** 还是草稿：绑定了运行时也不提供，要写明（设置清晰度走查 C-07） */
  draft?: boolean;
  /** 每个人连接自己的账号：用这个 Agent 的人都要先连 */
  perUser?: boolean;
  open: boolean;
  onClose: () => void;
  onBound?: () => void | Promise<void>;
}) {
  const [options, setOptions] = useState<BindOption[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const builders = useBuilderAgentIds();

  useEffect(() => {
    if (!open) return;
    let live = true;
    setOptions(null);
    setFailed(null);
    setPicked(new Set());
    api<Resource[]>("/resources")
      .then((list) => live && setOptions(bindOptions(list, integration.id, builders)))
      .catch((e) => live && setFailed((e as Error).message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 打开时取一次；构建助手的 id 不会在对话框打开期间变化
  }, [open, integration.id]);

  const save = async () => {
    if (!picked.size || saving) return;
    setSaving(true);
    const done: string[] = [];
    try {
      for (const id of picked) {
        const latest = await api<Resource<AgentConfig>>(`/resources/${id}`);
        const body = bindPayload(latest, integration.id);
        if (body) await put(`/resources/${id}`, body);
        done.push(latest.name);
      }
      toast.success(boundToast(done));
      await onBound?.();
      onClose();
    } catch (e) {
      if (done.length) toast.success(boundToast(done));
      toast.error(t("没能绑定：{error}", { error: (e as Error).message }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("把「{name}」绑定到 Agent", { name: integration.name })}</DialogTitle>
          <DialogDescription>
            {[
              t("绑定后，Agent 运行时可以调用这个集成的动作。只能选你有编辑权限的 Agent；要解除绑定，到 Agent 的编辑页去掉。"),
              draft ? t("这个集成还是草稿，发布后 Agent 才能调用。") : "",
              perUser ? t("每个用这些 Agent 的人都要先连接自己的账号。") : "",
            ]
              .filter(Boolean)
              .join(" ")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {failed ? (
            <p role="alert" className="m-0 text-ui text-err-fg">
              {t("没能读取 Agent 列表：{error}", { error: failed })}
            </p>
          ) : !options ? (
            <Spinner label={t("加载中…")} />
          ) : !options.length ? (
            <EmptyState compact title={t("还没有 Agent")} description={t("先新建一个 Agent，再回来绑定。")} />
          ) : (
            <ChoiceList
              label={t("Agent")}
              items={options.map((o) => ({
                id: o.id,
                label: o.name,
                searchText: o.description,
                checked: o.bound || picked.has(o.id),
                disabled: !o.selectable || saving,
                reason: o.reason,
              }))}
              onToggle={(id, v) =>
                setPicked((s) => {
                  const next = new Set(s);
                  if (v) next.add(id);
                  else next.delete(id);
                  return next;
                })
              }
            />
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={!picked.size || saving} onClick={() => void save()}>
            {saving && <Spinner aria-hidden className="size-3.5" />}
            {saving ? t("保存中…") : picked.size > 1 ? t("绑定到 {n} 个 Agent", { n: picked.size }) : t("绑定")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
