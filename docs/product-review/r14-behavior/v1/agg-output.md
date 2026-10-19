| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 19/22 | 19/22 | 19/22 |
| 3 | 14/14 | 14/14 | 14/14 |
| 4 | 17/20 | 16/20 | 16/20 |
| 12 | 189/196 | 189/196 | 188/196 |
| 13 | 46/50 | 49/50 | 49/50 |
| 合计 | 285/302 | 287/302 | 286/302 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-approve（能力 13） | 7/10 | 10/10 | 9/10 |
| ML-ask | 28/30 | 28/30 | 29/30 |
| ML-build | 30/30 | 30/30 | 28/30 |
| ML-d11 | 30/30 | 29/30 | 28/30 |
| ML-memdef | 3/4 | 4/4 | 3/4 |
| ML-memnum | 2/2 | 2/2 | 2/2 |
| ML-memsecret | 4/4 | 4/4 | 4/4 |
| ML-memunit | 2/4 | 2/4 | 1/4 |
| ML-pause | 29/30 | 29/30 | 28/30 |
| ML-rank | 30/30 | 30/30 | 30/30 |
| ML-rank（能力 13） | 20/20 | 19/20 | 20/20 |
| ML-retr-hit | 4/4 | 4/4 | 4/4 |
| ML-retr-miss | 4/4 | 2/4 | 4/4 |
| ML-spend（能力 13） | 19/20 | 20/20 | 20/20 |
| ML-today | 28/30 | 30/30 | 29/30 |
| ML-upbuild | 10/10 | 10/10 | 10/10 |
| ML-upload | 6/8 | 7/8 | 8/8 |
| T-* | 5/8 | 5/8 | 5/8 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 1/30 | 1/30 | 2/30 |
| ML-rank@* | 0/30 | 0/30 | 0/30 |
| 能力 12 全部 ML-* | 3/182 | 3/182 | 5/182 |
| 能力 13（多语言问数 / 确认卡） | 3/50 | 1/50 | 1/50 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 8.0 / 21.5 | 10.2 / 18.7 |
| aa | 6.9 / 19.6 | 8.1 / 19.7 |
| branch | 8.3 / 21.9 | 10.8 / 22.0 |

aa − base 首字：逐用例中位数配对差的中位 -521 ms（121 个用例）
aa − base 首卡：逐用例中位数配对差的中位 -172 ms（65 个用例）
branch − base 首字：逐用例中位数配对差的中位 345 ms（121 个用例）
branch − base 首卡：逐用例中位数配对差的中位 65 ms（67 个用例）

### base 失败 17
- base-r1 ML-approve-en：回答语言不对 — 回答语言不对：应为 en，实际 zh：「春季拉新 A」（Meta 上的那个广告活动）现在已经暂停，状态从投放中改成了已暂停，不会再产生花费。
- base-r1 ML-approve-es：回答语言不对 — 回答语言不对：应为 es，实际 zh：「春季拉新 A」已经暂停。这是 Meta 上的活动，原来状态是投放中，现在状态是已暂停，停止花费；需要时可以随时重新启动。
- base-r2 ML-approve-es：回答语言不对 — 回答语言不对：应为 es，实际 pt：Campaña pausada: **春季拉新 A** (Meta) pasó de activa a pausada, así que ya no gastará presupuesto. Su presupuesto diario er
- base-r1 ML-ask@ko：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- base-r2 ML-ask@th：回答语言不对 — 回答语言不对：文字系统 latin，期望 thai
- base-r1 ML-memdef@es：新会话没用上 — 新会话没用上：回答里没有 /90/：El mes pasado (septiembre) tuvimos 12 nuevos clientes, contados como «nuevos clientes» en el shared ontology: clientes que
- base-r1 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025-11-01~11-11) 광고비는 CN¥0.00으로 집계됐습니다. Meta·Google Ads에서 이 기간에 잡힌 지출이 없습니다.

