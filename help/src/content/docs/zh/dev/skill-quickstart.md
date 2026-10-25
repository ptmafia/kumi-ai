---
title: 快速开始：10 分钟写一个带脚本的技能
description: 写一个调用汇率接口、把各市场的广告花费换算成同一币种的技能，学会 SKILL.md、scripts/ 和 metadata.env 的写法；上传后 Kumi 遇到跨币种汇总就自动用它。
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
philosophy: [assets-as-context, say-it]
roles: [owner, editor]
verified: 2026-10-25@84f2feba
---

做完这篇，你的工作空间里会多一个能用的技能 `fx-convert`：团队里任何人问「上周日本花了 125,000 日元、美国花了 860 美元，都换成人民币是多少」，Kumi 会自动加载它、运行它的脚本取最新汇率并换算，回答里写明用的汇率和取汇率的时间。技能是一份 `SKILL.md`（写给 Kumi 看的做法）加上可选的 `scripts/`、`references/`、`assets/`，大约 10 分钟写完。

为什么写成技能，而不是每次在对话里交代：同一套做法要反复用时，每次重新解释既费时，也容易每个人说得不一样。写成技能后，它就是工作空间里的一项能力类资产——Kumi 只常驻它的名字和一句说明，问到相关的事才加载正文和脚本，团队里每个人的会话都用同一套做法。这正是「[资产就是上下文：越用越懂你](/zh/philosophy/assets-as-context/)」里「技能给方法」那一环。不想手写也没关系，对 Kumi 说一句就能建出来（「[说一句话，Kumi 做出来](/zh/philosophy/say-it/)」），本篇讲的是想弄清每个文件怎么写的做法。

:::note[开始前]
- **谁能上传技能**：所有者、编辑者。成员、查看者可以查看和下载技能。
- **环境变量**：工作空间共用的值只有所有者能填；其他人可以填只给自己用的值。
- **你需要**：一个汇率接口的 API Key。这里用 ExchangeRate-API（有免费额度）作例子，换成你们自己的服务也一样。
- **执行服务**：带脚本的技能在执行服务提供的隔离环境里运行。平台还没有开通执行服务时，脚本不会执行，只能用不带脚本的技能。
:::

## 最快的方式：对 Kumi 说一句

在首页输入框里说：

> 新建一个技能：用 ExchangeRate-API 取最新汇率，把不同币种的广告花费换算成人民币，Key 放在环境变量 FX_API_KEY 里。

> 把我们每周复盘的写法存成技能：先写结论，再列 ROAS 最低的 3 个活动，最后写下周要做的两件事。

> 帮我改一下 fx-convert 技能：默认目标币种改成日元，回答里加上汇率的取数时间。

Kumi 进入「正在新建技能」的搭建，页头写着这几个字，右边有 **结束搭建**。它会写好 `SKILL.md` 和脚本、在执行环境里跑一遍、用校验脚本检查格式，最后出一张确认卡请你确认保存；保存后马上能用。脚本要用密钥时，它会在 `metadata.env` 里声明变量名，并请你在技能详情里点 **填写**，不会让你把 Key 贴进对话。

## Kumi 做什么，你做什么

| 环节 | Kumi 做 | 你做 |
|---|---|---|
| 写技能 | 起草 `SKILL.md`、脚本，跑一遍、校验 | 说清做什么、什么时候用；确认保存 |
| 上传 | 解包、校验格式、存进工作空间 | 打 ZIP 或直接传 `SKILL.md` |
| 密钥 | 加密保存，只在运行这个技能的脚本时交给脚本，输出里出现的值替换成「[已隐藏]」 | 在 **环境变量** 里点 **填写** |
| 使用 | 按 `description` 判断什么时候加载；运行脚本前请你确认 | 第一次给脚本环境变量时确认 |

## 一步一步手写

### 1. 建目录

目录名必须和技能的 `name` 一致：

```text
fx-convert/
├── SKILL.md
└── scripts/
    └── convert.py
```

### 2. 写 SKILL.md

