import { useEffect, useState } from "react";

/**
 * 审批卡是否有至少一张在可视范围内（spec §7.4：卡片滚出视野时，composer 上方出现提示条）。
 * root：滚动容器；卡片用 [data-approval] 标记（ApprovalCard）。
 * approvalIds：当前待审批项的 actionId 拼起来——只有待审批的集合变了才重新观察，不随每个流式 token 重建。
 * 会话页和 M2 编辑器的调试窄栏共用。
 */
export function useApprovalInView(root: HTMLElement | null, approvalIds: string) {
  const [inView, setInView] = useState(true);
  useEffect(() => {
    if (!root || !approvalIds) {
      setInView(true);
      return;
    }
    const els = root.querySelectorAll("[data-approval]");
    if (!els.length) return;
    const seen = new Set<Element>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) seen.add(e.target);
          else seen.delete(e.target);
        }
        setInView(seen.size > 0);
      },
      { root },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [root, approvalIds]);
  return inView;
}
