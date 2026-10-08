// 项目预览：让沙箱里的 Web 项目真正跑起来，通过 E2B 给端口分配的公网地址在页面里预览（像复杂 artifact 一样有运行环境）。
//
//   - 会话里：Agent 自己在会话沙箱里起服务（bash 后台运行），再调 preview_app 拿预览地址（tools.ts）；
//   - 资产库里：已保存的项目 zip 单开一个预览沙箱（sandbox.ts 的 openPreviewSandbox），解压、按 planPreview
//     判断怎么跑（静态 / npm build 后静态 / npm start|dev）、后台启动、等端口就绪。启动是异步任务，前端轮询状态。
//
// 只有内置 E2B 有公网端口；自建执行服务模式下不提供预览。预览页面在 E2B 的独立域名上，与本站不同源。
import { BACKGROUND_CONTEXT, type Context as ChordContext } from "@earendil-works/pi-agent-core";
import { fail, resource, type Context } from "../store";
import { readAssetFile } from "./assets";
import { openPreviewSandbox, PREVIEW_IDLE_MS, type SandboxEnv } from "./sandbox";
import type { ArtifactConfig, Resource } from "../../shared/types";

export type PreviewPlan =
  | { kind: "static"; dir: string }
  | { kind: "build"; script: string }
  | { kind: "start"; script: string }
  | { kind: "none"; reason: string };

const STATIC_DIRS = [".", "dist", "build", "out", "public", "site", "docs"];

