/**
 * 任务标题的兜底（shared/auto-task-title.ts）→ 卡片上的两句话，按当前语言写。模型调了 set_task_title 时不用它（buildTurns）。
 */
import { t } from "@/lib/i18n";
import type { AutoTaskTitle } from "../../../shared/auto-task-title";
import type { TaskTitle } from "../../../shared/final-answer";

export function autoTaskText(a: AutoTaskTitle): TaskTitle {
  switch (a.kind) {
    case "fix":
      return { doing: t("正在修「{name}」", { name: a.target }), done: t("修好了「{name}」", { name: a.target }) };
    case "build":
      return { doing: t("正在搭建「{name}」", { name: a.target }), done: t("搭建了「{name}」", { name: a.target }) };
    case "connect":
      return { doing: t("正在接入「{name}」", { name: a.target }), done: t("接入了「{name}」", { name: a.target }), declined: t("先不接「{name}」", { name: a.target }), undone: t("没接上「{name}」", { name: a.target }), waiting: t("还差一步：连接「{name}」", { name: a.target }) };
    case "continue":
      return { doing: t("正在接着改「{name}」", { name: a.target }), done: t("改好了「{name}」", { name: a.target }) };
    case "request":
      return { doing: a.text, done: a.text };
  }
}
