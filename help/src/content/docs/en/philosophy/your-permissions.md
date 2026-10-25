---
title: One Kumi, acting with your permissions
description: Each workspace has a single main assistant, Kumi. It uses every ontology, asset, connection and skill you have permission for, with no setup first. What you can't do, it can't do for you either.
type: philosophy
audience: both
assets: [file, automation, app, agent]
capabilities: [L06, R05, P04, T15]
philosophy: [everything-is-an-asset, one-gate]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Each workspace has a single main assistant: **Kumi**. On Home and in new conversations you talk to it directly. You don't have to pick a bot first or connect capabilities to it first: it uses every ontology, asset, connection and skill you **have permission for**. The reverse also holds: what you can't see, it can't see for you; what you can't do, it can't do for you. For example, Kobayashi is an Editor and asks "What was ROAS by channel last week?" Kumi uses the shared ontology and scenario ontologies Kobayashi can see and the Meta and Google Ads connections Kobayashi can use. If Chen, a Viewer, asks the same question, Kumi answers only with Chen's permissions; it won't hand Kobayashi's private review to Chen on the grounds that "Kumi can see everything."

Why design it this way? Making users pick a bot and configure its capabilities first pushes the system's structure onto people: you'd have to know the difference between a "data analysis assistant" and a "report assistant," and which one is connected to which data source. And permissions are the foundation of team governance; an assistant must never become a back door around them. If an assistant ran on a super account and anyone who asked could query all the data, every sharing setting would be meaningless. In the [asset loop](/en/philosophy/everything-is-an-asset/), this principle guarantees that when assets are **combined** and used as **context**, they always respect their own sharing settings. The more assets and combinations you have, the more solid permissions need to be.

## What it looks like in Kumi

### One Kumi, no setup first

On Home and in new conversations you talk to Kumi directly. Each time Kumi runs, it works out what it can use this time from the permissions of **the person who started it**: the published ontologies they can see, the integrations and MCP they can use, the skills they can see. When you're granted access to a new scenario ontology, your next question can use it; when access is revoked, your next question can't. The Owner can turn off a particular connection or skill for Kumi under "Workspace settings → Kumi assistant → Available connections and skills," which applies to everyone.

### Dedicated agents: assistants with a fixed scope

When you need an assistant with a fixed scope and fixed instructions, such as an "Ad analysis" agent for automated rules or a "Singles' Day assistant" that only answers questions about the big sale, tell Kumi "Build me an agent that specializes in analyzing…". Dedicated agents are mainly for automated rules, apps and team workflows. In a conversation, you can mention one through "+ → Ask another agent" or by typing `@`, and above the input box it says "This message goes to Singles' Day assistant." It only uses the capabilities you picked for it, and you can only pick from what you have permission for. See [Dedicated agents](/en/agents/what-are-agents/).

### Four roles

| Role | What it can do |
|---|---|
| Owner | Manages members, model connections, API keys, workspace settings and "Kumi assistant" settings. There can be several; at least one must remain |
| Editor | Creates and changes ontologies, agents, skills, integrations, apps and more; publishes and reverts to draft |
| Member | Uses Kumi and published agents and apps, handles confirmations in their own conversations, organizes their own output; can't change configuration |
| Viewer | View only, no editing; Home has no input box |

Only Owners and Editors use Editor seats. See [Roles and permissions at a glance](/en/team/roles/).

### Assets are shared by visibility and permissions

Every asset has an Owner. You can share it with specific people as **Can view**, **Can edit** or **Can manage**. Assets in a folder follow the folder's permissions, and permissions on a folder apply to everything inside it. Content is private by default. **Not even the workspace Owner can see other people's private content.** The final permission is also capped by role: a Viewer granted "Can edit" can still only view. See [Sharing and permissions](/en/assets/share-permissions/).

![Sharing settings: the Owner and people with "Can manage" can change sharing; "Workspace members" sets who can see it, with specific members added below](/screenshots/en/share-dialog.webp)

### Things that run in the background run as a person

