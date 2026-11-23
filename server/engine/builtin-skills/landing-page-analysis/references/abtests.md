# A/B 测试

把一个改法做成 A/B 测试：页面的原版照常在线，**版本 B** 是同一页的一个修订分支；发布后 Ptengine 在访客浏览器里把一部分人分到版本 B，按转化目标比出哪个更好。只叫「A/B 测试 / 测试」，不说「实验」「体验」。

前提（不满足时 `abtest_create` 会拒绝并给原因）：页面已发布在绑了 Ptengine 档案的客户域名上、档案连接正常、档案套餐含 A/B 测试、档案能发布 A/B 测试。同一页同时只有一个没结束的测试。没有受众：A/B 测试面向全部访客，按人群投放不是 A/B 测试的事。

## 工具

- `abtest_status { id }`：`id` 写落地页 id 或测试 id。这一页以前结束的测试与结论在 `history`（页面现在没有测试时 `test` 为 null，只给 `history`）。返回测试的状态（`draft` 草稿 / `publishing` 发布中 / `running` 测试中 …）、设置、`changedBlocks`（版本 B 改了哪些块）、`publish`（发布进度：在哪一步、失败原因），草稿时还有 `publishCheck`（能不能发布：`blocking` 阻止项、`warnings` 提醒、`summary` 改动的人话）。
- `abtest_create { id: 落地页 id }`：新建测试，版本 B 先复制线上版本（原版不动、不影响访客，用户可在界面撤回）。
- 改版本 B：`module_read { id: 落地页 id, variant: "b" }` 读、`module_edit { id, baseRev, change, variant: "b" }` 改、`module_undo { id, variant: "b" }` 撤回。版本 B 只能改块的内容、增删块、挪块；SEO、代码标签、字体、主题两版共用，要改在原版里改（版本 B 上会被拒）。只改要测的那一两处：改得越多越说不清是哪处起了作用。
- `abtest_update { id, name?, hypothesis?, trafficB?, goal?, winRule?, antiFlicker? }`：改草稿设置，直接生效、不影响访客。
  - `hypothesis`：一两句「为什么觉得版本 B 会更好」（用户的语言），新建后按改动替用户写上。
  - `trafficB`：版本 B 的流量百分比（原版 = 100 − 它，默认 50）。
  - `goal`：`{ "kind": "form_submit" }`（页面上的 Kumi 表单提交）/ `{ "kind": "cta_click", "ptId": "按钮的 data-pt-id" }`（点这个按钮；两个版本里都要有、带同一个埋点名）/ `{ "kind": "ptengine_goal", "goalId": "…" }`（档案里已有的转化目标）。
  - `winRule`：`{ minConversions, minDays, minWinRate }`，默认每版至少 100 次达成、至少 7 天、胜率 ≥ 95%（达成不能低于 30；胜率是 50–99 的整数）。新版测试（`engageVersion: "v5"`）的胜率门槛与天数由 Ptengine 固定为 95% / 7 天，改它们会被拒（`abtest_v5_win_rule_fixed`），只改 `minConversions`。没有特别理由不要调低。
- `abtest_publish { id }`：发布。**一定出确认卡**（真实访客会被分到两个版本，Solo 也一样），卡上写明页面会按两个版本的并集重新发布一次、在哪个档案发布、流量比例、改了哪几块、目标。有阻止项时不出卡、结果里给 `blocking`。用户确认后后台发布（并集重新部署 → 改动清单 → 在 Ptengine 建草稿 → 核对 → 绑目标 → 发布），通常一分钟内完成，发布后通常几分钟内生效。
- `abtest_discard { id }`：放弃一次失败的发布（删掉 Ptengine 里的草稿、页面恢复只有原版、测试回到草稿，版本 B 与设置都留着）。要确认。
- `abtest_traffic { id, trafficB }`：测试中改流量（版本 B 的新百分比）。**一定出确认卡**；之后进来的访客按新比例分。
- `abtest_stop { id, conclusion? }`：停止测试（停掉 Ptengine 里的投放、页面恢复只有原版）。默认不记结论；用户说了「没测出差别」之类才带 `conclusion: true` 记一条「未判出胜者」。**一定出确认卡**。判出胜者时不用它收尾、也不能记「未判出胜者」：告诉用户谁胜出，推全版本 B 或保留原版并结束更合适。
- `abtest_promote { id }`：推全版本 B（版本 B 写成页面的新版本并重新发布 → 让所有访客看到版本 B → 等新页面生效约 5 分钟 → 停掉 Ptengine 里的测试 → 结论写进本体）。**一定出确认卡**；之后在后台做，结果里 `end` 是进度。
- `abtest_keep_original { id }`：保留原版并结束（停掉 Ptengine 里的测试 → 页面恢复只有原版 → 结论写进本体）。**一定出确认卡**。
- `abtest_delete { id }`：删除测试，不可撤回（连同 Ptengine 里的记录、版本 B 与结论）。进行中的要先停止或推全。**一定出确认卡**；用户明确说要删才用。

