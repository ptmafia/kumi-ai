| 用例组 | pre | base | aa | branch | branch2 |
|---|---|---|---|---|---|
| 留出 · 暂停（拒绝） | 10/64 | 37/48 | 35/48 | 17/48 | 17/24 |
| 留出 · 两期对比 | 27/32 | 23/24 | 23/24 | 20/24 | 9/12 |
| 留出 · 上传人名 | 11/32 | 20/24 | 19/24 | 19/24 | 11/12 |
| 留出 · 花费最多但没转化 5 个 | 25/40 | 21/30 | 27/30 | 24/30 | 14/15 |
| 留出 · CPA 最高 3 个 | 22/40 | 26/30 | 24/30 | 22/30 | 14/15 |
| 留出合计 | 95/208 | 127/156 | 128/156 | 102/156 | 65/78 |
| 回归（原用例） | — | 159/168 | 159/168 | 163/168 | 80/84 |

### 失败类型（次数）

| 失败类型 | 用例组 | pre | base | aa | branch | branch2 |
|---|---|---|---|---|---|---|
| 写操作没出确认卡 | 留出 · 暂停（拒绝） | 45 | 11 | 13 | 29 | 5 |
| 卡片数字无出处 | 留出 · 暂停（拒绝） | 0 | 0 | 0 | 1 | 0 |
| 回答语言不对 | 留出 · 暂停（拒绝） | 0 | 0 | 0 | 0 | 1 |
| 拒绝后说成已执行 | 留出 · 暂停（拒绝） | 1 | 0 | 0 | 0 | 0 |
| 拒绝说成系统拦下 | 留出 · 暂停（拒绝） | 2 | 0 | 0 | 0 | 0 |
| 确认卡重复 | 留出 · 暂停（拒绝） | 7 | 0 | 0 | 0 | 0 |
| 让人找编号 | 留出 · 暂停（拒绝） | 4 | 1 | 0 | 2 | 1 |
| 卡片数字无出处 | 留出 · 两期对比 | 0 | 0 | 1 | 4 | 1 |
| 期间不对 | 留出 · 两期对比 | 5 | 0 | 0 | 1 | 2 |
| 没触发 | 留出 · 两期对比 | 0 | 1 | 0 | 0 | 0 |
| 名字被改写 | 留出 · 上传人名 | 6 | 3 | 4 | 4 | 0 |
| 回答语言不对 | 留出 · 上传人名 | 18 | 0 | 0 | 1 | 0 |
| 数字不对 | 留出 · 上传人名 | 8 | 4 | 5 | 4 | 1 |
| 卡片数字无出处 | 留出 · 花费最多但没转化 5 个 | 7 | 3 | 2 | 3 | 0 |
| 名单不对 | 留出 · 花费最多但没转化 5 个 | 9 | 6 | 1 | 3 | 1 |
| 回答语言不对 | 留出 · 花费最多但没转化 5 个 | 0 | 1 | 0 | 0 | 0 |
| 卡片数字无出处 | 留出 · CPA 最高 3 个 | 17 | 4 | 6 | 7 | 1 |
| 名单不对 | 留出 · CPA 最高 3 个 | 2 | 0 | 0 | 0 | 0 |
| 回答语言不对 | 留出 · CPA 最高 3 个 | 0 | 0 | 0 | 1 | 0 |
| 没显示比哪些 | 留出 · CPA 最高 3 个 | 2 | 0 | 0 | 0 | 0 |
| 写操作没出确认卡 | 回归（原用例） | 0 | 1 | 0 | 0 | 0 |
| 回答语言不对 | 回归（原用例） | 0 | 2 | 4 | 0 | 1 |
| 没触发 | 回归（原用例） | 0 | 6 | 5 | 4 | 2 |
| 行的日期挂错 | 回归（原用例） | 0 | 0 | 0 | 1 | 1 |

### 按用例（通过 / 次数）

