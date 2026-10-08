import { ArrowDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";

/**
 * 「回到最新」（设计走查 C-02）：离开底部时出现在输入框上方、自己占一行（在排版流里），不浮在滚动区上。
 * 以前是 absolute -top-10 浮在滚动区底边，会盖住卡片吸底的按钮栏，只好在确认卡 / 提问卡露出时把它藏起来；
 * 现在它出现时滚动区下边收进一行，什么都盖不住，也就不用再藏。
 */
export function JumpToLatest({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null;
  return (
    <div data-slot="jump-to-latest" className="flex justify-center pb-2">
      <Button variant="secondary" size="sm" onClick={onClick}>
        <ArrowDown />
        {t("回到最新")}
      </Button>
    </div>
  );
}
