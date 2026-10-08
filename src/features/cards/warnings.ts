import type { ChannelWarning } from "../../../shared/cards/types";
import { t } from "@/lib/i18n";

/** 渠道提示的一句话（卡片与确认卡共用） */
export function warningText(w: ChannelWarning): string {
  const n = Number(w.path.split("/")[1] ?? 0) + 1;
  const p = { n, actual: w.actual ?? 0, max: w.max ?? 0 };
  switch (w.rule) {
    case "google_headline_length":
      return t("第 {n} 条标题长度 {actual}，超过上限 {max}（中日韩文字按 2 计）", p);
    case "google_description_length":
      return t("第 {n} 条描述长度 {actual}，超过上限 {max}（中日韩文字按 2 计）", p);
    case "google_path_length":
      return t("显示路径长度 {actual}，超过上限 {max}（中日韩文字按 2 计）", p);
    case "meta_primary_text_length":
      return t("正文 {actual} 个字，超过 {max} 个字可能被折叠", p);
    case "meta_headline_length":
      return t("标题 {actual} 个字，超过建议的 {max} 个字", p);
    case "meta_description_length":
      return t("描述 {actual} 个字，超过建议的 {max} 个字", p);
    case "email_subject_length":
      return t("主题 {actual} 个字，超过 {max} 个字可能显示不全", p);
    case "email_preheader_length":
      return t("预览文本 {actual} 个字，超过建议的 {max} 个字", p);
    case "email_unsubscribe_missing":
      return t("没有找到退订链接");
  }
}
