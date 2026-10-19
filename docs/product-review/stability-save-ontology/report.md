# save_ontology 稳健性（fix/save-ontology-robust）：根因、修法与稳定性对照

来源：WP11 稳定性对照里 ML-upbuild 的两个与语言无关的问题，基线也有。

## 根因

1. **确认卡预览崩溃**（reading 'retired' / 'reuse' / 'name'、`s2?.trim is not a function`）：模型交的变更没有 value（如 `{op:"add", kind:"type", name, reason}`），completeChange 跳过非对象 value，applyChanges 把 undefined 放进草稿，后续读字段时崩；说明是对象时 missingDescriptions 在形状检查前对非字符串调 trim。预览崩了只记日志，执行时同样崩，模型看到内部报错改不动。
2. **「这些条目还没有业务说明」循环**：WP11 ML-upbuild 272 次退回里约 170 次是同一句。completeChange 按 propose_type_from_data 的提议补了 kind / primaryKey / properties / title，唯独不补提议里一直有的 description；约一成变更把 value 拆成 value_title / valueTitle / "value.title"、包进 valueObj、写成 JSON 字符串——说明写了服务端没认。退回也不说第几条、哪个字段。另有短名对不上提议全名。

## 修法（最小改动；按「不要过度设计」去掉了第一版的自动写说明与确认卡标记）

- structure-check.ts：按键结构拼回被拆开 / 包起来 / 字符串化的 value；形状或类型不对时用英文退回，写明 `changes[i].value…` 路径、期望与实际、必填字段骨架；completeChange 按提议补说明、同义词与属性说明（不覆盖），只交 `{op, kind, name}` 时整条补全，短名对上唯一提议时用全名。
- change-set.ts：不合格条目不往下套、一次列全；planChangeSet 兜底 TypeError / RangeError 退回给模型，预览不再生成失败。
- describe-refusal.ts：缺说明退回写到具体路径，附发布检查同一句草稿与可直接追加的 description 变更。
- progress.ts / lint.ts / readable.ts：说明只认字符串、跳过非对象条目。

## 测试

- `tests/ontology-save-robust.test.ts`（真实形状夹具 9 种、预览永不抛错的变体集、精确退回、拼回、短名）与 `tests/ontology-save-robust-e2e.test.ts`（脚本化模型走 ML-upbuild@de 路线）。基线上 11/11 失败（端到端复现崩溃），分支全过。
- check / lint 通过；sqlite 全量 1 个与本改动无关的失败（main 上同样失败）；pg 全量 0 失败。

## 稳定性对照（三侧同时跑：基线 473d0372 / A/A / 修后 473a4a30）

| 分组 | 基线 | A/A | 修后 |
|---|---|---|---|
| 能力 2 | 14/15 | 13/15 | 14/15 |
| 能力 3（D1 / D2） | 6/6 | 5/6 | 6/6 |
| ML-upbuild（6 轮） | 28/30 | 27/30 | 29/30 |
| 合计 | 48/51 | 45/51 | 49/51 |

save_ontology（全部会话）：基线 104 次 / 退回 40；A/A 99 / 34；修后 67 / 17；崩溃三侧 0。局限：这几轮基线与 A/A 都没出现缺说明循环和预览崩溃，对照只说明修后不低于基线、退回更少；修好的证据是真实形状测试与端到端测试。

## 数据

`base-473d0372.jsonl`、`aa-473d0372.jsonl`、`after-473a4a30.jsonl`、`agg.py`。
