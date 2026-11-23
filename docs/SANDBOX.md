# 执行服务（沙箱）

Agent 跑命令、读写文件、运行技能里的脚本、做应用和项目预览，都在执行服务提供的隔离沙箱里进行。Kumi 主进程只发 HTTP 请求给执行服务，模型给出的命令从不在 Kumi 的服务器上执行。

执行服务只有一种：**平台托管**。平台运营方部署一次仓库附带的桥接 Worker（[`sandbox/cloudflare-executor`](../sandbox/cloudflare-executor/README.md)，基于 Cloudflare Sandbox SDK 与 Containers），在 Kumi 服务端用环境变量配置；所有工作空间都用它，工作空间没有任何执行服务设置。代码在 `server/engine/sandbox.ts`（打开沙箱、同步技能、包装工具）与 `server/engine/sandbox-env.ts`（`/env/*` 接口的客户端，实现 pi 的 `ExecutionEnv`）。

## 部署与配置（平台运营方）

1. 按 [`sandbox/cloudflare-executor/README.md`](../sandbox/cloudflare-executor/README.md) 部署桥接 Worker（需要 Workers 付费计划并开通 Containers），设好它的 `EXECUTOR_TOKEN`。
2. 在 Kumi 服务端配置：

   | 变量 | 说明 |
   |---|---|
   | `CF_SANDBOX_URL` | 桥接 Worker 的地址（例如 `https://kumi-sandbox.<子域>.workers.dev`）。生产环境必须是 https，且不能是本机 / 内网地址 |
   | `CF_SANDBOX_TOKEN` | 与桥接 Worker 的 `EXECUTOR_TOKEN` 相同，Kumi 以 `Authorization: Bearer` 发送 |
   | `CF_SANDBOX_PREVIEW_DOMAIN` | 可选：桥接 Worker 配了 `PREVIEW_HOSTNAME`（子域名形式的预览）时填同一个域名，预览窗口才会放行嵌入 |

   前两项缺一个就视为平台**没有开通**执行服务（`server/engine/cloudflare-platform.ts`）。改了以后重启 Kumi 生效。
3. 可调项（默认值见 [DEPLOY.md](DEPLOY.md)）：`SANDBOX_EXEC_DEFAULT_TIMEOUT_MS`（命令没给 timeout 时的上限，默认 10 分钟）、`SANDBOX_EXEC_MAX_TIMEOUT_MS`（模型给的 timeout 夹到的上限，默认 15 分钟）、`SANDBOX_RESPONSE_MAX_BYTES`（单次响应体上限，默认 4 MB）、`SANDBOX_PREP_WAIT_MS`（运行开始时等沙箱就绪的时间，默认 1.5 秒）、`SANDBOX_WATCH_POLL_MS`（监视文件变化的轮询间隔，默认 500ms）。

## 本机开发（没有 Cloudflare 账号）