Automations and automated rules have no "system account." They run with a **Runs as** identity and read data, call integrations, create conversations and use credits with that person's permissions at the time. The rule is: **whoever last changed "what it does and where the result goes" is who it runs as.** If someone else changes what your automation does, it switches to running as the person who changed it, and you're notified. The confirmation card says so in advance: "After you save, it will run as you, and the original creator will be notified." When the creator leaves the workspace or is downgraded to Viewer, the automation pauses, and the Owner can take it over or delete it. See [Manage automations](/en/today/manage-automations/).

### External clients: you can only grant permissions you already have

When you connect Kumi from an AI tool you use, the authorization page has you choose a workspace and tick permissions: "Look up data and context (read-only)" is required; "Let the Kumi assistant do tasks for you" and "Submit changes" are optional. You can only grant permissions you already have. What an external client can ultimately do is the **smaller** of your role and the granted scope. API keys can likewise be limited by role, accessible agents and expiry. See [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/).

### Apps need your consent too

When a team app needs to read the ontology, read or write data tables, or call integrations, it asks for your consent to those permissions the first time you open it, and you can revoke them later in the app's settings. Apps call these capabilities as **the person using them**, so they never get more permission than you have; write actions show the same confirmation card. See [Open, install, authorize and pin apps](/en/apps/use-install/).

## Where people come in

- **Sharing is your decision**: assets are private by default; who you share with and at what level is up to you.
- **The Owner manages the boundaries**: member roles, which connections and skills Kumi can use, and whether external clients may connect.
- **Takeover and handover**: when a member leaves, the Owner names a recipient, and that member's assets and automations are handed over. See [Transfer ownership and hand over when a member leaves](/en/assets/transfer/).

## How this differs from what you're used to

- **Bots that use a super account**: connected data sources are open to everyone who asks, and permissions only exist at the report layer. Kumi always runs with the permissions of the person who started it, and even background automations have a specific Runs as identity.
- **You have to build an agent before you can start**: you have to set up an assistant and connect data sources and tools before you can ask the first question. In Kumi, you can talk to Kumi in the first minute of a new workspace; dedicated agents are something you build only when you need a fixed scope.
- **Scheduled jobs created by people who've left keep running**: they run on the permissions of someone no longer on the team, and nobody knows what they do. Kumi's automations pause automatically when their creator leaves and wait for the Owner to decide.

## Where it sits in the loop

Permissions are the loop's guardrails: assets have an Owner when they're **built**; when they're **combined** into scenarios, each one's sharing settings still apply; when they're used as **context**, Kumi reads only the part you're allowed to see. Because permissions are solid, the team can let assets pile up and interconnect more and more.

## Common questions

<details><summary>Can the Owner see my private assets?</summary>

No. Assets are private by default. The workspace Owner manages the team's configuration assets and content that's been shared, but can't see anyone else's private content either. Personal memory is visible only to you.
</details>

<details><summary>What happens to what a colleague built after that colleague leaves the team?</summary>

When the Owner removes a member, they must name a recipient. The member's assets go to the recipient, the member's permissions are revoked along with them, and their API keys are revoked. Automations the member created pause, and the Owner can take them over (after which they run as the person who took over) or delete them.
</details>

<details><summary>If I'm changed to a Viewer, will my automations keep running?</summary>

No. When the Runs as user is downgraded to Viewer, the automation pauses automatically, because a Viewer can no longer do these things under their own identity. When someone who can manage it resumes it, that counts as taking it over, and it runs as the person who resumed it from then on.
</details>

## Further reading

- [Roles and permissions at a glance](/en/team/roles/)
- [Sharing and permissions: Can view / Can edit / Can manage, folder inheritance, links](/en/assets/share-permissions/)
- [Dedicated agents: when you need one, and @-mentioning it in a conversation](/en/agents/what-are-agents/)
- [Manage automations: Runs as, taking over, pausing, limits](/en/today/manage-automations/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
- [Data security and privacy](/en/account/privacy-security/)
