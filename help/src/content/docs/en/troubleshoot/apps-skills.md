---
title: Apps can't be built or opened, skill script errors, missing environment variables
description: When an app can't be built, didn't publish, won't open or lacks a permission, a skill upload fails, a script errors, it keeps asking for environment variables, or attachments won't upload, find the cause and next step from the exact text in the interface.
type: troubleshooting
audience: both
assets: [conversation, app, skill]
capabilities: [C10, P02, P04, P08, S02, S03, S05, T08, X10, X11]
philosophy: [say-it, your-permissions]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

This page covers problems with two kinds of "capability assets", apps and skills: creating an app is blocked, Kumi built it but publishing failed, an app won't open or says a permission is missing, the preview stopped; a skill upload is rejected, a script errors, it keeps asking for environment variables; and attachments in a conversation won't upload. Each heading is the exact text you'll see in the interface.

Both apps and skills are built by Kumi in a conversation, and for most problems Kumi can see the cause and fix it itself. What needs you is usually one of the steps "only a person can do": the owner turning on a setting, the author adding a permission, someone filling in a key (see [You say it, Kumi builds it](/en/philosophy/say-it/)). Some are the permission design itself: apps and scripts always act with the user's own permissions and never let you exceed them (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). Check these 3 things first:

1. Your role: creating apps and skills requires Owner or Editor.
2. Workspace settings: whether **Workspace settings → App publishing** is on, and whether the platform has the execution service enabled.
3. Plan: there are limits on the number of apps, app data, and rows per table.

## Before you can build apps:

**Why it happens**: when you click **New app**, Kumi first checks the prerequisites and lists what's missing:
- "As a member, you can use apps but not build them. Ask the workspace owner if you need edit access." / "You're a viewer and can't build apps. Ask the workspace owner if you need edit access."
- "App publishing isn't turned on for this workspace."
- "App publishing isn't available yet. Contact your platform administrator."
- "Apps can't be built yet: the platform hasn't enabled the execution service. Contact your platform admin."

**What to do**:
1. Role not enough: ask the owner to change you to Editor, or ask an Editor to do it for you.
2. App publishing not on: the owner clicks **Open settings** and turns it on under **Workspace settings → App publishing**; Editors click **Notify owner**.
3. Not enabled on the platform: contact the platform administrator.

**If it still doesn't work**: see [Public links and the app publishing switch](/en/team/sharing-publish/).

For agents: missing prerequisites `viewer` / `member` / `publish_disabled` / `publish_unavailable` / `sandbox_missing`.

## The app isn't published yet: it uses permissions it hasn't requested

**Why it happens**: Kumi finished building the app but failed at the publish step. The final answer ends with "The app isn't published yet:" plus the reason; when keeping improving, "The new version isn't published yet:". Common reasons:
- "it uses permissions it hasn't requested": the code uses capabilities such as data or assets, but the app hasn't requested the matching permissions, and the pre-publish check blocked it.
- "its pages haven't been generated yet": page files are missing from the build output.
- "its files are too large".
- "app publishing isn't turned on for this workspace".
- "the publishing service didn't respond" or "something went wrong while publishing".

**What to do**:
1. Click **Let Kumi try again**; it adds permissions, rebuilds and publishes again according to the reason.
2. For "app publishing isn't turned on", have the owner turn it on first.
3. The raw error is in the details of that step on the work card.

**If it still doesn't work**: under **All apps → Mine → In progress**, click **Back to conversation** and tell Kumi the reason you saw.

For agents: the pre-publish check rejects `data.user` / `data.shared` / `assets.read` / `assets.write` used in code but not written into `permissions` in `kumi-app.json`; add them, then publish again.

## "Big-sale dashboard" needs "Read ontology", but you haven't granted it.

**Why it happens**: while running, the app called a capability you haven't granted. You may have revoked it in the app settings, or a new version requested it and you haven't confirmed yet; or the app never requested this permission at all (it then says "but the app hasn't requested this permission").

**What to do**: the notice bar above the app gives the next step:
1. **Grant and reload**: the app requested it; you just haven't granted it.
2. **Add permission and reload**: the app didn't request it, you can edit this app, and it's a permission that can be added directly (user info, personal or shared data, reading and writing assets).
3. **Have Kumi fix it**: for ones that need declaring separately in the app's definition (agents, ontologies, integrations), it opens "Keep improving" with what to change already written.
4. When you can't edit, the notice says "Ask the author, X, to add it."

**If it still doesn't work**: check each item's status under **What it can do** in the app settings.

For agents: error code `permission_denied`, with `scope`, `label` and `declared` in `details`.

