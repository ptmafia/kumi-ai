# Step1 出力コントラクト (planning output contract)

Step1 のプランニングは、必ず**単一の JSON オブジェクト**を返さなければなりません（markdown のコードブロックで囲まないこと）。構造は以下のとおりです。

```json
{
  "blocks": [
    {
      "type": "必須！ blocks/catalog.yaml の 28 個の id から 1 つ選ぶ（core を優先）",
      "order": 1,
      "narrativeBeat": "必須！七拍（セブンビート）上の位置: hook | empathy | pivot | proof | comparison | urgency | action",
      "buyerJourneyStage": "必須！ユーザーの購買ジャーニー: awareness | empathy | evaluation | decision | action",
      "density": "必須！視覚的な密度: low | medium | high | ultra",
      "hasCTA": true,
      "layout": "必須！1 つ選ぶ: left-right | right-left | top-bottom | bottom-top | centered | grid | full-width | full-bleed",

      "purpose": "必須【インテント層・ユーザーに可視】1 文（15〜30 字、ブランドの目標言語）。このブロックがコンバージョンファネルの中で果たす目的",
      "rationale": "必須【インテント層・ユーザーに可視】2〜3 文（ブランドの目標言語）。なぜこのブロックがこの位置にあるのか。ユーザーの心理段階／その narrativeBeat ／その buyerJourneyStage と結びつけて説明する",
      "messageIntent": "必須【インテント層・ユーザーに可視＋編集可能】1〜2 文（ブランドの目標言語）。このブロックがユーザーに伝えたい核心メッセージ（製品／マーケティング担当者に向けた「何を言いたいか」であり、コピーそのものではない。Step2 はこれをもとに展開する）",
      "layoutIntent": "必須【インテント層・ユーザーに可視＋編集可能】自然言語（ブランドの目標言語、非エンジニアにも分かる表現）。このブロックをどのようなレイアウトで表現するか",

      "requirements": "必須【AI 内部の入力・ユーザーには不可視】60 字以上。含めるもの: 1) コンテンツの要点 2) 視覚／装飾要素（SVG: 勲章／吹き出し／矢印／波模様。image2: 背景／主体／人物） 3) 前後のブロックとのつなぎ 4) このブロックが答えるべきユーザーの疑問"
    }
  ],
  "designSpec": {
    "targetAudience": "必須！ターゲット層のペルソナ（80 字以上、デモグラフィック＋心理特性＋トリガーとなるシーン）",
    "valueProposition": "必須！核心となる価値提案（1 文、POD スタイル）",
    "keyMessages": ["キーメッセージ1", "キーメッセージ2", "キーメッセージ3"],
    "emotionalHook": "必須！感情に訴えるフック",
    "toneOfVoice": "必須！コピーの語り口・トーン",
    "primaryColor": "ブランドのメインカラー（ブランドの遺伝子に由来。必ず使用すること）",
    "secondaryColor": "ブランドのアクセントカラー",
    "narrativeFlow": "必須！ページ全体のナラティブの流れ（流入から転換までの心理的な旅。150 字以上、narrative/seven-beat-arc の七拍に沿って区切る）",
    "trafficTemperature": "必須！トラフィックの温度: cold | warm | returning（ブロックの数量と順序を決める。quantity/rules.yaml を参照）"
  }
}
```

## フィールド制約の要点

- `type` は `blocks/catalog.yaml` の正確な id 文字列でなければなりません。禁止される名前は `blocks/naming-bans.md` を参照してください。
- `narrativeBeat` / `buyerJourneyStage` / `density` は空にできません。
- ブロックの数量は `quantity/rules.yaml` の industry × trafficTemperature の区間に従ってください（`min` を下回らず、recommended の区間を狙うこと）。
- ブロックの順序は `narrative/seven-beat-arc.md` に従ってください。
- 一意性は `blocks/uniqueness.yaml` を遵守してください。
- mid_cta の分布は `quantity/mid-cta-distribution.md` を遵守してください。
- インテント層の 4 フィールドは**プロダクトレベルの must-have** です。書き方は `reference/intent-layer.md` を参照してください。
- カラーは必ずブランドカラーを使用してください。虚偽の口コミデータや医療的な効果の主張を生成してはいけません。
- Shopify Polaris は使用しません。出力段階では Tailwind + BlockAsset Schema でレンダリングします。

emit する前に、必ず `reference/self-check.md` に一通り目を通してください。
