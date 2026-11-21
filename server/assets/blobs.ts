// 文件正文的持有人（产品稳定性审查 C1）：内容寻址存储里同样内容只存一份，知道 sha 不等于有权读它。
//   - storeAssetBytes 写入（或再次写入同样内容）时登记「这个人真的持有这份正文」；
//   - 登记 / 改写文件资产时，新出现的 sha 必须是写入者持有的（assertBlobWritable）；
//   - 读文件时，这一版的作者里要有持有人（blobHeldByAny）——库里万一有借壳记录也读不到。
// 回填见迁移 1758000064000-BlobHolders。
import { In } from "typeorm";
import { repo } from "../db/data-source.ts";
import { AssetVersions, Assets, BlobHolders } from "../db/entities.ts";
import { fail, type Context } from "../store";
import { getBlobText } from "../blobs/store.ts";

const SHA = /^[a-f0-9]{64}$/;
/** 持有人按用户记；没有用户的系统写入记为 system（与资产 createdBy 的约定一致） */
export const holderOf = (ctx: Pick<Context, "userId">): string => ctx.userId || "system";

export async function recordBlobHolder(ctx: Pick<Context, "workspaceId" | "userId">, sha: string): Promise<void> {
  if (!SHA.test(sha)) return;
  await repo(BlobHolders)
    .createQueryBuilder()
    .insert()
    .values({ workspaceId: ctx.workspaceId, sha, userId: holderOf(ctx), createdAt: Date.now() })
    .orIgnore()
    .execute();
}

export async function blobHeldByAny(workspaceId: string, sha: string, userIds: Iterable<string>): Promise<boolean> {
  const ids = [...new Set([...userIds].filter(Boolean))];
  if (!SHA.test(sha) || !ids.length) return false;
  return (await repo(BlobHolders).count({ where: { workspaceId, sha, userId: In(ids) } })) > 0;
}

/** 文件正文被回收（server/engine/retention.ts）后，持有记录一并删掉 */
export async function forgetBlob(workspaceId: string, sha: string): Promise<void> {
  await repo(BlobHolders).delete({ workspaceId, sha });
}

/** 资产历史版本里出现过的文件 sha */
export async function historyShas(workspaceId: string, assetId: string): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  // 快照在对象存储里（迁移 1758000080800）：只读里面出现过 sha 的那几份
  const rows = await repo(AssetVersions).find({ where: { assetId, workspaceId }, select: { id: true, workspaceId: true, snapshotSha: true, refs: true }, order: { version: "DESC" } });
  for (const r of rows) {
    if (!r.refs) continue;
    try {
      const d = JSON.parse(await getBlobText(r.workspaceId, r.snapshotSha))?.data;
      if (d?.format === "file" && typeof d.sha === "string" && !out.has(d.sha)) out.set(d.sha, d);
    } catch {
      // 坏快照跳过
    }
  }
  return out;
}

/**
 * 写入层把关：文件资产新出现的 sha（不是这个资产当前或历史版本里已有的）必须是写入者自己存过的正文。
 * 通用接口已经不接受客户端给的 sha（server/api.ts），这里兜住所有服务端路径。
 */
export async function assertBlobWritable(ctx: Context, data: any, assetId?: string, currentSha?: string): Promise<void> {
  const sha = data?.format === undefined || data?.format === "file" ? data?.sha : undefined;
  if (typeof sha !== "string" || !sha) return;
  if (sha === currentSha) return;
  if (assetId && (await historyShas(ctx.workspaceId, assetId)).has(sha)) return;
  if (await blobHeldByAny(ctx.workspaceId, sha, [holderOf(ctx)])) return;
  fail(400, "文件内容无效：只能保存你自己上传或 Agent 产出的文件", undefined, { code: "file_blob_not_held" });
}

/**
 * 读取层（纵深防御）：读资产 X 的某一版正文 sha 时，X 的作者（创建人、最后修改人、各版本的记录人）里要有人持有这份正文。
 * 不满足的只可能是绕过写入层留下的借壳记录——按「文件不存在」处理，不提示原因。
 */
export async function assertBlobReadable(workspaceId: string, assetId: string, sha: string): Promise<void> {
  const row = await repo(Assets).findOne({ where: { id: assetId, workspaceId }, select: { createdBy: true, updatedBy: true } });
  const authors = new Set<string>([row?.createdBy ?? "", row?.updatedBy ?? ""]);
  for (const v of await repo(AssetVersions).find({ where: { assetId, workspaceId }, select: { createdBy: true } })) authors.add(v.createdBy);
  if (!(await blobHeldByAny(workspaceId, sha, authors))) fail(404, "资产文件不存在");
}

/**
 * 通用资源接口（POST / PUT /api/resources）收到的文件资产数据：不能新建；修改时 sha 只能是这个资产当前或历史版本里的
 * （省略 = 保持当前），大小 / 类型 / zip 清单按那一版服务端记下的为准，客户端给的不算数。文件名、描述、来源照常可改。
 */
export async function clientFileData(ctx: Context, old: { id: string; kind: string; data?: any } | null, input: any): Promise<any> {
  if (!old) fail(400, "文件资产只能由 Agent 或应用保存产生，不能直接登记", undefined, { code: "file_asset_server_only" });
  const current = old!.kind === "artifact" && old!.data?.format === "file" ? old!.data : null;
  const sha = typeof input?.sha === "string" && input.sha ? input.sha : current?.sha;
  const meta = current && sha === current.sha ? current : sha ? (await historyShas(ctx.workspaceId, old!.id)).get(sha) : undefined;
  if (!meta) fail(400, "文件内容只能换成这个资产已有的版本", undefined, { code: "file_sha_not_in_history" });
  const { entries: _drop, ...rest } = input ?? {};
  // 图片附加属性（宽高、替代文字、来源）：没交就沿用当前的（通用接口改名字、描述时不丢）
  const image = rest.image === undefined ? current?.image : rest.image;
  return { ...rest, sha, size: meta.size, mimeType: meta.mimeType, ...(Array.isArray(meta.entries) ? { entries: meta.entries } : {}), ...(image ? { image } : {}) };
}
