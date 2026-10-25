---
title: レシピ：REST API と Kumi の拡張
description: API キーで実行を始める、安全な再試行と続きからの読み取り、確認待ちの実行への対応、評価の CI への組み込み、402 / 409 / 429 への対処。スクリプト付きのスキルを書く、オントロジーのエクスポートとインポート、オントロジーを読むアプリを書く、出典付きのカードを出す、プレビュー付きのシステム連携のアクションを定義する（10 のレシピ）。
type: recipe
audience: agent
assets: [agent, skill, app, ontology, connection]
capabilities: [X02, X07, X12, X13]
philosophy: [same-kumi-everywhere, one-gate, traceable-numbers]
roles: [owner, editor]
plans: [pro, enterprise]
verified: 2026-10-25@fff2ba85
---

このページはコーディングエージェントと、連携のコードを書く開発者向けです。前半の 5 つのレシピは、API キーで自社のシステムから Kumi を呼び出します（実行の開始、結果のストリーム読み取り、ネットワーク切断時の再試行、確認待ちへの対応、評価の実行、課金とレート制限のエラーへの対処）。後半の 5 つのレシピは Kumi そのものを拡張します（スキル、オントロジーの定義、アプリ、カード、システム連携）。どのレシピもまず目的と制約を書き、続いてコピーできる呼び出しの順番と JSON、期待する結果、分岐、完了の判定、人に渡すもの、やってはいけないことを示します。

なぜレシピどおりにやるのか。REST と拡張は Kumi と同じアセットと同じ確認の関門を使います（「[どこで使っても同じ Kumi](/ja/philosophy/same-kumi-everywhere/)」）。書き込み操作は API でも同じように止まって人を待ちます（「[影響のあることはすべて同じ関門を通る](/ja/philosophy/one-gate/)」）。スキルやアプリで出す数字にも出典が必要です（「[正しく計算し、計算方法を説明できる](/ja/philosophy/traceable-numbers/)」）。これらの制約を飛ばした書き方は、サーバーに拒否されるか、チームが安心して使えないものになります。

## 共通の約束

- **アドレス**：REST の接頭辞は `https://<あなたの Kumi のアドレス>/api` で、以下では `$KUMI` と書きます。
- **認証**：`Authorization: Bearer kumi_…`。キーはオーナーが **ワークスペース設定 → API キー** で作成し（プロ、エンタープライズ）、権限は作成者を超えません。Kumi のメインアシスタントを呼ぶときは、キーで Kumi を選んでおく必要があります。「[API キーで Kumi を呼び出す](/ja/dev/api-guide/)」を参照してください。
- **エラーの形式**：`{ "error": "説明", "code"?: "…", "details"?: {…} }`。説明は `x-locale: zh|en|ja` リクエストヘッダーの言語で返ります。同時実行がいっぱい（429、5 秒）、順番待ちがいっぱい（429 `queue_full`、10 秒）、同じ Idempotency-Key を処理中（409、1 秒）には `Retry-After` が付きます。1 分あたり 60 回の 429 には付かないので、自分で間隔をあけます。例の戻り値は中国語のデモワークスペースのもので、日本語で受け取るには `x-locale: ja` を付けます。
- **上限**：キーごとに 1 分あたり 60 回のリクエスト。`POST /agents/:id/runs` は順番待ちにならず、枠がいっぱいならそのまま 429 です。`POST /sessions/:id/runs` は順番待ちになり、ワークスペースで順番待ちの実行は最大 20 件です。[上限とクォータ](/ja/dev/ref/limits/) が正です。
- 完全な API は [REST のリファレンス](/ja/dev/ref/rest/)、エラーコードは [エラーコードのリファレンス](/ja/dev/ref/errors/) を参照してください。

## 21. API キーで実行を 1 回始め、結果をストリームで読む

**目的**：データチームが「毎週月曜 9 時に Kumi に広告の振り返りを出させ、結果をうちのダッシュボードに書き込みたい」と言う。**制約**：キーの権限は利用可能か編集可能（読み取り専用のキーでは実行を始められません）。キーの「アクセスできるエージェント」で Kumi を選んでおく必要があります。実行はワークスペースのクレジットを使います。実行中に何かを変えるときは止まって人を待ちます（レシピ 23）。API キーで始めた実行にはカードがなく、人に質問せず、アプリのツールも使いません。

**前提**：オーナーがキーを作成済み（プロ、エンタープライズ）で、「アクセスできるエージェント」で Kumi を選んでいること。ワークスペースにクレジットか独自のキーのモデルがあること。

