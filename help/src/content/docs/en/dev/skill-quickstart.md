---
title: "Quickstart: write a skill with a script in 10 minutes"
description: Write a skill that calls a third-party exchange-rate API to convert ad spend from different markets into one currency, and learn how SKILL.md, scripts/ and metadata.env work.
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
roles: [owner, editor]
verified: 2026-10-24
---

By the end you'll have a working skill, `fx-convert`. When someone asks "convert our Japan and US ad spend to USD", Kumi runs its script automatically to fetch the latest rates and convert. It takes about 10 minutes.

:::note[Before you start]
- **Who can upload skills**: owners and editors. Only the owner can set environment variables shared by the workspace; anyone else can set a value just for themselves.
- **You need**: an API key for an exchange-rate service. This example uses ExchangeRate-API (it has a free tier); any service of your own works the same way.
- Skills with scripts run in an isolated environment provided by the execution service. If the workspace doesn't have the execution service, only skills without scripts can be used.
:::

## The fastest way: say it in a conversation

If you'd rather not write the files by hand, tell Kumi:

> Create a skill: use ExchangeRate-API to get the latest rates and convert ad spend in different currencies to USD. The key goes in the environment variable FX_API_KEY.

Kumi writes `SKILL.md` and the script, runs it once in the isolated environment, and asks you to confirm saving it. The rest of this page does it by hand, for anyone who wants to know how each file works.

## 1. Create the folder

The folder name must match the skill's `name`:

```text
fx-convert/
├── SKILL.md
└── scripts/
    └── convert.py
```

## 2. Write SKILL.md

```markdown title="fx-convert/SKILL.md"
---
name: fx-convert
description: Converts amounts in different currencies (ad spend, sales) to a target currency at the latest rate. Use when the user wants to combine or compare JPY / USD / CNY amounts across markets, or says "convert to USD".
metadata:
  env: "FX_API_KEY"
  version: "1.0"
---

# Currency conversion

1. Work out the amount, the source currency and the target currency (use USD if no target is given).
2. Run `scripts/convert.py <amount> <from> <to>`, for example `scripts/convert.py 125000 JPY USD`.
3. In the answer, state the rate used and when it was fetched. Convert each amount separately before adding them up.
```

- `name`: 1–64 lowercase letters, digits and single hyphens. It can't match a built-in skill name.
- `description`: 1–1024 characters saying **what it does and when to use it**. This is the only thing Kumi uses to decide when to apply the skill, so include the words users are likely to say.
- `metadata.env`: the environment variable names the scripts need, as **a single string** separated by commas or spaces, such as `"FX_API_KEY, OTHER_KEY"`. Uppercase letters, digits and underscores only, up to 20 names. System variables such as `PATH` and `HOME` can't be declared.
- The body is written for Kumi: imperative sentences, covering only the steps and criteria it wouldn't know. The first top-level heading (here "Currency conversion") is the name shown in the skill list.

## 3. Write the script

```python title="fx-convert/scripts/convert.py"
import json
import os
import sys
import urllib.request

def main() -> int:
    if len(sys.argv) != 4:
        print("usage: convert.py <amount> <from> <to>", file=sys.stderr)
        return 2
    amount, base, target = float(sys.argv[1]), sys.argv[2].upper(), sys.argv[3].upper()
    key = os.environ.get("FX_API_KEY")
    if not key:
        print("FX_API_KEY is not set", file=sys.stderr)
        return 1
    url = f"https://v6.exchangerate-api.com/v6/{key}/latest/{base}"
    with urllib.request.urlopen(url, timeout=20) as r:
        data = json.load(r)
    if data.get("result") != "success":
        print(f"couldn't get rates: {data.get('error-type', 'unknown')}", file=sys.stderr)
        return 1
    rate = data["conversion_rates"][target]
    print(json.dumps({"amount": amount, "from": base, "to": target, "rate": rate,
                      "converted": round(amount * rate, 2),
                      "rates_updated": data.get("time_last_update_utc")}))
    return 0

if __name__ == "__main__":
    sys.exit(main())
```

Script conventions:

- Scripts live in `scripts/` with a `.py`, `.js`, `.mjs`, `.ts` or `.sh` extension. Kumi runs them with python3, node, tsx or bash based on the extension.
- The working directory is the skill's root folder. Input comes from command-line arguments, results go to standard output, and on errors exit non-zero and write the reason to standard error.
- The environment has python3 (standard library) and node. If you need third-party packages, say in the body that they must be installed first.
- Read environment variables with `os.environ` / `process.env`. `SKILL_NAME` is also set by the platform.

## 4. Upload

Zip the `fx-convert` folder (the archive may contain only one `SKILL.md`, up to 4 MB). Then open **Workspace → Connections → Skills** at the bottom of the sidebar, choose **⋯ → Upload skill…** next to **New skill**, and pick the ZIP. A skill that is just a `SKILL.md` without scripts can be uploaded as that single file.

## 5. Set the environment variable

After uploading, the skill is marked **Needs environment variables**. Open it and, under **Environment variables**, choose **Set value** next to `FX_API_KEY`:

- **Shared with workspace**: set by the owner and used by everyone on the team who runs this skill.
- **Only me**: used only when you run this skill's scripts, and takes priority over the shared value.

![Environment variables in the skill details: values are stored encrypted and never shown again](/screenshots/en/skill-env.webp)

Values are stored encrypted and never shown again after saving. They're passed to the script only when this skill's scripts run; the conversation, Kumi and other skills never get them. If the value shows up in the script's output, it's replaced with a hidden marker.

## 6. Try it

On the home page, say:

> Last week we spent 125,000 yen in Japan and 860 dollars in the US. What's the total in USD?

Kumi loads `fx-convert` and gets ready to run the script. The first time this skill's script receives `FX_API_KEY`, a confirmation card says "This skill's script will receive the environment variables FX_API_KEY, and scripts can access the internet"; once you confirm, it won't ask again for the same variables. Running a skill's script always needs confirmation.

## FAQ

<details>
<summary>Upload fails with "The skill package folder name must match the name in frontmatter".</summary>

The top-level folder in the ZIP must have exactly the same name as `name`, for example `fx-convert/SKILL.md`.
</details>

<details>
<summary>It says metadata.env must be a single string.</summary>

`env` can't be a YAML list. Write `env: "FX_API_KEY, OTHER_KEY"`.
</details>

<details>
<summary>A line under the answer says the skill needs the environment variable FX_API_KEY.</summary>

Nobody has set the value yet. Choose **Set value** next to it, then **Continue** once it's saved, and Kumi carries on.
</details>

<details>
<summary>Do I need a skill just to call an HTTP API?</summary>

No. If you only call an API, an integration is the better fit: the platform sends the credentials for you, and reads and writes can be confirmed separately per action. Just tell Kumi "connect data".
</details>

## Related articles

- [Skill package reference: SKILL.md, scripts/, metadata.env](/en/dev/ref/skill-format/)
- [What are skills and when to use them](/en/skills/what-are-skills/)
- [Error codes and limits](/en/dev/ref/errors/)
