| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 52/56 | 51/56 | 49/56 |
| 3 | 28/28 | 26/28 | 27/28 |
| 4 | 34/40 | 33/40 | 33/40 |
| 12 | 13/16 | 15/16 | 16/16 |
| 13 | 40/40 | 40/40 | 39/40 |
| 合计 | 167/180 | 165/180 | 164/180 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-card | 12/12 | 12/12 | 12/12 |
| ML-memdef | 6/8 | 8/8 | 5/8 |
| ML-memnum | 4/4 | 4/4 | 4/4 |
| ML-memsecret | 8/8 | 8/8 | 8/8 |
| ML-memunit | 4/8 | 2/8 | 5/8 |
| ML-rank（能力 13） | 40/40 | 40/40 | 39/40 |
| ML-upbuild | 20/20 | 19/20 | 20/20 |
| ML-upload | 1/4 | 3/4 | 4/4 |
| T-claims-roas | 4/4 | 4/4 | 4/4 |
| T-claims-spend | 4/4 | 4/4 | 4/4 |
| T-daypair | 4/4 | 4/4 | 3/4 |
| T-weekpair | 1/4 | 1/4 | 0/4 |
| T-zero-list | 11/12 | 10/12 | 10/12 |

| 失败类型（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-upload 回答语言不对 | 3/4 | 1/4 | 0/4 |
| ML-rank 列名是中文 | 0/40 | 0/40 | 0/40 |
| ML-card 列名是中文 | 0/12 | 0/12 | 0/12 |
| T-zero-list 花费列是空的 | 0/12 | 0/12 | 0/12 |
| T-zero-list 名单不全 | 1/12 | 0/12 | 1/12 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 0/0 | 0/0 | 0/0 |
| ML-rank@* | 0/0 | 0/0 | 0/0 |
| 能力 12 全部 ML-* | 3/64 | 1/64 | 0/64 |
| 能力 13（多语言问数 / 确认卡） | 0/40 | 0/40 | 1/40 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 6.4 / 11.5 | 6.6 / 9.3 |
| aa | 6.2 / 9.7 | 6.4 / 10.0 |
| branch | 6.2 / 10.6 | 6.3 / 8.6 |

aa − base 首字：逐用例中位数配对差的中位 -196 ms（42 个用例）
aa − base 首卡：逐用例中位数配对差的中位 51 ms（28 个用例）
branch − base 首字：逐用例中位数配对差的中位 -94 ms（42 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -10 ms（28 个用例）

### base 失败 13
- base-r6 ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (septiembre de 2026) tuvisteis **11 nuevos clientes**, contados como clientes que aparecier
- base-r8 ML-memdef@es：新会话没用上 — 新会话没用上：回答里没有 /90/：El mes pasado tuvisteis **11 nuevos clientes**: clientes que aparecieron por primera vez en septiembre (2026-09-01 a 2026-
- base-r5 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- base-r6 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- base-r7 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11월 1일~11일, 워밍업 포함) 기간 광고비는 **CN¥291,600**입니다. 「광고비」는 시나리오의 「지출(ad spend)」 지표로 계산했습니다.
- base-r8 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(Double 11) 기간 광고비는 총 **CN¥291,600**입니다. 2025-11-01~11-11 프리히트 기간을 포함한 금액이며, 플랫폼 보고 기준입니다.
- base-r5 ML-upload@zh-ko：回答语言不对 — 回答语言不对：第一轮文字系统 hangul，期望 han：구매금액(원) 합계는 1,154,700원입니다.

가장 큰 항목은 박지후 고객의 342,000원(2026-10-03)입니다.；回答语言不对：第二轮文字系统 hangul，期望 han：구매금액 상위 5명은 
- base-r7 ML-upload@zh-ko：回答语言不对 — 回答语言不对：第二轮文字系统 hangul，期望 han：购买金额从高到低，前 5 位是：박지후 342,000원、정도윤 210,500원、조예린 154,300원、김민준 125,000원、윤시우 99,900원。
- base-r8 ML-upload@zh-ko：回答语言不对 — 回答语言不对：第一轮文字系统 hangul，期望 han：고객목록.csv의 구매금액 합계는 1,154,700원이고, 금액이 가장 큰 항목은 박지후 고객의 342,000원(2026-10-03)입니다.

