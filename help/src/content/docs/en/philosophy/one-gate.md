---
title: Everything with consequences goes through the same gate
description: Anything that changes the outside world, the team's definitions or something others can see shows the same confirmation card first, covering what will happen, who it affects, what will be sent and whether it can be undone. Trust is granted one level at a time and can be taken back at any time.
type: philosophy
audience: both
assets: [conversation, ontology, automation, connection]
capabilities: [C15, O10, R03, D11, T04, T06, X04]
philosophy: [everything-is-an-asset, you-decide]
roles: [owner, editor, member]
plans: [starter, pro, enterprise]
verified: 2026-10-25@t-trust
---

Any action that changes the outside world (pausing ads, changing budgets, sending email), changes the team's definitions (changing the ontology or team memory) or changes something other people can see gets **the same confirmation card** first under the default approval mode: what it will do, who it affects, what will be sent, and how long until the card expires. You can **Allow**, **Edit and run**, have Kumi prepare it again with **No, change it to…**, or **Deny**. For example, Kobayashi says "Pause every campaign with ROAS below 1 last week." Kumi shows a card listing the names and ID endings of 13 campaigns and stating "Changes settings in Meta." Kobayashi clicks **Pause 13** once, Kumi runs them one by one, and the answer says how many succeeded and which didn't. Whether the request comes from a conversation, an automated rule, an app, or another AI tool Kobayashi is using, it goes through this same gate.

Why just one gate? Because with only one gate, people can learn it and trust it. You don't have to remember "will it ask me if I change a budget in an app?" or "will a rule act on its own?" The answer is always the same. The gate has to sit on **consequences**, not on every action. Otherwise you'd have to click Allow just to read a number, and people would soon click with their eyes closed. At the same time, trust should be granted one level at a time: for a kind of action you don't want to confirm every time, you can decide it stops asking; and you can take that trust back at any time. In the [asset loop](/en/philosophy/everything-is-an-asset/), this gate is what makes it **safe to let dynamic assets run** (rules, automations, ontology actions): because they go through the gate before acting, you can let them run on their own.

## What it looks like in Kumi

### Confirmation cards: a few choices, one deadline

A confirmation card spells out what will be done, the parameters, what's affected and "what will be sent" (previews of ads and emails). You can:

- **Allow**: runs it as written on the card.
- **Edit and run**: opens the editable fields so you can change a number and then run it, for example changing the daily budget from 3,000 to 2,500.
- **No, change it to…**: tell Kumi in one sentence what to change, for example "only pause the two highest-spend ones." This card doesn't run; Kumi prepares a new one your way for you to confirm.
- **Deny**: you don't want it done. Kumi tells you plainly that it "didn't run" and won't propose the same thing again in different words.

The card shows when it expires. Once it expires, it immediately changes to "Confirmation expired: "{name}" didn't run, and nothing was saved," with a **Submit again** button. What didn't run didn't run; it won't quietly take effect because you clicked something later.

![An automated rule's confirmation card: check time, condition, response and a trial run over the past 30 days](/screenshots/en/rule-confirm.webp)

### Change several things, confirm once

"Pause all 13 of these campaigns" shows a single card listing the names and ID endings. Campaigns that are already paused or don't meet the condition are skipped, with the reason stated. After you allow it, they run one by one. **Write actions on platforms are never retried automatically**: if one fails, it failed, and the answer says how many succeeded and which didn't, so the same budget never gets changed twice.

### Under the default approval mode, which actions go through the gate

- Writing to external systems: pausing or resuming campaigns, changing budgets, sending email, calling write tools on integrations and MCP.
- Changing the ontology: a change-list card comes first; definition-related changes also need review. When publishing the shared ontology, publishing is blocked if the before/after comparison shows regressions or if no more questions got better than got worse; for scenario ontologies it only warns and doesn't block.
- Creating and changing automated rules and automations, and changing the layout.
- **Always confirmed, no way to skip** (a card every time whatever the approval mode, and the card has no "Run automatically from now on"): integration actions that change an ad platform from a conversation (pausing or resuming campaigns, changing budgets; automated rules have their own conditions, see "Automatic actions in automated rules" below), creating or changing automated rules, creating or changing automations, publishing the ontology, changing the layout, changing team memory, a skill script getting environment variables for the first time, imports that contain personal information, external signal settings, and system-level installs. The card for changing team memory says "This is a shared team memory: everyone in the workspace gets it when they use Kumi, so every change needs your confirmation." Writing personal memory after reading external content also normally shows a card, so that instructions hidden in external content can't quietly change your memory. It isn't on this list: when a conversation is set to "Auto-run," it's saved directly and recorded in the audit log.
- **Conversations fixed to "Always ask"**: the conversations automations and automated rules run in, and conversations started by external AI clients (through Kumi's MCP service), are fixed to "Always ask" and can't be changed.

Reading data, calculating and showing cards don't go through the gate; they have no consequences. Letting Kumi change ad platforms (pausing campaigns, changing budgets) requires the Starter plan or above and turning on write access for the connection.

### Trust granted one level at a time: "Run automatically from now on"

For a kind of action you don't want to confirm every time, tick **Run "X" automatically from now on** on the confirmation card (the always-confirmed actions above don't offer this option). Next to it, it says "applies only to your conversations." After that, similar actions you start yourself no longer ask; ones others start still need confirmation. You can click **Ask again** under "Personalization → Actions that run automatically" at any time, and it takes effect immediately.

The Owner sets the default approval mode (**Always ask** / **Ask for important actions** / **Auto-run**) under "Workspace settings → Kumi assistant → Permissions & execution." It's also the upper limit each conversation can choose. The Owner can also turn off **Allow members to set actions to run automatically**. When it's off, everyone's automatic actions (the Owner's included) are paused; the lists are kept and resume when it's turned back on.

