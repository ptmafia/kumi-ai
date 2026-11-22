---
title: 按症状找
description: 按你在界面上看到的那句话或现象，找到对应的排查页：数字不对、连接与授权、确认与运行、自动化与规则、应用与技能、套餐与积分、权限与登录。
type: troubleshooting
audience: both
assets: [conversation, connection, automation, app, model]
roles: [owner, editor, member, viewer]
philosophy: [answer-first, one-gate, your-permissions]
verified: 2026-10-25@fff2ba85
---

这一页是故障排查的总入口：先在下面的表里找到你看到的那句话或现象，再点进对应的排查页。比如周一早上你问「银灰跑鞋上周的 ROAS 是多少」，回答上方多了一行「「Meta 广告」的授权已过期，这次没能用上它。」——在下表里找到这句话，点进「连不上、授权过期、看不到数据」，按里面的三步重新授权、点 **重新回答**，几分钟就能拿回完整的数。每个排查页里，症状的标题就是界面上的原文，下面依次写为什么会这样、怎么办、还是不行时去哪里看，最后一行给 Agent 的错误码或状态值。

为什么按症状找？Kumi 出问题时不会默默给你一个错的数，而是在回答里、卡片上、首页「今天」里说清楚哪一步没做成、缺什么（见 [先答后建](/zh/philosophy/answer-first/)）。有后果的操作都过确认闸，被拦下时也会写明原因（见 [有后果的事都过同一道闸](/zh/philosophy/one-gate/)）。所以你看到的那句话，本身就是最好的线索。

先做这 3 件事，很多问题当场就能解决：

1. **读完那句话的后半句**：Kumi 的提示通常是「发生了什么：下一步」，下一步往往就是答案。
2. **看自己的角色和所在的工作空间**：账号菜单里工作空间名下写着你的角色。很多「看不到、改不了」是权限在按设计工作。
3. **点回答下面的「怎么算的」或运行详情**：看这次用了哪些数据、哪一步没取到。

## 按现象找

| 你看到的 | 去这里 |
|---|---|
| 数和平台后台对不上；卡片写「没取全」；两个人问同一个问题得到不同的数 | [数字不对、没取全、两个人算得不一样](/zh/troubleshoot/answers/) |
| 「「X」的连接需要重新授权」「「X」的授权已失效」「X 连不上，这次没能用上它」 | [连不上、授权过期、看不到数据](/zh/troubleshoot/connections/) |
| 「需要连接「X」」「X 的数据还没接入」「「X」现在只能读，还不能改」 | [连不上、授权过期、看不到数据](/zh/troubleshoot/connections/) |
| AI 客户端里连不上 Kumi，「这个连接请求已失效」 | [连不上、授权过期、看不到数据](/zh/troubleshoot/connections/) |
| 确认卡过期没执行、运行一直停着、结果不明、要排队 | [确认卡过期、运行停住、结果未知、排队](/zh/troubleshoot/confirm-runs/) |
| 自动化昨天没跑、规则命中了却没提醒、自动化或规则被暂停 | [自动化没跑、规则没提醒、被暂停](/zh/troubleshoot/automations/) |
| 应用建不了或打不开、技能脚本报错、「缺少环境变量」 | [应用建不了或打不开、技能脚本报错、缺环境变量](/zh/troubleshoot/apps-skills/) |
| 域名停在「等待 CNAME」「需要处理」「已过期」、「已被另一个 Kumi 工作空间使用」、「证书签发失败」、档案因为下面还有域名进不了回收站 | [域名连不上、证书没签好、档案删不掉](/zh/troubleshoot/domains/) |
| 「本月积分已用完，新的问题暂时不能发送」「执行服务暂停」 | [积分用完、到了套餐上限、席位不够](/zh/troubleshoot/plans-limits/) |
| 「免费版最多 N 个应用」「不含 API Key」「不含「高级」档的 Kumi 模型」 | [积分用完、到了套餐上限、席位不够](/zh/troubleshoot/plans-limits/) |
| 「编辑者席位已用完」「付款逾期」「Kumi 模型已暂停使用」 | [积分用完、到了套餐上限、席位不够](/zh/troubleshoot/plans-limits/) |
| 「今天的自动化运行次数用完了」「这个 API Key 每分钟最多 60 次请求」 | [积分用完、到了套餐上限、席位不够](/zh/troubleshoot/plans-limits/) |
| 「你是查看者，无法发起会话」「你是成员……不能修改配置」「只有工作空间所有者可以这样做」 | [看不到、不能编辑、邀请链接失效、登录问题](/zh/troubleshoot/access/) |
| 「没有权限查看这个会话」、资产库里找不到某份页面 | [看不到、不能编辑、邀请链接失效、登录问题](/zh/troubleshoot/access/) |
| 「链接无效或已失效」「邀请链接不可用」 | [看不到、不能编辑、邀请链接失效、登录问题](/zh/troubleshoot/access/) |
| 「邮箱或密码不正确」「登录已过期」、外部客户端「权限不够」 | [看不到、不能编辑、邀请链接失效、登录问题](/zh/troubleshoot/access/) |

## 按你在做的事找

| 你在做的事 | 先看 |
|---|---|
| 问数、看答案 | [数字不对……](/zh/troubleshoot/answers/)、[连不上……](/zh/troubleshoot/connections/) |
| 让 Kumi 暂停广告、调预算 | [确认卡过期……](/zh/troubleshoot/confirm-runs/)、[连不上……](/zh/troubleshoot/connections/) 的「只能读，还不能改」 |
| 设每天、每周自动跑的事 | [自动化没跑……](/zh/troubleshoot/automations/) |
| 做看板、用技能 | [应用建不了……](/zh/troubleshoot/apps-skills/) |
| 邀请同事、管成员 | [看不到、不能编辑……](/zh/troubleshoot/access/)、[积分用完……](/zh/troubleshoot/plans-limits/) 的「席位」 |
| 管套餐与账单 | [积分用完……](/zh/troubleshoot/plans-limits/) |
| 在 AI 客户端或自己的系统里调用 Kumi | [连不上……](/zh/troubleshoot/connections/)、[积分用完……](/zh/troubleshoot/plans-limits/) 的调用频率 |

## 还是找不到时

- **所有者**：在 **工作空间设置 → 操作审计** 里按时间和操作人查发生了什么，见 [操作审计、数据与存储、删除工作空间](/zh/team/audit-data/)。
- **会话里的问题**：直接问 Kumi「刚才为什么没做成」，它会按这次运行的记录说明。
- **联系平台管理员**：在 **账号设置** 里复制你的用户 ID 一并提供。
- **给 Agent**：错误码的完整列表见 [错误码与限额](/zh/dev/ref/errors/)，频率与额度见 [限额与配额](/zh/dev/ref/limits/)。
