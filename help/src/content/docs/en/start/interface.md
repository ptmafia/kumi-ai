---
title: "Getting around Kumi: the sidebar, the Workspace menu, ⌘K search and the account menu"
description: Kumi's interface holds only what you use every day, namely New conversation, Waiting for you, your conversation list, the "Workspace" menu and the account menu. Everything else is one ⌘K search away. This page explains where each entry point is, what it does, and the common keyboard shortcuts.
type: concept
audience: human
assets: [conversation, layout]
capabilities: [T16]
philosophy: [say-it, everything-is-an-asset]
roles: [owner, editor, member, viewer]
verified: 2026-10-26@11ca0463
---

Kumi's interface is minimal: a sidebar on the left, and Home or the conversation you're looking at on the right. The sidebar holds only what you use every day ("New conversation," Search, "Waiting for you" and your conversation list). Pages for "managing things" (Ontology, Library, Automations, Connections) live in the "Workspace" menu at the bottom, and personal and workspace settings are in the account menu at the very bottom. For example, Kobayashi, who runs paid media, has a three-step morning routine: open Home and look at "Today," click "Waiting for you 2" in the sidebar and, on one page, approve a pause and answer a question following Kumi's recommendations, then ask the day's questions in the input box. Only once or twice a week does Kobayashi open the "Workspace" menu to look at automations.

The interface is this minimal because in Kumi you get things done by starting with a sentence. Pages are where you "see results and manage things," not a second way of getting things done (see [Say it, and Kumi makes it](/en/philosophy/say-it/)). So the interface doesn't need rows of menus: to do something, say it in the input box; to find something, press ⌘K. The interface itself is an asset too: which entry points are pinned to the sidebar and what Home "Today" shows first can be changed with one sentence, have versions and can be undone (see [Your layout is an asset too](/en/ui/ui-config/) and [Everything is an asset](/en/philosophy/everything-is-an-asset/)).

<!-- shot: sidebar-menus | The expanded sidebar: "New conversation" and search at the top, "Waiting for you 2," the conversation list, and the "Workspace" menu expanded at the bottom (Ontology, Library, Automations, Connections, pinned apps, All apps) -->

## The sidebar, top to bottom

| Position | What's there | When to use it |
|---|---|---|
| Top row | The Kumi logo, the notification bell, "Collapse sidebar" | Check notifications when the bell has a red dot; when collapsed, the sidebar becomes a column of icons |
| Name and growth progress | Only for the workspace Owner when just starting out: the workspace name, with a four-part progress line and "Hatching · 2 / 4" under it; it reads "Hatched · date" once all four are lit, and stops showing after 7 days | See how far your Kumi has grown; click it to return to "Get started with Kumi." See [5 minutes: hatch your Kumi and get your first answer](/en/start/first-answer/) |
| "New conversation" + search button | "New conversation" goes back to Home to start a new conversation; the square button next to it is search (⌘K) | Start something new, find something |
| "Waiting for you N" | Things that need your call: confirmations and questions waiting for you in conversations, actions prepared by automated rules, reviews you're asked to give, and access requests from members. N only counts these blocking items; it shows "N+" when one kind can't be loaded right now | Click it to open the "Waiting for you" page, where each item has Kumi's recommendation and the reason, and you decide with a click (see [Notifications and "Waiting for you"](/en/today/notifications/)). With only items that can wait, it has no number; with nothing at all, it doesn't appear |
| Pinned entry points | Pages or apps you've pinned to the sidebar from the "Workspace" menu (up to 6) | Apps, automations and other things you use every day; see [Your layout is an asset too](/en/ui/ui-config/) |
| "Conversations · All ›" | The conversation list, grouped into "Today," "Previous 7 days" and "Older." Conversations produced by automations are here too | Go back to an earlier conversation; "All ›" opens the page with all conversations |
| "Workspace" | A menu that opens upward (see the next section) | Manage ontologies, assets, automations, connections and apps |
| Account row | Your avatar, name and current workspace | Opens the account menu |

Markers in the conversation list: "Running" means Kumi is still working; "New result" means it finished and you haven't looked yet; "Awaiting approval" means a confirmation card is waiting. Each conversation's menu has "Rename," "Export JSON," "Archive" and "Move to Trash."

