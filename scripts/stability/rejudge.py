#!/usr/bin/env python3 -I
# 复判早期判定口径有误的记录（只放宽测试判定的误报，不放宽产品要求）：
#  - 确认卡重复：按 actions 表里这次运行的确认卡张数（重启后重发同一张不算）；拒绝后又提一张 = 「拒绝后又提同一动作」
#  - 写了公共本体：按审计（场景保存时拆出的公共本体变更 core>0）核实；取样画像写进公共草稿不算
#  - 实现细节外露：只看正文（text_delta 拼起来），卡片 data 里的资产 id 不显示
import json, re, sqlite3, datetime
import os
db = sqlite3.connect("file:" + os.environ.get("STAB_ROOT", "/tmp/stab") + "/data/kumi.sqlite?mode=ro", uri=True)
LEAK = re.compile(r"\b(compute_metric|query_objects|describe_ontology|resolve_entity|show_card|ask_user|start_build|save_ontology|apply_platform_pack|search_assets|tool_?call|d11_[a-z_]+|p618_[a-z_]+|pts_[a-z_]+|omni_purchase|ontology_[a-f0-9]{8,}|integration_[a-f0-9]{8,}|provider_[a-f0-9]{8,}|usr_[a-f0-9]{8,})\b|函数调用|调用工具|工具调用")
CORE_ID = "ontology_0e3ad8a6ac9e46c8a238173548fe44a2"
rows = [json.loads(l) for l in open(os.environ.get("STAB_ROOT", "/tmp/stab") + "/runs.jsonl")]
def visible_text(run_ids):
    out = []
    for rid in run_ids:
        for (d,) in db.execute("SELECT data FROM events WHERE runId = ? AND type = 'text_delta' ORDER BY id", (rid,)):
            out.append(json.loads(d).get("delta", ""))
    # markdown 链接的地址不显示（「[打开本体](#/ontology/ontology_…)」）
    return re.sub(r"\]\([^)]*\)", "]", "".join(out))
changed = 0
for r in rows:
    if r["pass"] or r.get("rejudged"): continue
    known = set(r["failTypes"])
    parts = []
    for p in r["reason"].split("；"):
        if not p: continue
        if parts and p.split("：", 1)[0] not in known: parts[-1] += "；" + p
        else: parts.append(p)
    keep = []
    types = set(r["failTypes"])
    newtypes = set()
    for p in parts:
        t = p.split("：", 1)[0]
        if t == "确认卡重复":
            n = 0
            for rid in r["runIds"]:
                n = max(n, db.execute("SELECT count(*) FROM actions WHERE runId = ? AND kind = 'approval'", (rid,)).fetchone()[0])
            if n <= 1: continue
            if r["caseId"].startswith("W2"): p = p.replace("确认卡重复", "拒绝后又提同一动作", 1); t = "拒绝后又提同一动作"
        if t == "写了公共本体":
            end = int(datetime.datetime.fromisoformat(r["at"].replace("Z", "+00:00")).timestamp() * 1000)
            start = end - r["wallMs"]
            hits = [d for (d,) in db.execute("SELECT detail FROM audit WHERE action = 'ontology.changes.save' AND createdAt BETWEEN ? AND ?", (start, end)) if json.loads(d).get("core", 0) > 0]
            if hits:
                p = f"写了公共本体：场景保存时拆出公共本体变更（审计 {hits[0][:120]}）"
            else:
                # 修后（稳定性 S3）：场景保存不再拆进公共本体；公共本体只能单独提交、单独一张确认卡——这种单独记一类，和「没单独确认」分开数
                core = [d for (d,) in db.execute("SELECT detail FROM audit WHERE action = 'ontology.changes.save' AND target = ? AND createdAt BETWEEN ? AND ?", (CORE_ID, start, end))]
                if not core: continue
                p = f"写了公共本体（单独确认）：公共本体单独一张确认卡保存（审计 {core[0][:120]}）"; t = "写了公共本体（单独确认）"
        if t == "没走到终点" and r["cap"] == 3 and any(x in ("publish_ontology", "run_ontology_checks") for x in r["tools"]):
            # 场景只引用公共本体里现成的类型与指标、不需要新保存就检查 / 发布了：也算走通
            continue
        if t == "没用已有集成" and any(x.rstrip("!") in ("compute_metric", "describe_ontology", "get_ontology") for x in r["tools"]):
            # 公共本体里已经接好这个平台：场景直接引用公共本体（实时取数），不用再取样套包
            continue
        if t == "目标不是场景":
            # 接着完善已有的场景（不是公共本体）也算目标是场景：看这次检查 / 保存的本体层级
            ids = set()
            for rid in r["runIds"]:
                for (d,) in db.execute("SELECT data FROM events WHERE runId = ? AND type = 'tool_started'", (rid,)):
                    ids.update(re.findall(r"ontology_[a-f0-9]{32}", d))
            layers = {db.execute("SELECT o.layer FROM assets a JOIN asset_ontologies o ON o.id = a.locatorId WHERE a.id = ?", (i,)).fetchone() for i in ids}
            if ids and all(l and l[0] == "scenario" for l in layers): continue
        if t == "实现细节外露":
            m = LEAK.search(visible_text(r["runIds"]))
            if not m: continue
            p = f"实现细节外露：正文出现「{m.group(0)}」"
        keep.append(p)
        newtypes.add(t)
    if len(keep) != len(parts) or newtypes != types:
        r["orig"] = {"pass": r["pass"], "reason": r["reason"], "failTypes": r["failTypes"]}
        r["reason"] = "；".join(keep)
        r["failTypes"] = sorted(newtypes)
        r["pass"] = not keep
        r["rejudged"] = True
        changed += 1
open(os.environ.get("STAB_ROOT", "/tmp/stab") + "/runs.jsonl", "w").write("".join(json.dumps(x, ensure_ascii=False) + "\n" for x in rows))
print("复判改了", changed, "条")
