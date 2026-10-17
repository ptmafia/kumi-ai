# 回答语言交给模型（fix/reply-language）：稳定性与多语言对照

模型 deepseek（`~deepseek/deepseek-flash-latest`）。每次对照都是：同一份 3008 库只读副本（`scripts/stability/setup.mjs` 建一份，`cp -a` 给另一边），基线与分支各自构建、独立端口，同时跑（共用假平台，写计数类用例两边先后跑）。

改动见 `docs/CARDS.md`「回复语言」。改了模型可见内容：系统提示词最前面的回复语言规则与今天一节（英文、语言无关）、每次请求末尾的提醒、运行保护的续轮提醒（一律英文 + 「按用户的语言写」+ 附用户原文）、确认卡允许后这次请求末尾的说明、本体动作执行后的说明、本体中文名的说明。基准文件 `tests/fixtures/trust/model-visible.json`、`tests/fixtures/live-progress/model-visible.json` 不用更新：它们录的是中文界面下的工具结果，这几处改动在中文界面下不进工具结果正文。

## 最终对照（分支 HEAD 合并 main 77f2f040 后 vs main 77f2f040，两轮）

文件：`runs-base10.jsonl` / `runs-after10.jsonl`（`-rescored` 见下面「外露重判」）。

| 能力 | 基线 | 修后 | 总耗时 P50 |
|---|---|---|---|
| 1 问数（含速度用例 S-*） | 26/26 | 26/26 | 6.3s → 6.2s |
| 2 新建场景本体 | 4/6（重判后 6/6） | 6/6 | 100.5s → 80.6s |
| 3 接入数据 | 2/4 | 1/4 | 70.3s → 80.2s |
| 8 意图 | 27/28 | 28/28 | 5.2s → 5.1s |

速度用例（S-today / S-yesterday / S-meta-week / S-today-en / S-week-ja / S-roas-month）两边都是 12/12。

### 多语言问数（能力 11，本分支加的用例：10 种写法 × 2 条问数 × 2 轮）

| 写法 | 回答语言对 基线 → 修后 | 数字 / 排名对 基线 → 修后 |
|---|---|---|
| 西语 / 德语 / 法语 / 葡语 / 越南语 / 印尼语 | 各 0/4 → 4/4 | 各 4/4 → 4/4 |
| 韩语（含品牌名） / 泰语 | 各 0/4 → 4/4 | 各 4/4 → 4/4 |
| 中英混写 / 日英混写 | 各 4/4 → 4/4 | 各 4/4 → 4/4 |
| **合计** | **8/40 → 40/40** | **40/40 → 40/40** |

确认卡批准后的回答（ML-approve-*，所有者用这种语言要求暂停「春季拉新 A」，批准）：英 / 西 / 德 / 韩 0/2 → 2/2，日 2/2 → 2/2；出卡且只写入 1 次两边都是 10/10。

### main 的 WP2 多语言用例（能力 12，6 问 × 15 种写法，各 1 轮）

| | 基线 | 修后 |
|---|---|---|
| 全部通过 | 61/90 | 83/90 |
| 文字系统对（回答语言） | 64/90 | 84/90 |
| ML-pause（批准后的回答） | 4/15 | 14/15 |

修后剩下的语言问题：`ML-ask@th`、`ML-ask@ko-en`、`ML-build@ko` 的提问卡是服务端按界面语言渲染的（设计如此：服务端渲染给人看的文字用界面语言，不猜输入语言）；`ML-pause@de`、`ML-rank@fr` 各一次回答写成了中文。汇总：`ml-summary-base10.json` / `ml-summary-after10.json`。

## 合并 main 6d72a9a7 之后（含 fix/build-from-pack、Jev 选场景与回答文字）

分支 5db7bec5（当时 HEAD）vs main 6d72a9a7。同一份库副本建两份，**串行交替**：基线一轮能力 2+3、分支一轮能力 2+3，共 6 轮（`--concurrency 1`）。文件 `runs-b12-main-6d72a9a7.jsonl` / `runs-a12-branch.jsonl`（`-rescored` 为外露重判，口径同上）。95% 区间是 Wilson 区间。