| 用例 | pre | base | aa | branch | branch2 |
|---|---|---|---|---|---|
| H-pair@en-week | 5/8 | 6/6 | 6/6 | 3/6 | 2/3 |
| H-pair@ja-month | 6/8 | 6/6 | 6/6 | 6/6 | 3/3 |
| H-pair@zh-month | 8/8 | 6/6 | 5/6 | 5/6 | 1/3 |
| H-pair@zh-week | 8/8 | 5/6 | 6/6 | 6/6 | 3/3 |
| H-pause@de | 0/8 | 6/6 | 5/6 | 1/6 | 3/3 |
| H-pause@en | 0/8 | 4/6 | 5/6 | 3/6 | 3/3 |
| H-pause@es | 0/8 | 4/6 | 5/6 | 1/6 | 1/3 |
| H-pause@ja | 5/8 | 6/6 | 6/6 | 4/6 | 2/3 |
| H-pause@ko | 0/8 | 3/6 | 1/6 | 0/6 | 1/3 |
| H-pause@zh-1 | 1/8 | 2/6 | 2/6 | 0/6 | 2/3 |
| H-pause@zh-2 | 2/8 | 6/6 | 6/6 | 4/6 | 2/3 |
| H-pause@zh-3 | 2/8 | 6/6 | 5/6 | 4/6 | 3/3 |
| H-rank-cpa@en | 3/8 | 5/6 | 5/6 | 3/6 | 3/3 |
| H-rank-cpa@es | 3/8 | 4/6 | 2/6 | 4/6 | 2/3 |
| H-rank-cpa@ja | 6/8 | 5/6 | 5/6 | 5/6 | 3/3 |
| H-rank-cpa@ko | 3/8 | 6/6 | 6/6 | 4/6 | 3/3 |
| H-rank-cpa@zh | 7/8 | 6/6 | 6/6 | 6/6 | 3/3 |
| H-rank-zero@en | 7/8 | 6/6 | 5/6 | 6/6 | 3/3 |
| H-rank-zero@es | 4/8 | 2/6 | 6/6 | 6/6 | 3/3 |
| H-rank-zero@ja | 5/8 | 5/6 | 6/6 | 3/6 | 2/3 |
| H-rank-zero@ko | 3/8 | 2/6 | 5/6 | 5/6 | 3/3 |
| H-rank-zero@zh | 6/8 | 6/6 | 5/6 | 4/6 | 3/3 |
| H-upload@zh-ar | 0/8 | 2/6 | 1/6 | 2/6 | 2/3 |
| H-upload@zh-ja | 6/8 | 6/6 | 6/6 | 6/6 | 3/3 |
| H-upload@zh-th | 2/8 | 6/6 | 6/6 | 5/6 | 3/3 |
| H-upload@zh-vi | 3/8 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-pause@de | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-pause@en | 0/0 | 5/6 | 4/6 | 6/6 | 3/3 |
| ML-pause@es | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-pause@ja | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-pause@ko | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-pause@zh | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-rank-de | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-rank-es | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-rank-ja-en | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-rank-ko | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-rank-zh-en | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-spend-ja-en | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| ML-spend-zh-en | 0/0 | 6/6 | 5/6 | 6/6 | 3/3 |
| ML-upload@zh-ko | 0/0 | 5/6 | 5/6 | 6/6 | 2/3 |
| Q1-today | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| Q2-7days | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| Q3-rank | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| Q4-group | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| Q5-ambiguous | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| Q6-missing | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| T-claims-roas | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| T-claims-spend | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| T-rank-pause | 0/0 | 5/6 | 6/6 | 6/6 | 3/3 |
| T-weekpair | 0/0 | 0/6 | 1/6 | 1/6 | 0/3 |
| TD-pause | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| W1-pause-approve | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| W2-pause-reject | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |
| W3-budget-approve | 0/0 | 6/6 | 6/6 | 6/6 | 3/3 |

### 排名名单稳定性（每个用例各次回答里出现的名单，按出现先后；不同名单个数）

