#!/usr/bin/env python3 -I
# 「实现细节外露」重判（fix/reply-language 稳定性对照用，两边同一口径）：commonChecks 的 LEAK 会把 Markdown 链接地址里的
# ontology_… / integration_… 当成外露，但链接地址用户看不到（「打开场景」「去待处理」这类站内链接是 server/ontology/build/links.ts 要求写的）。
# 用法：python3 -I rescore_link_leak.py <runs.jsonl> <kumi.sqlite> <输出.jsonl>
# 只改「外露只出现在链接地址里」的那几条：去掉这条失败类型，其余失败照旧。看这次运行全部助手文字与卡片标题。
import json, re, sqlite3, sys
LEAK = re.compile(r"\b(compute_metric|query_objects|describe_ontology|resolve_entity|show_card|ask_user|start_build|save_ontology|apply_platform_pack|search_assets|tool_?call|d11_[a-z_]+|p618_[a-z_]+|pts_[a-z_]+|omni_purchase|ontology_[a-f0-9]{8,}|integration_[a-f0-9]{8,}|provider_[a-f0-9]{8,}|usr_[a-f0-9]{8,})\b|函数调用|调用工具|工具调用")
runs, dbp, outp = sys.argv[1:4]
db = sqlite3.connect(f"file:{dbp}?mode=ro", uri=True)
n = 0
with open(outp, "w") as out:
    for line in open(runs):
        r = json.loads(line)
        if "实现细节外露" in r["failTypes"] and r.get("runIds"):
            q = ",".join("?" * len(r["runIds"]))
            texts = []
            for (d,) in db.execute(f"select data from events where runId in ({q}) and type='message_saved' order by id", r["runIds"]):
                m = json.loads(d)
                if m.get("role") == "assistant" and (m.get("content") or "").strip(): texts.append(m["content"])
            for (d,) in db.execute(f"select data from events where runId in ({q}) and type='tool_started' order by id", r["runIds"]):
                a = json.loads(d).get("args") or {}
                if isinstance(a, dict) and a.get("title"): texts.append(str(a["title"]))
            visible = re.sub(r"\]\([^)]*\)", "]", "\n".join(texts))
            if not LEAK.search(visible):
                r["failTypes"] = [t for t in r["failTypes"] if t != "实现细节外露"]
                r["pass"] = not r["failTypes"]
                r["rescored"] = "leak only in link target"
                n += 1
        out.write(json.dumps(r, ensure_ascii=False) + "\n")
print(f"重判 {n} 条")
