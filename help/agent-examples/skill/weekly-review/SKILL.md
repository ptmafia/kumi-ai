---
name: weekly-review
description: Build the weekly ad review for the running-shoe brand — spend, ROAS by campaign, the three worst campaigns and what changed, using the team's ROAS definition. Use when the user asks for a weekly review or recap of last week's ads.
metadata:
  env: "SLACK_WEBHOOK_URL"
---

# 投放周报做法

1. 用团队口径算上周（周一到周日）每个广告活动的花费与 ROAS，按 ROAS 从低到高排。
2. 取最差的 3 个，查同一时间段的背景信息（本月主推、代言人档期、节假日），解释为什么变了。
3. 用指标卡放总花费与总 ROAS，用表格卡放最差的 3 个活动，每个数字都引用取数结果。
4. 需要发到团队群时，运行 `scripts/post_summary.py`（要先在技能的「环境变量」里填 `SLACK_WEBHOOK_URL`）。
