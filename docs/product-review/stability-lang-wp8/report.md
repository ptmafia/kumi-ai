# WP8 取数参数声明：稳定性与速度对照

## 范围

- 分支 lang/wp8-fetch-params。模型在 compute_metric / resolve_entity 声明取数参数：期间（defaultPeriod，具体日期另加 periodQuote）、主推款 featured、范围 scope、指标部分 part、阈值 threshold、口径 basis + basisQuote、记住口径 rememberQuote。服务端用 shared/declared 做确定性核对；删掉按文字认期间、主推款、口径、阈值的旧正则（basisFromText、saidTime、saysFeatured、weekWordOf、relativePhrasesOf、questionThresholds 等）。
- 推测预取的取数键加入实际口径指标和 scope；快速通道仍是快路（fastBasisOf 只用本体自带的限定词和同义词）。

## 第一轮对照：能力 1/8/11 + 速度用例 + ML-*，各 3 轮

- 基线 30ba96de，修后 59620559，每侧 456 次：409 → 411，不下降。
- 首轮因 anyOf/const 形式的 schema 触发上游 500（13 对 3），作废后重跑；修法：basis 改成字符串数组、enum 改成紧凑写法。作废数据为 aborted-r1-*.jsonl。
- 当时 periodKind 声明率 100%；之后裁定改由服务端推出，模型不再写。
- 原始数据：runs-base-30ba96de.jsonl、runs-branch-59620559.jsonl、declare-branch.json；汇总脚本 agg.py。

## 提速返工后的速度对照（基线 main fa4a31ac，修后 439c1385；S-* 每用例每侧 5 次，能力 1 两轮）

| 指标 | 基线 | 修后 |
|---|---|---|
| 成功 | 54/54 | 54/54 |
| S-* 首张卡片 P50 / P90 | 0.7 / 7.3 s | 0.7 / 6.0 s |
| S-* 首字 P90 | 10.3 s | 8.0 s |
| S-* 总耗时 P50 | 3.0 s | 2.8 s |
| S-meta-week-how 首张卡片中位数 | 7.0 s | 6.4 s |
| S-next-click 首张卡片中位数 | 6.7 s | 5.0 s |
| 输入 token 中位数 | 20.6k | 21.9k |
| 上游错误 | 0 | 0 |

能力 1 非 S 用例（n=14）噪声大：首字 P50 7.8 → 7.2 s，首张卡片 P50 11.6 → 13.2 s。原始数据：speed-base-fa4a31ac.jsonl、speed-branch-439c1385.jsonl。

## 裁定

1. periodKind、预设期间的 periodQuote 由服务端推出；模型只在传具体日期时写 periodQuote。
2. defaultPeriod 为 true 才算默认期间，才出 0 值 / 期间不符提示（且仅限有期间的指标）。
3. rememberQuote 出现即表示记住口径。
4. basis 是字符串数组；与卡片选择、记忆或默认一致时 basisQuote 可省。
5. 速度目标达到：两条用例首张卡片中位数低于基线，S-* P90 没有变慢。

## 测试

check / lint 通过；sqlite 全量 6326 个 0 失败；pg 全量 4 组 0 失败（1 个跳过）。
