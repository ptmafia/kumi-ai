# 中間 CTA の分布ルール (mid-CTA distribution)

日本の LP のデータから導かれる結論：**スクロール深度 1500〜2500px ごとに 1 つの CTA が必須**です（実測でも高コンバージョンのページはこれを守っています）。CTA を末尾の final_cta だけに置くと、長いページの中段でユーザーが行動のアンカーを欠き、離脱してしまいます。

数量の区間は `quantity/rules.yaml` の `mid_cta_min` / `mid_cta_max` を参照してください（業種×温度ごと）。

## 2 種類の CTA

**A. Inline CTA（コンテンツブロックの末尾）**
- 例：voices ブロックで口コミを並べ終えたあと、最下部にボタン「あなたも体験してみる」を 1 つ。
- block の `hasCTA: true` で識別します。

**B. Standalone Mid-CTA Block（独立した CTA カード）= `mid_cta` type**
- 例：mechanism の後に単独で 1 ブロック。**ブロック全体が 1 つの CTA + 3〜5 件の安心の保証 bullet**。
- 視覚的には final_cta より短い（「最終感」を持たせない）。

## 分布の位置

- `mv` の中に CTA を 1 つ含む。
- 証拠のスタックの後（post-`voices` または post-`achievements`）。
- `pricing_offer` の中に 1 つ含む。
- `final_cta` で締めくくる。
- それ以外の `mid_cta` ブロックは、mv の後から final_cta の前までの間に均等に分布させ、**コンテンツブロック 3〜4 個ごとに 1 つ挿入**する。

## 経験値

- 美容／健康食品：mid_cta を 4〜6 個。教育：3〜4 個。SaaS：2〜3 個。
- cold トラフィックの長いページ（>5000px）：CTA を 4〜6 個含む（inline を含む）。
- returning のページ：2〜3 個で十分。
