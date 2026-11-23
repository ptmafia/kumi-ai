/** 站内通知（docs/superpowers/specs/2026-10-07-asset-governance-design.md §9.5）：类型、文案与去处，全部是纯函数。 */
import { plainHumanText } from "../../shared/human-text.ts";
import { t } from "@/lib/i18n";
import { createLabeler, localApprovalLabel, type Labeler } from "@/features/conversation/labels";

let labeler: Labeler | null = null;
const toolLabeler = () => (labeler ??= createLabeler([]));
import { assetRoute } from "./assetRoute";
import type { Route } from "./routes";
import { ROLE_LABEL, type Role } from "./permissions";
import { formatBillingDate, upgradeRequestText, usageSourceName } from "@/features/billing/billingCopy";
import { noteText } from "@/features/automations/model";

export type NotificationItem = {
  id: string;
  kind: "share" | "transfer" | "handover" | "role" | "setup_request" | "approval_pending" | "question_pending" | "review_requested" | "review_responded" | "review_closed" | "ontology_auto_apply" | "ontology_rule" | "ontology_rule_paused" | "automation" | "automation_paused" | "automation_takeover" | "run_as_changed" | "billing" | "integration_copied" | "provider_copied" | "ontology_sync" | "shopify_privacy" | "ptengine_reconnect" | "domain_active" | "domain_cert_ready" | "domain_attention" | "domain_expired" | "domain_ptengine_reg";
  actorName: string;
  assetId: string | null;
  assetAvailable: boolean;
  /** 点不开的原因：资产删了 / 你现在看不到了（撤销了分享、换了角色） */
  unavailable?: "deleted" | "no_access";
  data: { name?: string; /** approval_pending：工具名（N9a-2，认得的工具按界面语言写名字） */ tool?: string; assetKind?: string; permission?: string; count?: number; viaLink?: boolean; role?: string; previous?: string; transfer?: boolean; topic?: string; settings?: string; workspace?: boolean; reason?: string; file?: string; rows?: number; v?: number; title?: string; ruleId?: string; outcome?: string; /** ontology_rule（P1 N5）：命中的对象（最多 20 个）与类型标题；ontology_rule_paused：暂停原因的句子 */ items?: { oid: string; title: string; /** 对象就是 Kumi 的一个资产时（A/B 测试）：直接打开它，intent 是打开后要做的事（Task 23） */ asset?: { kind: string; id: string; intent?: string } }[]; typeTitle?: string; sessionId?: string; note?: { message: string; params?: Record<string, string | number> }; /** ontology_rule（P1 N6）：这次除了通知还做了什么（只有创建者的那条有） */ response?: { prepared?: number; done?: number; review?: number; analysis?: boolean; action?: string; expired?: boolean }; /** billing 通知的事件（server/assets/notifications.ts 的 BillingNotificationEvent） */ event?: string; /** billing 的 invoice_overdue（B5）：付款通知书 14 天未到账、已回到原来的套餐 */ /** billing 的 trial_ending（B10）：试用还剩几天 */ days?: number; /** billing 发给平台管理员的（B10：models_paused、reconcile_mismatch）：哪个工作空间 */ admin?: boolean; wsName?: string; workspaceId?: string; /** automation（按时间的自动化）：这次的结果 done / failed / skipped、摘要、存到资产库的报告 */ status?: string; summary?: string; reportId?: string; /** integration_copied：带走了工作空间凭据；provider_copied：带走了 API Key */ credentials?: boolean; /** automation_takeover：工作空间所有者删除了（不是接管） */ deleted?: boolean; /** run_as_changed：怎么换的（edit 改了要做的事 / run 确认后立刻运行 / takeover 接管） */ via?: string; /** billing 的 credits_forecast（B 定价透明）：预计用完时间、周期结束、用得最多的来源；to = "usage" 是发给编辑者的（点开去「用量」） */ runOutAt?: number; periodEnd?: number; source?: string; to?: string; /** ontology_sync：回填完后已在原对话（sessionId）里接着回答 */ continued?: boolean; /** shopify_privacy：哪家店、哪个客户（只有编号） */ shop?: string; customer?: string; /** domain_ptengine_reg：要登记的主域 */ domain?: string };
  createdAt: number;
  read: boolean;
};
export type NotificationPage = { items: NotificationItem[]; nextCursor: string | null };

