---
title: What are skills and when to use them
description: A skill writes down one of your team's ways of working — an analysis method, business knowledge, a procedure — so Kumi follows it automatically whenever it's relevant.
type: concept
audience: both
assets: [skill]
capabilities: [S01, S02, S03, S04, S05, S06, X10]
verified: 2026-10-24
---

A skill is a how-to written for Kumi: how your team does its weekly review, how you check ad creatives, what to check before a product launch. Once it's a skill, Kumi follows it automatically on related tasks, so you don't have to explain it again each time.

## An example

Your weekly review has a fixed format: three sentences of conclusions first, then spend and ROAS by channel, then budget changes for next week. You used to explain that to Kumi every time.

After a review you're happy with, say:

> Save the way you did this review as a skill, and use it for every weekly report from now on.

Kumi turns the format, the data steps and the judgment criteria into a skill. From then on, whenever anyone says "write last week's review", Kumi follows it.

## How it works

- **Kumi uses it automatically**: each skill has a description of when to use it. When a question matches, Kumi brings it in — no binding needed. To pick a specific skill, type **/** in the input box or choose **+ → Use a skill or template**.
- **It can include scripts**: a skill can have scripts in a `scripts/` folder (Python, JavaScript, TypeScript, shell). Kumi runs them in an isolated environment — for example to call a third-party service or process files. API keys a script needs go into the skill's **Environment variables** and are passed only to that skill's scripts when they run; neither the conversation nor Kumi can see them.
- **It can't grant itself permissions**: a skill is just instructions and scripts. Actions that write to outside systems still go through confirmation cards.

## Skill, integration or app?

| You want… | Use |
|---|---|
| A way of working, business knowledge or a fixed format | **Skill** |
| To read or write a business system's API (just HTTP calls) | **Integration** — see [Connect data from a conversation](/en/data/connect-in-conversation/) |
| A screen or tool the team opens every day | **App** — see [Apps](/en/apps/what-are-apps/) |

## Where you'll see it

- **Workspace → Connections → Skills** at the bottom of the sidebar: your team's skills. Skills with scripts are marked **Contains scripts**, and ones missing values are marked **Needs environment variables**. Choose **New skill** to describe the method to Kumi, or use **⋯ → Upload skill…** next to it to upload a ready-made `SKILL.md` or ZIP.
- **In conversations**: when Kumi uses a skill, its steps say so. If a value is missing, a **Set value** button appears right under the answer.
- Kumi has a few built-in skills — creating ontologies, connecting data, building apps, creating skills, connecting MCP — that it uses automatically for those jobs.

## Next steps

- [Quickstart: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)
- [Apps: build a reusable team tool from one sentence](/en/apps/what-are-apps/)
- [Extend Kumi with developer tools: skills, MCP and apps](/en/dev/overview/)
