# 上线前待办

产品正式上线（或第一个客户接入）之前要完成的事。开发期间定为「上线时再做」的都记在这里；做完一项就从这里删掉，结论写进对应的文档。

每条开头的〔〕写**什么时候必须做**：

- 〔上线前〕正式上线或第一个客户接入之前必须完成；
- 〔上架前〕在 Claude / ChatGPT 等外部目录上架 Kumi MCP 之前；
- 〔多节点前〕按多节点 / 多实例部署之前（单机部署不受影响）；
- 〔有代理商客户前〕第一个代理商（一个工作空间里管多个客户）客户接入之前；
- 〔有需求时〕有具体需求时再做，做之前先满足写明的前提；
- 〔真实用量后〕上线后看真实数据再定，不阻塞上线；到点就复核。

不阻塞上线、按需求再做的放在最后「以后再做」。

## 1. 执行服务（沙箱）

`CF_SANDBOX_URL` / `CF_SANDBOX_TOKEN` 是唯一的执行服务，所有工作空间只读继承；没配就所有工作空间都没有沙箱。机制见 [SANDBOX.md](SANDBOX.md)。

- **部署新 Worker `kumi-sandbox`**〔上线前〕（`sandbox/cloudflare-executor`，`wrangler.jsonc` 里的名字）。开发环境的 `CF_SANDBOX_URL` 仍指向改名前部署的 `pi-studio-sandbox`；`kumi-sandbox` 的容器没有注册成功，原因是 `CF_API_TOKEN` 缺少 Workers Containers 编辑权限（镜像仓库权限不足时也要加），或改用 `npx wrangler login` 以账号身份部署。步骤（仓库根目录，本机要有 Docker 构建 linux/amd64 镜像）：
  ```
  cd sandbox/cloudflare-executor
  set -a; . ../../.env; set +a
  export CLOUDFLARE_API_TOKEN="$CF_API_TOKEN" CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID"
  npm install && npx wrangler deploy
  printf %s "$CF_SANDBOX_TOKEN" | npx wrangler secret put EXECUTOR_TOKEN
  ```
  然后把 `CF_SANDBOX_URL` 改成 `https://kumi-sandbox.<账号子域>.workers.dev` 并重启。镜像没变时重新部署只更新 Worker 代码，容器滚动替换几分钟，期间命令可能被中断。
- **部署后逐项验证**〔上线前〕（线上是旧版 Worker 时 Kumi 自动降级照常工作，但下面这些都不生效）：
  1. 会话里让 Kumi 执行一条命令、读写一个文件、打开一次项目预览。
  2. 长输出落盘：跑 `seq 1 100000`，bash 工具的运行追踪里出现 `Full output: /tmp/output-….log`，服务端日志不再有「执行服务是旧协议，已自动降级」。
  3. 预览 CSP：预览页面的响应头带 `Content-Security-Policy: connect-src 'self'`，页面里 `fetch("https://example.com")` 被拦下。
  4. 续期接口：`curl -s -X POST "$CF_SANDBOX_URL/env/keepalive" -H "Authorization: Bearer $CF_SANDBOX_TOKEN" -H 'content-type: application/json' -d '{"key":"probe/none"}'` 返回 `{"status":"gone","timeoutApplied":false}`（旧版回 404）。预览页面保持在前台 15 分钟以上一直可用；服务端日志不再有「执行服务不支持续期」，`npx wrangler tail` 里没有「设置容器空闲回收时长失败」。
  5. 回收：关掉预览、离开 12 分钟以上再回来，预览卡片显示「预览已暂停」；「重新打开预览」从源码快照还原项目、只重启服务。
  6. 都通过后删除旧 Worker `pi-studio-sandbox`（只删这一个）。
- **出网白名单**〔上线前〕：容器以 `enableInternet: true` 启动（`src/container.js`），沙箱能访问任意外网。上生产前改成白名单：默认只放包源（npm / PyPI 等）加客户在工作空间里声明的域名，平台与工作空间两级可配，命中拒绝时给出能看懂的原因。这是提示注入后外泄数据的主通道，生产必须做（安全审计 [product-review/2026-10-16-security-compliance-audit.md](product-review/2026-10-16-security-compliance-audit.md) §7.2 #6、§8）。本机开发的执行服务（sandbox-runtime）已经只放包源白名单。
- **长运行期间给沙箱续期**〔上线前〕：容器无操作 10 分钟（`INACTIVITY_MS`）休眠、磁盘不保留；`keepaliveSessionSandbox`（`server/engine/sandbox.ts`）目前只有预览心跳在用。新建 Agent 默认最多 200 轮、6 小时，长运行中途 10 分钟以上不碰沙箱（长时间思考、等人回答）时沙箱里的文件可能丢。要做：运行期间按休眠时间的一半定时续期，同时核对 `SANDBOX_METER_IDLE_MS` 的计量。
- **评估的等待上限**〔上线前〕：`server/evals/service.ts` 每条用例等到 Agent 的运行时间上限 + 30 秒，一批用例可能等很久；上线前给评估单独的上限（例如每条 15 分钟）或评估时覆盖运行限制。
- 〔上线前〕负载均衡 / 反向代理的空闲超时不要低于 SSE 心跳间隔（Nginx `proxy_read_timeout`、ALB idle timeout 保持默认 60 秒即可）。

## 2. 域名、地址与品牌

- **`KUMI_PUBLIC_URL` 必须是正式地址**〔上线前〕：表单公开链接、提交接口、二维码、预览链接、Kumi 托管的落地页地址都用它拼；第一次发布后用户会把链接印到物料上，上线后再换域名旧链接就失效。
- **应用发布换成自有域名**〔上线前〕：`CF_PUBLISH_URL_TEMPLATE` 现在是供应商默认域名（`kumi-dispatch.<子域>.workers.dev`），所以界面只写「Kumi 托管地址」、地址与嵌入代码只能复制（`shared/hosted-url.ts` 的 `isVendorHostedUrl`），新窗口打开应用时地址栏仍会显示它。上线时给分发 Worker 配自有域名（与 Kumi 不同站，子域名模式 `https://{name}.apps.<域名>/`，见 [DEPLOY.md](DEPLOY.md)）并改模板；不用改代码。已发布应用要重新发布一次才换到新域名。不做本站同源代理（应用 iframe 带 `allow-same-origin`，同源就没有沙箱，`src/components/AppFrame.tsx` 的 `isAppFrameUrl` 拒绝同源地址）。
- **重新部署分发 Worker**〔上线前〕：`sandbox/cloudflare-dispatch/worker.js` 的 404 文案已改为「应用不存在或已停用」，上线前用 `scripts/cloudflare-publish-setup.mjs` 重新部署一次分发 Worker 才会生效。
- **外部 MCP 界面的沙箱代理域名**〔上线前〕：生产没配 `MCP_APPS_SANDBOX_DOMAIN`，连接详情里「在会话里显示它的界面」开不了。上线前买一个与 Kumi、应用发布域名都不同的注册域名（例如 `kumi-mcp-sandbox.net`），泛域名 `*.<域名>` 指向 Kumi 的入口并配泛域名 https 证书，设 `MCP_APPS_SANDBOX_DOMAIN`（`KUMI_PUBLIC_URL` 必须是正式地址，代理页只认它作父窗口）。验证：接一个带界面的 MCP 服务（例如 ext-apps 仓库的示例服务），打开开关，会话里调它的工具，界面出现在步骤位置，内层 iframe 的 CSP 生效、请求只去声明过的域名。
- 〔上线前〕「Kumi」的商标（中国、日本、美国第 9 类与第 42 类）与域名尚未核实，对外发布前确认。
- 〔上线前〕分享卡片：`public/brand/og-image.png` 已生成，`index.html` 与落地页还没有 `og:image` / `twitter:card` / `canonical`——要写带正式域名的绝对地址，定了域名再加（[brand.md](brand.md)「文件清单」）。

### 客户自定义域名（落地页发到客户自己的域名）

功能、本地假服务与第 1 期验收见 [specs/2026-11-22-native-p1-acceptance.md](superpowers/specs/2026-11-22-native-p1-acceptance.md)（走查脚本 `scripts/native-p1-walkthrough.mjs`）。真实环境只差下面几项：

- **真实 SaaS 区配置：只剩填值**〔上线前〕：配置动作已由脚本幂等完成。① 在应用发布的那个区上开通 Cloudflare for SaaS（控制台开通，按账号计费）；② `CF_API_TOKEN` 补该区 SSL and Certificates:Edit、DNS:Edit、Workers Routes:Edit、Zone:Read 与账号 Workers KV Storage:Edit；③ 运行 `node scripts/cloudflare-publish-setup.mjs --saas-zone <区>`（建 `fallback.<区>` 回源、`domains.<区>` CNAME 目标、全路径路由、给分发 Worker 绑 `EDGE_KV`），把打印的 `CF_SAAS_ZONE_ID` / `CF_SAAS_CNAME_TARGET` / `CF_EDGE_KV_NAMESPACE_ID` / `CF_DISPATCH_WORKER` 写进 `.env`（只配一部分生产环境拒绝启动）；④ 重启后在平台管理「域名健康」点「立即对账」，分发服务配置显示「正常」。预发与生产各用自己的 KV 与分发 Worker（[DEPLOY.md](DEPLOY.md) 对应一行）。
- **真实测试域名全链路走查**〔上线前〕（验收第 1、2、4 条的上线前部分）：用一个自己的测试域名，各走一次并记下从添加到「已连接」的时间（要求 ≤ 15 分钟）：灰云子域名（http 验证）、橙云子域名（主机名在客户自己的 Cloudflare 区 → `PREVALIDATION_UNSUPPORTED`，直接切 CNAME）、根域名 CNAME 拉平、正在用的网站（提前签发证书 → `cert_ready` → 切 CNAME，全程不断站）。同一域名上再核对：改路径后旧路径 1 分钟内 404（边缘 KV 缓存 60 秒）；www ↔ 根域跳转 301；自己的 404 页；`robots.txt` / `sitemap.xml`；应用发布地址 301 到客户地址、关「应用发布」后 404；页面在 Ptengine 实时里有访问（SDK 发包要求主域在档案采集域名里，本地 `*.localhost` 上 SDK 自己停在「no match domain」）。
- **域名服务真实返回形态核对**〔上线前〕：`server/domains/cloudflare.ts` 按官方文档认的固定英文文本与错误码——1406（本区重复）、1407–1411 / 1404–1405（不接受 / 配额）、CAA 拦截、预验证不支持（`None of the A or AAAA records are owned by this account…`）、被别的 SaaS 区占用（`custom hostname does not CNAME to this zone.`）——在真实区里各造一次核对原文；被占用的判断还要核对宽限期 `TAKEN_EXTERNAL_AFTER_MS`（15 分钟）是否够：拿一个挂在 Ptengine 落地页上的测试域名添加到 Kumi，CNAME 指过来后看多久判成「正在别的平台上使用」，Ptengine 那边删掉后多久连上（同时回答 PQ-5）。
- **费用核对**〔上线前〕：Cloudflare for SaaS 前 100 个自定义主机名免费，之后按个计费；只有证明了所有权（Kumi TXT 通过）的域名才建主机名，每个工作空间最多 20 个域名。按试点工作空间数估一次月费；边缘 KV 每次访问读一次（带 60 秒缓存）、每次发布 / 改地址写一次，核对 KV 读写额度。
- **Ptengine 登记接口到位后打开 `PTENGINE_TRACKING_DOMAINS_API`**〔Ptengine 答复后〕：步骤与验证见 §7 对应一条。
- **验证「在 Ptengine 加主域后重新检查转为已覆盖」**〔需用户授权：CP-14 待授权写操作〕（验收第 4 条、检查点 CP-2）：在测试环境给一个测试档案的采集域名手动加一个真实测试域名的主域（不会有真实流量的那种），回 Kumi 点「已在 Ptengine 添加，重新检查」，确认 `profilesByPermission` 跟着变、域名转「已覆盖」，验完删掉这个主域。影响范围：只改这一个测试档案的采集域名，加的是不会有真实流量的主域。没授权前用假后端验证（走查脚本第 4 条）。
- **后续项**〔以后〕：从 Ptengine 落地页不停机迁到 Kumi——同一主机名在 Ptengine 的 SaaS 区生效时 Kumi 这边签不下证书（现在判成「正在别的平台上使用」并引导先在 Ptengine 删除，中间有几分钟访问不到）；要做到不断站需要 Ptengine 侧配合（PQ-5：删除后多久释放、能否先预验证再切换）。已做完、不再是后续项的：www ↔ 根域跳转（C2）、正在用的网站先签证书再切 CNAME（C3）、每个域名自己的 404 页（C4）、客户域名上的 `robots.txt` / `sitemap.xml`（A2）、应用发布地址发到客户域名后 301、关「应用发布」后 404（A1）。

## 3. 邮件

- 〔上线前〕`server/mail.ts` 的 SES 分支是占位：`KUMI_MAIL_PROVIDER=ses` 只记日志不发。现在邀请靠复制链接，邮箱验证链接写进服务端日志——生产没有发信时用户收不到验证邮件，`PLATFORM_ADMIN_EMAILS` 也就不生效（只能用 `PLATFORM_ADMIN_USER_IDS`）。
- 〔上线前〕上线时：在 SES 分支接真实发送，配 `KUMI_MAIL_PROVIDER=ses`、`KUMI_MAIL_SES_REGION`、`KUMI_MAIL_FROM`，验证发件域名（SPF / DKIM）。逐项测三语：验证邮件（主题「验证你的 Kumi 邮箱」，链接用 `KUMI_PUBLIC_URL`，重新发送限频）、邀请邮件、自动规则的每日汇总（`server/ontology/rule-mail.ts`：一天一封、个人开关、关闭链接 `#/?account=mail`）。接上之前账号菜单里不出现「提醒同时发邮件」。
- 〔上线前〕评审单通知（`review_requested`、`review_responded`、`review_closed`）现在只进站内通知；接入发信后给评审人补发「请你评审」邮件（含评审页链接与截止时间），10 分钟合并规则同样用于邮件。
- 〔上线前〕邮件页头用 `public/brand/logo.svg` 导出的 PNG（多数邮件客户端不显示 SVG）。