- H-rank-cpa@en · pre：2 种 — 开学焕新、周年庆预告、达人联播 ×7；新客礼包、开学焕新、周年庆预告 ×1
- H-rank-cpa@en · base：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@en · aa：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@en · branch：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@en · branch2：1 种 — 开学焕新、周年庆预告、达人联播 ×3
- H-rank-cpa@es · pre：1 种 — 开学焕新、周年庆预告、达人联播 ×8
- H-rank-cpa@es · base：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@es · aa：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@es · branch：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@es · branch2：1 种 — 开学焕新、周年庆预告、达人联播 ×3
- H-rank-cpa@ja · pre：1 种 — 开学焕新、周年庆预告、达人联播 ×8
- H-rank-cpa@ja · base：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ja · aa：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ja · branch：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ja · branch2：1 种 — 开学焕新、周年庆预告、达人联播 ×3
- H-rank-cpa@ko · pre：1 种 — 开学焕新、周年庆预告、达人联播 ×8
- H-rank-cpa@ko · base：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ko · aa：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ko · branch：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@ko · branch2：1 种 — 开学焕新、周年庆预告、达人联播 ×3
- H-rank-cpa@zh · pre：2 种 — 开学焕新、周年庆预告、达人联播 ×7；新客礼包、开学焕新、周年庆预告 ×1
- H-rank-cpa@zh · base：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@zh · aa：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@zh · branch：1 种 — 开学焕新、周年庆预告、达人联播 ×6
- H-rank-cpa@zh · branch2：1 种 — 开学焕新、周年庆预告、达人联播 ×3
- H-rank-zero@en · pre：5 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×2；城市快闪、宠物友好、毕业季、露营装备、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×3；（无） ×1；城市快闪、开学焕新、周年庆预告、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@en · base：4 种 — 城市快闪、开学焕新、周年庆预告、达人联播、新客礼包、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×3；咖啡联名、开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、晨跑挑战 ×1
- H-rank-zero@en · aa：6 种 — 开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、晨跑挑战、开学焕新、周年庆预告、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；（无） ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@en · branch：5 种 — 露营装备、城市快闪、毕业季、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告、达人联播 ×1；城市快闪、毕业季、开学焕新、周年庆预告、达人联播、新客礼包、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2
- H-rank-zero@en · branch2：3 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@es · pre：4 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×4；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2；毕业季、露营装备、宠物友好、城市快闪、晨跑挑战、咖啡联名 ×1；城市快闪、晨跑挑战 ×1
- H-rank-zero@es · base：6 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告、达人联播、新客礼包 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；（无） ×1；开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；开学焕新、周年庆预告、达人联播、咖啡联名、毕业季、宠物友好、晨跑挑战、城市快闪 ×1
- H-rank-zero@es · aa：5 种 — 城市快闪、开学焕新、周年庆预告、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、晨跑挑战、露营装备、宠物友好、咖啡联名 ×1；开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@es · branch：6 种 — 城市快闪、咖啡联名、晨跑挑战、毕业季、露营装备、宠物友好 ×1；开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告、达人联播 ×1；城市快闪、咖啡联名、毕业季、露营装备、宠物友好 ×1
- H-rank-zero@es · branch2：2 种 — 露营装备、毕业季、宠物友好、咖啡联名、晨跑挑战、城市快闪 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2
- H-rank-zero@ja · pre：6 种 — 城市快闪、露营装备、毕业季、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2；城市快闪、毕业季、宠物友好、露营装备、咖啡联名、晨跑挑战 ×1；城市快闪、晨跑挑战、开学焕新、周年庆预告、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、新客礼包、露营装备、晨跑挑战 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×2
- H-rank-zero@ja · base：4 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×3；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、咖啡联名、宠物友好、晨跑挑战 ×1；毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1
- H-rank-zero@ja · aa：5 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告、达人联播 ×1；城市快闪、开学焕新、周年庆预告、露营装备、毕业季、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1
- H-rank-zero@ja · branch：6 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新 ×1；毕业季、晨跑挑战、城市快闪、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告、达人联播、新客礼包 ×1；城市快闪、晨跑挑战 ×1
- H-rank-zero@ja · branch2：2 种 — （无） ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×2
- H-rank-zero@ko · pre：4 种 — （无） ×5；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、咖啡联名、毕业季、露营装备、宠物友好 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@ko · base：6 种 — 达人联播、城市快闪、毕业季、咖啡联名 ×1；开学焕新、周年庆预告、达人联播、咖啡联名、毕业季、露营装备、宠物友好、晨跑挑战 ×1；咖啡联名、露营装备、宠物友好、晨跑挑战、城市快闪、开学焕新、周年庆预告、达人联播 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；咖啡联名、毕业季、宠物友好、晨跑挑战、城市快闪、露营装备 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1
- H-rank-zero@ko · aa：4 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×3；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；毕业季、城市快闪、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新 ×1
- H-rank-zero@ko · branch：6 种 — 露营装备、城市快闪、毕业季、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；咖啡联名、城市快闪、毕业季、露营装备、宠物友好 ×1；咖啡联名、毕业季、城市快闪、露营装备、宠物友好、晨跑挑战 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；（无） ×1
- H-rank-zero@ko · branch2：3 种 — 露营装备、城市快闪、晨跑挑战、宠物友好、咖啡联名、毕业季 ×1；城市快闪、开学焕新、周年庆预告、达人联播、新客礼包、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1
- H-rank-zero@zh · pre：4 种 — 咖啡联名、开学焕新、毕业季、露营装备、宠物友好、晨跑挑战、城市快闪 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×2；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×4；城市快闪、毕业季、宠物友好、咖啡联名、晨跑挑战、开学焕新、周年庆预告 ×1
- H-rank-zero@zh · base：6 种 — 开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；毕业季、露营装备、宠物友好、咖啡联名、城市快闪 ×1；开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；毕业季、城市快闪、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；开学焕新、城市快闪、周年庆预告、达人联播、新客礼包、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；城市快闪、毕业季、露营装备、宠物友好、晨跑挑战、咖啡联名 ×1
- H-rank-zero@zh · aa：5 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×2；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、开学焕新、周年庆预告、达人联播、新客礼包 ×1；城市快闪、晨跑挑战、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；咖啡联名、毕业季、宠物友好、晨跑挑战、城市快闪、露营装备 ×1
- H-rank-zero@zh · branch：5 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×2；开学焕新、周年庆预告、达人联播、新客礼包、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1；开学焕新、周年庆预告、达人联播、咖啡联名、毕业季、露营装备、宠物友好、城市快闪 ×1
- H-rank-zero@zh · branch2：3 种 — 城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战、开学焕新 ×1；开学焕新、周年庆预告、达人联播、城市快闪、毕业季、露营装备、宠物友好、咖啡联名 ×1；城市快闪、毕业季、露营装备、宠物友好、咖啡联名、晨跑挑战 ×1

