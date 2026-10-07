// 操作审计的动作标签（前端审计页与服务端 CSV 导出共用）。动作代码与 server/ 里每一处 audit(ctx, "…") 一一对应；
// 新增 audit 调用时在这里补一条，查不到的代码原样显示。标签是源文案（简体中文），由调用方按语言翻译。
import { msg } from "./i18n/index.ts";

export const AUDIT_ACTIONS: Record<string, string> = {
  "resource.create": msg("创建资源"),
  "resource.update": msg("更新资源"),
  "resource.delete": msg("删除资源"),
  "resource.rollback": msg("回滚资源"),
  "member.add": msg("audit::添加成员"),
  "member.invite": msg("邀请成员"),
  "member.invite.reissue": msg("重新生成邀请链接"),
  "member.invite.revoke": msg("撤销邀请"),
  "member.join": msg("成员加入"),
  "member.remove": msg("移除成员"),
  "settings.update": msg("修改脚本执行设置"),
  "settings.sharing": msg("修改分享设置"),
  "settings.publish": msg("修改应用发布设置"),
  "apikey.create": msg("创建 API Key"),
  "apikey.revoke": msg("吊销 API Key"),
  "mcp.authorize.start": msg("发起 MCP 授权"),
  "mcp.authorize.complete": msg("完成 MCP 授权"),
  "integration.call": msg("试调用系统集成"),
  "integration.credentials.set": msg("设置系统集成凭据"),
  "integration.credentials.clear": msg("清除系统集成凭据"),
  "integration.authorize.start": msg("发起系统集成授权"),
  "integration.authorize.complete": msg("完成系统集成授权"),
  "asset.folder.create": msg("新建目录"),
  "asset.message.save": msg("把消息存到资产库"),
  "asset.share": msg("修改资产的分享设置"),
  "asset.link.create": msg("创建分享链接"),
  "asset.link.revoke": msg("撤销分享链接"),
  "asset.transfer": msg("转移所有权"),
  "asset.restore": msg("从回收站恢复"),
  "asset.update": msg("修改资产"),
  "asset.trash": msg("移到回收站"),
  "asset.trash.empty": msg("清空回收站"),
  "asset.purge": msg("彻底删除"),
  "asset.publish": msg("发布应用"),
  "asset.unpublish": msg("下线应用"),
  "app.install": msg("安装应用"),
  "app.uninstall": msg("卸载应用"),
  "app.build.start": msg("开始做应用"),
  "app.rollback": msg("回滚应用版本"),
  "app.publish": msg("发布别人应用的新版本"),
  "eval.settings": msg("设置评判模型"),
  "eval.policy": msg("修改自动评估"),
  "eval.set.create": msg("新建评估集"),
  "eval.set.update": msg("修改评估集"),
  "eval.run.start": msg("发起评估"),
  "eval.run.cancel": msg("取消评估"),
  "eval.run.delete": msg("删除评估任务"),
  "eval.report.save": msg("存为评估报告"),
  "app.template.create": msg("存为团队模板"),
  "app.invoke": msg("调用应用能力"),
  "store.list": msg("上架到应用商店"),
  "store.update": msg("更新商店中的应用"),
  "store.delist": msg("从应用商店下架"),
  "store.relist": msg("重新上架到应用商店"),
};

/** 带细节的说法：公开 / 空间内链接、开关打开 / 关闭分别说清楚 */
export function auditActionSource(action: string, detail: Record<string, unknown> | null | undefined): string | null {
  const d = detail ?? {};
  if (action === "asset.link.create") return d.audience === "public" ? msg("创建公开链接") : msg("创建空间内链接");
  if (action === "settings.sharing" && typeof d.publicLinks === "boolean") return d.publicLinks ? msg("开启公开链接") : msg("关闭公开链接");
  if (action === "settings.publish" && typeof d.enabled === "boolean") return d.enabled ? msg("开启应用发布") : msg("关闭应用发布");
  return AUDIT_ACTIONS[action] ?? null;
}

/** 审计列表与导出的筛选条件（GET /audit 与 GET /audit/export.csv 共用） */
export type AuditFilter = { from?: number; to?: number; actor?: string; action?: string };
