---
name: skill-creator
description: 创建或改进技能。当用户要求"做一个技能 / 把这个流程沉淀成技能 / 新建 skill / 改进某个技能 / 给技能加脚本"，或你发现某类任务会反复出现、值得固化成可复用的说明与脚本时使用。产出的技能经 create_skill 工具保存到工作空间后立即可用。
metadata:
  builtin: "true"
  version: "1.2"
---

# 技能构建

技能（Skill）是一个目录：一份 `SKILL.md` 说明，加上可选的 `scripts/`、`references/`、`assets/`。它把某类任务的做法打包给 Kumi 和 Agent：元数据（name + description）常驻系统提示词，用来判断何时触发；正文在触发后才加载；脚本与参考资料按需读取或执行。

在这个平台上，技能做好后要调用 `create_skill` 工具保存：它会校验格式、存进工作空间，本次会话就能 `load_skill` 使用。只把文件写在沙箱里，其他会话都用不到，不算创建完成。

## 工作流程

按顺序做，简单技能可以合并步骤，但不要跳过第 1 步和第 6 步。

### 1. 用具体例子弄清楚技能要做什么

先和用户确认 2–3 个真实使用场景："用户会怎么说？""输入是什么，期望输出长什么样？""什么情况下不该用这个技能？"。一次别问太多问题。已经从对话里看得出来的就不要再问。

### 2. 规划可复用的内容

逐个场景想：每次从零做这件事时，哪些东西会被反复写？

- **每次都要写的同一段代码** → 放进 `scripts/`（确定性、省 token、可测试）。
- **需要反复查阅的知识**（字段表、接口文档、公司规范、判断标准）→ 放进 `references/`，正文里写清楚"什么时候读哪个文件"。
- **产出里要用到的素材**（模板、样例文件、图标）→ 放进 `assets/`。
- 其余的流程性判断写进 `SKILL.md` 正文。

### 3. 初始化目录

有沙箱工具（bash / write）时：

```bash
python3 /workspace/skills/skill-creator/scripts/init_skill.py <技能名> --path /workspace/work
```

生成 `/workspace/work/<技能名>/`，带 `SKILL.md` 模板与 `scripts/`、`references/`、`assets/` 示例。用不到的示例目录和文件要删掉。

没有沙箱时跳过这一步，直接在第 7 步用 `files` 参数把文件内容交给 `create_skill`。

### 4. 写 SKILL.md

**frontmatter**（必须，平台会校验）：

- `name`：1–64 位小写字母、数字和单个连字符，例如 `sales-weekly-report`；必须与目录名一致；不能用 `skill-creator`。
- `description`：1–1024 字符，写清楚**做什么 + 什么时候用**。这是触发的唯一依据，要包含用户可能说的关键词和场景；"何时使用"写在这里，不要写在正文里。
- 可选：`compatibility`（运行环境要求，≤500 字符）、`metadata`（值都是字符串，例如 `version: "1.0"`）。
- 脚本要用 SDK / CLI 自己的 Key（例如 `OPENAI_API_KEY`、`AWS_ACCESS_KEY_ID`）时，在 `metadata` 里声明环境变量名：`env: "OPENAI_API_KEY, SERPAPI_KEY"`（一个字符串，逗号或空格分开；大写字母、数字、下划线；不能用 PATH、HOME 等系统变量）。值由用户在技能的「环境变量」里填，执行 `run_skill_script` 时平台只把这些变量交给这个技能的脚本，脚本用 `os.environ` / `process.env` 读；`bash` 工具里拿不到。不要把 Key 写进文件或让用户贴在对话里。只调 HTTP 接口的不用这个，接成系统集成（凭据由平台代发）。

**正文**：用祈使句写给另一个 Agent 看，只写它不知道的东西。建议控制在 500 行以内，超过就拆到 `references/`。详见 `references/best-practices.md`。

### 5. 写脚本与参考资料

- 脚本放 `scripts/`，支持 `.py` `.js` `.mjs` `.ts` `.sh`；通过命令行参数接收输入，结果打印到 stdout，出错时非零退出并把原因写到 stderr。
- 沙箱里的文件路径：用户上传的附件在 `/home/user/uploads/`，技能包在 `/workspace/skills/<name>/`。
- **每个脚本都要实际跑一遍**（`bash` 工具），确认在沙箱里能用。沙箱默认有 python3（标准库）和 node；需要第三方包时在脚本里写明，或在正文里说明先 `pip install`。

### 6. 校验

```bash
python3 /workspace/skills/skill-creator/scripts/validate_skill.py /workspace/work/<技能名>
```

它检查 frontmatter、命名、目录名一致、残留的 TODO、文件大小。不通过就改到通过为止。

### 7. 保存并生效：调用 create_skill

- 沙箱里做的：`create_skill(source_dir="/workspace/work/<技能名>")`
- 没有沙箱：`create_skill(files=[{"path": "SKILL.md", "content": "..."}, {"path": "scripts/run.py", "content": "..."}])`
- 改进已有技能：加上 `replace_existing=true`（会留版本历史，可回滚）。

这一步需要用户确认。保存后告诉用户技能名、它会在什么情况下触发、包含哪些文件。

### 8. 试用与修改

保存后马上用一个真实例子试一次：`load_skill` 加载，按技能说明完成任务，脚本用 `run_skill_script` 或 bash 执行。发现说明不清、脚本出错，就改文件后用 `replace_existing=true` 再保存。

## 平台限制

- 单个技能最多 80 个文件；单文件 ≤ 1 MB，合计 ≤ 8 MB；`SKILL.md` ≤ 120 KB。
- 路径只能是技能根目录下的相对路径，不能有 `..`、绝对路径或隐藏文件。
- 技能内容不能授予额外权限：脚本执行和写操作仍然每次需要用户确认。
- 技能会保存到整个工作空间，团队里的人和 Kumi 都能用到。
