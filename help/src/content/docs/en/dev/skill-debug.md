---
title: Debugging skills and common errors
description: When a skill upload is rejected, it isn't used when it should be, or the script doesn't run or can't get environment variables, find the cause from the exact error text; plus how to have Kumi validate and fix skills for you.
type: how-to
audience: both
assets: [skill]
capabilities: [S05, X10]
philosophy: [assets-as-context, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

Skill problems fall roughly into three kinds: rejected on upload (format, naming, size), uploaded successfully but Kumi doesn't use it when it should, and used but the script doesn't work (doesn't run, can't get environment variables, wrong output). For example, someone in operations uploads `Weekly-Review.zip` and sees "Skill name must be 1–64 lowercase letters, digits and single hyphens": the name has capitals. After renaming it `weekly-review` it uploads, but when they ask "Write last week's review for me", Kumi still doesn't use it, because `description` only says "weekly report template" and doesn't say how users will phrase it. This article goes through the causes and fixes error by error.

Why it's worth getting skills right: skills are the team's method assets. Written correctly once, Kumi follows them every time after, making them the most labor-saving link in "[Assets are context](/en/philosophy/assets-as-context/)"; written vaguely, they either don't get used or get used when they shouldn't. Also, skills can never bypass confirmation: running scripts and writes still need a person's go-ahead ("[Everything with consequences goes through the same gate](/en/philosophy/one-gate/)"), so when debugging, don't think about writing "no confirmation needed" in the body.

:::note[Before you start]
- **Who can do this**: uploading and deleting skills requires Owner or Editor; filling in workspace-shared environment variables requires the owner.
- **What you need**: the skill folder or ZIP; the ability to open a conversation in Kumi.
- **Limits**: ZIP up to 4 MB; after unzipping, each file up to 1 MB, 8 MB in total, at most 80 files; `SKILL.md` up to 120 KB.
:::

## The fastest way: have Kumi check it

Drag the ZIP or `SKILL.md` into the message box, then say:

> Check why this skill package won't upload, fix it and save it directly.

> The fx-convert skill isn't used when I ask about exchange rates. Change its description so it triggers when I say "convert to RMB" or "summarize across markets".

> The fx-convert script just errored. Look at why and fix it, then try the same question again.

Kumi enters the skill build, with "Creating skill" in the page header (also shown when changing an existing skill). In the execution environment it checks the format with a validation script (naming, folder name, description length, leftover TODOs, file sizes), actually runs the script, and finally shows a confirmation card asking you to save; when changing an existing skill, it keeps version history.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Uploading | Unpacks and validates item by item; when something fails, gives the first reason at once | Fix according to the reason |
| Triggering | Decides when to load it from the name and `description` alone | Write what users will say into `description` |
| Running scripts | Checks script locations and which environment variables are missing; asks you to confirm before running | Fill in environment variables, confirm running |
| Fixing skills | Reads files, changes, runs, validates, saves a new version | Confirm saving |

## Errors on upload

The server reports only the first error at a time: it stops at the first failure and doesn't check anything after it. So you'll only see the next problem after fixing one and uploading again. The package itself is checked first (format, size, paths, encoding, `SKILL.md` length), then the frontmatter in this order: `name` → `description` → `compatibility` → `allowed-tools` → `metadata.env` → other `metadata` values → whether the body is empty. If you don't want to try one problem at a time, hand the package to Kumi as in "The fastest way: have Kumi check it", and let it check, fix and save.

Upload error texts, in the order they appear:

| Error text | Cause | How to fix |
|---|---|---|
| Upload a SKILL.md or a ZIP skill package | The file extension is neither `.md` nor `.zip` | Make a ZIP, or upload only `SKILL.md` |
| Skill package uploads are limited to 4 MB | The ZIP is too large | Move large files out; put reference material in `references/` but keep it small |
| Each file must be at most 1 MB, and the whole skill package at most 8 MB | Over the limit after unzipping | Split it up or delete unused material |
| A skill package can contain at most 80 files | Too many files | Merge reference material, delete sample files |
| The skill package contains unsafe file paths | Paths contain `..`, absolute paths, `:` or empty segments | Use only relative paths under the skill's root folder |
| Each skill package must contain exactly one SKILL.md | The package has no `SKILL.md` or more than one | Package each skill separately |
| All files must be inside the skill's root folder | Some files aren't under the folder containing `SKILL.md` | Put all files in the same top-level folder |
| SKILL.md must be UTF-8 encoded | The encoding isn't UTF-8 | Save it as UTF-8 in your editor |
| SKILL.md is too long. Move reference material into references/ | `SKILL.md` exceeds 120 KB | Keep only the steps in the body, move long material out, and say in the body "which file to read when" |
| SKILL.md must start with YAML frontmatter containing name and description | The file doesn't start with metadata wrapped in `---` | The first line must be `---` |
| SKILL.md has invalid YAML | YAML syntax errors, duplicate keys | Check indentation and colons; quote strings that contain colons |
| Skill name must be 1–64 lowercase letters, digits and single hyphens | Contains capitals, underscores, spaces or consecutive hyphens | For example `weekly-review` |
| Skill description must be 1–1024 characters | The description is empty or too long | Write one to three sentences: what it does + when to use it |
| metadata.env must be a single string … | `env` was written as a YAML list | `env: "FX_API_KEY, OTHER_KEY"` |
| Invalid environment variable name "X" … | The name has lowercase letters, starts with a digit, or exceeds 64 characters | Use only uppercase letters, digits and underscores |
| "PATH" is a system variable and can't be declared by a skill | Uses `PATH`, `HOME`, `LANG`, `TZ`, `NODE_OPTIONS`, `PYTHONPATH`, `SKILL_NAME`, or a name starting with `LD_`, `DYLD_`, `LC_`, `BASH_` | Use another name, for example `FX_API_KEY` |
| A skill can declare at most 20 environment variables | Too many declared | Merge them, or split into several skills |
| metadata values must be strings | `metadata` contains numbers or lists | Write `version: "1.0"` |
| Add instructions to the skill | Nothing after the frontmatter | Write the steps |
| The skill package folder name must match the name in frontmatter | The ZIP's top-level folder name differs from `name` | Rename the folder to the value of `name` |
| "skill-creator" is a built-in skill name. Choose a different name | Same name as a built-in skill (`skill-creator`, `app-creator`, `integration-creator`, `mcp-creator`, `agent-creator`, `ontology-builder`, `kumi-cards`, `marketing-dashboard`, `channel-preview`, `creative-review`, `campaign-brief`) | Use another name |
| A skill with this name already exists. Remove the old version first or use a new name | The workspace already has a skill with the same name (HTTP 409) | Delete the old one and upload again, or have Kumi update it (keeps versions) |

## Uploaded successfully but not used

1. **Look at `description` first.** Kumi only keeps the skill name and `description` in mind, and uses them to decide when to load it. Write how users really phrase things: "Use when the user wants to summarize across markets, compare amounts in JPY / USD / CNY, or says 'convert to RMB'" is much better than "exchange rate tool".
2. **Try it once by naming it explicitly.** Type `/` in the message box or click "+" to choose this skill, then ask your question. If it still behaves wrongly when chosen explicitly, the problem is in the body; if it's right when chosen explicitly but not used otherwise, the problem is in `description`.
3. **Check a dedicated agent's scope.** In a dedicated agent's conversation, the agent only uses the skills bound to it and the built-in skills provided by its switches; unbound skills can be used temporarily in that one message (by choosing them explicitly). The Kumi main assistant uses every skill you can see, and the owner can turn off a particular skill under "Workspace settings → Kumi assistant".
4. **Check whether the body is written as steps.** Write in the imperative, "first … then … finally …", and state clearly where the input comes from and what the output looks like.

## Used, but the script doesn't work

- **The script is in the wrong place**: only `.py`, `.js`, `.mjs`, `.ts` and `.sh` under `scripts/` are run. When scripts sit alongside `SKILL.md`, Kumi lists them before running and prompts you to move them into `scripts/`, update the references in the body, and save again.
- **""X" needs the environment variables A, B" appears under the answer**: nobody has filled in these values yet, so Kumi stops without showing a confirmation card. Click **Set value**, fill them in, then click **Continue** (or "Done, continue").
- **It asks to confirm running the script every time**: this is by design. Running a skill script always needs confirmation; the first time the script gets a set of environment variables, the confirmation card adds "This skill's script will receive the environment variables X, and scripts can access the internet. Once you confirm, you won't see this notice again for this skill with the same variables."; when the set of variables changes, it asks again.
- **The platform hasn't enabled the execution service**: workspaces without the execution service don't offer the tools for running scripts, and the upload dialog says scripts won't run if the platform hasn't enabled the execution service. Contact the platform administrator.
- **"[hidden]" appears in the output**: the script printed the value of an environment variable, and Kumi replaced it before handing it back to the model. This isn't an error, but it means the script is printing a key, so it's best to change it.
- **The script runs on your machine but not in Kumi**: the execution environment only has python3 (standard library) and node by default. When using third-party packages, say in the body to install them first, or switch to the standard library. Scripts must write errors to standard error and exit with a non-zero code so Kumi knows they failed and can tell you why.

## What each check means

| Check | Limit / rule | Who checks |
|---|---|---|
| ZIP size | 4 MB | On upload |
| After unzipping: per file / total / number of files | 1 MB / 8 MB / 80 | On upload |
| `SKILL.md` size | 120 KB | On upload and in Kumi's validation script |
| `name` | 1–64 lowercase letters, digits, single hyphens; matches the folder name; not the same as a built-in skill | Same as above |
| `description` | 1–1024 characters; the validation script also warns when it's "too short" | Same as above |
| Leftover TODOs | No TODOs left in the body or sample files | Kumi's validation script |
| Environment variables | One string, at most 20, naming rules, no system variables; values up to 32,000 characters | On upload; values when filled in |

## Common situations and limits

- **You changed a skill, but the ongoing conversation didn't change**: newly uploaded skills take effect from the next message; skills Kumi saves itself in a conversation are usable on the spot.
- **You want to overwrite a skill with the same name**: the upload API doesn't overwrite; having Kumi change it updates the original skill and keeps version history, so you can go back to older versions.
- **Team members can't see "Set value" for shared values**: workspace-shared values can only be filled in by the owner; others can only fill in "Only me" values, and personal values take priority when running.
- **The skill body tries to grant permissions**: it has no effect. A skill's content doesn't give Kumi any extra tool permissions.

## If something goes wrong

- Still can't solve it: see "[Problems with apps and skills](/en/troubleshoot/apps-skills/)", or send the error text to Kumi.

## Related articles

- [Quick start: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)
- [Skill package format reference](/en/dev/ref/skill-format/)
- [Using and managing skills](/en/skills/use-skills/)
- [Error code reference](/en/dev/ref/errors/)

Related ideas: [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
