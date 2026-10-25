// 帮助站截图 · W6（scripts/help-shots-w6.mjs）的准备：给演示工作空间的所有者写几条「关于你」的个人记忆（个性化页的记忆一节）。
// 截图服务关着后台整理（KUMI_MEMORY_CONSOLIDATION=off），这里直接走 server/memory/store.ts 的 writeMemory（与设置页、remember 工具同一个入口，
// 照常过规则与相似合并）；来源记成 agent（「Kumi 记下的」），带上来源会话。
// 用法：由 help-shots-w6.mjs 经 c.runTs 调用（环境变量 W6_WS、W6_USER、W6_MEMORIES = JSON [{ content, category }]、W6_SESSION）。
const env = process.env;
env.KUMI_SKIP_DOTENV ??= "1";
const { initDb, closeDb } = await import("../server/db/data-source.ts");
await initDb();
const { writeMemory } = await import("../server/memory/store.ts");
const owner = { workspaceId: env.W6_WS!, userId: env.W6_USER! };
const list = JSON.parse(env.W6_MEMORIES!) as { content: string; category: string }[];
const ids: string[] = [];
let at = Date.now() - list.length * 60_000;
for (const m of list) {
  const r = await writeMemory(owner, { content: m.content, category: m.category, origin: "agent", confidence: 0.9, sourceSessionId: env.W6_SESSION || null }, (at += 60_000));
  if (!r.ok) throw new Error(`记忆没写进去（${r.reason}）：${m.content}`);
  ids.push(r.id);
}
await closeDb();
process.stdout.write(JSON.stringify({ ids }) + "\n");
process.exit(0);

export {};
