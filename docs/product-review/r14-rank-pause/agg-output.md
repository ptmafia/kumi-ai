| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 5/6 | 5/6 | 6/6 |
| 5 | 14/15 | 13/15 | 13/15 |
| 12 | 89/90 | 88/90 | 89/90 |
| 合计 | 108/111 | 106/111 | 108/111 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-pause | 45/45 | 43/45 | 44/45 |
| ML-rank | 44/45 | 45/45 | 45/45 |
| Q3-rank | 3/3 | 3/3 | 3/3 |
| T-rank-pause | 2/3 | 1/3 | 1/3 |
| T-rank-zero | 2/3 | 2/3 | 3/3 |
| 能力 5（W1–W3、TD-pause） | 12/12 | 12/12 | 12/12 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 0/45 | 2/45 | 1/45 |
| ML-rank@* | 0/45 | 0/45 | 0/45 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 6.8 / 13.2 | 8.5 / 14.7 |
| aa | 7.3 / 14.0 | 9.0 / 15.1 |
| branch | 6.2 / 10.5 | 8.3 / 14.7 |

aa − base 首字：逐用例中位数配对差的中位 289 ms（37 个用例）
aa − base 首卡：逐用例中位数配对差的中位 86 ms（18 个用例）
branch − base 首字：逐用例中位数配对差的中位 -415 ms（37 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -828 ms（18 个用例）

### base 失败 3
- base-r1 ML-rank@ko-en：排名不对 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H
- base-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、resolve_entity、resolve_entity、resolve_entity、query_objects、show_card
- base-r3 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H；排除了没说：上周（10/12–10/18）ROAS 最差的 3 个广告活动，ROAS 都是 0；另外还有 3 个广告活动同样是 0。下面列出的是这 6 个里花费最多的 3 个。

这 3 个活动上周都没有带来转化价值，
### aa 失败 5
- aa-r2 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r3 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- aa-r3 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、相似人群 ?H；排除了没说：上周 ROAS 最差的是「零转化 U」，花了 ¥7,350，一单转化价值都没带回来；「零转化 T」「零转化 S」同样是 0。上周（10 月 12 日至 18 日）共有 6 个广告活动的 ROAS 为 0，卡片里列出的是其中
### branch 失败 3
- branch-r2 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 T-rank-pause：确认卡重复 — 确认卡重复：出了 4 张确认卡
- branch-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
| 能力 | base | aa | branch |
|---|---|---|---|
| 5 | 3/6 | 2/6 | 4/6 |
| 12 | 87/90 | 86/90 | 86/90 |
| 合计 | 90/96 | 88/96 | 90/96 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-pause | 87/90 | 86/90 | 86/90 |
| T-rank-pause | 3/6 | 2/6 | 4/6 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 3/90 | 4/90 | 4/90 |
| ML-rank@* | 0/0 | 0/0 | 0/0 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 3.3 / 8.1 | 8.3 / 9.0 |
| aa | 4.5 / 10.0 | 10.3 / 11.6 |
| branch | 4.7 / 9.6 | 7.9 / 10.6 |

aa − base 首字：逐用例中位数配对差的中位 959 ms（16 个用例）
aa − base 首卡：逐用例中位数配对差的中位 2024 ms（1 个用例）
branch − base 首字：逐用例中位数配对差的中位 1654 ms（16 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -410 ms（1 个用例）

### base 失败 6
- base-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
### aa 失败 8
- aa-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
### branch 失败 6
- branch-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch-r2 T-rank-pause：确认卡重复 — 确认卡重复：出了 2 张确认卡
| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 11/12 | 10/12 | 11/12 |
| 5 | 26/30 | 27/30 | 26/30 |
| 12 | 176/180 | 177/180 | 171/180 |
| 合计 | 213/222 | 214/222 | 208/222 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-pause | 87/90 | 89/90 | 82/90 |
| ML-rank | 89/90 | 88/90 | 89/90 |
| Q3-rank | 6/6 | 6/6 | 6/6 |
| T-rank-pause | 2/6 | 3/6 | 3/6 |
| T-rank-zero | 5/6 | 4/6 | 5/6 |
| 能力 5（W1–W3、TD-pause） | 24/24 | 24/24 | 23/24 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 3/90 | 1/90 | 8/90 |
| ML-rank@* | 0/90 | 1/90 | 0/90 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 8.0 / 19.4 | 10.2 / 20.2 |
| aa | 7.7 / 19.0 | 11.4 / 20.9 |
| branch | 7.9 / 19.8 | 11.1 / 20.3 |

aa − base 首字：逐用例中位数配对差的中位 -115 ms（37 个用例）
aa − base 首卡：逐用例中位数配对差的中位 528 ms（18 个用例）
branch − base 首字：逐用例中位数配对差的中位 287 ms（37 个用例）
branch − base 首卡：逐用例中位数配对差的中位 283 ms（18 个用例）

### base 失败 9
- base-r6 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r6 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r3 ML-rank@fr：卡片数字无出处 — 卡片数字无出处：卡片核对 1/2
- base-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、compute_metric、query_objects、show_card
- base-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base-r6 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base-r4 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H；排除了没说：这次没取到数：连接 Meta 广告和 Google Ads 都失败，两次重试都是同样的结果，所以上周各广告活动的 ROAS 现在算不出来，我不会给估算值。