/** 按项目文件（相对项目根的路径）与 package.json 判断怎么跑。纯函数。 */
export function planPreview(files: string[], pkg?: { scripts?: Record<string, string> }): PreviewPlan {
  const set = new Set(files.map((f) => f.replace(/^\.\//, "")));
  const scripts = pkg?.scripts ?? {};
  // 构建产物优先：dist/build/out 里已经有 index.html 就直接静态服务
  for (const d of ["dist", "build", "out"]) if (set.has(`${d}/index.html`)) return { kind: "static", dir: d };
  if (set.has("package.json")) {
    if (scripts.build) return { kind: "build", script: "build" };
    if (scripts.start) return { kind: "start", script: "start" };
    if (scripts.dev) return { kind: "start", script: "dev" };
  }
  for (const d of STATIC_DIRS) if (set.has(d === "." ? "index.html" : `${d}/index.html`)) return { kind: "static", dir: d };
  return { kind: "none", reason: "没找到可预览的入口：需要 index.html（根目录或 dist / build / public 下），或 package.json 里的 build / start / dev 脚本" };
}

const sq = (s: string) => `'${String(s).replaceAll("'", `'\\''`)}'`;

async function sh(env: SandboxEnv, cmd: string, timeout: number, context: ChordContext): Promise<{ code: number; out: string }> {
  let out = "";
  const r = await env.exec(
    cmd,
    {
      timeout,
      capture: { limits: { maxBytes: 20_000, maxLines: 200, retain: "tail" } },
      onUpdate: (u) => {
        if (u.kind === "replace") out = u.output.text;
      },
    },
    context,
  );
  if (!r.ok) return { code: -1, out: r.error.message };
  return { code: r.value.exitCode, out };
}

/** 后台启动一个长期运行的命令（输出写到 logFile），立即返回。 */
export async function startBackground(env: SandboxEnv, cmd: string, cwd: string, logFile: string, context: ChordContext = BACKGROUND_CONTEXT) {
  const r = await sh(env, `cd ${sq(cwd)} && (nohup bash -c ${sq(cmd)} > ${sq(logFile)} 2>&1 < /dev/null &)`, 30, context);
  if (r.code !== 0) throw new Error(`启动预览服务失败：${r.out}`);
}

/** 等沙箱里 127.0.0.1:<port> 有 HTTP 响应（任何状态码都算就绪）。 */
export async function waitForHttp(env: SandboxEnv, port: number, seconds: number, context: ChordContext = BACKGROUND_CONTEXT): Promise<boolean> {
  const probe = `python3 -c ${sq(
    `import urllib.request,urllib.error,sys\ntry:\n    urllib.request.urlopen('http://127.0.0.1:${port}/', timeout=3)\nexcept urllib.error.HTTPError:\n    pass\nexcept Exception:\n    sys.exit(1)`,
  )}`;
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    if ((await sh(env, probe, 10, context)).code === 0) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * 开发服务器按主机名拦截公网访问时（Vite 6 的 server / preview.allowedHosts、webpack-dev-server 的 allowedHosts），
 * 沙箱里用 localhost 访问一切正常，用户从预览地址打开却只得到 403「Blocked request」，嵌入窗口显示不出来。
 * 在沙箱里带上预览地址的主机名再请求一次：被拦截时返回给 Agent 的改法，否则 null。
 */
export async function hostBlockedHint(env: SandboxEnv, port: number, publicUrl: string, context: ChordContext = BACKGROUND_CONTEXT): Promise<string | null> {
  let host: string;
  try {
    host = new URL(publicUrl).host;
  } catch {
    return null;
  }
  const probe = `python3 -c ${sq(
    `import urllib.request,urllib.error\nreq=urllib.request.Request('http://127.0.0.1:${port}/', headers={'Host': ${JSON.stringify(host)}})\ntry:\n    urllib.request.urlopen(req, timeout=5)\n    print('ok')\nexcept urllib.error.HTTPError as e:\n    body=e.read(4000).decode('utf-8','replace')\n    print('blocked' if e.code in (400,403) and ('allowedHosts' in body or 'is not allowed' in body or 'Invalid Host header' in body) else 'ok')\nexcept Exception:\n    print('ok')`,
  )}`;
  const r = await sh(env, probe, 15, context);
  if (!r.out.includes("blocked")) return null;
  return (
    `端口 ${port} 上的开发服务器拒绝了预览域名（${host}）的访问（Vite 6 等默认只允许 localhost），用户会看到 403「Blocked request」。` +
    `请修改配置后重启服务再预览：Vite 在 vite.config 里加 server: { allowedHosts: true } 与 preview: { allowedHosts: true }；` +
    `webpack-dev-server 设 allowedHosts: "all"；或者先 npm run build，再用 python3 -m http.server ${port} --bind 0.0.0.0 在构建目录里预览静态文件。`
  );
}

/** 按计划在 dir 里启动项目；返回预览地址。log 回调给出阶段说明（资产预览的状态里展示）。 */
export async function runPreviewPlan(
  env: SandboxEnv,
  dir: string,
  plan: PreviewPlan,
  port: number,
  log: (line: string) => void,
  context: ChordContext = BACKGROUND_CONTEXT,
): Promise<string> {
  if (plan.kind === "none") throw new Error(plan.reason);
  const url = await env.exposePort?.(port, context);
  if (!url) throw new Error("当前执行服务不支持端口预览（需要 E2B，或实现了 /env/expose 的 Cloudflare / 自建执行服务）");
  const serveStatic = async (sub: string) => {
    log(`启动静态服务：${sub}`);
    await startBackground(env, `python3 -m http.server ${port} --bind 0.0.0.0`, sub === "." ? dir : `${dir}/${sub}`, "/tmp/preview-server.log", context);
  };
  if (plan.kind === "static") await serveStatic(plan.dir);
  else {
    log("安装依赖：npm install");
    const inst = await sh(env, `cd ${sq(dir)} && npm install --no-audit --no-fund 2>&1 | tail -n 20`, 600, context);
    if (inst.code !== 0) throw new Error(`npm install 失败：\n${inst.out}`);
    if (plan.kind === "build") {
      log(`构建：npm run ${plan.script}`);
      const b = await sh(env, `cd ${sq(dir)} && npm run ${plan.script} 2>&1 | tail -n 40; exit \${PIPESTATUS[0]}`, 600, context);
      if (b.code !== 0) throw new Error(`npm run ${plan.script} 失败：\n${b.out}`);
      const ls = await sh(env, `cd ${sq(dir)} && for d in dist build out; do [ -f "$d/index.html" ] && echo "$d" && break; done`, 30, context);
      const out = ls.out.trim().split("\n").pop()?.trim();
      if (!out) throw new Error("构建完成，但 dist / build / out 里没有 index.html");
      await serveStatic(out);
    } else {
      log(`启动：npm run ${plan.script}`);
      const extra = plan.script === "dev" ? ` -- --host 0.0.0.0 --port ${port}` : "";
      await startBackground(env, `PORT=${port} HOST=0.0.0.0 npm run ${plan.script}${extra}`, dir, "/tmp/preview-server.log", context);
    }
  }
  log("等待服务就绪…");
  if (!(await waitForHttp(env, port, plan.kind === "static" ? 30 : 180, context))) {
    const tail = await sh(env, "tail -n 40 /tmp/preview-server.log 2>/dev/null", 10, context);
    throw new Error(`服务没有在端口 ${port} 上响应。日志：\n${tail.out}`);
  }
  const blocked = await hostBlockedHint(env, port, url, context);
  if (blocked) throw new Error(blocked);
  return url;
}

// ---------------- 资产预览任务 ----------------

export type AssetPreviewStatus = { status: "idle" | "starting" | "ready" | "failed"; url?: string; error?: string; log?: string[]; startedAt?: number };
type Job = AssetPreviewStatus & { sha: string; env?: SandboxEnv };
const jobs = new Map<string, Job>();
const jobKey = (ctx: Context, assetId: string) => `${ctx.workspaceId}\0${assetId}`;
export const DEFAULT_PREVIEW_PORT = 8000;

export function _resetPreviewsForTests() {
  jobs.clear();
}

const publicStatus = (j: Job | undefined): AssetPreviewStatus =>
  j ? { status: j.status, ...(j.url ? { url: j.url } : {}), ...(j.error ? { error: j.error } : {}), log: j.log ?? [], startedAt: j.startedAt } : { status: "idle" };

/** 当前状态；顺便给预览沙箱续期（有人在看就别回收）。 */
export async function assetPreviewStatus(ctx: Context, assetId: string): Promise<AssetPreviewStatus> {
  await resource(ctx, assetId, "artifact");
  const j = jobs.get(jobKey(ctx, assetId));
  if (j?.status === "ready") await j.env?.keepAlive?.(PREVIEW_IDLE_MS);
  return publicStatus(j);
}

/** 启动（或复用）一个资产的项目预览：立即返回 starting，后台解压、安装、启动。 */
export async function startAssetPreview(ctx: Context, assetId: string, o: { port?: number; restart?: boolean } = {}): Promise<AssetPreviewStatus> {
  const a = (await resource(ctx, assetId, "artifact")) as Resource<ArtifactConfig>;
  if (a.data.format !== "file" || a.data.mimeType !== "application/zip" || !a.data.sha) fail(400, "只有项目包（zip）可以预览；HTML 资产直接在详情页里看");
  const key = jobKey(ctx, assetId);
  const existing = jobs.get(key);
  if (existing && existing.sha === a.data.sha && !o.restart && (existing.status === "starting" || existing.status === "ready")) return publicStatus(existing);
  const env = await openPreviewSandbox(ctx, `preview/${assetId}`);
  const port = o.port ?? DEFAULT_PREVIEW_PORT;
  const job: Job = { status: "starting", sha: a.data.sha, env, log: [], startedAt: Date.now() };
  jobs.set(key, job);
  const log = (line: string) => {
    job.log = [...(job.log ?? []), line].slice(-20);
  };
  void (async () => {
    try {
      // 换版本 / 重启：先停掉这个预览沙箱里的旧服务
      await sh(env, `pkill -f "http.server ${port}" ; pkill -f "npm run" ; true`, 15, BACKGROUND_CONTEXT);
      log("上传项目包");
      const { bytes } = await readAssetFile(ctx, assetId);
      const root = `/home/user/preview/${a.data.sha!.slice(0, 12)}`;
      const w = await env.writeFile(`${root}.zip`, new Uint8Array(bytes), BACKGROUND_CONTEXT);
      if (!w.ok) throw new Error(`上传项目包失败：${w.error.message}`);
      log("解压");
      const unzip = await sh(
        env,
        `rm -rf ${sq(root)} && python3 -c ${sq(`import zipfile,sys\nzipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])`)} ${sq(`${root}.zip`)} ${sq(root)} && ls -A ${sq(root)}`,
        120,
        BACKGROUND_CONTEXT,
      );
      if (unzip.code !== 0) throw new Error(`解压失败：${unzip.out}`);
      // save_asset 打的包只有一个顶层目录（<项目名>/...）
      const top = unzip.out.trim().split("\n").filter(Boolean);
      const dir = top.length === 1 ? `${root}/${top[0]}` : root;
      const files = (a.data.entries ?? []).map((e) => e.path);
      let pkg: { scripts?: Record<string, string> } | undefined;
      if (files.includes("package.json")) {
        const r = await env.readTextFile(`${dir}/package.json`, BACKGROUND_CONTEXT);
        if (r.ok) {
          try {
            pkg = JSON.parse(r.value);
          } catch {
            /* package.json 坏了就当没有 */
          }
        }
      }
      const url = await runPreviewPlan(env, dir, planPreview(files, pkg), port, log);
      job.url = url;
      job.status = "ready";
      log("就绪");
    } catch (e) {
      job.status = "failed";
      job.error = e instanceof Error ? e.message : String(e);
    }
  })();
  return publicStatus(job);
}
