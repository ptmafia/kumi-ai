// 系统集成的发布（用户反馈：草稿 → 已发布要是明确的操作）：发布前检查、绑定情况。
// 状态值仍是 draft / ready（界面显示「草稿 / 已发布」）；状态切换的校验与审计在 store.ts 的 updateIntegration 里，所有更新路径都经过。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { Audit, IntegrationCredentials } from "../db/entities.ts";
import { msg } from "../../shared/i18n/index.ts";
import { resources, type Context } from "../store";
import type { AgentConfig, Resource } from "../../shared/types";
import { getCredential, headerScope, needsCredential, secretHeaderValues, usable } from "./credentials";
import type { IntegrationConfig } from "./schema";
import { hostedView } from "./hosted.ts";

export type PublishCheck = { problems: string[]; warnings: string[]; usage: { agents: number; apps: number } };

/** 发布前检查：problems 有内容就不能发布；warnings 只提醒（例如还没有成功的试调用）。文案是源文案（路由按语言翻译） */
export async function publishProblems(ctx: Context, stored: Resource<IntegrationConfig>): Promise<{ problems: string[]; warnings: string[] }> {
  // 托管（Kumi 的平台应用）按生效配置检查：不要求登记 OAuth 应用、不要求填 developer-token
  const r = hostedView(stored);
  const cfg = r.data;
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!cfg.actions?.length) problems.push(msg("至少要有一个动作"));
  const auth = cfg.auth?.type ?? "none";
  if (auth === "oauth2" && !cfg.auth.oauth?.clientId) problems.push(msg("还没有登记 OAuth 应用（Client ID）"));
  else if (needsCredential(cfg)) {
    if (cfg.credentialScope === "user") {
      const n = await repo(IntegrationCredentials).count({ where: { workspaceId: ctx.workspaceId, integrationId: r.id } });
      if (!n) problems.push(msg("还没有成员连接过自己的账号"));
      // 共享的额外请求头（属于集成本身）由所有者填：没填的话谁连了都调不通
      const shared = await secretHeaderValues(ctx, r, null);
      if ((cfg.secretHeaders ?? []).some((h) => headerScope(cfg, h) === "workspace" && h.required !== false && !shared[h.name])) problems.push(msg("还有必填的额外请求头没有填写"));
    } else {
      const env = await getCredential(ctx, r);
      if (!usable({ ...cfg, secretHeaders: [] }, env)) problems.push(
          auth !== "oauth2" ? msg("还没有填写工作空间凭据") : cfg.auth.oauth?.grantType === "client_credentials" ? msg("还没有填写 Client Secret，或令牌地址拒绝了它") : msg("工作空间还没有授权"),
        );
      if ((cfg.secretHeaders ?? []).some((h) => h.required !== false && !env?.headers?.[h.name.toLowerCase()])) problems.push(msg("还有必填的额外请求头没有填写"));
    }
  }
  // 试调用成功过没有：看审计（integration.call 的 status 是 2xx）
  const calls = await repo(Audit).find({ where: { workspaceId: ctx.workspaceId, target: r.id, action: In(["integration.call"]) }, select: { detail: true }, take: 200, order: { createdAt: "DESC" } });
  const ok = calls.some((c) => {
    try {
      const s = Number(JSON.parse(c.detail || "{}").status);
      return s >= 200 && s < 300;
    } catch {
      return false;
    }
  });
  if (!ok) warnings.push(msg("还没有成功的试调用，建议先在「试调用」里试一次"));
  return { problems, warnings };
}

/** 绑定情况：看得到的 Agent 里绑了它的个数、申请了调用它的应用个数（改回草稿前告诉用户影响） */
export async function integrationUsage(ctx: Context, r: Resource<IntegrationConfig>): Promise<{ agents: number; apps: number }> {
  const agents = (await resources(ctx, "agent")).filter((a) => ((a.data as AgentConfig).integrationIds ?? []).includes(r.id)).length;
  const { workspaceAppAssets } = await import("../engine/apps/installs");
  const scope = `integrations.call:${r.data.slug}`;
  const apps = (await workspaceAppAssets(ctx)).filter((a) => !a.data.unpublishedAt && (a.data.manifest?.permissions ?? []).includes(scope)).length;
  return { agents, apps };
}

export async function publishCheck(ctx: Context, r: Resource<IntegrationConfig>): Promise<PublishCheck> {
  return { ...(await publishProblems(ctx, r)), usage: await integrationUsage(ctx, r) };
}