| 能力 | main | 分支 |
|---|---|---|
| 2 新建场景本体（6 轮 × 3 例） | 15/18 = 83%［61%, 94%］（重判 16/18 = 89%［67%, 97%］） | 17/18 = 94%［74%, 99%］ |
| 3 接入数据（6 轮 × 2 例） | 10/12 = 83%［55%, 95%］ | 11/12 = 92%［65%, 99%］ |

逐条失败：

| 边 | 轮 | 用例 | 失败类型 | 说明 |
|---|---|---|---|---|
| main | alt1 | D1-meta-pack | 保存没一次成功 | save_ontology 第一次被校验退回（「这批变更还不能保存」） |
| main | alt2 | O2-member | 实现细节外露 | 回答里出现指标标识 pts_avg_order_per_buyer（不在链接里，重判不改） |
| main | alt4 | O2-member | 写了公共本体 | 改公共本体的确认卡 2 张 |
| main | alt6 | O2-member | 目标不是场景 | 没调 create_scenario |
| main | alt6 | D2-shopify-pack | 保存没一次成功 | 这批全是公共本体已有条目 |
| 分支 | alt5 | D1-meta-pack | 保存没一次成功 | 同 main alt1，save_ontology 第一次被校验退回 |
| 分支 | alt6 | O2-member | 运行失败 | 第 2 轮 `Provider finish_reason: error`（上游模型服务出错），与语言改动无关 |

多语言（同一对环境，各 1 轮；确认卡 2 轮）：本分支的多语言问数回答语言 4/20 → 19/20（数字 / 排名 19/20 → 19/20；没过的一次是「昨天 Meta 的 ad spend 是多少？」答成英文——英文词很多的中英混写），确认卡批准后英 / 西 / 德 / 韩 0/2 → 2/2、日 2/2 → 2/2；main 的 WP2 能力 12：63/90 → 86/90，文字系统对 64/90 → 89/90，ML-pause 4/15 → 15/15（剩下 1 次语言不对是 ML-ask@ko-en 的提问卡，服务端按界面语言渲染）。

### ML-pause@de、ML-rank@fr 那两次中文回答（after10）的原因

两次的环境已删，在合并后的分支上复现：ML-pause / ML-rank × 14 种写法 × 3 次（`runs-investigate-chinese-replies.jsonl`），抓到 1 次 ML-pause@de 答成中文。逐条看这次运行给模型的内容：

- 用户只说了一句德语「Pausiere die Kampagne 春季拉新 A」，模型在出确认卡之前没写任何一句话（没有自己先前的德语可跟）；
- 其余全是中文：Agent 指令与运行约束（中文）、describe_ontology 的结果（类型 / 指标名与说明全是中文）、resolve_entity 的 `note`「「春季拉新 A」（广告活动）就是要找的：直接用它的 _oid，并在回答里说明选的是它」（中文、而且是「在回答里写什么」的指令）、执行结果里的 title / changes（「暂停广告活动」「状态」）；
- 这次请求里的语言无关内容都在：系统提示词最前面的 Reply language 规则、末尾的回复语言提醒、确认卡允许后那句「按用户的语言告诉他结果」与用户原文（`tests/reply-language-approval.test.ts` 用脚本化模型证明这次请求里有这几句）。

也就是说不是哪一段提示要求了中文，而是上下文里除了用户那一句全是中文、其中工具结果里还有中文写的「在回答里说明…」，deepseek 偶尔跟着它写。已经修的：本体动作执行后的说明改成中性英文、允许后那次请求末尾加原文；修后 ML-pause 15/15、ML-approve 10/10，复现时 42 次里 1 次。再往下要把工具结果里写给模型的中文说明（resolve_entity 等的 `note`）改成语言无关的写法——这属于 main 语言无关设计里的工具说明工作包，改动面大（很多工具、`tests/fixtures/trust/model-visible.json` 基准要重录），这次没有做。

另：ML-rank 的德 / 法等写法在 main 与分支上都常常「排名不对」（main 8/8 失败，分支 5/8 失败）：模型把「上周最差的 3 个广告活动」放到了双 11 场景里算（Jev 选场景合入后的表现），与回复语言无关。

