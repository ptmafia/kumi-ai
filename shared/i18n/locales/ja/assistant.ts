// 日本語：メインアシスタント Kumi（Kumi アシスタント設定、作成モード、使用元の行、エージェントタブ。キー＝簡体字中国語の原文）。
// 用語は docs/superpowers/specs/2026-10-12-single-assistant-design.md §8 に従う：Kumi、エージェント、範囲、チームへの指示、作成モード。
const dict: Record<string, string> = {
  "Kumi 助手": "Kumi アシスタント",
  "search::Kumi 助手 团队说明 自定义指令 默认模型": "Kumi アシスタント チームへの指示 カスタム指示 デフォルトモデル",
  "Agent：有固定范围、权限和指令的专用 Agent，用于自动规则、应用和团队流程。":
    "エージェント：範囲・権限・指示が固定された専用エージェント。自動ルール、アプリ、チームの定型業務に使います。",
  "search::Agent 专用 自动规则 应用": "エージェント 専用 自動ルール アプリ",
  "audit::修改 Kumi 助手设置": "Kumi アシスタントの設定を変更",
  "audit::开始搭建": "作成を開始",
  "audit::结束搭建": "作成を終了",
  "audit::自动生成 Agent": "エージェントを自動生成",
};
export default dict;
