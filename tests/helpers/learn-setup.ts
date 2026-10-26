/**
 * 学一下测试的共用环境：脚本化模型可用的应用 + 假 Meta / Shopify + 已发布的公共本体（DTC 模板，带「策略与原则」一类、
 * 已记一条团队原则「Meta 花费占比不超过 60%」；没有「决策记录」「本月主推」两类——学一下第一次写时顺手建）。
 * 调用前测试文件要先 setupTestDb。
 */
import { startApp } from "./scripted-model.ts";
import { startFakePlatforms, FAKE_IDS } from "./fake-ad-platforms.ts";
import type { Context } from "../../server/store.ts";

export const MINUTES = "双 11 复盘会纪要\n\n王总：双 11 这十天 Meta 放到七成，过了就收回来\n\n大促看 ROAS 一律按我们自己的订单，定金也算进去\n\n文案不写最低价，平台审核会拒\n\n11/1 起暂停 TikTok 拉新，预算给 Google 品牌词\n\n双 11 主推羊毛大衣驼色、黑色\n\n我自己的周报按周日开始算";

export async function learnSetup() {
  process.env.ALLOW_PRIVATE_INTEGRATIONS = "true";
  process.env.PRIVATE_INTEGRATION_HOSTS = "127.0.0.1";
  await import("../../server/assets/hooks");
  await import("../../server/ontology/instance-hooks.ts");
  const app = await startApp();
  const fake = await startFakePlatforms();
  const { repo } = await import("../../server/db/data-source.ts");
  const { Memberships } = await import("../../server/db/entities.ts");
  const { addResource } = await import("../../server/store.ts");
  const { saveDraft, getOntology, patchOntology } = await import("../../server/ontology/defs.ts");
  const { publish } = await import("../../server/ontology/publish.ts");
  const { templateCore, templateOf } = await import("../../server/ontology/templates/index.ts");
  const { contextTypeFromTemplate, contextTemplateOf } = await import("../../server/ontology/context/templates.ts");
  const { loadInstanceRuntime } = await import("../../server/ontology/catalog.ts");
  const { insertObject } = await import("../../server/ontology/objects.ts");
  const ws = app.workspace;
  const ownerId = (await repo(Memberships).findOneByOrFail({ workspaceId: ws, role: "owner" })).userId;
  const owner: Context = { workspaceId: ws, userId: ownerId, role: "owner" };
  const defs = fake.integrations();
  await addResource(owner, "integration", defs.meta.name, defs.meta.data, defs.meta.secret);
  await addResource(owner, "integration", defs.shopify.name, defs.shopify.data, defs.shopify.secret);
  const def = templateCore(templateOf("dtc"), { platforms: { meta: "meta-ads", shopify: "shopify" }, settings: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, locale: "zh", timezone: "Asia/Shanghai", currency: "CNY" });
  def.types.push(contextTypeFromTemplate(contextTemplateOf("strategy")!, { has: (n) => def.types.some((t) => t.name === n) }));
  const cur = await getOntology(owner, "core");
  await saveDraft(owner, "core", { definition: def, expectedDraftHash: cur.data.draftHash });
  await publish(owner, "core");
  await patchOntology(owner, "core", { settings: { values: { meta_account_id: FAKE_IDS.metaAccount, meta_conversion_action: "purchase", meta_account_currency: "CNY" }, timezone: "Asia/Shanghai", currency: "CNY" } as never });
  const coreId = (await getOntology(owner, "core")).id;
  const irt = await loadInstanceRuntime(ws);
  const old = await insertObject({ ...owner, trusted: false }, irt, "strategy", { principle: "Meta 花费占比不超过 60%", area: "budget", source: "对话录入" });
  const oldOid = String(old.object._oid);
  /** 工具里用的最小 ToolContext（只读得到这些字段） */
  const tcFor = (ctx: Context, o: { userText?: string; sessionId?: string; runId?: string } = {}) =>
    ({ ctx, agentId: "kumi", sessionId: o.sessionId ?? "sess_learn", runId: o.runId ?? "run_learn", userText: o.userText ?? "", effectiveCfg: { ontology: { ids: [coreId], actions: [] } } }) as never;
  return { app, fake, ws, owner, ownerId, coreId, oldOid, tcFor, close: async () => (await app.close(), await fake.close()) };
}
