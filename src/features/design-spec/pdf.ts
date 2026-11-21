/**
 * 品牌手册 PDF 在浏览器里读（设计 2026-11-19 §4「解析」：PDF 抽文本 + 首页图交给模型）：
 * 用 pdf.js（按需加载，单独成块）抽出前 30 页的文字，把第 1 页渲染成图（长边约 1600px）。
 * 不在服务端渲染：服务端不引入原生模块与无头浏览器；文字随新建请求送到服务端存进对象存储，首页图走图片上传管线存成图片资产。
 */
const MAX_PAGES = 30;
const TEXT_MAX = 60_000;
const RENDER_EDGE = 1600;

export type PdfRead = { text: string; pages: number; firstPage: File | null };

export async function readPdf(file: File): Promise<PdfRead> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  try {
    const parts: string[] = [];
    let size = 0;
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES) && size < TEXT_MAX; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const line = content.items.map((it) => ("str" in it ? it.str : "")).join(" ").replace(/\s+/g, " ").trim();
      if (line) {
        parts.push(line);
        size += line.length;
      }
    }
    let firstPage: File | null = null;
    try {
      const page = await doc.getPage(1);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(3, RENDER_EDGE / Math.max(base.width, base.height));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      await page.render({ canvas, viewport: vp }).promise;
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
      if (blob) firstPage = new File([blob], `${file.name.replace(/\.pdf$/i, "")}-p1.png`, { type: "image/png" });
    } catch {
      /* 首页渲染不了：只交文字 */
    }
    return { text: parts.join("\n").slice(0, TEXT_MAX), pages: doc.numPages, firstPage };
  } finally {
    void task.destroy();
  }
}
