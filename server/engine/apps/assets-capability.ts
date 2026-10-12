// 应用按使用者的权限检索、读取工作空间资产（docs/APPS.md「读工作空间资产」）：kumi.assets.search / read / query / file。
//
// - 和 Agent 是同一组函数（server/engine/workspace-assets.ts、server/engine/references.ts 的 readReference）：同一个范围
//   （页面、文件、消息、数据表、应用、本体元信息、对话、目录；没有配置、密钥与记忆）、同一套权限、同样的返回形状。
// - 以「当前打开应用的用户」（InvokeContext.ctx，与读本体同一套身份）执行，去掉 trusted；分享给别人的应用里，访问者只看得到
//   访问者自己有权查看的资产。都只读，权限都是 assets.read（kumi-app.json 的 permissions 里声明，使用者授权）。
// - 没有登录的访问（公开地址直接打开、没有 Kumi 会话）走不到这里：/api/apps/:ref/invoke 只接受登录用户与绑定了用户的应用令牌。
import { z } from "zod";
import { fail, resource, type Context } from "../../store";
import { readAssetFile } from "../assets";
import { readReference } from "../references";
import { WORKSPACE_KINDS, queryTableOf, searchAssets, workspaceTable } from "../workspace-assets";
import type { ArtifactConfig, Resource } from "../../../shared/types";
import type { Capability } from "./capabilities";

const asUser = (ctx: Context): Context => ({ ...ctx, trusted: false, system: false });
const READ_MAX = 10 * 1024 * 1024;
const ID = z.string().min(1).max(100);
const kind = z.enum(WORKSPACE_KINDS);

const search: Capability<{ query?: string; kind?: (typeof WORKSPACE_KINDS)[number]; cursor?: string }> = {
  name: "assets.search",
  scope: () => "assets.read",
  schema: z.object({ query: z.string().max(200).optional(), kind: kind.optional(), cursor: z.string().max(200).optional() }).strict(),
  handler: async ({ ctx }, a) => searchAssets(asUser(ctx), { query: a.query ?? "", kind: a.kind, cursor: a.cursor }),
};

const read: Capability<{ id: string; offset?: number; sheet?: string }> = {
  name: "assets.read",
  scope: () => "assets.read",
  schema: z.object({ id: ID, offset: z.number().int().min(0).optional(), sheet: z.string().max(100).optional() }).strict(),
  async handler({ ctx }, a) {
    // 应用里没有沙箱：二进制文件只给元信息，原始内容用 kumi.assets.file
    const r = await readReference(asUser(ctx), "", a.id, a.offset, { access: "workspace", sheet: a.sheet });
    if (r.kind === "file" && r.content === undefined && r.rows === undefined && r.note) return { ...r, note: "这是二进制文件：要原始内容用 kumi.assets.file(id)（10 MB 以内）" };
    return r;
  },
};

const query: Capability<{ id: string } & import("../workspace-assets").TableQuery> = {
  name: "assets.query",
  scope: () => "assets.read",
  schema: z
    .object({
      id: ID,
      where: z.record(z.string(), z.unknown()).optional(),
      sort: z.string().max(100).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z.string().max(500).optional(),
      aggregate: z
        .object({
          groupBy: z.union([z.string().max(100), z.object({ column: z.string().max(100), bucket: z.string().max(10).optional() }).strict()]).optional(),
          metrics: z.array(z.object({ op: z.enum(["count", "sum", "avg", "min", "max"]), column: z.string().max(100).optional(), as: z.string().max(100).optional() }).strict()).max(10),
          sort: z.string().max(100).optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  async handler({ ctx }, { id, ...q }) {
    const { a, h } = await workspaceTable(asUser(ctx), id);
    return queryTableOf(a, h, q);
  },
};

/** 原始内容（原来的 assets.read）：HTML 页面的源码、应用的地址、文件的 base64（10 MB 以内） */
const file: Capability<{ id: string }> = {
  name: "assets.file",
  scope: () => "assets.read",
  schema: z.object({ id: ID }).strict(),
  async handler({ ctx }, a) {
    const r = (await resource(asUser(ctx), a.id, "artifact")) as Resource<ArtifactConfig>;
    const d = r.data;
    if (d.format === "html") return { id: r.id, name: r.name, format: "html", content: d.content };
    if (d.format === "app") return { id: r.id, name: r.name, format: "app", url: d.url };
    if ((d.size ?? 0) > READ_MAX) fail(413, "文件超过 10 MB，应用里不能直接读取");
    const f = await readAssetFile(asUser(ctx), r.id);
    return { id: r.id, name: r.name, format: "file", fileName: f.fileName, mimeType: f.mimeType, base64: f.bytes.toString("base64") };
  },
};

export const assetsCapabilities = [search, read, query, file] as Capability[];
