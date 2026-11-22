/**
 * 应用即扩展测试的共用夹具：假 Cloudflare + 平台发布 env、给空间加成员、发布一个应用。
 * 调用前先 setupTestDb（本文件只在函数里惰性导入服务端模块）。
 */
import type { Context } from "../../server/store";
import type { AppManifest } from "../../server/engine/apps/manifest";

export const CF = { token: "cf-apps-token", accountId: "0123456789abcdef0123456789abcdef", namespace: "ns-apps" };

/** 启动假 Cloudflare 并写平台发布 env；返回关闭函数。 */
export async function startAppsPlatform() {
  const { startFakeCloudflare } = await import("./fake-cloudflare");
  const fake = await startFakeCloudflare(CF);
  Object.assign(process.env, {
    CF_API_BASE: fake.base,
    CF_ACCOUNT_ID: CF.accountId,
    CF_API_TOKEN: CF.token,
    CF_PUBLISH_NAMESPACE: CF.namespace,
    CF_PUBLISH_URL_TEMPLATE: "https://{name}.apps.example.com/",
    // 边缘路由 KV：落地页的应用发布地址（alias:<slug>）要它（server/engine/cloudflare-platform.ts platformEdgeKv）
    CF_DOMAINS_KV_NAMESPACE_ID: fake.kvNamespace,
  });
  return {
    fake,
    async close() {
      for (const k of ["CF_API_BASE", "CF_ACCOUNT_ID", "CF_API_TOKEN", "CF_PUBLISH_NAMESPACE", "CF_PUBLISH_URL_TEMPLATE", "CF_DOMAINS_KV_NAMESPACE_ID"]) delete process.env[k];
      await fake.close();
    },
  };
}

/** 给已存在的空间加一个成员，返回其 Context。 */
export async function addMember(workspaceId: string, userId: string, role: Context["role"] = "editor"): Promise<Context> {
  const { seedUser, insertRow } = await import("./db.ts");
  await seedUser(userId);
  await insertRow("memberships", { workspaceId, userId, role });
  return { workspaceId, userId, role };
}

/** 在空间里建一个 Agent，返回 id。 */
export async function addAgent(ctx: Context, name = "写作助手"): Promise<string> {
  const { addResource } = await import("../../server/store");
  const { defaultAgent } = await import("../../shared/types");
  return (await addResource({ ...ctx, role: "owner" }, "agent", name, { ...defaultAgent, providerId: "demo" })).id;
}

/** 以 ctx 的身份发布一个静态应用（经 publishFilesAsApp，会走假 Cloudflare）。 */
export async function publishTestApp(ctx: Context, name: string, manifest?: Partial<AppManifest>, html = `<h1>${name}</h1>`) {
  const { publishFilesAsApp } = await import("../../server/engine/cloudflare-publish");
  const { platformPublishConfig } = await import("../../server/engine/cloudflare-platform");
  const { parseManifest } = await import("../../server/engine/apps/manifest");
  return publishFilesAsApp(ctx, platformPublishConfig()!, name, { "/index.html": Buffer.from(html) }, {
    ...(manifest ? { manifest: parseManifest({ manifestVersion: 2, name, ...manifest }) } : {}),
  });
}
