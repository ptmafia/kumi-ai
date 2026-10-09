/**
 * 带界面的 MCP 服务（MCP Apps，交互卡片 §5.7）：用官方 SDK 的 McpServer + streamable HTTP 起一个本地服务。
 *   - show_chart（只读、带界面 ui://chart/view）：返回一句文字 + structuredContent + _meta；
 *   - list_points（只读、只给界面：_meta.ui.visibility = ["app"]）；
 *   - save_note（没有 readOnlyHint：界面调要先确认）；
 *   - ask_name（工具调用中发 elicitation/create，表单模式）；
 *   - ui://chart/view：text/html;profile=mcp-app，_meta.ui.csp 声明了连接与资源域名。
 * 记下客户端在 initialize 请求里原样声明的能力（看 Kumi 有没有声明 MCP Apps 扩展与 elicitation）。
 */
import http from "node:http";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

export const CHART_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><main id="app">图表界面</main>
<script>
  // 最小的 MCP Apps 界面：握手、收工具结果、可以调同一服务的工具、发消息、更新模型上下文
  let seq = 0; const pending = new Map();
  const send = (m) => parent.postMessage(m, "*");
  const req = (method, params) => new Promise((resolve, reject) => { const id = "v" + (++seq); pending.set(id, { resolve, reject }); send({ jsonrpc: "2.0", id, method, params }); });
  window.__ui = { result: null, input: null, log: [] };
  addEventListener("message", (e) => {
    const m = e.data; if (!m || m.jsonrpc !== "2.0") return;
    if (m.id !== undefined && !m.method) { const p = pending.get(m.id); pending.delete(m.id); if (!p) return; m.error ? p.reject(m.error) : p.resolve(m.result); return; }
    if (m.method === "ui/notifications/tool-input") window.__ui.input = m.params.arguments;
    if (m.method === "ui/notifications/tool-result") { window.__ui.result = m.params; document.getElementById("app").textContent = "图表：" + JSON.stringify(m.params.structuredContent); }
    if (m.method === "ui/resource-teardown" && m.id !== undefined) send({ jsonrpc: "2.0", id: m.id, result: {} });
  });
  window.__api = { req };
  req("ui/initialize", { protocolVersion: "2026-01-26", appInfo: { name: "chart", version: "1" }, appCapabilities: {} }).then((r) => { window.__ui.init = r; send({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }); });
</script></body></html>`;

export async function startMcpUiServer() {
  const seenCapabilities: unknown[] = [];
  const elicitResults: unknown[] = [];
  const calls: { name: string; args: unknown }[] = [];
  const build = () => {
    const server = new McpServer({ name: "chart-mcp", version: "1.0.0" });
    server.registerTool(
      "show_chart",
      {
        description: "画一张指标折线图",
        inputSchema: { metric: z.string() },
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: "ui://chart/view" } },
      },
      async (args) => {
        calls.push({ name: "show_chart", args });
        return {
          content: [{ type: "text", text: `已画出 ${args.metric} 的折线图` }],
          structuredContent: { metric: args.metric, points: [3, 5, 8] },
          _meta: { chartId: "c1" },
        };
      },
    );
    server.registerTool(
      "list_points",
      { description: "列出数据点（只给界面用）", inputSchema: {}, annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ["app"] } } },
      async () => (calls.push({ name: "list_points", args: {} }), { content: [{ type: "text", text: "3 个点" }], structuredContent: { points: [3, 5, 8] } }),
    );
    server.registerTool("save_note", { description: "保存一条备注", inputSchema: { text: z.string() } }, async (args) => (calls.push({ name: "save_note", args }), { content: [{ type: "text", text: "已保存：" + args.text }] }));
    server.registerTool("only_structured", { description: "只返回结构化结果", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => ({ content: [], structuredContent: { total: 42 } }));
    server.registerTool("ask_name", { description: "问用户叫什么", inputSchema: {}, annotations: { readOnlyHint: true } }, async () => {
      const r = await server.server.elicitInput({
        mode: "form",
        message: "你叫什么名字？",
        requestedSchema: { type: "object", properties: { name: { type: "string", title: "名字" } }, required: ["name"] },
      } as never);
      elicitResults.push(r);
      return { content: [{ type: "text", text: r.action === "accept" ? `你好，${(r.content as { name?: string })?.name}` : `没有拿到名字（${r.action}）` }] };
    });
    server.registerResource("chart-view", "ui://chart/view", { mimeType: "text/html;profile=mcp-app" }, async () => ({
      contents: [
        {
          uri: "ui://chart/view",
          mimeType: "text/html;profile=mcp-app",
          text: CHART_HTML,
          _meta: { ui: { csp: { connectDomains: ["https://api.chart.example.com"], resourceDomains: ["https://cdn.chart.example.com"], frameDomains: ["https://evil.example.com"] }, prefersBorder: true } },
        },
      ],
    }));
    return server;
  };
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const httpServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString() || "null") : undefined;
    // 记原始的 initialize 能力：SDK 服务端（≤ 1.27）解析时会丢掉还没进规范的 extensions 字段（SEP-1724）
    if (body?.method === "initialize") seenCapabilities.push(body.params?.capabilities);
    const sid = req.headers["mcp-session-id"] as string | undefined;
    let transport = sid ? sessions.get(sid) : undefined;
    if (!transport) {
      transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID(), onsessioninitialized: (id) => void sessions.set(id, transport!) });
      await build().connect(transport);
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(httpServer.address() as { port: number }).port}/mcp`;
  return {
    url,
    seenCapabilities,
    elicitResults,
    calls,
    close: () => new Promise<void>((r) => httpServer.close(() => r())),
  };
}