## 以前测过什么

提新的测试或假设前，先看以前的结论（结束的测试会自动写进本体：哪块改成了什么、谁赢了、胜率、提升）：这一页的在 `abtest_status { id: 落地页 id }` 的 `history` 里；同一个商品在别的页面上测过的用 `find_context { objects: [商品名], types: ["abtest.conclusion"] }` 查。已经有结论的改法不重复测，沿着赢的方向提；说的时候照 `conclusion` / `cite` 引用。没有结论就直接提。

## 写测试名与假设

用户让你写（或在测试设置里点了「让 AI 写」）：先 `abtest_status`，照 `changeSummary`（版本 B 改了哪几块的人话，例如「「首屏」限时 ¥99 → 敏感肌也安心」）写，再 `abtest_update { id, name, hypothesis }`。
- 假设一两句、用户的语言：版本 B 改了什么 → 为什么觉得访客会因此更多完成转化目标（`settings.goal`）→ 看哪个数（达成率）。只写改了的那几块，不编页面上没有的内容、不写数字承诺。
- 测试名短（20 字以内），点出改的是哪一块、换成了什么诉求，例如「首屏：价格诉求 → 信赖诉求」。
- 用户已经写过假设时只在他要你改时改。

## 测试中

- `abtest_status` 多给 `report`：`versions`（原版 / 版本 B 的曝光人数 `visitors`、达成人数 `conversions`、达成率 `rate`、提升 `uplift`、胜率 `winRate`；样本不够时 `visitorsShort` / `conversionsShort` 是还差多少）、`verdict`（`insufficient` 样本不足 / `pending` 等胜率或天数 / `winner` 判出胜者）、`conditions`（天数、每版曝光、每版达成、胜率逐项的现在值与门槛）、`estimateDays`（按现在的速度还要几天够样本与天数）、`blockHeadline`（哪一块两个版本的流失率差得最多，百分点）。
- 说结果：样本不足时说还差多少、大约还要几天，不说谁赢；`pending` 时只能说「现在领先」；`winner` 才说胜出。提升是相对值（版本 B 的达成率比原版高百分之几），流失率差写百分点。

## 收尾

- 判出版本 B 胜出、用户要用上它：`abtest_promote`。原版胜出、或用户决定不改：`abtest_keep_original`。没判出胜者、用户只想停：`abtest_stop`。用户没说要收尾时不主动调。
- 不用「停测」（关掉 A/B、只留版本 B 继续投放）收尾：推全会把版本 B 写回页面，之后不再靠浏览器里叠改动。
- 推全后页面修订可撤回（用户在测试面板点「撤回推全」：页面写回原版并重新发布，测试不会重新开始）。

## 做法

1. 用户说「把首屏换成 X 做个 A/B 测试」：`abtest_status { id: 落地页 id }` 看有没有测试；没有就 `abtest_create`。已有草稿就接着用它（同一页只能有一个）。用户让你出主意测什么时，先按「以前测过什么」查结论。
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
- 测试发布后版本 B 与设置都锁定，原版里测试中的块也锁定（`module_edit` 改到它们会被拒，`abtest_block_locked`）；别的块照常改，发布后两个版本一起变。
- 从区块数据建议做成测试时，用户在建议卡上点「做成 A/B 测试」即可（版本 B 预填这条建议的改动）；用户在对话里说「把第 2 条做成 A/B 测试」时，`abtest_create` 后用 `module_edit` 带 `variant: "b"` 把那条建议的改动写进版本 B。
