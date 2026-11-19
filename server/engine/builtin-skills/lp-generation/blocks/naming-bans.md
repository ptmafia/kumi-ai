# 命名禁止 (NG block type names)

Step1 で出力する block の `type` は、`blocks/catalog.yaml` にある 28 個の id **のみ**を使えます。以下の旧来の SaaS 風の命名は一律禁止です。これらは direct-response ／日本の D2C の慣例に合致せず、違反すると受け取りを拒否されます。

## ✗ 禁止（旧来の SaaS 語彙とそのバリエーション）

`hero` · `features` · `pricing` · `testimonials` · `faq` · `contact` · `cta` · `about` · `stats` · `gallery` · `hero-lifestyle` · `features-grid`

## ✓ 移行マッピング（旧データを読むときのみ使用。新しいプランでは左の列を決して出力しない）

| 旧（出力禁止） | 新（catalog id） |
|---|---|
| `hero` | `mv` |
| `features` | `mechanism` + `how_to_use` に分割 |
| `testimonial` / `testimonials` | `voices` |
| `pricing` | `pricing_offer` |
| `cta` | `final_cta` |
| `faq` | `faq_reassurance` |
| `about` | 削除（`mechanism` または `final_cta` に統合） |
| `stats` | `achievements` |
| `gallery` | `before_after` または写真付きの `voices` |
| `contact` | 削除（安心情報は `faq_reassurance` に帰属させる） |

**ルール**：新しいプランは必ず新しい id を emit すること。旧データは表示用の翻訳を行うだけで、生成の目標とすることは決してありません。Extended 12 は「多様性の指標」ではないので、使うために使ってはいけません。
