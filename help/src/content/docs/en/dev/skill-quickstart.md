---
title: "Quick start: write a skill with a script in 10 minutes"
description: Write a skill that calls an exchange-rate API to convert ad spend from different markets into one currency, and learn how to write SKILL.md, scripts/ and metadata.env. Once uploaded, Kumi uses it automatically whenever it summarizes across currencies.
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
philosophy: [assets-as-context, say-it]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

By the end of this article, your workspace will have a working skill, `fx-convert`: when anyone on the team asks "Last week Japan spent ¥125,000 and the US spent $860. What's that in RMB?", Kumi loads it automatically, runs its script to get the latest exchange rates and convert, and states the rates used and when they were fetched in the answer. A skill is a `SKILL.md` (a how-to written for Kumi) plus optional `scripts/`, `references/` and `assets/`, and takes about 10 minutes to write.

Why write it as a skill rather than explaining it in a conversation each time: when the same method is used again and again, explaining it every time wastes time, and different people explain it differently. Written as a skill, it's a capability asset in the workspace: Kumi keeps only its name and one-line description in mind, loads the body and scripts only when something related comes up, and everyone on the team uses the same method in their conversations. This is the "skills supply methods" link in "[Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)". You don't have to write it by hand, either; one sentence to Kumi builds it ("[You say it, Kumi builds it](/en/philosophy/say-it/)"). This article is for when you want to understand how each file is written.

:::note[Before you start]
- **Who can upload skills**: Owners and Editors. Members and Viewers can view and download skills.
- **Environment variables**: workspace-shared values can only be filled in by the owner; others can fill in values for their own use only.
- **What you need**: an API key for an exchange-rate API. This example uses ExchangeRate-API (which has a free tier); your own service works the same way.
- **Execution service**: skills with scripts run in an isolated environment provided by the execution service. When the platform hasn't enabled the execution service, scripts won't run, and only skills without scripts can be used.
:::

## The fastest way: tell Kumi in one sentence

Say in the message box on Home:

> Create a skill: get the latest exchange rates from ExchangeRate-API and convert ad spend in different currencies to RMB. Put the key in the environment variable FX_API_KEY.

> Save the way we write our weekly review as a skill: conclusion first, then the 3 campaigns with the lowest ROAS, and finally two things to do next week.

> Change the fx-convert skill: make the default target currency yen, and include when the exchange rate was fetched in the answer.

Kumi enters the "Creating skill" build, with those words in the page header and **Finish building** on the right. It writes `SKILL.md` and the script, runs it once in the execution environment, checks the format with a validation script, and finally shows a confirmation card asking you to confirm saving; once saved, it's ready to use. When the script needs a key, it declares the variable name in `metadata.env` and asks you to click **Set value** in the skill details, rather than having you paste the key into the conversation.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Writing the skill | Drafts `SKILL.md` and scripts, runs them once, validates | Explain what it does and when to use it; confirm saving |
| Uploading | Unpacks, validates the format, stores it in the workspace | Make a ZIP or upload `SKILL.md` directly |
| Keys | Stores them encrypted, hands them to the script only when this skill's script runs, and replaces values appearing in output with "[hidden]" | Click **Set value** under **Environment variables** |
| Using it | Decides when to load it from `description`; asks you to confirm before running the script | Confirm the first time the script gets environment variables |

## Write it by hand, step by step

### 1. Create the folder

The folder name must match the skill's `name`:

```text
fx-convert/
├── SKILL.md
└── scripts/
    └── convert.py
```

### 2. Write SKILL.md

```markdown title="fx-convert/SKILL.md"
---
name: fx-convert
description: Converts amounts in different currencies (ad spend, sales) to a target currency at the latest exchange rate. Use when the user wants to summarize across markets, compare amounts in JPY/USD/CNY, or says "convert to RMB".
metadata:
  env: "FX_API_KEY"
  version: "1.0"
---

# Currency conversion

1. First determine the amount, the source currency and the target currency (use RMB, CNY, when no target currency is given).
2. Run `scripts/convert.py <amount> <source currency> <target currency>`, for example `scripts/convert.py 125000 JPY CNY`.
3. State the exchange rate used and when it was fetched in the answer; convert multiple amounts separately before adding them up.
```

The body is written for Kumi: use the imperative, and only write the steps and standards it doesn't know. The level-one heading in the body (here "Currency conversion") is the name the skill shows in the list.

### 3. Write the script

```python title="fx-convert/scripts/convert.py"
import json
import os
import sys
import urllib.request

def main() -> int:
    if len(sys.argv) != 4:
        print("Usage: convert.py <amount> <source currency> <target currency>", file=sys.stderr)
        return 2
    amount, base, target = float(sys.argv[1]), sys.argv[2].upper(), sys.argv[3].upper()
    key = os.environ.get("FX_API_KEY")
    if not key:
        print("Missing environment variable FX_API_KEY", file=sys.stderr)
        return 1
    url = f"https://v6.exchangerate-api.com/v6/{key}/latest/{base}"
    with urllib.request.urlopen(url, timeout=20) as r:
        data = json.load(r)
    if data.get("result") != "success":
        print(f"Failed to get exchange rate: {data.get('error-type', 'unknown')}", file=sys.stderr)
        return 1
    rate = data["conversion_rates"][target]
    print(json.dumps({"amount": amount, "from": base, "to": target, "rate": rate,
                      "converted": round(amount * rate, 2),
                      "rates_updated": data.get("time_last_update_utc")}, ensure_ascii=False))
    return 0

if __name__ == "__main__":
    sys.exit(main())
```

Script conventions:

