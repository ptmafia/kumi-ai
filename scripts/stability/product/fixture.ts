// 稳定性用例的夹具进程：按服务端的正常路径（与 Agent 的 save_asset 相同：storeAssetBytes 存正文 → addResource / updateResource 登记）
// 在数据副本里建文件资产。通用资源接口不再接受客户端给的 sha（产品稳定性审查 C1），用例不能再「写正文 + POST /resources」造夹具。
// 用法：DATA_DIR=<副本>/data KUMI_SKIP_DOTENV=1 node --import tsx scripts/stability/product/fixture.ts
// 标准输入每行一个 JSON：{ id, op: "file", workspaceId, userId, name, fileName, mimeType, base64, replaceId? }；标准输出每行 { id, ok, result | error }。
import { createInterface } from "node:readline";

delete process.env.DATABASE_URL;
const { initDb, repo } = await import("../../../server/db/data-source.ts");
await initDb();
const { Memberships } = await import("../../../server/db/entities.ts");
const { addResource, updateResource, resource } = await import("../../../server/store.ts");
const { storeAssetBytes } = await import("../../../server/engine/assets.ts");

async function ctxOf(workspaceId: string, userId: string) {
  const m = await repo(Memberships).findOneBy({ workspaceId, userId });
  if (!m) throw new Error(`不是成员：${userId}`);
  return { workspaceId, userId, role: m.role as "owner" | "editor" | "member" | "viewer" };
}

async function handle(r: any) {
  if (r.op !== "file") throw new Error("未知操作 " + r.op);
  const ctx = await ctxOf(r.workspaceId, r.userId);
  const bytes = Buffer.from(r.base64, "base64");
  const sha = await storeAssetBytes(ctx, bytes);
  const data = { format: "file", content: "", fileName: r.fileName, mimeType: r.mimeType, size: bytes.byteLength, sha, description: r.description ?? "", agentId: "", sessionId: "" };
  if (r.replaceId) {
    const old = await resource(ctx, r.replaceId, "artifact");
    return updateResource(ctx, old.id, r.name ?? old.name, data);
  }
  return addResource(ctx, "artifact", r.name ?? r.fileName, data);
}

const rl = createInterface({ input: process.stdin });
process.stdout.write(JSON.stringify({ ready: true }) + "\n");
for await (const line of rl) {
  if (!line.trim()) continue;
  let req: any;
  try {
    req = JSON.parse(line);
  } catch {
    continue;
  }
  try {
    process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: await handle(req) }) + "\n");
  } catch (e) {
    process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: (e as Error).message }) + "\n");
  }
}
process.exit(0);
