/**
 * Kumi 执行服务 —— Cloudflare Sandbox 实现（Worker + Durable Object + Container），基于 @cloudflare/sandbox 1.x。
 *
 * 1.x 的模型：每个沙箱是一个 Durable Object，它用 this.ctx.container 启动容器、container.exec 跑命令；
 * @cloudflare/sandbox 只提供文件读写（Files）。/env 协议的处理在 bridge.js（可在 Node 里测试），这里只做：
 *   - Sandbox（Durable Object）：启动容器、执行命令、读写文件、把预览请求转给容器端口（getTcpPort）；
 *   - Worker：鉴权后把 /env/* 交给 bridge；把预览请求路由到对应沙箱。
 *
 * 预览地址两种形式（服务必须监听 0.0.0.0）：
 *   - 配了 PREVIEW_HOSTNAME（推荐）：https://<port>-<沙箱id>.<PREVIEW_HOSTNAME>/ ，需要 *.PREVIEW_HOSTNAME 的通配 DNS 与路由；
 *   - 没配：https://<本 Worker 主机>/previews/<沙箱id>/<port>/ ，开箱即用；页面里以 / 开头的资源按同源 Referer 回到所属沙箱
 *     （previewTargetOf），但地址栏直接打开 /about 这类绝对链接（没有 Referer）仍会落空，前端路由最好用相对 base。
 * 预览请求不带 Kumi 的令牌（嵌在页面里）；沙箱 id 由工作空间与会话的随机 id 派生，不可枚举。
 * 预览的 HTML 响应加 CSP connect-src 'self'（bridge.js withPreviewPolicy）：页面里的脚本不能直接把数据发到别的站点。
 */
import { DurableObject } from "cloudflare:workers";
import { Files } from "@cloudflare/sandbox";
import { handleEnvRequest, isOfflineId, previewTargetOf, withPreviewPolicy } from "./bridge.js";
import { ContainerControl } from "./container.js";

export class Sandbox extends DurableObject {
  /** 容器生命周期与空闲回收时长（INACTIVITY_MS = 10 分钟，见 container.js 的说明：每个 DO 实例都要自己设） */
  #ctl;

  /** 容器能不能出网：普通沙箱能（npm install 等）；离线沙箱 MeasureSandbox 不能 */
  static internet = true;

  constructor(ctx, env) {
    super(ctx, env);
    this.#ctl = new ContainerControl(() => this.ctx.container, { internet: new.target.internet });
    // DO 重启（重新部署、被驱逐后再唤醒）时容器可能还在跑：新实例不带之前的回收时长，先补设再处理请求
    if (ctx.container?.running) ctx.blockConcurrencyWhile(() => this.#ctl.applyTimeout());
  }

  #container() {
    return this.#ctl.ensureRunning();
  }

  /** 续期（/env/keepalive）：容器在跑 → alive；不在 → gone，不新建容器 */
  async keepalive() {
    return this.#ctl.keepalive();
  }

  async run(command, cwd, env, timeoutMs) {
    const c = await this.#container();
    // 超时在容器里用 coreutils timeout 执行（超时退出码 124，再过 2 秒仍不退就 KILL）；外面再加一个计时器兜底。
    // 实测只把 AbortSignal 交给 container.exec 不会按时杀进程，结束后还会以 137 当作正常结果返回。
    const secs = Math.max(1, Math.ceil((timeoutMs || 600_000) / 1000));
    const started = Date.now();
    const proc = await c.exec(["timeout", "-k", "2", String(secs), "bash", "-lc", command], { cwd, ...(env ? { env } : {}) });
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        proc.kill(9);
      } catch {
        /* 已经结束 */
      }
    }, secs * 1000 + 5000);
    let out;
    try {
      out = await proc.output();
    } finally {
      clearTimeout(timer);
    }
    if (killed || (out.exitCode === 124 && Date.now() - started >= secs * 1000 - 500)) throw new Error(`命令超过 ${secs} 秒未结束，已终止（timeout）`);
    const dec = new TextDecoder();
    return { exitCode: out.exitCode, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) };
  }

  async readB64(path) {
    const res = await new Files(await this.#container()).readFile(path);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async writeB64(path, b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await new Files(await this.#container()).writeFile(path, bytes);
  }

  async destroyContainer() {
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }

  /** 预览：把请求转给容器里监听 port 的服务（path 已去掉预览前缀） */
  async proxy(port, request) {
    return (await this.#container()).getTcpPort(port).fetch(request);
  }
}

/**
 * 离线沙箱（/env/open 带 offline: true，id 以 off-- 开头）：单独的容器类与镜像（Dockerfile.measure：Node + chromium-headless-shell + Kumi 的测量脚本）、
 * 单独的实例规格（限定内存），启动时 enableInternet: false——网络层没有出口；启动时不传任何环境变量（与普通沙箱一样不带 Kumi 凭据）；不开预览。
 * 给 Kumi 落地页区块坐标测量跑不可信的页面脚本（docs/SANDBOX.md「离线沙箱」）。
 */
export class MeasureSandbox extends Sandbox {
  static internet = false;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const stub = (id) => (isOfflineId(id) ? env.MeasureSandbox.getByName(id) : env.Sandbox.getByName(id));

    // 预览：子域名形式 <port>-<id>.<PREVIEW_HOSTNAME>
    const host = (env.PREVIEW_HOSTNAME || "").toLowerCase();
    if (host && url.hostname.toLowerCase().endsWith("." + host)) {
      const label = url.hostname.slice(0, -(host.length + 1));
      const m = /^(\d{4,5})-([a-z0-9-]{1,63})$/.exec(label);
      if (!m || isOfflineId(m[2])) return new Response("not found", { status: 404 });
      return withPreviewPolicy(await stub(m[2]).proxy(Number(m[1]), new Request(new URL(url.pathname + url.search, "http://container").toString(), request)));
    }
    // 预览：路径形式 /previews/<id>/<port>/...（以 / 开头的绝对路径按同源 Referer 回到所属沙箱）
    const pv = previewTargetOf(url, request.headers.get("referer"));
    if (pv) {
      // 离线沙箱没有预览
      if (isOfflineId(pv.id)) return new Response("not found", { status: 404 });
      if (pv.path === null) return Response.redirect(`${url.origin}/previews/${pv.id}/${pv.port}/`, 302);
      return withPreviewPolicy(await stub(pv.id).proxy(pv.port, new Request(new URL(pv.path + url.search, "http://container").toString(), request)));
    }

    const res = await handleEnvRequest(request, {
      token: env.EXECUTOR_TOKEN,
      previewUrl: (id, port) => (host ? `https://${port}-${id}.${host}/` : `${url.origin}/previews/${id}/${port}/`),
      getSandbox: (id) => {
        const s = stub(id);
        return {
          exec: (cmd, o = {}) => s.run(cmd, o.cwd, o.env, o.timeout),
          readFile: async (path) => ({ content: await s.readB64(path), encoding: "base64" }),
          writeFile: (path, b64) => s.writeB64(path, b64),
          destroy: () => s.destroyContainer(),
          keepalive: () => s.keepalive(),
        };
      },
    });
    return res ?? new Response("Kumi Cloudflare executor", { status: 200 });
  },
};
