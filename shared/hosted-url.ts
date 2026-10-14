// 托管地址要不要露出来（2026-10-14 走查：资产页的发布地址、嵌入代码直接露出 workers.dev）。
//
// 规则：用户可见处不出现底层服务的名字与域名。平台给应用发布配了自己的域名（CF_PUBLISH_URL_TEMPLATE 指向自有域名，
// docs/LAUNCH-CHECKLIST.md）时照常显示地址；还是供应商的默认域名时，界面只写「Kumi 托管地址」，真实地址只在复制、
// 在新窗口打开时给（复制出去的是可用的链接）。
// 取舍：不做本站同源代理——应用的 iframe 带 allow-scripts + allow-same-origin，与 Kumi 同源等于拆掉沙箱
// （src/components/AppFrame.tsx 的 isAppFrameUrl 就拒绝同源地址）；长期方案是自有域名，配好后这里自动不再遮挡。

/** 供应商默认分配的域名后缀（不是我们自己的域名） */
export const VENDOR_HOST_SUFFIXES = [
  "workers.dev",
  "pages.dev",
  "r2.dev",
  "cloudflarestorage.com",
  "vercel.app",
  "netlify.app",
  "fly.dev",
  "onrender.com",
  "run.app",
  "herokuapp.com",
  "amazonaws.com",
  "azurewebsites.net",
  "e2b.dev",
  "e2b.app",
  "modal.run",
] as const;

/** 地址的主机是供应商的默认域名 */
export function isVendorHostedUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return VENDOR_HOST_SUFFIXES.some((s) => host === s || host.endsWith("." + s));
}
