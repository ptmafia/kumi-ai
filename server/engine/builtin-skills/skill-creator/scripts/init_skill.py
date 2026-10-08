#!/usr/bin/env python3
"""初始化一个技能目录：SKILL.md 模板 + scripts/ references/ assets/ 示例。

用法: python3 init_skill.py <技能名> --path <父目录>
技能名: 1-64 位小写字母、数字和单个连字符，例如 sales-weekly-report
"""
import os
import re
import sys

NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")

SKILL_TEMPLATE = """---
name: {name}
description: TODO 写清楚这个技能做什么、什么时候使用（带上用户可能说的关键词）。1-1024 个字符。
---

# {title}

TODO 用一两句话说明这个技能完成什么任务。

## 步骤

TODO 用祈使句写出完成任务的步骤。需要执行脚本时写明命令，例如：

```bash
python3 scripts/example.py <输入文件>
```

## 输出格式

TODO 如果对输出有要求，在这里给出示例。
"""

EXAMPLE_SCRIPT = '''#!/usr/bin/env python3
"""TODO 示例脚本：替换成真正的逻辑，或删除。参数从命令行进，结果打印到 stdout。"""
import sys


def main() -> int:
    if len(sys.argv) < 2:
        print("用法: example.py <输入>", file=sys.stderr)
        return 2
    print(f"收到参数: {sys.argv[1:]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
'''

EXAMPLE_REFERENCE = """# TODO 参考资料示例

把需要反复查阅、但不必每次都加载的知识放在这里（字段说明、接口文档、规范）。
在 SKILL.md 正文里写明什么时候读这个文件。不需要就删除 references/ 目录。
"""

EXAMPLE_ASSET = "TODO 产出里要用到的素材（模板、样例）放在 assets/。不需要就删除 assets/ 目录。\n"


def main() -> int:
    args = sys.argv[1:]
    if not args or args[0].startswith("-"):
        print(__doc__, file=sys.stderr)
        return 2
    name = args[0]
    parent = "."
    if "--path" in args:
        i = args.index("--path")
        if i + 1 >= len(args):
            print("--path 后面要跟父目录", file=sys.stderr)
            return 2
        parent = args[i + 1]
    if not NAME_RE.match(name) or len(name) > 64:
        print(f"技能名不合规: {name}（1-64 位小写字母、数字和单个连字符）", file=sys.stderr)
        return 1
    if name == "skill-creator":
        print("skill-creator 是内置技能名，请换一个", file=sys.stderr)
        return 1
    root = os.path.join(parent, name)
    if os.path.exists(root):
        print(f"目录已存在: {root}", file=sys.stderr)
        return 1
    os.makedirs(os.path.join(root, "scripts"))
    os.makedirs(os.path.join(root, "references"))
    os.makedirs(os.path.join(root, "assets"))
    title = " ".join(w.capitalize() for w in name.split("-"))
    with open(os.path.join(root, "SKILL.md"), "w", encoding="utf-8") as f:
        f.write(SKILL_TEMPLATE.format(name=name, title=title))
    with open(os.path.join(root, "scripts", "example.py"), "w", encoding="utf-8") as f:
        f.write(EXAMPLE_SCRIPT)
    with open(os.path.join(root, "references", "example.md"), "w", encoding="utf-8") as f:
        f.write(EXAMPLE_REFERENCE)
    with open(os.path.join(root, "assets", "README.txt"), "w", encoding="utf-8") as f:
        f.write(EXAMPLE_ASSET)
    print(f"已创建 {root}")
    print("下一步：改写 SKILL.md（填好 name / description / 正文），删掉用不到的示例，")
    print(f"然后运行 validate_skill.py {root}，通过后调用 create_skill(source_dir=\"{root}\")。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
