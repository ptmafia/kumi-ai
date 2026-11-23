// A/B tests → Ptengine experience records (plan 2026-11-22-ptengine-native Task 21: server/abtests/{union,diff}.ts, shared/abtests/diff.ts,
// server/integrations/ptengine/engage/*). UI copy says "A/B test" / "test" only.
const dict: Record<string, string> = {
  // Change summary (shared/abtests/diff.ts summaryLines)
  "「{name}」{before} → {after}": "\"{name}\": {before} → {after}",
  "「{name}」有改动": "\"{name}\" changed",
  "新增「{name}」（在「{anchor}」{where}）": "Added \"{name}\" ({where} \"{anchor}\")",
  "去掉「{name}」": "Removed \"{name}\"",
  "「{name}」挪到「{anchor}」{where}": "Moved \"{name}\" {where} \"{anchor}\"",
  "abtest-where::前面": "before",
  "abtest-where::后面": "after",
  // Errors (engage adapter, proxy)
  "Kumi 发布 A/B 测试到 Ptengine 还没有打开": "Publishing A/B tests from Kumi to Ptengine isn't turned on yet",
  "Ptengine 档案「{name}」的套餐不含 A/B 测试：请在 Ptengine 升级套餐后再发布": "The plan of Ptengine profile \"{name}\" doesn't include A/B tests. Upgrade the plan in Ptengine, then publish again",
  "你在 Ptengine 档案「{name}」里的角色不能做这一步：发布、停止 A/B 测试要 Owner、Admin 或 Publisher": "Your role in Ptengine profile \"{name}\" can't do this. Publishing or stopping an A/B test needs Owner, Admin or Publisher",
  "在 Ptengine 档案「{name}」里找不到这个 A/B 测试的记录": "This A/B test's record can't be found in Ptengine profile \"{name}\"",
  "Ptengine 正在建这个 A/B 测试的记录，稍等几秒再试": "Ptengine is still creating this A/B test's record. Try again in a few seconds",
  "Ptengine 这次没有完成这一步，稍后重试": "Ptengine didn't finish this step. Try again later",
  "Ptengine 没有接受这一步（{code}）：{message}": "Ptengine didn't accept this step ({code}): {message}",
  "Ptengine 里的 A/B 测试记录和 Kumi 记着的不一致，已停止，没有写入": "The A/B test record in Ptengine doesn't match what Kumi has on file, so Kumi stopped without writing anything",
  "这个档案不在 Ptengine 新版 A/B 测试的发布名单里，Kumi 不会替它发布": "This profile isn't on Ptengine's publish list for new A/B tests, so Kumi won't publish for it",
  "这个 A/B 测试还没有在 Ptengine 里建记录": "This A/B test doesn't have a record in Ptengine yet",
  "这个 A/B 测试已经在 Ptengine 里建过记录了": "This A/B test already has a record in Ptengine",
  "版本 B 的改动太大或不完整，没法写进 Ptengine：请减少一次改动的区块再试": "Version B's changes are too large or incomplete to send to Ptengine. Change fewer blocks at once and try again",
  // 测试期间页面冻结、版本 B 的问题、对齐到新的线上版本
  "这页正在 A/B 测试，版本 B 有 {count} 项问题，页面没法按两个版本部署：{items}。请在版本 B 里处理": "This page is running an A/B test and version B has {count} problem(s), so the page can't be deployed with both versions: {items}. Fix them in version B",
  "这页正在 A/B 测试：结束或推全之后再发布新版本、换地址或下线": "This page is running an A/B test. Publish a new version, change the address or unpublish after the test ends or a version is rolled out",
  "原版已经发布了新版本，这个 A/B 测试还在和旧的线上版本比：先把版本 B 对齐到新的线上版本": "The original has published a new version, but this A/B test still compares against the old live version. Align version B to the new live version first",
  "落地页现在没有线上版本，没法对齐": "The landing page has no live version right now, so there's nothing to align to",
  "对齐到线上版本 v{version}": "Aligned to live version v{version}",
  "Ptengine 里这个 A/B 测试已经不是草稿了，版本 B 的改动不能再换": "This A/B test is no longer a draft in Ptengine, so version B's changes can't be replaced",
};
export default dict;
