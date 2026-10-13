import { useState } from "react";
import { toast } from "sonner";
import { fetchFullResource } from "@/lib/useFullResource";
import { patch, put } from "@/api";
import type { AgentConfig, Bootstrap, Resource } from "../../../../shared/types";
import { agentModelLabel } from "@/app/agentInfo";
import { go } from "@/app/useRoute";
import { AgentAvatar, agentAvatarProps } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ChoiceList } from "@/components/ChoiceList";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/lib/i18n";
import { applyModelCandidates, withProvider } from "./applyModel";
import { hiddenAgentIds } from "@/app/hiddenAgents";

/**
 * 「让 Kumi 用它」（走查 K-03、K-04；一致性审查附录 A-8：干活的是 Kumi）：模型连接测试成功后，主要是设为工作空间默认模型——
 * Kumi 在「Kumi 助手 → 默认模型」选「工作空间默认」时跟着它走，以后新建的 Agent 也默认用它（没设过默认、或现在不是默认时默认勾上）。
 * 工作空间里有专用 Agent 时，下面再列「也让这些 Agent 改用它」（默认勾上还在用演示模型的）；逐个保存 Agent，失败的单独说明。
 */
export function ApplyModelDialog({ provider, data, refresh, onClose, onDone }: { provider: Resource; data: Bootstrap; refresh: () => Promise<void>; onClose: () => void; onDone: () => void }) {
  const candidates = applyModelCandidates(data.resources, provider.id, hiddenAgentIds(data.settings));
  const [checked, setChecked] = useState<Set<string>>(() => new Set(candidates.filter((c) => c.checked).map((c) => c.agent.id)));
  const isDefault = data.settings.defaultProviderId === provider.id;
  // 现在不是默认时默认勾上：按钮写的就是「让 Kumi 用它」，Kumi 跟着工作空间默认模型走
  const [makeDefault, setMakeDefault] = useState(!isDefault);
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
        // 列表里是摘要（不带提示词）：按最新全文改模型再保存
        const latest = await fetchFullResource(a);
        await put(`/resources/${a.id}`, { kind: "agent", name: latest.name, data: withProvider(latest.data, provider.id) });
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
    else if (!failed.length) toast.success(t("已设为默认模型，Kumi 下一次对话起用它"), { action: { label: t("开始会话"), onClick: () => go({ name: "home" }) } });
    if (!failed.length) onDone();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>{t("让 Kumi 用「{name}」", { name: provider.name })}</DialogTitle>
          <DialogDescription>{t("设为默认模型后，Kumi 下一次对话起就用它；回答质量和费用可能变化。")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {isDefault ? (
            <p className="m-0 text-ui text-ink-2">{t("它已经是默认模型，Kumi 正在用它。")}</p>
          ) : (
            <label className="flex items-start gap-2 text-ui text-ink-2">
              <Checkbox className="mt-0.5" checked={makeDefault} onCheckedChange={(v) => setMakeDefault(!!v)} />
              {t("设为默认模型：Kumi 和以后新建的 Agent 都用它")}
            </label>
          )}
          {candidates.length > 0 && (
            <ChoiceList
              label={t("也让这些 Agent 改用它")}
              groups={[{ key: "builtin", title: t("内置助手") }]}
              items={candidates.map(({ agent, builtin }) => ({
                id: agent.id,
                label: agent.name,
                searchText: agent.data?.description,
                checked: checked.has(agent.id),
                leading: <AgentAvatar {...agentAvatarProps(agent)} size="xs" />,
                ...(builtin ? { group: "builtin" } : {}),
                description: t("现在：{model}", { model: agentModelLabel(agent, data.resources) }),
              }))}
              onToggle={(id) => toggle(id)}
            />
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t("取消")}
          </Button>
          <Button disabled={(nothing && !isDefault) || busy} onClick={() => (nothing ? onDone() : void submit())}>
            {busy ? t("保存中…") : nothing && isDefault ? t("完成") : t("保存")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
