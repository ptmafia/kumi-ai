---
title: 快速开始：10 分钟写一个带脚本的技能
description: 写一个调用第三方汇率接口、把各市场的广告花费换算成同一币种的技能，学会 SKILL.md、scripts/ 和 metadata.env 的写法。
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
roles: [owner, editor]
verified: 2026-10-24
---

做完这篇，你会得到一个能用的技能 `fx-convert`：问「把日本和美国的广告花费都换成人民币」时，Kumi 自动调用它的脚本取最新汇率并换算。大约需要 10 分钟。

:::note[开始前]
- **谁能上传技能**：所有者、编辑者。工作空间共用的环境变量只有所有者能填，其他人可以填只给自己用的值。
- **你需要**：一个汇率接口的 API Key。这里用 ExchangeRate-API（有免费额度）作例子，换成你们自己的服务也一样。
- 带脚本的技能在执行服务提供的隔离环境里运行；工作空间没有开通执行服务时，只能用不带脚本的技能。
:::

## 最快的方式：在对话里说一句

不想手写文件，可以直接对 Kumi 说：

> 新建一个技能：用 ExchangeRate-API 取最新汇率，把不同币种的广告花费换算成人民币，Key 放在环境变量 FX_API_KEY 里。

Kumi 会写好 `SKILL.md` 和脚本、在执行环境里跑一遍、请你确认保存。下面是手写的做法，适合想弄清每个文件怎么写的人。

## 1. 建目录

目录名必须和技能的 `name` 一致：

```text
fx-convert/
├── SKILL.md
└── scripts/
    └── convert.py
```

## 2. 写 SKILL.md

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

- `name`：1–64 位小写字母、数字和单个连字符，不能和内置技能重名。
- `description`：1–1024 个字符，写清 **做什么 + 什么时候用**。Kumi 只靠它判断什么时候用这个技能，把用户可能说的话写进去。
- `metadata.env`：脚本要用的环境变量名，写成 **一个字符串**，多个用逗号或空格分开，例如 `"FX_API_KEY, OTHER_KEY"`。只能用大写字母、数字和下划线，最多 20 个；`PATH`、`HOME` 这类系统变量不能声明。
- 正文写给 Kumi 看：用祈使句，只写它不知道的步骤和标准。

## 3. 写脚本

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

- 放在 `scripts/` 下，扩展名是 `.py`、`.js`、`.mjs`、`.ts` 或 `.sh`，Kumi 按扩展名用 python3、node、tsx 或 bash 运行。
- 运行时的工作目录是技能根目录；输入从命令行参数传入，结果打印到标准输出，出错时用非零退出码并把原因写到标准错误。
- 环境里有 python3（标准库）和 node。用第三方包时在正文里写明先安装。
- 用 `os.environ` / `process.env` 读环境变量。另有一个 `SKILL_NAME` 是平台自动给的。

## 4. 上传

把 `fx-convert` 目录打成 ZIP（压缩包里只能有一个 `SKILL.md`，大小不超过 4 MB）。然后打开侧栏底部 **工作空间 → 连接与能力 → 技能**，点 **新建技能** 旁边的 **⋯ → 上传技能…**，选这个 ZIP。只有一个 `SKILL.md`、没有脚本的技能也可以直接上传这个文件。技能在列表里显示的名字取正文的第一个一级标题（这里是「汇率换算」）。

## 5. 填环境变量

上传后技能会标着 **需要环境变量**。打开它，在 **环境变量** 里点 `FX_API_KEY` 旁的 **填写**：

- **工作空间共用**：所有者填，团队里每个人运行这个技能时都用它。
- **只给自己**：只在你自己运行这个技能的脚本时用，执行时优先用它。

![技能详情里的「环境变量」：值加密保存，保存后不再显示](/screenshots/zh/skill-env.webp)

值加密保存，保存后不再显示；只在运行这个技能的脚本时交给脚本，对话里、Kumi、其他技能都拿不到。脚本输出里如果出现了这个值，会被替换成「[已隐藏]」。

## 6. 试一下

在首页说：

> 上周日本市场花了 125,000 日元、美国市场花了 860 美元，都换成人民币加起来是多少？

Kumi 会加载 `fx-convert`、准备运行脚本。第一次让这个技能的脚本拿到 `FX_API_KEY` 时，会出一张确认卡写明「这个技能的脚本将拿到环境变量 FX_API_KEY，脚本可以访问外网」；确认后，同一组变量不再提示。运行技能脚本本身每次都需要确认。

## 常见问题

<details>
<summary>上传时提示「技能包目录名必须与 frontmatter 的 name 一致」？</summary>

ZIP 里的顶层目录名要和 `name` 完全一样，例如 `fx-convert/SKILL.md`。
</details>

<details>
<summary>提示「metadata.env 要写成一个字符串」？</summary>

`env` 不能写成 YAML 列表。写成 `env: "FX_API_KEY, OTHER_KEY"`。
</details>

<details>
<summary>回答下面出现「「fx-convert」需要环境变量 FX_API_KEY」？</summary>

还没人填这个值。点旁边的 **填写**，填好后点 **继续**，Kumi 接着运行。
</details>

<details>
<summary>只是调一个 HTTP 接口，也要写技能吗？</summary>

不用。只调接口的接成系统集成更合适：凭据由平台代发，读写也能按动作分开确认。对 Kumi 说「接入数据」即可。
</details>

## 相关文章

- [技能包结构参考：SKILL.md、scripts/、metadata.env](/zh/dev/ref/skill-format/)
- [技能是什么、什么时候用](/zh/skills/what-are-skills/)
- [错误码与限额](/zh/dev/ref/errors/)