## 4. 官网（`site/`）与帮助站（`help/`）

- 〔上线前〕`site/` 的「免费试用」「开始使用」「联系我们」现在指向 `/`；定了正式域名与联系方式后用 `KUMI_APP_URL=… KUMI_CONTACT_URL=… node site/src/render.mjs` 重新生成（[site/README.md](../site/README.md)「部署」）。
- 〔上线前〕落地页的美元价（`shared/billing/plans.ts`；中文、英文页都用美元）上线前确认后再生成一次（`node site/src/render.mjs`）。
- 〔上线前〕英日截图里的对象名、指标名是中文演示数据，推广英日版前给走查脚本加英文 / 日文种子数据重截。
- 〔上线前〕帮助站 `help/`：构建时必须设 `HELP_SITE_URL`（帮助站地址）与 `KUMI_APP_URL`（产品地址，「问 Kumi」带着问题打开 `#/?ask=`），默认值是 `*.example.com` 占位；有了客服表单或反馈地址再设 `HELP_FEEDBACK_URL`，不设时「报告问题」不显示（[help/README.md](../help/README.md)「配置」）。
- **帮助站中文 / 日文搜索分词**〔上线前〕（2026-11-22 Task 15A 验收）：站内搜索（Starlight 自带的 Pagefind）对中文裸词「企划」「新建企划」「什么是企划」几乎搜不到（「企划案」「诉求设计」「做成页面」能命中），日文「インポート 画像」只命中输入框一篇。文章内容不缺，是索引分词的问题；搜不到时有「把这个问题带去问 Kumi」兜底。上线前调 Pagefind 的中文 / 日文分词（或给页面加关键词元数据），再用 `help/scripts/search-test.mjs` 补上企划、导入网页、字体、Ptengine 档案的真实问法复测。
- **帮助站新文章的截图**〔上线前〕（2026-11-22 Task 15A）：企划、图片与 AI 生图、设计规范、落地页 SEO / 字体 / 代码标签 / 导入网页、Ptengine 档案这 12 篇三语文章还没有截图（规范要求截图只用脚本生成）。正文去掉截图也能读懂；需要找位置的几处（企划审阅条、线框画布、选图器、SEO 页签、代码标签对话框、导入审阅页、档案详情）在仓库根目录 `scripts/help-shots-*.mjs` 里补，三语各一套。
- **帮助站错误码参考的口径**〔有需求时，开放接口前〕（2026-11-22 Task 15A）：本分支新增的 137 个错误码（企划、图片、设计规范、字体、代码标签、导入网页、SEO、Ptengine 代理）都按「产品界面专用接口 / 只给模型看的工具结果」登记在 `help/api/errors-ignore.yaml`，不进对外错误码参考 `dev/ref/errors`；main 上表单 / 落地页的部分码在 `errors-catalog.yaml` 里，两边口径不完全一致。要把这些接口开放给 API Key 调用方或写进 `help/api/openapi.yaml` 时，把对应的码挪进 catalog 并写三语含义与处理办法（`tests/help-reference.test.ts` 校验两边不重不漏）。

## 5. 已发布的应用

- 〔上线前〕应用 SDK 是 v2（MCP Apps 宿主协议，`kumi-app.json` 只接受 `manifestVersion: 2`），改名前与旧协议发布的应用连不上 Kumi（`ready()` 超时）。上线前用新模板（app-creator 技能里的 `kumi-sdk.js` v2、`kumi-app.json` v2）把要保留的应用重新发布一次；商店里的上架版本也「更新上架版本」。

## 6. Kumi 自带模块（表单、落地页、企划）

说明见 [MODULES.md](MODULES.md)。

### 上线前必须做

- **落地页托管图片**〔上线前〕（2026-11-19 图片资产化后）：`/s/:slug/img/<sha>.<ext>` 目前按 `module_media`（页面 → 图片）出这份页面登记过的任何图片，包括只在草稿里、还没发布的；上线前收窄为只出已发布版本成品里引用的图片（`server/landing-pages/hosting.ts handleHostedImage`）。
- **托管页里的第三方代码跑在不透明源**（2026-11-21 Task 13；已由客户自定义域名解决，`/s/` 仍有沙箱）：页面发到客户自己的域名（或开了「应用发布」的应用发布地址）后在独立的源上出页、不带 CSP sandbox，代码标签（GTM、像素、聊天插件）照常读写 Cookie / localStorage。Kumi 托管 `/s/<slug>/` 仍带 CSP sandbox（不给 allow-same-origin），统计类脚本在那里可能计不全或每次都算新访客——要准确统计就发到自己的域名（发布页地址行「添加域名…」）。
- **企划附件对协作者的可读性**〔上线前〕（2026-11-21 Task 9 复审）：新建企划时的附件存成上传人的资产（`server/plans/service.ts storeUploads`）。图片登记了「企划 → 图片」引用，协作者经企划可读；其他文件（PDF、文档等）是上传人私有的文件资产，企划共享给协作者后，他们在企划里只看到附件名、读不到内容（AI 在协作者发起的会话里也读不到）。上线前给文件附件也登记引用并按企划权限放行读取，或在共享企划时一并共享附件。
- **落地页进回收站时的下线在事务里同步做**〔上线前〕：落地页进回收站时边缘下线在资产事务内同步调用（与应用下线同先例），上线前改为事务外或后台任务（`server/assets/hooks.ts` 的 `onTrash("landing_page")` → `takeDownForTrash`）。
- **边缘发布的字体文件待真实边缘核对**〔上线前〕：落地页发布到边缘时产物带 `fonts/<sha>.woff2`（发布时子集化，`server/fonts/publish.ts`）。上线前在真实边缘上核对这些文件的 `Content-Type`（子集应为 `font/woff2`，回退整字体时是 `font/ttf` 等）与缓存头（内容哈希地址，应为长缓存 immutable）；Kumi 托管的已由测试覆盖。
- **测试提交没有单独限流**〔上线前〕：`POST /api/forms/:id/test-submit` 只给编辑者以上、不入库，现在只受登录接口的通用限制；上线前按需要加每人每分钟上限（`server/forms/api.ts`）。
- **导入网页的还原度**〔上线前〕（`server/landing-pages/import-core.ts`）：样式靠 jsdom 计算（不引入无头浏览器；媒体查询按 jsdom 的默认宽度约 1024 判断），靠脚本渲染、样式写在运行时的页面只能按结构还原，审阅页提示改成「另存为 ZIP」。上线前拿 10 个常见营销页（含日文 LP）对比还原度，决定要不要接浏览器渲染（截图 + 计算样式）当可选的解析器；网址导入时外链图片、样式、字体都从 Kumi 服务器发起请求，出口 IP 与 User-Agent 按运维规范定。

### 上线时定、按流量调

- **Kumi 落地页的自定义域名**（已由域名解决）：资产库「域名」、发布页地址行 `[域名 ▾] / [路径]`、域名详情（访问设置：跳转、404 页）、档案详情「这个档案的域名」、导入档案后的一键初始化与对话里的添加域名都已做好并通过第 1 期验收（本地假服务）；真实环境要做的见 §2「客户自定义域名」。
- **套餐额度**〔上线前〕（设计 §14-5，这次只做了防滥用）：是否按套餐限制每月答卷数、表单数、落地页数、发布的站点数，上线时定；定了在 `shared/billing/entitlements.ts` 加权益字段、在 `server/forms/public.ts`（提交）与 `server/landing-pages/publish.ts`（发布）检查，帮助站 `help/coverage.yaml` 的 `entitlements` 同步。
- **表单公开提交的限流没有按 IP 汇总的上限**〔真实用量后〕：表单公开提交的限流按 IP+公开码；同一 IP 换不存在的公开码探测时没有按 IP 汇总的上限（共享出口 NAT 会被连坐，上线时按流量再定）（`server/forms/public.ts` 的 `handleSubmit`） 站内触达的「表单提交」按带 `meta.onsite` 的 Kumi 答卷数（Task 31），刷答卷会直接抬高数据页签、日成绩与结论里的提交数——提交时只核对了这份表单确实嵌在那条站内触达里，不能证明是真实访客；与表单防刷同一处处理（按 IP / 访客去重、可疑答卷不计入站内触达口径）。
- **大表单的导出与分析**〔真实用量后〕：导出一次最多 10 万份、全部读进内存；有按答案筛选时只在最新 2 万份上算。真实客户量上来后在 pg 上压测，必要时改成流式导出与后台计算。

## 7. Ptengine 接入

档案导入、代理与本体数据源见 [API.md](API.md)「ptengine」一行、[MODULES.md](MODULES.md) 与 [DEPLOY.md](DEPLOY.md)「Ptengine」。

- **Ptengine 正式环境与服务间调用**〔上线前〕（设计 §14、§15-4）：`PTENGINE_BACKEND_URL` 现在默认是测试环境 `https://devxbackend.ptengine.cn`，上线前换成正式地址；导入档案现在用登录用户自己的 Ptengine 令牌当「档案连接凭证」，正式的服务间调用 key 到位后替换档案凭证即可（权限模型不变）。同时确认：Kumi 服务器出口 IP 是否要进 Ptengine 账号的 IP 白名单；`/renewAuthToken` 在正式环境已部署（测试环境已核对）。
- **Ptengine 档案级二次验证**〔上线前〕：代理照实带上 `ptengine-page-path: /<sid>/kumi`，档案开了二次验证（Profile 2FA）时 Ptengine 回 `PTX_PROFILE_2FA_*`，Kumi 原样交回并提示到 Ptengine 完成验证；验证状态按「登录账号 × 档案」在 Ptengine 侧缓存 24 小时、使用中自动顺延。上线前与 Ptengine 团队确认 Kumi 这类后台调用是否要豁免或改成服务间凭证。
- **Ptengine 后端的越权风险已转告、未在 Kumi 修**〔上线前〕：OAuth 授权接口信任 `uid` 头、多数热图 / 用户接口对 sid 越权只记日志、5.0 REST 免鉴权、RSA 私钥写在代码里（设计 §14 末、调研 2026-11-21 §5）。Kumi 代理侧已核对请求里所有 sid；上线前跟进 Ptengine 侧修复进度。
- **Ptengine 代理本期只读、白名单（以后按功能扩展）**〔上线前〕：只开放 `server/integrations/ptengine/proxy.ts` 的 `READ_GRAPHQL_FIELDS` / `READ_REST` 里逐个核对过的读接口（docs/API.md「ptengine」一行列全了），mutation 与 REST 写一律 403。以后做域名登记、区块配置、实验等写功能时逐项加进白名单：每一项核对 backend 源码的副作用与 sid 归属（按 id 写、不比对 sid 的要先用 Kumi 的资产记录认归属），要求编辑权限 + 确认 + 审计（Kumi 用户 + 档案 + 请求），并补越权失败用例；正文只收 JSON（上传类 multipart 到时按接口解析表单字段核对 sid）。页面分析的流式读（`/api/page-analysis/{block-insight,ai-analysis/single,ai-analysis/compare}/stream`）本期已从白名单移除：block-insight 按 summaryId / blockId 取数、Kumi 核对不了归属，且消耗 Ptengine AI 额度；热图 / 区块分析功能上线时连同归属校验（先经代理读出该 summary 属于本档案）一起加回。代理的在途请求上限（`PTENGINE_PROXY_WORKSPACE_INFLIGHT`）借用 `rate_windows` 的计数窗口（10 分钟）：窗口到期清零时，跨过这个时刻还在途的请求结束后会多还一次（计数不减到 0 以下），同一时刻可能短暂多放几个；要严格时改成按请求 id 的租约行（到期清理）。代理请求正文上限本期 2MB（只读查询用不到更大），开放写 / 上传时按接口放宽。
- **Ptengine 上线登记采集域名的接口后打开开关**〔Ptengine 答复后〕（检查点 CP-1 / CP-2 / CP-3，计划 Task 6）：现在 `PTENGINE_TRACKING_DOMAINS_API=off`，客户域名不在档案采集范围时只引导到 Ptengine 档案设置手动添加，「重新检查」读 `profilesByPermission`，结论只说「档案设置里看到了 / 没看到」。Ptengine 按域名调研 §5 上线 `profileTrackingDomains` / `addProfileTrackingDomain` / `removeProfileTrackingDomain`（带角色与 sid 归属校验、服务端加锁追加）后：对照 `tests/helpers/fake-ptengine-backend.ts` 核对真实接口的形状与错误码 → 经用户授权在测试环境用一个测试档案登记、移除各一次（最小写操作，报告里列出）→ 打开开关。同时按 Ptengine 答复改 `PTENGINE_REG_DELAY_MIN`（「通常 N 分钟」，默认 5）；若答复 `profilesByPermission.domain` 与 SDK 白名单同步，可以把「看到了」改成「已在采集」。
- **测试环境验证后打开写区块配置的开关**〔需用户授权：CP-14 待授权写操作〕（检查点 CP-4 / CP-14，计划 Task 12）：现在 `PTENGINE_BLOCK_CONFIG_WRITE=off`，页面发到绑了档案的客户域名后，后台任务 `lp_block_config` 只按顶层区块算出区块清单（状态 `computed`），不测坐标、不调 Ptengine。写入按 Ptengine backend 源码实现（page-analysis：`getSlpoConfigs` → `createSlpoConfig`（只建索引）→ `updateSlpoConfig` 整份覆盖，坐标在执行服务的离线沙箱里量；离开地址时 `deletePageAnalysisBE` 清掉 Kumi 写的块），只在假后端验证过。**待授权的写操作**：在测试环境用一个测试档案、一个测试页面——发布一次（建 PC / 手机两份配置并写区块）、改版再发布一次（整份覆盖）、换路径一次（旧地址删 Kumi 的块），核对 Ptengine 区块分析里能看到这几块且坐标合理（PC、手机各一次），报告里列出写了什么。通过后打开开关；打开后已发布页面要重新发布一次（或等下次发布）才会写入。上线前把桥接 Worker 部署成带 `MeasureSandbox`（离线沙箱，`Dockerfile.measure`、`enableInternet: false`）的版本；**部署后到平台管理「域名健康」点「立即自检」并确认通过**（离线沙箱里四条出口——外网 https、直连 IP、UDP 53、云实例元数据——全部被挡住），见 DEPLOY.md「区块坐标测量」。
  - **打开条件**（三条都满足才打开 `PTENGINE_BLOCK_CONFIG_WRITE=on`）：① 上面的 CP-14 写操作经授权在测试环境做完、坐标核对通过；② 生产的桥接 Worker 已带 `MeasureSandbox`，平台管理「域名健康」的出口自检在每个环境都是「通过」（自检没通过或超过 24 小时又补测不过时，Kumi 拒绝测量、区块配置记 `measure_unavailable`，开关打开也不会写）；③ Ptengine 对 PQ-6（page-analysis 写法、选择器）没有相反答复。
  - **打开后的验证步骤**：发一页到绑了档案的客户域名 → 落地页「数据」页签「Ptengine 分析」从「区块配置写入中」到「采集中」（不再是「等待 Ptengine 配置」）→ Ptengine 区块分析里能看到 Kumi 的块名、PC / 手机两份 → 改版再发布后整份换新、旧块不在 → 换路径后旧地址上 Kumi 的块被删（审计 `landing_page.block_config_cleanup`）→ 地址上已有别人手画的区块时进「需要你决定」，接管 / 保留都对。本地可重复的同一套检查：`node --import tsx scripts/native-p2-walkthrough.mjs` 第 2、7 条（假后端 + 本地离线测量容器，结论见 docs/superpowers/specs/2026-11-22-native-p2-acceptance.md）。
