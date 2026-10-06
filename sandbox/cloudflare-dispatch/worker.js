/**
 * Pi Studio 应用发布的 dispatch Worker（Cloudflare Workers for Platforms）。
 *
 * Studio 把每个应用发布成 dispatch namespace 里的一个用户 Worker（只含静态资源）。这个 Worker 部署在你自己的
 * 账号里、绑定同一个 namespace，负责把访问分发给对应的应用。两种路由方式：
 *   - 子域名（生产推荐，嵌入你的应用时用）：APPS_DOMAIN=apps.example.com，配一条路由 *.apps.example.com/*，
 *     https://<脚本名>.apps.example.com/... → 应用 <脚本名>。地址模板填 https://{name}.apps.example.com/
 *   - 路径（零配置，适合试用；workers.dev 不支持通配子域名）：https://<本 Worker>.<子域>.workers.dev/<脚本名>/...
 *     去掉 /<脚本名> 前缀后转给应用。注意：路径模式下应用里以 / 开头的绝对路径（如 Vite 默认的 /assets/x.js）
 *     会丢掉前缀，需要构建时设相对路径（vite build --base ./）或改用子域名模式。地址模板填
 *     https://<本 Worker>.<子域>.workers.dev/{name}/
 *
 * 绑定：DISPATCHER（dispatch_namespaces）；可选变量 APPS_DOMAIN。
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let name;
    let forward;
    const domain = (env.APPS_DOMAIN || "").toLowerCase();
    if (domain && url.hostname.toLowerCase().endsWith("." + domain)) {
      name = url.hostname.slice(0, -(domain.length + 1)).toLowerCase();
    } else {
      const m = /^\/([a-z0-9-]{1,63})(\/.*)?$/.exec(url.pathname);
      if (!m) return new Response("Pi Studio apps", { status: 404 });
      name = m[1];
      if (!m[2]) return Response.redirect(`${url.origin}/${name}/${url.search}`, 302);
      url.pathname = m[2];
    }
    // 转发给应用时换成每个应用独立的内部主机名：边缘缓存按 URL 建键，路径模式下若都用本 Worker 的主机名，
    // 不同应用的 "/" 会共用缓存（实测串内容、更新与下线迟迟不生效）。子域名模式本来就各自独立，也统一换掉。
    const inner = new URL(url.pathname + url.search, `https://${name}.apps.internal`);
    forward = new Request(inner.toString(), request);
    if (!/^[a-z0-9-]{1,63}$/.test(name)) return new Response("not found", { status: 404 });
    try {
      return await env.DISPATCHER.get(name).fetch(forward);
    } catch (e) {
      if (String(e && e.message).includes("Worker not found")) return new Response("应用不存在或已下线", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      throw e;
    }
  },
};
