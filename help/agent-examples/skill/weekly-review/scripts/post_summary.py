"""把周报摘要发到团队群：python3 post_summary.py "<摘要>"（需要环境变量 SLACK_WEBHOOK_URL）。"""
import json
import os
import sys
import urllib.request


def main() -> int:
    url = os.environ.get("SLACK_WEBHOOK_URL")
    if not url:
        print("缺少环境变量 SLACK_WEBHOOK_URL：在技能的「环境变量」里填写")
        return 1
    text = " ".join(sys.argv[1:]) or "（没有摘要）"
    req = urllib.request.Request(url, data=json.dumps({"text": text}).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as r:
        print(r.status)
    return 0


if __name__ == "__main__":
    sys.exit(main())
