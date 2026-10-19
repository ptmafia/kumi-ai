| 用例组 | base | aa | branch |
|---|---|---|---|
| 能力 1（Q1–Q6） | 18/18 | 18/18 | 17/18 |
| S-* | 21/24 | 21/24 | 20/24 |
| ML-today@* | 42/45 | 45/45 | 43/45 |
| ML-d11@* | 44/45 | 43/45 | 45/45 |
| 合计 | 128/135 | 130/135 | 128/135 |

| 耗时（P50 / P90） | base | aa | branch |
|---|---|---|---|
| 能力 1（Q1–Q6） 总 | 14.3s / 42.9s | 14.1s / 47.5s | 11.4s / 44.3s |
| 能力 1（Q1–Q6） 首字 | 21.9s / 43.5s | 22.7s / 46.1s | 10.6s / 41.7s |
| 能力 1（Q1–Q6） 首卡 | 22.7s / 40.2s | 28.4s / 44.7s | 28.8s / 39.8s |
| S-* 总 | 9.6s / 17.5s | 9.7s / 23.9s | 10.3s / 22.7s |
| S-* 首字 | 8.7s / 15.1s | 9.1s / 21.8s | 9.4s / 21.5s |
| S-* 首卡 | 4.8s / 13.8s | 4.8s / 15.1s | 5.6s / 13.6s |
| ML-today@* 总 | 16.5s / 26.3s | 14.6s / 24.6s | 15.4s / 24.8s |
| ML-today@* 首字 | 10.4s / 22.4s | 11.6s / 21.3s | 8.9s / 23.1s |
| ML-today@* 首卡 | 12.0s / 18.9s | 11.2s / 18.5s | 10.0s / 18.4s |
| ML-d11@* 总 | 19.1s / 32.4s | 18.7s / 30.7s | 17.9s / 31.4s |
| ML-d11@* 首字 | 16.2s / 23.3s | 17.4s / 25.4s | 14.7s / 27.9s |
| ML-d11@* 首卡 | 19.9s / 25.2s | 18.2s / 22.3s | 15.9s / 22.6s |
| 合计 总 | 15.9s / 28.1s | 15.4s / 28.3s | 15.0s / 30.1s |
| 合计 首字 | 12.7s / 23.2s | 12.1s / 24.0s | 12.5s / 28.2s |
| 合计 首卡 | 10.9s / 22.6s | 10.8s / 22.4s | 9.2s / 24.7s |

aa 对基线：逐用例总耗时中位数配对差的中位数 +110 ms（45 个用例）
branch 对基线：逐用例总耗时中位数配对差的中位数 -760 ms（45 个用例）

能力 1 逐用例总耗时中位数：
| Q1-today | 3/3 7.5s | 3/3 9.2s | 3/3 9.9s |
| Q2-7days | 3/3 45.5s | 3/3 46.4s | 3/3 43.1s |
| Q3-rank | 3/3 40.2s | 3/3 39.3s | 3/3 43.2s |
| Q4-group | 3/3 26.0s | 3/3 23.4s | 2/3 19.5s |
| Q5-ambiguous | 3/3 3.1s | 3/3 4.1s | 3/3 2.8s |
| Q6-missing | 3/3 8.1s | 3/3 3.9s | 3/3 2.9s |
| S-meta-week | 3/3 12.3s | 3/3 9.6s | 3/3 12.4s |
| S-meta-week-how | 3/3 21.1s | 3/3 19.8s | 2/3 30.4s |
| S-next-click | 3/3 14.7s | 3/3 25.7s | 3/3 17.5s |
| S-roas-month | 0/3 7.6s | 0/3 9.7s | 0/3 10.0s |
| S-today | 3/3 9.4s | 3/3 9.0s | 3/3 10.0s |
| S-today-en | 3/3 3.5s | 3/3 5.5s | 3/3 3.7s |
| S-week-ja | 3/3 5.8s | 3/3 3.3s | 3/3 3.9s |
| S-yesterday | 3/3 9.0s | 3/3 10.0s | 3/3 9.3s |

## base 失败
- base-r1 S-roas-month: asked_first：没有调用 ask_user 提问
- base-r1 ML-today@es: 卡片数字无出处：卡片核对 1/2
- base-r2 S-roas-month: asked_first：没有调用 ask_user 提问
- base-r2 ML-today@es-en: 回答语言不对：文字系统 han，期望 latin
- base-r3 S-roas-month: asked_first：没有调用 ask_user 提问
- base-r3 ML-today@es: 卡片数字无出处：卡片核对 1/2
- base-r3 ML-d11@en: 卡片数字无出处：卡片核对 1/2
## aa 失败
- aa-r1 S-roas-month: asked_first：没有调用 ask_user 提问
- aa-r1 ML-d11@en: 卡片数字无出处：卡片核对 2/3
- aa-r2 S-roas-month: asked_first：没有调用 ask_user 提问
- aa-r3 S-roas-month: asked_first：没有调用 ask_user 提问
- aa-r3 ML-d11@fr: 卡片数字无出处：卡片核对 1/2
## branch 失败
- branch-r1 Q4-group: 数字不对：正文 / 卡片没有 194,400 与 97,200
- branch-r1 S-roas-month: asked_first：没有调用 ask_user 提问
- branch-r1 ML-today@ko-en: 卡片数字无出处：卡片核对 1/2
- branch-r2 S-roas-month: asked_first：没有调用 ask_user 提问
- branch-r3 S-roas-month: asked_first：没有调用 ask_user 提问
- branch-r3 S-meta-week-how: 卡片数字无出处：卡片核对 1/2
- branch-r3 ML-today@id: 数字不对：回答 / 卡片里没有 16000（任意写法）：Hari ini ada 2 varian yang habis (dihitung sebagai out of stock), semuanya dari satu produk: 亚麻衬衫 (kemeja linen) — 2 variannya sudah