本机开发与走查用 `sandbox/local-executor`：实现同一套 `/env/*` 接口（Kumi 那边的行为不变），命令在本机执行，但**每条命令都经 Anthropic [sandbox-runtime](https://github.com/anthropics/sandbox-runtime)（`@anthropic-ai/sandbox-runtime`，开发依赖）隔离**。它只是开发机上的替身：**上线必须使用 Cloudflare 账号**（见下文「生产保护」）。

最省事的是一条命令起整套本地云（执行服务 + 应用发布，`scripts/dev-local-cloud.mjs`，见 [APPS.md](APPS.md)「本地开发」）：

```bash
npm run dev:local-cloud               # 起本地云并带着需要的环境变量启动 npm run dev（Ctrl+C 一起停）
npm run dev:local-cloud -- --no-dev   # 只起本地云，打印要写进 .env 的几行
```

只要执行服务时也可以单独起：`EXECUTOR_TOKEN=dev-token node sandbox/local-executor/server.mjs`（从仓库根目录运行，监听 `127.0.0.1:4318`，`PORT` 可改；会话目录在 `DATA_DIR/sandbox-local/`，空闲 `SANDBOX_TIMEOUT_MS`（默认 10 分钟）后回收），再在 `.env` 里填 `CF_SANDBOX_URL=http://127.0.0.1:4318/`、`CF_SANDBOX_TOKEN=dev-token`，并放行本机地址（`ALLOW_PRIVATE_INTEGRATIONS=true`、`PRIVATE_INTEGRATION_HOSTS=127.0.0.1`；Kumi 对执行服务的请求经过 `safeFetch` 的出站检查）。`dev:local-cloud` 会自动带上这些。

**隔离规则**（`sandbox/local-executor/isolation.mjs`，用例 `tests/sandbox-local-isolation.test.ts`）：

| | 规则 |
|---|---|
| 写 | 只能写这个会话的目录 `DATA_DIR/sandbox-local/<workspaceId>/<sessionId>/`（工作目录就是它，不是 `/workspace`；`HOME` 也指向它，`TMPDIR` 是它下面的 `.tmp`）。会话目录里的 `.git/hooks`、`.bashrc` 等由 sandbox-runtime 固定禁止写 |
| 读 | 本机凭据位置读不到：`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.azure`、`~/.kube`、`~/.docker`、`~/.config/gcloud`、`~/.config/gh`、`~/.netrc`、`~/.npmrc`、`~/.pypirc`、`~/.git-credentials`、`~/.claude`、`~/.claude.json`、`~/.codex`、`~/.cloudflared`、wrangler 的登录、`~/Library/Keychains`；仓库与当前目录的 `.env*` 和 `data/`、`DATA_DIR`（数据库、主密钥）、执行器根目录下**别的会话**。其余路径可读（node、python 等工具链要用）。`LOCAL_SANDBOX_DENY_READ`（逗号分隔的绝对路径）追加 |
| 网 | 出网经 sandbox-runtime 的代理，只放行白名单域名：默认 npm / yarn（`registry.npmjs.org`、`*.npmjs.org`、`*.yarnpkg.com`）、PyPI（`pypi.org`、`files.pythonhosted.org`）、GitHub（`github.com`、`*.github.com`、`*.githubusercontent.com`）；`LOCAL_SANDBOX_ALLOWED_DOMAINS`（逗号分隔，支持 `*.example.com`）追加。白名单外的请求在代理处被拒（curl 报 `CONNECT tunnel failed, response 403`）。本机回环（`127.0.0.1` / `localhost` 的任意端口）放开：预览要在本机端口起服务，技能脚本可以访问本机的 Kumi |
| fs 接口 | `/env/fs` 的路径（读写文件、列目录、监视）限制在会话目录下：绝对路径、`..` 越界、**指向外面的符号链接**一律 `permission_denied`（防止在会话里 `ln -s ~/.ssh/id_rsa` 再经 Kumi 读出来） |

平台支持：**macOS** 用系统自带的 `sandbox-exec`，装好依赖即可；**Linux** 需要 `bubblewrap`、`socat`、`ripgrep`（`sudo apt-get install bubblewrap socat ripgrep`），Ubuntu 24.04+ 还要 `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0`；其他平台不支持。

sandbox-runtime 不可用（平台不支持、缺依赖）时执行服务**拒绝启动**并打印安装提示。测试与走查脚本在进程内用 `createLocalExecutor`，缺省同样隔离（第一次执行命令时初始化，不可用时命令返回 `spawn_error` 与安装提示）；只测协议、不跑模型命令的用例可以显式传 `isolation: "none"`。确实要无隔离运行时显式设 `LOCAL_EXECUTOR_UNSAFE=1`：启动时与每次创建执行器都打印醒目的警告，`GET /health` 返回 `isolation: "none"`（隔离时是 `"sandbox-runtime"`）。

和平台托管的沙箱相比：

- 网络比平台沙箱严：平台沙箱能访问外网，本地只放白名单。技能脚本要调外部接口时把域名加进 `LOCAL_SANDBOX_ALLOWED_DOMAINS`。
- 路径是会话目录，不是 `/workspace`、`/home/user/...`。
- Linux 上 bubblewrap 给命令单独的网络命名空间（按 sandbox-runtime 的实现推断，未在 Linux 上实测）：沙箱里起的服务宿主机连不上，`preview_app` 打不开，沙箱里访问本机 Kumi 也只能经代理；要调预览时用 `LOCAL_EXECUTOR_UNSAFE=1` 或平台沙箱。macOS 上两者都可用。
- macOS 上沙箱里的服务可以绑定 `0.0.0.0`（预览要用），本机防火墙没挡时同一局域网能访问到；回环放开意味着沙箱里的命令能访问你本机的其他服务（数据库、其他开发服务）。
- 隔离是进程级的，不是容器：命令以你的用户身份运行，能看到进程列表、能读屏蔽清单以外的普通文件。它挡的是「读凭据、写到会话外、随意出网」，不是对抗性的攻击者。

**生产保护**（`server/config.ts`）：`NODE_ENV=production` 时 `CF_SANDBOX_URL` 必须是 https 且不能是本机 / 回环 / 内网地址，`LOCAL_EXECUTOR_UNSAFE`、`KUMI_LOCAL_CLOUD` 不能设置，否则 Kumi 拒绝启动；本地执行器与 `npm run dev:local-cloud` 在 `NODE_ENV=production` 时也拒绝启动。

## 工作空间看到什么

执行服务的状态在「工作空间设置 → 数据与存储」的「执行服务」小节里，所有角色都能看，只读，没有输入项：

- 平台开通了：显示「由 Kumi 提供 · 已就绪」，并说明 Agent 的哪些操作在这个隔离环境里进行、同一会话共用一个环境、空闲后临时文件会被清掉。
- 平台没开通：显示「未开通」，提示这些能力暂时用不了、请联系平台管理员。沙箱工具、`run_skill_script`、应用构建都不提供；需要它们的入口（输入框 `/` 里的应用构建、创建应用对话框、应用发布页）只写原因，不给去设置的按钮，也不提供「通知所有者」（所有者也改不了）。

界面上不出现执行服务背后的供应商名。bootstrap 的 `settings.sandboxReady` 是开通与否，`settings.platformHosts` 是预览窗口可以嵌入的平台主机（桥接 Worker 主机、预览域名、发布地址的主机），不含任何凭据。

## 沙箱怎么用

- **按会话复用**：沙箱的 key 是 `workspaceId/sessionId`，同一会话的多次运行共用一个沙箱，租户之间、会话之间互不可见。资产库「运行预览」用单独的 key（`workspaceId/preview-<资产 id>`）。
- **寿命**：容器无操作 10 分钟后回收（见「空闲回收与续期」）；容器磁盘是临时的，回收后再用到会重新启动一个空容器，装好的依赖、没保存的产出不保留。要留下的东西用 `save_asset` 存进资产库；改已有应用时用 `open_app_project` 从发布时保存的源码恢复。删除会话时停止计量，容器由执行服务按空闲回收。
- **按需打开**：运行开始时不等沙箱，打开与附件同步在后台进行，最多等 `SANDBOX_PREP_WAIT_MS`（期间事件流发 `run_phase`（`phase: "sandbox"`），会话里显示「正在准备沙箱…」）；没就绪就先开始这一轮，沙箱工具、`preview_app`、`save_asset` 等第一次用到时再等它就绪。打不开时工具仍在，调用返回错误，并向会话发一条 `run_notice`。
- **约定目录**：工作目录是 `/workspace`，每条命令开始时都在这里；绑定的技能包同步到 `/workspace/skills/<name>/`（开了沙箱工具的 Agent 运行开始时同步，模型用 `read` 直接读取）；会话已发送的附件在沙箱打开后同步到 `/home/user/uploads/`（同尺寸已存在的跳过；还在输入框里待发送的不进沙箱）；代码项目放在 `/home/user/projects/<项目名>/`（发布应用与恢复源码只认这个目录）。
- **命令时限**：bash 命令没给 timeout 时默认最长 `SANDBOX_EXEC_DEFAULT_TIMEOUT_MS`，模型给的夹到 `SANDBOX_EXEC_MAX_TIMEOUT_MS`；时限作为 `timeout` 发给执行服务，桥接 Worker 用容器里的 coreutils `timeout` 执行。
- **技能脚本**：`run_skill_script` 在会话的沙箱里跑（有沙箱工具时复用这次运行已打开的那一个）。按 Agent Skills 规范只执行技能 `scripts/` 下的 `.py .js .mjs .ts .sh`（路径相对技能根目录）；脚本不存在或在 `scripts/` 之外时，在确认之前就是工具错误并列出这个技能真有的脚本。技能包写进 `/workspace/.skill-runs/<executionId>/`，工作目录就是技能根目录，按扩展名选 python3 / node / npx tsx / bash；环境变量只有 `SKILL_NAME` 与这个技能声明且已设置的变量（见「技能声明的环境变量」）；`executionId` 与审批记录的 actionId 相同。只读指令型、参考资料型技能不需要执行服务。
- **产出**：`save_asset` 把沙箱里的文件或目录存进资产库（目录打成 zip，跳过 node_modules / .git / __pycache__ / .venv 等；`.html` 存成可预览的页面；其余按 MIME 存为文件资产，单个上限 `ASSET_FILE_MAX_BYTES`，默认 100 MB）。

## 项目预览

会话里 Agent 用 bash 在后台启动服务（绑定 `0.0.0.0`）后调用 `preview_app`，Kumi 通过执行服务的 `/env/expose` 拿到预览地址：配了 `PREVIEW_HOSTNAME` 时是 `https://<端口>-<沙箱>.<预览域名>/`，否则是 `https://<桥接 Worker 主机>/previews/<沙箱>/<端口>/`。资产库的项目 zip「运行预览」单开一个预览沙箱，解压后按入口启动：dist / build / out 下有 index.html 直接静态服务；有 package.json 时先 `npm install`，再 `npm run build`（之后静态服务产物）或 `npm start` / `npm run dev`（带 `--host 0.0.0.0`）；根目录有 index.html 时静态服务。

预览窗口只嵌入 `settings.platformHosts` 里的主机；HTML 资产在自带 `frame-src 'none'` 的外壳里渲染，自我导航被挡住。预览请求不带 Kumi 的令牌（要嵌在页面里），沙箱 id 由工作空间与会话的随机 id 派生，不可枚举。桥接 Worker 给预览的 HTML 响应加 `Content-Security-Policy: connect-src 'self'`（`withPreviewPolicy`）：页面脚本只能连回预览自己的源；沙箱里的服务端进程仍能访问外网，所以「先发给同源服务再转出去」拦不住，见 [APPS.md](APPS.md)「预览里的 SDK」的「出网」。本地执行器的预览不加这个头。

预览开着时页面每分钟心跳一次（`POST /api/apps/preview/status`），服务端用 `/env/keepalive` 续期，见下一节与 [APPS.md](APPS.md)「保活与失效」。

## 空闲回收与续期

容器无操作 **10 分钟**回收（`sandbox/cloudflare-executor/src/container.js` 的 `INACTIVITY_MS`，与计量的 `SANDBOX_METER_IDLE_MS` 一致，改了两边一起改）。平台规则是：`setInactivityTimeout` 决定「Durable Object 不再活动之后容器还留多久」，**每个 DO 实例都要自己设**，DO 重启后的新实例不带之前的设置，没设时 DO 不活动后容器很快就停。所以桥接 Worker 每次接触容器都检查这个实例设过没有，没设或上次失败就再设（失败记日志、下次重试）。

除了 `/env/keepalive`，执行服务收到任何命令、文件、预览请求都会先确保容器在跑——容器已回收时会拉起一个**空**容器。所以预览心跳只用 `/env/keepalive`：容器在跑回 `alive`（并补设回收时长），不在回 `gone`，**不新建容器**；`gone` 直接报预览已回收，不再 open / 读文件。续期按醒着的分钟计量（与打开沙箱同一规则）。

## 网络

桥接 Worker 启动容器时用 `enableInternet: true`：**沙箱可以访问外网**（`npm install`、`pip install`、调用公开 API 都可以），目前**没有出站白名单**，出站也不经过 Kumi 的 `safeFetch`。容器跑在执行服务那边，访问不到 Kumi 服务端所在的内网。要限制出站需要改桥接 Worker（是否加白名单记在 [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md)）。

## 离线沙箱

给 Kumi 自己跑不可信内容的后台任务用（现在只有落地页区块坐标测量，`server/landing-pages/block-measure.ts`；DEPLOY.md「区块坐标测量」），不给模型用：

- **Cloudflare**：桥接 Worker 的第二个容器类 `MeasureSandbox`（`src/index.js`），单独的镜像 `Dockerfile.measure`（Node + chromium-headless-shell + `measure/runner.mjs`）、单独的实例规格（`basic`，1 GiB 内存），启动时 `enableInternet: false`，不注入环境变量，不开预览。
- **本机**：本地执行器的离线会话，命令在同一个镜像的 `docker run --network none` 容器里跑（只读挂载会话目录、只有 `/tmp` 可写、内存 / 进程数 / CPU 上限、去掉全部能力、非 root；`npm run build:measure-image` 构建镜像）。只收 `argv`，`/env/close {destroy: true}` 时连会话目录一起删。
- 离线沙箱与普通会话的 id、目录互不相通。

## 沙箱里没有哪些凭据

沙箱里只有模型自己写进去的东西，以及 Kumi 同步进去的技能包、附件与应用源码。`tests/engine-sandbox-tools.test.ts` 的「凭据核查」用例覆盖 Kumi 发给执行服务的全部请求：

- **平台凭据不进沙箱**：`CF_SANDBOX_TOKEN` 只出现在 Kumi → 桥接 Worker 的 `Authorization` 请求头里；桥接 Worker 的 `EXECUTOR_TOKEN` 在 Worker 自己的环境里，启动容器时不传任何环境变量（`c.start({ enableInternet: true })`）。`CF_API_TOKEN`、`CF_DISPATCH_SECRET`、`KUMI_MODEL_KEY_*`、Stripe 密钥、主密钥等服务端环境变量都不会发给执行服务。
- **租户凭据不进沙箱**：模型连接的 API Key、工具与 MCP 的令牌、系统集成的凭据（工作空间凭据与每个人的）都只在 Kumi 服务端解密使用，不写进沙箱文件，也不作为环境变量传入。
- **命令的环境变量**：bash 工具发给执行服务的 `env` 是空对象；`run_skill_script` 只带 `SKILL_NAME` 与下面这个唯一例外；容器里其余的环境变量只有镜像自带的。
- **写进沙箱的文件**：绑定技能包的文件、会话已发送的附件、`open_app_project` 恢复的应用源码 / 构建产物与 `kumi-app.json`（证书、私钥类文件在保存源码时就被排除）。用户自己上传的技能或附件里如果写了密钥，会原样进入沙箱——那是用户放进去的内容。

沙箱输出回到 Kumi 后照常经过脱敏（`server/redact.ts`）：出现平台或租户已知的密钥时，在界面与运行记录里会被遮掉。

### 技能声明的环境变量

唯一的例外（`server/skill-env.ts`、`shared/skill-env.ts`，用例 `tests/skill-env.test.ts`）。技能脚本要用 SDK / CLI 自己拿 Key（gcloud、aws、各家 Python 库）时，在 `SKILL.md` 的 frontmatter 里声明变量名，值由人在技能详情「环境变量」里填：

```yaml
metadata:
  env: "OPENAI_API_KEY, SERPAPI_KEY"   # 一个字符串，逗号或空格分隔
```

- **声明**：大写字母、数字、下划线，不以数字开头，≤ 64 个字符，最多 20 个；系统变量（`PATH`、`HOME`、`TMPDIR`、`LANG`、`TZ`、`NODE_OPTIONS`、`PYTHONPATH` 等，以及 `LD_` / `DYLD_` / `LC_` / `BASH_` 开头的）和平台注入的 `SKILL_NAME` 不能声明。单个值 ≤ 32,000 个字符（放得下服务账号 JSON）。
- **存**：值用主密钥加密存在 `skill_env_values`，按技能 + 变量名 + 范围一行。工作空间共用的值只有所有者能写 / 删（与系统集成的工作空间凭据同一规则）；每个人可以填自己的，执行时**自己的优先、没有再用共用的**（环境变量没有定义级的范围，按 GitHub / Vercel 的常见做法让个人值覆盖共用值）。任何接口都不回值，只回有没有、谁、什么时候。
- **给谁**：只在 `run_skill_script` 执行**声明了这些变量的那个技能**的脚本时，把它声明且已设置的变量放进这一次 `/env/exec` 的 `env`。bash、其他技能的脚本、模型都拿不到；值不进提示词、工具参数、工具结果与运行记录（脚本输出里出现的值在交给模型前替换成「[已隐藏]」，值也进工作空间的已知密钥清单，界面与记录再遮一遍）。
- **第一次确认**：某人第一次让某个技能的脚本拿到一组变量时强制出一次确认卡（Solo 与自动执行都不放行，卡上写明「这个技能的脚本将拿到 X、Y，脚本可以访问外网」）；确认后按「技能内容摘要 + 变量名」记住（`skill_env_consents`），技能换了脚本或多了变量会再问。`run_skill_script` 平常的确认规则不变。
- **缺了**：声明的变量没设置时不出确认卡、不执行，工具结果带结构化的下一步（`[next]` 里 `kind: "skill_env"`），会话在回答下面显示「「技能」需要环境变量 X」+「填写」，就地打开同一个填写抽屉，填好后「继续」。
- **不保护的**：脚本拿到值后自己写进沙箱文件、发到外网，是技能作者的行为——沙箱能访问外网，所以第一次要人确认。只调 HTTP 接口的应接成系统集成（凭据由服务端代发，脚本与模型都看不到），环境变量不替代它。

## 确认策略

沙箱里的 `bash / write / edit` 只作用于隔离的沙箱，**默认不用逐次确认**（每一步都在会话里能看到），`read` 始终免确认。Agent 的「代码执行前确认」（`sandboxConfirm`，默认关）打开后，`bash / write / edit` 每次都要确认；每次调用按 Agent 当时的配置判定。会话设置了确认方式（输入框底栏）时以会话为准：「始终询问」（`ask`）每次都问，「重要操作时询问」（`sandbox`）与「自动运行」（`solo`）不问。发布应用、保存技能、系统集成的写操作、`run_skill_script` 等仍各自确认。中断后结果未知的同参数重调先问人（Solo 模式下直接拒绝）。

## 计费

沙箱的运行时间是 Kumi 的成本：**所有沙箱分钟都计费**，按醒着的分钟扣工作空间的积分（1 积分 / 分钟，`SANDBOX_MILLI_PER_MINUTE`）。模型用自带 Key 还是 Kumi 模型都不影响这一条（自带 Key 的模型调用不扣积分，沙箱照扣）；「内部」套餐照常记录用量、不限额。代码在 `server/billing/sandbox-meter.ts`，`server/engine/sandbox.ts` 打开沙箱时登记。

- **怎么算醒着**：从打开起算；最后一次操作（命令、读写文件、预览地址、续期）之后 `SANDBOX_METER_IDLE_MS`（10 分钟，与容器回收时长一致）没有新操作就算睡了，不再计；之后再有操作从那一刻续算。命令在跑时一直算醒着。运行结束、删除会话、服务停机时记到当下；关闭后容器在执行服务那边再挂的那段不记。所以等你确认、等你回答的运行，沙箱最多多算 10 分钟；资产预览沙箱只算准备预览那段加 10 分钟。
- **什么时候记**：每 5 分钟（`SANDBOX_METER_INTERVAL_MS`）一笔、关闭时一笔，每笔一行 `usage_events`（`kind = sandbox`、`source = sandbox`、`minutes`、`credits` 毫积分、`costMicros` 成本，`sourceRef` 是会话 id，预览是 `preview-<资产 id>`）。进程崩溃最多丢 5 分钟。
- **不足 1 分钟按 1 分钟、多实例不重复**：醒着的时间碰到的每一个自然分钟算 1 分钟。每个分钟在 `idempotency` 表认领一行（`sandbox-meter:<会话 id>:<分钟序号>`，主键冲突 = 已记过），同一沙箱同时被几个运行、几个实例打开时同一分钟只记一次；这些行由保留期清理一小时后删掉。
- **记在谁名下**：运行里的沙箱记运行的发起者（与这次运行的模型用量同一个人，带 `runId`）；资产预览记打开预览的人。
- **成本**：`SANDBOX_COST_MICROS_PER_MINUTE`（1,200 微美元 ≈ $0.0012 / 分钟，按 Cloudflare Containers standard-1 目录价估），只用于毛利分析。
- **积分用完时**：打开沙箱前检查积分（`canStart(ctx, { sandbox: true })`），不够时**只拦沙箱、不拦对话**：运行照常进行，执行类工具（`bash / read / write / edit`）返回「本月积分已用完，执行服务暂停」，会话里有一条提示；资产预览返回 402（前端弹升级提示）。已经打开的沙箱在这次运行里用完再停（在跑的跑完）。

## Kumi 与桥接 Worker 之间的接口

供维护桥接 Worker（`sandbox/cloudflare-executor/src/bridge.js`）与本机替身（`sandbox/local-executor`）时对照，不是对外开放的接入协议。所有请求都是 `POST`、JSON 正文、带 `Authorization: Bearer <CF_SANDBOX_TOKEN>`，地址按 `CF_SANDBOX_URL` 的根路径解析。

| 请求 | 说明 |
|---|---|
| `/env/open {key, offline?}` → `{envId, cwd, offline?}` | `key` 是 `workspaceId/sessionId`；同一个 key 复用同一个沙箱。`cwd` 是工作目录 `/workspace`。`offline: true` 开**离线沙箱**（见下文「离线沙箱」）：envId 带 `off--` 前缀、回应确认 `offline: true`（Kumi 没看到确认就不用）。 |
| `/env/exec {envId, command \| argv, cwd?, env?, timeout?, maxOutputBytes?, spill?}` | `command` 经沙箱的 shell 执行；`argv`（字符串数组）直接启动 `argv[0]`，参数原样传入、不经 shell 解析，程序不存在返回 `spawn_error`。`timeout` 单位秒。成功 `{ok:true, value:{exitCode, stdout, stderr, truncated, omitted:{stdout, stderr}, spillPath?}}`；超时 / 中止 / 无法启动 `{ok:false, error:{code:"timeout"\|"aborted"\|"spawn_error"\|"unknown", message, spillPath?}}`。stdout / stderr 各自只保留尾部 `maxOutputBytes`，被截掉的头部以 `omitted.<流>: {bytes, newlines, endsWithNewline}` 报告（Kumi 据此统计输出窗口省略的量）。`spill: {afterBytes, afterLines}`：合并输出超过任一阈值时，完整输出写到沙箱里的临时文件，路径放在 `spillPath`。调用方断开连接时执行服务杀掉这条命令。 |
| `/env/fs {envId, op, path, …}` | `op` ∈ `read` / `readLines` / `readBinary` / `write` / `append` / `truncate {size}` / `flush` / `rename` / `info` / `list` / `scan` / `exists` / `mkdir` / `remove` / `tempDir` / `tempFile` / `canonical` / `absolute` / `join`。失败 `{ok:false, error:{code, message, path?}}`，`code` 取 pi 的 `FileErrorCode`。`scan {targets:[{path, recursive?, exclude?:{hidden?, names?}}], maxEntries?}` → `{entries:[{path, kind, size, mtimeMs, ino}], truncated}`：目标本身跟随符号链接，是目录时列出其下条目（`recursive` 时整棵树、不跟随下面的符号链接，`exclude` 的名字与隐藏条目不列）；Kumi 的 `watch` 每 `SANDBOX_WATCH_POLL_MS` 用它取一次快照比对。 |
| `/env/expose {envId, port}` → `{url}` | 沙箱里监听 `port`（绑定 0.0.0.0）的服务的预览地址。 |
| `/env/close {envId, destroy?}` | 释放本次运行的句柄；`destroy: true` 立即销毁容器。 |
| `/env/keepalive {key}` → `{status: "alive" \| "gone", timeoutApplied}` | 续期（预览心跳用）。`key` 与 `/env/open` 相同，不需要先 open。容器在跑 → `alive`，并确认这个 DO 实例设上了空闲回收时长（`timeoutApplied`）；容器不在 → `gone`，不新建容器。适配对象不支持时 501。 |

鉴权失败 401、`envId` 不存在 404、参数非法 400、沙箱创建失败 5xx；Kumi 侧把它们映射成工具结果里的错误，不让运行崩掉。单次响应体上限 `SANDBOX_RESPONSE_MAX_BYTES`。

### 兼容旧版执行服务

`argv`、`spill`、`omitted`、`truncate`、`flush`、`scan` 与 `/env/keepalive` 是后加的协议。线上的桥接 Worker 还没重新部署成带这些能力的版本时，Kumi 自动降级、不报错：

- **`/env/*` 的新能力**（`server/engine/sandbox-env.ts`）：旧服务对新请求回 HTTP 400（「未知的 fs 操作」「command 缺失」），或者 exec 结果里没有 `omitted`，Kumi 就记下「这个沙箱不支持」（按沙箱缓存，之后不再试），改用旧请求完成同一件事，并在服务端日志记一条 warn「执行服务是旧协议，已自动降级」（每个执行服务每种能力一次）。

  | 新能力 | 降级做法 | 影响 |
  |---|---|---|
  | `omitted` | 请旧服务每个流保留 `SANDBOX_RESPONSE_MAX_BYTES / 8`（默认 512KB）尾部，由 Kumi 按输出窗口自己统计 | 单个流超过 512KB 时，最前面被旧服务丢掉的部分只知道「丢过」、不知道丢了多少；每条命令回传的数据更多 |
  | `spill` | 退回到只截断 | 输出超过 2000 行 / 50KB 时模型只看到尾部，没有「完整输出在 /tmp/…」这一条 |
  | `argv` | 参数逐个加单引号拼成 `exec '程序' '参数' …` 交给 shell；`exec` 找不到程序（127 / 126）报 `spawn_error` | 无功能影响 |
  | `truncate` | 先用 `absolute` 解析路径（越界照样拒绝），再跑 `truncate -s`（没有时用 `dd`） | 多一次请求 |
  | `flush` | `sync` | 无 |
  | `scan` | 一条 `find` 命令取快照（GNU `-printf`，BSD 用 `stat -f`） | 输出超过 512KB（约几千个条目）时按「监视的条目太多」结束监视；日常路径不用 `watch` |

  日常路径（模型的 `bash` / `read` / `write` / `edit`、读写文件、项目预览、技能脚本）降级后照常工作。
- **`/env/keepalive`**（`server/engine/sandbox-keepalive.ts`）：旧版回 404 / 405 / 501 时，Kumi 按执行服务地址记住「不支持」10 分钟（`KEEPALIVE_RECHECK_MS`，之后再试新接口），预览心跳退回只读探测，并记一条 warn「执行服务不支持续期」。旧版上探测必然拉起容器，所以探测到回收后对这个预览记住结果、不再探测（一个回收的预览最多拉起一个容器，正是之后「重新打开预览」要用的那个）。旧版只在 start 容器时设一次回收时长，预览开着约 2 分钟就可能被回收。

测试：本地执行器的旧协议模式（`createLocalExecutor({legacyProtocol: true})` 或环境变量 `LOCAL_EXECUTOR_LEGACY_PROTOCOL=1`）与旧版桥接逻辑的副本（`tests/fixtures/legacy-cloudflare-bridge.js`）都跑完整的上游一致性套件（`tests/engine-sandbox-env-conformance.test.ts`）；`tests/engine-sandbox-env-legacy.test.ts` 跑降级细节与一次完整的用户路径；`tests/cloudflare-executor-keepalive.test.ts` 测回收时长与续期。
