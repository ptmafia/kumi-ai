| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 14/14 | 14/14 | 14/14 |
| 5 | 16/24 | 13/24 | 24/24 |
| 12 | 30/30 | 29/30 | 30/30 |
| 合计（正式轮 r1、r2） | 53/54 | 52/54 | 54/54 |
| 合计（含 T-rank-pause 加跑） | 60/68 | 56/68 | 68/68 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-pause | 30/30 | 29/30 | 30/30 |
| Q1-today | 2/2 | 2/2 | 2/2 |
| Q2-7days | 2/2 | 2/2 | 2/2 |
| Q3-rank | 2/2 | 2/2 | 2/2 |
| Q4-group | 2/2 | 2/2 | 2/2 |
| Q5-ambiguous | 2/2 | 2/2 | 2/2 |
| Q6-missing | 2/2 | 2/2 | 2/2 |
| T-rank-pause | 8/16 | 5/16 | 16/16 |
| TD-overview | 2/2 | 2/2 | 2/2 |
| TD-pause | 2/2 | 2/2 | 2/2 |
| 能力 5（W1–W3） | 6/6 | 6/6 | 6/6 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 0/30 | 1/30 | 0/30 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 2.9 / 8.8 | 6.2 / 8.8 |
| aa | 3.0 / 7.9 | 6.3 / 8.6 |
| branch | 4.1 / 9.5 | 6.9 / 8.3 |

aa − base 首字：逐用例中位数配对差的中位 83 ms（26 个用例）
aa − base 首卡：逐用例中位数配对差的中位 46 ms（5 个用例）
branch − base 首字：逐用例中位数配对差的中位 159 ms（26 个用例）
branch − base 首卡：逐用例中位数配对差的中位 110 ms（5 个用例）

### base 失败 8
- base-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：describe_ontology、set_task_title、compute_metric、show_card
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、resolve_entity、resolve_entity、resolve_entity、show_card
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base-rf T-rank-pause：确认卡重复 — 确认卡重复：出了 2 张确认卡
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- base-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
### aa 失败 12
- aa-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、query_objects、show_card
- aa-rf T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
### branch 失败 0
