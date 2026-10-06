/**
 * Pi Studio 执行服务 —— Cloudflare Sandbox 实现（Worker + Durable Object + Container），基于 @cloudflare/sandbox 1.x。
 *
 * 1.x 的模型：每个沙箱是一个 Durable Object，它用 this.ctx.container 启动容器、container.exec 跑命令；
 * @cloudflare/sandbox 只提供文件读写（Files）。/env 协议的处理在 bridge.js（可在 Node 里测试），这里只做：
 *   - Sandbox（Durable Object）：启动容器、执行命令、读写文件、把预览请求转给容器端口（getTcpPort）；
 *   - Worker：鉴权后把 /env/* 交给 bridge；把预览请求路由到对应沙箱。
 *
 * 预览地址两种形式（服务必须监听 0.0.0.0）：
 *   - 配了 PREVIEW_HOSTNAME（推荐）：https://<port>-<沙箱id>.<PREVIEW_HOSTNAME>/ ，需要 *.PREVIEW_HOSTNAME 的通配 DNS 与路由；
 *   - 没配：https://<本 Worker 主机>/previews/<沙箱id>/<port>/ ，开箱即用，但页面里以 / 开头的链接会跳出预览（用相对路径）。
 * 预览请求不带 Studio 的令牌（嵌在页面里）；沙箱 id 由工作空间与会话的随机 id 派生，不可枚举。
 */
import { DurableObject } from "cloudflare:workers";
import { Files } from "@cloudflare/sandbox";
import { handleEnvRequest } from "./bridge.js";

const INACTIVITY_MS = 10 * 60_000;

export class Sandbox extends DurableObject {
  #container() {
    const c = this.ctx.container;
    if (!c) throw new Error("容器绑定没有配置（wrangler.jsonc 的 containers）");
    if (!c.running) {
      c.start({ enableInternet: true });
      c.setInactivityTimeout(INACTIVITY_MS).catch(() => {});
    }
    return c;
  }

  async run(command, cwd, env, timeoutMs) {
    const c = this.#container();
    const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
    const proc = await c.exec(["bash", "-lc", command], { cwd, ...(env ? { env } : {}), ...(signal ? { signal } : {}) });
    try {
      const out = await proc.output();
      const dec = new TextDecoder();
      return { exitCode: out.exitCode, stdout: dec.decode(out.stdout), stderr: dec.decode(out.stderr) };
    } catch (e) {
      if (signal?.aborted) {
        proc.kill(9);
        throw new Error(`命令超过 ${Math.round(timeoutMs / 1000)} 秒未结束，已终止（timeout）`);
      }
      throw e;
    }
  }

  async readB64(path) {
    const res = await new Files(this.#container()).readFile(path);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async writeB64(path, b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await new Files(this.#container()).writeFile(path, bytes);
  }

  async destroyContainer() {
    if (this.ctx.container?.running) await this.ctx.container.destroy();
  }

  /** 预览：把请求转给容器里监听 port 的服务（path 已去掉预览前缀） */
  async proxy(port, request) {
    return this.#container().getTcpPort(port).fetch(request);
  }
}

const PREVIEW_PATH = /^\/previews\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/(\d{4,5})(\/.*)?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const stub = (id) => env.Sandbox.getByName(id);

    // 预览：子域名形式 <port>-<id>.<PREVIEW_HOSTNAME>
    const host = (env.PREVIEW_HOSTNAME || "").toLowerCase();
    if (host && url.hostname.toLowerCase().endsWith("." + host)) {
      const label = url.hostname.slice(0, -(host.length + 1));
      const m = /^(\d{4,5})-([a-z0-9-]{1,63})$/.exec(label);
      if (!m) return new Response("not found", { status: 404 });
      return stub(m[2]).proxy(Number(m[1]), new Request(new URL(url.pathname + url.search, "http://container").toString(), request));
    }
    // 预览：路径形式 /previews/<id>/<port>/...
    const pm = PREVIEW_PATH.exec(url.pathname);
    if (pm) {
      if (!pm[3]) return Response.redirect(`${url.origin}/previews/${pm[1]}/${pm[2]}/`, 302);
      return stub(pm[1]).proxy(Number(pm[2]), new Request(new URL(pm[3] + url.search, "http://container").toString(), request));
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
        };
      },
    });
    return res ?? new Response("Pi Studio Cloudflare executor", { status: 200 });
  },
};
