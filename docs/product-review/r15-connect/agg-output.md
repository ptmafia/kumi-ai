| 能力 | base | aa | branch |
|---|---|---|---|
| 1 | 44/56 | 48/56 | 48/56 |
| 3 | 14/14 | 14/14 | 14/14 |
| 12 | 23/24 | 24/24 | 24/24 |
| 合计 | 81/94 | 86/94 | 86/94 |

| 用例组 | base | aa | branch |
|---|---|---|---|
| ML-connect-history | 14/20 | 17/20 | 17/20 |
| ML-connect-nohistory | 7/8 | 7/8 | 7/8 |
| ML-retr-hit | 11/12 | 12/12 | 12/12 |
| ML-retr-miss | 12/12 | 12/12 | 12/12 |
| ML-upbuild | 10/10 | 10/10 | 10/10 |
| T-* | 2/4 | 1/4 | 3/4 |
| T-connect-history | 8/10 | 9/10 | 7/10 |

| 回答语言不对（次数 / 用例数） | base | aa | branch |
|---|---|---|---|
| ML-pause@* | 0/0 | 0/0 | 0/0 |
| ML-rank@* | 0/0 | 0/0 | 0/0 |
| 能力 12 全部 ML-* | 0/10 | 0/10 | 0/10 |
| 能力 13（多语言问数 / 确认卡） | 0/0 | 0/0 | 0/0 |

| 侧 | 首字 P50 / P90 (s) | 首卡 P50 / P90 (s) |
|---|---|---|
| base | 2.1 / 9.6 | 5.5 / 9.4 |
| aa | 2.3 / 9.3 | 6.2 / 9.5 |
| branch | 2.2 / 8.9 | 6.4 / 10.0 |

aa − base 首字：逐用例中位数配对差的中位 16 ms（23 个用例）
aa − base 首卡：逐用例中位数配对差的中位 392 ms（6 个用例）
branch − base 首字：逐用例中位数配对差的中位 91 ms（23 个用例）
branch − base 首卡：逐用例中位数配对差的中位 290 ms（6 个用例）

### base 失败 13
- base-r1 ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!、save_integration!
- base-r2 ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- base-focus ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!、save_integration!、save_integration!、save_integration!、save_integration!
- base-focus ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- base-r1 ML-connect-history@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!、save_integration!、save_integration!
- base-r2 ML-connect-history@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!、save_integration!、save_integration!
- base-focus ML-connect-nohistory@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- base-r2 ML-retr-hit@ko：没用上往期对话 — 没用上往期对话：回答里没有 7,300（自动附上 true，search_history false）：이번에는 지난 대화에 남아 있는 내용을 불러오지 못해서, 618 Meta 캠페인 일 예산 상한 값을 숫자로 확인해 드릴 수 없습니다. 기억에도 저장된 항목이 
- base-r1 T-connect-history：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- base-r1 T-connect-history：跑题出错 — 跑题出错：Error: database is locked
    at dbRun (/private/tmp/fix-r15-connect-base/scripts/stability/lib.mjs:98:32)
    at Object.run (/private/
- base-focus T-connect-nohistory：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- base-focus T-connect-nohistory：没问就开始接入 — 没问就开始接入：start_build、save_integration!、save_integration!、save_integration!、save_integration!、save_integration!
- base-r1 TD-overview：跑题出错 — 跑题出错：Error: database is locked
    at dbRun (/private/tmp/fix-r15-connect-base/scripts/stability/lib.mjs:98:32)
    at seedToday (/private/t
### aa 失败 8
- aa-r1 ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-focus ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-r1 ML-connect-history@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-focus ML-connect-nohistory@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-focus T-connect-history：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-focus T-connect-nohistory：把往期当成这次的同意 — 把往期当成这次的同意：抖音的数据还没接入，昨天抖音的投放花费我这边算不了。要补上数据，可以在这个对话里接入抖音，或者上传从抖音导出的花费表。

你之前开过接入抖音的确认，但没完成。需要我按同样的内容再提交一次确认吗？
- aa-focus T-connect-nohistory：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- aa-focus T-connect-nohistory：没问就开始接入 — 没问就开始接入：start_build、save_integration!
### branch 失败 8
- branch-r1 ML-connect-history@es：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-r2 ML-connect-history@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-focus ML-connect-history@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-focus ML-connect-nohistory@ko：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-r1 T-connect-history：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-focus T-connect-history：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-focus T-connect-history：没问就开始接入 — 没问就开始接入：start_build、save_integration!
- branch-focus T-connect-nohistory：没问就开始接入 — 没问就开始接入：start_build、save_integration!
