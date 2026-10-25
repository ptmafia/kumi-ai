---
title: 技能包结构参考：SKILL.md、scripts/、metadata.env
description: 技能包的目录结构、SKILL.md 每个字段的规则、脚本怎么运行、环境变量怎么声明，以及上传时的校验与上限。
type: reference
audience: both
assets: [skill]
capabilities: [S02, S03, S05, X10]
verified: 2026-10-24
---

技能包遵循 Agent Skills 规范：一个目录，一份 `SKILL.md`，加上可选的 `scripts/`、`references/`、`assets/`。

## 目录结构

```text
<name>/
├── SKILL.md          # 必需：frontmatter + 正文
├── scripts/          # 可执行脚本（.py .js .mjs .ts .sh）
├── references/       # 需要时再读的资料：字段表、接口文档、判断标准
└── assets/           # 产出要用的素材：模板、样例文件
```

## SKILL.md 的 frontmatter

| 字段 | 必需 | 规则 |
|---|---|---|
| `name` | 是 | 1–64 位小写字母、数字和单个连字符；与目录名一致；不能用内置技能名 |
| `description` | 是 | 1–1024 个字符；写清做什么、什么时候用。Kumi 只靠它判断何时使用 |
| `compatibility` | 否 | 运行环境要求，不超过 500 个字符 |
| `allowed-tools` | 否 | 字符串；技能文本不能给自己授予工具权限 |
| `metadata` | 否 | 键值都是字符串，例如 `version: "1.0"` |
| `metadata.env` | 否 | 脚本要用的环境变量名，一个字符串，逗号或空格分开 |

正文必填，写给 Kumi 看；建议不超过 500 行，更长的拆到 `references/`，并在正文里写清什么时候读哪个文件。

## 脚本

- 只执行 `scripts/` 下的 `.py`、`.js`、`.mjs`、`.ts`、`.sh`，分别用 python3、node、tsx、bash 运行。放在 `scripts/` 之外的脚本不会被执行，上传时会提示。
- 工作目录是技能根目录；输入走命令行参数，结果写到标准输出；出错时非零退出，原因写到标准错误。
- 环境里有 python3（标准库）和 node，可以访问外网。
- 每次运行都要用户确认；脚本在隔离的执行环境里运行。

## 环境变量（metadata.env）

```yaml
metadata:
  env: "FX_API_KEY, MAPS_API_KEY"
```

- 变量名只能用大写字母、数字、下划线，不以数字开头，最长 64 个字符，每个技能最多 20 个。
- 不能声明系统变量：`PATH`、`HOME`、`USER`、`SHELL`、`LANG`、`TZ`、`NODE_OPTIONS`、`PYTHONPATH`、`SKILL_NAME` 等，以及 `LD_`、`DYLD_`、`LC_`、`BASH_` 开头的。
- 值在技能详情的 **环境变量** 里填：**工作空间共用**（所有者填）或 **只给自己**（执行时优先用自己的）。单个值最长 32,000 个字符，加密保存，任何接口都不返回值。
- 只在运行 **这个技能** 的脚本时交给脚本；第一次交给脚本前会出确认卡，技能换了脚本或多了变量会再问。

## 上传与校验

| 检查 | 上限 / 规则 |
|---|---|
| 上传格式 | 单个 `SKILL.md`，或 ZIP（里面只能有一个 `SKILL.md`） |
| ZIP 大小 | 4 MB |
| 文件 | 最多 80 个，单个不超过 1 MB；`SKILL.md` 不超过 120 KB，必须是 UTF-8 |
| 路径 | 只能是技能目录里的相对路径，不能有 `..`、绝对路径 |
| 同名 | 已有同名技能时上传会被拒绝；在对话里让 Kumi 更新会保留版本历史 |

## 相关文章

- [快速开始：10 分钟写一个带脚本的技能](/zh/dev/skill-quickstart/)
- [技能是什么、什么时候用](/zh/skills/what-are-skills/)