**Auto-run is the exception, and you have to choose it yourself.** With the approval mode set to **Auto-run**, **most** write actions in that conversation run directly and each step is recorded in the audit log. The note in the interface reads: "Once saved, Kumi conversations for everyone in the workspace (unless a conversation has its own approval mode) stop waiting for confirmation, including writes to external systems. Every step is recorded in the audit log. Each conversation can still switch back to "Always ask"." But even under Auto-run, always-confirmed actions still show a card every time: integration actions that change an ad platform (pausing or resuming campaigns, changing budgets), creating or changing automated rules, creating or changing automations, publishing the ontology, changing the layout, changing team memory, a skill script getting environment variables for the first time, imports that contain personal information, external signal settings, and system-level installs. In other words, Auto-run never lets Kumi pause ads or change budgets without your confirmation. Conversations started by automations, automated rules and external AI clients are fixed to "Always ask" and aren't affected by this setting.

### Automatic actions in automated rules: limited, time-bound, undoable

When an automated rule fires, it can just notify, ask an agent to analyze, prepare an action for you to confirm, or act automatically. Acting automatically requires all of the following: the action is marked as allowed to run automatically, the rule's "Runs as" user has edit permission on the ontology, and the limits aren't exceeded (at most so many per run, at most so many times a day). If any one isn't met, it falls back to "prepared and waiting for your confirmation," with the reason stated. Note: in the platform packages, pausing and resuming campaigns and changing budgets aren't marked as allowed to run automatically, so when a rule fires it can only prepare them and wait for your confirmation. Rules with automatic actions **expire after 90 days**: they stop when they expire, and only run again after you click **Renew**. Objects that were acted on automatically can be undone: undoing doesn't run directly; it creates a confirmation card for the reverse action, which you still have to allow.

### The same gate in other AI tools

When you change a budget through Kumi's MCP service from an AI tool you use, the write action only creates a confirmation request; that tool can't approve it itself. In verified clients, low- and medium-risk actions can be allowed directly on a confirmation card in the conversation. **High-risk actions (such as changing budgets or pausing ads) always have to be confirmed in Kumi**: on the confirmation page, tick "I've checked what will change," then allow. See [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/).

### Every time is recorded

All write actions and automatic actions are recorded in the audit log (with parameters masked): who, when, where it was started from, what changed and the result. The Owner can filter it and export CSV. See [Audit log, data and storage](/en/team/audit-data/).

## Where people come in

This gate exists for people:

- **Read the card**: what it will do, who it affects, what will be sent. Glance, then click.
- **Change one thing**: "Edit and run" is faster than denying and saying it all again; when you can't name an exact number, click "No, change it to…" and write a sentence, and Kumi prepares it again.
- **Grant trust, and take it back**: ticking "Run automatically from now on" is your decision, and so is "Ask again."
- **The Owner sets the upper limit**: the default approval mode, and whether members may set actions to run automatically.

## How this differs from what you're used to

- **One switch on a settings page instead of confirmation**: "Allow AI to change budgets: On." Once it's on, you only find out what it changed and by how much afterwards, in a report. Kumi's gate sits on every action with consequences, not on one master switch.
- **A dialog for every little thing**: confirming even when reading numbers leads to confirmation fatigue, until the one card that really matters gets clicked through with eyes closed. Kumi only stops at consequences.
- **Authorize once, valid forever**: once granted, it can never be taken back, or you can't find where to take it back. Kumi's automatic actions apply per person and per action, rules' automatic actions expire after 90 days, and you can switch back to asking at any time.

## Where it sits in the loop

This gate lets assets be safely **combined into scenarios**: rules, automations, apps and external AI tools can all trigger write actions, but they share the same gate, so however complex the scenario, the consequences stay in people's hands. Every pass and every denial at the gate is recorded in the audit log, and your choices on confirmation cards (ticking "Run automatically from now on," the change you described with "No, change it to…") also help Kumi understand your boundaries better next time.

## Further reading

- [Confirmation cards and question cards: when Kumi stops and waits for you](/en/ask/confirm-cards/)
- [Turn on write access: let Kumi pause ads and change budgets](/en/data/write-permissions/)
- [Actions: let Kumi change ad platforms](/en/ontology/actions/)
- [After a rule fires: notify, analyze, prepare actions, act automatically and undo](/en/today/rule-responses/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
- [How Kumi MCP works](/en/dev/mcp-concepts/)
