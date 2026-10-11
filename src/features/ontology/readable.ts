/**
 * 本体的「人话」：实现挪到 shared/ontology/readable.ts（P1 计划 §0.2 第 13 条，服务端通知、确认卡也用）。
 * 这里按界面语言设定句子的语言，再原样导出，界面的引用不变。
 */
import { locale } from "@/lib/i18n";
import { setReadableLocale } from "../../../shared/ontology/readable.ts";

setReadableLocale(locale, { ui: true });

export * from "../../../shared/ontology/readable.ts";
