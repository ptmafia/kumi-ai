import type { Route } from "./routes";

/**
 * 只知道资产的类型和 id 时去哪打开（通知、空间内分享链接）：
 * 目录进目录；会话、Agent、应用去各自的页面；技能、工具、MCP、记忆去「连接与能力」对应的页签，系统集成去它的页签并打开这一个；
 * 本体（公共本体、场景）去本体页；页面、文件、消息、数据表进资产详情。模型连接只在设置里。
 */
export function assetRoute(kind: string | undefined, id: string): Route {
  switch (kind) {
    case "folder":
      return { name: "assets", folderId: id };
    case "conversation":
      return { name: "chat", sessionId: id };
    case "agent":
      return { name: "agent", agentId: id };
    case "app":
      return { name: "app", ref: `res:${id}` };
    case "skill":
      return { name: "connections", tab: "skills" };
    case "tool":
      // 工具并进技能（附录 A-10）：在技能页签里，跟在它所属的技能下面
      return { name: "connections", tab: "skills" };
    case "mcp":
      return { name: "connections", tab: "mcp" };
    case "integration":
      return { name: "connections", tab: "integrations", id };
    case "memory":
      // 团队记忆在「Kumi 助手 → 团队说明」下面（附录 A-7）
      return { name: "settings", tab: "assistant" };
    case "provider":
      return { name: "settings", tab: "models" };
    case "evalset":
      return { name: "evalSet", setId: id };
    case "review":
      return { name: "review", reviewId: id };
    case "automation":
      return { name: "automation", id };
    // Kumi 官方模块：去各自的编辑器
    case "form":
      return { name: "formEdit", id };
    case "landing_page":
      return { name: "landingPageEdit", id };
    case "plan":
      return { name: "planEdit", id };
    // 站内触达（计划 2026-11-22-ptengine-native Task 27）：编辑页 = 落地页编辑器的弹窗画布模式（Task 30 外面再套「创意 | 投放」）
    case "onsite_message":
      return { name: "onsiteEdit", id };
    // 设计规范：资产详情页（OtherAssetPage → DesignSpecView：四节 + 语气与禁用、编辑、解析、版本、用在哪）
    // 落地页组件：资产详情页（OtherAssetPage → LpComponentView：预览、代码、被哪些落地页用着、版本）
    // 域名（docs/superpowers/specs/2026-11-22-domains.md）：资产详情页（接入指引、检测结果、这个域名下的页面）
    case "ontology":
      // 公共本体与场景都是本体资产：场景页按 id 打开；公共本体的 id 也能打开（页面按 id 取详情，发现是公共本体时照常显示）
      return { name: "ontologyScene", id };
    default:
      return { name: "asset", assetId: id };
  }
}

/** 资产类型的叫法：与资产库同一张表 */
export { KIND_LABEL as ASSET_KIND_LABEL } from "@/features/assets/library";
