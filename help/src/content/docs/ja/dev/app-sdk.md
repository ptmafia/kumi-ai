---
title: アプリ SDK：ユーザー、データテーブル、アセット、オントロジー、連携、エージェント
description: アプリの kumi オブジェクトは、利用者本人としてオントロジーを読み、データテーブルを読み書きし、アセットを読み、システム連携やエージェントを呼び出せます。モジュールごとに必要な権限、呼び出し方、エラー時の対処を説明します。
type: how-to
audience: both
assets: [file, app, ontology]
capabilities: [L04, P08, X11]
philosophy: [same-kumi-everywhere, traceable-numbers, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

アプリ SDK は、アプリのページとツールのコードにある `kumi` オブジェクトです。依存関係のないモジュール `kumi-sdk.js` で、アプリが**利用者本人**として Kumi の機能を呼び出せるようにします。たとえば「セールの在庫準備」アプリは、`kumi.ontology.query("product_variant", { segment: "featured_low_stock" })` で推し商品のうち在庫切れが近い SKU を並べ、`kumi.tables.restock.insert(...)` で補充の申請をチームの共有の表に書き込み、`kumi.agents.chat("assistant", "この 5 つの SKU について補充の説明を書いて")` でエージェントに説明を起草させます。どのステップでも、その利用者がもともと見る権限のあるものしか取得できません。

なぜアプリに自分でプラットフォームの API を呼ばせず、SDK を通すのか。アプリはキーを一切受け取らず、Kumi のログイン状態にも触れられません。オントロジーを読むときは Kumi と同じ関数のセットを使うので、数字と出典は Kumi のカードと一字一句同じになります（「[正しく計算し、計算方法を説明できる](/ja/philosophy/traceable-numbers/)」）。書き込み操作で出るのも同じ確認カードです。権限は常に「アプリが申請したもの」と「利用者本人が持っているもの」の共通部分です（「[ひとつの Kumi が、あなたの権限で動く](/ja/philosophy/your-permissions/)」）。アプリが作るデータテーブルや保存したアセットはライブラリに入り、また Kumi とチームのコンテキストになります。

:::note[始める前に]
- **この記事を読む人**：Kumi にアプリを作らせ、アプリのコードを理解したり手で直したりしたい編集者と、アプリのコードを書くコーディングエージェント。
- **SDK の入手元**：アプリのテンプレートに `src/kumi-sdk.js` と型定義 `kumi-sdk.d.ts` が入っています。変更したり古いバージョンに差し替えたりしないでください（プロトコルのバージョンが違うと、`ready()` が「Kumi のアプリプロトコルは …、このアプリの SDK は … です。kumi-sdk.js を更新してください」というエラーを出します）。
- **Kumi の中でだけ使える**：`kumi` はアプリが Kumi に埋め込まれているときだけ存在し、そうでなければ `undefined` です。ほかのサイトに埋め込むと「Kumi に接続できませんでした」と表示されます。
- **上限**：利用者 1 人あたり、アプリ 1 つにつき 1 分間に最大 120 回の呼び出し（ページとツールの合計）。
:::

## いちばん早い方法：Kumi に言う

API を覚えなくても、アプリの「改善を続ける」か会話でそのまま言えます。

> 在庫準備アプリにボタンを追加して：チェックした SKU を共有の表「補充申請」に書き込む。書き込む前の確認はいらないけど、誰が送ったかは記録して。

> ダッシュボードの上部に KPI を追加して：直近 7 日間の広告費と ROAS。オントロジーの定義で、数字の下に出典を表示して。

> 「Kumi に説明を書かせる」ボタンを追加して。選んだキャンペーンをエージェントに渡し、回答をストリームで表示して。

Kumi はコードを変更し、`kumi-app.json` に必要な権限を加え、ビルドして公開の確認カードを出します。以下は各モジュールの使い方で、Kumi が何を書いたかを理解するのに役立ちます。

## Kumi がすること、アプリがすること

| 場面 | Kumi（ホスト）がすること | アプリのコードがすること |
|---|---|---|
| 身元 | アプリを開いた人として、呼び出しを毎回実行する | 認証情報を保存も送信もしない |
| 権限 | 照合：アプリが使える → インストール済み → 権限が許可済み → レート制限 → 実行 → 操作ログ | `kumi-app.json` で使う権限を申請する |
| 書き込み操作 | 確認カードを出し、許可されて初めて実行する。変更されたパラメータを返すこともある | ユーザーがボタンを押したあとにだけ呼び、「拒否」に対処する |
| 数字 | オントロジーの定義で計算し、出典の文言を付ける | 数字と `sourceLabel` をそのまま表示する |

## まずハンドシェイク

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
const info = await kumi!.ready();          // { protocol, appRef, version }
const me = await kumi!.user.get();          // { user: { id, name }, workspace: { id, name }, role }
```

`user.get` には権限 `user.read` が必要です。失敗した呼び出しはすべて `KumiError { status, message, code?, details? }` を投げます。

## モジュールの一覧

| モジュール | メソッド | 必要な権限 | 説明 |
|---|---|---|---|
| ユーザー | `user.get()` | `user.read` | 名前、ワークスペース、ロール |
| キーバリューのデータ | `data.user.get / set / list / delete`、`data.shared.…` | `data.user` / `data.shared` | 好み、下書き、画面の状態。1 つの値は 256 KB まで。共有データの書き込みには一般メンバー以上が必要（閲覧者は自分の分だけ書ける） |
| データテーブル | `tables.<表名>.insert / insertMany / get / update / delete / query / count / aggregate`、`tables.list()` | 個人の表は `data.user`、共有の表は `data.shared` | 表は `kumi-app.json` の `tables` で宣言する。共有の表への書き込みには一般メンバー以上が必要 |
| アセット | `assets.search / read / query / file / list` | `assets.read` | 読み取りのみ。利用者の権限でページ、ファイル、データテーブル、会話を検索・読み取りする |
| アセット | `assets.save` | `assets.write` | 結果を新しいページやファイルのアセットとして保存する |
| オントロジー | `ontology.describe / query / metric / resolve`、`ontology.sourceLabel(result)` | `ontology.read:<オントロジーの識別子>`（`ontology.use` から生成） | Kumi と同じ定義 |
| オントロジーのアクション | `ontology.action(name, { object?, toIds?, params? })` | `ontology.action:<アクション>`（`ontology.actions` から生成） | 毎回確認カードが出る |
| システム連携 | `integrations.call(integration, action, input?)` | `integrations.call:<連携の識別子>` | 利用者自身の認証情報を使う。書き込みアクションでは確認カードが出る |
| エージェント | `agents.chat(slot, input, { sessionId?, onText?, onDelta?, onEvent?, signal? })` | `agents.chat:<スロット>` | ストリーム。モデルの料金がかかる |

## オントロジー：数字は必ず Kumi に計算させる

```ts
const r = await kumi!.ontology.metric("platform_roas", {
  period: "last_30_days", groupBy: ["marketing_initiative", "date"], grain: "week", mine: true,
});
label.textContent = kumi!.ontology.sourceLabel(r);   // 「ROAS（媒体報告値） · リアルタイム · Meta、Google Ads を含む」
```

- `metric(name, q)`：`period` は必須です（`today`、`yesterday`、`last_7_days`、`last_14_days`、`last_30_days`、`last_90_days`、`this_week`、`last_week`、`this_month`、`last_month`、または `{ from, to }`）。`groupBy` には指標が「分けられる」ディメンションしか使えません。`compare: "previous_period"` を付けると各行に `previous` と `change` が付きます。`mine: true` は利用者が担当する対象だけを計算し、`segment` は特定のセグメントだけを計算します。
- `query(type, q)`：`where`、`sort`（降順は `-` を付ける）、`limit` 1〜200、`cursor`、`period`、`segment`、`mine`、`include`、`select`。リアルタイムのタイプは 1 回に最大 1,000 件取得し、ページはめくりません。`truncated: true` のときはデータが不完全であることを示してください。
- `resolve(text, { type?, limit? })`：ユーザーが入力した呼び方をオブジェクトの候補として特定します。
- `describe()`：データの取得で `ontology_unavailable` が返ったときだけ呼び、`reason` を取得して空の状態の表示に使います。名前はアプリを作るときに確定しておき、開くたびに定義を読まないでください。
- `action(...)`：次のセクションを参照してください。
- オントロジーの読み取りは既定で 90 秒待ち、時間になると `KumiError`（504、`code: "timeout"`）で終わります。`createKumi({ invokeTimeoutMs })` で既定値を変えられ、1 回の呼び出しでは `timeoutMs` を渡します。

## 書き込み操作：オントロジーのアクションと連携の書き込みアクション

```ts
try {
  const r = await kumi!.ontology.action("pause_campaign", { object: row._oid });
  if ("submitted" in r) toast(r.message);         // レビューが必要と決められている：送信済みで、今回は実行していない
  else if (!r.ok) warn(r.message);                 // 結果不明：プラットフォームで確認し、もう一度押さない
} catch (e) {
  if (e instanceof KumiError && e.code === "rejected") return;   // 利用者が拒否を押した。エラーではない
  showError((e as Error).message);
}
```

- 呼び出すたびにまず Kumi の確認カードが出て（エージェントがアクションを実行するときと同じもの）、利用者が許可して初めて Promise が返ります。利用者がカードでパラメータを変えることもあるので、戻り値を正としてください。
- 利用者がボタンを押したあとにだけ呼び、ページの読み込み時、タイマー、ループの中では呼ばないでください。
- `integrations.call` の書き込みアクションも同じく先に確認します（連携の作者がそのアクションを確認不要に設定している場合を除く）。読み取りアクションはそのまま実行され、`{ ok, status, data, truncated }` を返し、レスポンスが 256 KB を超えると切り詰められます。
- ツールのコード（`tools.js`）の中の書き込み操作は、別に確認されません。そのツールの呼び出し自体がすでに確認されているからです。

## データテーブル

```ts
const t = kumi!.tables.restock;
await t.insert({ sku: "SG-42", qty: 120, note: "双 11 前补到 300 双" });
const { rows, nextCursor } = await t.query({ where: { qty: { gte: 100 } }, sort: "-_createdAt", limit: 50 });
const { groups } = await t.aggregate({ groupBy: "sku", metrics: [{ op: "sum", column: "qty" }] });
```

- 列の型：text、long_text、number、currency、percentage、date、datetime、boolean、single_select、multi_select、link、email、user、json。
- 照会の条件は `eq / ne / gt / gte / lt / lte / contains / in / empty` で、すべて「かつ」です。1 ページは最大 200 行です。
- 書き込みエラーの `code`：`invalid_row`（`details.column`）、`unknown_column`、`unique_violation`（409、`details.columns`）、`row_not_found`、`conflict`（`expectedUpdatedAt` が一致しない）、`not_row_creator`、`row_limit` / `quota_exceeded` など。重複の確認は一意制約に任せ、「先に照会してから挿入」はしないでください。
- 容量はプランによります。アプリごとのデータ総量（フリー 5 MB、スターター 20 MB、プロ 100 MB）、表ごとの行数（1 万 / 5 万 / 20 万行）、1 行は 64 KB まで。

## エージェント

```ts
const ctrl = new AbortController();
const res = await kumi!.agents.chat("assistant", "按这 5 个 SKU 写一段补货说明", {
  onText: (answer) => (box.textContent = answer),   // 現在の回答の全文。表示にはこれを使う
  signal: ctrl.signal,
});
// res = { sessionId, runId, status, text, error?, errorDetail? }
```

- スロットは `kumi-app.json` の `agents` で宣言し、利用者がインストール時にスロットごとにエージェントを選びます（一覧の先頭は Kumi。紐付けていない、または紐付けたエージェントが削除された場合は Kumi が答えます）。
- `onText` は現在の回答の全文を渡し（途中の言葉は取り消されます）、`onDelta` は追加された差分だけを渡します。
- 実行中に確認が必要な操作は、利用者がアプリの上の確認バーで対応します。ツールのコードからは `agents.chat` を呼べません。

## 会話の中にあるときの追加の機能

アプリのツールが `ui` を宣言している場合、会話のそのステップにはアプリ自身の画面が表示され、ページで次のものが使えるようになります。`host`（`view`：`inline` 会話のカード / `side` 右側の分割パネル / `page` アプリのページ、さらに `theme`、`locale`）、`toolInput()`、`onToolResult(cb)`、`onToolCancelled(cb)`、`callTool(name, args)`（このアプリのツール。書き込みツールはユーザーが確認）、`sendMessage(text)`（会話の中でだけ）、`updateModelContext(…)`、`requestDisplayMode("inline" | "side")`、`openLink(url)`（Kumi が先に確認）、`onTeardown(cb)`（折りたたまれる前に最大 0.5 秒待つので、下書きを `kumi.data.user` に保存するのに使う）。標準のヘッダーは `pageHeader({ title, description?, actions? })` を使います。

## よくあるエラーと対処

| `code` / ステータス | 起きるとき | どうするか |
|---|---|---|
| `permission_denied`（403） | アプリが申請していない、または利用者が許可していない権限。`details` に `{ scope, label, declared }` が付く | アプリのページの上に案内バーが出る：許可する、権限を追加する、または作成者に直してもらう |
| `ontology_forbidden`（403） | 利用者が宣言されたオントロジーを見られない | ページ全体に message を表示する |
| `ontology_unavailable`（409） | オントロジーが公開されていない、削除された、識別子が変わった | `describe()` を呼んで理由を取得し、空の状態を表示する |
| `unknown_type` / `unknown_metric` / `bad_query` / `bad_filter`（400） | 名前の書き間違い、条件の誤り。`mine` のときに担当者がいない | コードの問題：オントロジーの名前を使う |
| `metric_unavailable`（400） | 指標がまだ計算できない | そのカードに理由を表示し、ほかのブロックはいつもどおり |
| `integration_missing` / `integration_not_connected`（409） | データソースが接続されていない、または利用者が自分のアカウントを接続していない | 「接続と機能 → システム連携」で接続するよう案内する |
| `action_check`（400） | アクションが今回は実行できない（入力規則に反するなど） | message を表示する |
| `rejected` | 利用者が確認カードで拒否した | 何もしなくてよい |
| `timeout`（504） | オントロジーの読み取りがタイムアウトした | 範囲を狭めるか、再試行する |
| 429 | 1 人 1 アプリにつき 1 分間に 120 回を超えた | リクエストをまとめる：`metric` 1 回に `groupBy` を付け、オブジェクトごとにループで呼ばない |

エラーはブロックごとに処理してください。指標が 1 つ計算できないだけで、ページ全体を真っ白にしないでください。

## よくあるケースと境界

- **人によって見える数字が違う**：アプリは利用者として動くので、データの範囲も、リアルタイム照会に使うプラットフォームのアカウントも利用者自身のものです（たとえばその利用者が Google Ads を接続していない）。
- **個人情報**：メールアドレスや電話番号などは結果の中ですでにマスクされていて、アプリは元の値を受け取れず、その一部の値で絞り込むこともできません。
- **プレビューのデータ**：公開前のプレビューはプレビューを開いた人として動き、データテーブルは本番のアプリとは別で、ライブラリでの名前は「アプリ名（プレビュー） · 表名」です。
- **キー**：コードや `tools.js` に書かないでください。認証が必要な外部サービスを呼ぶなら、先にシステム連携として接続し、`integrations.call` を使ってください。

完全な型とマニフェストのフィールドは [アプリのマニフェストのリファレンス](/ja/dev/ref/app-manifest/) を参照してください。

## うまくいかないとき

- 権限の案内、公開の失敗、データ取得のエラー：「[アプリが作れない・開けない、スキルのスクリプトのエラー、環境変数の不足](/ja/troubleshoot/apps-skills/)」を参照してください。

## 関連記事

- [オントロジーを読み、書き込みツールを持つアプリを書く](/ja/dev/app-quickstart/)
- [アプリとは](/ja/apps/what-are-apps/)
- [アプリを使う、インストールする](/ja/apps/use-install/)
- [レシピ：REST API と Kumi の拡張](/ja/dev/recipes/build/)

関連する考え方：[どこで使っても同じ Kumi](/ja/philosophy/same-kumi-everywhere/) · [正しく計算し、計算方法を説明できる](/ja/philosophy/traceable-numbers/)
