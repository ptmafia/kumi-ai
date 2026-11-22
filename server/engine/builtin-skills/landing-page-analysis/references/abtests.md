# A/B 测试

把一个改法做成 A/B 测试：页面的原版照常在线，**版本 B** 是同一页的一个修订分支；发布后 Ptengine 在访客浏览器里把一部分人分到版本 B，按转化目标比出哪个更好。只叫「A/B 测试 / 测试」，不说「实验」「体验」。

前提（不满足时 `abtest_create` 会拒绝并给原因）：页面已发布在绑了 Ptengine 档案的客户域名上、档案连接正常、档案套餐含 A/B 测试、档案能发布 A/B 测试。同一页同时只有一个没结束的测试。没有受众：A/B 测试面向全部访客，按人群投放不是 A/B 测试的事。

## 工具

- `abtest_status { id }`：`id` 写落地页 id 或测试 id。返回测试的状态（`draft` 草稿 / `publishing` 发布中 / `running` 测试中 …）、设置、`changedBlocks`（版本 B 改了哪些块）、`publish`（发布进度：在哪一步、失败原因），草稿时还有 `publishCheck`（能不能发布：`blocking` 阻止项、`warnings` 提醒、`summary` 改动的人话）。
- `abtest_create { id: 落地页 id }`：新建测试，版本 B 先复制线上版本（原版不动、不影响访客，用户可在界面撤回）。
- 改版本 B：`module_read { id: 落地页 id, variant: "b" }` 读、`module_edit { id, baseRev, change, variant: "b" }` 改、`module_undo { id, variant: "b" }` 撤回。版本 B 只能改块的内容、增删块、挪块；SEO、代码标签、字体、主题两版共用，要改在原版里改（版本 B 上会被拒）。只改要测的那一两处：改得越多越说不清是哪处起了作用。
- `abtest_update { id, name?, hypothesis?, trafficB?, goal?, winRule?, antiFlicker? }`：改草稿设置，直接生效、不影响访客。
  - `hypothesis`：一两句「为什么觉得版本 B 会更好」（用户的语言），新建后按改动替用户写上。
  - `trafficB`：版本 B 的流量百分比（原版 = 100 − 它，默认 50）。
  - `goal`：`{ "kind": "form_submit" }`（页面上的 Kumi 表单提交）/ `{ "kind": "cta_click", "ptId": "按钮的 data-pt-id" }`（点这个按钮；两个版本里都要有、带同一个埋点名）/ `{ "kind": "ptengine_goal", "goalId": "…" }`（档案里已有的转化目标）。
  - `winRule`：`{ minConversions, minDays, minWinRate }`，默认每版至少 100 次达成、至少 7 天、胜率 ≥ 95%。没有特别理由不要调低。
- `abtest_publish { id }`：发布。**一定出确认卡**（真实访客会被分到两个版本，Solo 也一样），卡上写明页面会按两个版本的并集重新发布一次、在哪个档案发布、流量比例、改了哪几块、目标。有阻止项时不出卡、结果里给 `blocking`。用户确认后后台发布（并集重新部署 → 改动清单 → 在 Ptengine 建草稿 → 核对 → 绑目标 → 发布），通常一分钟内完成，发布后通常几分钟内生效。
- `abtest_discard { id }`：放弃一次失败的发布（删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿，版本 B 与设置都留着）。要确认。

## 做法

1. 用户说「把首屏换成 X 做个 A/B 测试」：`abtest_status { id: 落地页 id }` 看有没有测试；没有就 `abtest_create`。已有草稿就接着用它（同一页只能有一个）。
2. `module_read` 带 `variant: "b"` 拿结构与 `rev`，`module_edit` 带 `variant: "b"` 改要测的块（原版不动）。
3. `abtest_update` 写上假设；目标没有时设一个：页面有 Kumi 表单用 `form_submit`，否则用主要 CTA 按钮的 `cta_click`；用户说了用哪个就用哪个。
4. 用户要发布时 `abtest_publish`。被拦下时按 `blocking` 逐条处理：
   - 能用工具改的直接改（目标、流量、版本 B 的问题）；
   - `abtest_goal_unmapped`：档案里还没有这个事件触发的转化目标——告诉用户两条路：在 Ptengine 建一个以这个事件触发的目标，或从 `goals` 里选一个已有的目标（用户选了就 `abtest_update` 设成 `ptengine_goal`）；
   - `abtest_goal_none`：档案里一个转化目标都没有，请用户先在 Ptengine 建一个；
   - `abtest_base_outdated`：原版在这之后发布了新版本，请用户在编辑器里把版本 B 对齐到新的线上版本；
   - 要用户在 Ptengine 或界面里做的（重新连接档案、升级套餐、档案编辑权限、写开关没开）照原因告诉用户，不要换个写法硬试。
5. 发布结果：
   - `status: "running"`：告诉用户已发布、通常几分钟内生效，判胜要等样本够（判胜条件里的天数与达成次数），可以在测试面板看进度。
   - `publish.failed`：说清停在哪一步、原因；页面照常显示原版、访客没受影响。用户要重试就再调 `abtest_publish`（从那一步接着做，同样出确认卡），要放弃就 `abtest_discard`。
   - 还在后台跑：告诉用户正在发布，过一会儿用 `abtest_status` 看。

## 规则

- 用户没说要发布时不调 `abtest_publish`；建测试、改版本 B、改设置都不会影响访客，可以直接做。
- 测试发布后版本 B 与设置都锁定；改流量、停止、推全不在这里（之后在测试面板操作）。
- 从区块数据建议做成测试时，用户在建议卡上点「做成 A/B 测试」即可（版本 B 预填这条建议的改动）；用户在对话里说「把第 2 条做成 A/B 测试」时，`abtest_create` 后用 `module_edit` 带 `variant: "b"` 把那条建议的改动写进版本 B。