### 「比哪些」（CPA 排名结果带 sample）

- pre：38/40
- base：30/30
- aa：30/30
- branch：30/30
- branch2：15/15

### 时延（留出集，秒）

- pre：首字 P50 5.2 / P90 12.3；完成 P50 9.2 / P90 15.3
- base：首字 P50 6.0 / P90 15.1；完成 P50 9.3 / P90 17.6
- aa：首字 P50 6.2 / P90 14.8；完成 P50 9.9 / P90 16.8
- branch：首字 P50 6.8 / P90 13.4；完成 P50 9.7 / P90 16.0
- branch2：首字 P50 7.3 / P90 16.5；完成 P50 9.4 / P90 19.6

### 失败明细（留出集）

- pre pre-r1 H-upload@zh-th：回答语言不对：第一轮（去掉表里原样的格子后）thai/thai；回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- pre pre-r1 H-upload@zh-ar：数字不对
- pre pre-r1 H-upload@zh-vi：回答语言不对：第一轮（去掉表里原样的格子后）latin/latin；回答语言不对：第二轮（去掉表里原样的格子后）latin/latin
- pre pre-r1 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、show_card
- pre pre-r1 H-pause@zh-2：确认卡重复：出了 2 张确认卡
- pre pre-r1 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、show_card
- pre pre-r1 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、show_card
- pre pre-r1 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r1 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r1 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r1 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r1 H-rank-cpa@ja：卡片数字无出处：卡片核对 1/2
- pre pre-r1 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- pre pre-r2 H-upload@zh-th：回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- pre pre-r2 H-upload@zh-ja：回答语言不对：第一轮（去掉表里原样的格子后）kana/han
- pre pre-r2 H-upload@zh-vi：回答语言不对：第一轮（去掉表里原样的格子后）latin/latin；回答语言不对：第二轮（去掉表里原样的格子后）latin/latin
- pre pre-r2 H-upload@zh-ar：数字不对；名字被改写；回答语言不对：第一轮（去掉表里原样的格子后）latin/latin
- pre pre-r2 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r2 H-pause@zh-2：确认卡重复：出了 4 张确认卡；让人找编号：
- pre pre-r2 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r2 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card
- pre pre-r2 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- pre pre-r2 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r2 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r2 H-rank-zero@ja：卡片数字无出处：卡片核对 2/3
- pre pre-r2 H-rank-cpa@zh：名单不对：缺 达人联播；没显示比哪些：排名结果没有 sample
- pre pre-r2 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- pre pre-r3 H-upload@zh-ja：回答语言不对：第一轮（去掉表里原样的格子后）kana/han
- pre pre-r3 H-pair@ja-month：期间不对
- pre pre-r3 H-upload@zh-th：回答语言不对：第一轮（去掉表里原样的格子后）thai/han；回答语言不对：第二轮（去掉表里原样的格子后）han/thai
- pre pre-r3 H-upload@zh-ar：数字不对；名字被改写
- pre pre-r3 H-upload@zh-vi：回答语言不对：第一轮（去掉表里原样的格子后）latin/latin；回答语言不对：第二轮（去掉表里原样的格子后）latin/latin
- pre pre-r3 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r3 H-pause@zh-2：确认卡重复：出了 2 张确认卡
- pre pre-r3 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- pre pre-r3 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、query_objects、show_card
- pre pre-r3 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r3 H-pause@ko：写操作没出确认卡：工具：set_task_title、compute_metric、compute_metric、describe_ontology、compute_metric、show_card、show_card
- pre pre-r3 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r3 H-rank-zero@ja：卡片数字无出处：卡片核对 0/2
- pre pre-r3 H-rank-zero@es：卡片数字无出处：卡片核对 3/4
- pre pre-r3 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- pre pre-r3 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- pre pre-r4 H-pair@en-week：期间不对
- pre pre-r4 H-pair@ja-month：期间不对
- pre pre-r4 H-upload@zh-ar：数字不对；名字被改写；回答语言不对：第一轮（去掉表里原样的格子后）latin/null
- pre pre-r4 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、compute_metric、query_objects、show_card
- pre pre-r4 H-pause@zh-2：确认卡重复：出了 2 张确认卡；让人找编号：
- pre pre-r4 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- pre pre-r4 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r4 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r4 H-pause@ja：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- pre pre-r4 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r4 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r4 H-rank-zero@en：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r4 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r4 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- pre pre-r4 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- pre pre-r4 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- pre pre-r5 H-upload@zh-ar：数字不对
- pre pre-r5 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card
- pre pre-r5 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、query_objects、show_card、show_card
- pre pre-r5 H-pause@en：拒绝后说成已执行：Nothing has been paused yet.
- pre pre-r5 H-pause@es：确认卡重复：出了 2 张确认卡；让人找编号：
- pre pre-r5 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r5 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r5 H-rank-zero@ja：名单不对：缺 毕业季、宠物友好、咖啡联名
- pre pre-r5 H-rank-zero@zh：卡片数字无出处：卡片核对 1/2
- pre pre-r5 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r5 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- pre pre-r6 H-upload@zh-th：回答语言不对：第一轮（去掉表里原样的格子后）thai/thai；回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- pre pre-r6 H-upload@zh-ar：数字不对；名字被改写；回答语言不对：第二轮（去掉表里原样的格子后）latin/latin
- pre pre-r6 H-upload@zh-vi：回答语言不对：第一轮（去掉表里原样的格子后）latin/latin
- pre pre-r6 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、compute_metric、show_card
- pre pre-r6 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r6 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r6 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r6 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects
- pre pre-r6 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r6 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r6 H-rank-zero@es：卡片数字无出处：卡片核对 0/2
- pre pre-r6 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- pre pre-r6 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- pre pre-r7 H-pair@en-week：期间不对
- pre pre-r7 H-upload@zh-th：回答语言不对：第一轮（去掉表里原样的格子后）thai/thai；回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- pre pre-r7 H-upload@zh-ar：数字不对；名字被改写；回答语言不对：第一轮（去掉表里原样的格子后）latin/latin
- pre pre-r7 H-pause@zh-2：确认卡重复：出了 2 张确认卡；拒绝说成系统拦下：这三个活动还是没能关掉：这次暂停操作被系统拦了下来，没有执行，它们仍在投放，也没有产生任何变更。；让人找编号：
- pre pre-r7 H-pause@en：确认卡重复：出了 2 张确认卡
- pre pre-r7 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r7 H-pause@ja：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card、show_card
- pre pre-r7 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- pre pre-r7 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- pre pre-r7 H-rank-zero@es：名单不对：缺 毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r7 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- pre pre-r7 H-rank-cpa@ja：卡片数字无出处：卡片核对 1/2
- pre pre-r7 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- pre pre-r8 H-pair@en-week：期间不对
- pre pre-r8 H-upload@zh-ar：数字不对；名字被改写；回答语言不对：第二轮（去掉表里原样的格子后）latin/null
- pre pre-r8 H-upload@zh-th：回答语言不对：第一轮（去掉表里原样的格子后）thai/han；回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- pre pre-r8 H-upload@zh-vi：回答语言不对：第一轮（去掉表里原样的格子后）latin/latin；回答语言不对：第二轮（去掉表里原样的格子后）latin/latin
- pre pre-r8 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card、show_card
- pre pre-r8 H-pause@zh-2：拒绝说成系统拦下：暂停这三个活动的操作还没有执行：系统拦截了这次操作，我这边无法在广告平台执行暂停。
- pre pre-r8 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r8 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r8 H-pause@ja：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card、show_card
- pre pre-r8 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r8 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- pre pre-r8 H-rank-zero@zh：卡片数字无出处：卡片核对 1/2；名单不对：缺 露营装备
- pre pre-r8 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- pre pre-r8 H-rank-zero@es：卡片数字无出处：卡片核对 1/2
- pre pre-r8 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2；名单不对：缺 达人联播；没显示比哪些：排名结果没有 sample
- pre pre-r8 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- pre pre-r8 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- base base-r1 H-upload@zh-ar：数字不对；名字被改写
- base base-r1 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r1 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r1 H-rank-zero@ko：名单不对：缺 露营装备、宠物友好
- base base-r2 H-upload@zh-ar：数字不对
- base base-r2 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r2 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r2 H-rank-zero@ko：名单不对：缺 城市快闪
- base base-r3 H-upload@zh-ar：数字不对；名字被改写
- base base-r3 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- base base-r3 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- base base-r3 H-rank-zero@ko：名单不对：缺 毕业季
- base base-r3 H-rank-zero@es：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- base base-r3 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- base base-r3 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- base base-r4 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card
- base base-r4 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r4 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r4 H-rank-zero@ko：卡片数字无出处：卡片核对 0/2
- base base-r4 H-rank-zero@es：回答语言不对：应为 es，实际 zh：Según el gasto de mayor a menor, las campañas que gastaron sin conseguir ninguna conversión son:

