// 长列表的屏外行回收（规模化审查 S-40；资产库无限滚动用）：固定行高，只渲染可视区上下各一段，其余换成等高占位。
// 不引入虚拟滚动库：资产库的行是固定两行高，按行高算区间足够；有焦点的那一行一直保留（键盘操作、行菜单不丢）。

/** 行数超过这个数才回收屏外的行（少的时候全部渲染，Ctrl+F、打印都照常） */
export const VIRTUAL_MIN = 200;

/** 要渲染的行区间 [start, end)：可视区按行高换算，上下各多 overscan 行 */
export function visibleRange(o: { scrollTop: number; viewport: number; listTop: number; rowHeight: number; count: number; overscan: number }): [number, number] {
  const h = Math.max(1, o.rowHeight);
  const first = Math.min(o.count, Math.floor((o.scrollTop - o.listTop) / h));
  const last = Math.ceil((o.scrollTop + o.viewport - o.listTop) / h);
  const start = Math.min(o.count, Math.max(0, first - o.overscan));
  const end = Math.min(o.count, Math.max(start, last + o.overscan));
  return [start, end];
}

export type RowSegment = { gap: number } | { from: number; to: number };

/** 把 count 行切成「占位 / 渲染」几段：区间内渲染；pinned（有焦点的行）在区间外时单独渲染这一行 */
export function rowSegments(count: number, range: [number, number], pinned: number | null): RowSegment[] {
  const runs: [number, number][] = [range];
  if (pinned !== null && pinned >= 0 && pinned < count && (pinned < range[0] || pinned >= range[1])) runs.push([pinned, pinned + 1]);
  runs.sort((a, b) => a[0] - b[0]);
  const out: RowSegment[] = [];
  let at = 0;
  for (const [from, to] of runs) {
    if (to <= from) continue;
    if (from > at) out.push({ gap: from - at });
    out.push({ from, to });
    at = to;
  }
  if (at < count) out.push({ gap: count - at });
  return out;
}
