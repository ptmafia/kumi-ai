import * as React from "react";
import { Toaster as Sonner, toast, type ToasterProps } from "sonner";
import { useResolvedTheme } from "@/lib/theme";
import { TOAST_DEFAULT, overdueToasts, placeToasts, type Box, type ToastPlacement } from "@/lib/toastPlacement";

export { toast };

/** 要避开里面按钮的区域：对话框、抽屉，以及会话里等你确认的确认卡（M2-9 走查：上一页的「已发布」提示压住了确认卡的「允许执行」） */
const LAYERS = '[role="dialog"], [role="alertdialog"], [data-approval]';
/** 模态层：开着时页面上的输入框、吸底栏都在遮罩下面 */
const MODAL = '[role="dialog"], [role="alertdialog"]';
const CONTROLS = 'button, a[href], input, select, textarea, [role="button"], [role="combobox"], [role="checkbox"], [role="switch"], [role="tab"]';
/** 页面上吸底的操作区：输入框与标了 data-sticky-actions 的保存栏 / 浮条 / 按钮行；data-toast-avoid 标的区域（编辑器左栏、侧栏底部的工作空间与账号）同样不挡 */
const BARS = "[data-composer-root], [data-sticky-actions], [data-toast-avoid]";
/** 最好也别挡：表单标签、小节标题（找不到空档时可以挡） */
const SOFT = "label, legend, h2, h3, h4";
/** 还没有提示时按一条的高度估 */
const ESTIMATE = 72;
/** sonner 展开时两条之间的间距（Toaster 的 gap，默认 14） */
const GAP = 14;

const visibleBox = (r: DOMRect): Box | null => (r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null);
/** 控件被上面一层（另一个抽屉、遮罩）盖住、用户看不见：按中心点最上面的元素判断，提示本身不算 */
const covered = (c: Element, b: Box): boolean => {
  if (typeof document.elementsFromPoint !== "function") return false;
  const top = document.elementsFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2).find((e) => !e.closest("[data-sonner-toaster]"));
  return !!top && top !== c && !c.contains(top);
};
const clip = (a: Box, b: Box): Box | null => {
  const c = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return c.right > c.left && c.bottom > c.top ? c : null;
};

/** 量当前的对话框 / 抽屉与里面的按钮，算提示的位置（src/lib/toastPlacement.ts） */
export function measureToastPlacement(): ToastPlacement {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const layers: Box[] = [];
  const controls: Box[] = [];
  const soft: Box[] = [];
  let modal = false;
  for (const el of document.querySelectorAll<HTMLElement>(LAYERS)) {
    if (el.closest("[data-sonner-toaster]")) continue;
    const lb = visibleBox(el.getBoundingClientRect());
    if (!lb) continue;
    layers.push(lb);
    if (el.matches(MODAL)) modal = true;
    for (const c of el.querySelectorAll<HTMLElement>(CONTROLS)) {
      const cb = visibleBox(c.getBoundingClientRect());
      // 滚出可视区的按钮被层裁掉，不算
      const shown = cb && clip(cb, lb);
      if (shown && !covered(c, shown)) controls.push(shown);
    }
    for (const c of el.querySelectorAll<HTMLElement>(SOFT)) {
      const cb = visibleBox(c.getBoundingClientRect());
      const shown = cb && clip(cb, lb);
      if (shown) soft.push(shown);
    }
  }
  // 页面上吸底的操作区也要避开（开着对话框 / 抽屉时它们在遮罩下面，不用管）：整块当一块不能挡的区域
  //   - 输入框（会话页、首页）：窄屏提示占满宽度，曾经盖住输入框的「+」和发送键；
  //   - 吸底的保存栏、未保存浮条、卡片吸底的按钮行（data-sticky-actions，design-lint 规则 17）：420 宽保存后提示盖住「保存」，
  //     提示在的几秒里再点保存点不到（界面扫描 I1）
  if (!modal)
    for (const el of document.querySelectorAll<HTMLElement>(BARS)) {
      if (el.closest(LAYERS)) continue; // 确认卡里的按钮行已经按层里的按钮避开了
      const cb = visibleBox(el.getBoundingClientRect());
      const shown = cb && clip(cb, { left: 0, top: 0, right: vw, bottom: vh });
      if (shown) {
        layers.push(shown);
        controls.push(shown);
      }
    }
  // 按展开后的高度留位置（几条加起来 + 间距）：鼠标停在提示上时 sonner 会把叠着的几条展开，按收起的高度算会压到按钮，
  // 而且展开 / 收起来回换位置会抖
  const heights = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]:not([data-removed='true'])")].map((t) => t.offsetHeight).filter(Boolean);
  const height = heights.length ? heights.reduce((a, b) => a + b, 0) + (heights.length - 1) * GAP : ESTIMATE;
  return placeToasts({ vw, vh, height, layers, controls, soft });
}

