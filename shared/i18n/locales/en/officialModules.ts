// Kumi 官方模块（shared/modules/registry.ts、server/modules、src/features/forms、src/features/landing-pages）：表单与落地页。
// 「表单」译作 Form，「落地页」译作 Landing page，「Kumi 自带」译作 Built into Kumi。
const dict: Record<string, string> = {
  "kind::表单": "Forms",
  "kind::落地页": "Landing pages",
  "表单": "Form",
  "一句话生成投放落地页，可视化改、一键发布": "Turn one sentence into a campaign landing page, edit it visually, and publish in one click",
  "问卷、线索收集与报名，答卷直接进本体": "Surveys, lead capture, and sign-ups, with responses flowing straight into your ontology",
  "即将上线": "Coming soon",
  // 服务端
  "没有这个模块": "There's no such module",
  "audit::修改 Kumi 自带模块": "Changed Kumi built-in modules",
  "audit::开启 Kumi 自带模块": "Turned on a Kumi built-in module",
  "audit::关闭 Kumi 自带模块": "Turned off a Kumi built-in module",
  // AI 编辑层（server/modules、对话步骤名、搭建）
  "表单搭建": "Form building",
  "落地页搭建": "Landing page building",
  "skill-title::表单": "Forms",
  "skill-title::落地页": "Landing pages",
  "开始做表单": "Start building a form",
  "开始做落地页": "Start building a landing page",
  "表单 / 落地页": "Form / landing page",
  "新建「{name}」": "Create “{name}”",
  "module::新建": "Create",
  "读取当前内容": "Read the current content",
  "撤回上一笔修改": "Undo the last change",
  "module::暂停": "Pause",
  "module::恢复": "Resume",
  "module::发布": "Publish",
  "查看数据": "View data",
  "新建表单": "New form",
  "新建落地页": "New landing page",
  "这个模块已在工作空间设置里关闭，请所有者打开后再用": "This module is turned off in workspace settings. Ask the owner to turn it on first.",
  "内容在别处改过了（现在是第 {currentRev} 版），请重新读取后再改": "This was changed elsewhere (it's now at revision {currentRev}). Reload it before making changes.",
  "找不到这份表单或落地页，或它不属于当前工作空间": "This form or landing page doesn't exist, or it isn't in the current workspace.",
  "这个模块现在还用不了": "This module isn't available yet.",
};
export default dict;
