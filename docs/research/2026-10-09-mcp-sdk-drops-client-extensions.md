# MCP TypeScript SDK 服务端丢掉客户端声明的 `extensions`（可提交上游的复现）

2026-10-09 · 是否提交上游由负责人决定；Kumi 不 fork SDK，测试夹具从原始请求里读能力（`tests/helpers/mcp-ui-server.ts`）。

## 现象

MCP Apps（`io.modelcontextprotocol/ui`）要求客户端在 `initialize` 的 `capabilities.extensions` 里声明支持界面（SEP-1724）。
`@modelcontextprotocol/sdk` 1.27.1 的客户端会把这个字段原样发出去，但服务端按 `ClientCapabilitiesSchema` 解析时把不认识的
`extensions` 去掉了：`server.getClientCapabilities()` 拿不到，用 SDK 写的服务因此无法判断客户端能不能显示界面。

## 最小复现

在装了 `@modelcontextprotocol/sdk@1.27.1` 的目录里保存为 `repro.mjs`，`node repro.mjs`：

```js
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const [ct, st] = InMemoryTransport.createLinkedPair();
let raw;
const server = new Server({ name: "repro-server", version: "0.0.0" }, { capabilities: {} });
await server.connect(st);
const sdkOnMessage = st.onmessage;
st.onmessage = (m, extra) => { if (m.method === "initialize") raw = m.params.capabilities; return sdkOnMessage(m, extra); };

const client = new Client(
  { name: "repro-client", version: "0.0.0" },
  { capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } },
);
await client.connect(ct);
console.log("on the wire     :", JSON.stringify(raw));
console.log("getClientCapabilities():", JSON.stringify(server.getClientCapabilities()));
await client.close();
```

实际输出（2026-10-09，Node 22，macOS）：

```
on the wire     : {"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}}
getClientCapabilities(): {}
```

期望：`getClientCapabilities()` 里保留 `extensions`（或至少对 `capabilities` 用 passthrough，不丢未知键）。

## 影响与临时做法

- 影响：用 TypeScript SDK 写的 MCP 服务读不到客户端的界面能力，只能无条件返回 `_meta.ui`，或干脆不返回。
  客户端（包括 Kumi）照规范发送，不受影响。
- 临时做法：服务端在交给 SDK 之前从原始 `initialize` 请求里读 `params.capabilities.extensions`（HTTP 传输下即请求体），
  或等 SDK 在 schema 里加入 `extensions` / 改为 passthrough。

## 建议的上游 issue 标题

`Server strips ClientCapabilities.extensions (SEP-1724) — getClientCapabilities() returns {} for MCP Apps clients`
