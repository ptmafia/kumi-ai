# 埋点与交互组件（落地页与企划线框共用）

落地页（`lp-generation`）和企划线框（`plan-wireframe`）用同一套约定：埋点只写属性、交互块只用 Kumi 落地页实际渲染的组件。格式本身见 `references/v4-format.md`（§2 叶子、§6 组件、§7 禁止项），这里只写怎么用。

## 1. 埋点（data-pt-track）

- 只写属性，不写代码：页面里没有 `<script>`、`onclick`、任何统计代码。数据信标在发布时由 Kumi 注入：打开记一次 view，点到带 `data-pt-track` 的元素记一次 click（按埋点名统计）。只记点击，没有曝光、滚动、悬停埋点。
- 写在**按钮叶子**上（`data-pt-type="button"`），值是 JSON：`data-pt-track='{"eventName":"<埋点名>","properties":[]}'`（属性值用单引号包住）。只写名字、不是 JSON 的，编辑器判为格式不对。
- 埋点名：小写英文 + 下划线，按**业务含义**起名，不按位置编号以外的样式起名——首屏 `cta_hero`、中段 `cta_mid1` / `cta_mid2`、优惠区 `cta_offer`、收尾 `cta_final`；有明确去向时写去向（`cta_book_trial`、`cta_download_guide`）。同一页里不重名（同一个动作出现几次就用编号区分），按钮文案换语言时埋点名不变。
- `properties` 没有要区分的维度时留空数组；按钮的文字与位置数据页自己能看到，不用写进属性。
- 每个行动按钮都要有埋点；纯锚点跳转（`href="#…"` 到页内）的「查看详情」也算按钮，同样写。

## 2. 交互组件

只用这几种（设置写法见 `references/v4-format.md` §6）：

| 需要 | 用 |
|---|---|
| 常见问题 | 内置组件 `faq` |
| 倒计时 | 内置组件 `countdown` |
| 轮播（图片 / 首屏轮播） | 内置组件 `carousel` |
| 页签切换 | 内置组件 `tabs` |
| 滚动后出现的悬浮按钮 | 内置组件 `sticky-cta` |
| 收集线索 / 报名 | Kumi 表单组件 `kumi-form`（`data-pt-component="lib"`，设置 `form` = 已发布的表单资产 id） |
| 以上都没有、又要脚本的部件 | 存成组件资产（`lp_component_save`），插它的壳 |

- 组件放在容器里，设置写在 `data-pt-component-settings` 的 JSON 里，可重复的条目放 `_blocks`；不写组件内部的 HTML、不写内联样式。
- **线框阶段**：交互块按上表选好类型、写全设置与条目（问答、轮播每一张的标题与图位说明、页签名），让结构在企划里就定下来。线框里还没有表单资产：留线索的位置画成一个表单区块的样子（标题、字段名、提交按钮，按钮带埋点），做成页面时再换成 `kumi-form`；不在线框里调 `lp_component_save`。
