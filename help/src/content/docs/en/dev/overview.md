---
title: "Extend Kumi with developer tools: skills, MCP and apps"
description: What each of the three ways to extend Kumi is for and how to choose — write a way of working as a skill, add Kumi to your AI assistant, or build an app for the team.
type: concept
audience: both
capabilities: [T09, X07]
verified: 2026-10-24
---

Kumi already connects data, builds ontologies and makes apps on its own. When you want to lock in how your team works, or use Kumi's definitions and data from another AI tool, use these three developer options.

## Three ways

| You want to… | Use | Start here |
|---|---|---|
| Give Kumi a way of working, knowledge or a script to follow automatically on related tasks | **Skills** (Agent Skills: `SKILL.md` + `scripts/`) | [Quickstart: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/) |
| Ask Kumi's numbers and set up alerts from Claude Code, Codex, Claude, ChatGPT, Cursor or VS Code | **Kumi MCP server** (OAuth) | [Add Kumi to your AI assistant](/en/dev/mcp-connect/) |
| Give the team a screen they open every day | **Apps** (generated in Kumi from one sentence, using the `kumi` SDK) | [Apps: build a reusable team tool from one sentence](/en/apps/what-are-apps/) |

Two lower-level options, when you need them:

- **Integrations**: connect any business system's HTTP API (API key, Bearer, Basic, OAuth 2.0 and more). Tell Kumi "connect data"; it reads the API docs, drafts the integration and runs a test call, and you confirm and publish.
- **Calls from your own systems**: the owner creates a key under **Workspace settings → API key** and your system starts agent runs with it (available from the Pro plan).

## Rules they all follow

- **People's own permissions**: skills, MCP clients and apps all act as the person using them, with that person's role and asset permissions. Data you can't see stays hidden everywhere.
- **Writes are confirmed first**: any action that changes an outside system shows a confirmation card for a person to approve. Neither a skill's text nor an outside AI can approve on your behalf.
- **The same definitions**: numbers calculated through the ontology are the same in Kumi, in apps and in outside AI tools, and all come with "How it's calculated".
- **Secrets stay hidden**: keys are only entered on connection pages and in a skill's environment variables. Kumi and conversations never see them, and values that show up in script output are hidden.

## Next steps

- [Quickstart: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)
- [Add Kumi to your AI assistant (OAuth)](/en/dev/mcp-connect/)
- [Error codes and limits](/en/dev/ref/errors/)
- [What are skills and when to use them](/en/skills/what-are-skills/)