## App not found

**Why it happens**: "It may have been deleted, or the author hasn't shared it with you." An app you installed but is no longer shared with you shows "The app is no longer shared"; one the author disabled shows "App disabled" (marked "Disabled" in the menu); one delisted from the store shows "The app has been delisted from the store".

**What to do**:
1. Disabled: wait for the author to **Re-enable** it. Your installation and data are still there. The author can click **Re-enable** directly on the app page.
2. No longer shared: ask the author to add you back to "Who can use it". Your data in the app is kept.
3. No longer needed: click **Uninstall** under **Installed** in All apps.

**If it still doesn't work**: click **View all apps** to check whether it's still there.

For agents: apps you can't see return HTTP 404; installed but unavailable apps have `available: false`, with `unavailable` as `offline` (disabled by the author) or `gone` (no longer shared, delisted from the store).

## Preview paused

**Why it happens**: the preview while Kumi builds an app runs in the execution environment, which is recycled after being idle for a while ("The execution environment was recycled (it has a run-time limit)"), or the preview server stopped. When the execution service temporarily can't be opened, it says "Preview unavailable".

**What to do**:
1. Click **Reopen preview**. If the project is gone, Kumi restores it from the source snapshot saved when the preview was opened, then restarts the preview, without rewriting the code.
2. Click **Check again** to see whether it has recovered.

**If it still doesn't work**: tell Kumi in the conversation "Restart the preview".

