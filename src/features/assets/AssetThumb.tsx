import { useEffect, useRef, useState } from "react";
import { AssetFrame } from "@/components/AssetFrame";
import { THUMB_HEIGHT, THUMB_WIDTH, thumbScale } from "./model";
import { t } from "@/lib/i18n";

/**
 * 资产缩略图（spec §11.1、§20）：进入视口（前后留 200px）时才挂载沙箱 iframe，离开后卸载，控制内存。
 * iframe 按 1280×800 渲染再等比缩小；外层 inert：缩略图不能获得焦点、不响应点击，点击交给外面的卡片链接。
 * 渲染只经过 AssetFrame（sandbox="allow-scripts"、CSP 插在最前面，design-lint 规则 5）。
 */
export function AssetThumb({ title, content }: { title: string; content: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // rootMargin 只加在 root 的矩形上：root 要是真正裁切缩略图的滚动容器（AssetsPage 标了 data-thumb-root），
    // 否则默认的视口加上 200px 传不到中间那层 overflow 容器，"前后留 200px"就不生效（预检 M7）
    const root = el.closest<HTMLElement>("[data-thumb-root]");
    const io = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root, rootMargin: "200px" });
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    io.observe(el);
    ro.observe(el);
    return () => {
      io.disconnect();
      ro.disconnect();
    };
  }, []);
  return (
    <div ref={box} inert data-thumb={visible ? "mounted" : "idle"} className="relative aspect-[16/10] overflow-hidden border-b border-divider bg-surface-2">
      {visible && width > 0 && (
        <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ width: THUMB_WIDTH, height: THUMB_HEIGHT, transform: `scale(${thumbScale(width)})` }}>
          <AssetFrame title={t("缩略图：{title}", { title })} content={content} />
        </div>
      )}
    </div>
  );
}
