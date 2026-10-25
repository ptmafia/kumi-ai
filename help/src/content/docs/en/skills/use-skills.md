---
title: Use and upload skills, and fill in environment variables
description: Pick a skill in a conversation with / or "+ → Use a skill", have Kumi create one or upload an existing skill package, place scripts according to the scripts/ convention, declare keys in metadata.env, and fill in values with "Set value". The first run with variables asks for your confirmation first.
type: how-to
audience: human
assets: [conversation, skill]
capabilities: [C20, S02, S03]
philosophy: [assets-as-context, one-gate]
roles: [owner, editor, member]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

By the end of this article, your team will have a working skill, such as "Currency conversion": say "Convert last week's Meta spend to yen", and Kumi loads the skill, uses a script to get today's rate from your FX service, does the math and writes it into the answer. The API key the script needs is filled in once by the owner and shared by the whole team, and nobody can see it in conversations.

Skills are part of Kumi's context: they tell Kumi "how this task should be done" (see [Assets are context](/en/philosophy/assets-as-context/)). Skills with scripts also reach into the outside world (accessing the internet, getting keys), so they go through the same gate as any other operation with consequences: running a script asks first, the first time a script gets environment variables it always asks, and key values never pass through the conversation or Kumi (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

:::note[Before you start]
- **Who can do this**: creating, uploading and deleting skills requires Owner or Editor; using skills in conversations and filling in "Only me" environment variables is open to Members and above; "Shared with workspace" values can only be filled in by the owner.
- **What you need**: when a skill has scripts, the platform needs the execution service enabled; otherwise scripts don't run.
- **Plan limits**: there's no limit on the number of skills; running them uses credits.
:::

## The fastest way: tell Kumi in one sentence

> Save the review method we just used as a skill. Use it for every weekly report from now on.

> Create a skill: use a script to call our FX service and convert dollar spend to yen. The API docs are in "FX service notes" in the Library.

> Use the "Weekly review" skill to put together last week's review, Meta only.

The first two put Kumi into "New skill" mode: it clarifies when to use it and what the inputs and outputs are, writes the instructions and script, runs it once in the execution environment and validates the format, then shows a confirmation card "New skill "fx-convert"". After you click **Allow**, the skill appears under "Connections → Skills" and can be used right away in this conversation. The third picks a skill directly.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Write the skill | Writes SKILL.md, scripts and references, actually runs it once, validates | Describe the method and answer its questions |
| Save | Shows a confirmation card stating the number of files; for a same-named skill, "Replaces the skill with the same name (version history is kept)" | Click **Allow** |
| Declare keys | Writes only the variable names in `metadata.env`, never the values | — |
| Missing values | Doesn't run, and offers **Set value** under the answer | Fill in the value and click **Done, continue** |
| First run with variables | Shows a confirmation card stating which variables the script will get | Confirm |
| Run | Runs the script in an isolated environment; key values that appear in the output are shown as "[hidden]" | Read the result |

## Use a skill in a conversation

Kumi decides automatically based on each skill's "when to use it", so most of the time you don't need to pick one. To pick one yourself:

