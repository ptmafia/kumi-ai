// A/B テスト → Ptengine の体験レコード（計画 2026-11-22-ptengine-native Task 21：server/abtests/{union,diff}.ts、shared/abtests/diff.ts、
// server/integrations/ptengine/engage/*）。画面の文言は「A/B テスト／テスト」だけを使う。
const dict: Record<string, string> = {
  // 変更の要約（shared/abtests/diff.ts summaryLines）
  "「{name}」{before} → {after}": "「{name}」{before} → {after}",
  "「{name}」有改动": "「{name}」を変更",
  "新增「{name}」（在「{anchor}」{where}）": "「{name}」を追加（「{anchor}」の{where}）",
  "去掉「{name}」": "「{name}」を削除",
  "「{name}」挪到「{anchor}」{where}": "「{name}」を「{anchor}」の{where}に移動",
  "abtest-where::前面": "前",
  "abtest-where::后面": "後",
  // エラー（体験レコードのアダプター、プロキシ）
  "Kumi 发布 A/B 测试到 Ptengine 还没有打开": "Kumi から Ptengine への A/B テストの公開はまだ有効になっていません",
  "Ptengine 档案「{name}」的套餐不含 A/B 测试：请在 Ptengine 升级套餐后再发布": "Ptengine プロファイル「{name}」のプランには A/B テストが含まれていません。Ptengine でプランをアップグレードしてから公開してください",
  "你在 Ptengine 档案「{name}」里的角色不能做这一步：发布、停止 A/B 测试要 Owner、Admin 或 Publisher": "Ptengine プロファイル「{name}」での現在のロールではこの操作はできません。A/B テストの公開・停止には Owner、Admin、Publisher のいずれかが必要です",
  "在 Ptengine 档案「{name}」里找不到这个 A/B 测试的记录": "Ptengine プロファイル「{name}」にこの A/B テストのレコードが見つかりません",
  "Ptengine 正在建这个 A/B 测试的记录，稍等几秒再试": "Ptengine がこの A/B テストのレコードを作成中です。数秒待ってからもう一度お試しください",
  "Ptengine 这次没有完成这一步，稍后重试": "Ptengine でこの操作を完了できませんでした。しばらくしてから再試行してください",
  "Ptengine 没有接受这一步（{code}）：{message}": "Ptengine がこの操作を受け付けませんでした（{code}）：{message}",
  "Ptengine 里的 A/B 测试记录和 Kumi 记着的不一致，已停止，没有写入": "Ptengine の A/B テストのレコードが Kumi の記録と一致しないため、何も書き込まずに停止しました",
  "这个档案不在 Ptengine 新版 A/B 测试的发布名单里，Kumi 不会替它发布": "このプロファイルは Ptengine の新しい A/B テストの公開リストに入っていないため、Kumi からは公開しません",
  "这个 A/B 测试还没有在 Ptengine 里建记录": "この A/B テストはまだ Ptengine にレコードがありません",
  "这个 A/B 测试已经在 Ptengine 里建过记录了": "この A/B テストはすでに Ptengine にレコードがあります",
  "版本 B 的改动太大或不完整，没法写进 Ptengine：请减少一次改动的区块再试": "バージョン B の変更が大きすぎるか不完全なため、Ptengine に送れません。一度に変更するブロックを減らしてもう一度お試しください",
  // 测试期间页面冻结、版本 B 的问题、对齐到新的线上版本
  "这页正在 A/B 测试，版本 B 有 {count} 项问题，页面没法按两个版本部署：{items}。请在版本 B 里处理": "このページは A/B テスト中で、バージョン B に {count} 件の問題があるため、2 つのバージョンでデプロイできません：{items}。バージョン B で対応してください",
  "这页正在 A/B 测试：结束或推全之后再发布新版本、换地址或下线": "このページは A/B テスト中です。新しいバージョンの公開、アドレスの変更、公開停止はテストの終了または全適用の後に行ってください",
  "原版已经发布了新版本，这个 A/B 测试还在和旧的线上版本比：先把版本 B 对齐到新的线上版本": "オリジナルで新しいバージョンが公開されましたが、この A/B テストはまだ古い公開バージョンと比較しています。先にバージョン B を新しい公開バージョンに揃えてください",
  "落地页现在没有线上版本，没法对齐": "ランディングページに公開中のバージョンがないため、揃えられません",
  "对齐到线上版本 v{version}": "公開バージョン v{version} に揃える",
  "Ptengine 里这个 A/B 测试已经不是草稿了，版本 B 的改动不能再换": "Ptengine 上でこの A/B テストはすでに下書きではないため、バージョン B の変更は差し替えられません",
};
export default dict;