/** 打开 / 关闭对话框、抽屉，窗口变化，滚动，提示出现时重新算（一帧最多一次）；有提示时每 250ms 再量一次 */
function useToastPlacement(): ToastPlacement {
  const [placement, setPlacement] = React.useState<ToastPlacement>(TOAST_DEFAULT);
  React.useEffect(() => {
    let frame = 0;
    let last = JSON.stringify(TOAST_DEFAULT);
    const update = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = measureToastPlacement();
        const key = JSON.stringify(next);
        if (key === last) return;
        last = key;
        setPlacement(next);
      });
    };
    const mo = new MutationObserver(update);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-state", "role", "aria-hidden"] });
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    // 有提示在屏上时再隔一会儿量一次：对话框的进场动画、窄屏重新排版不一定触发上面的事件（量早了会停在旧位置）
    const poll = window.setInterval(() => document.querySelector("[data-sonner-toast]") && update(), 250);
    update();
    return () => {
      window.clearInterval(poll);
      mo.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return placement;
}

/**
 * 到点兜底收提示（M1-14，src/lib/toastPlacement.ts 的 overdueToasts）：换位置会让 sonner 重新挂载、计时从头算，
 * 连着开关几个抽屉提示就一直留着压住页面。按第一次看到的时间算，鼠标指着提示时不收。
 */
function useToastExpiry() {
  React.useEffect(() => {
    const seen = new Map<string | number, number>();
    const tick = window.setInterval(() => {
      const list = toast.getToasts().filter((x) => !("dismiss" in x && x.dismiss)) as { id: string | number; duration?: number; type?: string }[];
      if (!list.length && !seen.size) return;
      const hovered = !!document.querySelector("[data-sonner-toaster]:hover");
      for (const id of overdueToasts(list, seen, Date.now(), hovered)) toast.dismiss(id);
    }, 500);
    return () => window.clearInterval(tick);
  }, []);
}

/**
 * 提示统一在右下角，同屏最多 3 条（spec §14.2）。颜色通过 sonner 的 CSS 变量接入 tokens。
 * richColors：成功/失败/警告/信息各用状态色的底和字（旧外壳的 Toaster 就开着它），
 * 失败提示不能和成功提示一样是白底黑字。
 * 位置：平时抬高 72px（抽屉底栏约 57px，裁定 M3-17）；打开了对话框 / 抽屉时避开里面的按钮（useToastPlacement，计划 M1-12）。
 */
export function Toaster(props: ToasterProps) {
  const p = useToastPlacement();
  useToastExpiry();
  return (
    <Sonner
      position={p.position}
      offset={p.offset}
      mobileOffset={p.mobileOffset}
      visibleToasts={3}
      richColors
      theme={useResolvedTheme()}
      style={
        {
          "--width": `${p.width}px`,
          "--normal-bg": "var(--raised)",
          "--normal-text": "var(--ink)",
          "--normal-border": "var(--border-soft)",
          "--success-bg": "var(--ok-bg)",
          "--success-text": "var(--ok-fg)",
          "--success-border": "var(--ok-bg)",
          "--error-bg": "var(--err-bg)",
          "--error-text": "var(--err-fg)",
          "--error-border": "var(--err-border)",
          "--warning-bg": "var(--warn-bg)",
          "--warning-text": "var(--warn-fg)",
          "--warning-border": "var(--warn-border)",
          "--info-bg": "var(--info-bg)",
          "--info-text": "var(--info-fg)",
          "--info-border": "var(--info-bg)",
          "--border-radius": "14px",
        } as React.CSSProperties
      }
      toastOptions={{ classNames: { toast: "text-ui shadow-pop", description: "text-ink-3" } }}
      {...props}
    />
  );
}