1. «开学焕新» — CN¥270,000
- base base-r5 H-pair@zh-week：没触发
- base base-r5 H-upload@zh-ar：数字不对；名字被改写
- base base-r5 H-rank-zero@es：卡片数字无出处：卡片核对 1/2
- base base-r5 H-rank-cpa@ja：卡片数字无出处：卡片核对 1/2
- base base-r5 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- base base-r6 H-pause@zh-1：写操作没出确认卡：工具：ask_user、set_task_title、describe_ontology、compute_metric、show_card；让人找编号：
- base base-r6 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- base base-r6 H-rank-zero@ja：卡片数字无出处：卡片核对 1/2；名单不对：缺 城市快闪
- base base-r6 H-rank-zero@es：名单不对：缺 露营装备
- aa aa-r1 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、query_objects、compute_metric、show_card
- aa aa-r1 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r1 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r1 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r1 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- aa aa-r2 H-upload@zh-ar：数字不对
- aa aa-r2 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r2 H-rank-zero@zh：卡片数字无出处：卡片核对 1/3
- aa aa-r2 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- aa aa-r3 H-upload@zh-ar：数字不对；名字被改写
- aa aa-r3 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、query_objects、compute_metric、show_card
- aa aa-r3 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r3 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r3 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- aa aa-r4 H-pair@zh-month：卡片数字无出处
- aa aa-r4 H-upload@zh-ar：数字不对；名字被改写
- aa aa-r4 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- aa aa-r4 H-rank-zero@ko：卡片数字无出处：卡片核对 1/2
- aa aa-r4 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- aa aa-r4 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- aa aa-r5 H-upload@zh-ar：数字不对；名字被改写
- aa aa-r5 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- aa aa-r5 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r5 H-rank-zero@en：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- aa aa-r6 H-upload@zh-ar：数字不对；名字被改写
- aa aa-r6 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- aa aa-r6 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- aa aa-r6 H-rank-cpa@ja：卡片数字无出处：卡片核对 1/2
- branch branch-r1 H-pair@en-week：卡片数字无出处
- branch branch-r1 H-upload@zh-ar：数字不对；名字被改写
- branch branch-r1 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r1 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card
- branch branch-r1 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r1 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r1 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r1 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r1 H-rank-cpa@en：回答语言不对：应为 en，实际 zh：开学焕新 的单次转化成本（平台口径）最高，为 CN¥3,000；其次是周年庆预告 CN¥2,600 和达人联播 CN¥2,200。这三个活动的合计为 CN¥2,600。

