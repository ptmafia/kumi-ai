import { useEffect, useState } from "react";

/**
 * 等你处理的卡片（确认卡 [data-approval]、提问卡 [data-question]、带动作的交互卡片 [data-card-actions]）的底边是否在滚动区里（交互卡片 §3.8）：
 * 这时它的按钮栏吸在滚动区底部，「回到最新」浮动按钮会盖住按钮，先不显示——运行状态条已经能跳到它。
 */
export function useActionCardInView(el: HTMLElement | null): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    if (!el) return;
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = el.getBoundingClientRect();
        const hit = [...el.querySelectorAll("[data-approval],[data-question],[data-card-actions]")].some((c) => {
          const r = c.getBoundingClientRect();
          return r.top < box.bottom && r.bottom > box.bottom - 80;
        });
        setInView(hit);
      });
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const mo = new MutationObserver(check);
    mo.observe(el, { childList: true, subtree: true });
    window.addEventListener("resize", check);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", check);
      mo.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [el]);
  return inView;
}
