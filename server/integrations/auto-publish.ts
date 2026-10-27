/**
 * 接好就发布（真实复测 r12：先接后答进来的集成，填好令牌后页面还标着「草稿 · 发布」，要再点一次发布——卡点变成两次）。
 * 什么时候自动发布：
 *   - 集成还是草稿；
 *   - 是按标准建的只读集成（standardReadOnlyPlatform：全是读动作、这个平台的标准读动作都在且写法对；没有写动作）；
 *   - 是 Kumi 在对话里接入的：有一个还在接它的会话（会话标记 kind = integration、target.id 是它；先接后答、「连接 X」或接入数据搭建）——
 *     要么用户在集成确认卡上确认过建它，要么它是代码内置的只读模板（免确认卡，shared/connect-first.ts isStandardTemplateSave）；人自己在集成页建的草稿不碰；
 *   - 填凭据的人能改这个集成（编辑者以上）；
 *   - 连上了，而且用不带参数的读动作试调用一次通过（不通过就不发布，把平台的原因写成人话返回）；没有这样的动作（GA4）时连上就算，
 *     但地址必须就是内置模板的地址（代码复核 Minor：没试调用，至少不发布换过地址的）；
 *   - 发布检查没有问题（与「发布」按钮同一套）。
 * 发布后照常记审计 integration.publish（auto: true）。
 */
import { repo } from "../db/data-source.ts";
import { Sessions } from "../db/entities.ts";
import { audit, resource, updateResource, type Context } from "../store";
import { parseSessionBuild } from "../../shared/assistant.ts";
import { standardReadOnlyPlatform } from "../../shared/connect-first.ts";
import { translate, type Locale } from "../../shared/i18n/index.ts";
import type { IntegrationConfig, Resource } from "../../shared/types.ts";

export type AutoPublishResult = { published: true } | { note: string } | null;

/** 还在对话里接这个集成的会话（有就说明是 Kumi 在对话里建的、用户在确认卡上确认过） */
async function connectingSession(workspaceId: string, integrationId: string): Promise<boolean> {
  const rows = (await repo(Sessions)
    .createQueryBuilder("s")
    .select(["s.id", "s.build"])
    .where("s.workspaceId = :ws", { ws: workspaceId })
    .andWhere("s.build LIKE :id", { id: `%${integrationId}%` })
    .getMany()) as unknown as { id: string; build: string | null }[];
  return rows.some((r) => {
    const b = parseSessionBuild(r.build);
    return !!b?.active && b.kind === "integration" && b.target?.id === integrationId;
  });
}

export async function autoPublishConnected(ctx: Context, integrationId: string, locale: Locale): Promise<AutoPublishResult> {
  if (ctx.role !== "owner" && ctx.role !== "editor") return null;
  const r = (await resource(ctx, integrationId, "integration")) as Resource<IntegrationConfig>;
  if (r.data?.status !== "draft" || (r.permission !== "edit" && r.permission !== "manage")) return null;
  const platform = standardReadOnlyPlatform(r.data.actions ?? []);
  if (!platform || !(await connectingSession(ctx.workspaceId, r.id))) return null;
  const { connectionOf } = await import("./credentials.ts");
  if (!(await connectionOf(ctx, r)).connected) return null;
  // 试调用一次（不带参数的读动作，例如 Meta 的广告账户列表）：通过了才发布。
  // 没有这样的动作（GA4 的报表要媒体资源编号，C 成熟连接）：连上（授权换到了令牌）就发布——编号在卡片上填、填的时候用试调用验证
  const { probeAction } = await import("./copy.ts");
  const action = probeAction(r.data);
  if (!action) {
    const { standardIntegration } = await import("../../shared/connect-first.ts");
    if (r.data.baseUrl !== standardIntegration(platform)?.baseUrl) return null;
  }
  const { callIntegration } = await import("./engine.ts");
  const { accountCheckError } = await import("../../shared/ontology/platform-errors.ts");
  const hosted = { hosted: !!(await import("./hosted.ts")).hostedPlatformOf(r.data) };
  if (action) {
    try {
      const out = await callIntegration(ctx, r, action.name, {});
      await audit(ctx, "integration.call", r.id, { action: action.name, status: out.status });
      if (!out.ok) {
        const v = accountCheckError(platform, out.status, out.data, hosted);
        return { note: translate(locale, v.key, v.params) };
      }
    } catch (e) {
      const status = (e as { status?: number }).status ?? 0;
      const v = accountCheckError(platform, status, (e as { details?: unknown }).details, hosted);
      return { note: translate(locale, v.key, v.params) };
    }
  }
  const { publishProblems } = await import("./publish.ts");
  const chk = await publishProblems(ctx, r);
  if (chk.problems.length) return { note: chk.problems.map((p) => translate(locale, p)).join("；") };
  await updateResource(ctx, r.id, r.name, { ...r.data, status: "ready" });
  await audit(ctx, "integration.publish", r.id, { auto: true, platform });
  return { published: true };
}
