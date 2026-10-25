// 帮助站截图 W2（scripts/help-shots-w2.mjs）的造数小工具：在截图服务运行时、同一个数据目录上做接口做不到的几件事，打一行 JSON。
// W2_MODE：
//   user    —— 建一个账号（W2_NAME / W2_EMAIL / W2_PASSWORD；只在这个子进程里开放注册，服务本身不开）
//   type    —— 按语言生成「本月主推」这一类背景信息的对象类型定义（W2_LOCALE、W2_TYPES：已有类型名 JSON 数组），不碰数据库
//   image   —— 把一张图片（W2_FILE）存成工作空间 W2_WORKSPACE 里、W2_USER 名下的图片资产（名字 W2_ASSET_NAME），给广告预览卡用
//   today   —— 清掉 W2_WORKSPACE / W2_USER 的首页「今天」缓存，下次打开首页时重新全量检测（接上 Shopify、录入主推之后用）
const env = process.env;
const mode = env.W2_MODE;

if (mode === "type") {
  const { contextTemplateOf, contextTypeFromTemplate } = await import("../server/ontology/context/templates.ts");
  const types = new Set<string>(JSON.parse(env.W2_TYPES ?? "[]"));
  const type = contextTypeFromTemplate(contextTemplateOf("monthly_featured")!, { locale: (env.W2_LOCALE ?? "zh") as "zh" | "en" | "ja", has: (t) => types.has(t) });
  process.stdout.write(JSON.stringify(type) + "\n");
  process.exit(0);
}

const { initDb, closeDb, repo } = await import("../server/db/data-source.ts");
await initDb();
let out: unknown = { ok: true };
if (mode === "user") {
  process.env.ALLOW_SIGNUP = "true";
  const { signUp } = await import("../server/auth.ts");
  const u = await signUp({ name: env.W2_NAME, email: env.W2_EMAIL, password: env.W2_PASSWORD });
  out = { userId: u.id };
} else if (mode === "image") {
  await import("../server/assets/hooks");
  const { readFileSync } = await import("node:fs");
  const { storeAssetBytes } = await import("../server/engine/assets.ts");
  const { addResource } = await import("../server/store.ts");
  const ctx = { workspaceId: env.W2_WORKSPACE!, userId: env.W2_USER!, role: "owner" as const };
  const bytes = readFileSync(env.W2_FILE!);
  const sha = await storeAssetBytes(ctx, bytes);
  const name = env.W2_ASSET_NAME!;
  const a = await addResource(ctx, "artifact", name, { format: "file", content: "", fileName: name, mimeType: "image/png", size: bytes.byteLength, sha, description: "", agentId: "", sessionId: "" });
  out = { assetId: a.id };
} else if (mode === "today") {
  const { HomeToday } = await import("../server/db/entities.ts");
  await repo(HomeToday).delete({ workspaceId: env.W2_WORKSPACE!, userId: env.W2_USER! });
} else throw new Error("W2_MODE 不认识：" + mode);
await closeDb();
process.stdout.write(JSON.stringify(out) + "\n");
process.exit(0);

export {};
