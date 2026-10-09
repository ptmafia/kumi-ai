// 操作审计的动作标签（前端审计页与服务端 CSV 导出共用）。动作代码与 server/ 里每一处 audit(ctx, "…") 一一对应；
// 新增 audit 调用时在这里补一条，查不到的代码原样显示。标签是源文案（简体中文），由调用方按语言翻译。
import { msg } from "./i18n/index.ts";

export const AUDIT_ACTIONS: Record<string, string> = {
  "resource.create": msg("audit::创建资产"),
  "resource.update": msg("audit::更新资产"),
  "resource.delete": msg("audit::删除资产"),
  "resource.rollback": msg("audit::回滚资产"),
  "member.add": msg("audit::添加成员"),
  "member.invite": msg("audit::邀请成员"),
  "member.invite.reissue": msg("audit::重新生成邀请链接"),
  "member.invite.revoke": msg("audit::撤销邀请"),
  "member.join": msg("audit::成员加入"),
  "member.remove": msg("audit::移除成员"),
  "member.role": msg("audit::修改成员角色"),
  "member.owner.transfer": msg("audit::转让所有者身份"),
  "settings.update": msg("audit::修改执行服务设置"),
  "settings.sharing": msg("audit::修改分享设置"),
  "settings.publish": msg("audit::修改应用发布设置"),
  "settings.defaultModel": msg("audit::修改默认模型"),
  "agent.publish": msg("audit::发布 Agent"),
  "agent.unpublish": msg("audit::把 Agent 改回草稿"),
  "agent.draft": msg("audit::起草 Agent"),
  "apikey.create": msg("audit::创建 API Key"),
  "apikey.revoke": msg("audit::吊销 API Key"),
  "mcp.authorize.start": msg("audit::发起 MCP 授权"),
  "mcp.authorize.complete": msg("audit::完成 MCP 授权"),
  "integration.call": msg("audit::调用系统集成"),
  "integration.credentials.set": msg("audit::设置系统集成凭据"),
  "integration.credentials.headers": msg("audit::设置系统集成的额外请求头"),
  "integration.oauth_app": msg("audit::登记系统集成的 OAuth 应用"),
  "integration.publish": msg("audit::发布系统集成"),
  "integration.unpublish": msg("audit::把系统集成改回草稿"),
  "integration.credentials.clear": msg("audit::清除系统集成凭据"),
  "integration.authorize.start": msg("audit::发起系统集成授权"),
  "integration.authorize.complete": msg("audit::完成系统集成授权"),
  "asset.folder.create": msg("audit::新建目录"),
  "asset.message.save": msg("audit::把消息存到资产库"),
  "asset.share": msg("audit::修改资产的分享设置"),
  "asset.link.create": msg("audit::创建分享链接"),
  "asset.link.revoke": msg("audit::撤销分享链接"),
  "asset.transfer": msg("audit::转移所有权"),
  "asset.restore": msg("audit::从回收站恢复"),
  "asset.update": msg("audit::修改资产"),
  "asset.trash": msg("audit::移到回收站"),
  "asset.trash.empty": msg("audit::清空回收站"),
  "asset.purge": msg("audit::彻底删除"),
  "asset.publish": msg("audit::发布应用"),
  "asset.unpublish": msg("audit::下线应用"),
  "app.install": msg("audit::安装应用"),
  "app.uninstall": msg("audit::卸载应用"),
  "app.build.start": msg("audit::开始做应用"),
  "app.rollback": msg("audit::回滚应用版本"),
  "app.address": msg("audit::修改应用地址"),
  "app.publish": msg("audit::发布别人应用的新版本"),
  "eval.settings": msg("audit::设置评判模型"),
  "eval.policy": msg("audit::修改自动评估"),
  "eval.set.create": msg("audit::新建评估集"),
  "eval.set.update": msg("audit::修改评估集"),
  "eval.run.start": msg("audit::开始评估"),
  "eval.run.cancel": msg("audit::取消评估"),
  "eval.run.delete": msg("audit::删除评估任务"),
  "eval.report.save": msg("audit::存为评估报告"),
  "app.template.create": msg("audit::存为团队模板"),
  "app.invoke": msg("audit::调用应用能力"),
  "store.list": msg("audit::上架到应用商店"),
  "store.update": msg("audit::更新商店中的应用"),
  "store.delist": msg("audit::从应用商店下架"),
  "store.relist": msg("audit::重新上架到应用商店"),
  "skill.adhoc": msg("audit::临时使用技能"),
  "run.guard": msg("audit::平台干预了运行（重复调用 / 收尾）"),
  "agent.mention": msg("audit::请其他 Agent 回答"),
  "session.approvalMode": msg("audit::修改会话的确认方式"),
  "action.edit": msg("audit::修改后执行"),
  "question.answer": msg("audit::回答 Agent 的提问"),
  "review.create": msg("audit::发起评审"),
  "review.close": msg("audit::结束评审"),
  "app.tool_call": msg("audit::应用工具查数（预览）"),
  "ui.tool_call": msg("audit::界面调用工具"),
  "ui.message": msg("audit::界面发消息到会话"),
  "ui.model_context": msg("audit::界面更新给 Agent 的状态"),
  "mcp.ui_enable": msg("audit::切换 MCP 界面开关"),
};

/** 带细节的说法：公开 / 工作空间链接、开关打开 / 关闭分别说清楚 */
export function auditActionSource(action: string, detail: Record<string, unknown> | null | undefined): string | null {
  const d = detail ?? {};
  if (action === "asset.link.create") return d.audience === "public" ? msg("audit::创建公开链接") : msg("audit::创建工作空间链接");
  if (action === "settings.sharing" && typeof d.publicLinks === "boolean") return d.publicLinks ? msg("audit::开启公开链接") : msg("audit::关闭公开链接");
  if (action === "settings.publish" && typeof d.enabled === "boolean") return d.enabled ? msg("audit::开启应用发布") : msg("audit::关闭应用发布");
  if (action === "mcp.ui_enable" && typeof d.enabled === "boolean") return d.enabled ? msg("audit::开启 MCP 界面") : msg("audit::关闭 MCP 界面");
  return AUDIT_ACTIONS[action] ?? null;
}

/** 审计列表与导出的筛选条件（GET /audit 与 GET /audit/export.csv 共用） */
export type AuditFilter = { from?: number; to?: number; actor?: string; action?: string };