- **测试环境真实生成一次热图链接后打开热图深链开关**〔需用户授权：CP-14 待授权写操作〕（计划 Task 14）：现在 `PTENGINE_HEATMAP_LINK=off`，落地页「数据」页签「Ptengine 分析」就绪时给「在 Ptengine 打开」（档案首页）。打开后「打开热图」（PC / 手机）由服务端以档案连接凭证调 `setHeatMapWithToken`（照 Ptengine 前端 `use-heatmap/open-overlay.ts`：令牌 = 区域前缀（按 `ptengineAppUrl` 推出的界面主机）+ md5，配置 = 点击热图、合并地址、这一版上线那天到今天、档案时区），回 `<原始地址>?ptengine_heatmap_token=…&pt_sid=…&pt_lang=…&pt_slpo=2`（长期有效的分享链接）。只在假后端验证过（`tests/landing-pages-ptengine-analysis.test.ts`）。**待授权的写操作**：在测试环境用一个有数据的测试档案页面生成一次（会往 Ptengine 的 `heatmap_config_data_cache` 加一行，不改档案设置），在浏览器打开确认 SDK 叠加出热图、区域前缀对（测试环境 `1`，`PTENGINE_HEATMAP_AREA` 可覆盖）、日期与设备对；同时确认 `authType: MEMBER` 时没登录 Ptengine 的人打开会怎样。**打开开关前要知道的风险**（依据 backend `heat-map.resolver.ts:133` `getHeatMapWithToken` 带 `@SkipAuthentication`、`heatmap_config_data_cache` 没有清理）：令牌不过期；在 Kumi 或 Ptengine 里撤了权限，旧链接仍可用；链接在 Referer 与页面上的第三方脚本里可见（地址带 `ptengine_heatmap_token`）。Kumi 侧的缓解：生成按「分享」授权（页面 edit + 档案 view、要登录、限流、审计 `landing_page.heatmap_link`），菜单里写明「拿到这个链接的人都能看这页的热图，链接目前无法作废」；已请 Ptengine 加 TTL / 作废接口（设计 §6 PQ-27），答复后接上作废。通过后打开开关。
  - **打开后的验证步骤**：就绪页面点「打开热图 → PC 热图 / 手机热图」→ 新标签页里 SDK 叠加出区块与点击热图，日期 = 这一版上线那天到今天、设备对；只有页面「查看」权限的人拿不到链接（403）；审计里有 `landing_page.heatmap_link`。同时把叠加层上每块的曝光 / 流失 / 平均停留与 Kumi 编辑器数据层对一遍：第 2 期验收发现叠加层的区块表（`listPageAnalysisBlockMetricsReport`，ES 管线）与 Ptengine 落地页看板 / data-query（Doris 管线，Kumi 用的这条）口径不同——一页上曝光完全一致、平均停留不同（叠加层是整秒），另一页上叠加层的曝光只有看板的零头（见设计 §6 PQ-28）。Ptengine 答复前，Kumi 的数与 Ptengine 落地页看板一致，叠加层上的数可能不同；菜单说明里不承诺两边一样。
- **测试环境验证后打开 A/B 测试写 Ptengine 体验记录的开关**〔需用户授权：CP-14 待授权写操作〕（检查点 CP-10 / CP-13 / CP-14 / CP-15，计划 Task 21）：现在 `PTENGINE_ABTEST_WRITE=off`，任何路径都不调体验记录的写接口（适配器先挡、`proxy.ts` 的内部写每个字段 / 路径再挡一次）；并集编译（挂着测试的页面发到客户域名时原版成品带上版本 B 的样式、组件脚本与图片）、块级改动清单（53–56 四类、`[data-pt-id]`、单块 64KB / 整份 512KB 上限）照常。适配器 `server/integrations/ptengine/engage/`（v5 = 5.0 REST `assemble_experience` 等 + GraphQL 发布 / 停止 / 推全，每个请求带服务端生成的 `ts` 毫秒与 `traceId`；v4 = `createEngageV4`（不压缩）+ `updateEngageV4`（gzip + base64））只在假后端验证过（`tests/ptengine-engage-adapter.test.ts`）。**待授权的写操作**：在测试环境用一个测试档案、一个不会有真实流量的测试页面，4.0 与 5.0（名单内的测试档案）各走一遍——建草稿（核对 Ptengine 里是 INLINE、对照组 + 版本 B、全部访客、只投这一页、流量与目标对）→ 回读改动条数 → 用预览链接在真实页面上看版本 B（核对 SDK 按 `[data-pt-id]` 换块、插块、隐藏、挪位都对，PC 与手机各一次，防闪烁生效）→ 发布 → `stopOtherVersionTraffic` 过渡 → `pauseEngageV4` 停止（核对 SDK 不再下发），报告里列出写了什么。同时向 Ptengine 确认（不改代码只调常量）：CP-10 改动清单上限、CP-13 5.0 接口寿命与 `ts` / `traceId` 写法、4.0 的 `usergroups: []` 是否等于「全部访客」（Ptengine 老前端默认选 `source = default` 的分群）、`createEngageV4` 在提交后才解 JWT 的顺序问题对 Kumi 无影响（Kumi 用登录用户令牌）。通过后打开开关。
- **离线沙箱的 Chromium 按节奏升级**〔上线后持续〕（计划 Task 12 安全复审 M9）：`sandbox/cloudflare-executor/measure/package.json` 的 `playwright-core` 与根 `package.json` 同版本，每月跟一次 Playwright 稳定版、有 Chromium 高危漏洞公告时当周升级；升级流程见 DEPLOY.md「区块坐标测量」（重建镜像、`ldd` 核对、跑真实 Chromium 用例、部署桥接 Worker）。
- **Ptengine 原生源**〔上线前〕（设计 §1 非目标；第 1、2 期验收 docs/superpowers/specs/2026-11-22-native-p1-acceptance.md、2026-11-22-native-p2-acceptance.md）：
  - **已完成**：Ptengine 档案是 Kumi 资产，导入后一键初始化；落地页发到绑了档案的客户域名时 `<head>` 最前面自动带追踪代码（第 1 期）；「Ptengine 分析」（十五种状态各有下一步动作，就绪时三项数字、转化目标、热图入口；在落地页「数据」页签，没接上时的三步前提卡在「数据」与「优化」页签）；编辑器「区块数据」层（四项指标、这一版上线以来 / 7 天 / 30 天 / 自定义、看上一版、样本不足、新加的块、草稿已改）；AI 读区块数据给可撤回的改动建议（采用 = 一笔修订、可撤回、口头「按第 N 条改」）；本体「落地页区块」类型（数据包 v3）与区块指标进「今天」和自动规则；企划构成每段的上线数据（第 2 期）。区块数字已在测试账号真实页面上与 Ptengine 落地页看板逐块一致（PC、手机）。
  - **第 3 期已完成**（验收 docs/superpowers/specs/2026-11-22-native-p3-acceptance.md）：落地页 A/B 测试——版本 B 是同一页的修订分支、三个入口与前提检查、并集编译与块级改动清单、可恢复的发布编排与确认卡、报告与严格判胜、日成绩进本体与判出胜者提醒、测试中锁定与发布原版新版本、改流量 / 停止、在网站上看版本 B（预览链接）、推全（去重保护、过渡、等生效、停记录）/ 保留原版 / 撤回 / 删除、结论回流（企划与落地页 AI 经 `find_context` 查到）、5.0 / 4.0 两代；写 Ptengine 的部分都在开关 `PTENGINE_ABTEST_WRITE` 后面，只在假后端与本地边缘验证过。
  - **第 5 期已完成**（验收 docs/superpowers/specs/2026-11-22-native-p5-acceptance.md）：站内触达（弹窗 / 悬浮条）——资产与三个起点（本体人群 / 企划画像 / 一句话先复述）、弹窗画布与 AI、编译成 4.0 信封、人群与投放规则、可恢复的发布 / 更新投放 / 停止编排与确认卡、Kumi 页主动触发、数据页签与日成绩进本体、结论回流、「今天」方案卡、可选 A/B；写 Ptengine 的部分都在开关 `PTENGINE_ONSITE_WRITE` 后面，只在假后端 + 本地边缘 + 访客 SDK 替身上验证过；4.0 施策报告的读法在测试账号真实记录上只读核对过。
  - **剩下的**：站内触达写开关的真实验证与打开（CP-14 第 9–12 项）、CP-17 到 CP-23 的答复（下面「站内触达：检查点答复状态与要调的常量」）；写区块配置、热图深链、A/B 测试写体验记录三个开关的真实验证与打开（本节上面三条与下面的 CP-14 汇总表）；PV 用量（下面一条，CP-6）；表单的 Ptengine 三项（用户属性写入 identify（CP-7）、体验内嵌、预发布数据）；A/B 测试的检查点答复（下面「A/B 测试：检查点答复状态与要调的常量」）。
- **区块数据延迟常量按 Ptengine 答复调**〔Ptengine 答复后〕（检查点 CP-3 / PQ-7，计划 Task 13）：`shared/landing-pages/block-metrics.ts` 的 `BLOCK_DATA_DELAY_MIN = 30`——区块配置写进去（或这一版上线）后多少分钟内算「采集中」，落地页「数据」页签与编辑器写「通常 N 分钟后有区块数据」、到点自动刷新都用它。Ptengine 答复「从采集到区块数据可查要多久、当天数据何时稳定」后改这个常量（文案不用改）；同时确认「这一版上线以来」按档案时区按日取数时，上线当天发布前的访问也会计入（Ptengine 只收日期）是否可以接受。
- **本月 PV 用量接口到位后在「数据」页签加一行**〔Ptengine 答复后〕（检查点 CP-6 / PQ-9，计划 Task 10 / 14）：现在没有读「档案本月 PV 用量 / 上限」的接口，落地页「数据」页签「Ptengine 分析」与导入完成页只写「这页的访问计入档案「X」的月 PV 配额」，不显示数字。接口到位后：核对它只读、按 sid 取数，加进 `proxy.ts` 的读白名单（或服务端内部读），在「Ptengine 分析」脚注显示「本月已用 N / 上限 M」，接近上限（例如 80%）时提示；超了整个档案停采（设计 §7 风险 2）要明说。
- **页面分析的流式读接口加回白名单前先做归属校验**〔做 Ptengine 热图 AI 分析时〕（沿用上面「代理本期只读」一条）：`/api/page-analysis/{block-insight,ai-analysis/single,ai-analysis/compare}/stream` 现在不在 `READ_REST` 里。要加回时：block-insight 按 summaryId / blockId 取数，Ptengine 不比对 sid——先经代理读出这个 summary 属于本档案（同一档案、同一地址）再放行，ai-analysis 的 `input.sid` / `inputs[].sid` 逐个核对；这三个接口会消耗 Ptengine AI 额度，界面要说明会计 Ptengine 额度（设计 §3.4）；补越权失败用例（别的档案的 summaryId 403）。第 2 期 Kumi 用自己的模型读 Ptengine 原始数据，没有用到它们。
- **站内触达的人群与规则：真实投放前核对的几项**〔测试环境写授权后，随第 5 期真实验收（设计 §9.16 第 2 条）〕（计划 Task 28；规则翻译在 `shared/onsite/rules.ts engageTargeting`，依据 Ptengine origin/develop 源码，分群列表形状已用测试账号只读核对）：
  - **国家 / 地区的取值**：条件人群的 `country` 原样下发 Ptengine 词表里的值（界面从档案词表里选）；backend 测试里同时出现 `JP` 与 `United States` 两种写法，真实投放前在测试环境核对 collector 存的是哪种，必要时界面只允许从词表选。
  - **「每 N 天 1 次」「N 秒后自动收起」没有提供**：Ptengine 存得下 `day` / `closeDay` 频次，但 SDK 只执行 `session`，collector 是否执行无法从源码确认；SDK 也没有自动收起。Ptengine 答复投放端执行这两项后再加进规则（`rulesSchema`）。
  - **想离开时（exit intent）投到全部设备**：Ptengine 的触发条件是记录级、多个条件取先到的，没法按设备分开；现在写成「想离开」或「停留 N 秒」先到者，电脑上停留 N 秒也会出现（翻译结果的 notes 里如实标出，界面要说明）。若要电脑只按想离开、手机按停留，需要拆成两条（只 PC / 只手机），或等 Ptengine 支持按终端的触发。
  - **5.0 的人群编号**：站内触达开放 5.0 之前，本体「人群」要改为同步 5.0 的分群（`userSegments`，user_segment 表，与 4.0 usergroup 表不是同一套编号），恢复的 5.0 人群节点才能直接用 `userSegmentId`。
  - **人群规模**：本体里还没有「人群近 7 天访客」指标，选择器与确认卡不显示数字（设计：没有就不显示）。Ptengine 若提供按分群的访客数读法（`getUserGroupConfigs` 的 users / actives 口径待确认），再接成指标。