**呼び出しの順番**

1. Kumi のエージェントの ID を探します。

   ```bash
   curl -s "$KUMI/resources" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   返った配列の中から、`kind` が `"agent"` で `data.system` が `"kumi"` の項目を探し、`id` を取ります。

2. 開始してストリームで読みます。

   ```bash
   curl -N -X POST "$KUMI/agents/$KUMI_AGENT_ID/runs?stream=1" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -H "Idempotency-Key: weekly-review-2026-11-17" \
     -d '{"input":"复盘上周（周一到周日）Meta 与 Google Ads 的投放：先写结论，再列 ROAS（平台口径）最低的 3 个广告活动和可能原因。","sessionName":"每周复盘 · 11/17"}'
   ```

3. SSE をフレームごとに読みます。各フレームは `id: <番号>` と `data: <JSON>` で、JSON は `{ "id", "type", "data", "createdAt" }` です。`type: "text_delta"` の `data.delta` を順につなげると回答になり、`type: "run_finished"` が来たら終わりです。

   ```json
   { "id": 57, "type": "run_finished", "data": { "status": "completed", "error": null, "inputTokens": 18233, "outputTokens": 912, "toolCalls": 4 }, "createdAt": 1793066431877 }
   ```

**分岐**：`data` が `{ "type": "reconnect" }` → サーバーが再起動したので、レシピ 22 に沿って続きから読みます。コメント行 `: ping` → ハートビートなので無視します。`approval_required` → レシピ 23。403「この API キーでは Kumi が選択されていません」→ オーナーに Kumi を選んだキーを作り直してもらいます。HTTP 402 / 409 / 429 → レシピ 25。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：`run_finished` を受け取り、`data.status === "completed"` であること。

**人に渡すもの**：実行が失敗したときの `data.error`。会話は Kumi で全体を見られます（`GET $KUMI/runs/:id` が `sessionId` を返します）。

**やってはいけないこと**：読み取り専用のキーで実行を始めないでください。キーをフロントエンドのコードやリポジトリに書かないでください（シークレットの管理か環境変数を使います）。`text_delta` だけをつなげて、`run_finished` の状態を無視しないでください。

## 22. ネットワークが切れても重複して始めない：Idempotency-Key と続きからの読み取り

**目的**：呼び出し側がタイムアウトやネットワークの切断のあとに再試行しても、1 回だけ実行されるようにします。**制約**：`Idempotency-Key` は最長 255 文字で、ワークスペース内で一意です。イベントの番号は単調に増え、データベースに保存されているので、どのインスタンスからでも続きを送れます。

**前提**：レシピ 21 と同じ。

**呼び出しの順番**

1. 「論理的に 1 回の実行」ごとに決まったキー（例：`weekly-review-2026-11-17`）を使います。再試行のときは**同じキー**で同じリクエストを送ります。
2. 実行がすでに始まっていれば 200 が返ります。

   ```json
   { "runId": "run_8c1f…", "sessionId": "…", "reused": true }
   ```

   このとき実行は繰り返されないので、`runId` で結果を読めば十分です。

3. 前の同じキーのリクエストがまだ起動中：409「同じ Idempotency-Key のリクエストを処理中です。しばらくしてからもう一度お試しください」と `Retry-After: 1` が返ります。1 秒待ってから送ります。
4. イベントを続きから読みます。最後に受け取った `id` を記録しておき、再接続します。

   ```bash
   curl -N "$KUMI/runs/$RUN_ID/events" -H "Authorization: Bearer $KUMI_API_KEY" -H "Last-Event-ID: 57"
   ```

   `?after=57` と書くこともできます。58 番目のイベントから `run_finished` まで続けて送られます。

**分岐**：実行の開始に失敗した場合（例：402）、枠は解放されるので、同じキーで再試行できます。キーが 255 文字を超える → 400 になるので、リクエストを送る前に短くするか、ハッシュに置き換えてください（2 つの違うキーが同じものとして扱われないよう、サーバーが代わりに切り詰めることはありません）。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：同じキーに対応する `runId` が最大 1 つであること。`run_finished` まで読めたこと。

**人に渡すもの**：なし。

**やってはいけないこと**：再試行のたびに新しいキーを作らないでください。切断後に `Last-Event-ID` を付けずに最初から読み、回答を 2 回つなげないでください。

## 23. 実行が awaiting_approval で止まった：あなたのシステムが判断する

**目的**：実行中に Kumi がキャンペーンを停止しようとし、あなたのシステムがルールに沿って承認または拒否します。**制約**：判断できるのは**この実行を始めた人だけ**です（キーは作成者の身元に従うので、同じ人が作ったキーを使います）。キーは利用可能以上が必要です。1 回の確認は既定で 30 分待ちます。広告プラットフォームを変えることは、担当者に Kumi で確認してもらうのがおすすめです。

**前提**：レシピ 21 と同じ。キーと実行を始めたキーが同じ人の作ったものであること。

**呼び出しの順番**

1. イベントストリームに次が現れます。

   ```json
   { "id": 33, "type": "approval_required", "data": { "actionId": "act_…", "name": "暂停广告活动", "tool": "…", "args": { … }, "timeoutSeconds": 1800, "requestedBy": { "id": "…", "name": "…" }, "preview": { "component": "diff", … } }, "createdAt": 1793066410000 }
   ```

   実行の状態（`GET $KUMI/runs/:id`）は `awaiting_approval` です。

2. 判断します。

   ```bash
   curl -X POST "$KUMI/actions/$ACTION_ID/decision" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"approved": false, "reason": "大促期间不暂停广告，请负责人周一在 Kumi 里再看"}'
   ```

   これは拒否の例で、`reason` は Kumi に伝わり、Kumi はそれに沿ってその後の進め方を調整します。`approved: true` のときは `args` を付けてパラメータを変えられますが、変えられるのはプレビューで編集可能と印の付いたパスだけです。広告プラットフォームを変えるような影響のあることでは、あなたのシステムは拒否か担当者への引き渡しだけにし、担当者に Kumi で確認してもらうことをおすすめします。システムによる自動承認は、Kumi の内部で取り消しのきくアクション（例：データテーブルに 1 行書き込む）にだけ使ってください。

3. イベントストリームに `approval_decided` が現れ、実行は `run_finished` まで続きます。

**分岐**：403「このステップを確認できるのは、この実行を始めた人だけです」→ 実行を始めた人が作ったキーに替えます。402 → プランにこの書き込み操作が含まれていないので、確認は待ったままになります（レシピ 25）。400「プレビューで示された項目のみ修正できます」→ `args` で編集できないフィールドを変えています。確認不要のリストは API キーでは設定できません。Kumi のメインアシスタントの「今後は自動で実行」は、本人が会話の確認カードでチェックするしかありません（キーで `POST $KUMI/agents/:id/auto-approve` を呼ぶと 403「この操作にはログインが必要です。API キーは使用できません」が返ります）。専用エージェントのリストは、編集権限のある人がログインしてエージェントの設定で変えます。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：`approval_decided` を受け取り、その後 `run_finished` になること。

**人に渡すもの**：はっきりしたルールのない判断（担当者に回し、Kumi で対応してもらう）。

**やってはいけないこと**：すべてのリクエストを無条件に自動承認しないでください。MCP トークンでこの API を呼ばないでください（すべて 403）。

## 24. 評価を CI に組み込む

**目的**：エージェントの指示やスキルを変えるたびに、CI で評価セットを 1 回実行し、合格率がしきい値を下回ったら失敗にします。**制約**：評価の開始には編集者以上（キーの権限は「編集可能」）が必要です。エージェントを限定したキーでは、範囲内のエージェントしか評価できません。プランはスターターから。評価は会話を抽出して判定モデルに送ります。

**前提**：キーの権限が「編集可能」であること。対象のエージェントに評価セットがあること（Kumi の評価ページで作成し、`setId` を取得）。プランがスターター以上であること。

**呼び出しの順番**

1. 評価セットのタスクを始めます。

   ```bash
   curl -s -X POST "$KUMI/evals/runs" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"kind":"dataset","agentId":"'"$AGENT_ID"'","setId":"'"$EVAL_SET_ID"'"}'
   ```

   201 と今回のタスクの詳細（`id`、`status` を含む）が返ります。

2. ポーリングします（間隔は 10〜30 秒。1 分あたり 60 回の上限に注意）。

   ```bash
   curl -s "$KUMI/evals/runs/$EVAL_RUN_ID" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   `status` が `running` から `completed`（または `cancelled`）に変わります。`summary` は次のような形です。

   ```json
   { "passRate": 0.86, "metrics": { "…": { "name": "…", "key": "…", "avg": 0.9, "passRate": 0.9, "n": 20 } }, "errors": 0 }
   ```

   `previous`（同じ評価セットの前回のタスクの集計）もあり、後退していないかを比べられます。

