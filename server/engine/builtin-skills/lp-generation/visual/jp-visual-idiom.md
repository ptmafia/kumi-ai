# 日本 LP のビジュアル慣用法 (visual idiom)：配色 / タイポグラフィ / SVG vs image2

BlockAssetRenderer が日本のページをどう構成するかを決めます。`narrative/density-layout.md` と併せて使ってください。

## 何を SVG 層にするか（image2 ではなく）

日本の LP はベクター装飾が密です。以下の要素は**必ず** `svg` または `iconRef` 層として生成し、**決して**まるごと image2 にはしないでください。SVG はブランドカラーで着色でき、retina でも鮮明で、作り直しも安く済みます。

| 要素 | 日本語 | 典型的なブロック | 層タイプ |
|---|---|---|---|
| 漫画の吹き出し | フキダシ | `empathy` の痛点、`voices` の傍注 | `svg` |
| 認証スタンプ | 認証スタンプ | `achievements`, `expert_endorsement` | `svg` |
| 帯リボン | 帯リボン | `urgency`, `pricing_offer` のヘッダー | `svg` |
| 手書き矢印 | 手書き矢印 | ブロック間、CTA を指す | `svg` |
| 波線／曲線の区切り | 波線セクション区切り | 大きなブロックの間 | `svg` |
| 爆発フレーム | 爆発フレーム | `urgency` の「期間限定」 | `svg` |
| 星マーク | 星マーク | `achievements`、`voices` の評価 | `svg` |
| 蛍光マーカー風の下線 | 蛍光マーカー風 | キー見出しの強調 | `svg` |
| チェックリスト | チェックマーク | 「こだわり」／利益リスト | `iconRef` (lucide:check-circle) |
| ステップ番号の丸 | ステップ番号 | `how_to_use` のステップ表示 | `svg` |
| トロフィー／メダル | トロフィー / メダル | `achievements` のランキングバッジ | `svg` |

## 何を image2 にするか

image2 の予算は、SVG では偽造できない写真コンテンツのためだけに残します。

| 用途 | image mode | ブロック |
|---|---|---|
| 商品 hero（透明背景） | `subject-transparent` | `mv`, `solution_declaration` |
| ライフスタイルシーン／雰囲気の背景 | `scene-bg` | `mv` の背景、`solution_declaration` の背景 |
| 成分の静物 | `subject-transparent` / `scene-bg` | `mechanism` |
| 前後比較の写真 | `scene-bg`（ペア） | `before_after` |
| 推薦者の肖像 | `subject-transparent` | `expert_endorsement`, `voices` の写真 |
| ステップのライフスタイル写真 | `scene-bg` | `how_to_use` |
| 雑誌／メディアの表紙サムネ | `subject-transparent` | `media_logos` |

> 装飾要素（勲章／スタンプ／リボン／矢印／フレーム）は**image2 の対象ではありません**。たとえ参考画像に写っていても、SVG 層の出力として認識してください。

## 配色のボキャブラリー

日本の D2C LP は 1 ページあたり **5〜8 色**を使います（SaaS のように厳格な単一メインカラーではありません）：

- **ブランドのシグネチャーカラー一つ**（BrandGene の primary-cta シグネチャー要素 / designSpec.primaryColor 由来）
- **2〜3 個の補助 tint**——美容は暖かいベージュ／柔らかいピンク。高級感はディープネイビー。食品は橙／黄。
- **アクセントカラー一つ**——価格、割引率、「本日限定」専用に取っておきます。
- **高コントラストの文字色一つ**——多くは純黒(#000)または濃い茶色(#3a2a1a)で、SaaS の gray-700 ではありません。

**配色のアンカールール**：1 ブロック内では色相を 3 つまで。ページ全体では累計 6〜8 色。局所では高い凝集、ページレベルでは豊かさを。

## タイポグラフィのボキャブラリー

日本の LP は大胆に混植し、1 ページで 3〜4 種類のフォントを使うことが多く、ブロックごとに切り替えます。

| スタイル | いつ | CSS |
|---|---|---|
| 太い明朝体 | `mv` の見出し、`urgency`、`pricing_offer` の価格 | `"Noto Serif JP","Yu Mincho",serif; 900` |
| 細い明朝体 | `expert_endorsement` の引用、高級なトーン | `"Noto Serif JP","Yu Mincho",serif; 300` |
| 角ゴシック | CTA ボタン、`faq_reassurance` の見出し | `"Noto Sans JP","Yu Gothic",sans-serif; 700` |
| 手書き風 | `empathy` の chip、`voices` の個人的な引用 | `"Klee One","Yuji Syuku",cursive` |

## ブロックの背景

| ブロック | 背景 |
|---|---|
| `mv` | 全幅の画像／動画、単色の上に大きな商品、または放射状グラデーションの hero |
| `empathy` | 柔らかい tint（淡い黄色／ブラッシュピンク）——友人のノートのような |
| `mechanism` | 白 ＋ 細いグリッド／紙の質感 |
| `voices` | 暖かいベージュ／クリーム色、ときに手書きの背景線を添える |
| `achievements` | ダーク／高彩度のブランドカラー ＋ 金銀のメタリック感 |
| `urgency` | 赤／黒のコントラスト、電光掲示板のような雰囲気 |
| `pricing_offer` | 白 ＋ 強い彩色のボーダー、リボンの callout |
| `final_cta` | `mv` のスタイルを繰り返して対称性を出す |

## 重ね順（z スタッキング）（BlockAsset 出力）

背景(z:0) → 装飾 SVG(z:10-20) → 主体の image2 透明(z:30-40) → 文字(z:50+) → CTA(z:80+)。これは日本のデザイナーが PS／Figma で行う合成順序と一致します。

## アンチパターン（やってはいけないこと）

- まばらな hero の下に大きな余白——日本の訪問者は「ページが読み込み終わっていない」と読み取ります。
- 単一のアクセントカラーをページ全体に使い回す——ワイヤーフレームのように見えます。
- 純粋な英文フォント（system-ui／Helvetica）——日本語ページであっても、明示的に Noto Serif／Sans JP を指定します。
- 細いグレーの区切り線——静かすぎます。波線の区切り／カラーバンドの遷移／装飾的なボーダーを使います。
- CTA をページ下部に一つだけ置く——摩擦が高いので、1500〜2500px ごとに一つ挿入します（`quantity/mid-cta-distribution.md` 参照）。
- 文頭を大文字化する式の見出し——日本の見出しはスタンプ式の強調を使い、多くは 1 行の太字 ＋ 行内の字号コントラストです。
