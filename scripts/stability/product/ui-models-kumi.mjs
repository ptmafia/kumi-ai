// ui 组 · 模块 3 补充：Kumi 行上的 providerId 不随「Kumi 助手 → 默认模型」变化，导致那条连接永远删不掉（提示去 Kumi 里解除绑定，但 Kumi 没有地方能解除）
import { makeCopy, Server, roles, runCase, log, Client } from "./plib.mjs";
import { JSONL } from "./ui-lib.mjs";
const N = Number(process.env.N || 3);
const dir = makeCopy("ui-models-kumi");
const srv = new Server(dir);
await srv.start();
const R = await roles(srv.base);
const body = (name) => ({ kind: "provider", name, data: { protocol: "openai", baseUrl: "http://127.0.0.1:9/v1", model: "m", contextWindow: 128000, inputCost: 0, outputCost: 0, cacheRetention: "short", supportsReasoning: false, supportsImages: false, maxRetries: 0 }, secret: "sk-x" });
await runCase("ui-models", "对照：新工作空间换了 Kumi 模型后第一条连接能删（Kumi 行停在 demo，不复现迁移工作空间的卡死）", N, async (i) => {
  const ws = await R.owner.ok("/workspaces", "POST", { name: `Kumi 绑定 ${i}` });
  const c = new Client(srv.base); c.cookie = R.owner.cookie; c.workspace = ws.id ?? ws.workspace?.id;
  const a = await c.ok("/resources", "POST", body("A 第一条"));
  await c.ok("/bootstrap"); // 触发 ensureKumiAgent：Kumi 行从 demo 换成默认（A）
  const b = await c.ok("/resources", "POST", body("B 第二条"));
  const v = await c.ok("/settings/assistant");
  await c.ok("/settings/assistant", "PUT", { providerId: b.id, model: "m", baseVersion: v.settings.version });
  await c.ok("/settings/default-model", "PATCH", { providerId: b.id });
  const boot = await c.ok("/bootstrap");
  const kumiRow = boot.resources.find((r) => r.id === boot.assistant.agentId);
  const del = await c.api(`/resources/${a.id}`, "DELETE");
  const blocked = del.status === 409 && /Kumi/.test(del.body?.error ?? "");
  return { ok: !blocked, detail: `Kumi 设置 providerId=B，默认=B；Kumi 行 data.providerId=${kumiRow?.data?.providerId === a.id ? "A" : kumiRow?.data?.providerId}；DELETE A → ${del.status} ${del.body?.error ?? ""}`, ids: { workspaceId: c.workspace, providerA: a.id } };
}, JSONL);
await srv.stop();