1. Type **/** in the message box; the list has skills and prompt templates. Pick one, or click **+ → Use a skill**.
2. A tag for the skill appears above the message box, with the placeholder "Additional instructions (optional), press Enter to run the skill".
3. Write any additional instructions (for example "Meta only") and press Enter.

## Upload an existing skill package

1. Open **Workspace → Connections** in the sidebar and switch to the **Skills** tab.
2. Click **⋯ → Upload skill…** next to **New skill** (when there are no skills yet, the empty page also has **Upload skill**).
3. Drag in a `SKILL.md` or ZIP, or click to choose one. If you're unsure of the format, click **Download sample SKILL.md**.
4. Click **Upload skill**. On success: "Skill uploaded. Kumi will use it for related tasks."

<!-- shot: skill-upload | The "Upload skill" dialog: drop zone "SKILL.md or ZIP · up to 4 MB", format notes, Download sample SKILL.md -->

Checks on upload (also listed in the dialog):

| Check | Rule |
|---|---|
| File | `SKILL.md` (.md) or ZIP (.zip); uploaded file up to 4 MB |
| After unzipping | Each file up to 1 MB, the whole package up to 8 MB, at most 80 files |
| SKILL.md | Exactly one, up to 120 KB, UTF-8 encoded, starting with YAML frontmatter |
| name | 1–64 lowercase letters, digits and single hyphens; the folder name in the ZIP must match it; can't be a built-in skill name |
| description | 1–1024 characters; state clearly "what it does + when to use it", since Kumi relies on this alone to decide whether to use it |
| Paths | All files inside the skill's root folder; no `..` or absolute paths |
| Same name | Uploading can't overwrite a skill with the same name: first unbind it from the agents that use it, delete the old skill, then upload again. To keep version history, ask Kumi to update it in a conversation instead |

## How to place scripts in scripts/

A skill package is a folder:

```text
fx-convert/
├── SKILL.md          Required: frontmatter + body
├── scripts/          Scripts to run
│   └── convert.py
├── references/       Material read only when needed
└── assets/           Templates and samples used in the output
```

- **Only files under `scripts/` are run**, supporting `.py` (python3), `.js` / `.mjs` (node), `.ts`, and `.sh` (bash). Scripts placed elsewhere won't run; if a path is wrong, Kumi notices and fixes it before showing the confirmation card.
- **Input comes in as command-line arguments, results are printed to standard output**; on error, exit with a non-zero code and write the reason to standard error. Kumi gets the exit code and output (long output is truncated).
- **The working directory is the skill's root folder**, so scripts can read `references/` and `assets/` in the same skill.
- **The environment has python3 (standard library) and node, and can access the internet**; if third-party packages are needed, say how to install them in the body.
- Each run happens in a fresh temporary directory, with no files left from the previous run; attachments uploaded in the conversation can be read in the execution environment.
- The platform injects `SKILL_NAME` (the skill name) when the script runs, and it can't be overridden.

## Declare keys with metadata.env

When a script needs a key for a particular service (for example an API key for an FX or translation service), declare the variable **names** in the SKILL.md frontmatter:

```yaml
---
name: fx-convert
description: Converts ad spend between US dollars, Japanese yen and Chinese yuan. Use when the user wants to see spend in a particular currency or convert amounts.
metadata:
  env: "FX_API_KEY, FX_BASE_URL"
---
```

- Write `env` as **one string**, with names separated by commas or spaces.
- Variable names can only use uppercase letters, digits and underscores, can't start with a digit, and are at most 64 characters; a skill can declare at most 20.
- System variables can't be declared: `PATH`, `HOME`, `USER`, `SHELL`, `LANG`, `TZ`, `TMPDIR`, `NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`, `SKILL_NAME` and so on, plus anything starting with `LD_`, `DYLD_`, `LC_` or `BASH_`.
- Scripts read them with `os.environ["FX_API_KEY"]` / `process.env.FX_API_KEY`.
- **Don't** write values into skill files, and don't let colleagues paste keys into conversations. When you only need to call a platform's HTTP API, an integration is a better fit (the platform handles the credentials). See [Connect data in a conversation](/en/data/connect-in-conversation/).

Mistakes are rejected on upload with the reason, for example "Invalid environment variable name "fx_key": use only uppercase letters, digits, and underscores, don't start with a digit, and keep it to 64 characters" or ""PATH" is a system variable and can't be declared by a skill".

## Fill in environment variables

There are two ways in, and both fill in the same place:

- **In a conversation**: when a script is missing a value it doesn't run, and a line under the answer says ""Currency conversion" needs the environment variables FX_API_KEY". Click **Set value**, fill it in, click **Done, continue**, and Kumi carries on.
- **Skill details**: click **View** in the "Skills" list and switch to the **Environment variables** tab. Each variable has a row marked **Set** or **Not set**.

<!-- shot: skill-env | The "Environment variables" tab in skill details: each variable's status, Shared with workspace and Mine, Set value / Replace / Use my own -->

Each variable can have two values:

| Scope | Who can fill it in | Who uses it | Notes |
|---|---|---|---|
| **Shared with workspace** | Only the owner | Everyone in the workspace when running this skill's scripts | People who filled in their own value use theirs |
| **Only me** (shown as "Mine" in the list) | Members and above, each their own | Only when you run this skill's scripts | When it exists alongside the shared value, it's marked "used first when running" |

- Click **Set value** (**Replace** when a value already exists; **Use my own** when a shared value exists and you want to use yours), paste it into **Value**, and the owner also chooses **Shared with workspace** or **Only me**. Click **Save**.
- After saving: "Saved FX_API_KEY. The value won't be shown again". Values are stored encrypted, and from then on anyone can only see "who updated it and when", never the value itself. A single value can be up to 32,000 characters (enough for a whole service account JSON).
- Deleting a shared value asks for confirmation first: "After deleting it, members who haven't set their own value will be asked to fill it in the next time this skill's scripts run."

## Confirmation on the first run with variables

Once all values are filled in, the first time **you** let this skill's script get this set of variables, a confirmation card appears, "Run script scripts/convert.py from skill "fx-convert"", saying:

> This skill's script will receive the environment variables FX_API_KEY, FX_BASE_URL, and scripts can access the internet. Once you confirm, you won't see this notice again for this skill with the same variables.

- This step **always asks**: it isn't skipped even when the conversation's confirmation mode is "Auto-run" or you previously ticked "run automatically"; this card has no "run automatically" option either.
- Confirmation is **per person**: a colleague running it for the first time also has to confirm.
- If the skill changes (different script, changed content) or declares more variables, it **asks again**.
- After that, whether running the script needs confirmation depends on the conversation's confirmation mode:
  - **Always ask**, **Ask for important actions**: every run of a skill script asks you first (skill scripts don't count as the kind of operation "done directly in the isolated execution environment").
  - **Auto-run**, or you've ticked "run automatically" on this kind of card: runs directly, with every step recorded.
  - Runs started by automations and automated rules: always wait for a person to confirm first; neither Auto-run nor "run automatically" lets them through.

## What each option means

| Option | Meaning | Default | Can it be undone |
|---|---|---|---|
| New skill | Hand it to Kumi to write in a conversation | — | You can deny the confirmation card before saving |
| Upload skill… | Upload an existing skill package | — | Can be deleted |
| Download ZIP | Download the skill package to edit it | — | — |
| Delete | Deletes the skill package and the tools it came with | — | No, "This can't be undone" |
| Available connections and skills (Kumi assistant settings, owner only) | When turned off, Kumi stops using this skill | All on | Yes, turn it back on |

## What you'll see when it's done

- A new row in the "Skills" list, with markers such as **Contains scripts** and **Needs environment variables**.
- When Kumi uses it in a conversation, the steps say which skill was loaded and which script was run.
- Wherever a key value appears in a script's results, it's shown as "[hidden]".

## Common situations and limits

- **The execution service isn't enabled**: the upload dialog says scripts won't run if the platform hasn't enabled the execution service. The skill's instructions still work.
- **Skills can't give themselves permissions**: a skill is only instructions and scripts; running scripts and writing to external systems still need confirmation as usual.
- **The script times out or errors**: Kumi sees the exit code and error output, and usually fixes the script and tries again; see the troubleshooting page.
- **Built-in skills**: can't be deleted, and you can't upload a skill with the same name (""…" is a built-in skill name. Choose a different name").

## If something goes wrong

- Skill upload fails, script errors, keeps saying environment variables are missing: see [Troubleshooting apps and skills](/en/troubleshoot/apps-skills/).
- Full tutorials on writing skills: [Write a skill with a script in 10 minutes](/en/dev/skill-quickstart/), [Debugging skills and common errors](/en/dev/skill-debug/).

## Related articles

- [Skills: save your methods](/en/skills/what-are-skills/)
- [Skill package format and metadata.env](/en/dev/ref/skill-format/)
- [The message box: "+", @, /, thinking level and confirmation mode](/en/ask/composer/)

## Related ideas

- [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