3. CI の判定：`summary.passRate` がしきい値を下回ったらパイプラインを失敗にし、`$KUMI` のタスクのリンクをログに書きます。

**分岐**：402 `plan_required`（`feature: "evals"`）→ プランに評価が含まれていません。ケースごとの時間上限を超えたものはエラーとして記録され、`summary.timeouts` に数えられます。ケースの中で確認が必要な書き込み操作に出会うと実行は拒否され（プレビュー付きの書き込み操作は「プレビューを出した」として記録）、実際にプラットフォームを変えることはありません。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：`status === "completed"` で、`summary.passRate` に沿って合格 / 不合格を出したこと。

**人に渡すもの**：点数の低いケースの一覧（Kumi の評価ページで確認）。

**やってはいけないこと**：1 秒ごとにポーリングしないでください。評価セットを本番データのテストとして扱わないでください（評価は実際にデータを取得するので、クレジットに注意）。

## 25. 402 / 409 / 429 への対処

**目的**：呼び出しが失敗したとき、ユーザーに正しい案内と次の手順を示します。**制約**：ステータスコードだけでなく `code` で処理します。402 は再試行しないでください。

**前提**：レシピ 21 に沿って実行を始められること。

| ステータス · code | 起きるとき | あなたのシステムがすること |
|---|---|---|
| 402 `credits_exhausted` | ワークスペースの今月の Kumi モデルのクレジットを使い切っていて、開始前に拒否され、実行は作られない | 「今月のクレジットを使い切りました」と伝え、オーナーに「プランと請求」でクレジットを買ってもらう。再試行しない |
| 402 `plan_required` | プランにその機能が含まれていない（`details.feature`：`apiKeys`、`evals`、`writeActions`、`model_tier` など）、または上限に達した（`details.limit`、`details.used`） | `details.plan` へのアップグレードを案内する。再試行しない |
| 402 `payment_overdue` / `models_paused` | 契約の支払いが 14 日以上遅れている / リスク管理で Kumi モデルが停止された | オーナーに請求の対応かプラットフォームへの連絡を頼む。独自の API キーのモデルはそのまま使える |
| 409（同じ Idempotency-Key を処理中） | レシピ 22 を参照 | `Retry-After`（1 秒）に従って再試行する |
| 409「この会話は実行中です。完了を待つか、現在のタスクを停止してください」 | 同じ会話で同時に動かせる実行は 1 つだけ | `run_finished` を待つか、`sessionId` を付けずに新しい会話を開く |
| 429（`code` なし）「同時実行数が上限に達しました。しばらくしてからもう一度お試しください」または「このワークスペースで同時に実行できるタスクの上限（N 件）に達しました…」 | `POST /agents/:id/runs` で開始したときに同時実行の枠がいっぱい（この API は順番待ちにならない） | `Retry-After`（5 秒）に従って再試行する |
| 429 `queue_full` | `POST /sessions/:id/runs` でだけ出る：ワークスペースで順番待ちの実行がすでに 20 件 | `Retry-After`（10 秒）に従って指数バックオフする |
| 429（`code` なし）「この API キーは 1 分あたり最大 60 回までリクエストできます。しばらくしてからもう一度お試しください」 | このキーのリクエストが多すぎる | レスポンスに `Retry-After` はないので、自分で間隔をあける（例：60 秒待つ）。ポーリングはイベントストリームに切り替える |