const PERMISSION_LABEL: Record<string, string> = { view: t("可查看"), edit: t("可编辑"), manage: t("可管理") };

/**
 * 一条通知的正文。操作者名字缺失时（账号已删除、旧数据）用不带操作者的句子——
 * 日文里只有真实名字才加「さん」，不能出现「誰かさん」（日文评审第 6 条）。
 */
export function notificationText(n: Pick<NotificationItem, "kind" | "actorName" | "data">): string {
  const actor = (n.actorName ?? "").trim();
  // 名字、摘要里可能是模型写的（提问卡标题、自动化回答的摘要）：只取纯文字（shared/human-text.ts，稳定性反馈「通知」）
  const name = plainHumanText(n.data.name ?? "").replace(/\s+/g, " ") || t("未命名");
  const count = Number(n.data.count) || 0;
  switch (n.kind) {
    case "share": {
      // K-39：分享到了整个工作空间（应用等）
      if (n.data.workspace) return actor ? t("{actor} 把「{name}」分享到了工作空间", { actor, name }) : t("「{name}」已分享到工作空间", { name });
      const permission = PERMISSION_LABEL[n.data.permission ?? ""];
      if (!actor) return permission ? t("「{name}」已分享给你（{permission}）", { name, permission }) : t("「{name}」已分享给你", { name });
      return permission ? t("{actor} 与你分享了「{name}」（{permission}）", { actor, name, permission }) : t("{actor} 与你分享了「{name}」", { actor, name });
    }
    case "transfer":
      if (!actor) return count > 1 ? t("「{name}」连同其中 {n} 项内容已转给你", { name, n: count - 1 }) : t("「{name}」的所有权已转给你", { name });
      return count > 1
        ? t("{actor} 把「{name}」连同其中 {n} 项内容转给了你", { actor, name, n: count - 1 })
        : t("{actor} 把「{name}」的所有权转给了你", { actor, name });
    case "handover":
      if (!actor) return count === 1 ? t("{name} 名下的 1 个资产已交接给你", { name }) : t("{name} 名下的 {n} 个资产已交接给你", { name, n: count });
      return count === 1 ? t("{actor} 把 {name} 名下的 1 个资产交接给了你", { actor, name }) : t("{actor} 把 {name} 名下的 {n} 个资产交接给了你", { actor, name, n: count });
    case "role": {
      if (n.data.transfer) return actor ? t("{actor} 把工作空间所有者身份转让给了你", { actor }) : t("工作空间所有者身份已转让给你");
      const role = ROLE_LABEL[n.data.role as Role] ?? n.data.role ?? "";
      return actor ? t("{actor} 把你的角色改为「{role}」", { actor, role }) : t("你的角色已改为「{role}」", { role });
    }
    case "approval_pending":
      // 有操作等你确认了一段时间（K-31）：点开回到那个会话
      // 服务端存的标签是运行时写的中文：带了工具名、又是认得的工具时按界面语言写（N9a-2）
    {
      const label = n.data.tool ? localApprovalLabel({ source: null, label: name }, n.data.tool, {}, toolLabeler()).label : name;
      // 处理过了写结果（走查 12 G7），不再写「在等你确认」
      if (n.data.outcome === "approved") return t("已同意：{name}", { name: label });
      if (n.data.outcome === "rejected") return t("已拒绝：{name}", { name: label });
      if (n.data.outcome === "expired") return t("超时没有确认，已自动拒绝：{name}", { name: label });
      if (n.data.outcome === "cancelled") return t("运行已停止，没有执行：{name}", { name: label });
      return t("有一个操作在等你确认：{name}", { name: label });
    }
    case "question_pending":
      // Agent 用表单问你、等了一段时间（交互卡片 ask_user）：点开回到那个会话；处理过了写结果（走查 12 G7）
      if (n.data.outcome === "answered") return t("已回答：{name}", { name });
      if (n.data.outcome === "skipped") return t("已跳过：{name}", { name });
      if (n.data.outcome === "expired") return t("没有回答，已过期：{name}", { name });
      return t("有一个问题在等你回答：{name}", { name });
    case "review_requested":
      // 评审单（交互卡片 §6.3）：请你评审
      return actor ? t("{actor} 请你评审「{name}」", { actor, name }) : t("有人请你评审「{name}」", { name });
    case "review_responded":
      // 同一评审单 10 分钟内的提交合并成一条
      if (count > 1) return actor ? t("{actor} 等 {n} 人评审了「{name}」", { actor, name, n: count }) : t("{n} 人评审了「{name}」", { name, n: count });
      return actor ? t("{actor} 评审了「{name}」", { actor, name }) : t("有人评审了「{name}」", { name });
    case "review_closed":
      if (n.data.reason === "cancelled") return actor ? t("{actor} 撤销了评审「{name}」", { actor, name }) : t("评审「{name}」已撤销", { name });
      // 本体动作的主管评审（P1 N4）：通过后执行的结果
      if (n.data.outcome === "done") return t("评审「{name}」已通过，已执行", { name });
      if (n.data.outcome === "unknown") return t("评审「{name}」已通过，执行结果不明：请到平台核对", { name });
      if (n.data.outcome === "failed") return t("评审「{name}」已通过，但执行失败", { name });
      if (n.data.outcome === "skipped") return t("评审「{name}」已通过，但情况变了，没有执行", { name });
      if (n.data.outcome === "rejected" && n.data.reason !== "expired") return t("评审「{name}」没有通过，没有执行", { name });
      if (n.data.reason === "expired") return t("评审「{name}」已到截止时间", { name });
      return t("评审「{name}」已结束", { name });
    case "ontology_auto_apply":
      // 本体自动应用了只新增的变更（计划 M2-7）：点开去本体概览，能看到改了什么、能撤销
      return count === 1 ? t("「{name}」自动应用了 1 条只新增的变更（v{v}），可以在概览里撤销", { name, v: n.data.v ?? "" }) : t("「{name}」自动应用了 {n} 条只新增的变更（v{v}），可以在概览里撤销", { name, n: count, v: n.data.v ?? "" });
    case "ontology_rule": {
      // 自动规则的提醒（本体 P1 N5）：「ROAS 连续走低 · 2 个广告活动：春季拉新 A、品牌词 B」；最多列 3 个名字，其余写「等」
      const title = n.data.title || name;
      const items = (n.data.items ?? []).map((x) => x.title).filter(Boolean);
      const did = ruleResponseText(n.data.response);
      if (!items.length) return [t("自动规则「{title}」有新的提醒", { title }), ...did].join(" · ");
      const shown = items.slice(0, 3).join(t("、"));
      const names = count > 3 ? t("{names} 等", { names: shown }) : shown;
      const head = n.data.typeTitle ? t("{title} · {n} 个{type}：{names}", { title, n: count || items.length, type: n.data.typeTitle, names }) : t("{title}：{names}", { title, names });
      return [head, ...did].join(" · ");
    }
    case "ontology_rule_paused": {
      // 自动规则暂停了（P1 N5）：note 是原因的句子；到期提醒 reason = "expiring"（N6）
      const title = n.data.title || name;
      if (n.data.reason === "expiring") return t("自动规则「{title}」7 天后到期，续期后接着运行", { title });
      if (n.data.reason === "expired") return t("自动规则「{title}」已到期，续期后接着运行", { title });
      const reason = n.data.note ? t(n.data.note.message, n.data.note.params) : "";
      return reason ? t("自动规则「{title}」已暂停：{reason}", { title, reason }) : t("自动规则「{title}」已暂停", { title });
    }
    case "automation": {
      // 按时间的自动化跑完了（server/automations/service.ts）：完成写摘要；没跑成写原因（人话，不露实现细节）
      const reason = noteText(n.data.note ?? null);
      // 摘要是模型写的：时区名（「（Asia/Shanghai）」）不露出来
      const summary = plainHumanText(n.data.summary ?? "")
        .replace(/\s*[（(]\s*(?:[A-Z][A-Za-z_]+\/[A-Za-z_+\-/]+|UTC|GMT)\s*[）)]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120);
      // 完成的带上补跑说明（「之前错过的 N 次没有补跑」）
      if (n.data.status === "done") return [summary ? t("自动化「{name}」完成了：{summary}", { name, summary }) : t("自动化「{name}」完成了", { name }), reason].filter(Boolean).join(" · ");
      if (n.data.status === "missed") return reason ? t("自动化「{name}」错过了一次：{reason}", { name, reason }) : t("自动化「{name}」错过了一次", { name });
      if (n.data.status === "skipped") return reason ? t("自动化「{name}」这次没有运行：{reason}", { name, reason }) : t("自动化「{name}」这次没有运行", { name });
      return reason ? t("自动化「{name}」这次没跑完：{reason}", { name, reason }) : t("自动化「{name}」这次没跑完", { name });
    }
    case "automation_takeover":
      // 工作空间所有者接管 / 删除了你建的自动化（创建者降为查看者、没人能运行它时）
      if (n.data.deleted) return actor ? t("{actor} 删除了你建的自动化「{name}」", { actor, name }) : t("你建的自动化「{name}」已被删除", { name });
      return actor ? t("{actor} 接管了你建的自动化「{name}」，以后用对方的身份运行", { actor, name }) : t("你建的自动化「{name}」已被接管", { name });
    case "run_as_changed": {
      // 别人改了你的自动化 / 自动规则要做的事（或确认后立刻运行、接管），之后以对方的身份运行（安全修复：执行不再借你的身份）
      const what = n.data.ruleId ? n.data.title || name : name;
      // 立刻运行前确认接管、在本体里接管：写「接管」，不写「修改」
      if (n.data.via && n.data.via !== "edit") {
        if (n.data.ruleId) return actor ? t("{actor} 接管了你的自动规则「{name}」，之后以 {actor} 的身份运行", { name: what, actor }) : t("你的自动规则「{name}」改为以别人的身份运行", { name: what });
        return actor ? t("{actor} 接管了你的自动化「{name}」，之后以 {actor} 的身份运行", { name: what, actor }) : t("你的自动化「{name}」改为以别人的身份运行", { name: what });
      }
      if (n.data.ruleId) return actor ? t("你的自动规则「{name}」已被 {actor} 修改，之后以 {actor} 的身份运行", { name: what, actor }) : t("你的自动规则「{name}」改为以别人的身份运行", { name: what });
      return actor ? t("你的自动化「{name}」已被 {actor} 修改，之后以 {actor} 的身份运行", { name: what, actor }) : t("你的自动化「{name}」改为以别人的身份运行", { name: what });
    }
    case "ontology_sync": {
      // 按需同步（S）：回填完 / 出错 / 到容量上限暂停
      const title = n.data.title || name;
      const reason = noteText(n.data.note ?? null);
      if (n.data.status === "done") return n.data.continued ? t("「{title}」已同步完，Kumi 已在原来的对话里接着回答", { title }) : t("「{title}」已同步到 Kumi，可以接着问了", { title });
      if (n.data.status === "paused") return reason ? t("「{title}」同步已暂停：{reason}", { title, reason }) : t("「{title}」同步已暂停", { title });
      return reason ? t("「{title}」同步出错：{reason}", { title, reason }) : t("「{title}」同步出错", { title });
    }
    case "automation_paused": {
      if (n.data.reason === "expired") return t("自动化「{name}」已过有效期，不再运行", { name });
      const reason = noteText(n.data.note ?? null);
      return reason ? t("自动化「{name}」已暂停：{reason}", { name, reason }) : t("自动化「{name}」已暂停", { name });
    }
    case "setup_request":
      // 成员想做应用、前置条件没满足（K-38）
      if (n.data.topic === "apps") return actor ? t("{actor} 想新建应用，请你开启需要的设置", { actor }) : t("有成员想新建应用，请你开启需要的设置");
      // 本体：成员要导入含个人信息的文件 / 要给类型加个人信息属性，等所有者同意（计划 M2-10）
      if (n.data.topic === "ontology_consent" && n.data.file)
        return actor ? t("{actor} 想把含个人信息的文件「{file}」导入「{name}」，等你同意", { actor, file: n.data.file, name }) : t("有成员想把含个人信息的文件「{file}」导入「{name}」，等你同意", { file: n.data.file, name });
      if (n.data.topic === "ontology_consent") return actor ? t("{actor} 请你同意「{name}」保存个人信息", { actor, name }) : t("有成员请你同意「{name}」保存个人信息", { name });
      // 成员请所有者完成系统集成的设置（K-02）
      return actor ? t("{actor} 请你完成系统集成「{name}」的设置", { actor, name }) : t("有成员请你完成系统集成「{name}」的设置", { name });
    case "integration_copied": {
      // 另一位所有者把系统集成复制到了自己管理的工作空间（server/integrations/copy.ts）：点开回到这个集成
      const workspace = n.data.wsName ?? "";
      if (n.data.credentials)
        return actor ? t("{actor} 把系统集成「{name}」连同工作空间凭据复制到了自己管理的工作空间「{workspace}」", { actor, name, workspace }) : t("系统集成「{name}」连同工作空间凭据被复制到了工作空间「{workspace}」", { name, workspace });
      return actor ? t("{actor} 把系统集成「{name}」复制到了自己管理的工作空间「{workspace}」", { actor, name, workspace }) : t("系统集成「{name}」被复制到了工作空间「{workspace}」", { name, workspace });
    }
    case "shopify_privacy": {
      // Kumi 托管的 Shopify 应用收到的店铺事件（server/integrations/shopify-webhooks.ts）：点开去这个集成
      const shop = n.data.shop ?? "";
      if (n.data.topic === "data_request")
        return t("Shopify 店铺 {shop} 转来客户 {customer} 的数据查阅请求：Kumi 只存了这个客户的编号和订单汇总（{count} 条），没有邮箱和电话。请按你们的隐私流程回复客户", { shop, customer: n.data.customer ?? "", count: n.data.count ?? 0 });
      return t("Shopify 店铺 {shop} 卸载了 Kumi：「{name}」暂时取不到数，重新安装后恢复", { shop, name });
    }
    case "ptengine_reconnect":
      // Ptengine 档案的连接失效了（server/integrations/ptengine/profiles.ts）：点开去档案详情重新连接
      return t("Ptengine 档案「{name}」的连接失效了，本体和 Agent 暂时取不到它的数据：打开档案点「重新连接」，登录一次 Ptengine 就能恢复", { name });
    case "domain_active":
      // 客户自定义域名（server/domains）：第一次连上、需要处理、7 天没完成验证已过期、Ptengine 采集登记仍未生效；点开去域名详情
      return t("域名 {name} 已连接，可以把落地页发布上去了", { name });
    case "domain_cert_ready":
      // 预验证（C3）：证书签好了，访客还在原来的网站上，该把 CNAME 切到 Kumi
      return t("域名 {name} 的 HTTPS 证书已经签好：现在把 CNAME 切到 Kumi，切换不会中断访问", { name });
    case "domain_attention":
      if (n.data.reason === "SSL_EXPIRED") return t("域名 {name} 的 HTTPS 证书已过期，页面暂时打不开：打开域名点「重新签发」", { name });
      if (n.data.reason === "SSL_FAILED" || n.data.reason === "CAA_BLOCKED") return t("域名 {name} 的 HTTPS 证书没能签发：打开域名看原因，修好后点「重新签发」", { name });
      if (n.data.reason === "HOSTNAME_BLOCKED") return t("域名 {name} 被停用了，页面打不开：请联系 Kumi 支持", { name });
      if (n.data.reason === "OWNERSHIP_NOT_FOUND" || n.data.reason === "OWNERSHIP_MISMATCH") return t("域名 {name} 7 天内没有重新完成所有权验证：打开域名，按接入指引检查 TXT 记录", { name });
      if (n.data.reason === "HOSTNAME_TAKEN_KUMI") return t("域名 {name} 已被另一个 Kumi 工作空间接入：确认这个域名归谁使用后再处理", { name });
      if (n.data.reason === "HOSTNAME_REJECTED") return t("域名 {name} 不能接入：打开域名查看原因", { name });
      if (n.data.reason !== "CNAME_NOT_FOUND" && n.data.reason !== "CNAME_WRONG_TARGET" && n.data.reason) return t("域名 {name} 需要处理：打开域名查看原因", { name });
      return t("域名 {name} 的 CNAME 不再指向 Kumi，页面打不开了：打开域名按提示修改 DNS", { name });
    case "domain_expired":
      return t("域名 {name} 7 天内没有完成验证，已过期：打开域名点「重新开始」", { name });
    case "domain_ptengine_reg":
      // 添加 / 换档案 24 小时后仍是 needs_action（server/domains/ptengine-reg.ts）；CP-2：只说档案设置里没看到，不断言一定没在采集
      return t("Ptengine 档案设置里还没看到 {domain}：域名 {name} 上的页面可能不会被 Ptengine 采集。在档案设置里添加 {domain} 后，打开域名点「已在 Ptengine 添加，重新检查」", { name, domain: n.data.domain || name });
    case "provider_copied": {
      // 另一位所有者把模型连接复制到了自己管理的工作空间（server/provider-copy.ts）：点开回到模型连接
      const workspace = n.data.wsName ?? "";
      if (n.data.credentials)
        return actor ? t("{actor} 把模型连接「{name}」连同 API Key 复制到了自己管理的工作空间「{workspace}」", { actor, name, workspace }) : t("模型连接「{name}」连同 API Key 被复制到了工作空间「{workspace}」", { name, workspace });
      return actor ? t("{actor} 把模型连接「{name}」复制到了自己管理的工作空间「{workspace}」", { actor, name, workspace }) : t("模型连接「{name}」被复制到了工作空间「{workspace}」", { name, workspace });
    }
    case "billing":
      // 计费（计划 §A.6）：各事件的句子由 B3 / B5 / B10 补，其余先给通用句
      // 积分（B3）：用到 80%、用完、透支也用完
      if (n.data.event === "credits_80") return t("本月积分已用了 80%");
      if (n.data.event === "credits_100") return t("本月积分已用完，新的问题暂时不能发送");
      if (n.data.event === "credits_out") return t("积分和借用额度都已用完：正在进行的会话会先写出总结再停下。借用的部分不另收费；购买积分或升级后可以继续提问");
      // B 定价透明：按现在的用法会在周期结束前用完（billingTick credits_forecast；所有者与编辑者）
      if (n.data.event === "credits_forecast" && n.data.runOutAt && n.data.periodEnd) {
        const vars = { date: formatBillingDate(n.data.runOutAt), end: formatBillingDate(n.data.periodEnd), source: usageSourceName(n.data.source ?? "") };
        // 编辑者（data.to = usage）：说他能做什么——调用法；加积分找所有者
        return n.data.to === "usage"
          ? t("按现在的用法，本周期积分约 {date} 用完（周期到 {end}），用得最多的是「{source}」。可以调低自动规则或 Agent 的用量；要加积分请找所有者", vars)
          : t("按现在的用法，本周期积分约 {date} 用完（周期到 {end}）。用得最多的是「{source}」", vars);
      }
      // 订阅与支付（B5）：续费失败、下一期付款通知书、到期未付、已到账、降为免费版
      if (n.data.event === "payment_failed") return t("续费扣款没有成功，请更新付款方式");
      if (n.data.event === "renewal_due") return t("下一期的付款通知书已生成，请在到期前完成对公转账");
      if (n.data.event === "invoice_overdue") return t("套餐已到期但还没有收到付款，请尽快完成付款");
      if (n.data.event === "payment_received") return t("已确认收到付款");
      if (n.data.event === "downgraded") return t("工作空间已改为免费版，数据都还在");
      // 试用与风控（B10）：试用快到期 / 已结束；Kumi 模型被暂停（发给所有者，以及带 admin 的发给平台管理员）；对账不一致（只给平台管理员）
      if (n.data.event === "trial_ending") return t("专业版试用还剩 {n} 天，到期后改为免费版", { n: n.data.days ?? 3 });
      if (n.data.event === "trial_ended") return t("专业版试用已结束，工作空间已改为免费版，数据都还在");
      if (n.data.event === "models_paused" && n.data.admin)
        return n.data.reason === "dispute" ? t("工作空间「{name}」收到拒付，Kumi 模型已暂停，请在平台管理「订阅」里处理", { name: n.data.wsName ?? "" }) : t("工作空间「{name}」的 Kumi 模型用量异常，已自动暂停，请在平台管理「订阅」里核对", { name: n.data.wsName ?? "" });
      if (n.data.event === "models_paused") return n.data.reason === "dispute" ? t("收到一笔拒付，Kumi 模型已暂停使用，请联系我们处理；自带 API Key 的模型照常可用") : t("Kumi 模型用量异常，已暂停使用，请联系我们恢复；自带 API Key 的模型照常可用");
      if (n.data.event === "reconcile_mismatch") return t("工作空间「{name}」的积分账目对不上，请在平台管理「订阅」里核对", { name: n.data.wsName ?? "" });
      // 成员被套餐或积分拦下，请所有者处理（B7；服务端同一原因 24 小时一次）
      if (n.data.event === "upgrade_requested") return upgradeRequestText(n.data.reason, (n.data as { feature?: string }).feature, actor);
      return t("套餐与账单有新的提醒");
    default:
      return actor ? t("{actor} 有一条新动态", { actor }) : t("有一条新通知");
  }
}

