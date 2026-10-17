/**
 * 金额的写法（乔布斯评审 P0-3「同一个数，正文、卡片、表格三处三种写法」）：卡片（src/features/cards/format.ts）和
 * 给模型的现成写法（compute_metric 结果里的 text，server/ontology/answer-text.ts）共用这一个函数，正文和卡片一字不差。
 * 规则：≥ 1,000 取整、不到 1,000 保留两位；币种按数据（USD → 中文界面写 US$），不按界面语言换币种。纯函数。
 */
export function amountText(v: number, currency: string, tag: string, o: { digits?: number; compact?: boolean } = {}): string {
  const fixed = o.digits !== undefined && !o.compact ? { minimumFractionDigits: o.digits, maximumFractionDigits: o.digits } : null;
  try {
    return new Intl.NumberFormat(tag, { style: "currency", currency: currency.toUpperCase(), ...(fixed ?? { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }), ...(o.compact ? { notation: "compact" } : {}) }).format(v);
  } catch {
    // 认不出的币种：退回数字 + 代码
    return `${new Intl.NumberFormat(tag, fixed ?? { maximumFractionDigits: 2 }).format(v)} ${currency.toUpperCase()}`;
  }
}
