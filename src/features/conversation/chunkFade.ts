/**
 * 流式文字按块淡入（docs/ui-patterns.md「运行中与等待」）：react-markdown 每次都重新解析整段 Markdown，
 * 这个 rehype 插件按「这一段之前已经显示到第几个字」把文字节点切成一个个 <span class="chunk-in">。
 * 以前显示过的块在同一位置、同一个元素（React 按位置复用），动画不会重放；只有新到的块淡入。
 * stall：输出停顿超过 1 秒时，在最后一个文字块的末尾放一个呼吸点。
 * 只在流式中启用；落库后的消息不经过它（不切、不淡入）。
 */

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

export type ChunkState = {
  /** 每次渲染结束时文字的总长度（升序）：两条边界之间是一块 */
  bounds: number[];
  /** 这一次渲染算出来的文字总长度（渲染后由调用方记进 bounds） */
  total: number;
  /** 末尾放呼吸点 */
  stall: boolean;
};

export const newChunkState = (): ChunkState => ({ bounds: [], total: 0, stall: false });

/** 不能直接放 <span> 的父元素（表格结构、列表）：这些地方的空白文字节点原样保留 */
const STRUCTURAL = new Set(["table", "thead", "tbody", "tfoot", "tr", "ul", "ol"]);
/** 呼吸点放进最后一个这种块里（段落、列表项、标题、引用里的段落、单元格） */
const TEXT_BLOCK = new Set(["p", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "pre"]);

const span = (value: string): HNode => ({ type: "element", tagName: "span", properties: { className: ["chunk-in"] }, children: [{ type: "text", value }] });

export function rehypeChunks(state: ChunkState) {
  return () => (tree: HNode) => {
    let offset = 0;
    const walk = (node: HNode) => {
      if (!node.children) return;
      const out: HNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && typeof child.value === "string") {
          const v = child.value;
          const start = offset;
          offset += v.length;
          if (!v.trim() || STRUCTURAL.has(node.tagName ?? "")) {
            out.push(child);
            continue;
          }
          // 按边界切：[start, end) 与每一块的交集各成一个 span
          const cuts = state.bounds.filter((b) => b > start && b < offset);
          let at = start;
          for (const c of [...cuts, offset]) {
            out.push(span(v.slice(at - start, c - start)));
            at = c;
          }
          continue;
        }
        walk(child);
        out.push(child);
      }
      node.children = out;
    };
    walk(tree);
    state.total = offset;
    if (state.stall) {
      let target: HNode = tree;
      const findLast = (n: HNode) => {
        if (n.type === "element" && TEXT_BLOCK.has(n.tagName ?? "")) target = n;
        for (const c of n.children ?? []) findLast(c);
      };
      findLast(tree);
      (target.children ??= []).push({ type: "element", tagName: "i", properties: { className: ["stall-dot"], ariaHidden: "true", dataStallDot: "" }, children: [] });
    }
  };
}

/** 渲染完成后记下这一次的总长度：下一次渲染时，它之前的文字是旧块，之后的是新块 */
export function commitChunk(state: ChunkState) {
  const last = state.bounds.at(-1) ?? 0;
  if (state.total > last) state.bounds.push(state.total);
  else if (state.total < last) state.bounds = state.bounds.filter((b) => b < state.total);
}