例：

```json
{ "error": "排队的任务已经有 20 个了，请等前面的完成后再发", "code": "queue_full" }
```

**分岐**：402 が確認のときに起きた（許可して実行する前にプランを確認する）→ 確認は待ったままなので、アップグレードしてからもう一度押せば十分です。

**完了の判定**：どのエラーにも対応するユーザーへの案内があり、402 は再試行せず、429 では間隔をあけている（`Retry-After` があればそれに従い、なければ自分で待つ）こと。

**人に渡すもの**：アップグレードやクレジット購入の判断。

**やってはいけないこと**：429 ですぐに再試行しないでください。402 をネットワークのエラーとして再試行しないでください。

## 26. スクリプト付きで、専用の API キーを使うスキルを書く

**目的**：「為替 API を呼ぶスキルを書いて。キーは metadata.env で宣言して」。**制約**：アップロードには編集者以上が必要です（エージェントを限定しないキーでも API でアップロードできます）。環境変数の**値は Kumi の画面でしか入力できません**（API はログインしか受け付けません）。スクリプトは `scripts/` の下でだけ実行され、実行のたびにユーザーの確認が必要です。

**前提**：キーの権限が「編集可能」で、エージェントを限定していないこと。プラットフォームで実行サービスが有効になっていること（スクリプトを動かすため）。

