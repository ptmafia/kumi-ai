---
title: "Apps: turn analysis into tools your team uses every day"
description: Turn the analysis you redo every week into a tool your team opens every day. Say what you want, Kumi builds it and shows you a preview, and you confirm to publish. Numbers in apps use the same definitions as Kumi, and writes still need confirmation.
type: concept
audience: both
assets: [file, app]
capabilities: [L09, P01, P03, P05, P06, P08, P10, P11, X11]
philosophy: [everything-is-an-asset, say-it, your-permissions]
roles: [owner, editor, member]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

An app is a small tool built with Kumi that your team opens and uses every day: a dashboard, a form, an approval flow, a weekly report generator. For example, Zhou, who runs ads, has to answer the same question every Monday: "How did ROAS look last week for the campaigns I own, and which ones should be stopped?" Zhou tells Kumi "Build a dashboard: weekly ROAS for the campaigns I own, with a pause button next to each". Kumi builds it in the conversation and shows Zhou a preview. Once Zhou confirms and publishes, the dashboard is pinned in the "Workspace" menu, and anyone on the team who opens it can use it.

Analysis that scatters once it's done is the most common waste in marketing teams: this week's review lives in a chat history, and next week you ask from scratch again; the dashboard lives in another system, and its definitions don't match Kumi's answers. An app turns one analysis into an **asset** that stays, can be shared, and can keep being improved (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). It doesn't start from scratch: when an app reads the ontology, it uses the same definitions as Kumi; writes (such as pausing a campaign) bring up the same confirmation card; and whoever opens it can only see and change what they already have permission for. Building an app works like everything else: say one sentence, Kumi builds it, and you only confirm (see [You say it, Kumi builds it](/en/philosophy/say-it/)).

## What an app is made of

| Part | What it is | Who manages it |
|---|---|---|
| Pages | The app's own interface, filling the content area when opened in Kumi; it can also appear as a card in a conversation | Kumi builds it, the author keeps improving it |
| Permissions | Capabilities the app uses when opened, for example "Read the shared ontology (metrics, objects)", "Search and read the assets you can view (pages, files, tables, conversations and more)", "Run the ontology action "Pause campaign" (asks you to confirm every time)" | Each user confirms them the first time they open it, and can revoke them later |
| Data tables | Records the app stores itself, such as form submissions and approvals. Split into "mine only" and "shared across the whole workspace" | Travel with the app, and also appear in the Library |
| Tools for agents | An app can provide tools for agents to call in conversations | Each user ticks which agents can use them |
| Versions | Each publish keeps a version, and you can go back to an older one | The author and people granted "Can modify" |
| Who can use it | Just me, everyone in the workspace, specific people | Only the author can change it |

The app itself is an asset in the Library: it can be shared, put in a folder, disabled and deleted. Its data tables are assets too, and can be viewed, filtered and exported in the Library.

## What Kumi does for you, and what you do

| Kumi does | You do |
|---|---|
| Finds out who it's for, which numbers to show, and whether it needs to take actions | Say what you want and answer the one or two questions it asks |
| Writes the code, builds it, and opens a preview on the right side of the conversation | Look at the preview and say what's wrong directly |
| When the code uses permissions it didn't request, adds them before publishing | Click allow on the publish confirmation card |
| After publishing, installs it for you and pins it to the "Workspace" menu | Decide whether to share it with colleagues |
| Next time you say "keep improving", reads the source code and every version's change notes | Say what to change; you can attach screenshots or @ assets |

## How to build one with one sentence

> Build a dashboard: weekly ROAS for the marketing initiatives I own, with a pause button next to each.

> Build a form for each region to fill in stock needs for the big sale, collected into one shared table that can be filtered by region and exported as CSV.

> Build a weekly report generator: I fill in a few things done this week and issues, and it turns them into a weekly report in a fixed format that can be saved to the Library.

> Publish the "Singles' Day review" page in the Library as an app.

The first three put Kumi into "create an app" mode, and the page header shows **Building app**; the last goes through "Publish as app". See [Build an app with one sentence, or from a template or asset](/en/apps/create-app/).

## How it fits into your scenarios

Apps are the "tool layer" of a scenario. Take [Watch your ads every day](/en/scenarios/daily-ad-watch/): the ontology defines ROAS, connections bring in Meta and Google Ads data, an automated rule alerts you when ROAS stays below 1.5 for 3 days in a row, and the dashboard app is where you and your colleagues look every day, see everything at a glance, and pause on the spot. "Pause" in the app uses the action defined in the ontology: it's the same action, the same confirmation card and the same audit record as asking Kumi to pause in a conversation. For more combinations, see [Scenarios are combinations of assets](/en/scenarios/overview/).

