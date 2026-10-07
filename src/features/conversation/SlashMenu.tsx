import { BookOpen, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import type { SlashCommand } from "./slash";
import { t } from "@/lib/i18n";

const KIND = {
  template: { label: t("模板"), Icon: FileText },
  skill: { label: t("kind::技能"), Icon: BookOpen },
} as const;

/** 输入框上方的斜杠命令菜单：列出匹配的模板与技能，↑↓ 选择、Enter / 点击填入（spec §4 Phase 3）。 */
export function SlashMenu({ commands, activeIndex, onPick }: { commands: SlashCommand[]; activeIndex: number; onPick: (c: SlashCommand) => void }) {
  if (!commands.length) return null;
  return (
    <ul role="listbox" aria-label={t("斜杠命令")} className="mb-2 max-h-64 overflow-y-auto rounded-lg border border-border-soft bg-surface p-1 shadow-pop">
      {commands.map((c, i) => {
        const k = KIND[c.kind];
        const active = i === activeIndex;
        return (
          <li
            key={`${c.kind}:${c.name}`}
            role="option"
            aria-selected={active}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(c);
            }}
            className={cn("flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-ui", active ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2")}
          >
            <k.Icon className="size-3.5 shrink-0 text-ink-3" />
            <span className="font-mono">/{c.name}</span>
            <span className="rounded-xs bg-surface-2 px-1.5 py-0.5 text-micro text-ink-3">{k.label}</span>
            {c.description && <span className="min-w-0 flex-1 truncate text-caption text-ink-3">{c.description}</span>}
          </li>
        );
      })}
    </ul>
  );
}