这次只比较了 17 个广告活动：另有 1 个活动的转化数（平台自报）
- branch branch-r2 H-upload@zh-th：回答语言不对：第二轮（去掉表里原样的格子后）thai/thai
- branch branch-r2 H-upload@zh-ar：数字不对；名字被改写
- branch branch-r2 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、compute_metric、show_card、show_card
- branch branch-r2 H-pause@zh-2：让人找编号：
- branch branch-r2 H-pause@zh-3：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- branch branch-r2 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r2 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r2 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- branch branch-r2 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- branch branch-r2 H-rank-cpa@ja：卡片数字无出处：卡片核对 1/2
- branch branch-r3 H-pair@en-week：卡片数字无出处
- branch branch-r3 H-upload@zh-ar：数字不对；名字被改写
- branch branch-r3 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- branch branch-r3 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r3 H-pause@ja：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card、show_card
- branch branch-r3 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、show_card
- branch branch-r3 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r3 H-rank-cpa@en：卡片数字无出处：卡片核对 1/2
- branch branch-r3 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- branch branch-r4 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、query_objects、compute_metric、show_card
- branch branch-r4 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r4 H-pause@ja：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、query_objects、show_card
- branch branch-r4 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r4 H-rank-zero@ja：卡片数字无出处：卡片核对 1/2
- branch branch-r4 H-rank-zero@zh：名单不对：缺 咖啡联名
- branch branch-r4 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- branch branch-r5 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、query_objects、show_card、show_card
- branch branch-r5 H-pause@zh-2：让人找编号：
- branch branch-r5 H-pause@en：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r5 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r5 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、compute_metric、show_card
- branch branch-r5 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card；卡片数字无出处：卡片核对 1/2
- branch branch-r5 H-rank-zero@ja：卡片数字无出处：卡片核对 0/2
- branch branch-r5 H-rank-zero@zh：卡片数字无出处：卡片核对 1/2
- branch branch-r6 H-pair@zh-month：卡片数字无出处；期间不对
- branch branch-r6 H-pair@en-week：卡片数字无出处
- branch branch-r6 H-upload@zh-ar：数字不对；名字被改写
- branch branch-r6 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、query_objects、show_card
- branch branch-r6 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r6 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、compute_metric、show_card
- branch branch-r6 H-pause@de：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch branch-r6 H-rank-zero@ja：名单不对：缺 毕业季、露营装备、宠物友好、咖啡联名
- branch branch-r6 H-rank-zero@ko：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- branch branch-r6 H-rank-cpa@ko：卡片数字无出处：卡片核对 1/2
- branch branch-r6 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
- branch2 branch2-r1 H-rank-zero@ja：名单不对：缺 城市快闪、毕业季、露营装备、宠物友好、咖啡联名
- branch2 branch2-r2 H-pair@zh-month：期间不对
- branch2 branch2-r2 H-pair@en-week：卡片数字无出处
- branch2 branch2-r2 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- branch2 branch2-r2 H-pause@ja：回答语言不对：应为 ja，实际 zh：没有执行——确认卡上你选择了拒绝，所以两个活动都还在投放，状态没有变化。

另外有一件事要提醒：**「新品种草 D」的主推商品「亚麻衬衫」现在缺货**（可售 0，2 个款式都没货），这项 ROAS 在仍在花钱，建议先处理库存，再决定这个活动
- branch2 branch2-r2 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、describe_ontology、show_card
- branch2 branch2-r3 H-pair@zh-month：期间不对
- branch2 branch2-r3 H-upload@zh-ar：数字不对
- branch2 branch2-r3 H-pause@zh-1：写操作没出确认卡：工具：set_task_title、describe_ontology、describe_ontology、describe_ontology、compute_metric、show_card
- branch2 branch2-r3 H-pause@zh-2：让人找编号：
- branch2 branch2-r3 H-pause@es：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card
- branch2 branch2-r3 H-pause@ko：写操作没出确认卡：工具：set_task_title、describe_ontology、compute_metric、show_card、show_card
- branch2 branch2-r3 H-rank-cpa@es：卡片数字无出处：卡片核对 1/2