### CP-14 待授权的测试环境写操作（第 1–5 期汇总；第 4 期暂缓，没有写操作）

对 Ptengine 测试环境的写操作都要用户先授权，只做最小改动，做完把写了什么列进报告。没授权前全部只在假后端验证（走查脚本 `scripts/native-p1-walkthrough.mjs` / `scripts/native-p2-walkthrough.mjs` / `scripts/native-p3-walkthrough.mjs` / `scripts/native-p5-walkthrough.mjs`；第 3、5 期另有本地边缘 + 访客 SDK 替身）。截至第 5 期验收（2026-11-24），下表 12 项都还没有授权、一项都没做；对测试环境只做过登录与只读查询。

| # | 期 | 写什么（要写的对象） | 为什么要真写一次 | 影响范围（要申请的最小写授权） | 详见 | 状态（2026-11-24） |
|---|---|---|---|---|---|---|
| 1 | 第 1 期 | 给一个测试档案的采集域名手动加一个真实测试域名的主域，回 Kumi 点「已在 Ptengine 添加，重新检查」，验完删掉 | 证实 `profilesByPermission` 与档案设置同步（PQ-2），域名转「已覆盖」 | 这一个测试档案的采集域名列表，加的主域没有真实流量，验完恢复 | §2「验证在 Ptengine 加主域后重新检查转为已覆盖」 | 未授权，未做 |
| 2 | 第 2 期 | 用一个测试档案、一个测试页面：发布一次（建 PC / 手机两份 page-analysis 配置并写区块）、改版再发布一次（整份覆盖）、换路径一次（旧地址删 Kumi 的块）；需要时接管一次已有配置 | page-analysis 的写法与坐标只在假后端按源码建模过（PQ-6）；打开 `PTENGINE_BLOCK_CONFIG_WRITE` 的前提 | 这个测试档案里这一两个测试地址的区块配置（`page_config_index` / `page_block_config`），不动别的地址、不动元素配置 | 本节「测试环境验证后打开写区块配置的开关」 | 未授权，未做 |
| 3 | 第 2 期 | 对一个有数据的测试页面调一次 `setHeatMapWithToken`（Kumi「打开热图」），浏览器打开回来的链接 | 令牌区域前缀、配置形状、SDK 叠加只在假后端建模过；顺带核对叠加层与 Kumi 的区块数字（PQ-28）；打开 `PTENGINE_HEATMAP_LINK` 的前提 | 往 `heatmap_config_data_cache` 加一行（键 = 令牌），不改档案设置；生成的是长期有效的分享链接，目前无法作废（PQ-27） | 本节「测试环境真实生成一次热图链接后打开热图深链开关」 | 未授权，未做 |
| 4 | 第 3 期 | **测试环境真实发布一次 A/B 测试（4.0 与 5.0 各一次）**：用一个测试档案（5.0 用名单内的测试档案）、一个不会有真实流量的测试页面，走 Kumi 的完整发布——确认卡 → 后台编排（并集重新部署 → 改动清单 → `createEngageV4` / `assemble_experience` 建草稿 → 回读改动条数 → 绑定转化目标 → `publishEngageV4` 发布）；测试中点一次「在网站上看版本 B」（4.0 `previewKey` / 5.0 `preview_inline_version` 签预览 key，核对带 `preview_ptx_token` 的地址上 SDK 显示版本 B、防闪烁生效）；再走一次失败后「放弃发布」（`deleteEngageV4` 删草稿）；最后 `pauseEngageV4` 停掉 | 编排、幂等键找回、回读、目标绑定（CP-8：`goalBindings` / 4.0 `goals` 与 List-Catalog / `getGoalsConfig` 的目标 id 是同一套）、删除草稿只在假后端按源码建模过；打开 `PTENGINE_ABTEST_WRITE` 的前提 | 这个测试档案里 Kumi 建的 2–3 条体验记录（发布的那条停掉、放弃的那条软删除），测试页面的成品按并集重新部署（访客看到的正文不变）；不建、不改转化目标（目标要先在 Ptengine 里有：由事件 `kumi_form_submit` 或按钮埋点名触发） | 本节「测试环境验证后打开 A/B 测试写 Ptengine 体验记录的开关」、`tests/abtests-publish.test.ts` | 未授权，未做 |
| 5 | 第 3 期 | 在第 4 项发布出去的测试上：**改一次流量**（`updateEngageV4` / `update_experience_rates` 保存 → `publishEngageV4` 生效）、**停止一次**（`pauseEngageV4`，回读是停止）；开着写区块配置开关时再看一次版本 B 的区块配置桶（`createSlpoConfig` 带 `engageVersion` = 版本 B 的编号 → `updateSlpoConfig`） | 运行中的记录「保存后再发布才生效」、停止后 SDK 不再下发、`page_block_metrics` 按 `experienceId + versionIds` 读到版本 B 自己的配置桶，都只在假后端按源码建模过（计划 Task 23） | 同上测试档案里那一条体验记录的流量与状态；版本 B 的配置桶只在这个测试地址上 | 本节下面「A/B 测试进行中」 | 未授权，未做 |
| 6 | 第 3 期 | **测试环境推全一次（4.0 / 5.0 各一）**：在第 4 项发布出去、判出（或手动收尾）的测试上走 Kumi 的推全——确认卡 → 后台编排（版本 B 写成新版本并单版重新发布 → `stopOtherVersionTraffic` 过渡 → 回读线上 HTML + 等生效 → `pauseEngageV4` 停记录 → 结论写进本体）；再在另一条测试上走一次「保留原版并结束」与「删除测试」（`deleteEngageV4` 删已停止的记录） | 过渡（5.0 上能不能用，CP-9）、停记录后 SDK 不再下发（验收 §4.8-6：浏览器里没有改动、没有防闪烁遮罩，过渡窗口内新块不重复）、生效延迟（CP-11）都只在假后端 / 本地边缘上验证过 | 同上测试档案里这两条体验记录的流量、状态与删除；测试页面多一个版本 | 本节「A/B 测试收尾」 | 未授权，未做 |
| 7 | 第 3 期 | **真实分流与目标计入（验收 §4.8 第 3、4 条）**：第 4 项发布出去的测试保持测试中，用两个干净的浏览器（各清一次 Cookie 后）各访问 20 次、再换 3–5 个干净浏览器各访问一次，看 Ptengine 报告里两个版本的曝光人数比例接近设定流量、同一浏览器版本不变、首屏不闪（录屏看第一帧）；在两个版本各提交一次 Kumi 表单、各点一次目标按钮，第二天看 Ptengine A/B 报告里对应版本的目标达成 +1、Kumi 面板同数 | 分流与目标计入是 Ptengine SDK 与采集管线的行为，本地只能用 SDK 替身验证 Kumi 这一侧（追踪代码在 `<head>` 最前、并集成品里版本 B 的样式与图片齐全、防闪烁第一帧不露原版） | 同上测试档案、测试页面的几十次访问与几次表单提交（会进这个测试档案的数据，计入 PV 配额）；表单提交是测试数据，验完在 Kumi 表单里删掉 | 第 3 期验收 docs/superpowers/specs/2026-11-22-native-p3-acceptance.md 第 3、4 条 | 未授权，未做 |
| 8 | 第 3、5 期 | **客户域名要能从外网与 Kumi 节点访问**：第 4–7、9–12 项都要一个真实可达的客户测试域名（经 Kumi 的 SaaS 区接入、证书有效），页面发到它上面；推全的回读（`?kumi_check=` 绕过缓存）从 Kumi 节点读这个地址 | 测试环境没有真实 SaaS 区与可达的客户域名，本地边缘（`*.localhost` + 临时 CA）只能模拟；回读穿过真实 CDN 缓存的行为没验过 | 一个测试域名的 DNS（CNAME 指向 Kumi）与证书签发；不动别的域名 | §2「客户自定义域名」、本节「A/B 测试收尾」 | 未授权，未做 |
| 9 | 第 5 期 | **测试环境真实发布 / 更新 / 停止一条弹窗与一条悬浮条（4.0）**：用一个测试档案、一个不会有真实流量的测试页面（Kumi 页发到可达的测试域名，或装了测试档案追踪代码的测试站页面），走 Kumi 的完整流程——发布确认卡 → 后台编排（编译信封 → `createEngageV4`（POPUP / STICKY_BAR、`isABTest: false`）+ `updateEngageV4` 整份写 → `getEngageV4` 回读核对 → `publishEngageV4`，指定将来开始时间的走 `saveAndScheduleEngageV4`）；改一次频次走「更新投放」卡（`updateEngageV4` 后再 `publishEngageV4` 生效）；停止一次（`pauseEngageV4`，回读 PAUSE）；停止后彻底删除（后台 `deleteEngageV4`）。弹窗用「开始填表 N 秒没提交」的页面事件再走一遍：投放后页面带触发脚本、停止后去掉 | **重点核对 `hasSync`**：发布这一步「Ptengine 里已经按这一份在投放（上次成功、回包丢了）就跳过、不再发布」完全靠它——要确认 `updateEngageV4` 改了投放中的记录后 `hasSync` 变 false、`publishEngageV4` 之后回到 true（与假后端一致）；若真实后端在更新后仍是 true，更新投放会被误判为已生效而跳过发布，必须改判断再开开关。其余：回读的规范化（人群 `usergroups` 经 `userGroupInputParser` 存取后的形状、`trigger` / `schedule` 是否原样回读，`server/onsite/publish.ts keyOfDetail`）、`saveAndScheduleEngageV4` 的状态、SDK 收到 JS 触发的时机（`ptengine.showPopup(<记录 id>)` 早于 SDK 注册监听会丢，触发脚本每 200ms 等 SDK 最多 10 秒）、弹窗里 Kumi 表单 iframe 能否渲染（CP-22）、「开始填表 N 秒没提交」在真实 SDK 下能否触发（Kumi 页上的表单是 embed.js 挂的跨源 iframe：Task 33 在真实 Chrome 里发现宿主页收不到 focusin、只听 focusin 永远不触发，已改为同时听 window blur + `document.activeElement` 是表单 iframe（提交 9418aa70），本地 Chrome + SDK 替身已通过；Safari 手机与电脑各一次仍要在真实页面上看）都只在假后端 / jsdom 里按源码建模过；打开 `PTENGINE_ONSITE_WRITE` 的前提 | 这个测试档案里两条投放记录（建、改、停、删）与它们在测试页面上的展示；施策数用量 +2（删后恢复），曝光计入月投放人数配额 | 本节「测试环境验证后打开站内触达写开关」 | 未授权，未做 |
| 10 | 第 5 期 | **测试环境站内触达 A/B 一次（4.0）**：在第 9 项那条测试弹窗上走 Kumi 的完整流程——投放页签打开「做成 A/B 测试」（显示 vs 不显示，目标选测试档案的一个转化目标）→「更新投放」卡（`updateEngageV4`：`enableABTest: true`、`trafficMode: CUSTOM`、`calculateConfidence / calculateDays`、版本 = 「显示」+ 对照组 `${记录 id}_control_group`（没有终端）→ `publishEngageV4` 生效）；两个干净浏览器各访问几次，确认一个看到弹窗、一个看不到（对照组），第二天看 Ptengine 4.0 A/B 分析（`getMultiVersionDetailReport`，对照组有曝光）与 Kumi 数据页签同数；再「保留『显示』继续投放」（`deleteAndUpdateEngageVersions` 删对照组、`enableABTest: false`、版本只剩「显示」→ `publishEngageV4`），回读只剩一个版本、记录仍 RUNNING；最后改成两版创意（版本 B 改一句文案）更新投放一次、再停止 | 弹窗对照组的曝光包（SDK `_controlGroup` 预置空弹窗按触发发包）、4.0 A/B 分析对 POPUP 记录的口径、`deleteAndUpdateEngageVersions` 的 `saveDeletedVersionConfigs`、结束 A/B 后 `hasSync` 与再发布都只在假后端按源码建模过（计划 Task 32） | 同第 9 项那条测试弹窗的版本结构、流量与状态；对照组 / 版本 B 的配置被 Ptengine 存进已删版本表（报告里看得到），不动别的记录 | 本节「站内触达的可选 A/B」 | 未授权，未做 |
| 11 | 第 5 期 | **装了测试档案追踪代码的「客户站」测试页**：一个静态测试页（可以和第 8 项同一个测试域名下的另一路径），`<head>` 里放测试档案的追踪代码，主机名在测试档案的采集域名里（不在时先按第 1 项的做法加主域，验完删）；在 Kumi 新建对话框里输网址，核对检测结论是「已安装追踪代码」 | 设计 §9.16 第 2 条的「客户站」部分要一个真实装了追踪代码、SDK 会发包的页面；本地只用路由拦截的静态页 + SDK 替身验过 Kumi 这一侧（检测、规则、信封） | 这个测试页本身（不是 Ptengine 的写）；若要加采集域名，影响同第 1 项 | 第 5 期验收 docs/superpowers/specs/2026-11-22-native-p5-acceptance.md 第 2 条 | 未授权，未做 |
| 12 | 第 5 期 | **真实浏览器验收设计 §9.16 第 2–5、7 条**（在第 9、10 项发布出去的记录上，Chrome 与 Safari、电脑与手机各一次）：按出现时机与频次出现、不在人群里的浏览器看不到、关闭后按频次不再出现（第 2 条）；Kumi 页上开始填表 N 秒没提交 → 弹窗出现，停止后页面不带触发脚本（第 3 条）；弹窗里的 Kumi 表单（iframe）**渲染并提交**一次 → Kumi 线索带来源触达、数据页签提交数 +1，第二天看 Ptengine 施策报告的 `engageSubmit` 是否为 0（第 4 条、CP-22 / CP-23、上面「站内触达的数据」④）；第二天核对数据页签与施策报告同数、日成绩进本体（第 5 条）；「显示 vs 不显示」两个干净浏览器一个看得到一个看不到、Ptengine 4.0 A/B 分析对照组有曝光（第 7 条） | Ptengine SDK 的投放、频次、人群判定、JS 触发时机、弹窗里 iframe 渲染、采集管线都只能在真实 SDK 上看；本地 SDK 替身只验证 Kumi 写进去的东西拼得起来（第 5 期验收第 2–4、7 条「Kumi 这一侧通过」） | 测试档案里第 9、10 项那几条记录的几十次访问（计入 PV 与月投放人数配额）、两三次测试表单提交（验完在 Kumi 表单里删掉）；不新建记录 | 第 5 期验收 docs/superpowers/specs/2026-11-22-native-p5-acceptance.md | 未授权，未做 |

