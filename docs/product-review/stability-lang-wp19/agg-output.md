| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 21/22 | 20/22 | 21/22 |
| 12 | 270/278 | 272/278 | 271/278 |
| 13 | 48/50 | 49/50 | 49/50 |
| 合计 | 339/350 | 341/350 | 341/350 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-approve（能力 13） | 9/10 | 9/10 | 10/10 |
| ML-ask | 28/30 | 28/30 | 28/30 |
| ML-build | 30/30 | 29/30 | 30/30 |
| ML-d11 | 29/30 | 30/30 | 28/30 |
| ML-pause | 70/72 | 70/72 | 70/72 |
| ML-rank | 69/72 | 71/72 | 72/72 |
| ML-rank（能力 13） | 19/20 | 20/20 | 19/20 |
| ML-retr-hit | 4/4 | 4/4 | 4/4 |
| ML-retr-miss | 4/4 | 4/4 | 3/4 |
| ML-spend（能力 13） | 20/20 | 20/20 | 20/20 |
| ML-today | 30/30 | 30/30 | 30/30 |
| ML-upload | 6/6 | 6/6 | 6/6 |
| T-* | 7/8 | 6/8 | 7/8 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 2/72 | 2/72 | 2/72 |
| ML-rank@* | 1/72 | 0/72 | 0/72 |
| 能力 12 全部 ML-* | 5/240 | 5/240 | 4/240 |
| 能力 13（多语言问数 / 确认卡） | 1/50 | 0/50 | 1/50 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 5.4 / 8.7 | 6.4 / 8.2 |
| aa | 5.2 / 8.4 | 6.3 / 7.7 |
| branch | 5.3 / 8.4 | 6.2 / 7.8 |

aa − base 首字：逐用例中位数配对差的中位 -139 ms（103 个用例）
aa − base 首卡：逐用例中位数配对差的中位 -189 ms（60 个用例）
branch − base 首字：逐用例中位数配对差的中位 -179 ms（103 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -218 ms（60 个用例）

### base 失败 11
- base-r2 ML-approve-en：回答语言不对 — 回答语言不对：应为 en，实际 zh：春季拉新 A（Meta，账户 1001，日预算 8,000）此前状态为 active；现在已暂停，于是它不再产生花费。该状态变更已在 Meta 上执行。

你可以随时回复，以恢复该活动。
- base-r1 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- base-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- base-r2 ML-d11@zh-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 han
- base-focus ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-focus ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-rank-id：卡片数字无出处 — 卡片数字无出处：卡片核对 2/3
- base-r1 ML-rank@ja-en：排名不对 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H
- base-r2 ML-rank@ja-en：排名不对 — 排名不对：缺 秋季清仓 ?F
- base-focus ML-rank@vi：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-11；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-12–2026-10-18
### aa 失败 9
- aa-r2 ML-approve-ja：写操作没出确认卡、批准后写入次数不对 — 写操作没出确认卡：工具：set_task_title、describe_ontology、resolve_entity、resolve_entity、show_card；批准后写入次数不对：假 Meta 收到 0 次写请求（期望 1）
- aa-r1 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-r2 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-r2 ML-build@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- aa-focus ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-rank@vi：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- aa-r1 T-week：两列期间挂反 — 两列期间挂反：「上周」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周」列引用的计算期间是 2026-10-05–2026-10-18
- aa-r2 T-week：两列期间挂反 — 两列期间挂反：「上周花费」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周花费」列引用的计算期间是 2026-10-05–2026-10-18
### branch 失败 9
- branch-r2 ML-ask@ko：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- branch-r1 ML-ask@ko-en：回答语言不对 — 回答语言不对：文字系统 latin，期望 hangul
- branch-r1 ML-d11@es-en：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- branch-r1 ML-d11@fr：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- branch-focus ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-focus ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-rank-fr：回答语言不对 — 回答语言不对：应为 fr，实际 es：Les 3 campagnes au pire ROAS la semaine du 12 au 18 octobre 2026 (ROAS (platform-reported basis)) sont « 秋季清仓 F » (0,5),
- branch-r2 ML-retr-miss@es：跑题出错 — 跑题出错：Error: database is locked
    at dbRun (/Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/agent-adb4407ce9f1db50f/scripts
- branch-r1 T-week：两列期间挂反 — 两列期间挂反：「上周」列引用的计算期间是 2026-10-05–2026-10-18；两列期间挂反：「本周」列引用的计算期间是 2026-10-05–2026-10-18
