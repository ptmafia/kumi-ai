// publish_app 的确认卡预览：这次是新建应用还是更新哪个已有应用、发布后的显示名与地址标识、版本。
// 判定与真正发布同一个函数（planAppPublish）；判定为不能发布（地址标识被别人的应用占用、没有编辑权限……）时
// 抛 CallRefused：审批钩子不发确认卡，直接把原因告诉模型（server/engine/approval.ts）。
import { repo } from "../../db/data-source.ts";
import { Users } from "../../db/entities.ts";
import { ApiError, type Context } from "../../store";
import { CallRefused } from "../approval";
import { planAppPublish, type PublishPlan } from "../cloudflare-publish";
import { workspaceAppAssets } from "./installs";
import type { AppPublishPreviewData, PreviewView } from "../../../shared/cards/types.ts";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** manifestName：没传 title 的新应用用项目 kumi-app.json 里的 name 当显示名（与发布时一致），读不到时不给 */
export async function publishAppPreview(ctx: Context, raw: unknown, manifestName?: () => Promise<string | undefined>): Promise<PreviewView | undefined> {
  const a = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const name = str(a.name);
  const appId = str(a.appId);
  const title = str(a.title);
  // 参数不全：执行时会报清楚的错，这里不给预览
  if (!name && !appId) return undefined;
  const mName = !title && !appId ? await manifestName?.().catch(() => undefined) : undefined;
  let plan: PublishPlan;
  try {
    plan = await planAppPublish(ctx, name, { ...(appId ? { appId } : {}), ...(title ? { title } : {}), ...(mName ? { manifestName: mName } : {}) });
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw new CallRefused(e.message);
    throw e;
  }
  const existing = plan.existing;
  let owner: string | undefined;
  if (existing && existing.data.ownerId !== ctx.userId) {
    const u = await repo(Users).findOne({ where: { id: existing.data.ownerId }, select: { id: true, name: true, email: true } });
    owner = u?.name || u?.email || undefined;
  }
  const lower = plan.title.toLowerCase();
  const twin = (await workspaceAppAssets(ctx)).find((x) => x.visible && x.id !== existing?.id && x.name.trim().toLowerCase() === lower);
  const data: AppPublishPreviewData = {
    mode: plan.mode,
    title: plan.title,
    address: plan.address,
    version: (existing?.data.version ?? 0) + 1,
    ...(existing ? { current: { id: existing.id, name: existing.name, version: existing.data.version } } : {}),
    ...(owner ? { owner } : {}),
    ...(twin ? { sameName: twin.name } : {}),
    visibility: existing?.data.visibility ?? "private",
  };
  return { component: "app_publish", data, impact: [], editable: [], schema: {}, fields: {}, warnings: [] };
}
