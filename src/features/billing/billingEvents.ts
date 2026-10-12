// 套餐或余额变了（升级对话框里改了套餐、生成了付款通知书、加了席位）：打开着的「套餐与账单」重新取数、账号菜单那一行重新查。
const listeners = new Set<() => void>();
export function onBillingChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function emitBillingChanged(): void {
  for (const fn of [...listeners]) fn();
}
