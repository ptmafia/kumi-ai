import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { scrollMotion } from "@/lib/motion";

/**
 * 流式输出时跟随到底部（从旧 Conversations.tsx 的 StickToBottom 搬来，阈值 64px）：
 * 只有用户主动往上翻离开底部才停止跟随；内容变化（每次渲染）一律贴底。
 * 接收元素本身而不是 ref：滚动容器在加载完成后才挂载。
 */
export function useStickToBottom(el: HTMLElement | null) {
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    if (!el) return;
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
      stick.current = near;
      setAtBottom(near);
    };
    // 在内容里点开步骤等只改了局部状态、不会触发 scroll：点完按实际位置重新判断一次，
    // 否则之后任何一次无关的重新渲染（比如窗口回到前台刷新 bootstrap）都会把正在看的人拽回底部
    let frame = 0;
    const onClick = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(onScroll);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("click", onClick);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("click", onClick);
    };
  }, [el]);
  // 无依赖数组：每次渲染后都检查一遍，流式的每个 token 都会走到这里
  useLayoutEffect(() => {
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const scrollToBottom = useCallback(() => {
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: scrollMotion() });
  }, [el]);
  return { atBottom, scrollToBottom };
}
