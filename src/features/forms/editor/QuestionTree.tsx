import { useRef } from "react";
import { Plus } from "lucide-react";
import type { QuestionType } from "../../../../shared/forms/form.ts";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { QUESTION_TYPES, TYPE_GROUP_LABEL, typeLabel, type QuestionTree as Tree } from "../model";
import type { Selection } from "./useFormEditor";

const ROW = "relative hit-area flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui outline-none transition-colors duration-fast ease-standard hover:bg-hover focus-visible:shadow-focus";

/**
 * 左栏题目树（静态稿 03 左上）：开始页、各步骤（步骤上写跳转规则数）、题目（题号 + 题型）、说明、结束页（写有几条规则跳到它）。
 * 点一行选中它（右下显示属性、中间预览跳过去）；底部「加题 / 说明 / 步骤」——在选中项后面插入。只读时不能加。
 */
export function QuestionTree({
  tree,
  selected,
  onSelect,
  onAddQuestion,
  onAddNote,
  onAddStep,
  onAddEnding,
  onAddWelcome,
  canAdd,
}: {
  tree: Tree;
  selected: Selection;
  onSelect: (s: NonNullable<Selection>) => void;
  onAddQuestion: (type: QuestionType) => void;
  onAddNote: () => void;
  onAddStep: () => void;
  onAddEnding: () => void;
  /** 还没开开始页时才有 */
  onAddWelcome?: () => void;
  canAdd: boolean;
}) {
  const picked = useRef(false);
  const isSel = (kind: string, id: string) => selected?.kind === kind && selected.id === id;
  return (
    <nav aria-label={t("题目")} className="flex flex-col gap-0.5" data-question-tree>
      <button type="button" data-tree-form className={cn(ROW, "text-ink-2", isSel("form", "form") && "bg-selected text-ink")} aria-current={isSel("form", "form") || undefined} onClick={() => onSelect({ kind: "form", id: "form" })}>
        <span className="min-w-0 flex-1 truncate">{tree.title || t("未命名")}</span>
        <span className="shrink-0 text-micro text-ink-3">{t("标题与说明")}</span>
      </button>
      {tree.welcome?.enabled && (
        <button type="button" className={cn(ROW, "font-medium text-ink", isSel("welcome", "welcome") && "bg-selected")} aria-current={isSel("welcome", "welcome") || undefined} onClick={() => onSelect({ kind: "welcome", id: "welcome" })}>
          <span className="min-w-0 flex-1 truncate">{t("开始页")}</span>
        </button>
      )}
      {tree.steps.map((s) => (
        <div key={s.id} className="mt-1 flex flex-col gap-0.5">
          <button type="button" data-tree-step={s.id} className={cn(ROW, "font-medium text-ink", isSel("step", s.id) && "bg-selected")} aria-current={isSel("step", s.id) || undefined} onClick={() => onSelect({ kind: "step", id: s.id })}>
            <span className="min-w-0 flex-1 truncate">{tree.steps.length > 1 ? t("第 {n} 步 · {title}", { n: s.index + 1, title: s.title || t("未命名") }) : s.title || t("题目")}</span>
            {s.logicCount > 0 && <span className="shrink-0 text-micro font-normal text-ink-3">{t("跳转 {n}", { n: s.logicCount })}</span>}
          </button>
          {s.items.length === 0 && <p className="m-0 py-1 pl-6 text-caption text-ink-3">{t("这一步还没有题")}</p>}
          {s.items.map((it) => (
            <button
              key={it.id}
              type="button"
              data-tree-item={it.id}
              className={cn(ROW, "pl-5 text-ink-2", isSel(it.kind, it.id) && "bg-selected text-ink")}
              aria-current={isSel(it.kind, it.id) || undefined}
              onClick={() => onSelect({ kind: it.kind, id: it.id })}
            >
              <span className="w-5 shrink-0 text-caption text-ink-3 tabular-nums">{it.number ?? "·"}</span>
              <span className={cn("min-w-0 flex-1 truncate", it.kind === "note" && "text-ink-3")}>{it.title || (it.kind === "note" ? t("说明文字") : t("未命名"))}</span>
              <span className="shrink-0 text-micro text-ink-3">{it.type ? typeLabel(it.type) : t("说明")}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2 px-2 text-micro font-medium text-ink-3">{t("结束页 · {n} 个", { n: tree.endings.length })}</div>
      {tree.endings.map((e, i) => (
        <button key={e.id} type="button" data-tree-ending={e.id} className={cn(ROW, "pl-5 text-ink-2", isSel("ending", e.id) && "bg-selected text-ink")} aria-current={isSel("ending", e.id) || undefined} onClick={() => onSelect({ kind: "ending", id: e.id })}>
          <span className="min-w-0 flex-1 truncate">{e.title || t("未命名")}</span>
          <span className="shrink-0 text-micro text-ink-3">{i === 0 ? t("默认") : e.incoming ? t("{n} 条规则到这", { n: e.incoming }) : t("没有规则到这")}</span>
        </button>
      ))}
      {canAdd && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="sm" className="mt-3 w-full" data-tree-add>
              <Plus />
              {t("加题 / 说明 / 步骤")}
            </Button>
          </DropdownMenuTrigger>
          {/* 选了一项后焦点不回到「加题」按钮：新加的东西已经选中，用户接着去点它的属性（动画结束才回焦点会抢走刚点进去的输入框）；Esc 关掉照常回焦点 */}
          <DropdownMenuContent align="start" onCloseAutoFocus={(e) => picked.current && (e.preventDefault(), (picked.current = false))} className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-60 overflow-y-auto">
            {(["choice", "score", "input"] as const).map((g, gi) => (
              <div key={g}>
                {gi > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel className="text-micro font-medium text-ink-3">{TYPE_GROUP_LABEL[g]()}</DropdownMenuLabel>
                {QUESTION_TYPES.filter((x) => x.group === g).map((x) => (
                  <DropdownMenuItem key={x.type} data-add-type={x.type} onSelect={() => ((picked.current = true), onAddQuestion(x.type))}>
                    {typeLabel(x.type)}
                  </DropdownMenuItem>
                ))}
              </div>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => ((picked.current = true), onAddNote())}>{t("说明文字")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => ((picked.current = true), onAddStep())}>{t("新的一步")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => ((picked.current = true), onAddEnding())}>{t("结束页")}</DropdownMenuItem>
            {onAddWelcome && <DropdownMenuItem onSelect={() => ((picked.current = true), onAddWelcome())}>{t("开始页")}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}
