/**
 * 弹窗画布的底图（计划 2026-11-22-ptengine-native Task 27；设计 §9.6）：目标页面按真实视口宽度画在画布帧底下，弹窗 / 悬浮条透过透明的帧叠在上面。
 *   - Kumi 落地页：这一页草稿现编的成品（服务端同一套编译，GET /onsite-messages/:id/backdrop），图片换成 data: 地址，经 AssetFrame 渲染（沙箱、不透明源）；
 *   - 客户站：人上传的一张网站截图（图片资产，存在创意的 backdrop 里）；没有截图时是一张写着网址的页面骨架，旁边给「上传网站截图」。
 * 定位与数据层 / 「B 改了」覆盖层同一套：按帧的屏幕位置 × 缩放量（相机、帧内容、窗口大小变了一帧内重新量）；不接指针（点到的是画布）。
 */
import { useCallback, useEffect, useState } from "react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { apiFetch } from "@/api";
import { AssetFrame } from "@/components/AssetFrame";
import { t } from "@/lib/i18n";
import { inlineMediaReport } from "../PreviewPane";
import { onsiteBackdrop } from "@/features/onsite/api";
import { ONSITE_FRAME_HEIGHT, backdropSkeletonHtml } from "../../../../../shared/onsite/creative.ts";
import type { OnsiteBackdropView } from "../../../../../shared/onsite/creative.ts";

type Box = { device: "pc" | "mobile"; left: number; top: number; scale: number; width: number; height: number };

function useFrameBoxes(handle: LpEditorHandle | null, host: HTMLElement | null, tick: number): Box[] {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const measure = useCallback(() => {
    if (!handle || !host) return;
    const base = host.getBoundingClientRect();
    const next: Box[] = [];
    for (const d of ["pc", "mobile"] as const) {
      const fr = handle.frame(d);
      if (!fr) continue;
      const r = fr.element.getBoundingClientRect();
      if (!r.width || getComputedStyle(fr.element).visibility === "hidden") continue;
      const scale = r.width / fr.width;
      next.push({ device: d, left: Math.round(r.left - base.left), top: Math.round(r.top - base.top), scale, width: fr.width, height: Math.max(ONSITE_FRAME_HEIGHT[d], Math.round(r.height / scale)) });
    }
    setBoxes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }, [handle, host]);
  useEffect(() => {
    if (!handle || !host) return;
    let raf = 0;
    const schedule = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0;
          measure();
        });
    };
    schedule();
    const mo = new MutationObserver(schedule);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    for (const d of ["pc", "mobile"] as const) {
      const fr = handle.frame(d);
      if (fr) mo.observe(fr.element, { attributes: true, attributeFilter: ["style", "class", "data-pt-focus"] });
    }
    const mount = handle.frame("pc")?.element.closest("[data-lp-canvas-mount]");
    if (mount) mo.observe(mount, { attributes: true });
    ro?.observe(host);
    window.addEventListener("resize", schedule);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [handle, host, measure]);
  useEffect(() => {
    const r = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(r);
  }, [tick, measure]);
  return boxes;
}

/** 底图的内容：页面成品（图片已内联）/ 截图（data: 地址）/ 骨架 */
export function useBackdrop(id: string, image: string | null | undefined): { view: OnsiteBackdropView | null; html: string | null; shot: string | null; failed: boolean; reload: () => void } {
  const [view, setView] = useState<OnsiteBackdropView | null>(null);
  const [html, setHtml] = useState<string | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    void onsiteBackdrop(id).then(
      async (v) => {
        if (!alive) return;
        setView(v);
        if (v.kind === "page" && v.html) {
          const r = await inlineMediaReport(v.html);
          if (alive) setHtml(r.html);
        }
      },
      () => alive && setFailed(true),
    );
    return () => void (alive = false);
  }, [id, seq]);
  // 截图：登录可见的图片资产地址，沙箱里拿不到登录态，取回来换成 data: 地址
  useEffect(() => {
    let alive = true;
    if (!image) return void setShot(null);
    void apiFetch(image.replace(/^.*?\/api/, ""))
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.readAsDataURL(b); }) : null))
      .then((u) => alive && setShot(u), () => alive && setShot(null));
    return () => void (alive = false);
  }, [image]);
  return { view, html, shot, failed, reload: () => setSeq((n) => n + 1) };
}

export function OnsiteBackdrop({ handle, tick, data }: { handle: LpEditorHandle | null; tick: number; data: ReturnType<typeof useBackdrop> }) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const boxes = useFrameBoxes(handle, host, tick);
  const { view, html, shot } = data;
  return (
    <div ref={setHost} aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden" data-onsite-backdrop={view?.kind ?? "loading"}>
      {boxes.map((b) => (
        <div key={b.device} className="absolute overflow-hidden rounded-md bg-paper" style={{ left: b.left, top: b.top, width: b.width * b.scale, height: b.height * b.scale }} data-onsite-backdrop-frame={b.device}>
          <div style={{ width: b.width, height: b.height, transform: `scale(${b.scale})`, transformOrigin: "0 0" }}>
            {view?.kind === "page" && html ? (
              // 只当底图：不跑页面脚本（不发请求、不弹东西），图片已内联
              <AssetFrame title={t("目标页面")} scripts={false} content={html} />
            ) : view?.kind === "site" && shot ? (
              <img src={shot} alt="" className="block w-full" />
            ) : view ? (
              <AssetFrame title={t("目标页面")} scripts={false} content={view.kind === "site" ? backdropSkeletonHtml(view.url, b.device) : backdropSkeletonHtml(view.name ?? "", b.device)} />
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