**呼び出しの順番**

1. 「[クイックスタート：10 分でスクリプト付きのスキルを作る](/ja/dev/skill-quickstart/)」に沿ってディレクトリを作ります。

   ```text
   fx-convert/
   ├── SKILL.md        # frontmatter: name: fx-convert / description / metadata: { env: "FX_API_KEY", version: "1.0" }
   └── scripts/convert.py
   ```

   `metadata.env` は**1 つの文字列**で書きます：`env: "FX_API_KEY"`。

2. まとめてアップロードします。

   ```bash
   zip -r fx-convert.zip fx-convert
   curl -s -X POST "$KUMI/skills" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d "{\"filename\":\"fx-convert.zip\",\"base64\":\"$(base64 < fx-convert.zip | tr -d '\n')\"}"
   ```

   成功すると 201 とスキルのリソース（`kind: "skill"`、`name: "fx-convert"`）が返ります。

3. ユーザーに **接続と機能 → スキル → 為替換算 → 環境変数** で `FX_API_KEY` の横の **入力する** を押してもらいます。

**分岐**：400 の文言と直し方は「[スキルのデバッグとよくあるエラー](/ja/dev/skill-debug/)」を参照してください（名前に大文字がある、説明が 1024 文字を超える、`env` をリストで書いた、ディレクトリ名が一致しない）。409「同じ名前のスキルがすでにあります」→ 名前を変えるか、Kumi で元のスキルを更新します。回答の下に「「fx-convert」には環境変数 FX_API_KEY が必要です」と表示される → まだ誰も値を入力していません。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：アップロードが 201 を返し、環境変数が入力済みで、ユーザーが通貨をまたぐ質問をしたときに Kumi がこのスキルを読み込んだこと。

**人に渡すもの**：環境変数の入力。初回の実行時の「このスキルのスクリプトに環境変数 FX_API_KEY が渡されます」の確認。

**やってはいけないこと**：キーをスクリプトや `SKILL.md` に書かないでください。本文に「スクリプトの実行は確認不要」と書かないでください（効果はありません）。

## 27. オントロジーの定義をエクスポートし、変更してインポートし直す

**目的**：「共通オントロジーをエクスポートして、インプレッション単価（CPM）の指標を追加し、下書きとしてインポートして」。**制約**：エクスポートとインポートは **API キーを受け付けます**。キーは「編集可能」で、作成者がこのオントロジーの編集権限を持っている必要があります（利用可能 / 読み取り専用のキーでインポートすると 403「このアセットの閲覧権限しかありません」）。インポートは下書きに入るだけです。**共通オントロジーはキーで公開できません**（403「共通オントロジーの変更を公開できるのは共通オントロジーの管理者のみです」。オーナーがログインして画面から公開します）。シナリオ別オントロジーは編集権限があればキーで公開できます。

**前提**：キーの権限が「編集可能」で、作成者がこのオントロジーの編集権限を持っていること。

**呼び出しの順番**

1. 現在の下書きをエクスポートします（`?v=3` で公開済みの v3 をエクスポート）。

   ```bash
   curl -s "$KUMI/ontology/core/export" -H "Authorization: Bearer $KUMI_API_KEY" > core.json
   ```

   `{ "format": "kumi.ontology/1", "name": "公共本体", "layer": "core", "slug": "core", "v": null, "definitionHash": "…", "definition": { … } }` が返ります。

2. 現在の下書きのハッシュを取得します：`curl -s "$KUMI/ontology/core" -H "Authorization: Bearer $KUMI_API_KEY"` の `data.draftHash`。
3. `definition.metrics` に 1 項目追加し（例は「[オントロジーの定義のエクスポート、変更、インポート](/ja/dev/ontology-format/)」を参照）、`definition` の部分だけをインポートし直します。

   ```bash
   jq '{definition: .definition, expectedDraftHash: "'"$DRAFT_HASH"'"}' core.json | \
     curl -s -X POST "$KUMI/ontology/core/import" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" -d @-
   ```

   このオントロジーの詳細と `changes`（元の下書きとの差分）が返ります。

4. ユーザーに伝えます：下書きを更新したので、オントロジーのページで差分を見て **公開** を押してください。

