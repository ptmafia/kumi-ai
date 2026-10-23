#!/usr/bin/env python3
"""校验一个技能目录是否能被平台接受（与服务端 parseSkill / unpackSkill 的规则一致），并提示常见问题。

用法: python3 validate_skill.py <技能目录>
退出码: 0 通过；1 有错误；2 用法错误
"""
import os
import re
import sys

NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
SKIP_DIRS = {"__pycache__", "node_modules", ".git"}
MAX_FILES = 80
MAX_FILE = 1024 * 1024
MAX_TOTAL = 8 * 1024 * 1024
MAX_SKILL_MD = 120_000
ENV_NAME_RE = re.compile(r"^[A-Z_][A-Z0-9_]*$")
# 与平台 shared/skill-env.ts 一致：系统变量不能声明
ENV_RESERVED = {"PATH", "HOME", "USER", "LOGNAME", "SHELL", "PWD", "OLDPWD", "SHLVL", "HOSTNAME", "TERM", "TMPDIR", "TMP", "TEMP", "LANG", "LANGUAGE", "TZ", "IFS", "ENV", "MAIL", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "SKILL_NAME"}
ENV_RESERVED_PREFIX = ("LD_", "DYLD_", "LC_", "BASH_")


def check_env(meta, errors):
    """metadata.env：一个字符串，变量名用逗号或空格分开（脚本要的 API Key 等，值由用户在技能的「环境变量」里填）"""
    lines = meta.get("metadata.", [])
    for i, line in enumerate(lines):
        if not line.startswith("env:"):
            continue
        value = line[4:].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if not value or value.startswith("["):
            errors.append('metadata.env 要写成一个字符串，例如 env: "OPENAI_API_KEY, SERPAPI_KEY"（不要写成列表）')
            return
        names = [n for n in re.split(r"[\s,]+", value) if n]
        for n in names:
            if len(n) > 64 or not ENV_NAME_RE.match(n):
                errors.append(f"环境变量名不合规: {n!r}（大写字母、数字、下划线，不以数字开头）")
            elif n in ENV_RESERVED or n.startswith(ENV_RESERVED_PREFIX):
                errors.append(f"{n} 是系统变量，技能不能声明")
        if len(set(names)) > 20:
            errors.append("一个技能最多声明 20 个环境变量")


def parse_frontmatter(text):
    text = text.lstrip("﻿").replace("\r\n", "\n")
    m = re.match(r"^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$", text)
    if not m:
        return None, None
    meta = {}
    current = None
    for line in m.group(1).split("\n"):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith((" ", "\t")) and current:
            meta.setdefault(current + ".", []).append(line.strip())
            continue
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        current = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        meta[current] = value
    return meta, m.group(2)


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    root = sys.argv[1].rstrip("/")
    errors, warnings = [], []
    skill_md = os.path.join(root, "SKILL.md")
    if not os.path.isfile(skill_md):
        print(f"错误: 找不到 {skill_md}", file=sys.stderr)
        return 1
    with open(skill_md, "rb") as f:
        raw = f.read()
    if len(raw) > MAX_SKILL_MD:
        errors.append("SKILL.md 超过 120 KB，请把参考资料拆到 references/")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        print("错误: SKILL.md 必须是 UTF-8 编码", file=sys.stderr)
        return 1
    meta, body = parse_frontmatter(text)
    if meta is None:
        errors.append("SKILL.md 需要以 YAML frontmatter（--- 包起来）开头")
    else:
        name = meta.get("name", "")
        desc = meta.get("description", "")
        if not NAME_RE.match(name) or len(name) > 64:
            errors.append(f"name 不合规: {name!r}（1-64 位小写字母、数字和单个连字符）")
        if name == "skill-creator":
            errors.append("skill-creator 是内置技能名，请换一个")
        if name and os.path.basename(root) != name:
            errors.append(f"目录名 {os.path.basename(root)!r} 必须与 name {name!r} 一致")
        if not desc.strip():
            errors.append("description 不能为空")
        elif len(desc) > 1024:
            errors.append("description 不能超过 1024 个字符")
        elif len(desc) < 30:
            warnings.append("description 偏短：写清楚做什么 + 什么时候用，带上用户可能说的关键词")
        if "TODO" in desc:
            errors.append("description 里还有 TODO")
        check_env(meta, errors)
        if not (body or "").strip():
            errors.append("SKILL.md 正文不能为空")
        if "TODO" in (body or ""):
            errors.append("SKILL.md 正文里还有 TODO，写完再保存")
        if body and body.count("\n") > 500:
            warnings.append("SKILL.md 正文超过 500 行，考虑拆到 references/")
    count, total = 0, 0
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for fn in filenames:
            if fn.startswith("."):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, root)
            size = os.path.getsize(path)
            count += 1
            total += size
            if size > MAX_FILE:
                errors.append(f"{rel} 超过 1 MB")
            if rel.endswith((".py", ".js", ".mjs", ".ts", ".sh", ".md")):
                try:
                    with open(path, encoding="utf-8") as f:
                        if "TODO" in f.read() and rel != "SKILL.md":
                            warnings.append(f"{rel} 里还有 TODO（示例文件用不到就删掉）")
                except UnicodeDecodeError:
                    pass
    if count > MAX_FILES:
        errors.append(f"文件数 {count} 超过上限 {MAX_FILES}")
    if total > MAX_TOTAL:
        errors.append("文件合计超过 8 MB")
    for w in warnings:
        print(f"提示: {w}")
    for e in errors:
        print(f"错误: {e}", file=sys.stderr)
    if errors:
        return 1
    print(f"通过: {root}（{count} 个文件，{total} 字节）。可以调用 create_skill(source_dir=\"{root}\") 保存。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
