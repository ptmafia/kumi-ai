---
name: kumi-automations
description: Set up scheduled reports ("every Monday at 10 send me last week's review") and condition alerts ("tell me when ROAS stays below 1 for two days") in Kumi. Explains which one to use, how to describe the work, and that both need the user's confirmation.
---

# Automations and alerts

Kumi runs two kinds of automation in the background, both with the permissions of the person who set them up:

| The user says | Use | Tool |
|---|---|---|
| "every day / every Monday / on the 1st … do X" | Scheduled automation | `kumi_create_automation` |
| "when / if … happens, tell me / prepare …" | Condition rule | `kumi_create_rule` |

## Scheduled automations

- `schedule`: `{ "freq": "daily" | "weekly" | "monthly", "days": [...], "time": "HH:mm" }` in the workspace timezone. Weekly days are 1 = Monday … 7 = Sunday; monthly days are 1–31. If the user gave no time, use 09:00 and say so.
- `instruction`: the complete task Kumi should do each time, written so it can run without asking anything: which numbers, which definition, which time range ("Monday to Sunday of the previous week"), what to output (conclusion + supporting numbers). Not "remind me".
- `deliver`: who receives the result (member names or emails; "me" = the user). `saveToLibrary: true` also saves each result in Kumi.
- `writes: true` only if the task would change platform settings (pause ads, change budgets). Such automations still stop and ask before every change.

## Condition rules

- Prefer an existing segment from the ontology; otherwise describe the condition on a metric (`{ "metric": { "name": "roas", "period": "last_3_days", "op": "<", "value": 1, "of": "campaign" } }`) or on objects.
- Actions on the condition: notify (default), ask Kumi to analyse, or prepare an action for confirmation. External clients cannot create rules that execute actions automatically.

## Confirmation

Both tools only create a confirmation request: a card (where supported) or a link to Kumi shows exactly when it runs, what it does and who gets the result. Nothing is created until the user confirms. Tell the user where to confirm and check `kumi_action_status` before saying it is set up. Use `kumi_list_automations` to see existing ones before creating duplicates, and `kumi_update_automation` / `kumi_update_rule` to change or pause them.
