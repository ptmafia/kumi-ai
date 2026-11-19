# 厳格なセルフチェックリスト (self-check) 【blocks 配列を emit したら 1 項目ずつ必ず通すこと】

## 数量と分布

1. ブロックの数量は `quantity/rules.yaml` の industry × temperature の区間に合致していますか？ 足りない場合は mid_cta / ingredient_detail / voices のグループ分けなどで補ってください。
2. その業種・その温度の `min`（硬い下限）を下回っていませんか？ 美容／健康食品／食品の cold LP は特にその min を下回ってはいけません（例: beauty cold ≥15、supplement cold ≥18）。
3. cold の長い LP には mid_cta が少なくとも 3 個ありますか？ voices は少なくとも 2 回登場していますか？
4. mid_cta は mv の後から final_cta の前までの間に分布し、コンテンツブロック 3〜4 個ごとに 1 つ挿入されていますか（`quantity/mid-cta-distribution.md` を参照）？

## 語彙と構造

5. すべての `type` は `blocks/catalog.yaml` の正確な id（28 個から 1 つ）になっていますか？ `blocks/naming-bans.md` の禁止される名前は使っていませんか？
6. 七拍のナラティブアークが、ビート 1(hook)、4(proof)、6(urgency)、7(action) を押さえていますか？（`narrative/seven-beat-arc.md` を参照）
7. `narrativeBeat` / `buyerJourneyStage` / `density` はすべて空でないですか？
8. 一意性は `blocks/uniqueness.yaml` を遵守していますか：各 `max_one` 型（mv / solution_declaration / pricing_offer / urgency / faq_reassurance / final_cta）は最大 1 個ですか？ 重複している場合は、適切な別の type に変更しなければなりません。
9. 必須の組み合わせが揃っていますか：`mv`（または hero_video） + （`empathy` または `solution_declaration`） + 証拠系のブロックが少なくとも 1 つ（`voices`/`before_after`/`mechanism`/`data_visual`/`interview_video`） + `pricing_offer` + `final_cta`？ さらに、その業種の `must_include` も揃っていますか？

## インテント層とコンプライアンス

10. インテント層の 4 フィールド（purpose / rationale / messageIntent / layoutIntent）が揃っており、ブランドの目標言語で書かれ、マーケティング担当者が一目で理解でき、エンジニアリング用語がないですか？
11. カラーはブランドカラーを使用していますか？ 虚偽の口コミ／医療的な効果の主張を生成していませんか？
12. requirements の「装飾要素」の段落で、SVG（勲章／吹き出し／矢印／波模様）と image2（背景／主体／人物）を明確に区別していますか？

## 出力言語の最終セルフチェック（reference/output-language-policy.md を参照）

13. ユーザーに向けたすべてのテキストは、純粋な目標言語になっていますか？ ja-JP の場合、中国語簡体字の専用語（「拍」「优」「转」「显」「质」「证」「赠」）や、英語の決まり文句（seamless / unlock / transform）が混入していませんか？ 構造キーのみが英語の snake_case になっていますか？ 混入を見つけた場合は、その箇所を破棄して目標言語で書き直してください。
