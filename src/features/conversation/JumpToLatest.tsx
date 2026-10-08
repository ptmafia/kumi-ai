import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 「回到最新」（设计走查 C-02）：离开底部时出现在输入框底栏、发送键左边（Composer 的 trailing），不浮在滚动区上。
 * 以前是 absolute -top-10 浮在滚动区底边，会盖住卡片吸底的按钮栏，只好在确认卡 / 提问卡露出时把它藏起来。
 * 也不放在输入框上方单独一行：出现 / 消失会让滚动区高度跳 40px，和「贴底跟随」互相拉扯。
 * 放在底栏里什么都盖不住、也不改变任何高度。输入框窄时只留图标（读屏名字不变）。
 */
export function JumpToLatest({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <Button data-slot="jump-to-latest" variant="secondary" size="sm" aria-label={t("回到最新")} title={t("回到最新")} onClick={onClick}>
      <ArrowDown />
      <span className="hidden @min-[420px]:inline">{t("回到最新")}</span>
    </Button>
  );
}
