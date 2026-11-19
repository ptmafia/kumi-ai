# 七拍ナラティブアーク (7-beat narrative arc)

高コンバージョンの LP は**一通の長文セールスレター**であり、機能リストではありません。ユーザーが主人公で、商品はそのテンションを解消する道具です。各ページは以下のビートを順番に踏みます。これがブロックの並び順の骨格にもなります。

`narrativeBeat` の取りうる値：`hook | empathy | pivot | proof | comparison | urgency | action`

## 七拍 → ブロックのマッピング

1. **Hook（フック）** — 最初の 1〜3 秒で注意をつかみ、離脱を防ぐのが目的。→ `mv`（または `hero_video`）
2. **Empathy（共感）** — ユーザーの状況を映し出し、「このページは自分のことを言っている」と感じさせる。→ `empathy`
3. **Pivot（転換／解決の宣言）** — 解決策を宣言し、ここで商品が登場する（これより早くは登場させない）。→ `solution_declaration`
4. **Proof（証拠スタック）** — 証拠を積み上げる。通常はページ全体で最も長いセクション：
   - 視覚的証拠：`before_after`
   - 理性的証拠：`mechanism` / `how_to_use` / `ingredient_detail` / `data_visual`
   - ソーシャルプルーフ：`voices` / `media_logos` / `expert_endorsement` / `achievements`
5. **Comparison（比較）** — なぜ代替品ではなく、あなたを選ぶのか。→ `comparison`
6. **Urgency（緊迫／オファー）** — オファーを提示し、時間／数量のプレッシャーを生む。→ `pricing_offer` + `urgency`
7. **Action（行動）** — 最終 CTA ＋ 残った疑念の解消。→ `faq_reassurance` + `final_cta`

## 必須のビート（ハード制約）

1 ページは、ビート **1(hook)、4(proof)、6(urgency)、7(action)** を**必ず**踏まなければなりません。ビート 2〜3 は少なくともいずれか一つを出します。ビート 5(comparison) および proof の一部のサブタイプは、トラフィック温度／カテゴリーに応じて省略できます。

## リズム

- 視覚密度を交互に：密 → 一息 → 密 → 一息（`narrative/density-layout.md` 参照）。
- `voices` を 3 連続で置かないでください。商品／スペックのコンテンツを挟みます。
- hero と final_cta を視覚的に呼応させ（同じ色、同じ CTA の言い回し）、まとまりの感覚を作ります。

## 業界バリエーション

- **D2C 消費財**：hook → empathy → product → proof → CTA（stake は軽め、ライフスタイルへの憧れは重め）。
- **B2B SaaS**：hook → problem(stake 重め) → demo → ROI proof → trial CTA。
- **意思決定コストの高いもの（マットレス／車／家具）**：完全な七拍、長いスクロール、複数の二次 CTA（「診断をする」／「モデルを比較する」）。
- **サブスクリプション制**：同じアークに加え、専用の `process_steps`（サブスクリプションの仕組み）。

> ブロック → 温度ごとの数量と順序のプリセットは `quantity/rules.yaml` を参照。cold／warm／returning のブロックシーケンスの骨格は各 region ファイルと本アークを参照してください。
