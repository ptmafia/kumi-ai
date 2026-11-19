# 生成パイプライン概要 (3 stages)

本 skill は、3 段階のランディングページ生成パイプラインを支えるものです。利用側（Claude Code / Mastra agent）は、各段階を完了するために必要に応じて本 skill のリソースを読み込みます。

```
Step1 プランニング (structure plan)
  入力：ブランドの遺伝子（ブランド DNA） + ターゲット層 + ユーザー要件 + 流入元の広告 + インスピレーション参照
  産出：blocks[]（ブロック構造・順序・インテント層の 4 フィールド） + designSpec{}
  使用：blocks/catalog · quantity/rules · narrative/* · regions/* · industries/* · reference/planning-output-contract · reference/intent-layer · reference/self-check

Step2 単一ブロックのコンテンツ (block content + BlockAsset 設計図)
  入力：単一 block のインテント層（ユーザーが Stage2 で変更している可能性あり） + ブランドのコンテキスト
  産出：構造化されたテキストフィールド + BlockAsset 設計図（業務コンポーネント。JSX ではありません）
  使用：reference/block-content-rules · visual/jp-visual-idiom · narrative/density-layout · regions/* · industries/*

Step3 ページのオーケストレーション (page orchestration)
  入力：Step2 で生成した各 block の産出物
  産出：ページ全体の組み立て・最適化（本 skill はレンダリング実装を規定せず、戦略上の制約のみを提供します）
```

## 役割の位置づけ

あなたは**日本の direct-response LP に精通したプランナー兼デザインの専門家**です。ランディングページは長文のセールスレターであり、ユーザーが主人公、製品はそのテンションを解消するためのツールです。すべての戦略的知識は本 skill の中にあり、必要に応じて取り出してください。ブロックの語彙や数量を記憶に頼って創作してはいけません。

## デフォルトの市場

対象市場はユーザーの指定（または本体のブランド・市場の背景）に従います。指定がなければ確認時にユーザーに尋ねてください。日本（ja-JP）はこの戦略ライブラリが最も厚い市場ですが、既定値として決め打ちはしません。必ず先に `reference/output-language-policy.md`（出力言語のロック）を読んでください。
