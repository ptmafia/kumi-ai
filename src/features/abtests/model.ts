// A/B 测试界面的纯函数（计划 2026-11-22-ptengine-native Task 19–20；设计 §4）：状态文案。界面一律叫「A/B 测试 / 测试」，不出现「实验 / 体验」。
// 不调接口、不碰 DOM。Task 20 在这里补设置与发布前检查的纯函数。
import { t } from "@/lib/i18n";
import type { AbTestStatus } from "../../../shared/abtests/schema.ts";

export const AB_STATUS_LABEL: Record<AbTestStatus, string> = {
  draft: t("abtest::草稿"),
  publishing: t("abtest::发布中"),
  running: t("abtest::测试中"),
  promoting: t("abtest::推全中"),
  promoted: t("abtest::已推全"),
  kept: t("abtest::保留原版"),
  stopped: t("abtest::已停止"),
};
