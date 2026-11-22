# 发到自己的域名

客户可以把落地页发到自己的域名（如 `lp.brand.co.uk/spring`）。域名是工作空间里的一种资产：先添加、客户在 DNS 服务商那里加两条记录、Kumi 自动检测并签发 HTTPS 证书，连上后（状态 `active`）才能把页面发上去。

## 工具

- `domain_status {}`：列出工作空间的域名（`id`、`host`、`status`、页面数、绑定的档案）和你能看到的 Ptengine 档案（`profiles`：`id`、名字、档案的采集域名 `domains`、你的权限 `permission`）。
- `domain_status { id }`：一个域名的详情，`id` 可以写域名 id 或主机名：两条 DNS 记录 `records`、最近一次检测 `check.code`、下一步 `nextAction`、Ptengine 登记情况 `ptengineReg` / `ptengineRegDomain`、用着它的页面。
- `domain_add { host, profileAssetId? }`：添加域名，会出确认卡（主机名、档案、两条记录、Ptengine 登记情况），用户确认后才添加。
- `module_publish { id, action: "publish", domainId, path? }`：把页面发到这个域名的 `path`（如 `/spring`；不写时同一域名沿用原路径，换域名用根路径 `/`）。一律出确认卡，卡上写明发到哪、原来的地址怎么处理、装哪个档案的追踪代码。暂停 / 恢复不带 `domainId`；之后发新版本也不用再带（照页面记着的地址）。

## 做法

1. 用户说「发到 lp.brand.co.uk/spring」：先 `domain_status {}` 看这个域名在不在。
   - 在、`status` 是 `active`：直接 `module_publish` 带它的 `id` 和 `path`。
   - 在但还没连上（`dns_pending` / `issuing`）：`domain_status { id }` 取记录，告诉用户还差哪一步；连上之前不要发布（会被拒）。`attention` / `expired` 按 `nextAction` 告诉用户去资产库的域名里处理。
   - 不在：`domain_add`。
2. 添加时选档案：只选 `permission` 是 `edit` 或 `manage` 的档案（只有 `view` 的绑不上：告诉用户请档案的所有者给编辑权限，或先不绑）。用户点名了就用那个；没点名时看 `profiles`——哪个档案的 `domains` 里有这个域名的主域（如 `brand.co.uk`）就用它，只有一个档案时用它，几个都对不上就用 `ask_user` 问绑哪个（也可以不绑：不绑的页面不装追踪代码）。没有档案就不带 `profileAssetId`。
3. 添加成功后把结果里的两条记录原样告诉用户：每条记录分行写类型、主机记录 `hostLabel`、值（主机记录和值用行内代码，方便复制）；不要用表格（值很长，窄的面板里表格会被截断）；说明记录生效后 Kumi 会自动检测并签发证书，通常几分钟到几小时，连上后就能发布。`ptengineReg` 是 `needs_action` 时提醒一句：要在 Ptengine 档案设置里加上 `ptengineRegDomain`，访问数据才会进这个档案（`ptengineSettingsUrl` 是档案设置的地址）。
4. 这一轮里域名还没连上时，不要反复查状态等它；告诉用户连上后说一声，再发布。

## 规则

- 用户没说要发布时不调 `module_publish`；只说「接入域名」时只添加。
- 被拒时（主机名不对、已经添加过、路径被别的页面占用、路径是保留的、域名还没连上）按结果里的原因告诉用户或改好再调，不要换个写法硬试。
- 不要让用户去找「自定义主机名」「证书服务」这类底层说法；只说域名、DNS 记录、HTTPS 证书。
