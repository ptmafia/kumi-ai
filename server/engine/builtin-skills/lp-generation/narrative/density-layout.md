# 密度とレイアウト (density & layout) ＋ viewport サイズ

## density 列挙

`density` の取りうる値：`low | medium | high | ultra`。そのブロックが viewport 内にどれだけのコンテンツを詰め込むかを表します。

| ブロック | 密度 | 説明 |
|---|---|---|
| `mv` | low | 大きな hero 画像、まばらな文字、CTA 一つ |
| `empathy` | medium | 3〜5 個の chip、画像付き |
| `solution_declaration` | low-medium | 商品の登場、余白を確保 |
| `before_after` | medium | 2 枚の画像を並べ ＋ 矢印／ラベル |
| `mechanism` | high | 図解 ＋ 密な文字、信頼は細部から生まれる |
| `how_to_use` | medium | 番号付きステップ |
| `media_logos` | low | まばらな logo ウォール |
| `expert_endorsement` | medium | 肖像 ＋ 引用カード |
| `voices` | high | 複数のユーザーカードを密に配置 |
| `achievements` | medium | 勲章のグラフィック、視覚は重く文字は軽く |
| `comparison` | ultra | 詳細な表 |
| `pricing_offer` | high | 価格比較 ＋ 含まれる項目の bullet |
| `urgency` | medium | 目立つが短く |
| `faq_reassurance` | ultra | 8〜15 個の展開可能な項目 |
| `final_cta` | low-medium | CTA 一つの繰り返し ＋ 3〜5 個の安心 bullet |

## layout 列挙

`layout` の取りうる値：`left-right | right-left | top-bottom | bottom-top | centered | grid | full-width | full-bleed`

## viewport サイズの推奨（密度別、BlockAsset 用）

- `mv` / `final_cta`（low）：1200 × 900-1200
- `empathy` / `solution_declaration`（low-medium）：1200 × 1100-1400
- `mechanism` / `how_to_use` / `before_after`（medium-high）：1200 × 1600-2200
- `voices`（high）：1200 × 2400-3600
- `faq_reassurance` / `comparison`（ultra）：1200 × 3200-5000
- `pricing_offer` / `urgency`（medium-high）：1200 × 1400-2000

## リズム

密度は購買者のリサーチの深さに合わせるべきです。意思決定コストの高い購入（マットレス／車／ソフトウェア）はより多くの細部を必要とし、衝動買い（スナック／アクセサリー）はより少なくします。「密 → 一息」を交互にして、高コンバージョンページの呼吸のリズムを保ちます。
