---
title: クイックスタート：10 分でスクリプト付きのスキルを作る
description: 外部の為替 API を呼んで、市場ごとの広告費を 1 つの通貨に換算するスキルを作りながら、SKILL.md・scripts/・metadata.env の書き方を覚えます。
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
roles: [owner, editor]
verified: 2026-10-24
---

この記事を終えると、動くスキル `fx-convert` ができあがります。「日本とアメリカの広告費を円にそろえて」と聞かれると、Kumi が自動でスクリプトを実行して最新レートを取得し、換算します。所要時間は約 10 分です。

:::note[始める前に]
- **スキルをアップロードできる人**：オーナー、編集者。ワークスペース共有の環境変数はオーナーだけが入力でき、ほかの人は自分だけの値を入力できます。
- **必要なもの**：為替レート API の API キー。ここでは ExchangeRate-API（無料枠あり）を例にしますが、自社のサービスでも同じです。
- スクリプト付きのスキルは、実行サービスが提供する隔離環境で動きます。ワークスペースで実行サービスが使えない場合は、スクリプトのないスキルだけが使えます。
:::

## いちばん早い方法：会話でひと言

ファイルを手で書かなくても、Kumi に頼めます。

> スキルを作って：ExchangeRate-API で最新レートを取り、通貨の違う広告費を円に換算する。キーは環境変数 FX_API_KEY に入れる。

Kumi が `SKILL.md` とスクリプトを書き、実行環境で 1 回動かしてから、保存の確認を求めます。以下は手で書く方法で、各ファイルの書き方を知りたい人向けです。

## 1. フォルダーを作る

フォルダー名はスキルの `name` と同じにします。

```text
fx-convert/
├── SKILL.md
└── scripts/
    └── convert.py
```

## 2. SKILL.md を書く

```markdown title="fx-convert/SKILL.md"
---
name: fx-convert
description: 通貨の異なる金額（広告費・売上）を最新レートで目的の通貨に換算します。市場をまたいで円・ドル・人民元の金額を合計・比較したいとき、「円に換算して」と言われたときに使います。
metadata:
  env: "FX_API_KEY"
  version: "1.0"
---

# 為替換算

1. 換算する金額、元の通貨、換算先の通貨を確認する（換算先の指定がなければ円 JPY）。
2. `scripts/convert.py <金額> <元の通貨> <換算先の通貨>` を実行する。例：`scripts/convert.py 860 USD JPY`。
3. 答えには使ったレートと取得時刻を書く。複数の金額はそれぞれ換算してから合計する。
```

- `name`：1〜64 文字の小文字英字・数字・単独のハイフン。組み込みスキルと同じ名前は使えません。
- `description`：1〜1024 文字で **何をするか・いつ使うか** を書きます。Kumi はこれだけでスキルを使うかどうかを判断するので、ユーザーが言いそうな言葉を入れてください。
- `metadata.env`：スクリプトが使う環境変数名を **1 つの文字列** で、カンマかスペースで区切って書きます（例：`"FX_API_KEY, OTHER_KEY"`）。使えるのは大文字英字・数字・アンダースコアで、最大 20 個です。`PATH` や `HOME` などのシステム変数は宣言できません。
- 本文は Kumi に向けて、命令形で、Kumi が知らない手順と基準だけを書きます。本文の最初の見出し（ここでは「為替換算」）が、スキル一覧に表示される名前になります。

## 3. スクリプトを書く

```python title="fx-convert/scripts/convert.py"
import json
import os
import sys
import urllib.request

def main() -> int:
    if len(sys.argv) != 4:
        print("使い方：convert.py <金額> <元の通貨> <換算先の通貨>", file=sys.stderr)
        return 2
    amount, base, target = float(sys.argv[1]), sys.argv[2].upper(), sys.argv[3].upper()
    key = os.environ.get("FX_API_KEY")
    if not key:
        print("環境変数 FX_API_KEY が設定されていません", file=sys.stderr)
        return 1
    url = f"https://v6.exchangerate-api.com/v6/{key}/latest/{base}"
    with urllib.request.urlopen(url, timeout=20) as r:
        data = json.load(r)
    if data.get("result") != "success":
        print(f"レートを取得できませんでした：{data.get('error-type', 'unknown')}", file=sys.stderr)
        return 1
    rate = data["conversion_rates"][target]
    print(json.dumps({"amount": amount, "from": base, "to": target, "rate": rate,
                      "converted": round(amount * rate, 2),
                      "rates_updated": data.get("time_last_update_utc")}, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    sys.exit(main())
```

