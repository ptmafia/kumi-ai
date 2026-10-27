import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { go } from "@/app/useRoute";
import { locale, t } from "@/lib/i18n";
import type { ModelNotice } from "../../../shared/model-hint";

const quote = (name: string) => (locale() === "en" ? `"${name}"` : `「${name}」`);

/** 这一行的文字（纯函数，node 测试直接加载）：canChange = 当前用户能改 Kumi 的默认模型（工作空间所有者） */
export function modelNoticeText(n: ModelNotice, canChange: boolean): string {
  const v = { current: quote(n.current), recommended: n.recommended };
  const head =
    n.moment === "metric_change"
      ? t("改口径对模型要求高，现在用的{current}可能改错。推荐换成 {recommended}。", v)
      : n.moment === "table"
        ? t("分析表格对模型要求高，现在用的{current}可能算不全。推荐换成 {recommended}。", v)
        : t("跨层级的问法对模型要求高，现在用的{current}可能答不出来。推荐换成 {recommended}。", v);
  return canChange ? head : head + (locale() === "en" ? " " : "") + t("请工作空间所有者在 Kumi 设置里换。");
}

/**
 * Kumi 用的模型低于推荐水平、这一轮正好是改口径 / 分析表格 / 跨层级问数（server/engine/model-hint.ts 的 run_notice）：
 * 一行说清楚为什么、推荐什么；所有者给「换模型」，打开「Kumi 助手 → 默认模型」并定位到选择框（换不换、换成哪个由他选，不替他换）。
 */
export function ModelNoticeLine({ notice, canChange }: { notice: ModelNotice; canChange: boolean }) {
  return (
    <div role="status" data-model-notice={notice.moment} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border-soft bg-surface px-3 py-2 text-ui text-ink-2">
      <Sparkles aria-hidden className="size-4 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1 basis-56 break-words">{modelNoticeText(notice, canChange)}</span>
      {canChange && (
        <Button size="sm" variant="secondary" className="shrink-0" onClick={() => go({ name: "settings", tab: "assistant", focus: "model" })}>
          {t("换模型")}
        </Button>
      )}
    </div>
  );
}
