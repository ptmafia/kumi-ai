/**
 * Cloudflare 执行服务的 /env 协议逻辑（sandbox/cloudflare-executor/src/bridge.js）。
 * 适配对象用 Docker 里的 Linux 容器模拟 Durable Object + Container（GNU 工具链，与 Cloudflare 沙箱同类环境）；
 * bridge 挂进本地 HTTP 服务后，用 Studio 自己的 SandboxExecutionEnv 连上去跑一整套操作——验证的是端到端协议兼容。
 * 没有 Docker 时跳过。
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "pi-cf-bridge-"));
process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";

const dockerOk = spawnSync("docker", ["image", "inspect", "python:3.12-slim"], { stdio: "ignore" }).status === 0;
const skip = dockerOk ? false : "需要 Docker 与 python:3.12-slim 镜像";

const { handleEnvRequest, sandboxIdOf, HOME } = await import("../sandbox/cloudflare-executor/src/bridge.js");
const { openSandboxEnv } = await import("../server/studio/sandbox-env");
const { BACKGROUND_CONTEXT: cc, loadSkills, applyShellOutputUpdate } = await import("@earendil-works/pi-agent-core");

const containers = new Map<string, string>();
function containerFor(id: string): string {
  let name = containers.get(id);
  if (!name) {
    name = `pi-cf-bridge-${id}-${process.pid}`;
    execFileSync("docker", ["run", "-d", "--rm", "--name", name, "python:3.12-slim", "sleep", "600"], { stdio: "ignore" });
    containers.set(id, name);
  }
  return name;
}
after(() => {
  for (const n of containers.values()) spawnSync("docker", ["rm", "-f", n], { stdio: "ignore" });
});
const adapter = (id: string) => ({
  async exec(cmd: string, o: { cwd?: string; env?: Record<string, string>; timeout?: number } = {}) {
    const args = ["exec", "-w", o.cwd ?? HOME, ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]), containerFor(id), "timeout", String(Math.ceil((o.timeout ?? 600000) / 1000)), "bash", "-c", cmd];
    const r = spawnSync("docker", args, { encoding: "utf8" });
    if (r.status === 124) throw new Error("命令超时（timeout）");
    return { exitCode: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
  },
  async readFile(path: string) {
    const r = spawnSync("docker", ["exec", containerFor(id), "base64", "-w0", path], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr || "No such file");
    return { content: r.stdout.trim(), encoding: "base64" };
  },
  async writeFile(path: string, b64: string) {
    const r = spawnSync("docker", ["exec", "-i", containerFor(id), "bash", "-c", `base64 -d > '${path}'`], { input: b64, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  },
  async destroy() {},
});

test("sandboxIdOf：Studio 的 key 规范化成合法的沙箱 id（DNS 标签）", () => {
  assert.equal(sandboxIdOf("ws_ABC/session_1"), "ws-abc-session-1");
  assert.equal(sandboxIdOf("///"), null);
  assert.ok(sandboxIdOf("x".repeat(100))!.length <= 63);
});

test("bridge 端到端：Studio 的 SandboxExecutionEnv 连上 Cloudflare 桥接逻辑，文件 / 命令 / 预览 / loadSkills 全部可用", { skip, timeout: 180_000 }, async () => {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const request = new Request(`http://bridge${req.url}`, { method: req.method, headers: req.headers as any, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const r = (await handleEnvRequest(request, { token: "tok", getSandbox: adapter, previewUrl: (id: string, port: number) => `https://${port}-${id}.preview.example.com/` })) ?? new Response("x", { status: 404 });
    res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/`;
  try {
    await assert.rejects(openSandboxEnv({ baseUrl: base, token: "wrong", key: "ws1/s1" }), /401|认证/);
    const env = await openSandboxEnv({ baseUrl: base, token: "tok", key: "ws1/s1" });
    assert.equal(env.cwd, "/workspace");
    assert.ok((await env.writeFile("a/one.txt", "第一行\n第二行\n", cc)).ok);
    const t = await env.readTextFile("a/one.txt", cc);
    assert.ok(t.ok && t.value === "第一行\n第二行\n");
    const lines = await env.readTextLines("a/one.txt", { maxLines: 1 }, cc);
    assert.ok(lines.ok && lines.value.join() === "第一行");
    assert.ok((await env.appendFile("a/one.txt", "第三行\n", cc)).ok);
    const after1 = await env.readTextFile("/workspace/a/one.txt", cc);
    assert.ok(after1.ok && after1.value.endsWith("第三行\n"));
    assert.ok((await env.writeFile("a/b.bin", new Uint8Array([0, 1, 255]), cc)).ok);
    const bin = await env.readBinaryFile("a/b.bin", cc);
    assert.ok(bin.ok && [...bin.value].join() === "0,1,255");
    const info = await env.fileInfo("a/one.txt", cc);
    assert.ok(info.ok && info.value.kind === "file" && info.value.name === "one.txt" && info.value.size > 0);
    const list = await env.listDir("a", cc);
    assert.ok(list.ok);
    assert.deepEqual(list.value.map((f) => f.name).sort(), ["b.bin", "one.txt"]);
    const missing = await env.readTextFile("nope.txt", cc);
    assert.ok(!missing.ok && missing.error.code === "not_found");
    assert.ok((await env.renameFile("a/one.txt", "c/two.txt", cc)).ok);
    const ex = await env.exists("c/two.txt", cc);
    assert.ok(ex.ok && ex.value === true);
    const rmNonEmpty = await env.remove("c", undefined, cc);
    assert.ok(!rmNonEmpty.ok, "非递归删非空目录应失败");
    assert.ok((await env.remove("c", { recursive: true }, cc)).ok);
    const canon = await env.canonicalPath("a/b.bin", cc);
    assert.ok(canon.ok && canon.value === "/workspace/a/b.bin");
    const tmpd = await env.createTempDir("pre-", cc);
    assert.ok(tmpd.ok && tmpd.value.startsWith("/tmp/pre-"));
    let view: any;
    const r = await env.exec("echo out; echo err 1>&2; python3 -c 'print(2+3)'; exit 3", { capture: { limits: { maxBytes: 10000, maxLines: 100 } }, onUpdate: (u) => void (view = applyShellOutputUpdate(view, u)) }, cc);
    assert.ok(r.ok && r.value.exitCode === 3, JSON.stringify(r));
    assert.match(view.text, /out[\s\S]*5[\s\S]*err/);
    const to = await env.exec("sleep 5", { timeout: 1 }, cc);
    assert.ok(!to.ok && to.error.code === "timeout", JSON.stringify(to));
    assert.equal(await env.exposePort(8000, cc), "https://8000-ws1-s1.preview.example.com/");
    await env.writeFile("skills/hello/SKILL.md", "---\nname: hello\ndescription: 打招呼\n---\n\n说你好。\n", cc);
    const { skills, diagnostics } = await loadSkills(env, "/workspace/skills", cc);
    assert.deepEqual(diagnostics, []);
    assert.equal(skills[0]?.filePath, "/workspace/skills/hello/SKILL.md");
    await env.close();
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