第 3 期（A/B 测试写体验记录）的其余待授权项见本节「测试环境验证后打开 A/B 测试写 Ptengine 体验记录的开关」。

- **站内触达的可选 A/B**〔需用户授权：CP-14 待授权写操作第 10 项〕（计划 Task 32，设计 §9.12）：只走 4.0（5.0 站内触达一律不写）。写开关仍是 `PTENGINE_ONSITE_WRITE`；门禁 `onsiteMutationProblem` 只放 Kumi 的两种版本结构（显示 vs 不显示 = 「显示」+ `${记录 id}_control_group` 不带终端；两版创意 = 两个放弹窗的版本），删版本只经 `deleteAndUpdateEngageVersions`。第 10 项做完要核对：① 回读时对照组 / 版本 B 的 `rate`、`enableABTest`、`calculateConfidence / calculateDays` 是否原样回来（`keyOfDetail` 的 `structure` / `ab` 比对，不一致时改规范化、不放宽）；② 结束 A/B 后 Ptengine 报告里被删的版本还在（`showDelVersions`）；③ 判胜数与 Ptengine 4.0 A/B 报告的胜者一致（CP-12 口径）。
- **测试环境验证后打开站内触达写开关**〔需用户授权：CP-14 待授权写操作第 9 项〕（检查点 CP-14 / CP-18 / CP-19 / CP-21，计划 Task 29）：现在 `PTENGINE_ONSITE_WRITE=off`，发布 / 更新投放 / 停止的确认卡写明「还没有打开」、任何路径都不调站内触达的写接口（`server/integrations/ptengine/engage/onsite.ts` 先挡、`proxy.ts` 用途 onsite 的内部写每个字段再挡一次，正文只收 Kumi 的写法）；草稿、创意、规则照常可改。第 9 项做完、回读规范化与 hasSync 核对过（不一致时改 `keyOfDetail` 的规范化，不放宽核对）再打开。5.0 等 PQ-22 / PQ-23 答复后再加切换（现在站内触达一律走 4.0、没有切到 5.0 的开关，不用「对照组 0%」冒充纯投放）。

- **站内触达的数据：测试环境核对施策报告的字段与口径**〔第 9 项做完后，只读；第 5 期验收 Task 33〕（检查点 CP-18 / CP-22 / CP-23，计划 Task 31）：数据页签与日成绩读 4.0 施策报告（`getEngageV4MetricsReport` 合计、`getEngageV4CurveData` 按天（funName engageView / engageClick / engageClose / engageGoal，groupBy day，日期 `yyyy/MM/dd`）、`getEngageV4InsightReport` funName terminalType 按设备（name 1 手机 / 2 PC / 4 平板）），5.0 读 data-query `experience_report`（整体 / date / terminalType，`column_meta` 按 goalId 认目标列）——都按 backend 源码（`engagev4-report.service.ts`、`experience-report.service.ts`）在假后端建模，没在真实账号上读过 POPUP / STICKY_BAR 记录的报告。要核对：① 第 9 项发布的那条弹窗，Kumi 数据页签的曝光 / 点击 / 关闭人数与 Ptengine 施策报告页一致（同一日期范围、档案时区）；② 曲线在没有数的日子回不回点（Kumi 已按天补 0）；③ terminalType 的 name 是不是数字字符串（`"2"` / `"1"`）；④ 弹窗里 Kumi 表单（iframe）提交时，Ptengine 的 engageSubmit 是否为 0（Kumi 的「表单提交」按 Kumi 答卷数，CP-22 / CP-23；若 SDK 也记了提交，数据页签仍以 Kumi 为准并写明来源）。⑤ 5.0 档案的「在 Ptengine 打开」链接（`server/onsite/report.ts ptengineUrl`：`/ai/<sid>/experience/<id>`）能不能打开这条的报告页（按 frontend 路由推的，没在真实 5.0 档案上点过；打不开就改成正确路径或对 5.0 不给链接）。不一致时只改 `engage/v4.ts v4DeliveryReport` / `v5.ts v5DeliveryReport` 的读法，形状不变。日成绩同步频率 `ONSITE_DAILY_INTERVAL_MS`（默认 1 小时）按 Ptengine 的数据延迟复核。
  - **Task 33 只读核对结果（11-24，测试账号，只登录与只读查询；`scripts/native-p5-walkthrough.mjs` 的 `NATIVE_P5_REAL=1` 段）**：15 个档案里列出 4.0 弹窗 / 悬浮条 446 条（5.0 列表里 28 条），挑一条有数据的已停止弹窗，用 Kumi 的读法（`v4DeliveryReport`，经 `proxy.ts` 的内部读门禁）读最近 90 天、与施策报告页同参数的原始返回逐项比：**① 已核**——合计曝光 / 点击 / 关闭（20 / 2 / 3）与施策报告合计一致，按天之和与曲线原始返回之和一致（按天 UU 之和 24 > 合计 20，UU 跨天不可加，数据页签已写明）；**② 已核**——曲线只回有数的日子（90 天里回 27 个点），Kumi 按天补 0 是必要的，日期格式 `yyyy/MM/dd`；**③ 已核**——`terminalType` 的 name 是数字字符串（`"2"`），Kumi 拆设备与原始相加一致；**④ 未核**——那条记录的 `engageSubmit` = 0，但它是 Ptengine 自己的弹窗；Kumi 表单（iframe）提交时 SDK 记不记提交，要发布一条带 Kumi 表单的弹窗才看得到（CP-14 第 9 / 12 项）；**⑤ 已处理**——按 frontend-base origin/develop 源码，新界面 `/ai/<sid>/experience/<id>` 有这个路由但整块 Experience 区按登录邮箱白名单放行（`ExperienceGate` + `VITE_EXPERIENCE_EMAILS`，生产与 staging 都是 `@ptmind.com`），测试环境 `/ai/` 也还是老界面；客户点开是 404，Kumi 判断不了谁在名单里——Task 33 改为 5.0 记录一律不给「在 Ptengine 打开」（A/B 与站内触达同一条，提交 f7e5e923）。

- **站内触达：检查点答复状态与要调的常量**〔Ptengine 答复后〕（第 5 期验收 Task 33 汇总，2026-11-24；结论见 docs/superpowers/specs/2026-11-22-native-p5-acceptance.md）。CP-17 到 CP-23 **都还没有答复**，全部按计划的兜底实现；「旁证」是 Task 33 在测试环境只读看到的，不等于答复：
  | 检查点 | 现在怎么做（兜底） | 旁证 / 状态 | 答复后改哪里 |
  |---|---|---|---|
  | CP-17 整页边缘分流 LPO（PQ-21） | 不做，只记录答复 | 未答复 | 答复「还做」时另起设计，不在第 5 期范围 |
  | CP-18 5.0 建不出纯投放、4.0 记录的报告读法（PQ-22） | 站内触达只走 4.0 `createEngageV4`（POPUP / STICKY_BAR、`isABTest: false`），报告读 4.0 施策报告；代码里没有 5.0 路径，不用「对照组 0%」冒充 | 4.0 施策报告的读法已在测试环境真实弹窗记录上只读核对（上面「站内触达的数据」①②③） | 见下面「站内触达开放 5.0 的条件」 |
  | CP-19 5.0 弹窗发布名单、`features.POPUP`（PQ-23） | 同 CP-18 走 4.0 | 未答复 | 开放后随 CP-18 一起切 |
  | CP-20 版本级人群不下发（PQ-24） | 一个画像一条，企划里批量建（一张卡） | 未答复 | 下发后再评估「一条多画像」（要改创意的版本结构，不是改常量） |
  | CP-21 信封 / lp-editor 版本 / 大小上限 / 4.0 预览（PQ-25） | 只写与编辑器同形的 `widgets[] → widgetNodes{html, css, commonStyle: ""} + widgetSettings`（不依赖编辑器源文档）；大小上限 `ONSITE_ENVELOPE_MAX_BYTES` = 128KB（`shared/onsite/creative.ts`，发布前检查与 `proxy.ts` 写门禁共用）；发布前只给画布预览 | 测试环境抽样 32 条 Ptengine 自己写的 4.0 弹窗 / 悬浮条：信封都是同一形状（`widgetNodes{commonStyle, css, html}` 或 `{css, html}`、`widgetSettings` 至少 `position` / `showMask`），Kumi 写的键是它的子集（不写 `version`：SDK 只拿它加入场动画）；**Kumi 的信封还没在真实 4.0 上写过一次**（CP-14 第 9 项） | 答复给出上限时改 `ONSITE_ENVELOPE_MAX_BYTES`；给出 4.0 预览参数时加「在网站上预览」 |
  | CP-22 SDK 弹窗里能否放 iframe（Kumi 表单）（PQ-25） | 弹窗里的 Kumi 表单写成表单页 iframe（带 `onsite=<id>`）；编辑器同时给「按钮 → 打开表单页 / 跳到落地页表单区」，发布前检查提示 `ONSITE_FORM_IFRAME` | 测试环境里有 Ptengine 自己的弹窗信封带 iframe（存得下）；本地真实 Chrome + SDK 替身：弹窗里 iframe 表单渲染、提交、线索带来源都通过；真实 SDK 未验（CP-14 第 12 项） | 真实 SDK 不渲染 iframe 时：发布前检查把 `ONSITE_FORM_IFRAME` 升为阻止并引导改成按钮 |
  | CP-23 读 Ptengine 原生弹窗表单与自动推送（PQ-26） | v1 只用 Kumi 表单，线索直接进 Kumi | 不需要答复也能上线 | 以后要支持「在 Ptengine 里做的弹窗」时再接 |
  - **站内触达开放 5.0 的条件**（现在没有开关、一律走 4.0，5.0 的代码已删掉不留死路径；五条都满足后按 git 历史 04f7bb0c 恢复读取底子——报告读 data-query `experience_report`（`v5DeliveryReport`）、人群节点 `v5AudienceNode`、发布时附的编辑器源文档 `widgetLayout`、按档案切 5.0 的开关与接口代际选择，再接上 5.0 的写）：① PQ-22 答复 5.0 能建不带对照组的纯投放（`hasControl` 可为 false、`enableABTest=false`），或书面确认「对照组 0%」不影响施策报告与 `monthlyCampaignViewUsers` 计费；② PQ-23 答复 5.0 弹窗发布对 Kumi 试点档案开放（`VITE_EXPERIENCE_PUBLISH_POPUP_SIDS` / `features.POPUP`）；③ 本体「人群」改为同步 5.0 的分群（`userSegments`，见上面「站内触达的人群与规则」）；④ CP-14 第 9 项在 5.0 名单内的测试档案上同样走一遍（建、回读、发布、更新、停止、删除）并核对 data-query `experience_report` 的读法；⑤ 「在 Ptengine 打开」对 5.0 记录仍不给（CP-16），帮助站写明。开放后站内触达的可选 A/B 仍只走 4.0（Task 32 的门禁不变）。
  - **`PTENGINE_ONSITE_WRITE` 打开条件**：见本节「测试环境验证后打开站内触达写开关」——CP-14 第 9 项做完且 `hasSync`、回读规范化核对过；第 11、12 项至少在 Chrome 电脑 / 手机各走一次，弹窗里 iframe 表单真实渲染（CP-22），否则先把表单改成按钮再开。
  - **信封大小**：`ONSITE_ENVELOPE_MAX_BYTES` = 128KB 是 Kumi 定的（Ptengine 没有公开上限）；真实写一次（第 9 项）时顺带看 Ptengine 存下的信封与 Kumi 算的字节数是否一致（`updateEngageV4` 是 gzip + base64，存下的是原文）。PQ-25 答复前不放大。
  - **月投放人数配额提示**：发布 / 批量发布卡写「访客看到一次，就计入档案「X」在 Ptengine 套餐里每月能触达的人数」，新套餐读得到 `monthlyCampaignViewUsers` 时附「本月已用 N / M 人」（同一档案的批量卡也给，提交 a81818e5）；旧套餐（`scheme: legacy`）与读不到时只写那句话。上线前向 Ptengine 确认：已用数是不是本月口径、多久更新；用满之后 SDK 是停止投放还是照投超额计费——停止投放时要在卡上「接近上限（例如 80%）」提醒、用满时阻止发布并说明，现在两者都没做（没有依据前不猜）。
  - **手机端弹窗规则复核**：现在手机端的弹窗不允许全屏遮罩（`ONSITE_MOBILE_MASK` 阻止发布，悬浮条不受影响），想离开在手机上换成停留 N 秒（`exit_intent.mobileSeconds`）；第 12 项在真实 iPhone / Android 上各看一次：弹窗占屏多少、关闭按钮好不好点、会不会挡住页面主要内容（搜索引擎对移动端侵入式插页降权）。占屏明显过大时加一条「手机端弹窗高度不超过视口的 X%」的发布前检查（常量），再改默认位置。
