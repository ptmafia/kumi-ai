// A/B tests (asset kind ab_test; plan 2026-11-22-ptengine-native Task 19–25, server/abtests, src/features/abtests). UI copy says "A/B test" / "test" only.
const dict: Record<string, string> = {
  "kind::A/B 测试": "A/B test",
  // 状态（src/features/abtests/model.ts）
  "abtest::草稿": "Draft",
  "abtest::发布中": "Publishing",
  "abtest::测试中": "Running",
  "abtest::推全中": "Rolling out",
  "abtest::已推全": "Rolled out",
  "abtest::保留原版": "Kept original",
  "abtest::已停止": "Stopped",
  // 服务端（server/abtests/*）
  "「{name}」A/B 测试": "\"{name}\" A/B test",
  "这个落地页现在还不能做 A/B 测试：先按提示处理": "This landing page can't run an A/B test yet. Follow the steps shown first",
  "这个落地页已经有一个没结束的 A/B 测试：同一页同时只能有一个，先把它结束或删掉": "This landing page already has an A/B test that hasn't ended. A page can have only one at a time, so end or delete it first",
  "这个落地页现在没有 A/B 测试": "This landing page has no A/B test right now",
  "A/B 测试已经发布，版本 B 现在不能改：停止或推全之后再改": "The A/B test is already published, so version B can't be edited now. Edit it after you stop the test or roll out a version",
  "SEO、代码标签、页面设置、字体和主题是原版和版本 B 共用的：请在原版里改，两版一起生效": "SEO, code tags, page settings, fonts and the theme are shared by the original and version B. Change them in the original and both versions update",
  "A/B 测试已经发布：测试中的流量、停止、推全请在测试面板里操作": "The A/B test is already published. Change traffic, stop it or roll out a version from the test panel",
  "两个版本的流量合计必须是 100%": "Traffic for the two versions must add up to 100%",
  "设置在别处同时改了，请刷新后再改": "The settings were changed somewhere else at the same time. Refresh and try again",
  "A/B 测试还在进行中：先停止或推全，再删除": "The A/B test is still running. Stop it or roll out a version before deleting it",
  "「{name}」上的 A/B 测试还在进行中：先停止或推全，再删除页面": "The A/B test on \"{name}\" is still running. Stop it or roll out a version before deleting the page",
  "A/B 测试的可见范围跟随它的落地页：要让别人看到，请分享落地页": "Who can see an A/B test follows its landing page. To give someone access, share the landing page",
  "A/B 测试的可见范围跟随它的落地页：要交给别人，请转移落地页": "Who owns an A/B test follows its landing page. To hand it over, transfer the landing page",
  "原版的共用部分刚被改过，请刷新后再改（版本 B 只保存区块；SEO、代码标签、字体、主题请在原版里改）": "The shared parts of the original were just changed. Refresh and try again (version B saves only blocks; change SEO, code tags, fonts and the theme in the original)",
  "查看者不能重新检查，请联系工作空间的成员或管理者": "Viewers can't recheck. Ask a member or admin of the workspace",
  "找不到这个测试的基线版本": "The baseline version of this test can't be found",
};
export default dict;
