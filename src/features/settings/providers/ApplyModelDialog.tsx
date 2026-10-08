import { useState } from "react";
import { toast } from "sonner";
import { patch, put } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { agentModelLabel } from "@/app/agentInfo";
import { go } from "@/app/useRoute";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { applyModelCandidates, withProvider } from "./applyModel";

/**
 * 「让 Agent 用它」（走查 K-03、K-04）：模型连接测试成功后，选哪些 Agent 改用这个连接（默认勾上还在用演示模型的），
 * 顺便把它设为工作空间默认模型（以后新建的 Agent 默认用它）。逐个保存 Agent，失败的单独说明。
 */
export function ApplyModelDialog({ provider, data, refresh, onClose, onDone }: { provider: Resource; data: Bootstrap; refresh: () => Promise<void>; onClose: () => void; onDone: () => void }) {
  const candidates = applyModelCandidates(data.resources, provider.id);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(candidates.filter((c) => c.checked).map((c) => c.agent.id)));
  const isDefault = data.settings.defaultProviderId === provider.id;
  // 还没设过默认模型时默认勾上：第一条模型连接通常就是团队要用的那一条
  const [makeDefault, setMakeDefault] = useState(!data.settings.defaultProviderId);
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setChecked((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set([...s, id])));
  const chosen = candidates.filter((c) => checked.has(c.agent.id)).map((c) => c.agent as Resource<AgentConfig>);
  const nothing = chosen.length === 0 && !(makeDefault && !isDefault);

  const submit = async () => {
    if (nothing || busy) return;
    setBusy(true);
    const failed: string[] = [];
    let error = "";
    for (const a of chosen) {
      try {
        await put(`/resources/${a.id}`, { kind: "agent", name: a.name, data: withProvider(a.data, provider.id) });
      } catch (e) {
        failed.push(a.name);
        error = (e as Error).message;
      }
    }
    try {
      if (makeDefault && !isDefault) await patch("/settings/default-model", { providerId: provider.id });
    } catch (e) {
      toast.error(t("没能设为默认模型：{error}", { error: (e as Error).message }));
    }
    await refresh().catch(() => {});
    setBusy(false);
    const done = chosen.length - failed.length;
    if (failed.length) toast.error(t("有 {n} 个 Agent 没能切换：{error}", { n: failed.length, error }));
    if (done > 0)
      toast.success(done === 1 ? t("1 个 Agent 已改用「{name}」", { name: provider.name }) : t("{n} 个 Agent 已改用「{name}」", { n: done, name: provider.name }), {
        action: { label: t("开始会话"), onClick: () => go({ name: "home" }) },
      });
    else if (!failed.length) toast.success(t("已设为默认模型"));
    if (!failed.length) onDone();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("让 Agent 用「{name}」", { name: provider.name })}</DialogTitle>
          <DialogDescription>{t("勾选的 Agent 会改用这个模型连接，下一次运行起生效。")}</DialogDescription>
        </DialogHeader>
        {candidates.length === 0 ? (
          <p className="m-0 text-ui text-ink-3">{t("你能编辑的 Agent 都已经在用它了。")}</p>
        ) : (
          <ul aria-label={t("要切换的 Agent")} className="m-0 max-h-[40vh] list-none overflow-y-auto rounded-lg border border-border-soft bg-surface p-0 px-3">
            {candidates.map(({ agent }) => (
              <li key={agent.id} className="border-b border-divider last:border-0">
                <label className="flex cursor-pointer items-center gap-3 py-2.5">
                  <Checkbox checked={checked.has(agent.id)} onCheckedChange={() => toggle(agent.id)} aria-label={agent.name} />
                  <AgentAvatar color={agent.data?.color} size="xs" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui font-medium text-ink">{agent.name}</span>
                    <span className="truncate text-caption text-ink-3">{t("现在：{model}", { model: agentModelLabel(agent, data.resources) })}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {!isDefault && (
          <label className="flex items-start gap-2 text-ui text-ink-2">
            <Checkbox className="mt-0.5" checked={makeDefault} onCheckedChange={(v) => setMakeDefault(!!v)} />
            {t("设为默认模型：以后新建的 Agent 默认用它")}
          </label>
        )}
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={nothing || busy} onClick={() => void submit()}>
            {busy ? t("切换中…") : chosen.length > 0 ? (chosen.length === 1 ? t("切换 1 个 Agent") : t("切换 {n} 个 Agent", { n: chosen.length })) : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
