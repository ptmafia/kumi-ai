// Landing-page generation & Figma restore (server/landing-pages/figma.ts, shared/figma.ts, Figma guide in shared/platform-guides.ts, step labels).
const dict: Record<string, string> = {
  "读取 Figma 设计稿": "Read the Figma design",
  "保存组件「{name}」": "Save component “{name}”",
  "保存组件": "Save component",
  "工作空间还没连上 Figma：请用户打开连接地址，按步骤生成个人访问令牌填进去（只有工作空间所有者能填），填好后回到这个对话说一声，再调 figma_read": "This workspace isn't connected to Figma yet: have the user open the connection link and paste a personal access token following the steps (only the workspace owner can fill it in). Once they say it's done in this conversation, call figma_read again",
  "Figma 拒绝了这次读取：令牌失效、权限不够，或这个令牌的账号打不开这份设计稿。请用户换一个能打开它的令牌": "Figma refused this read: the token expired, lacks permission, or its account can't open this design. Ask the user for a token that can open it",
  "Figma 里找不到这份设计稿或这个节点，请用户确认链接": "Figma can't find this design or node. Ask the user to check the link",
  "Figma 限流了，请过一会儿再试": "Figma is rate-limiting requests. Try again in a little while",
  "Figma 返回了错误（{status}）": "Figma returned an error ({status})",
  "这部分设计稿太大了，连浅层结构都读不下：先用 figma_read 不带节点看概览，再按其中某个 Frame 或区域的 nodeId 读；或请用户在 Figma 里选中一个更小的区域，复制它的链接": "This part of the design is too large to read even its outline: call figma_read without a node to see the overview, then read one frame or region by its nodeId, or ask the user to select a smaller region in Figma and copy its link",
  "这不是 Figma 设计稿的链接（要 figma.com/design/… 或 /file/… 的链接）": "That isn't a Figma design link (it needs to be a figma.com/design/… or /file/… link)",
  "节点 id 的格式不对（形如 1:2，或链接里的 node-id=1-2）": "The node ID format is wrong (like 1:2, or node-id=1-2 in the link)",
  "一次最多读 {n} 个节点": "You can read at most {n} nodes at a time",
  "Figma 里找不到节点 {id}，请用户确认链接": "Figma can't find node {id}. Ask the user to check the link",
  "需要：一个能打开这份设计稿的 Figma 账号。大约 2 分钟。": "You need: a Figma account that can open the design. About 2 minutes.",
  "在 Figma 左上角点头像 →「Settings」→「Security」，找到「Personal access tokens」，点「Generate new token」。": "In Figma, click your avatar at the top left → Settings → Security, find “Personal access tokens”, and click “Generate new token”.",
  "名字随便起（例如 Kumi），权限里「File content」选只读（Read-only），其余不用勾；有效期按公司要求选。": "Name it anything (for example, Kumi), set “File content” to Read-only and leave the other scopes unchecked; pick the expiration your company requires.",
  "复制生成的令牌（以 figd_ 开头，只显示一次），填到下面。": "Copy the generated token (it starts with figd_ and is shown only once) and paste it below.",
  "打开 Figma 设置": "Open Figma settings",
  "Figma 官方说明": "Figma's official guide",
  "图片登记失败，请重试": "Couldn't register the image. Please try again.",
};
export default dict;