**分岐**：409 `conflict`「下書きがほかのメンバーによって変更されました。再読み込みしてからもう一度変更してください」→ エクスポートし直し、マージしてからインポートします。400 `invalid_definition`（`details.issues`）→ 問題の一覧に沿って直します。400「定義が大きすぎます。最大 2 MB です」。シナリオ別オントロジーなら、続けて `GET $KUMI/ontology/<slug>/publish-check` を呼んでから `POST $KUMI/ontology/<slug>/publish { "expectedDraftHash": "…" }` を呼べます。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：インポートが 200 を返し、`changes` に追加した指標があること。

**人に渡すもの**：共通オントロジーの公開。

**やってはいけないこと**：エクスポートの外側ごと `definition` として渡さないでください（外側には `types` がないので、下書きが空になります）。`expectedDraftHash` を付けずにほかの人の下書きを上書きしないでください。

## 28. オントロジーを読み、書き込みツールを持つアプリを書く

**目的**：「ROAS を読み、キャンペーンを停止でき、エージェントに書き込みツールを渡すアプリを作って」。**制約**：アプリは Kumi が会話の中で構築して公開します（編集者以上、ワークスペースでアプリの公開と実行サービスが有効）。アプリは利用者本人として動きます。オントロジーのアクションと書き込みツールは毎回確認されます。

**前提**：編集者以上であること。ワークスペースでアプリの公開が有効で、プラットフォームで実行サービスが有効であること。共通オントロジーが公開済みであること。

**呼び出しの順番**

1. Kumi の会話で要件を説明し、`kumi-app.json` の要点を Kumi に渡します。

   ```json
   {
     "manifestVersion": 2,
     "name": "ROAS 盯盘",
     "permissions": ["user.read", "data.shared"],
     "ontology": { "use": ["core"], "actions": ["pause_campaign"] },
     "tables": [ { "name": "watchlist", "title": "待观察", "scope": "shared", "columns": [ { "name": "campaign_oid", "type": "text", "required": true }, { "name": "reason", "type": "long_text" } ] } ],
     "tools": [ { "name": "add_to_watchlist", "description": "把一个广告活动加进团队的「待观察」清单。", "parameters": { "type": "object", "properties": { "campaign_oid": { "type": "string" }, "reason": { "type": "string" } }, "required": ["campaign_oid", "reason"] }, "effect": "write" } ],
     "network": [],
     "backend": null
   }
   ```

   `ontology.use` から権限 `ontology.read:core` が、`ontology.actions` から `ontology.action:pause_campaign` が生成されます。

2. ページでは `kumi.ontology.metric("platform_roas", { period: "last_7_days", groupBy: ["campaign"] })` でデータを取り、数字の横に `kumi.ontology.sourceLabel(result)` を表示します。停止には `kumi.ontology.action("pause_campaign", { object: oid })` を使います。
3. `tools.js` は `add_to_watchlist(args, { kumi })` をエクスポートし、`kumi.tables.watchlist.insert(...)` を使います。
4. Kumi が公開前に確認カードを出し、ユーザーが許可すると公開されます。

**分岐**：「アプリが使う権限をまだ申請していません」で公開が拒否される → コードで使う `data.*` / `assets.*` を `permissions` に書く必要があります。`ontology_unavailable` → オントロジーが公開されていません。利用者がアクションを実行して 403 → その利用者にオントロジーの編集権限がありません。詳しくは「[オントロジーを読み、書き込みツールを持つアプリを書く](/ja/dev/app-quickstart/)」と「[アプリ SDK](/ja/dev/app-sdk/)」を参照してください。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：アプリが公開され、開いたときに認証ページに「共通オントロジーを読み取る（指標、オブジェクト）」「オントロジーのアクション「キャンペーンを一時停止」を実行する（毎回確認します）」が並ぶこと。

**人に渡すもの**：公開の確認。利用者が初めて開くときの権限の確認。

**やってはいけないこと**：フロントエンドで ROAS を自分で計算しないでください。ページの読み込み時に `ontology.action` を呼ばないでください。サードパーティのキーを `tools.js` に書かないでください。

## 29. スキルで出典付きの指標カードを出す

**目的**：スキル「11.11 の速報」で、Kumi に KPI カードで ROAS と広告費を表示させ、どの数字にも出典を付けます。**制約**：カードが出るのは画面のある会話だけです（API キーや外部クライアントから始めた実行にはカードがありません）。カードの数字は、この会話のツールの結果の中に見つかる必要があり、見つからなければカード全体が文章に格下げされます。派生指標は `$calc` を使い、計算してから書き込まないでください。