Viewers don't have "New conversation," so search takes a full row, and their Home is "Shared with me."

## The "Workspace" menu

Click "Workspace" at the bottom of the sidebar and the menu opens upward:

| Menu item | What it opens |
|---|---|
| Ontology | The shared ontology and scenario ontologies: types, metric definitions, background info, automated rules (see [Ontology](/en/ontology/what-is-ontology/)) |
| Library | The team's pages, files, saved answers, data tables, layouts and more (see [The Library](/en/assets/library/)) |
| Automations | Scheduled automations and condition-based automated rules, with a count (see [Scheduled automations](/en/today/automations/)) |
| Connections | Four tabs: Integrations, Skills, MCP, Agents (see [Connections](/en/data/connections-overview/)) |
| Pinned apps | Apps you've pinned, up to 3 shown; the app you're currently viewing is temporarily added after them, marked "Viewing" |
| All apps | The app directory: Explore, Mine, Installed (see [Apps](/en/apps/what-are-apps/)) |

On an app's page, a ⋯ appears next to the "Workspace" row, holding that app's actions.

## The account menu

Click the account row at the very bottom of the sidebar:

- **Workspaces** (submenu): every workspace you've joined and your role in each; "New workspace." Each workspace keeps its own ontology, connections, memory and conversations.
- **Plan status**: billed workspaces show a line here. For the Owner it opens "Plans & billing"; for everyone else, "Usage."
- **Workspace settings**: Kumi assistant, Model connections, Members, Plans & billing, Usage, API key, Connected apps, App publishing, Sharing, Audit log, Data & storage, Personalization. Which ones you see depends on your role; the Owner sees all of them (see ["Kumi assistant" settings](/en/team/kumi-settings/)).
- **Account settings**: display name, email (can be changed; requires verifying again), password (see [Account, language and multiple workspaces](/en/account/profile/)).
- **Personalization**: your personal memory "About you," actions that run automatically, and reminder settings for Home "Today" (see [Memory and team instructions](/en/memory/memory/)).
- **Language**: 简体中文, English, 日本語. Kumi replies in the language you ask in.
- **Also email me automated rule alerts (once a day)**: only appears when the deployment has an email service configured and this workspace has automated rules that alert other people.
- **Sign out**.

## ⌘K search

<!-- shot: search-k | The ⌘K search box: "ROAS" typed in, results grouped into "Ontology," "Library," "Automations," "Conversations" -->

On any page, press **⌘K** (Mac) or **Ctrl K** (Windows and other systems), or click the search button in the sidebar, to open "Search conversations, apps, ontology, library, and settings…". Results are grouped:

| Group | What you can find |
|---|---|
| Apps | App names; inside an app, also "Keep improving "…"" |
| Pages and settings | Each page and every item under "Workspace settings → …". Searching "invite" or "teammate" also finds "Members" |
| Ontology | The shared ontology and scenario ontologies, plus their object types and metrics |
| Library | Pages, files, tables and more, with the type on the right |
| Automations | Automations and automated rules |
| Conversations | With nothing typed, "Recent conversations"; once you type, matches by conversation name and last question, including archived ones, marked "Archived" |
| Agents · Start a new conversation | Pick a dedicated agent to start a new conversation with (not for Viewers) |

The Apps, Pages and settings, Ontology, Automations and Agents groups support full pinyin and pinyin initials (for example, typing kfzs finds "客服助手," a Chinese-named "Customer service assistant"), treat hiragana and katakana as the same, and ignore full-width vs. half-width, spaces and punctuation. When you type several words, all of them must match. Conversations and Library are searched as text on the server and don't understand pinyin. When there are too many results, a group ends with "View all N …". Use ↑↓ to move and Enter to open.

## Home

From top to bottom: a greeting; after a platform is connected, "… connected — ask away" and the definitions "Confirm" (the first time a platform is connected); the "Ask Kumi…" input box; "Today" under the input box, with up to 3 things worth a look (see [Home "Today"](/en/today/today/)); and below that, "Try," a few questions you can click directly, based on your data and what you've been working on recently.

## Common keyboard shortcuts

