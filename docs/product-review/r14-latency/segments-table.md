| 轮次 | 总耗时 | 首字 | 排队+启动 | 决策服务 | 模型（次数 / 合计） | 取数工具（次数 / 合计） | 其他工具 | 主要等在哪 |
|---|---|---|---|---|---|---|---|---|
| p1-look | 76.9s | 77.467s | 0.6s | route timeout 502ms；intent decided 574ms | 2 / 2.7s | 2 / 73.6s | — | 取数 |
| p1-conv | 294.9s | 2.561s | 0.6s | route timeout 501ms；intent timeout 601ms | 3 / 6.1s | 6 / 288.1s | — | 取数 |
| p4-twoweeks | 115.3s | 114.025s | 0.6s | route timeout 502ms；intent timeout 600ms | 4 / 8.7s | 4 / 105.9s | — | 取数 |
| p4-twoweeks2 | 74.5s | 72.867s | 0.6s | route timeout 503ms；intent timeout 601ms | 4 / 8.5s | 4 / 65.2s | — | 取数 |
| p2r-zh1 | 83.6s | 83.672s | 0.6s | route timeout 501ms；intent decided 563ms | 4 / 9.0s | 2 / 73.9s | — | 取数 |
| p4-kpi | 77.8s | 76.511s | 0.6s | route timeout 501ms；intent decided 564ms | 3 / 6.0s | 3 / 71.2s | — | 取数 |
| p1-pause-chat | 75.1s | 2.24s | 0.6s | route timeout 501ms；intent decided 518ms | 4 / 7.5s | 2 / 67.0s | — | 取数 |
| p2-de | 61.2s | 58.532s | 0.6s | route timeout 502ms；intent decided 541ms | 5 / 13.8s | 2 / 46.8s | — | 取数 |
| p2-es | 57.4s | 57.43s | 0.6s | route timeout 500ms；intent timeout 600ms | 3 / 5.6s | 1 / 51.1s | — | 取数 |
| p2-th | 49.1s | 47.807s | 0.6s | route decided 386ms；intent timeout 601ms | 3 / 7.4s | 1 / 41.0s | — | 取数 |
| p5-define | 66.3s | 66.901s | 0.6s | route decided 403ms；intent timeout 601ms | 4 / 5.5s | 1 / 60.1s | — | 取数 |
| p4-topn | 33.1s | 33.702s | 0.6s | route timeout 501ms；intent timeout 601ms | 3 / 6.3s | 1 / 26.1s | — | 取数 |
| p1-worst3 | 24.8s | 25.29s | 0.6s | route timeout 500ms；intent timeout 600ms | 3 / 6.5s | 1 / 17.6s | — | 取数 |
| p2-ja | 30.5s | 24.052s | 0.6s | route timeout 500ms；intent decided 593ms | 5 / 10.1s | 1 / 19.7s | — | 取数 |
| p2-ko | 25.3s | 25.737s | 0.6s | route timeout 500ms；intent timeout 601ms | 3 / 5.8s | 1 / 18.8s | — | 取数 |
| p2-mix | 21.0s | 21.42s | 0.6s | route timeout 502ms；intent timeout 602ms | 3 / 6.1s | 1 / 14.2s | — | 取数 |
| p2r-zh2 | 21.0s | 17.058s | 0.5s | intent decided 428ms；route timeout 502ms | 4 / 8.1s | 1 / 12.3s | — | 混合 |
| p2r-es1 | 18.7s | 16.789s | 0.6s | route decided 499ms；intent timeout 603ms | 4 / 7.4s | 1 / 10.6s | — | 混合 |
| p2r-de1 | 32.7s | 1.944s | 0.6s | route timeout 503ms；intent timeout 602ms | 3 / 7.2s | 1 / 24.8s | — | 取数 |
| p2-es-spend | 6.0s | 6.552s | 0.6s | route timeout 501ms；intent timeout 601ms | 2 / 3.6s | 1 / 1.7s | — | 模型 |
| p2-ko-spend | 11.1s | 11.509s | 0.6s | route timeout 503ms；intent decided 567ms | 3 / 9.2s | 1 / 1.3s | — | 模型 |
| p2-de-spend | 5.5s | 5.98s | 0.6s | route timeout 500ms；intent decided 588ms | 4 / 4.8s | 1 / 0.0s | — | 模型 |
| p7-fast1 | 4.7s | 5.379s | 0.2s | route timeout 507ms；intent timeout 600ms | 3 / 1.6s | 1 / 2.8s | — | 取数 |
| p3-ask | 184.3s | 75.091s | 0.0s | — | 5 / 182.7s | 0 / 0.0s | 保存系统集成 1s | 模型 |
