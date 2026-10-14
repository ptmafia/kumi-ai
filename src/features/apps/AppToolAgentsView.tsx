import type { AppDetail } from "../../../shared/types";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { t } from "@/lib/i18n";

/**
 * 给 Agent 用的工具（spec 2026-10-06 §8.5）：应用声明的工具，以及哪些 Agent 可以调用它们。
 * 勾选只影响你自己（安装是按人的）：别人用同一个 Agent 时，要他们自己也勾上。
 */
export function AppToolAgentsView({ detail, busy, onChange }: { detail: AppDetail; busy: boolean; onChange: (toolAgents: string[]) => void }) {
  const tools = detail.manifest.tools;
  if (!tools.length) return <p className="m-0 text-ui text-ink-3">{t("这个应用没有提供工具。")}</p>;
  const selected = new Set(detail.install.toolAgents);
  // 可选项：全部 Agent，Kumi 在首位（toolAgentChoices）；detail.agents 是插槽用的、不含 Kumi
  const choices = detail.toolAgentChoices ?? detail.agents;
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {tools.map((tool) => (
          <li key={tool.name} className="flex items-start gap-2 text-ui">
            <span className="min-w-0 flex-1 text-ink-2" title={tool.name}>
              {tool.description || <code className="font-mono text-caption">{tool.name}</code>}
            </span>
            {(tool.effect === "write" || tool.approval) && <Badge variant="warn">{t("需要你确认")}</Badge>}
          </li>
        ))}
      </ul>
      {detail.manifest.network.length > 0 && <p className="m-0 text-caption text-ink-3">{t("工具可以访问：{hosts}", { hosts: detail.manifest.network.join(t("、")) })}</p>}
      <div className="flex flex-col gap-1.5">
        <p className="m-0 text-ui font-medium text-ink">{t("哪些 Agent 可以用这些工具")}</p>
        {/* 安装是按人的：勾选只对你自己生效（设置清晰度走查 P-01） */}
        <p className="m-0 text-caption text-ink-3">{t("只对你自己生效：你和这些 Agent 会话时它们能用这些工具。别人用同一个 Agent 时，要对方在自己的「权限」里也勾上。勾选后立即保存。")}</p>
        {choices.length === 0 && <p className="m-0 text-caption text-ink-3">{t("这个工作空间还没有 Agent。")}</p>}
        {choices.map((a) => (
          <label key={a.id} className="flex items-center gap-2 text-ui text-ink-2">
            <Checkbox
              checked={selected.has(a.id)}
              disabled={busy}
              onCheckedChange={(v) => onChange(v ? [...selected, a.id] : [...selected].filter((id) => id !== a.id))}
              aria-label={a.name}
            />
            {a.name}
          </label>
        ))}
      </div>
    </div>
  );
}
