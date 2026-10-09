# 上线前待办

产品正式上线（或第一个客户接入）之前要完成的事项。开发期间决定「往后放」的都记在这里，做完一项划掉一项并写上日期。

## 1. 执行服务：切到新的沙箱 Worker `kumi-sandbox`

**现状（2026-10-08）**
- 服务端 `.env` 的 `CF_SANDBOX_URL` 仍指向旧 Worker `pi-studio-sandbox`（改名前部署的），执行服务照常工作。
- 新 Worker `kumi-sandbox` 只完成了一半：脚本已上传，但容器没有注册成功——`.env` 里的 `CF_API_TOKEN` 缺少 Containers 权限（`GET /accounts/<id>/containers/me` 返回 403 Authentication error）。这个半成品没有被任何地方使用。
- 应用发布侧已经切换完毕：`kumi-apps`、`kumi-dispatch`、`kumi-dispatch-outbound` 在用，旧的 `pi-studio-apps`、`pi-studio-dispatch`、`pi-studio-dispatch-outbound` 已删除。

**上线时要做**
1. 给 `CF_API_TOKEN` 加上 Workers Containers 编辑权限（部署时如果提示镜像仓库权限不足，再加对应权限）；或者用 `npx wrangler login` 以账号身份部署。
2. 部署（在仓库根目录）：
   ```
   cd sandbox/cloudflare-executor
   set -a; . ../../.env; set +a
   export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
   npx wrangler deploy
   printf %s "$CF_SANDBOX_TOKEN" | npx wrangler secret put EXECUTOR_TOKEN
   ```
   本机需要 Docker（wrangler 构建 linux/amd64 镜像）。
3. 把 `.env` 的 `CF_SANDBOX_URL` 改成 `https://kumi-sandbox.<账号子域>.workers.dev`，重启服务。
4. 验证：在一个会话里让 Agent 执行一条命令、读写一个文件、打开一次项目预览。
5. 验证通过后删除旧 Worker `pi-studio-sandbox`（只删这一个，不碰账号里其他资源）。

## 2. 邀请与通知邮件

- 现状：`server/mail.ts` 只有占位，`KUMI_MAIL_PROVIDER=none` 不发信，邀请靠复制链接。
- 上线时：确定发信服务（计划用 Amazon SES），在 `server/mail.ts` 的 SES 分支接入真实发送，配置 `KUMI_MAIL_PROVIDER=ses`、`KUMI_MAIL_SES_REGION`、`KUMI_MAIL_FROM`，验证发件域名（SPF / DKIM），并测试邀请邮件与关键通知邮件。

## 3. 品牌

- 「Kumi」的商标（中国、日本、美国的第 9 类与第 42 类）与域名尚未核实；对外发布前确认。
- 分享卡片：`public/brand/og-image.png`（1200×630）已经生成，但 `index.html` 还没有 `og:image` / `twitter:card`——这两个要写带正式域名的绝对地址，定了域名再加（docs/brand.md「文件清单」）。
- 邀请邮件接入真实发送时（第 2 节），邮件页头用 `public/brand/logo.svg` 导出的 PNG（多数邮件客户端不显示 SVG）。

## 4. 已发布的应用

- 改名为 Kumi 后，应用 SDK 与桥接协议都改了名（`kumi` 对象、`kumi:*` 消息），旧的应用发布在已删除的 `pi-studio-apps` 里，打不开了。上线前把需要保留的应用重新发布一次。

## 5. 以后再做（产品走查里定为下一轮）

- 常见平台（Google、Meta 等）由 Kumi 托管 OAuth 应用（需要过平台审核）——当前由客户在向导里自带。
- 用户组（目录权限按组授权，K-43）。
- 「评估员」授权（当前由 Agent 管理者评估）。

## 6. 会话里 @ 点名 Agent：真实模型走查

- 现状（2026-10-08）：功能已上线到代码（[设计](superpowers/specs/2026-10-08-at-agent-design.md)），跨服务商切换、历史里的陌生工具块、compaction 阈值都用脚本化的假模型服务（OpenAI 兼容 + Anthropic 两种协议）验证过；开发环境没有服务商密钥，没做设计 §10.4 的真实模型走查。
- 上线时：两个真实模型连接（不同服务商，一个 OpenAI 兼容、一个 Anthropic）各配一个 Agent。X 写一版投放文案 → @Y（审稿）挑问题 → 不 @ 让 X 按意见改；中间触发一次 Y 的审批。确认 Anthropic 侧接受补的占位工具（`tool_choice: none`）、两边的推理块与工具调用历史都不报 400；截图、运行追踪存档，记下两边的 token 与费用。

## 7. 上线后

- **暗色模式**（2026-10-09 用户决定：上线前不做）。现状与方案见 [design-system.md §10 暗色模式](design-system.md#10-暗色模式)：先清掉页面里的透明度修饰、`bg-ink` 反色块（主按钮、提示气泡、未保存浮条）与阴影里写死的暖棕，再在 `src/styles/tokens.css` 加一组 `:root[data-theme="dark"]` 取值（暖炭底 + 米白文字，墨靛提亮一档），入口放账号菜单「外观：跟随系统 / 浅色 / 深色」。在那之前 `html { color-scheme: light }` 保证系统暗色时控件与滚动条也是浅色。