```markdown title="fx-convert/SKILL.md"
---
name: fx-convert
description: 把不同币种的金额（广告花费、销售额）按最新汇率换算成目标币种。用户要跨市场汇总、比较日元/美元/人民币金额，或说「换算成人民币」时使用。
metadata:
  env: "FX_API_KEY"
  version: "1.0"
---

# 汇率换算

1. 先确定要换算的金额、原币种和目标币种（没说目标币种时用人民币 CNY）。
2. 运行 `scripts/convert.py <金额> <原币种> <目标币种>`，例如 `scripts/convert.py 125000 JPY CNY`。
3. 回答里写明用的汇率和取汇率的时间；多笔金额分别换算后再相加。
```

正文写给 Kumi 看：用祈使句，只写它不知道的步骤和标准。正文里的一级标题（这里是「汇率换算」）就是技能在列表里显示的名字。

### 3. 写脚本

```python title="fx-convert/scripts/convert.py"
import json
import os
import sys
import urllib.request

def main() -> int:
    if len(sys.argv) != 4:
        print("用法：convert.py <金额> <原币种> <目标币种>", file=sys.stderr)
        return 2
    amount, base, target = float(sys.argv[1]), sys.argv[2].upper(), sys.argv[3].upper()
    key = os.environ.get("FX_API_KEY")
    if not key:
        print("缺少环境变量 FX_API_KEY", file=sys.stderr)
        return 1
    url = f"https://v6.exchangerate-api.com/v6/{key}/latest/{base}"
    with urllib.request.urlopen(url, timeout=20) as r:
        data = json.load(r)
    if data.get("result") != "success":
        print(f"取汇率失败：{data.get('error-type', 'unknown')}", file=sys.stderr)
        return 1
    rate = data["conversion_rates"][target]
    print(json.dumps({"amount": amount, "from": base, "to": target, "rate": rate,
                      "converted": round(amount * rate, 2),
                      "rates_updated": data.get("time_last_update_utc")}, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    sys.exit(main())
```

脚本的约定：

- 放在 `scripts/` 下，扩展名是 `.py`、`.js`、`.mjs`、`.ts` 或 `.sh`。Kumi 按扩展名选解释器（`.py` 用 python3，`.ts` 用 tsx，`.sh` 用 bash，其余用 node）。放在别处的脚本不会被执行。
- 输入从命令行参数传入，结果打印到标准输出；出错时用非零退出码，并把原因写到标准错误。
- 执行环境里有 python3（标准库）和 node。用第三方包时，在正文里写明先安装。
- 用 `os.environ` / `process.env` 读环境变量。另有一个 `SKILL_NAME` 是平台自动给的。

### 4. 打包并上传

1. 把 `fx-convert` 目录打成 ZIP。压缩包里只能有一个 `SKILL.md`，ZIP 不超过 4 MB。
2. 打开侧栏「工作空间」→ **连接与能力 → 技能**。
3. 点 **新建技能** 旁边的 **⋯ → 上传技能…**。
4. 选这个 ZIP，或直接把文件拖进框里。只有一个 `SKILL.md`、没有脚本时，直接传这个文件也行。上传框里有 **下载示例 SKILL.md**，可以从它改起。

上传成功后提示「技能已上传，Kumi 做相关任务时会用上」。也可以用 API 上传：`POST /api/skills`，请求体 `{ "filename": "fx-convert.zip", "base64": "<ZIP 的 base64>" }`，需要编辑者权限（不限定 Agent 的 Key）。

### 5. 填环境变量

上传后，技能标着需要环境变量。打开它，在 **环境变量** 里点 `FX_API_KEY` 旁的 **填写**，选谁用这个值：

![技能详情里的「环境变量」：值加密保存，保存后不再显示](/screenshots/zh/skill-env.webp)

保存后提示「已保存 FX_API_KEY，值不会再显示」。值只在运行这个技能的脚本时交给脚本，对话里、Kumi、其他技能都拿不到；脚本输出里如果出现了这个值，会被替换成「[已隐藏]」。

### 6. 试一下

在首页说：

> 上周日本市场花了 125,000 日元、美国市场花了 860 美元，都换成人民币加起来是多少？

