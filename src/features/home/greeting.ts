/** 首页问候语（spec §6）：按小时划分——5–11 点上午，12–17 点下午，其余晚上。 */
export function greeting(d: Date): "上午好" | "下午好" | "晚上好" {
  const h = d.getHours();
  if (h >= 5 && h < 12) return "上午好";
  if (h >= 12 && h < 18) return "下午好";
  return "晚上好";
}