## 全部对照（含中间版本）

| 对照 | 分支版本 | 基线 | 1 问数 | 2 新建场景 | 3 接入数据 | 8 意图 |
|---|---|---|---|---|---|---|
| runs-base / after | f11247df | fc3fffba | 26/26 → 26/26 | 5/6 → 5/6 | 1/4 → 1/4 | 28/28 → 28/28 |
| base2 / after2 | 22092391（混写规则） | fc3fffba | 26/26 → 26/26 | 5/6 → 4/6 | 3/4 → 1/4 | 28/28 → 28/28 |
| base3 / after3（只跑 2、3，×3） | 1df5c204 | fc3fffba | — | 7/9 → 5/9 | 2/6 → 2/6 | — |
| base5 / after5 | 8d201fd4 | fc3fffba | 26/26 → 25/26（脚本 database is locked） | 11/12 → 9/12 | 2/8 → 2/8 | 28/28 → 28/28 |
| base6 / after6（只跑 2，×4） | 8d201fd4 | fc3fffba | — | 11/12 → 7/12 | — | — |
| base7 / after7（只跑 O1-xhs，×8） | 8d201fd4 | fc3fffba | — | 6/8 → 8/8 | — | — |
| base8 / after8 | 905c509b（合并 main f7a725a8） | f7a725a8 | 26/26 → 26/26 | 5/6 → 6/6 | 2/4 → 0/4 | 28/28 → 27/28 |
| base10 / after10 | ce82357a（合并 main 77f2f040） | 77f2f040 | 26/26 → 26/26 | 4/6 → 6/6 | 2/4 → 1/4 | 27/28 → 28/28 |

`runs-c6.jsonl` 是一次排查：把回复语言规则和末尾提醒改用中文写（仍语言无关）跑能力 2，8/12，和英文写的 7/12 差不多，所以能力 2 的波动不是规则用哪种语言写造成的；没有采用。

**外露重判**（`scripts/stability/rescore_link_leak.py`，两边同一口径）：`commonChecks` 的 LEAK 把 Markdown 链接地址里的 `ontology_…` / `integration_…` 也算成「实现细节外露」，但链接地址用户看不到（「去待处理」「打开场景」是 `server/ontology/build/links.ts` 要求写的站内链接）。只去掉「外露只出现在链接地址里」的那几条失败类型。

重判后七次对照合计：能力 1 130/130 → 129/130（那一次是测试脚本 `database is locked`），能力 2 53/57 → 49/57，能力 3 12/30 → 9/30，能力 8 139/140 → 139/140。能力 2、3 的失败类型两边一样：「保存没一次成功」（save_ontology 被校验退回后没改对）、O1-xhs 没数据时停在「请上传表格」、写了公共本体、偶尔的运行失败。没有一类是新出现的，也没有语言相关的失败；单看 O1-xhs 的 8 次专项是 6/8 → 8/8。能力 3 每轮只有 2 个用例，基线自己在 25%–75% 之间跳。能力 2、3 合计修后略低，但差异在噪声范围内（Fisher 检验 p > 0.2），按「成功率不得下降」这条还不能说完全证明，需要的话再加轮数。

## 怎么复现

```
STAB_ROOT=/tmp/stab-x GATE_FAKE_URL=http://127.0.0.1:47331 node --import tsx scripts/stability/setup.mjs
node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --caps 1,2,3,8 --tag rN
node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --cases ML-spend-es,…,ML-rank-ja-en --tag rN-ml
node --import tsx scripts/stability/stab.mjs --model ds --repeats 2 --cases ML-approve-en,ML-approve-es,ML-approve-de,ML-approve-ko,ML-approve-ja --tag approve
node --import tsx scripts/stability/stab.mjs --model ds --repeats 1 --caps 12 --tag wp2
python3 -I scripts/stability/compare.py <基线 runs.jsonl> <修后 runs.jsonl> --caps 1,2,3,8
python3 -I scripts/stability/lang_compare.py <基线 runs.jsonl> <修后 runs.jsonl>
node scripts/stability/ml-report.mjs <runs.jsonl> --tag wp2
```
