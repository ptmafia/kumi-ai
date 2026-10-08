// 移动对话框（以及以后选目录的地方）用的目录选项：当前用户能编辑的全部目录，每个带路径（根 → 上级）。
// 同名目录（各部门下都有的「草稿」「定稿」）靠路径分清；看不到的上级不写名字，只写「…」（和面包屑一致）。
// 数据很小（id、名称、路径），一次给全，前端用共用匹配函数按名称、路径、拼音搜；超过上限时按关键词在服务端先筛。
import type { Context } from "../store";
import { atLeast, permissionsOf } from "./acl";
import { findVisible } from "./query";
import { matchScore } from "../../shared/match.ts";

export const FOLDER_OPTIONS_CAP = 2000;
export type FolderOption = { id: string; name: string; parentId: string | null; path: string[] };

export async function folderOptions(ctx: Context, q = ""): Promise<{ items: FolderOption[]; total: number; truncated: boolean }> {
  const rows = await findVisible(ctx, { kinds: ["folder"] });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const perms = await permissionsOf(ctx, rows);
  const pathOf = (parentId: string | null): string[] => {
    const out: string[] = [];
    let cur = parentId;
    for (let depth = 0; cur && depth < 64; depth++) {
      const f = byId.get(cur);
      if (!f) {
        out.unshift("…");
        break;
      }
      out.unshift(f.name);
      cur = f.parentId;
    }
    return out;
  };
  let items = rows.filter((r) => atLeast(perms.get(r.id) ?? "none", "edit")).map((r) => ({ id: r.id, name: r.name, parentId: r.parentId, path: pathOf(r.parentId) }));
  if (q.trim()) items = items.filter((f) => matchScore(q, { name: f.name, keywords: [f.path.join(" ")] }) > 0);
  return { items: items.slice(0, FOLDER_OPTIONS_CAP), total: items.length, truncated: items.length > FOLDER_OPTIONS_CAP };
}