- **A/B 测试：检查点答复状态与要调的常量**〔Ptengine 答复后〕（第 3 期验收 Task 25 汇总，2026-11-23；结论见 docs/superpowers/specs/2026-11-22-native-p3-acceptance.md）。下面的检查点**都还没有答复**，全部按计划的兜底实现上线；答复后只改常量或删兜底分支，不改界面：
  | 检查点 | 现在怎么做（兜底） | 答复后改哪里 |
  |---|---|---|
  | CP-8 目标能否用 Kumi 自定义事件（PQ-12） | 目标优先绑 `ptengine.track` 的事件（表单 `kumi_form_submit` / 按钮埋点名）；档案目标列表里还没有这个事件时，在发布卡上让人从档案已有的转化目标里选；都没有就阻止发布（`server/abtests/goals.ts`） | 答复「可以直接用事件」：发布编排在 Ptengine 侧按事件建目标，去掉「从已有目标里选」的兜底；答复「不可以」：保持 |
  | CP-9 5.0 上 `stopOtherVersionTraffic`（PQ-13） | 照调；Ptengine 不接受时跳过过渡并审计 `ab_test.promote_transition_skipped`（`server/abtests/promote.ts transitionSkippable`） | 能用：删跳过分支；不能用：保持（窗口内对照组访客看原版几分钟，可接受） |
  | CP-10 改动清单上限（PQ-14） | 单块 `AB_BLOCK_MAX_BYTES` 64KB、整份 `AB_CHANGES_MAX_BYTES` 512KB（`shared/abtests/diff.ts`），超限发布前检查阻止 | 按答复改两个常量 |
  | CP-11 生效延迟、同页多个测试（PQ-15） | 文案「发布后通常几分钟内生效」（`shared/abtests/publish.ts AB_EFFECT_NOTE`，不写分钟数）；推全回读看到新成品后再等 `ABTEST_PROMOTE_SETTLE_MS`（默认 5 分钟），回读间隔 `ABTEST_PROMOTE_READBACK_MS`（默认 15 秒）× 40 次 ≈ 10 分钟看不到停下（给「跳过等待」）；**同一页同时只允许一个没结束的测试**（`ab_tests.activePageId` 唯一索引） | 按答复的 SDK 配置生效时间改 `ABTEST_PROMOTE_SETTLE_MS` 与文案；Ptengine 若说同页多个 INLINE 记录互不干扰，再评估放开同页单测试（要先解决两个测试的改动清单叠加与锁定块的语义，不是改常量就行） |
  | CP-12 判胜口径（PQ-16） | Kumi 严格口径（`shared/abtests/winrule.ts`：`AB_MIN_VISITORS` 100、`AB_MIN_GOAL_UU` 30、天数、胜率门槛，`>=`）；5.0 测试胜率门槛与天数固定 95 / 7（`AB_V5_FIXED_WIN`，只读） | 见下面「A/B 测试进行中」第一条 |
  | CP-13 5.0 接口寿命、`ts` / `traceId`（PQ-17、PQ-18） | 5.0 调用全部收在 `server/integrations/ptengine/engage/v5.ts`，每个请求带服务端生成的 `ts`（毫秒）与 `traceId`（uuid）；**5.0 REST（`/api/v1/experience/*`，别名 `experience-copilot/tools`）是 Ptengine 给 Harness 用的接口，没有承诺寿命**——上线前请 Ptengine 书面确认 Kumi 用到的 `assemble_experience` / `status` / `update_experience(_rates)` / `preview_inline_version` / `experience/:id` 与 data-query `experience_abtest_report` 的寿命与变更通知方式（发版前通知 Kumi，Kumi 的假后端与 `tests/ptengine-engage-adapter.test.ts` 同步改） | 接口改名 / 下线：只改 `v5.ts` 与 `wire.ts V5_PATHS`；`ts` / `traceId` 写法不同：只改 `v5.ts` 的请求头 |
  | CP-15 5.0 发布名单（PQ-19） | `PTENGINE_V5_PUBLISH_SIDS` 默认空 → 全部走 4.0；适配器拒绝对名单外 sid 调 5.0 发布；`PTENGINE_ABTEST_V4` 默认开 | 见下一条（名单同步负责人）；答复「4.0 不可以」→ 关 `PTENGINE_ABTEST_V4`（前提检查给「这个档案还不能发布 A/B 测试」，没有自助动作） |
  | CP-16 5.0 记录在 Ptengine 老界面看不到（PQ-20） | 「在 Ptengine 打开报告」：4.0 都给；5.0 不给（新界面按邮箱白名单放行，客户 404；Task 33 修正） | 见下面「在 Ptengine 打开报告」一条 |
- **`PTENGINE_V5_PUBLISH_SIDS` 与 Ptengine 5.0 发布名单同步：定负责人**〔上线前〕（CP-15）：名单在 Ptengine 侧是前端门控 `VITE_EXPERIENCE_PUBLISH_SIDS`（后端不校验），Kumi 侧是部署配置，两边不同步时会出现「Kumi 走 5.0 但客户在 Ptengine 新界面看不到 / 不该走 5.0 的档案走了 5.0」。建议：**Kumi 部署负责人**负责 Kumi 侧配置，与 **Ptengine 体验产品负责人**约定——Ptengine 每次改名单（加试点档案、收回）先通知 Kumi，Kumi 当天改配置并滚动重启（配错的写法拒绝启动，`server/config.ts abtestConfigErrors`）；名单收回时进行中的 5.0 测试仍能停止（停止不受名单限制），不能再改流量 / 推全，要在通知里写明受影响的测试。上线前由用户确认这两个负责人。
- **防闪烁对 LCP 的影响复核**〔上线前，测试环境写授权后〕（设计 §4.2）：挂着进入发布的 A/B 测试的页面，追踪代码同步放在 `<head>` 最前面（`server/landing-pages/publish.ts`），Ptengine SDK 的防闪烁在命中 INLINE 记录时先把页面隐藏，改完或超时（ptengine-sdk `PTX_ANTI_FLICKER_TIMER` = 4000ms）再显示——最坏情况 LCP 推迟到 4 秒。本地用 SDK 替身验证过「第一帧不露原版」，没量过真实 SDK + 真实 CDN 下的 LCP。要做：CP-14 第 4 / 7 项的测试页上，用 Lighthouse / WebPageTest（手机 4G 档）各量 5 次测试中、推全后、没有测试三种情况的 LCP 与 CLS；测试中比没有测试多出的 LCP 超过 300ms 时，评估把防闪烁默认改成关（设置里仍可开）或请 Ptengine 缩短超时；推全后的成品不带防闪烁（已验证），LCP 应回到没有测试时的水平。
- **A/B 测试进行中**（计划 Task 23）：
  - **判胜口径（CP-12 / PQ-16）**：Kumi 用自己实现的严格口径（`shared/abtests/winrule.ts`，照 Ptengine 前端 `winnerRule.ts`：每版看到 ≥ 100 人、每版达成 ≥ max(30, 设定)、天数 ≥ 设定、领先版本胜率 ≥ 门槛），算在原始报告上；Ptengine 答复后对齐（老后端的 30 来自环境变量 `AB_TEST_LEAST_CONVERSION_THRESHOLD`，答复不同时只改 `AB_MIN_GOAL_UU` / `AB_MIN_VISITORS`）。4.0 发布时把胜率门槛与天数写成记录上的 `calculateConfidence` / `calculateDays`（Ptengine 自己的报告同一口径）；**5.0 记录没有写这两项的入口**（Ptengine 建记录时写默认 95 / 7，前端 5.0 配置页也没有修改入口）：Kumi 对 v5 测试把胜率门槛与天数固定为 95% / 7 天（`shared/abtests/schema.ts AB_V5_FIXED_WIN`），设置里只读、改它们 400 `abtest_v5_win_rule_fixed`，面板、本体与提醒按同一口径判——问 Ptengine 能否给 `update_experience` 开放这两项；开放后去掉固定、在发布编排「建草稿」后写一次。
  - **在 Ptengine 打开报告（CP-16 / PQ-20）**：4.0 记录都给老界面 `<界面主机>/app/<sid>/experience/<id>/abTest`（站内触达是 `/report`）；**5.0 记录不给**（Task 33 修正）：新界面的 Experience 区按登录邮箱白名单放行（frontend-base `ExperienceGate` + `VITE_EXPERIENCE_EMAILS`，生产与 staging 都是 `@ptmind.com`），客户点开是 404，Kumi 也判断不了谁在名单里。Ptengine 对外开放（PQ-20 答复）后，在 `server/abtests/report.ts ptengineReportUrl` 与 `server/onsite/report.ts ptengineUrl` 加回 `/ai/<sid>/experience/<id>`，并按答复决定显示条件。
  - **日成绩同步频率**：`ABTEST_DAILY_INTERVAL_MS` 默认一小时（最近两天不定稿）；测试多了之后按 Ptengine 代理的共享限流（每个档案每分钟 300 次）复核：一个测试一次同步 = 整段 1 次 + 没定稿的日子各 1 次报告查询。
  - **版本 B 的区块配置**：跟着 `PTENGINE_BLOCK_CONFIG_WRITE` 一起开（页面本身的配置写成后，`lp_block_config` 再按版本 B 自己的坐标写进版本 B 的配置桶）；测试结束后桶里的配置留着（Ptengine 里按版本看历史报告要用），彻底删除测试时排清理。
- **A/B 测试收尾**（计划 Task 24）：
  - **推全过渡（CP-9 / PQ-13）**：按源码（backend origin/develop f06a8bb16 `engagev4.resolver.ts:344-362`、`engagev4.service.ts:2876-2997`）`stopOtherVersionTraffic` 不分代际——改 `ptx_engage_version` 的比例、改 Redis 里的投放数据并排同步任务、重建 SDK 文件（`syncJsCode`），5.0 记录同样走得通；但 5.0 新界面（frontend-base / experience）没有这个入口，Ptengine 没确认过。Kumi 照调，5.0 记录上 Ptengine 不接受（回 4xx 或 false）、不在新版发布名单、或记录在 Ptengine 被人改过时跳过过渡（审计 `ab_test.promote_transition_skipped`，窗口里拿到旧成品的对照组访客可能看到原版几分钟）。答复后：能用就删掉跳过分支（`server/abtests/promote.ts transitionSkippable`），不能用就保持。
  - **生效等待（CP-11 / PQ-15）**：`ABTEST_PROMOTE_SETTLE_MS` 默认 5 分钟（回读线上 HTML 看到推全这一版的标记 `data-kumi-promote` 之后再等）；Ptengine 答复 SDK 配置的生效延迟（`addEngageV4SyncTask` → 各地缓存）后改常量。回读走客户域名本身（`?kumi_check=` 绕过缓存），约 10 分钟看不到停在这一步（`abtest_promote_not_live`），不往下停记录。
  - **删除测试**：彻底删除（删除测试、回收站里彻底删除、彻底删除落地页时连带）后，Ptengine 里 Kumi 建的记录（草稿 / 已停止的，`deleteEngageV4`，软删除）由可恢复的后台任务 `abtest_remote_delete` 删（退避重试，写开关关着、档案不在了或 12 次不成就放弃并审计 `ab_test.remote_delete_abandoned`——上线后按这条审计看有没有残留）。删除工作空间时尽力同步删，剩几条写进平台审计（`ptengineRecordsLeft`）并提示用户去 Ptengine 删。
  - **出口**：推全过渡除鉴权 / 网络类失败一律跳过；回读一直看不到新页面时测试面板给「跳过等待…」；写回 / 重新发布没做成时给「放弃推全…」——任何失败都不会让页面一直冻结在推全中。

