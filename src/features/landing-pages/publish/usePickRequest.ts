import { useEffect, useRef } from "react";

/**
 * 一次性的「请你做一下」请求（发布页「发布到我的域名」→ 地址行展开域名下拉）：request 从 0 变成正数时执行 run 一次，随即 onHandled 让发起方清零。
 * 清零之后组件重新挂载（切分区再回来）看到的是 0，不会再自动执行；再点一次是 0 → 1，照常执行。
 */
export function usePickRequest(request: number, onHandled: (() => void) | undefined, run: () => void): void {
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!request) return;
    runRef.current();
    onHandled?.();
  }, [request, onHandled]);
}