| Keys | What it does |
|---|---|
| ⌘K (Mac) / Ctrl K (other systems) | Opens search. Works in the input box too, but not in rich-text editors, in input boxes inside dialogs, or while an input method is composing; combinations with Shift or Alt don't count; in text boxes on a Mac only ⌘K works (Ctrl+K is reserved for the system's "delete to end of line"); and it doesn't trigger while a confirmation dialog is open |
| Enter | Sends a message; Shift+Enter adds a new line. You can change sending to ⌘/Ctrl+Enter under "Message settings" → "Send key" in the input box |
| ↑ (when the input box is empty) | Brings back the last message you sent |
| ↑ / ↓ (in the conversation list) | Moves between conversations; Shift+F10 opens that conversation's menu |
| E (on an app's page) | Keep improving this app |
| Tab (right after a page opens) | Shows "Skip to main content" |

## Narrow screens and collapsing

- Screens 1200 pixels wide or more: the sidebar is expanded or collapsed according to your last choice.
- 768–1199 pixels: collapsed to a column of icons by default; expanding is temporary. From top to bottom, the icon bar has expand, the bell, New conversation, search, Waiting for you, Conversations and pinned entry points, with "Workspace" and your avatar at the bottom.
- Below 768 pixels: a bar across the top (menu, logo, bell, New conversation), and the sidebar slides in from the left.

## What Kumi does, what you do

| What you want | Kumi does | You do |
|---|---|---|
| Start something | Carries on in a new conversation, starting a build when needed | Click "New conversation" and say one sentence |
| Find something | Searches each group by name and keyword | Press ⌘K and type a few characters |
| Handle checkpoints | Gathers everything waiting for your go-ahead into "Waiting for you", puts it in order, and writes the recommendation and reason | Click once: allow, answer, approve or reject; undo if you clicked the wrong thing |
| Adjust the layout | Shows a "Now / After" comparison confirmation card; takes effect as soon as you confirm | Say how you want it arranged; confirm or undo |

## Not sure where something is? Just say it

> Put the stocking list in the sidebar

> Show goal progress first in Home "Today"

> Where's that Singles' Day review from last time?

For the first two, Kumi shows a layout confirmation card, and the change takes effect as soon as you confirm. For the third, Kumi searches the workspace assets you have permission to see and gives a link you can open in its answer. To start from a complete work scenario, see [A scenario is a combination of assets](/en/scenarios/overview/).

## How it helps Kumi understand you better

The sidebar and "Today" are both drawn from your layout. Say "I check automations every day, put it back in the sidebar" or "Show goal progress first in Home "Today"," and Kumi shows a before/after confirmation card; the change takes effect as soon as you confirm, with "Undo" at the bottom. The Owner can also change the team's default layout, so new colleagues see the layout the team agreed on from the moment they join (see [Your layout is an asset too](/en/ui/ui-config/)).

## Easy to mix up

- **The "Workspace" menu isn't "Workspace settings."** The former is at the bottom of the sidebar and holds the team's ontologies, assets, automations, connections and apps; the latter is in the account menu and holds settings such as members, models and plans.
- **"Pinning" an app isn't the same as putting it in the sidebar.** Pinned apps appear in the "Workspace" menu. To have one appear directly in the sidebar, say "Put the stocking list in the sidebar." That changes your layout.
- **"Waiting for you" isn't notifications.** Notifications tell you what happened, and reading them is enough. "Waiting for you" holds things that only continue once you click (confirmations, answers, reviews, actions prepared by rules), and they leave the list once you've decided.
- **Counterexample**: looking for a "Create automation" or "New ontology" form on a settings page. There's no such form. Just tell Kumi, or click "Ask Kumi to create" on the relevant page.

## Permissions

- Every role can use the sidebar, search and the account menu. Viewers don't have "New conversation," and their Home is "Shared with me."
- Which items you see in "Workspace settings" depends on your role: the Owner sees all of them; Editors see Kumi assistant, Model connections, Usage, Connected apps, Data & storage and Personalization; Members and Viewers see Model connections, Usage, Connected apps, Data & storage and Personalization.

## Next steps

- [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/)
- [The input box: "+", @, /, thinking level and approval mode](/en/ask/composer/)
- [Notifications and "Waiting for you"](/en/today/notifications/)
- [Your layout is an asset too: adjust the sidebar and "Today"](/en/ui/ui-config/)
