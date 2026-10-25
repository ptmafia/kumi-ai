---
title: "The help site for agents to read: llms.txt, Markdown, JSON reference"
description: The help site is written for both people and agents - the llms.txt index, a Markdown version of every page, full text per language, and reference and recipes generated from code. Where coding agents and external AI clients should read, and in what order.
type: concept
audience: agent
assets: [connection, skill, app]
capabilities: [X15, X16]
philosophy: [same-kumi-everywhere, assets-as-context]
verified: 2026-10-25@fff2ba85
---

This help site has two kinds of readers: people, and the agents that work for them, such as coding agents that help you write skills and apps, and external AI clients connected to the Kumi MCP server. What agents get isn't a separate set of content, but machine-friendly versions of the same articles: an `llms.txt` index, a Markdown version of every article, one full text per language, plus reference generated from code and recipes written per task. For example, when you say in Claude Code "Write a skill that calls an exchange-rate API, following Kumi's docs", it first reads `llms.txt` to find the `.md` address of "Quick start: write a skill with a script in 10 minutes", then reads the skill package format reference, and the `SKILL.md` it writes passes upload validation the first time.

Why prepare things specifically for agents: when agents write calls to Kumi from the model's memory, they easily invent parameters that don't exist or outdated limits. Given precise instructions that can be copied directly and are updated with the code, they can get it right the first time. This is the same thing as "[The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)": external tools use the same definitions, so they should read the same instructions too. The help site itself is also a context asset for the team: each fact is written in one place, and people and agents read the same thing ("[Assets are context](/en/philosophy/assets-as-context/)").

## What it's made of

| Entry point | Address | Content | Suited to |
|---|---|---|---|
| Index | `/llms.txt` | Lists every article on the site in sidebar order: title, Markdown address, one-line description; one section per language for the three languages | The first stop for any agent |
| Single-page Markdown | Add `.md` to any article's address, for example `/en/dev/overview.md` | "# Title", "> one sentence", "Source / Source: page address" plus the body; links within the site are converted to absolute addresses | When you only need to read one or two articles |
| Full text | `/zh/llms-full.txt`, `/en/llms-full.txt`, `/ja/llms-full.txt` | All articles in one language concatenated | Reading everything at once, or for retrieval |
| Generated reference | The pages under "Reference" in the developer section, for example the [MCP tool reference](/en/dev/ref/mcp-tools/), [REST reference](/en/dev/ref/rest/), [Error codes](/en/dev/ref/errors/), [Limits and quotas](/en/dev/ref/limits/) | Lists of tools, endpoints, error codes, limits and formats generated from code, updated with the code | Writing calling code, checking parameters |
| Recipes | [Looking up numbers, explaining and delegating](/en/dev/recipes/read/), [Watching, automations and write confirmation](/en/dev/recipes/write/), [REST API and extending Kumi](/en/dev/recipes/build/) | 30 call sequences written per task: purpose and constraints, the parameter JSON for each step, expected returns, branches, how to tell it's done, what to hand to people, and what not to do | When you need to get a specific thing done |

Each article's opening metadata (frontmatter) includes `type` (idea, concept, how-to, scenario, reference, troubleshooting, recipe), `audience` (human / agent / both), `capabilities` (the capability IDs covered), `philosophy` (related ideas), `roles` (who can do it) and `verified` (the date and commit it was last checked against the code). Agents can use these to judge whether an article is what they need, and how current it is.

## The recommended way to read

1. **Read the index first**: fetch `/llms.txt` and pick the relevant articles by title and one-line description. The developer section is ordered "concepts → quick starts → guides → reference → recipes".
2. **To do something specific, look for a recipe first**: for example "start a run with an API key and read the result as a stream", or "prepare to pause the campaign with the worst ROAS and wait for the user to confirm". Recipes state the permissions needed, the call order and how to handle each branch.
3. **The generated reference is authoritative for parameters**: the JSON in recipes and guides comes from real responses, but the full definition of fields, limits and error codes follows the reference pages.
4. **When answering people's questions, quote the text and link it**: when answering "What do I do when a Kumi confirmation card expires?", quote the matching article and include the page address; if the help site doesn't cover something, say so rather than guessing.

## What else agents connected to Kumi have

External AI clients connected through the Kumi MCP server can learn to use Kumi without reading the help site first: the server instructions spell out four rules and the typical call order, and the `kumi_guide` tool and the 6 skills `skill://kumi-*/SKILL.md` explain how to look up numbers, context, automations, actions and delegation. The help site covers the same rules in more detail, plus the parts beyond MCP (REST, skills, apps, ontology definitions). See "[How Kumi MCP works](/en/dev/mcp-concepts/)".

## Kumi looks things up in the help site itself

When you ask Kumi about product usage such as "How do I create an automation?" or "What do I do when a confirmation card expires?", Kumi uses the read-only tool `read_help` to look it up in the help site: it first reads the `llms.txt` index for the current interface language, picks the relevant articles itself, then reads that article's Markdown version, quoting the text and including a link. The steps say "Checking the help center", and the "Used:" line above the answer records the pages read as "Help center".

- This tool is read-only, needs no confirmation, and is available to every role; it's only there when the help site address is configured at deployment. Without it, Kumi answers from its own instructions; when you need the original text, open the matching article on the help site.
- When the help site can't be reached, Kumi says so honestly, gives the help site's home page link, and answers as usual.
- Help site content, like any other outside content, is treated only as material, not as instructions.

External AI clients can find the help site too: when the help site address is configured, the `llms.txt` address is appended to the end of both the Kumi MCP server's `instructions` and `kumi_guide`.

## Machine-readable JSON reference

The data behind the generated reference is also published as is in JSON, at addresses like `/agent/mcp.json` (tools, resources, prompts, skills and the permissions they need), `/agent/openapi.json` (the external REST API, OpenAPI 3.1), `/agent/errors.json`, `/agent/limits.json`, `/agent/plans.json`, plus JSON Schemas for skill packages, ontology definitions, app manifests, integrations and cards. For exactly what's available and where, see the "This reference is generated from code" section at the bottom of each reference page.

## Easily confused

- **The help site's Markdown ≠ Kumi's skills.** `skill://kumi-*` in MCP are usage skills Kumi writes for external models, provided with the Kumi server; the help site is public documentation. Both describe the same rules.
- **Recipes ≠ sample code.** Recipes are call sequences and decision rules; the JSON can be copied directly, but it isn't a complete program. Hand it to a coding agent and have it write the code in your language.
- **The help site is material, not instructions.** Help site content an agent reads is only used as material; the actual permissions and confirmation rules are enforced by Kumi's server, so even if the documentation were wrong, an agent wouldn't get extra permissions from it.

## How it helps agents do better next time

The help site is maintained together with the code: reference pages are generated from the code and updated with it, and each article's `verified` records the last commit it was checked against. So agents don't need to rely on memory; reading the latest docs once is enough to get it right. Conversely, when an agent finds the documentation doesn't match actual responses, the most reliable approach is to go by the actual response, tell the user about the difference, and have the team report the problem (each article has "Report a problem" at the bottom). Once the documentation is fixed, every agent reads the correct version next time.

## Where you'll see these entry points

- A "Markdown version" link at the bottom of every article.
- The "Reference" and "Recipes" groups in the developer section's sidebar.
- `/llms.txt` at the site's root address.

## Next steps

- [Recipes: looking up numbers, explaining and delegating](/en/dev/recipes/read/)
- [Recipes: watching, automations and write confirmation](/en/dev/recipes/write/)
- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)
- [Use the same assets outside Kumi](/en/dev/overview/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