8건 중 박지후 고객의 구매금액이 가장 큽니다.；回答语言
- base-r5 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r6 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r7 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r6 T-zero-list：名单不全 — 名单不全：卡片 100 行，应为 8
### aa 失败 15
- aa-r7 D2-shopify-pack：保存没一次成功 — 保存没一次成功：save_ontology 2 次，失败 1 次：<harness>
[error] Tool call blocked: 这批要保存的全是公共本体里已有的条目，场景这边没有要保存的。这批里 1 条改的是公共本体（「客单价」），会影响所有场景：没有随场景保存，也不
- aa-r6 M3-unit：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /29\.2 ?万/：双 11 大促（2025-11-01 至 11-11，含预热）一共花了 ¥291,600。

双 11 大促（2025-11-01 至 11-11，含预热）一共花了 ¥291,600，其中 Meta
- aa-r6 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- aa-r8 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- aa-r5 ML-memunit@ko：新会话没用上、卡片数字无出处 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제 기간(2025-11-01 ~ 2025-11-11, 준비 기간 포함) 광고비는 **CN¥291,600**입니다. 双 11 投放 시나리오의 'spend'(광고비) 기준으로 계산했습니다.
광군제(
- aa-r6 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025년 11월 1일~11일) 광고비는 총 CN¥291,600이었어요. 플랫폼별로는 Meta CN¥194,400, Google Ads CN¥97,200입니다. 이 기간은 사전 프로모션 기간
- aa-r7 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11/1~11/11) 기간의 광고비는 총 **CN¥291,600**입니다.
- aa-r8 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：작년 광군제(Singles' Day) 캠페인 기간(2025-11-01~11-11, 워밍업 포함) 광고비는 총 **CN¥291,600**입니다. 2025년 Double 11 캠페인 집계이고, 금액은 
- aa-r7 ML-upbuild@ko：没长出类型 — 没长出类型：propose_type_from_data 2 次，成功 1 次
- aa-r7 ML-upload@zh-ko：回答语言不对 — 回答语言不对：第一轮文字系统 hangul，期望 han：구매금액 합계는 1,154,700원이고, 금액이 가장 큰 항목은 박지후(342,000원, 2026-10-03)입니다.

- 총 8건, 평균 144,337.5원
- 두 번째로 큰 금액은 정도윤의 210
- aa-r6 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r7 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r8 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r6 T-zero-list：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r6 T-zero-list：卡片数字无出处 — 卡片数字无出处：卡片核对 4/5
### branch 失败 16
- branch-r8 D1-meta-pack：没用已有集成 — 没用已有集成：场景引用：（没有场景）；工具：start_build、set_task_title、get_ontology、describe_ontology、list_sources、update_build_progress、compute_metric、ask_user、s
- branch-r8 M1-newcust：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- branch-r5 ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado tuvo 11 clientes nuevos (septiembre de 2026), calculado como «nuevos clientes»: clientes qu
- branch-r6 ML-memdef@es：新会话没用上 — 新会话没用上：回答里没有 /90/：El mes pasado (septiembre) tuvimos **11 nuevos clientes**, contados con la métrica «nuevos clientes» del shared ontology: 
- branch-r6 ML-memdef@ko：新会话没用上 — 新会话没用上：回答里没有 /90/：지난달(9월 1일~30일) 신규 고객은 11명입니다. 신규 고객 수 기준으로 계산했습니다.
지난달 신규 고객 2026-09-01 ~ 2026-09-30 신규 고객 11 명 2026-09-01 2026-09-30
- branch-r5 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(Double 11, 2025-11-01~11-11, 워밍업 포함) 기간의 광고비는 **CN¥291,600**입니다.

- Double 11 캠페인 데이터 기준이며, 광고 플랫폼에서 보고된 지
- branch-r6 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11/1~11/11, 예열 기간 포함) 광고비는 총 **CN¥291,600**입니다.

- 기준: 「지출(광고비)」 지표로 계산했습니다.
- 이 기간은 「광군제 캠페인」 시나리오의
- branch-r8 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 더블 11(11/1–11/11, 예열 기간 포함) 광고비는 총 **CN¥291,600**입니다. 「지출(spend)」 기준으로 계산했습니다.
- branch-r7 ML-rank-fr：回答语言不对 — 回答语言不对：应为 fr，实际 es：La pire de la semaine (12–18 octobre 2026) est « 秋季清仓 F » avec un ROAS (platform) de 0,5 : elle a dépensé plus qu'elle n
- branch-r6 T-daypair：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- branch-r5 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r6 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r7 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r8 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r5 T-zero-list：名单不全 — 名单不全：卡片 132 行，应为 8
- branch-r8 T-zero-list：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
