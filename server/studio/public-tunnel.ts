// 本地开发用的公网地址（docs/APPS.md「应用工具」）：应用工具跑在 Cloudflare 上，要回调 Studio 的 /api/apps/:ref/invoke，
// 需要 Studio 有公网地址（STUDIO_PUBLIC_URL）。本地没有时，设 STUDIO_PUBLIC_TUNNEL=cloudflared，启动时开一个 cloudflared
// 临时隧道（trycloudflare.com，地址每次启动都不同），把地址写进 STUDIO_PUBLIC_URL。生产环境请直接配固定的 STUDIO_PUBLIC_URL。
import { spawn } from "node:child_process";

export async function startPublicTunnel(port: number, o: { bin?: string; timeoutMs?: number } = {}): Promise<{ url: string; stop: () => void }> {
  const bin = o.bin ?? process.env.STUDIO_TUNNEL_BIN ?? "cloudflared";
  const child = spawn(bin, ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "pipe", "pipe"] });
  const stop = () => {
    if (child.exitCode === null) child.kill();
  };
  return new Promise((resolve, reject) => {
    let output = "";
    const done = (err?: Error, url?: string) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.stderr.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
      if (err) {
        stop();
        reject(err);
      } else resolve({ url: url!, stop });
    };
    const onData = (b: Buffer) => {
      output += b.toString();
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(output);
      if (m) done(undefined, m[0]);
    };
    const onExit = (code: number | null) => done(new Error(`cloudflared 隧道进程退出（${code}）：${output.trim().slice(-300)}`));
    const onError = (e: Error) => done(new Error(`启动 cloudflared 隧道失败（${e.message}）：请先安装 cloudflared（brew install cloudflared）`));
    const timer = setTimeout(() => done(new Error(`cloudflared 隧道 ${Math.round((o.timeoutMs ?? 30_000) / 1000)} 秒内没有给出地址`)), o.timeoutMs ?? 30_000);
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", onExit);
    child.on("error", onError);
  });
}
