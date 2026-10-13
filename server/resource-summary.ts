// 配置资源的摘要（规模化审查 S-81）：bootstrap 与 GET /resources（列表）只带列表、选择、运行状态标签要用的字段；
// 编辑页、抽屉按需 GET /resources/:id 取全文。去掉的是体积大头：
//   - Agent：系统提示词 prompt、图片头像的 256px 全图（留 64px 的 thumb，spec 2026-10-09-agent-create §5.2）；
//   - 技能：SKILL.md 正文 body 与内容哈希 digest（文件清单、frontmatter 留着：数量、是否含脚本、是否内置）；
//   - 系统集成：每个动作只留 name / title / method / path / effect / approval（参数定义 input、说明、query 去掉）；
//     按约定建好的标准写动作（要看参数定义才判断得了）先算好放进 standardWrites（本体「能读，不能改」用，P1 走查）；
//   - 本体：去掉草稿、已发布定义与设置。
// 摘要带 data._summary = true：前端据此按需取全文；拿摘要去 PUT 一律 409（server/api.ts），不会把提示词、动作参数静默抹掉。
import type { Resource } from "../shared/types";
import { skillTitleFromBody } from "../shared/skill-title.ts";
import { summarizeAvatar } from "../shared/agent-avatar.ts";
import { STANDARD_WRITE_ACTIONS, hasStandardWriteAction } from "../shared/ontology/standard-actions.ts";

export function summarizeResource<T extends Pick<Resource, "kind" | "data">>(r: T): T {
  const d = r.data as Record<string, any> | null | undefined;
  if (!d || typeof d !== "object") return r;
  if (r.kind === "agent") {
    const { prompt: _p, avatar, ...rest } = d;
    return { ...r, data: { ...rest, ...(avatar ? { avatar: summarizeAvatar(avatar) } : {}), _summary: true } };
  }
  if (r.kind === "skill") {
    const { body, digest: _d, ...rest } = d;
    // 正文不进 bootstrap；显示名（SKILL.md 的一级标题）留下，界面不露技能标识（一致性审查附录 A-9）
    const title = skillTitleFromBody(body);
    return { ...r, data: { ...rest, ...(title ? { title } : {}), _summary: true } };
  }
  if (r.kind === "integration") {
    const actions = Array.isArray(d.actions)
      ? d.actions.map((a: Record<string, any>) => ({
          name: a.name,
          title: a.title,
          method: a.method,
          path: a.path,
          effect: a.effect,
          ...(a.approval !== undefined ? { approval: a.approval } : {}),
        }))
      : d.actions;
    const standardWrites = Array.isArray(d.actions) ? STANDARD_WRITE_ACTIONS.filter((w) => hasStandardWriteAction(w, d.actions)).map((w) => `${w.platform}.${w.name}`) : [];
    return { ...r, data: { ...d, actions, standardWrites, _summary: true } };
  }
  if (r.kind === "ontology") {
    // 本体：定义可能很大，列表只要层、标识、版本与是否有未发布的改动（Agent 编辑页选本体用）；全文走 GET /api/ontology/:id
    const { draft: _d, published: _p, settings: _s, ...rest } = d;
    return { ...r, data: { ...rest, _summary: true } };
  }
  return r;
}
