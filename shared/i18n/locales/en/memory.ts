// English: personal memory (Personalization, workspace switch in Data & storage, "Memory updated" in conversations; key = Simplified Chinese source).
// Terms follow docs/copy-style.md: Memory, conversation (not chat), Personalization.
const dict: Record<string, string> = {
  // Settings tab and search
  "个性化": "Personalization",
  "search::记忆 记住 忘掉 关于你 聊天记录 偏好": "memory remember forget about you conversation history preferences",
  // Personalization page (src/features/settings/PersonalizationPage.tsx)
  "让 Kumi 记住你是谁、在做什么、喜欢怎样的回答，并在新对话里自然用上。这些内容只有你自己看得到，只在这个工作空间里生效。": "Let Kumi remember who you are, what you're working on and how you like answers, and use that naturally in new conversations. Only you can see this, and it applies only in this workspace.",
  "工作空间所有者已关闭个人记忆：Kumi 不会整理或使用这些内容。已有的记忆保留，你仍可以查看、修改和删除。": "The workspace owner turned off personal memory, so Kumi won't update or use it. Your existing memories are kept, and you can still view, edit and delete them.",
  "参考已保存的记忆": "Reference saved memories",
  "对话结束一段时间后，Kumi 会在后台整理关于你的角色、项目和偏好，在你之后的新对话里用上。也可以直接对它说「记住……」「忘掉……」。": "A while after a conversation ends, Kumi notes your role, projects and preferences in the background and uses them in your new conversations. You can also just say \"Remember…\" or \"Forget…\".",
  "参考聊天记录": "Reference conversation history",
  "新对话开始时，Kumi 会参考你以往对话的摘要，接着上次的进度聊。": "When a new conversation starts, Kumi looks at summaries of your past conversations so it can pick up where you left off.",
  "关于你": "About you",
  "清空全部记忆": "Clear all memories",
  "还没有关于你的记忆。和 Kumi 多聊几次，它会慢慢了解你；也可以直接对它说「记住……」。": "No memories about you yet. The more you talk with Kumi, the better it gets to know you. You can also just say \"Remember…\".",
  "Kumi 不会记住密钥和密码、邮箱手机号这类个人信息、别人的个人信息、会变的业务数字和一次性的请求。删除对话时它的摘要一起删除，由它整理出的记忆保留。": "Kumi doesn't remember keys or passwords, personal details like email addresses or phone numbers, other people's personal details, business numbers that change, or one-off requests. Deleting a conversation also deletes its summary; memories noted from it are kept.",
  "你修改过": "Edited by you",
  "你在对话里让 Kumi 记住的": "You asked Kumi to remember this",
  "来自已删除的对话": "From a deleted conversation",
  "来自「{title}」": 'From "{title}"',
  "关于你的 1 条记忆会被删除，以往对话的摘要也会清掉，无法恢复。开关开着时，之后的对话仍会重新整理。":
    "1 memory about you will be deleted along with the summaries of your past conversations. This can't be undone. While the switches are on, later conversations will be noted again.",
  "关于你的 {n} 条记忆会被删除，以往对话的摘要也会清掉，无法恢复。开关开着时，之后的对话仍会重新整理。":
    "{n} memories about you will be deleted along with the summaries of your past conversations. This can't be undone. While the switches are on, later conversations will be noted again.",
  "记忆内容": "Memory",
  "修改这条记忆": "Edit this memory",
  "删除这条记忆": "Delete this memory",
  "删除这条记忆？": "Delete this memory?",
  "删除后，Kumi 在新对话里不再知道这一条：「{content}」": "After you delete it, Kumi won't know this in new conversations: \"{content}\"",
  "清空全部记忆？": "Clear all memories?",
  "清空": "Clear",
  "清空失败：": "Couldn't clear: ",
  "已清空全部记忆": "Cleared all memories",
  // Categories (shared/personal-memory.ts)
  "memory::角色": "Role",
  "memory::项目": "Project",
  "memory::偏好": "Preference",
  "memory::常做的事": "Routine",
  "memory::其他": "Other",
  // Data & storage (src/features/settings/DataPage.tsx)
  "开着个人记忆时，对话结束 30 分钟后，Kumi 会读这段对话里你和它说的话（不读工具结果），整理出关于你的记忆与对话摘要；只有你本人看得到，所有者也看不到内容。删除对话时它的摘要一起删除；可以在「工作空间设置 → 个性化」里查看、导出、删除或清空，所有者也在那里开关整个工作空间的个人记忆。": "With personal memory on, 30 minutes after a conversation ends Kumi reads what you and it said (not tool results) and notes memories about you and a summary of the conversation. Only you can see them; the owner can't see the contents. Deleting a conversation also deletes its summary. You can view, export, delete or clear them in \"Workspace settings → Personalization\", where the owner also turns personal memory on or off for the whole workspace.",
  "个人记忆": "Personal memory",
  "关掉后，Kumi 不再为工作空间里的任何人整理或使用个人记忆；每个人已有的记忆保留。每个人的记忆只有本人看得到，所有者也看不到内容。整理会用模型，计入用量（「记忆整理」）。": "When off, Kumi stops noting or using personal memory for anyone in the workspace; everyone's existing memories are kept. Each person's memories are visible only to them — the owner can't see the contents. Noting memories uses a model and counts toward usage (\"Memory updates\").",
  "已开启个人记忆": "Turned on personal memory",
  "已关闭个人记忆": "Turned off personal memory",
  // Conversation (src/features/conversation)
  "已更新记忆（1 条）": "Memory updated (1)",
  "已更新记忆（{n} 条）": "Memory updated ({n})",
  "记住「{name}」": 'Remember "{name}"',
  "删除记忆": "Delete memory",
  // Audit
  "个人记忆设置": "Personal memory settings",
  "audit::修改个人记忆设置": "Changed personal memory settings",
  "audit::修改自己的记忆开关": "Changed own memory settings",
  "audit::清空自己的个人记忆": "Cleared own memories",
  "audit::开启个人记忆": "Turned on personal memory",
  "audit::关闭个人记忆": "Turned off personal memory",
  // Server (server/memory, server/engine/tools.ts)
  "个人记忆已关闭": "Personal memory is off",
  "这条记忆不存在": "This memory doesn't exist",
  "清空全部记忆需要确认": "Confirm before clearing all memories",
  "像密钥、Token 或密码的内容不会保存到记忆里": "Things that look like keys, tokens or passwords aren't saved to memory",
  "邮箱、手机号、证件号这类个人信息不会保存到记忆里": "Personal details like email addresses, phone numbers and ID numbers aren't saved to memory",
  "别人的个人信息不会保存到记忆里": "Other people's personal details aren't saved to memory",
  "会变的业务数字不保存到记忆里，以本体里的数据为准": "Business numbers that change aren't saved to memory. The ontology is the source of truth",
  "一次性的请求不保存到记忆里，写成长期的偏好或事实再保存": "One-off requests aren't saved to memory. Phrase it as a lasting preference or fact",
  "记忆太长，请精简到 300 字以内": "This memory is too long. Keep it under 300 characters",
  "记忆内容不能为空": "Memory can't be empty",
  "整个工作空间": "Whole workspace",
  "整个工作空间的个人记忆": "Personal memory for the whole workspace",
  "你关闭了整个工作空间的个人记忆（在本页最下面）：Kumi 不会整理或使用这些内容。已有的记忆保留，你仍可以查看、修改和删除。": "You turned off personal memory for the whole workspace (at the bottom of this page), so Kumi won't update or use it. Existing memories are kept, and you can still view, edit and delete them.",
};
export default dict;