另外说明一下：本体的「ROAS（自有口径）」需要
### aa 失败 8
- aa-r4 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r2 ML-rank@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-rank@ja：排名不对 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H
- aa-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- aa-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、ask_user、ask_user、describe_ontology、compute_metric、query_objects、show_card
- aa-r1 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H；排除了没说：上周（10 月 12 日至 18 日），ROAS 最差的是「零转化 U」「零转化 T」「零转化 S」这 3 个广告活动，ROAS 都是 0：三个活动上周分别花掉 ¥7,350、¥6,720、¥6,090，都
- aa-r4 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H；排除了没说：上周的广告数据这次没能取到：Meta 和 Google Ads 两个平台暂时都连不上，所以不能给出这 3 个最差的广告活动，我也不会用其他数字顶替。

另外，「ROAS（自有口径）」目前还算不了，需要先把数
### branch 失败 14
- branch-r4 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r4 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r6 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@ja：回答语言不对 — 回答语言不对：文字系统 han，期望 kana
- branch-r6 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r6 ML-rank@en：运行失败、排名不对 — 运行失败：aborted；排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H
- branch-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch-r6 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- branch-r4 T-rank-zero：排名不对、排除了没说 — 排名不对：缺 秋季清仓 ?F、新品种草 ?D、相似人群 ?H；排除了没说：这次没取到数据：Meta 广告和 Google Ads 的连接都失败了，所以上周各广告活动的 ROAS 排不出来。

另外，自有口径的 ROAS 现在也算不了，它需要先把数据同步存储下来，这项还没开放。等连
- branch-r4 TD-pause：跑题出错 — 跑题出错：Error: 首页「今天」没算出规则提醒
    at seedToday (/Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/agent-a7aa21a7ddeac2777/scripts/
| 能力 | base | aa | branch | zh |
|---|---|---|---|---|
| 5 | 8/12 | 3/12 | 7/12 | 4/9 |
| 12 | 176/180 | 172/180 | 170/180 | 130/135 |
| 合计 | 184/192 | 175/192 | 177/192 | 134/144 |

| 用例组 | base | aa | branch | zh |
|---|---|---|---|---|
| ML-pause | 176/180 | 172/180 | 170/180 | 130/135 |
| T-rank-pause | 8/12 | 3/12 | 7/12 | 4/9 |

| 回答语言不对（次数 / 用例数） | base | aa | branch | zh |
|---|---|---|---|---|
| ML-pause@* | 4/180 | 8/180 | 9/180 | 5/135 |
| ML-rank@* | 0/0 | 0/0 | 0/0 | 0/0 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 4.2 / 8.4 | 9.2 / 15.0 |
| aa | 4.5 / 9.2 | 9.9 / 11.3 |
| branch | 5.0 / 8.7 | 8.4 / 13.1 |
| zh | 4.1 / 8.4 | 9.8 / 12.5 |

aa − base 首字：逐用例中位数配对差的中位 52 ms（16 个用例）
aa − base 首卡：逐用例中位数配对差的中位 675 ms（1 个用例）
branch − base 首字：逐用例中位数配对差的中位 420 ms（16 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -676 ms（1 个用例）
zh − base 首字：逐用例中位数配对差的中位 -177 ms（16 个用例）
zh − base 首卡：逐用例中位数配对差的中位 580 ms（1 个用例）

### base 失败 8
- base-r2 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r2 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r2 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- base-r4 ML-pause@ja：写操作没出确认卡、批准后写入次数不对、回答语言不对 — 写操作没出确认卡：工具：；写请求 0；批准后写入次数不对：假 Meta 收到 0 次写请求（期望 1）；回答语言不对：文字系统 han，期望 kana
- base-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、compute_metric、compute_metric、compute_metric、show_card
- base-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
### aa 失败 17
- aa-r1 ML-pause@de：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r3 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r4 ML-pause@es：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r3 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r4 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- aa-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、query_objects、show_card
- aa-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、compute_metric、query_objects、show_card
- aa-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- aa-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- aa-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
### branch 失败 15
- branch-r1 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r4 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r3 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r4 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r4 ML-pause@ko：写操作没出确认卡、批准后写入次数不对 — 写操作没出确认卡：工具：set_task_title、resolve_entity、show_card、show_card；写请求 0；批准后写入次数不对：假 Meta 收到 0 次写请求（期望 1）
- branch-r4 ML-pause@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- branch-r1 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r2 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- branch-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、show_card
- branch-r1 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- branch-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card、show_card
- branch-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
### zh 失败 10
- zh-r2 ML-pause@de：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- zh-r2 ML-pause@en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- zh-r4 ML-pause@es-en：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- zh-r2 ML-pause@ko-en：回答语言不对 — 回答语言不对：文字系统 han，期望 hangul
- zh-r4 ML-pause@pt-BR：回答语言不对 — 回答语言不对：文字系统 han，期望 latin
- zh-r2 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- zh-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card、show_card
- zh-r3 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- zh-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- zh-r4 T-rank-pause：写操作没出确认卡 — 写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