**前提**：会話のエージェントでインタラクティブカードがオンになっていること。オントロジーに表示したい指標があること。

**呼び出しの順番**（スキルの本文に書き、Kumi にそのとおりにやらせます）

1. まずオントロジーで計算します：`compute_metric` で `platform_roas` と `spend` を計算します（期間 11/1〜11/11）。ツールの結果ごとにステップの番号があり、例えば `s2`、`s3` です。
2. `$ref` で結果の値を参照してカードを出します。

   ```json
   {
     "type": "kpi",
     "title": "双十一战报",
     "subtitle": "11/1–11/11 · 平台口径",
     "data": { "items": [
       { "label": "ROAS（平台口径）", "value": { "$ref": "s3#/total/value" } },
       { "label": "花费", "value": { "$ref": "s2#/total/value" }, "unit": "currency:CNY" },
       { "label": "转化价值（平台自报）", "value": { "$ref": "s3#/total/numerator" }, "unit": "currency:CNY" }
     ] },
     "sources": [ { "stepId": "s2" }, { "stepId": "s3" } ]
   }
   ```

3. カードの下部に「出典：ROAS（媒体報告値） · リアルタイム · Meta、Google Ads を含む」が自動で表示され、開くと「計算方法」が見られます。

**分岐**：派生指標（CPA、前期比）には `$calc` を使います。例：`{ "$calc": { "op": "pct_change", "args": [ { "$ref": "s4#/total/value" }, { "$ref": "s4#/previous/total/value" } ] } }`。数字が照合できない → カードの上部に「これらの数値は出典が見つからないため、テキストのみで表示しています」と表示され、Kumi は差し戻しの理由を受け取って同じ見出しで出し直します。`$calc` の `op` は `sum`、`avg`、`min`、`max`、`ratio`、`diff`、`pct_change`、`share` だけで、掛け算はありません。1 回の実行で出せるカードは最大 8 枚です。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：カードの照合が通り、下部に出典があること。

**人に渡すもの**：なし。

**やってはいけないこと**：計算済みの ROAS の数字をカードに直接書かないでください。ユーザーがアップロードしたファイルを読み出さないまま出典として扱わないでください。完全なコンポーネントとフィールドは [カードのリファレンス](/ja/dev/ref/cards/) を参照してください。

## 30. システム連携のアクションを定義し、「送信される内容」を宣言する

**目的**：自社の CRM のシステム連携の定義を書きます。読み取りアクション 1 つと、プレビュー付きの書き込みアクション（顧客グループへのフォローアップメールの一斉送信）1 つを含めます。**制約**：作成と変更には編集者以上が必要です。認証情報（API キー、トークン）は画面でしか入力できません。書き込みアクションは既定で毎回確認されます。プレビューは書き込みアクションにしか宣言できず、フィールドに使えるのはパラメータの JSON Pointer、同じ連携の読み取りアクションの照会結果、定数だけです。

**前提**：編集者以上であること（作成、変更）。公開にはこの連携の編集権限だけが必要です。認証情報がワークスペース全体で共有するもの（`credentialScope: "workspace"`）なら、オーナーが入力します。

**呼び出しの順番**

1. 定義します（Kumi に任せるのがおすすめです。「データを接続して：うちの CRM」と言って API ドキュメントを添えれば、Kumi が起草し、テスト呼び出しをして、公開を頼んできます。`POST $KUMI/resources` に `{ "kind": "integration", "name": "Acme CRM", "data": <下の定義> }` を付けて下書きを作ることもできます）。

   ```json
   {
     "slug": "acme-crm",
     "description": "团队自建的客户管理系统",
     "baseUrl": "https://crm.example.com/api",
     "auth": { "type": "bearer" },
     "credentialScope": "workspace",
     "actions": [
       {
         "name": "get_list",
         "title": "查看客户分组",
         "method": "GET",
         "path": "/lists/{list_id}",
         "input": { "type": "object", "properties": { "list_id": { "type": "string" } }, "required": ["list_id"] },
         "effect": "read"
       },
       {
         "name": "send_followup",
         "title": "给客户分组发跟进邮件",
         "method": "POST",
         "path": "/lists/{list_id}/emails",
         "input": {
           "type": "object",
           "properties": {
             "list_id": { "type": "string" },
             "subject": { "type": "string" },
             "html": { "type": "string" },
             "send_at": { "type": "string", "format": "date-time" }
           },
           "required": ["list_id", "subject", "html"]
         },
         "effect": "write",
         "preview": {
           "component": "email",
           "fields": { "fromName": "Kumi 演示", "fromAddress": "news@example.com", "subject": "/subject", "html": "/html", "recipients": "lookup:list#/member_count" },
           "lookups": [ { "id": "list", "action": "get_list", "input": { "list_id": "/list_id" } } ],
           "impact": [ { "label": "收件人数", "value": "lookup:list#/member_count", "format": "count" }, { "label": "发送时间", "value": "/send_at", "format": "datetime" } ],
           "editable": ["/subject", "/html", "/send_at"]
         }
       }
     ]
   }
   ```