スクリプトの決まり：

- `scripts/` の下に置き、拡張子は `.py`、`.js`、`.mjs`、`.ts`、`.sh` のいずれかです。Kumi は拡張子に応じて python3、node、tsx、bash で実行します。
- 作業ディレクトリはスキルのルートフォルダーです。入力はコマンドライン引数で受け取り、結果は標準出力に書きます。エラー時は 0 以外で終了し、理由を標準エラーに書きます。
- 環境には python3（標準ライブラリ）と node があります。外部パッケージが必要な場合は、先にインストールするよう本文に書いてください。
- 環境変数は `os.environ` / `process.env` で読みます。プラットフォームが自動で渡す `SKILL_NAME` もあります。

## 4. アップロードする

`fx-convert` フォルダーを ZIP にします（中に入れられる `SKILL.md` は 1 つだけ、4 MB まで）。サイドバー下部の **ワークスペース → 接続と機能 → スキル** を開き、**スキルを作成** の横の **⋯ → スキルをアップロード…** から ZIP を選びます。スクリプトのない `SKILL.md` だけのスキルは、そのファイルを直接アップロードできます。

## 5. 環境変数を入力する

アップロードするとスキルに **環境変数が必要** と表示されます。開いて **環境変数** で `FX_API_KEY` の横の **入力する** を選びます。

- **ワークスペース共有**：オーナーが入力し、チームの誰がこのスキルを実行しても使われます。
- **自分だけ**：自分がこのスキルのスクリプトを実行するときだけ使われ、共有の値より優先されます。

![スキルの詳細の「環境変数」：値は暗号化して保存され、保存後は表示されない](/screenshots/ja/skill-env.webp)

値は暗号化して保存され、保存後は表示されません。このスキルのスクリプトを実行するときだけスクリプトに渡され、会話・Kumi・ほかのスキルからは見えません。スクリプトの出力に値が含まれていた場合は伏せ字に置き換えます。

## 6. 試す

ホームでこう聞きます。

> 先週、日本で 125,000 円、アメリカで 860 ドルの広告費を使った。円にそろえると合計いくら？

Kumi が `fx-convert` を読み込み、スクリプトの実行を準備します。このスキルのスクリプトに初めて `FX_API_KEY` を渡すときは、「このスキルのスクリプトに環境変数 FX_API_KEY が渡されます。スクリプトはインターネットにアクセスできます」という確認カードが出ます。確認すれば、同じ変数では次から表示されません。スキルのスクリプトの実行自体は毎回確認が必要です。

## よくある質問

<details>
<summary>アップロードすると「スキルパッケージのフォルダー名は frontmatter の name と一致させてください」と出ます。</summary>

ZIP の最上位のフォルダー名を `name` と完全に同じにしてください（例：`fx-convert/SKILL.md`）。
</details>

<details>
<summary>「metadata.env は 1 つの文字列で書いてください」と出ます。</summary>

`env` は YAML のリストにできません。`env: "FX_API_KEY, OTHER_KEY"` のように書いてください。
</details>

<details>
<summary>答えの下に「「fx-convert」には環境変数 FX_API_KEY が必要です」と出ます。</summary>

まだ誰も値を入力していません。横の **入力する** を選び、保存したら **続行** を選ぶと、Kumi が続きを実行します。
</details>

<details>
<summary>HTTP API を呼ぶだけでもスキルが必要ですか？</summary>

いいえ。API を呼ぶだけならシステム連携のほうが向いています。認証情報はプラットフォームが代わりに送り、読み取りと書き込みを操作ごとに分けて確認できます。Kumi に「データを接続」と伝えてください。
</details>

## 関連記事

- [スキルパッケージのリファレンス：SKILL.md、scripts/、metadata.env](/ja/dev/ref/skill-format/)
- [スキルとは・どんなときに使うか](/ja/skills/what-are-skills/)
- [エラーコードと上限](/ja/dev/ref/errors/)
