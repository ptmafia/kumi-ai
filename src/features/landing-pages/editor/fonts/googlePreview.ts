/**
 * 字体选择器里 Google 字体的名字用字体本身显示（照 Ptengine fonts/fontPreview.ts 的做法）：可视区里的家族凑一批，一次 css2 请求
 * `family=A&family=B…&text=<这批名字用到的字>`（Google 只切名字用到的字形，几 KB），响应里的 font-family 改成别名 `kumi-pv X`
 * 塞进本页一个 <style>——别名避免本机装了同名字体时显示本机那份，也不进页面（画布读的是编辑器自己的文档）。
 * 每批 ≤ 40 个家族、URL ≤ 1800 字符（css2 按 URL 长度拒绝）；失败的批次本次会话不重试（列表照常显示，只是用界面字体）。
 */
const PREFIX = "kumi-pv ";
const BATCH = 40;
const URL_MAX = 1800;

const loaded = new Set<string>();
const failed = new Set<string>();
const inflight = new Set<string>();
let style: HTMLStyleElement | null = null;

/** 行上写的 font-family（没加载完 / 失败时落到界面字体） */
export const previewFamily = (family: string) => `'${PREFIX}${family.replace(/'/g, "")}', var(--app-font-sans)`;
export const previewState = (family: string): "loaded" | "failed" | "pending" => (loaded.has(family) ? "loaded" : failed.has(family) ? "failed" : "pending");

function sheet(): HTMLStyleElement {
  if (style && style.isConnected) return style;
  style = document.createElement("style");
  style.setAttribute("data-kumi-font-preview", "");
  document.head.appendChild(style);
  return style;
}

function hrefOf(families: string[], text: string): string {
  return `https://fonts.googleapis.com/css2?${families.map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}`).join("&")}&text=${encodeURIComponent(text)}&display=swap`;
}

/** 加载这些家族的名字预览（已加载 / 失败 / 在途的跳过）；onDone 在每批结束时调（重绘用） */
export function requestPreviews(families: string[], onDone: () => void): void {
  const todo = families.filter((f) => !loaded.has(f) && !failed.has(f) && !inflight.has(f));
  while (todo.length) {
    const batch: string[] = [];
    while (todo.length && batch.length < BATCH) {
      const next = [...batch, todo[0]!];
      if (batch.length && hrefOf(next, [...new Set(next.join(""))].join("")).length > URL_MAX) break;
      batch.push(todo.shift()!);
    }
    for (const f of batch) inflight.add(f);
    const href = hrefOf(batch, [...new Set(batch.join(""))].join(""));
    void fetch(href)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((css) => {
        sheet().append(css.replace(/font-family:\s*'([^']+)'/g, (_m, f: string) => `font-family: '${PREFIX}${f}'`));
        for (const f of batch) loaded.add(f);
      })
      .catch(() => {
        for (const f of batch) failed.add(f);
      })
      .finally(() => {
        for (const f of batch) inflight.delete(f);
        onDone();
      });
  }
}
