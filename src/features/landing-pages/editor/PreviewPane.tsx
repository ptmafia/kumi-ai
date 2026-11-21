import { useEffect, useState } from "react";
import { Monitor, Smartphone, Tablet } from "lucide-react";
import type { LpEditorHandle } from "@ptengine/lp-editor";
import { apiFetch } from "@/api";
import { AssetFrame } from "@/components/AssetFrame";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { exportErrorText } from "./libraryRequests";

/** 预览里内联的字体：单个最多 12MB、合计最多 24MB（data: 地址进沙箱 srcdoc，太大会拖垮预览）；超出的不内联 */
const FONT_FILE_MAX = 12 * 1024 * 1024;
const FONT_TOTAL_MAX = 24 * 1024 * 1024;
// i18n-ignore：结构 · 字体文件扩展名（没命中就是图片）
const isFontFile = (f: string) => /\.(?:woff2?|ttf|otf)$/.test(f);

async function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

/**
 * 预览里的图片：成品里是图片资产地址（/api/files/<图片>/<sha>.<ext>，登录可见），而预览跑在不透明源的沙箱里（AssetFrame）拿不到登录态，
 * 这里先用登录态取回来换成 data: 地址（每张最多 6MB，取不到的原样留着）。上传的字体同理（字体资产也走 /api/files；沙箱 CSP 放行 data: 字体），
 * 字体有总预算（单个 12MB、合计 24MB），超出的不内联、按个数报在 skippedFonts（预览顶上提示，发布后按子集加载）。
 */
export async function inlineMediaReport(html: string): Promise<{ html: string; skippedFonts: number }> {
  // 成品里可能是绝对地址（带本站域名），也可能是相对地址：一起换掉
  const re = /(?:https?:\/\/[^\s"'()<>]*?)?\/api\/files\/([A-Za-z0-9_-]{1,80}\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif|woff2|woff|ttf|otf))/g; // i18n-ignore：结构——匹配图片 / 字体资产地址；没命中就留原地址，预览里那张图 / 那款字体显示不出来
  const files = [...new Set([...html.matchAll(re)].map((m) => m[1]!))];
  const map = new Map<string, string>();
  const fetchBlob = async (f: string) => {
    try {
      const r = await apiFetch(`/files/${f}`);
      return r.ok ? await r.blob() : null;
    } catch {
      return null;
    }
  };
  // 图片并行；字体逐个按预算
  await Promise.all(
    files
      .filter((f) => !isFontFile(f))
      .map(async (f) => {
        const blob = await fetchBlob(f);
        if (blob && blob.size <= 6 * 1024 * 1024) map.set(f, await dataUrlOf(blob).catch(() => ""));
      }),
  );
  let used = 0;
  let skippedFonts = 0;
  for (const f of files.filter(isFontFile)) {
    const blob = await fetchBlob(f);
    if (!blob) continue;
    if (blob.size > FONT_FILE_MAX || used + blob.size > FONT_TOTAL_MAX) {
      skippedFonts++;
      continue;
    }
    used += blob.size;
    map.set(f, await dataUrlOf(blob).catch(() => ""));
  }
  return { html: html.replace(re, (m, f: string) => map.get(f) || m), skippedFonts };
}

export const inlineMedia = async (html: string): Promise<string> => (await inlineMediaReport(html)).html;

const WIDTHS = { pc: 1280, tablet: 768, mobile: 375 } as const;
type Width = keyof typeof WIDTHS;

/**
 * 预览（顶栏「预览」，路由 #/landing-pages/:id/preview）：编辑器当前内容导出的成品（与发布同一套编译），按 PC / 平板 / 手机宽度看。
 * 只是看：不带数据信标，Kumi 表单显示占位（发布后才是表单本身）。
 */
export function PreviewPane({ handle, pageId }: { handle: LpEditorHandle; pageId: string }) {
  const [html, setHtml] = useState<string | null>(null);
  const [skippedFonts, setSkippedFonts] = useState(0);
  const [error, setError] = useState("");
  const [width, setWidth] = useState<Width>("pc");
  useEffect(() => {
    let alive = true;
    handle
      .export()
      .then((r) => inlineMediaReport(r.document))
      .then((r) => {
        if (!alive) return;
        setHtml(r.html);
        setSkippedFonts(r.skippedFonts);
      })
      .catch((e) => alive && setError(exportErrorText(e)));
    return () => {
      alive = false;
    };
  }, [handle, pageId]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas" data-lp-preview-pane>
      <div className="flex h-11 shrink-0 items-center justify-center border-b border-divider bg-surface">
        <Segmented
          aria-label={t("预览宽度")}
          value={width}
          onChange={setWidth}
          options={[
            { value: "pc", label: <span className="flex items-center gap-1"><Monitor className="size-3.5" />PC</span> },
            { value: "tablet", label: <span className="flex items-center gap-1"><Tablet className="size-3.5" />{t("平板")}</span> },
            { value: "mobile", label: <span className="flex items-center gap-1"><Smartphone className="size-3.5" />{t("手机")}</span> },
          ]}
        />
      </div>
      {skippedFonts > 0 && (
        <p role="status" className="m-0 shrink-0 border-b border-warn-border bg-warn-bg px-4 py-1.5 text-center text-caption text-warn-fg" data-lp-preview-fonts-skipped>
          {t("预览里有 {n} 个字体文件太大没有加载，页面先用默认字体显示；发布后按子集加载", { n: skippedFonts })}
        </p>
      )}
      <div className="flex min-h-0 flex-1 justify-center overflow-auto p-4">
        {error ? (
          <p role="alert" className="m-auto text-ui text-err-fg">
            {t("预览没生成：{error}", { error })}
          </p>
        ) : html === null ? (
          <div className="m-auto">
            <Spinner label={t("正在生成预览…")} />
          </div>
        ) : (
          <div className="h-full max-w-full shrink-0 overflow-hidden rounded-md border border-border-soft bg-paper shadow-pop" style={{ width: WIDTHS[width] }}>
            <AssetFrame title={t("落地页预览")} content={html} />
          </div>
        )}
      </div>
    </div>
  );
}
