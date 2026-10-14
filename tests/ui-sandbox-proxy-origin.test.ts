/** 外部 MCP 界面沙箱代理页（server/engine/ui/proxy.ts）：没配 KUMI_PUBLIC_URL 时父窗口源回落到本机地址，端口与服务默认一致（3008） */
import test from "node:test";
import assert from "node:assert/strict";

const { handleSandboxProxy } = await import("../server/engine/ui/proxy.ts");

function render(env: Record<string, string | undefined>): string {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, { MCP_APPS_SANDBOX_DOMAIN: "sandbox.test" });
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try {
    let body = "";
    const res = { writeHead: () => res, end: (b: string) => void (body = b) } as any;
    assert.equal(handleSandboxProxy({ headers: { host: "0123456789abcdef.sandbox.test" }, url: "/proxy.html", method: "GET" } as any, res), true);
    return body;
  } finally {
    delete process.env.MCP_APPS_SANDBOX_DOMAIN;
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

test("没配 KUMI_PUBLIC_URL、没设 PORT：父窗口源是 http://127.0.0.1:3008（与服务默认端口一致）", () => {
  assert.match(render({ KUMI_PUBLIC_URL: undefined, PORT: undefined }), /const PARENT = "http:\/\/127\.0\.0\.1:3008"/);
});

test("设了 PORT 用它；配了 KUMI_PUBLIC_URL 用它的源", () => {
  assert.match(render({ KUMI_PUBLIC_URL: undefined, PORT: "4100" }), /const PARENT = "http:\/\/127\.0\.0\.1:4100"/);
  assert.match(render({ KUMI_PUBLIC_URL: "https://kumi.example.com/app", PORT: "4100" }), /const PARENT = "https:\/\/kumi\.example\.com"/);
});