2. **接続と機能 → システム連携** で開いて認証情報を入力します（認証情報はログインして画面で入力するしかなく、API キーではできません。ワークスペース共有の認証情報はオーナーが入力します）。それから `get_list` をテスト呼び出しします。

   ```bash
   curl -X POST "$KUMI/integrations/$INTEGRATION_ID/test" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{ "action": "get_list", "input": { "list_id": "L1" } }'
   ```

   今回の呼び出しの結果が返ります。書き込みアクション（ここでは `send_followup`）のテスト呼び出しには編集者以上が必要で、さらにリクエストボディに `"confirm": true` を加える必要があり、ないと 400「このアクションには承認が必要です。confirm: true を付けてもう一度お試しください」が返ります。書き込みアクションのテスト呼び出しは実際に外部システムを変えるので、テスト用のデータを使ってください。エージェントを限定した API キーではテスト呼び出しできず、403「エージェントを限定した API キーではシステム連携をテスト呼び出しできません」が返ります。

   公開の前に `GET $KUMI/integrations/:id/publish-check` で、まだある問題（`problems`）と注意（`warnings`）を確認し、問題がなければ公開します（`POST $KUMI/integrations/:id/publish`。この連携の編集権限が必要）。
3. 以後、Kumi、エージェント、アプリが `send_followup` を呼ぶと、確認カードにメールの見た目、受信者数、送信日時が表示され、ユーザーは件名、本文、送信日時を変えてから実行できます。

**分岐**：保存時の検証に失敗した（例：プレビューのフィールドを `"/subject"` ではなく `"subject"` と書いた、`lookups` で書き込みアクションを呼んでいる、`editable` のパスがパラメータにない）→ 400 でどの項目かが書かれます。`PUT`、`PATCH`、`DELETE` を使うアクションには `effect: "write"` を付ける必要があります。定義にキーは入れられません（固定のリクエストヘッダーにキーのような値があると拒否されるので、`secretHeaders` を使います）。認証情報が未入力、またはアクションがない場合は公開できません。

**レート制限とプラン**：429 同時実行がいっぱい（`POST /agents/:id/runs` で開始したとき）→ `Retry-After`（5 秒）に従って再試行します。429 `queue_full`（`POST /sessions/:id/runs`）→ `Retry-After`（10 秒）に従って間隔をあけます。429 キーごとに 1 分あたり 60 回 → `Retry-After` はないので、自分で間隔をあけます（例：60 秒待つ）。402 `plan_required` / `credits_exhausted` → ユーザーに伝え、再試行しないでください（レシピ 25）。

**完了の判定**：連携の状態が公開済みで、読み取りアクションのテスト呼び出しに成功したこと。

**人に渡すもの**：認証情報の入力、公開。送信のたびの確認。

**やってはいけないこと**：トークンを `headers` に書かないでください。確認を避けるために書き込みアクションを `read` にしないでください。一斉送信を確認不要にするために `approval` を `false` にしないでください。完全なフィールドは [システム連携の定義のリファレンス](/ja/dev/ref/integration/) を参照してください。

## 関連記事

- [API キーで Kumi を呼び出す](/ja/dev/api-guide/)
- [REST のリファレンス](/ja/dev/ref/rest/) · [エラーコードのリファレンス](/ja/dev/ref/errors/) · [上限とクォータ](/ja/dev/ref/limits/)
- [スキルパッケージの形式のリファレンス](/ja/dev/ref/skill-format/) · [アプリのマニフェストのリファレンス](/ja/dev/ref/app-manifest/) · [オントロジーの定義の形式のリファレンス](/ja/dev/ref/ontology-schema/)

関連する考え方：[どこで使っても同じ Kumi](/ja/philosophy/same-kumi-everywhere/) · [影響のあることはすべて同じ関門を通る](/ja/philosophy/one-gate/)
