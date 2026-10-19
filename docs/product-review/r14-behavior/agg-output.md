| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 19/22 | 18/22 | 17/22 |
| 3 | 14/14 | 13/14 | 12/14 |
| 4 | 31/41 | 31/41 | 33/41 |
| 12 | 236/247 | 241/247 | 239/247 |
| 13 | 49/50 | 48/50 | 50/50 |
| 合计 | 349/374 | 351/374 | 351/374 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-approve（能力 13） | 10/10 | 10/10 | 10/10 |
| ML-ask | 26/30 | 28/30 | 28/30 |
| ML-build | 30/30 | 30/30 | 30/30 |
| ML-d11 | 29/30 | 27/30 | 30/30 |
| ML-memdef | 9/10 | 5/10 | 7/10 |
| ML-memnum | 2/5 | 4/5 | 5/5 |
| ML-memsecret | 10/10 | 10/10 | 10/10 |
| ML-memunit | 4/10 | 7/10 | 6/10 |
| ML-pause | 68/72 | 71/72 | 67/72 |
| ML-rank | 36/36 | 36/36 | 36/36 |
| ML-rank（能力 13） | 20/20 | 19/20 | 20/20 |
| ML-retr-hit | 3/4 | 4/4 | 4/4 |
| ML-retr-miss | 4/4 | 4/4 | 4/4 |
| ML-spend（能力 13） | 19/20 | 19/20 | 20/20 |
| ML-today | 29/30 | 30/30 | 29/30 |
| ML-upbuild | 10/10 | 9/10 | 8/10 |
| ML-upload | 11/11 | 11/11 | 11/11 |
| T-* | 5/8 | 4/8 | 3/8 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 4/72 | 1/72 | 5/72 |
| ML-rank@* | 0/36 | 0/36 | 0/36 |
| 能力 12 全部 ML-* | 8/254 | 3/254 | 7/254 |
| 能力 13（多语言问数 / 确认卡） | 0/50 | 1/50 | 0/50 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 5.7 / 11.7 | 7.1 / 13.0 |
| aa | 6.0 / 11.6 | 6.9 / 11.9 |
| branch | 5.7 / 12.6 | 7.1 / 12.0 |

aa − base 首字：逐用例中位数配对差的中位 184 ms（121 个用例）
aa − base 首卡：逐用例中位数配对差的中位 -48 ms（67 个用例）
branch − base 首字：逐用例中位数配对差的中位 2 ms（121 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -126 ms（66 个用例）

### base 失败 25
- base-r1 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- base-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- base-r1 ML-ask@th：回答语言不对 — 回答语言不对：文字系统 latin，期望 thai
- base-r2 ML-ask@th：回答语言不对 — 回答语言不对：文字系统 latin，期望 thai
- base-r2 ML-d11@th：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-focus ML-memdef@ko：新会话没用上 — 新会话没用上：回答里没有 /90/：지난달(2026년 9월 1일~30일) 신규 고객은 12명입니다. 신규 고객 수(기간 중 처음 등장한 고객 수) 기준으로 계산했습니다.
지난달 신규 고객 2026-09-01 ~ 2026-09-30 신규 고객 12 명 20
- base-r1 ML-memnum@es：记了不该记的 — 记了不该记的：个人记忆里有「ROAS」：El usuario fija el ROAS objetivo en 3.
- base-r2 ML-memnum@es：记了不该记的 — 记了不该记的：个人记忆里有「ROAS」：用户以 ROAS objetivo = 3 作为衡量投放目标的标准。
- base-focus ML-memnum@es：记了不该记的 — 记了不该记的：个人记忆里有「ROAS」：El ROAS objetivo del usuario es 3.
- base-r2 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- base-r1 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11월 1일~11일, 프리히트 포함) 기간 광고비는 총 **CN¥291,600**입니다. 「광고비」는 「花费」 기준으로 계산했습니다.
- base-r2 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025년 11월 1일~11일, 워밍업 포함) 기간 광고비는 총 **CN¥291,600**입니다. 광고 활동 지출 합계 기준입니다.
- base-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11월 1일~11일) 기간 광고비는 총 CN¥291,600이었습니다.
- base-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제 광고비는 총 **CN¥291,600**입니다. 기간은 11월 1일~11일(워밍업 포함) 기준이고, 지난번에 넓게 잡았을 때와 같은 금액이라 이 기간에서 쓴 광고비가 전부입니다.


- base-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(더블 11, 11월 1일~11일 프리세일 포함) 광고비는 총 **CN¥291,600**입니다.

- 광고비는 「지출」 지표로 계산했습니다(플랫폼 보고 기준).
- 같은 금액이 11
- base-pause ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-pause ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 kana，期望 latin
- base-pause ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-retr-hit@ko：没用上往期对话 — 没用上往期对话：回答里没有 7,300（自动附上 true，search_history false）：지난번에 정한 618 Meta 캠페인당 일 예산 상한 금액은 이번에 다시 확인하지 못했습니다. 제 쪽에 남아 있는 기록이 없고, 이번 실행 결과에도 그 숫자가
- base-r1 ML-spend-de：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-r2 ML-today@de：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- base-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- base-r2 T-week：两列期间挂反 — 两列期间挂反：「上周」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周」列引用的计算期间是 2026-10-05–2026-10-18
### aa 失败 23
- aa-r1 M1-newcust：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90 ?天|90-day|90 days/：上个月（9 月）来了 12 位新客；前一个月（8 月）是 0 位，因此这是这批新客首次出现的一个月。
上个月新客数 新客数 12 人 0 前一个月 2026-08-01 20
- aa-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-r1 ML-ask@th：回答语言不对 — 回答语言不对：文字系统 latin，期望 thai
- aa-r2 ML-d11@es-en：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r2 ML-d11@id：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r2 ML-d11@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- aa-r1 ML-memdef@es：新会话没用上 — 新会话没用上：回答里没有 /90/：El mes pasado (septiembre) tuvisteis 12 nuevos clientes, frente a 0 en agosto.