## How it helps Kumi understand you better next time

- **Same definitions**: apps calculate with the ontology, and their source text matches the "Sources" on Kumi's cards word for word. When the team changes a definition, the numbers in the app change with it, so you never get "one number on the dashboard and another from Kumi".
- **Data flows back**: an app's data tables go into the Library. Later, when you ask Kumi "What did all regions' stock requests add up to last month?", it can read those tables with your permissions.
- **Remembers the history**: when Kumi builds an app, it saves the source code and change notes for every version, and reads them first the next time you "keep improving", so you don't need to explain everything again.
- **For agents**: tools provided by an app can be ticked for a particular agent so it can call them directly in conversations.

## Easily confused

- **An app is not a "Connected app".** The latter is a connection you authorize for an external client (for example the AI assistant you use) to access Kumi, managed in "Workspace settings → Connected apps". See [Connect Kumi in your AI assistant](/en/dev/mcp-connect/).
- **An app is not a skill.** A skill is a method written for Kumi, with no interface; an app is an interface for people. "Which format to write the weekly report in" is a skill; "a small tool that produces a weekly report from a few bullet points" is an app. See [Skills: save your methods](/en/skills/what-are-skills/).
- **Kumi's built-in forms and landing pages aren't apps you build.** They sit under "Built into Kumi" at the top of All apps, update with Kumi and need no install; each has its own editor where the AI on the right keeps editing in the same conversation, and responses, leads and landing page numbers go straight into the ontology. See [Collect survey answers and leads with forms](/en/apps/forms/) and [Turn ad clicks into results with landing pages](/en/apps/landing-pages/).
- **An app is not an HTML page.** A page in the Library can only be viewed; once published as an app, it gets an address, can be pinned and can be shared. An app published directly from a page requests no permissions; it's a display-only page.
- Counterexample: "Screenshot this week's ROAS and send it to me" is just an answer and doesn't need to become an app. Only things you'll open again and again, or that colleagues will use, are worth making into apps.

## Where you'll see it

- **The "Workspace" menu at the bottom of the sidebar**: **Pinned apps** lists up to 3, with **All apps** below.
- The **All apps** page has three tabs: **Explore** (the app store and apps colleagues shared), **Mine** (apps you made, including those **In progress**), and **Installed**.
- **⌘K**: type the app's name to open it directly.
- **In conversations**: after publishing, Kumi shows a "Published app" card; when an app's tool is called, its interface is embedded right in the conversation, and you can **Open in side panel** or **Open on app page**.
- **Sidebar**: to have an app show up directly in the sidebar, tell Kumi "Put the spend dashboard in the sidebar". See [The interface is an asset too](/en/ui/ui-config/).

<!-- shot: apps-explore | The "All apps" page: "New app" and ⋯ in the header, Explore / Mine / Installed tabs, with app cards below -->

## Permissions and plans

- **Building apps**: Owners and Editors. Members and Viewers can use apps shared with them but can't create new ones.
- **Prerequisites**: the workspace must have "App publishing" turned on (the owner turns it on in "Workspace settings → App publishing"), and the platform must have the execution service enabled. When these aren't met, "New app" explains what's missing, and editors can click **Notify owner**.
- **Apps run as the person using them**: reading data, reading assets and calling agents all use the permissions of whoever opened it. Apps can't get anyone's keys.
- **Plan limits** (number of apps / data capacity per app / rows per table):

| Plan | Apps | App data | Per table |
|---|---|---|---|
| Free | 2 | 5 MB | 10,000 rows |
| Starter | 5 | 20 MB | 50,000 rows |
| Pro | 20 | 100 MB | 200,000 rows |
| Enterprise | Unlimited | 100 MB | 200,000 rows |

When you hit the app limit, creating a new one shows a message with the plan name, for example "The Starter plan allows up to 5 apps. Existing apps keep working; upgrade to create more". Pausing campaigns, adjusting budgets and other changes to ad platforms through integrations from inside an app require Starter or above (Free shows "The Free plan can't change ad platform settings through integrations. Upgrade to use it"). See [Plans, credits, seats and billing](/en/account/plans-billing/).

## Next steps

- [Build an app with one sentence, or from a template or asset](/en/apps/create-app/)
- [Open, install, authorize and pin apps](/en/apps/use-install/)
- [Keep improving apps, versions and rollback](/en/apps/iterate-versions/)
- Want to write an app yourself: [Write an app that reads the ontology and has write tools](/en/dev/app-quickstart/)

## Related ideas

- [Everything is an asset](/en/philosophy/everything-is-an-asset/)
- [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
