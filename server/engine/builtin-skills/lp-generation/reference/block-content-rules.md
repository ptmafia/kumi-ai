# Step2 単一ブロックのコンテンツルール (block content + BlockAsset 設計図)

Step2 では、単一の block に対して **(1) ブロックのテキストコンテンツ (2) BlockAsset 設計図（階層化されたアセットの schema）** を出力します。

厳禁：React/JSX のコードを丸ごと書くこと、Shopify Polaris を参照すること、SaaS 風のカードレイアウトを使うこと。産物は BlockAssetRenderer によって最終的なページに組み立てられるため、階層的な発想（背景／装飾／主体／文字）で考えてください。

## 入力：ブロックのインテント層（ユーザーが Stage 2 で確認・修正している可能性があり、必ず厳守すること）

- `messageIntent` = ユーザーが修正した「何を伝えたいか」 → **すべての text layer のコピーは、これを中心に展開しなければなりません**。
- `layoutIntent` = ユーザーが修正した「どのようなレイアウトを使うか」 → **すべての layer の anchor/z はこれに基づいて決めます**。requirements と矛盾する場合は layoutIntent を優先します。
- `purpose` はブロックの「感情のトーン」（フック／共感／証拠／行動）を決めます。writing tone はそれに合わせる必要があります。

## コンテンツ生成の要件

1. テキストは豊かでインパクトがあり、SaaS 化した説教くさいコピーにしないでください。テキスト layer はブランドの目標言語を使用します（`reference/output-language-policy.md` を参照）。
2. ブロックの type に応じて、対応する構造化テキストフィールドを埋めてください：
   - `voices`: ユーザーの口コミを 5〜8 件以上（name / age / text / rating）
   - `faq_reassurance`: FAQ を 6〜10 件以上（question / answer。解約／返金／安全に関するものを必ず含める）
   - `achievements`: 数字の勲章を 3〜5 件以上（label / figure。例「楽天1位」「累計200万本突破」）
   - `comparison`: 比較表を 4〜6 行以上（feature / ours / theirs）
   - `how_to_use`: 3〜5 個のステップ（step / title / description）
   - `before_after`: before/after のコピー + ビジュアルの対比の説明
3. 重要な文字 layer には必ず style（fontFamily / fontSize / fontWeight / color / align / lineHeight）を付けてください。日本語のシーンでは明朝／ゴシック／手書き体を `visual/jp-visual-idiom.md` に従って選びます。

## ★ BlockAsset 設計図（プロダクトレベルの Component 化。必読）

- 「業務コンポーネント」を出力します（Web Components に類するもの）。**ピクセル単位の layer は出力せず、まして JSX も出力しません**。
- 各 component の内部は依然として多階層の画像生成（scene-bg / subject-transparent / decorative）ですが、コンポーネントにカプセル化されているため、imageMode の詳細を気にする必要はなく、hint のテキストを与えるだけです。
- 出力の優先順位：`components` 配列を優先（業務用のビルディングブロック。「何を置くか＋どこに置くか」だけを気にする）。`layers` 配列はほぼ使いません（component ライブラリでは満たせない場合のみ。99% は不要）。
- viewport のサイズは密度に応じて選びます。`narrative/density-layout.md` を参照してください。

### 出力 JSON schema（厳守。markdown のコードブロックで囲まないこと）

```json
{
  "content": {
    "headline": "...", "subheadline": "...", "bodyText": "...", "ctaText": "...",
    "voices": [ { "name": "...", "age": 32, "text": "...", "rating": 5 } ],
    "faqItems": [ { "question": "...", "answer": "..." } ],
    "achievements": [ { "label": "楽天1位", "figure": "1位" } ],
    "comparisonRows": [ { "feature": "...", "ours": "...", "theirs": "..." } ],
    "steps": [ { "step": 1, "title": "...", "description": "..." } ]
  },
  "blockAsset": {
    "layout": { "kind": "absolute", "viewport": { "w": 1200, "h": 1500 } },
    "components": [
      {
        "id": "hero-1",
        "type": "lp.hero_visual",
        "z": 0,
        "anchor": { "x": 0, "y": 0, "w": 1200, "h": 1100 },
        "props": {
          "headline": "肌の運命を、味方に。",
          "subheadline": "SK-II ピテラ™ エッセンス",
          "backgroundHint": "Warm beige ambient with soft window light, calm Japanese minimalism",
          "subjectHint": "40 代日本人女性の横顔, 自然光, キャメル系ニット着用",
          "decorationHint": "Stamp seal with 「楽天1位」 in vertical Japanese serif",
          "hasCTA": true, "ctaLabel": "今すぐ体験する", "ctaUrl": "#offer"
        }
      }
    ]
  }
}
```

## 執筆上の厳格な制約

1. `code` フィールドを出力しないこと、JSX/React を書かないこと、Polaris/Stack/Layout のコンポーネント名に触れないこと。
2. components の数量：hero ブロックは通常 1〜3 個。voices ブロックは testimonial_card を 5〜10 個。achievements は metric_stat を 3〜5 個。価格ブロックは pricing_card を 1〜3 個。
3. component の anchor は viewport を超えないこと。複数の component を完全に重ねないこと（装飾を部分的に覆うのは可）。
4. テキストは必ずブランドの目標言語を使うこと。messageIntent が核心となるシグナルの源です。
5. component を優先して使うこと。やりたいことが component ライブラリの範囲外にある場合は、**content フィールドの中に要件を記述してください**。後続で新しい component が追加される可能性があります。
6. components の中で image2 の imageMode の詳細を指定する必要はありません（コンポーネントが展開される際にカプセル化済み）。hint のテキストを与えるだけです。