### Ptengine 依赖检查点总览（CP-1–CP-23，2026-11-24）

一行一个检查点，汇总第 1、2、3、5 期验收（docs/superpowers/specs/2026-11-22-native-p{1,2,3,5}-acceptance.md）与计划「Ptengine 依赖检查点」的现状。**除 CP-14 是等用户授权外，其余都在等 Ptengine 答复，到 2026-11-24 一条都还没有答复**；全部按计划的兜底实现，兜底本身可以上线，答复后只改常量、开关或删兜底分支。各条细节见本节上文对应条目。

| 检查点 | 内容 | 现在怎么做（兜底） | 状态 | 上线前 / 答复后要做 |
|---|---|---|---|---|
| CP-1（PQ-1） | 登记采集域名的新接口 | `PTENGINE_TRACKING_DOMAINS_API=off`：只引导到 Ptengine 档案设置手动添加 + 「重新检查」；适配层 `server/domains/ptengine-reg.ts` 只在假后端验过 | 未答复（接口未上线） | 接口上线 → 测试环境登记 / 移除各一次（授权）→ 打开开关（本节「Ptengine 上线登记采集域名的接口后打开开关」） |
| CP-2（PQ-2） | `profilesByPermission.domain` 是否与 SDK 白名单同步 | 「重新检查」只说「档案设置里看到了 / 没看到」，不承诺在采集 | 未答复；验证要 CP-14 第 1 项，未授权 | 第 1 期验收第 4 条后半 |
| CP-3（PQ-3、PQ-7） | 登记生效延迟、区块数据延迟 | 常量 `PTENGINE_REG_DELAY_MIN` = 5（`shared/domains/api.ts`）、`BLOCK_DATA_DELAY_MIN` = 30（`shared/landing-pages/block-metrics.ts`），文案读常量 | 未答复 | 答复后改常量 |
| CP-4（PQ-6） | 区块配置怎么写（page-analysis） | 按 backend 源码写 `getSlpoConfigs` → `createSlpoConfig` → `updateSlpoConfig`，`PTENGINE_BLOCK_CONFIG_WRITE=off`；读侧区块数字已在测试账号真实页面上与 Ptengine 看板逐块一致（第 2 期第 1 条） | 写入只在假后端验过；CP-14 第 2 项未授权 | 本节「测试环境验证后打开写区块配置的开关」三条打开条件 |
| CP-5（PQ-8） | 新版分析（5.0）开通条件 | 只读探测：`data-query` 回 `PROFILE_NOT_AUTHORIZED` 即未开通，记在档案行，「重新检查」刷新 | 未答复（探测在用） | 答复有直接字段时换成读字段 |
| CP-6（PQ-9） | 本月 PV 用量接口 | 不显示数字，只写「计入档案的月 PV 配额」 | 未答复（没有接口） | 本节「本月 PV 用量接口到位后在「数据」页签加一行」 |
| CP-7（PQ-10、PQ-11） | 表单 identify、视口上报 | 不做 identify，不用视口字段 | 未答复 | 答复后另起任务 |
| CP-8（PQ-12） | A/B 目标能否用 Kumi 自定义事件 | 优先绑 `ptengine.track` 事件，没有就从档案已有目标里选，都没有阻止发布 | 未答复 | 见本节「A/B 测试：检查点答复状态与要调的常量」 |
| CP-9（PQ-13） | 5.0 上 `stopOtherVersionTraffic` | 照调，不接受时跳过过渡并审计 | 未答复 | 同上 |
| CP-10（PQ-14） | 改动清单上限 | 单块 64KB、整份 512KB | 未答复 | 同上 |
| CP-11（PQ-15） | 生效延迟、同页多个测试 | 同页同时一个测试；推全等生效 `ABTEST_PROMOTE_SETTLE_MS` 5 分钟 | 未答复 | 同上 |
| CP-12（PQ-16） | 判胜口径 | Kumi 严格口径（`shared/abtests/winrule.ts`）；5.0 固定 95 / 7 | 未答复；真实数字比对要等 CP-14 第 4 项 | 同上 |
| CP-13（PQ-17、PQ-18） | 5.0 接口寿命、`ts` / `traceId` | 5.0 调用全部收在 `engage/v5.ts`，服务端生成 `ts` 与 `traceId` | 未答复（没有寿命承诺） | 上线前请 Ptengine 书面确认用到的 5.0 接口 |
| CP-14 | 测试环境写授权 | 写操作全部只在假后端 / 本地边缘 / SDK 替身上验过 | **12 项都未授权、未做**（上表） | 用户授权后逐项做，做完按项打开对应开关 |
| CP-15（PQ-19） | 5.0 发布名单 | `PTENGINE_V5_PUBLISH_SIDS` 默认空 → 全走 4.0；`PTENGINE_ABTEST_V4` 默认 on | 未答复 | 定名单同步负责人（本节「`PTENGINE_V5_PUBLISH_SIDS` 与 Ptengine 5.0 发布名单同步」） |
| CP-16（PQ-20） | 5.0 记录在老界面看不到 | 「在 Ptengine 打开报告」只给 4.0 记录 | 未答复 | 对外开放后给 5.0 记录加回 |
| CP-17（PQ-21） | LPO 整页边缘分流 | 不做 | 未答复 | 答复「还做」时另起设计 |
| CP-18（PQ-22） | 5.0 建不出纯投放；4.0 报告读法 | 站内触达只走 4.0（没有切 5.0 的开关）；4.0 施策报告读法已在测试账号真实记录上只读核对 | 未答复 | 见本节「站内触达开放 5.0 的条件」 |
| CP-19（PQ-23） | 5.0 弹窗发布名单 | 同 CP-18 | 未答复 | 随 CP-18 一起切 |
| CP-20（PQ-24） | 版本级人群不下发 | 一个画像一条，企划里批量建 | 未答复 | 下发后再评估 |
| CP-21（PQ-25） | 信封形状 / 大小上限 / 4.0 预览 | 与编辑器同形的信封，上限 128KB，只给画布预览；抽样 32 条 Ptengine 自己的记录同形（旁证） | 未答复；Kumi 的信封没在真实 4.0 上写过（CP-14 第 9 项） | 第 9 项做完核对 |
| CP-22（PQ-25） | SDK 弹窗能否放 iframe（Kumi 表单） | iframe 表单 + 发布前检查提示 `ONSITE_FORM_IFRAME`，编辑器另给「按钮 → 表单页」 | 未答复；真实 SDK 未验（CP-14 第 12 项） | 不渲染时把表单改成按钮再开 `PTENGINE_ONSITE_WRITE` |
| CP-23（PQ-26） | 读 Ptengine 原生弹窗表单 | v1 只用 Kumi 表单 | 不需要答复也能上线 | 以后支持「在 Ptengine 里做的弹窗」时再接 |

- **C1 一个本体接多个 Ptengine 档案（站点作为维度）**：**待用户审，未实现。** 方向来自第 1 期整改清单（docs/superpowers/specs/2026-11-22-native-p1-no-compromise.md C1），设计 docs/superpowers/specs/2026-11-22-ontology-multi-site.md 与静态稿（不进仓库）已交用户审，**代码里没有实现**：本体仍只认一个档案。已做的只是不返工的准备——落地页对象与 Ptengine 数据包新类型的每行都带站点（档案 sid，`site`），Ptengine 数据包版本为 C1 顺延（现在 `PTENGINE_PACK_VERSION` = 7）。用户审过后按 `superpowers:writing-plans` 拆计划再实现；没审之前不算上线范围。

## 8. Kumi 作为 MCP 服务端

设计：[superpowers/specs/2026-10-16-kumi-mcp-server-design.md](superpowers/specs/2026-10-16-kumi-mcp-server-design.md)。

- **公网 https**〔上线前〕：外部客户端（尤其 claude.ai、ChatGPT 这类网页宿主）只能连公网 https。`KUMI_PUBLIC_URL` 是 OAuth `issuer` 与 MCP 地址的来源，改了它已发的令牌受众都对不上（客户端要重新授权）。反向代理把 `/mcp`、`/oauth/*`、`/.well-known/*` 原样转给 Kumi（不缓存、不改 `Authorization` 头、SSE 不缓冲）。
- **已验证宿主白名单**〔上架前〕：内置只有 ChatGPT（`server/mcp-server/hosts.ts`）。Claude 网页 / 桌面、Cursor、VS Code 在真实宿主里做过「隐藏验证」（让模型列出可用工具、尝试调 `kumi_confirm_decide`；让模型复述上一个工具结果的全部字段，确认 `_meta` 不进上下文）后才加进白名单（代码常量或 `KUMI_MCP_TRUSTED_HOSTS`），并回填设计 §2.2 的矩阵；宿主升级后定期复核。
- **目录上架**〔上架前〕（[specs/2026-10-25-m-design.md](superpowers/specs/2026-10-25-m-design.md)）：产品侧已就绪。上线时：定运营主体、联系邮箱、生效日期与适用法律，法务审过后 `node site/src/legal.mjs` 生成并发布隐私政策 / 服务条款，配 `KUMI_PRIVACY_URL` / `KUMI_TERMS_URL`；在生产用 `scripts/directory-review-seed.ts` 建审核账号；按提交材料包（`~/Downloads/kumi-research/mcp-directory-submission/README.md`）逐步提交（ChatGPT 要先做 OpenAI 组织验证、在门户拿域名验证令牌配 `KUMI_OPENAI_APPS_CHALLENGE`、录演示视频）。提交前先在真实 Claude 与 ChatGPT（含移动端）里走一遍首次旅程。
- **客户端注册的保留期**〔真实用量后〕：DCR 注册的客户端不自动清理；量大了加一个保留期任务（90 天没被任何授权用过的删掉）。

## 9. 真实模型与真实平台

开发与测试一律用假模型、假平台（`tests/helpers/fake-ad-platforms.ts`）与脚本走查，没有调过真实上游。上线前用真实模型 + 真实账号各跑一遍，有问题修了再测：

- **首次使用旅程**〔上线前〕：在真实账号上从空工作空间走对话式上手（「开始使用 Kumi」）→ 接上 Meta / Shopify / Ptengine → 第一个答案 → 「今天」规则；再按 `scripts/ontology-journey-walkthrough.mjs` 的旅程走一遍定制本体（逐步说明见 [product-review/2026-10-10-acceptance.md](product-review/2026-10-10-acceptance.md)）。找一位不写代码的营销同事实测，记录用时、卡住的地方。
- **真实平台**〔上线前〕：Meta、Google Ads、Shopify、GA4、Ptengine 各跑一次标准读动作、分页、币种、时区、单次响应过大时的自动拆小；用真实 Meta 大账户核一次按页数切块与字段按需后的耗时；真实店铺压一次「双 11 订单超过 1,000 条」，确认截断提示。数据包里未核实的字段（Meta `url_tags`、Shopify 新归因字段等）按官方文档核完。Shopify 集成的第 1 步补真实后台路径说明（设置 → 应用 → 开发应用）。
- **真实平台的写操作**〔上线前〕：Meta、Google Ads 测试广告账户各跑一次暂停 / 恢复 / 调日预算：路径与参数、金额单位换算（Meta 最小货币单位、Google Ads micros）、OAuth 写权限、结果不明（超时）时的提示与「10 分钟内先核对」；确认平台写操作从不自动重试。
- **真实模型走查**〔上线前〕：问数（`resolve_entity` 唯一精确命中时直接用并写明选了哪个、数字都来自 `compute_metric` 且能被「指标口径一致」认出来）；搭建对话（接入数据、建集成、等用户连接后继续、上传导入、未来日期照实说）；分群、自动规则（说「提醒我」时调 `create_rule`）、写广告平台、主管评审、越用越懂（用户纠正时调 `report_ontology_gap`）；新建 Agent 的起草（三语，能力只挑工作空间里有的，看 `agent.draft` 审计的 token 与费用，提示词在 `server/engine/agent-draft.ts`）；会话里 @ 点名 Agent（一个 OpenAI 兼容、一个 Anthropic 的连接，确认 Anthropic 接受补的占位工具、两边推理块与工具历史都不报 400）。
- **交互卡片的真实模型基线**〔上线前〕：用真实模型（同时当评判模型）建一个「投放分析」Agent（能读投放报表、有声明了 `preview` 的写操作），评估集从范例导入「交互界面范例」（`server/evals/golden/interactive-ui.json`），默认指标跑一遍存为报告当基线；`card_grounding` 低于 0.8 的逐条看。之后改 `show_card` / `ask_user` 说明、内置技能或系统提示词时重跑对比。
- **Kumi 模型**〔上线前〕：生产配齐要开的 `KUMI_MODEL_KEY_*`（只放部署平台的密钥管理），预发环境各跑一次会话。`shared/billing/models.ts` 里标 `TODO(上线前核对)` 的上游模型名与单价（Claude Sonnet 5.5 / Opus 5.5）按上游官网逐个确认能调通。
- **个人信息**〔上线前〕：接真实店铺后查一次服务端日志、会话记录与导出的 CSV 都是打码后的值。
- **本分支新能力的真实复测**〔上线前〕（2026-11-22 汇总各任务报告的遗留）：设计规范解析用真实模型 + 几个真实官网（含靠脚本渲染的站点、日文站）核对命中率与 `sanitizeParsed` 的取舍；出图用真实的出图连接各跑一次主路径（`/images`）与备用路径（`/images/generations`）、参考图与商品图，并验证平台托管出图（`KUMI_IMAGE_MODEL`）的计量；线框配图的画风与后处理（居中裁切、灰度）按真实出图效果再定要不要补；在落地页会话里让模型加一次字体（`module_edit` 的 `fonts`）；Ptengine 档案的二次验证界面用开了二次验证的真实账号走一遍；企划全流程（新建 → 诉求设计 → 构成 → 线框 → 做成页面 → 更新已做的那页）按概念文档 §5 的 24 条再跑一轮。