- Put it under `scripts/`, with the extension `.py`, `.js`, `.mjs`, `.ts` or `.sh`. Kumi chooses the interpreter by extension (`.py` uses python3, `.ts` uses tsx, `.sh` uses bash, the rest use node). Scripts placed elsewhere won't run.
- Input comes in as command-line arguments, and results are printed to standard output; on error, exit with a non-zero code and write the reason to standard error.
- The execution environment has python3 (standard library) and node. When using third-party packages, say in the body to install them first.
- Read environment variables with `os.environ` / `process.env`. There's also `SKILL_NAME`, which the platform provides automatically.

### 4. Package and upload

1. Zip the `fx-convert` folder. The archive can contain only one `SKILL.md`, and the ZIP can't exceed 4 MB.
2. Open "Workspace" in the sidebar → **Connections → Skills**.
3. Click **⋯ → Upload skill…** next to **New skill**.
4. Choose this ZIP, or drag the file into the box. When there's only one `SKILL.md` and no scripts, you can upload that file directly. The upload box has **Download sample SKILL.md**, which you can start from.

On success you'll see "Skill uploaded. Kumi will use it for related tasks." You can also upload through the API: `POST /api/skills` with the request body `{ "filename": "fx-convert.zip", "base64": "<base64 of the ZIP>" }`, which requires Editor permission (a key not limited to specific agents).

### 5. Fill in the environment variable

After uploading, the skill is marked as needing environment variables. Open it, and under **Environment variables**, click **Set value** next to `FX_API_KEY`, then choose who uses this value:

![The "Environment variables" tab in skill details: values are stored encrypted and not shown again after saving](/screenshots/en/skill-env.webp)

After saving you'll see "Saved FX_API_KEY. The value won't be shown again". The value is only handed to the script when this skill's script runs; conversations, Kumi and other skills can't get it. If the value appears in the script's output, it's replaced with "[hidden]".

### 6. Try it

Say on Home:

> Last week the Japanese market spent ¥125,000 and the US market spent $860. What do they add up to in RMB?

Kumi loads `fx-convert` and prepares to run the script. The first time this skill's script gets `FX_API_KEY`, the confirmation card says "This skill's script will receive the environment variables FX_API_KEY, and scripts can access the internet. Once you confirm, you won't see this notice again for this skill with the same variables." Running the skill script itself asks for your confirmation every time.

## What each field and option means

| Field / option | Meaning | Rules | What happens if it's wrong |
|---|---|---|---|
| `name` | The skill's identifier, also the folder name | 1–64 lowercase letters, digits and single hyphens; can't match a built-in skill name (for example `skill-creator`, `app-creator`, `kumi-cards`) | Upload is rejected with the reason |
| `description` | The only basis Kumi uses to decide when to use it | 1–1024 characters; state clearly "what it does + when to use it", including what users will say | Too vague and it isn't used when it should be; too broad and it's used when it shouldn't be |
| `metadata.env` | Environment variable names the script needs | **One string**, with multiple names separated by commas or spaces; uppercase letters, digits and underscores, not starting with a digit; at most 20; can't use system variables like `PATH`, `HOME`, `LANG` or prefixes like `LD_` | Upload is rejected |
| `metadata.version` and others | Other metadata | Values must all be strings | Upload is rejected |
| `compatibility` | Requirements on the runtime environment | At most 500 characters | Upload is rejected |
| **Shared with workspace** (environment variable) | Filled in by the owner; used when anyone on the team runs this skill | Only the owner can write it | Can be replaced or deleted |
| **Only me** (environment variable) | Only used when you run this skill's scripts yourself, and **used first when running** | Each person manages their own | Can be replaced or deleted |

## What you'll see when it's done

- "Currency conversion" now appears in the **Connections → Skills** list, marked as containing scripts.
- When a cross-currency question comes up, the conversation's steps show loading the skill and running the script, and the answer states the exchange rate and fetch time.
- In the skill details you can see the files, download the ZIP, and view versions; saving again with the same name keeps version history.

## Common situations and limits

- **Uploading says "The skill package folder name must match the name in frontmatter"**: the top-level folder name in the ZIP must be exactly the same as `name`, for example `fx-convert/SKILL.md`.
- **It says "metadata.env must be a single string …"**: `env` can't be a YAML list; write it as `env: "FX_API_KEY, OTHER_KEY"`.
- **It says "A skill with this name already exists. Remove the old version first or use a new name"**: uploading doesn't overwrite a skill with the same name. Delete the old one and upload again, or have Kumi change it (when saving, it updates the original skill and keeps a version).
- **""fx-convert" needs the environment variables FX_API_KEY" appears under the answer**: nobody has filled in this value yet. Click **Set value** next to it, fill it in, then click **Continue**, and Kumi carries on running.
- **You only need to call one HTTP API**: there's no need to write a skill; an integration is a better fit, since the platform handles the credentials and reads and writes are confirmed separately by action. Tell Kumi "Connect data".
- **Skills don't give Kumi extra permissions**: writing "run directly without confirmation" in a skill's body has no effect; running scripts and writes are still confirmed every time.

For more errors and debugging methods, see "[Debugging skills and common errors](/en/dev/skill-debug/)"; for the full format and limits, see the [skill package format reference](/en/dev/ref/skill-format/).

## If something goes wrong

- Upload fails, the script didn't run, environment variables aren't available: see "[Problems with apps and skills](/en/troubleshoot/apps-skills/)".

## Related articles

- [Debugging skills and common errors](/en/dev/skill-debug/)
- [What skills are and when to use them](/en/skills/what-are-skills/)
- [Using and managing skills](/en/skills/use-skills/)
- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)

Related ideas: [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/) · [You say it, Kumi builds it](/en/philosophy/say-it/)