/** 自动规则这次除了通知还做了什么（P1 N6）：「建议暂停 2 个 · 去确认」「已自动暂停 2 个」「已开始分析」；准备的过期了写「已过期，没有执行」 */
function ruleResponseText(r: NotificationItem["data"]["response"]): string[] {
  if (!r) return [];
  const out: string[] = [];
  const action = r.action ?? "";
  if (r.done) out.push(t("已自动执行 {n} 个「{action}」", { n: r.done, action }));
  if (r.prepared) out.push(r.expired ? t("准备的动作已过期，没有执行") : t("准备了 {n} 个「{action}」，去确认", { n: r.prepared, action }));
  if (r.review) out.push(t("已提交 {n} 个评审", { n: r.review }));
  if (r.analysis) out.push(t("已开始分析"));
  return out;
}

/** 点开去哪：有资产且还在的去资产；离职交接没有单个资产，去资产库「我的」；成为所有者去成员页，其余角色变化没有去处 */
export function notificationTarget(n: Pick<NotificationItem, "kind" | "assetId" | "assetAvailable" | "data">): Route | null {
  if (n.kind === "setup_request" && n.data.topic === "apps") return { name: "settings", tab: n.data.settings === "data" ? "data" : "publish" };
  if (n.kind === "handover") return { name: "assets" };
  // 发给平台管理员的（Kumi 模型被暂停、对账不一致）：去平台管理「订阅」并打开那个工作空间的抽屉
  if (n.kind === "billing" && n.data.admin && n.data.workspaceId) return { name: "subscriptions", ws: n.data.workspaceId };
  // 预计用完的提醒发给编辑者时去「用量」（编辑者看不到「套餐与账单」）
  if (n.kind === "billing" && n.data.to === "usage") return { name: "settings", tab: "usage" };
  if (n.kind === "billing") return { name: "settings", tab: "billing" };
  if (n.kind === "role") return n.data.role === "owner" ? { name: "settings", tab: "members" } : null;
  if (!n.assetId || !n.assetAvailable) return null;
  // 自动规则（P1 N5）：有 Agent 分析 / 准备动作的会话就去会话，否则去本体概览并打开「自动规则」抽屉（?rules=）；
  // 只提醒了一个、且它就是 Kumi 的一个资产（A/B 测试判出胜者，Task 23）：直接打开那个资产（带 intent 时停在结论处）
  if ((n.kind === "ontology_rule" || n.kind === "ontology_rule_paused" || n.kind === "run_as_changed") && n.data.ruleId) {
    if (n.data.sessionId) return { name: "chat", sessionId: n.data.sessionId };
    const one = n.kind === "ontology_rule" ? ruleItemAsset(n) : null;
    if (one) return { name: "asset", assetId: one.id, ...(one.intent === "promote" || one.intent === "keep" ? { intent: one.intent } : {}) };
    return { name: "ontologyScene", id: n.assetId, rules: n.data.ruleId };
  }
  // 按需同步（S）：回填完、已在原对话里接着回答的去那个对话；其余（出错、暂停、没人在等的回填完）去公共本体概览并打开「同步到 Kumi 的数据」
  if (n.kind === "ontology_sync") return n.data.status === "done" && n.data.continued && n.data.sessionId ? { name: "chat", sessionId: n.data.sessionId } : { name: "ontologyCore", open: "sync" };
  // 按时间的自动化：去详情（最近运行里有这次的结果、报告和过程）
  if (n.kind === "automation" || n.kind === "automation_paused" || n.kind === "automation_takeover" || n.kind === "run_as_changed") return { name: "automation", id: n.assetId };
  return assetRoute(n.data.assetKind, n.assetId);
}

