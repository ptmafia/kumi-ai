/**
 * Pi Studio 应用的 outbound Worker（Workers for Platforms，spec 2026-10-06 §8.4）：拦截用户 Worker（应用的工具代码）
 * 的所有 fetch。只放行分发 Worker 按次传入的 allow（主机名精确匹配，来自 Studio 签名的 manifest.network + Studio 公网主机），
 * 其余 403。普通访问（浏览器打开应用）allow 为空，应用代码不能出网。
 */
export default {
  async fetch(request, env) {
    let allow = [];
    try {
      allow = JSON.parse(env.allow || "[]");
    } catch {
      allow = [];
    }
    const host = new URL(request.url).hostname.toLowerCase();
    if (!Array.isArray(allow) || !allow.includes(host))
      return new Response(`出网被拦截：${host} 不在应用 studio-app.json 的 network 白名单里`, { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    // 不跟随重定向：白名单内的主机不能把请求重定向到名单外
    return fetch(new Request(request, { redirect: "manual" }));
  },
};