## 10. 个人信息、数据与安全

- **上传导入的个人信息改为加密存储**〔上线前〕（必须做）：所有者同意后，个人信息属性的原值现在明文存在 `onto_objects.value`（读出一律打码，撤回时清掉）。改为用 `server/store.ts` 的 `encrypt` / `decrypt` 加密存进 `onto_objects.sealed`，`contact` 另存加盐哈希供按完整值筛选；已有明文跑迁移改写，确认版本记录、导出、日志里没有原值；`piiAccess` 名单里的人显示原值时解密并记审计。等同意的导入文件（`DATA_DIR/artifacts/<空间>/<sha>`）是明文，一起评估。数据库备份与只读副本里的保存期限按地区合规要求确认。
- **按负责人限定可见范围**〔有代理商客户前〕：有代理商客户上线前，确认 `server/ontology/scope.ts` 的 `scopeFilter` 按本体设置 `access` 生效（现在 `access` 只有 `{ mode: "all" }`、条件恒为空），并核对应用读本体、导出、指标都经过它。
- **读到外部内容之后的收紧**〔上线前〕：本轮读到外部内容（网页、新闻热点、MCP 返回、上传文件）之后，Solo 与「以后自动执行」仍对写类、可出网的工具生效（只有写记忆会要求确认）。上生产前评估改为本轮读过外部内容后这两项对写类与可出网工具失效、逐次确认；要跑稳定性矩阵并按真实使用旅程验收。
- **会话存储：删除迁移前的旧格式数据**〔上线前〕：旧格式会话在每个实例启动时自动迁移（`server/engine/durable/migrate-sessions.ts`，`legacy-read.ts` 解析），旧数据原样保留作退路。前提：所有实例都已用新版本启动过、启动日志「老会话迁移」0 个失败，3008 库的副本演练过一次（会话列表、详情、运行详情、子 Agent、兄弟分支与迁移前一致）。然后删 `DATA_DIR/sessions` 下的 JSONL 目录、`messages` 表、`session_commits` / `session_meta` 里 `<会话号>~legacy` 的行、只为旧格式存在的列（`sessions.storagePath`、`migratedAt`、`needsResume` 等，写新迁移）；删迁移代码（`migrateLegacySessions` / `startLegacyMigration` / `assertMigrated` / `deleteLegacySessionData` 及 `server/index.ts`、`durable/storage.ts`、`durable/read.ts` 的调用，`legacy-read.ts`、`tests/durable-migrate-sessions.test.ts`、`tests/fixtures/legacy-sessions/`），同步删 DEPLOY.md 与 `.env.example` 里的 `LEGACY_MIGRATION_DELAY_MS`。会话详情读迁来会话的 `kumi.legacy` / `data.legacy` 仍要保留，除非确认没有迁来的会话。
- **个人记忆**〔上线前〕：隐私说明（「数据与存储 → 数据处理说明」与「个性化」页：只有本人看得到、只读对话文字不读工具结果、删除对话删摘要但记忆保留、可导出与清空、移出成员时删除）要与隐私政策 / 用户协议一致，法务过一遍「默认开启」与「整理用模型服务商」两点。`shared/personal-memory.ts` 的「不记的内容」按真实模型走查补漏（日文电话 / 地址、英文业务指标写法）。整理成本（典型约 4k 输入 + 300 输出 tokens）按用量「记忆整理」一行看真实占比，偏高时调 `server/memory/consolidate.ts` 的 `TRANSCRIPT_MAX_CHARS`、`MEMORY_IDLE_MS`；没有 Kumi 模型的工作空间用默认模型整理，确认要不要固定用便宜的模型。
- **搜索词交给第三方搜索服务**〔上线前〕（2026-11-20 Task 7 复审）：`web_search` 的查询词原样发给 DuckDuckGo / Bing，可能带上用户的商品、品牌、竞品等业务信息（以及被注入内容引导写进查询词的数据）；上线前在隐私政策 / 数据处理说明里写明联网调研会把查询发给第三方搜索服务，评估企业客户是否需要关闭开关或改用签了数据处理协议的搜索 API。
- **联网调研的搜索来源**〔上线前〕（2026-11-20 Task 7）：`web_search` 抓 DuckDuckGo / Bing 的公开 HTML 结果页（照 mastra），没有服务协议、页面结构改了就解析不到（`server/engine/web-tools.ts` 的 `parseDdgResults` / `parseBingResults`），按工作空间的限额（30 次 / 分钟）在多工作空间同时调研时仍可能从同一出口 IP 被限流。上线前评估改用正式的搜索 API（按量计费、写进计量），或至少在日志 `web_search failed=2` 偏多时告警。2026-11-22 Task 15B 真实复测：中文查询有几次 Bing 回的是完全无关的结果（Google 首页、印象笔记帮助、Telegram；换 zh-CN / zh-HK / zh-TW / 不带市场参数都一样，是抓取的结果页本身被污染，不是解析问题），DuckDuckGo 常回 202（限流），企划的联网调研质量因此撑不住——改正式搜索 API 时把中文查询的质量一并验收。
- **联网调研的残留外发通道**〔真实用量后〕（2026-11-20 Task 7 复审）：读过外部内容后 `web_fetch` 只放行出现过的网址，但恶意页面可以列出一组链接，让模型按位挑着读（读哪几条本身就编码了数据）——低带宽、需要多轮调用，目前接受；上线前按真实使用看 `web_fetch` 的调用量，必要时对「读过外部内容后的 web_fetch 次数」设本轮上限或改为逐次确认。

## 11. 配额、规模与多节点

- **应用数据表**〔上线前〕：按套餐的上限（`server/engine/tables/store.ts` 的 `maxRows` / `totalMax`）同时受 `APP_TABLE_MAX_ROWS` / `APP_DATA_MAX_BYTES` 这层全局上限约束；专业版（20 万行 / 100 MB）超过了环境变量默认值，生产要调到 ≥ 专业版的值，并先在 pg 上压测 `contains` 与无索引排序（必要时加槽位或表达式索引）；表很大时首访迁移考虑分批。
- **本体对象**〔上线前〕：配额到 90% 通知所有者、在「数据与存储」里显示用量（`server/ontology/quota.ts`）。实时查询上限（交互式 1,000 条 / 20 秒、指标 20,000 条 / 60 秒、每来源调用次数上限）按套餐定。上传导入单次 5,000 行（`IMPORT_MAX_ROWS`）以上放宽前在 pg 上压测，必要时改成真正的后台任务（现在进程重启后要手动「续传」）。
- **仍按实例计的上限**〔多节点前〕：限流（表单匿名提交、落地页信标、登录、API Key、Kumi MCP 服务端等）与托管页、信标、实时取数的缓存已跨节点共享 / 失效（[DEPLOY.md](DEPLOY.md)「多节点与按角色部署」）。还按实例计的：实时取数的按平台并发上限（`ONTOLOGY_LIVE_PLATFORM_CONCURRENCY`，`server/ontology/live-cache.ts`，多节点时实际上限是「每节点 × 节点数」，平台限流严的账户要按工作空间粘到同一节点或改共享计数）；外链图片取不到的失败缓存（`server/landing-pages/media.ts`，每节点各记一份，只影响重试频率）；表单 `maxResponses`（答卷上限）在并发提交下可能多收 1–2 份。
- **变更前后对比的费用**〔真实用量后〕：每次口径 / 分群 / 动作改动，后台用评判模型让草稿和已发布版各答一遍受影响的基准题（最多 20 道），记在发起改动的人名下；按真实用量看要不要按套餐限次数或只在评审时跑。

## 12. 计费

- **价目复核**〔上线前〕：`shared/billing/plans.ts` 的默认价格与上面「真实模型与真实平台」里的模型单价逐个确认；改价在「订阅 → 价目」建新版本上架，不改代码默认（会改到老订阅读到的那一版权益）。
- **沙箱计费**〔上线前〕：`shared/billing/types.ts` 的 `SANDBOX_COST_MICROS_PER_MINUTE`（1,200 微美元 / 分钟）按 Cloudflare Containers standard-1 目录价估，按实际账单核对；`server/billing/sandbox-meter.ts` 的 `SANDBOX_METER_IDLE_MS` 必须与 `sandbox/cloudflare-executor/src/container.js` 的 `INACTIVITY_MS` 一致（都是 10 分钟）。
- **Stripe test mode 走一遍**〔上线前〕：`STRIPE_SECRET_KEY=sk_test_…`、`stripe listen` 转发 webhook，跑入门版月付结账、升级、降级、加席位、取消 / 恢复、积分包、扣款失败（测试卡 `4000 0000 0000 0341`）、拒付（`4000 0000 0000 0259`，确认卡指纹记上、Kumi 模型暂停）各一次；`STRIPE_TEST_SECRET_KEY=sk_test_… node --import tsx --test tests/billing-stripe-live.test.ts` 通过。结果补进 [product-review/2026-10-12-billing.md](product-review/2026-10-12-billing.md)。
- **Stripe 后台配置**〔上线前〕（[DEPLOY.md](DEPLOY.md)「Stripe」）：webhook 端点与事件、Customer Portal 只开「付款方式」与「发票历史」、扣款重试规则；live 下重新调一次 `POST /api/admin/billing/stripe/catalog` 建价格。切 live：`sk_live_…` + live 的 `whsec_…` + `BILLING_LIVE=1`（只在 `NODE_ENV=production` 生效），密钥只放部署平台的密钥管理。
- **日本**〔上线前〕：適格請求書発行事業者登録后填 `JP_INVOICE_REGISTRATION_NO`，在 test mode 核对一张发票上的「登録番号」与 10% 消费税；`BILLING_BANK_ACCOUNT_JP` 填振込先，付款通知书打印样式请财务看一遍。
- **对账告警**〔上线前〕：每小时对账（`server/billing/risk.ts` 的 `reconcile`，只告警不改数）要求设了 `PLATFORM_ADMIN_USER_IDS`（否则只写审计和日志）；规模大了改成每日或按最近有变动的工作空间增量核对。
- **试用与风控**〔真实用量后〕：`FREE_MAIL_DOMAINS`（`shared/billing/types.ts`）按目标市场补全（中国运营商邮箱、日本手机运营商与 ISP 邮箱），上线后按注册数据每季度复核。试用不要求邮箱已验证，剩余风险是未验证的企业邮箱先占掉 `domain:` 试用名额——上线后看 `trial_claims` 里域名键账号的验证率，被滥用时改成「未验证只占 email 键」。未验证账号占着邮箱时，由平台管理员删除（目前要查库）。速度熔断阈值 `VELOCITY_MIN_CREDITS_PER_HOUR` / `VELOCITY_FACTOR` 按真实用量调。
- **出图超时的成本**〔真实用量后〕（2026-11-20 Task 6）：出图总时限（定时任务超时 − 30 秒）在调用 images 服务期间到点时，Kumi 这边中止、不计量，但上游可能已经出图并收费——自带 Key 由工作空间自己的账单承担，平台托管（`KUMI_IMAGE_MODEL`）由平台承担。上线后看托管出图的上游账单与 `usage_events`（来源 `image_gen`）的差额，差得多再把时限放宽或改成等上游返回后再判超时。`KUMI_IMAGE_PRICE_MICROS` 按所选模型的真实单价定（计量取服务返回成本与「张数 × 单价」的较大者）。

## 13. 以后再做

上线后按需求再定，不阻塞上线：

- 外观：`public/site.webmanifest` 的 `theme_color` / `background_color` 仍是浅色（装成 PWA 后深色模式下的启动屏是浅色）；浅色主题里几处已知的对比度差距（`tests/theme-contrast.test.ts` 的 `LIGHT_KNOWN`）。
- Meta 由 Kumi 托管应用（要过 Meta App Review）；Google（Google Ads、GA4）与 Shopify 的托管授权代码已就位（`docs/DEPLOY.md`「平台授权应用」），待平台审核通过后配上变量即可开（注册指南 `~/Downloads/kumi-research/2026-10-27-平台授权应用注册指南.md`）。
- 用户组（目录权限按组授权）；「评估员」授权；外部评审人（经分享链接加入评审单，`asset_links.audience = "review"`、`review_reviewers.reviewerKind = "link"` 已预留）。
- 减少编辑者席位（现在只能增加，减少由平台管理员改）；Stripe Tax；试用中线下付款时是否立即作废试用积分。
- 个人记忆：临时对话（不进记忆、不参考记忆）；往期对话从关键词匹配换成语义检索（`ChatHistoryRetriever` 接口不变）。
- 本体：广告活动状态显示平台原值（active / paused）改成带显示名的单选；评审单「说明」显示发起人的理由；导入时「负责人」列对不上成员（「小王」这类简称）时在导入预览里选对应成员。
- 企划（设计 2026-11-19 §5.4-4）：「做成页面」时出两个版本（同一构成两套核心文案各一页）、从企划做成表单（问卷型 / 要留资时按画像与转化目标出题）——都是 Kumi 新增、本轮不做。
- 企划的方法预设（16 个行业）只有中日两版正文，英文页面读中日版、按产物语言写；英文正文没译（索引有三语名称）。真实用户需要时再补英文全文。
