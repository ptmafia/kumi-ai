// C 成熟连接走查（scripts/c-connect-walkthrough.mjs）用的服务启动器：同一进程里先装一个假的意图判断，再加载真正的服务（server/index.ts，
// --production 时前端用 dist/client）。走查要从字面的「接上 Google Ads」走先接后答（设计复核 C2），而走查环境没有真的意图判断模型。
// 意图答案来自环境变量 WALK_INTENTS（JSON：{ 这句话: { 类别: 概率 } }），别的话一律不答（= 拿不准，交给主模型）。不改产品代码。
// 用法：由走查 spawn：node --import tsx scripts/c-walk-server.ts --production
import { useFakeIntent } from "../tests/helpers/fake-intent.ts";

const fi = await useFakeIntent();
for (const [message, probs] of Object.entries(JSON.parse(process.env.WALK_INTENTS || "{}") as Record<string, Record<string, number>>)) fi.set(message, probs);
await import("../server/index.ts");