For agents: preview status `recycled` (execution environment recycled), `stopped` (server stopped), `unavailable` (execution service can't be opened); an expired preview token returns 401 `preview_token_expired`, and the host automatically gets a new one.

## Not connected to Kumi

**Why it happens**: the app is embedded in another website, or the preview address was opened on its own in a new window. The app page itself is public, but reading and writing data, calling agents and other things that need Kumi only work when it's opened in Kumi.

**What to do**:
1. Open the app in Kumi: the "Workspace" menu, All apps, ⌘K.
2. When embedding, accept that only the page itself works once embedded; use apps that need data in Kumi.

**If it still doesn't work**: if it still won't connect when opened in Kumi, refresh the page and try again; if that doesn't help, ask the author to have Kumi "keep improving" the app, and Kumi will update the app's bundled SDK file along the way.

For agents: when embedded outside Kumi, the SDK's `kumi` is `undefined`; when the host and SDK protocols don't match, `ready()` throws an error prompting you to update `kumi-sdk.js`.

## The Starter plan allows up to 5 apps. Existing apps keep working; upgrade to create more

**Why it happens**: the number of apps, app data and rows per table depend on the plan:

| Plan | Apps | App data | Per table |
|---|---|---|---|
| Free | 2 | 5 MB | 10,000 rows |
| Starter | 5 | 20 MB | 50,000 rows |
| Pro | 20 | 100 MB | 200,000 rows |
| Enterprise | Unlimited | 100 MB | 200,000 rows |

When data is full, it says "The {plan} plan allows up to N MB of app data. Upgrade to store more" or "The {plan} plan allows up to N rows per table. Upgrade to add more rows".

**What to do**: delete apps or data rows you don't use (data tables are in the Library), or upgrade the plan.

**If it still doesn't work**: see [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).

For agents: error code `plan_required`; the app data API returns `row_limit` / `quota_exceeded`.

## You can't change this app right now (no edit access, or the app is disabled).

**Why it happens**: "Keep improving" is only open for apps you can edit that aren't disabled. Someone else's app needs the author to give you "Can modify" when sharing; apps from the store can't be improved; Viewers and Members can't keep improving.

**What to do**: ask the author to set you as able to modify under **Who can use it** in the app settings, or ask the author to re-enable the app. If your workspace role is Member or Viewer, first ask the owner to change you to Editor.

**If it still doesn't work**: when the original conversation has been archived, you're prompted to continue in a new conversation; Kumi reads the project notes and change log first.

For agents: publishing to someone else's app with only view access is rejected (no confirmation card); the same when the URL ID is taken by someone else's app.

## Couldn't upload the skill: A skill with this name already exists. Remove the old version first or use a new name

**Why it happens**: uploading doesn't overwrite an existing skill. Other common reasons:
- "Only SKILL.md (.md) files or ZIP skill packages (.zip) can be uploaded", "The file can't be larger than 4 MB"
- "Each skill package must contain exactly one SKILL.md", "A skill package can contain at most 80 files"
- "SKILL.md has invalid YAML", "Skill name must be 1–64 lowercase letters, digits and single hyphens", "Skill description must be 1–1024 characters"
- "The skill package folder name must match the name in frontmatter", "All files must be inside the skill's root folder"
- "SKILL.md is too long. Move reference material into references/"
- ""…" is a built-in skill name. Choose a different name"
- "metadata.env must be a single string …", "Invalid environment variable name "…" …", ""…" is a system variable and can't be declared by a skill", "A skill can declare at most 20 environment variables"

**What to do**:
1. Same name: to keep version history, ask Kumi in a conversation to update this skill; otherwise first unbind it from the agents that use it, delete the old skill, then upload.
2. Others: fix the skill package as prompted, or click **Download sample SKILL.md** to compare.

**If it still doesn't work**: see [Skill package format and metadata.env](/en/dev/ref/skill-format/), [Debugging skills and common errors](/en/dev/skill-debug/).

For agents: same name returns HTTP 409; other validation failures return 400, with the error text exactly as above. When updating an existing skill with `create_skill`, pass `replace_existing=true`.

## "Currency conversion" needs the environment variables FX_API_KEY

**Why it happens**: the skill declares an environment variable, but there's no usable value for you: there's no workspace-shared value, and you haven't filled in your own. When a value is missing, the script doesn't run, and no confirmation card appears.

**What to do**:
1. Click **Set value** under the answer, fill it in, then click **Done, continue**.
2. When you're not the owner, you can only fill in an "Only me" value; for the whole team to share one, ask the owner to fill in **Shared with workspace** under **Environment variables** in the skill details.
3. After the owner deletes the shared value, members who haven't filled in their own see this line again.

**If it still doesn't work**: make sure you filled in the same skill and the same variable name; values only show "who updated it and when", never the value itself, so if unsure, **Replace** it once.

For agents: the structured next step is `skill_env`, with the variable names in `missing`. Don't ask users to send values in the conversation.

## This skill's script will receive the environment variables … (asks every time?)

**Why it happens**: the first time a script gets a set of environment variables, it always asks for your confirmation, recorded per person. When the skill's content changes (a different script) or it declares more variables, it asks again; when a different colleague runs it, that colleague also confirms once.

**What to do**: confirm once. If it keeps appearing, check whether someone keeps updating the skill. This card isn't affected by the conversation's confirmation mode: neither "Auto-run" nor "run automatically" skips it.

**If it still doesn't work**: if it asks every time even though the skill hasn't changed, check whether you're running it in different workspaces or with different accounts; look at whether the "digest" on the **Info** tab of the skill details has changed (a changed digest means changed content).

For agents: the confirmation card hint is `skill_env`, with the variable names to be handed to the script this time.

## Script failed: …

**Why it happens**: common ones are:
- "Unsupported script type": only `.py`, `.js`, `.mjs`, `.ts`, `.sh` are supported.
- "Only files under scripts/ can be executed".
- "Load this skill first": Kumi loads it before running.
- The script itself errors: a non-zero exit code, with the error in the output; commonly a missing third-party package, a wrong API address, or an invalid key.
- The platform hasn't enabled the execution service: scripts in skills won't run.

**What to do**:
1. In most cases Kumi sees the error output, fixes it itself and retries.
2. If it's a problem with the script itself, tell Kumi "Fix the script in the currency conversion skill", and it fixes it and updates the skill.
3. When the key is invalid, **Replace** the environment variable in the skill details.

**If it still doesn't work**: see [Debugging skills and common errors](/en/dev/skill-debug/).

For agents: `run_skill_script` returns `exitCode` and `output` (`truncated: true` when too long); a wrong script type or path returns 400, and an unloaded skill returns 403 "Load this skill first".

## A message can have at most 8 attachments

**Why it happens**: attachments in conversations have limits: at most 8 per message, each file up to 20 MB, 40 MB in total. When there are too many attachments waiting to be sent, it says "Too many attachments waiting to be sent. Send or remove some first"; attachments left too long expire ("The attachment doesn't exist or has expired. Please add it again").

**What to do**:
1. Split them across several messages.
2. Upload large spreadsheets to the Library first, then reference them with **@** in the conversation.
3. Add expired ones again.

**If it still doesn't work**: see [Upload attachments and spreadsheets](/en/ask/attachments/).

For agents: these are all HTTP 400, with the error text exactly as above; a missing attachment returns 404 "Attachment not found".

## Related articles

- [Build an app with one sentence, or from a template or asset](/en/apps/create-app/)
- [Open, install, authorize and pin apps](/en/apps/use-install/)
- [Use and upload skills, and fill in environment variables](/en/skills/use-skills/)
- [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/)
