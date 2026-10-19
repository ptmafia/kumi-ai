| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 80/84 | 77/84 | 78/84 |
| 12 | 18/18 | 18/18 | 18/18 |
| 合计 | 98/102 | 95/102 | 96/102 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-card | 18/18 | 18/18 | 18/18 |
| T-* | 38/42 | 35/42 | 37/42 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 0/0 | 0/0 | 0/0 |
| ML-rank@* | 0/0 | 0/0 | 0/0 |
| 能力 12 全部 ML-* | 0/18 | 0/18 | 0/18 |
| 能力 13（多语言问数 / 确认卡） | 0/0 | 0/0 | 0/0 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 9.9 / 17.8 | 10.3 / 15.5 |
| aa | 9.8 / 21.2 | 10.1 / 19.8 |
| branch | 8.7 / 17.3 | 8.9 / 14.3 |

aa − base 首字：逐用例中位数配对差的中位 -132 ms（16 个用例）
aa − base 首卡：逐用例中位数配对差的中位 -20 ms（14 个用例）
branch − base 首字：逐用例中位数配对差的中位 114 ms（16 个用例）
branch − base 首卡：逐用例中位数配对差的中位 -430 ms（14 个用例）

### base 失败 4
- base-r2 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r4 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r5 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- base-r6 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
### aa 失败 7
- aa-r5 T-claims-spend：卡片数字无出处 — 卡片数字无出处：卡片核对 2/3
- aa-r1 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r2 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r3 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r4 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r5 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- aa-r5 T-weektotal：没出卡片 — 没出卡片：
### branch 失败 6
- branch-r1 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r2 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r3 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r4 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r6 T-weekpair：没触发 — 没触发：表格里没有按星期几引用按天结果的格子
- branch-r4 TD-overview：跑题出错 — 跑题出错：Error: database is locked
    at dbRun (/Users/nathan/Downloads/pi-agent-studio-local/.claude/worktrees/agent-a940077d3d328e5bf/scripts
