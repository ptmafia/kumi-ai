// 数据包片段的小工具：按语言写标题与说明（源文案是 msg() 中文，英文 / 日文在 shared/i18n/locales/{en,ja}/ontology.ts）。
import { translate, type Locale } from "../../../shared/i18n/index.ts";
import type { MetricDef, PageSpec, PropertyDef, PropertyType } from "../../../shared/ontology/types.ts";
import type { PackFragmentInput } from "./types.ts";

export type Tx = (source: string) => string;

export const txOf = (locale: Locale = "zh"): Tx => (s) => translate(locale, s);

/** 一个属性：标题与说明按语言写 */
export const prop = (tx: Tx, name: string, type: PropertyType, title: string, description: string, extra: Partial<PropertyDef> = {}): PropertyDef => ({
  name,
  title: tx(title),
  description: tx(description),
  type,
  ...extra,
});

/** 指标的公共部分（时区、币种跟着本体设置） */
export const metric = (
  tx: Tx,
  o: PackFragmentInput,
  m: Omit<MetricDef, "title" | "description" | "timezone" | "currency" | "grains"> & { title: string; description: string; grains?: MetricDef["grains"] },
): MetricDef => ({
  ...m,
  title: tx(m.title),
  description: tx(m.description),
  grains: m.grains ?? ["day", "week", "month"],
  timezone: o.timezone || "UTC",
  ...(m.format === "currency" ? { currency: o.currency || "USD" } : {}),
});

/** 标准读动作的分页约定，页大小可以按数据包调小 */
export const withPageSize = (page: PageSpec, value: number): PageSpec => ({ ...page, size: { param: page.size!.param, value } });