/** 未读角标：超过 99 显示 99+ */
export const badgeText = (n: number) => (n > 99 ? "99+" : String(n));
/** 通知铃铛上的红点：没有未读不显示；1–9 显示数字，更多显示 9+（红点只有 16px 宽） */
export const bellBadge = (n: number): string | null => (n <= 0 ? null : n > 9 ? "9+" : String(n));

/** 自动规则的提醒只提醒了一个对象、它就是 Kumi 的一个资产（A/B 测试）时，那个资产；否则 null */
export function ruleItemAsset(n: Pick<NotificationItem, "data">): { kind: string; id: string; intent?: string } | null {
  const items = n.data.items ?? [];
  return items.length === 1 && (Number(n.data.count) || 1) === 1 && items[0]!.asset ? items[0]!.asset : null;
}

/**
 * 自动规则通知上的按钮（P1 N7）：提醒 →「看看」「静默 7 天」「不再提醒我」；到期提醒 →「看看」「续期」；规则暂停的通知只有点开。
 * A/B 测试判出胜者（Task 23）：「看看」换成「推全版本 B」/「保留原版并结束」/「看测试」，直接打开这个测试的结论处。
 */
export type RuleNoticeAction = "open" | "snooze" | "mute" | "renew" | "promote" | "keep" | "asset";
export function ruleNoticeActions(n: Pick<NotificationItem, "kind" | "data" | "assetAvailable">): RuleNoticeAction[] {
  if (!n.data.ruleId || n.assetAvailable === false) return [];
  if (n.kind === "ontology_rule") {
    const a = ruleItemAsset(n);
    return [a ? (a.intent === "promote" ? "promote" : a.intent === "keep" ? "keep" : "asset") : "open", "snooze", "mute"];
  }
  if (n.kind === "ontology_rule_paused" && n.data.reason === "expiring") return ["open", "renew"];
  return [];
}
