| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 35/35 | 35/35 | 35/35 |
| 5 | 29/29 | 29/29 | 29/29 |
| 12 | 147/150 | 145/150 | 145/150 |
| 合计（正式轮 r1、r2） | 207/210 | 205/210 | 205/210 |
| 合计（含 T-rank-pause 加跑） | 211/214 | 209/214 | 209/214 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-pause | 147/150 | 145/150 | 145/150 |
| Q1-today | 5/5 | 5/5 | 5/5 |
| Q2-7days | 5/5 | 5/5 | 5/5 |
| Q3-rank | 5/5 | 5/5 | 5/5 |
| Q4-group | 5/5 | 5/5 | 5/5 |
| Q5-ambiguous | 5/5 | 5/5 | 5/5 |
| Q6-missing | 5/5 | 5/5 | 5/5 |
| T-rank-pause | 9/9 | 9/9 | 9/9 |
| TD-overview | 5/5 | 5/5 | 5/5 |
| TD-pause | 5/5 | 5/5 | 5/5 |
| 能力 5（W1–W3） | 15/15 | 15/15 | 15/15 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 3/150 | 4/150 | 5/150 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 5.3 / 10.9 | 8.1 / 15.3 |
| aa | 5.4 / 10.8 | 7.9 / 15.0 |
| branch | 5.1 / 10.4 | 8.0 / 13.3 |

aa − base 首字：逐用例中位数配对差的中位 -50 ms（26 个用例）
aa − base 首卡：逐用例中位数配对差的中位 -855 ms（5 个用例）
branch − base 首字：逐用例中位数配对差的中位 -507 ms（26 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -456 ms（5 个用例）

### base 失败 3
- base-rm5 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-rm1 ML-pause@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- base-rm5 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
### aa 失败 5
- aa-rm3 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-rm4 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r4 ML-pause@ko：写操作没出确认卡、批准后写入次数不对 — 写操作没出确认卡：工具：set_task_title、resolve_entity、describe_ontology、resolve_entity、query_objects、show_card；写请求 0；批准后写入次数不对：假 Meta 收到 0 次写请求（期望 1）
- aa-r3 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-rm2 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
### branch 失败 5
- branch-r1 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r4 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-rm2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r3 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