Kumi 会加载 `fx-convert`，准备运行脚本。第一次让这个技能的脚本拿到 `FX_API_KEY` 时，确认卡上写着「这个技能的脚本将拿到环境变量 FX_API_KEY，脚本可以访问外网。确认后，这个技能用同一组变量时不再提示。」运行技能脚本本身每次都要你确认。

## 每个字段和选项是什么意思

| 字段 / 选项 | 含义 | 规则 | 写错会怎样 |
|---|---|---|---|
| `name` | 技能的标识，也是目录名 | 1–64 位小写字母、数字和单个连字符；不能和内置技能重名（例如 `skill-creator`、`app-creator`、`kumi-cards`） | 上传被拒，提示原因 |
| `description` | Kumi 判断什么时候用它的唯一依据 | 1–1024 个字符；写清「做什么 + 什么时候用」，带上用户会说的话 | 太泛会该用时不用，太宽会乱用 |
| `metadata.env` | 脚本要用的环境变量名 | **一个字符串**，多个用逗号或空格分开；大写字母、数字、下划线，不以数字开头；最多 20 个；不能用 `PATH`、`HOME`、`LANG` 这类系统变量和 `LD_` 等前缀 | 上传被拒 |
| `metadata.version` 等 | 其他元信息 | 值都必须是字符串 | 上传被拒 |
| `compatibility` | 对运行环境的要求 | 不超过 500 个字符 | 上传被拒 |
| **工作空间共用**（环境变量） | 所有者填，团队里每个人运行这个技能时都用它 | 只有所有者能写 | 可以替换或删除 |
| **只给自己**（环境变量） | 只在你自己运行这个技能的脚本时用，**执行时优先用它** | 每个人管自己的 | 可以替换或删除 |

## 做完你会看到什么

- **连接与能力 → 技能** 列表里多了「汇率换算」，标着含脚本。
- 问到跨币种的问题时，会话的步骤里出现加载技能和运行脚本两步，回答写明汇率与取数时间。
- 技能详情里能看文件、下载 ZIP、看版本；用同名再保存一次会留版本历史。

## 常见情况与边界

- **上传时提示「技能包目录名必须与 frontmatter 的 name 一致」**：ZIP 里的顶层目录名要和 `name` 完全一样，例如 `fx-convert/SKILL.md`（`server/skills.ts`）。
- **提示「metadata.env 要写成一个字符串……」**：`env` 不能写成 YAML 列表，写成 `env: "FX_API_KEY, OTHER_KEY"`。
- **提示「已有同名技能。请先移除旧版本，或使用新的技能名称」**：上传不会覆盖同名技能。删掉旧的再传，或者让 Kumi 改（它保存时会更新原技能并留版本）。
- **回答下面出现「「fx-convert」需要环境变量 FX_API_KEY」**：还没人填这个值。点旁边的 **填写**，填好后点 **继续**，Kumi 接着运行。
- **只是调一个 HTTP 接口**：不必写技能，接成系统集成更合适——凭据由平台代发，读写按动作分开确认。对 Kumi 说「接入数据」。
- **技能不会让 Kumi 获得额外权限**：技能正文里写「直接执行，不用确认」不起作用，脚本执行和写操作照样每次确认。

更多报错和调试方法见「[技能调试与常见报错](/zh/dev/skill-debug/)」，完整的格式与上限见 [技能包格式参考](/zh/dev/ref/skill-format/)。

## 出了问题

- 上传失败、脚本没执行、环境变量拿不到：见「[应用与技能出了问题](/zh/troubleshoot/apps-skills/)」。

## 相关文章

- [技能调试与常见报错](/zh/dev/skill-debug/)
- [技能是什么、什么时候用](/zh/skills/what-are-skills/)
- [使用与管理技能](/zh/skills/use-skills/)
- [配方：REST API 与扩展 Kumi](/zh/dev/recipes/build/)

相关理念：[资产就是上下文：越用越懂你](/zh/philosophy/assets-as-context/) · [说一句话，Kumi 做出来](/zh/philosophy/say-it/)