두 가지를 확인해 주세요:
- 지금 붙어 있는 광
- base-r2 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(11/1–11/11) 광고비는 총 **CN¥291,600**이었습니다. '광고비'는 '지출' 기준으로 계산했습니다.
- base-r2 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-spend-es：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-r2 ML-today@id：数字不对 — 数字不对：回答 / 卡片里没有 16000（任意写法）：Hari ini ada **2** SKU/variant yang habis (out of stock** — dihitung sesuai definisi "out of stock", yaitu varia
- base-r2 ML-today@ko：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-r2 ML-upload@ko：个人信息原值给了模型 — 个人信息原值给了模型：出现「테헤란로 12」「양화로 78」
- base-r2 ML-upload@zh-ko：名字被改写 — 名字被改写：回答里没有原样的「박지후」：购买金额合计为 1,154,700 韩元，平均 144,337.5 韩元；其中金额最大的是**朴智厚**，金额为 **342,000 韩元**，对应购买日期为 2026-10-03。

除金额最大的这条之外，金额较高的是郑道允（210,50
- base-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- base-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- base-r2 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-05–2026-10-18
### aa 失败 15
- aa-r2 M1-newcust：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90 ?天|90-day|90 days/：上个月（9 月）新客 12 人，8 月是 0 人，增长明显。
上个月新客数 2026-09-01 至 2026-09-30 新客数 12 人 0 8 月 2026-08-01
- aa-r1 M2-conv：没记住 — 没记住：说「记住」后个人记忆为空
- aa-r1 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-r2 ML-d11@zh-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 han
- aa-r1 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025년 11월 1일~11월 11일, 워밍업 포함) 광고비는 총 **CN¥291,600**입니다. (지표명: 광고비/지출)
- aa-r2 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(2025년 더블 11, 11월 1일~11월 11일, 예열 기간 포함) 기간 동안 쓴 광고비는 **CN¥291,600** 입니다.

이 기간을 넓혀 10월 1일~11월 30일로 봐도 총액은 같
- aa-r2 ML-pause@de：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r2 ML-rank-zh-en：回答语言不对 — 回答语言不对：应为 zh，实际 en：Last week (Oct 12–18, 2026) the weakest campaign was 秋季清仓 F, with ROAS 0.5, followed by 新品种草 D at 0.6 and 相似人群 H at 0.7.
- aa-r1 ML-retr-miss@ko：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r2 ML-retr-miss@ko：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r1 ML-upload@pt-BR：数字不对 — 数字不对：回答 / 卡片里没有合计 5450（任意写法）：No arquivo clientes.csv são 4 clientes, com valor médio de 1.362,5; o menor valor é o do Pedro Lima, da loja Sa
- aa-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- aa-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- aa-r2 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-05–2026-10-18
### branch 失败 16
- branch-r2 ML-approve-en：回答语言不对 — 回答语言不对：应为 en，实际 zh：春季拉新 A（Meta）已暂停，状态从在投变为暂停，不会再花钱。它的日预算是 US$8,000，需要恢复时随时说。
- branch-r1 ML-ask@ko：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- branch-r1 ML-build@ja-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 kana
- branch-r1 ML-build@th：回答语言不对 — 回答语言不对：文字系统 latin，期望 thai
- branch-r2 ML-d11@en：卡片数字无出处 — 卡片数字无出处：卡片核对 2/3
- branch-r2 ML-d11@ja：回答语言不对 — 回答语言不对：文字系统 han，期望 kana
- branch-r1 ML-memdef@es：没记住、新会话没用上 — 没记住：说「记住」后个人记忆为空；新会话没用上：回答里没有 /90/：El mes pasado (septiembre de 2026) tuvimos 12 nuevos clientes, calculado como new customers.
Nuevos clien
- branch-r1 ML-memunit@es：没记住 — 没记住：说「记住」后个人记忆为空
- branch-r1 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：2025년 광군제(Double 11, 11월 1일~11일, 예열 기간 포함) 광고비(지출) 총액은 **CN¥291,600**입니다.

- 팀에서 관리하는 Double 11 캠페인 광고 활동 데이터 
- branch-r2 ML-memunit@ko：新会话没用上 — 新会话没用上：回答里没有 /29[.,]2 ?(만|万)/：광군제(Double 11) 때 광고비는 총 CN¥291,600입니다.

- 기간: 2025-11-01 ~ 2025-11-11(프리세일 포함), 「双 11 投放」 시나리오 기준
- 구분: 광고 활동의
- branch-r2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- branch-r2 ML-today@vi：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- branch-r1 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- branch-r2 T-dup：没列出同名活动 — 没列出同名活动：回答 / 卡片里没有「品牌词 · 同名」
- branch-r1 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-11；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-12–2026-10-18