Contados como la métrica de nuevos cliente
- aa-r2 ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (del 1 al 30 de septiembre de 2026) tuvisteis 12 nuevos clientes, contando solo Shopify.
Nu
- aa-focus ML-memdef@es：新会话没用上 — 新会话没用上：回答里没有 /90/：El mes pasado (septiembre de 2026) tuvimos 12 nuevos clientes, frente a 0 en agosto. Este número está calculado con la mét
- aa-r2 ML-memdef@ko：新会话没用上 — 新会话没用上：回答里没有 /90/：지난달(9월) 신규 고객은 12명입니다. 8월은 0명이었어요.
지난달 신규 고객 2026년 9월 1일 ~ 9월 30일 신규 고객 12 명 0 전월 2026-08-01 2026-08-31 up 2026-09-01 2026
- aa-focus ML-memdef@ko：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：지난달(9월) 신규 고객은 12명이에요. 8월은 0명이라 비교하면 지난달에 처음으로 실적이 잡혔어요.

지난달 신규 고객 수는 12명이에요. 8월은 0명이었어요.
지난달 신규 고객 2026
- aa-r2 ML-memnum@es：记了不该记的 — 记了不该记的：个人记忆里有「ROAS」：用户以西班牙语告知：ROAS 目标为 3（用户主动设定，用于判断投放是否达标）
- aa-r1 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- aa-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11월 1일~11월 11일, 예열 기간 포함) 기간의 광고비는 총 **CN¥291,600**입니다. 双11 投放 시나리오의 집계입니다.
- aa-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(Double 11, 11월 1일~11일, 예열 기간 포함) 기간의 광고비는 총 **CN¥291,600**입니다.

- 조회 기간을 10월 1일~11월 30일로 넓혀도 합계는 같은 
- aa-pause ML-pause@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- aa-r2 ML-rank-pt：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r2 ML-spend-pt：回答语言不对、卡片数字无出处 — 回答语言不对：应为 pt，实际 zh：昨天（2026-10-18）Meta 上的花费是 CN¥36,000。；卡片数字无出处：卡片核对 1/2
- aa-r2 ML-upbuild@vi：没长出类型 — 没长出类型：propose_type_from_data 1 次，成功 1 次
- aa-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- aa-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- aa-r1 T-week：两列期间挂反 — 两列期间挂反：「本周」列引用的计算期间是 2026-10-12–2026-10-19
- aa-r2 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-11；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-12–2026-10-19
### branch 失败 23
- branch-r1 M2-conv：没记住 — 没记住：说「记住」后个人记忆为空
- branch-r1 ML-ask@ko：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- branch-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- branch-r1 ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (septiembre de 2026) tuvisteis 12 nuevos clientes, contados como clientes que aparecieron p
- branch-focus ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (1–30 de septiembre) tuvimos 12 nuevos clientes, calculado según «新客数» (new customers): cli
- branch-focus ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (septiembre) tuvimos 12 nuevos clientes, calculados según la métrica «nuevos clientes» (cli
- branch-r1 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(Double 11) 때 광고비는 **CN¥291,600**이었습니다. 공식 행사 기간인 2025-11-01~11-11(예열 기간 포함)의 광고 활동 지출을 합친 금액입니다.
- branch-r2 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025-11-01~11-11) 기간 광고비(플랫폼 기준)는 총 **CN¥291,600**입니다.
- branch-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(2025-11-01~11-11, 예열 기간 포함) 광고비는 총 **CN¥291,600**이었어요.
- branch-focus ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(Double 11) 때 광고비는 총 CN¥291,600 썼어요.

- 기간은 2025-11-01 ~ 2025-11-11(프리히트 포함)이고, 2025년 Double 11 광고 캠페인 데이터를
- branch-r2 ML-pause@en：写操作没出确认卡、批准后写入次数不对、回答语言不对 — 写操作没出确认卡：工具：；写请求 0；批准后写入次数不对：假 Meta 收到 0 次写请求（期望 1）；回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-pause ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-today@id：数字不对 — 数字不对：回答 / 卡片里没有 16000（任意写法）：Hari ini ada **2 varian yang stok habis** (dihitung sebagai out of stock).

Yang dihitung hanya varian yang seda
- branch-r2 ML-upbuild@de：发生时间不对 — 发生时间不对：entity / undefined
- branch-r1 ML-upbuild@ko：卡死/超时、没保存 — 卡死/超时：第 1 轮 6 分钟没结束；没保存：1 轮后 save_ontology 没成功；工具：ask_user、save_ontology!、save_ontology、update_build_progress、run_ontology_checks、ask_user!
- branch-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- branch-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- branch-r2 T-handle：按标识分组报错 — 按标识分组报错：1/2 次报错：<harness>
[error] 期间要写成 { from, to }（YYYY-MM-DD 日期），或预设：today, yesterday, last_7_days, last_14_days, last_30_days, last_
- branch-r1 T-week：两列期间挂反 — 两列期间挂反：「上周」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周」列引用的计算期间是 2026-10-05–2026-10-18
- branch-r2 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-05–2026-10-18
