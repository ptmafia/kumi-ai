---
title: "Conversations: a conversation is an asset too"
description: A conversation is where you and Kumi get a job done together. The question, the data fetching, the cards, the confirmations and the conclusion all stay in it. You can follow up, share it and save from it, and it becomes context for Kumi's next answer.
type: concept
audience: both
assets: [conversation]
capabilities: [C01, C02, C12, C13, C14, C18, C19, C20, C21]
philosophy: [everything-is-an-asset, assets-as-context]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@t-trust
---

A conversation is where you and Kumi get a job done together: you say a sentence, Kumi pulls data, calculates and shows cards, stops to ask you when it needs your decision, and finally gives a conclusion. For example, Zhou, who runs paid media in the "Kumi Demo" workspace, asks "What was Meta's ROAS last week, and which campaigns dragged it down?" This conversation keeps: Zhou's question, every step of Kumi fetching from Meta, a ROAS metric card, a table broken down by campaign, notes on the definition and dates, and a second-round conclusion after Zhou's follow-up. When the conversation ends, all of it is still there, and you can open it next week and keep asking.

A conversation is itself an asset. In the traditional way of working, analysis ends up scattered across chat histories and screenshots, and next time you have to explain the business from scratch. In Kumi, a conversation is like any other asset: it has an Owner and permissions, can be shared, and can be restored within 30 days of going to Trash; good answers in it can also be saved to the Library on their own (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). At the same time, a conversation is context for Kumi: its summary is organized into your personal memory, and conclusions you save can be referenced by your next question, so the longer you use Kumi, the better it understands your business (see [Assets are context](/en/philosophy/assets-as-context/)).

## What a conversation is made of

| Part | What you see | What it's for |
|---|---|---|
| Your message | The original question, plus attachments, referenced assets and skills you chose | Says what needs doing; attachments and references are this turn's materials |
| Work card | The title says what Kumi is doing (for example "Working on it"), with "Step N · elapsed time" on the right; when done, "N steps · elapsed time" | Collapses fetching, calculating and file reading, which you can expand step by step when needed |
| Live progress | "Fetching data from Meta · 3 of 8 parts done," "Meta is rate-limiting requests. Continuing in 20s" | Tells you what's slow, so you're not left waiting blindly |
| Interactive cards | Metric cards, tables, charts, comparisons, checklists, ad and email previews | Lay numbers and options out clearly, with a source for every number |
| Question cards and confirmation cards | "Needs your answer," "Approval needed: …" | Kumi only stops when information is missing or something is about to change, and waits for your decision |
| "Used:" | A line of tags above the answer (under the byline, before the steps and the text), such as "Ontology · Shared ontology," "Asset · Last week's ad review," "Memory · 2," each with its source (queried data, read content, you referenced it in your message…) | Shows at a glance which context this answer used |
| Final answer | The written conclusion | Keeps the conclusion and its basis together |
| Ask next | Up to 3 buttons under the answer, such as "Break down by campaign" | Click one to send it as your next message |

A conversation has only one answerer, which can't be changed once the conversation is created. In a conversation with Kumi, the header shows only Kumi's logo; in a conversation with an agent, the header says "with {agent name}," and hovering shows "This conversation's agent · can't be changed after the conversation starts." To have a different agent answer a particular message, use **Ask another agent** under "+" in the input box; see [The input box](/en/ask/composer/).

## What Kumi does for you, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Understanding the question | Identifies the metric, time and definition, and decides whether to ask first | Say what you want the way you normally talk |
| Fetching and calculating | Pulls live data with the team ontology's definitions, calculated on the server, no mental math | Nothing; pick one when there are several definitions |
| Showing | Shows cards, checks the source of every number, and states which choices it made for you | Look at the cards; click "How it's calculated" when needed |
| Changing things | Prepares what will change and a preview, and shows a confirmation card. When the conversation is set to "Auto-run," most write actions run directly and are recorded in the audit log, but always-confirmed actions such as changing ad platforms, creating rules and automations, and publishing the ontology still show a card | Allow, Edit and run, have Kumi redo it with "No, change it to…," or Deny |
| Keeping things | Names the conversation automatically; organizes the conversation summary into memory | Save answers worth reusing to the Library, and share them with colleagues |

## Start a conversation with one sentence

Just say it in the Home input box. Once sent, Kumi creates a conversation automatically and names it (in the language of your sentence):

> How much did we spend on Meta last week, and what was ROAS?

> How many pairs of the silver-gray running shoe did we sell on Shopify this month, compared with last month?

> Make a trend chart of daily spend and conversion value during the Singles' Day warm-up.

> Write three versions of Meta ad copy for the silver-gray running shoe, and I'll pick one.

Kumi answers in the language of your most recent message: ask in English and it answers in English, even if words like ROAS or campaign are mixed in. If you explicitly ask for another language, it switches.

## How a conversation works

- **Numbers first, explanation after**: for simple questions about one metric over one time period, Kumi shows the metric card first and adds the explanation afterwards, with 2–3 follow-up questions below. See [Ask about your data in one sentence](/en/ask/ask-data/).
- **Fill in what's missing right here**: when you ask about a platform that isn't connected yet, "Meta data isn't connected yet" appears under the answer with **Connect Meta** and **Upload a spreadsheet**; once it's connected, Kumi goes back and finishes answering the original question. See [Connect data in conversation](/en/data/connect-in-conversation/).
- **You can interject while it runs**: while Kumi is working, you can add requirements ("US only") and choose **Interject**, **Queue** or **Ask in the next run**, or stop it. See [What you can do while it runs](/en/ask/running/).
- **One job split into several done at once**: for example "How did Meta and Google Ads each perform last week?" Kumi may split it into two subtasks that fetch at the same time, and the work card says "Working on 2 things at once."
- **Change and ask again to create a branch**: click **Edit & resend** on a message or **Regenerate** on the last answer, and a new branch is created in the same place; switch between them with "‹ 1 / 2 ›."
- **Tell us when an answer is wrong**: in the row of buttons under an answer there's a thumbs-down (hover text "This answer is wrong"). Click it, write what's wrong ("spend doesn't match the ad platform," "ROAS uses the wrong definition," or nothing at all) and click **Send**. The start of the answer and a link to the conversation go to the Kumi team to look into; afterwards the icon is filled in, and you can add more. Viewers can use it too. If you just want Kumi to fix it this time, say "That's not right, …" in the message box. See [Correct it once](/en/ask/how-calculated/).
- **Long conversations get condensed**: when a conversation gets very long, earlier parts are condensed into a summary, and the conversation says "Earlier messages were condensed into a summary"; everything after the summary stays complete.

## Notices in the conversation

When Kumi runs into something it can't do itself and needs you to handle, it puts a notice in the conversation, with a button that takes you straight there. Notices appear in three places:

| Where | Notice | What happened | Where to handle it |
|---|---|---|---|
| Under the answer | "Meta data isn't connected yet," with **Connect Meta** and **Upload a spreadsheet** | The platform you asked about isn't connected | [Connect data in conversation](/en/data/connect-in-conversation/) |
| Under the answer | ""Meta Ads" is read-only for now, so this can't be done yet: pause campaigns," with **Turn on write access** | The connection only has read access | [Turn on write access](/en/data/write-permissions/) |
| Under the answer | ""Weekly report method" needs the environment variables …," with **Set value** | A skill's script is missing environment variables | [Use skills in a conversation](/en/skills/use-skills/) |
| In the answer text | "The authorization for "Ptengine" has expired, so it wasn't used this time." | A connected MCP server's authorization expired or it can't be reached. The workspace Owner sees **Reauthorize "Ptengine"**; everyone else sees "Ask the workspace owner to reauthorize it." and **Check the connection** | [Troubleshooting connections](/en/troubleshoot/connections/) |
| Above the input box | "You've used all credits for this month. New questions can't be sent for now" | The workspace is out of credits. The Owner sees **Buy credits** / **Upgrade**; everyone else sees "The owner has been notified" | [Plans and billing](/en/account/plans-billing/) |
| Above the input box | "Memory updated (2) · Manage memory" | Kumi organized memories about you | [Memory](/en/memory/memory/) |

## Managing conversations

"Conversations" in the sidebar lists recent conversations; click **All ›** to open the "All conversations" page:

- **Search**: search by conversation name or something you asked ("Search names or questions").
- **Filter**: next to the search box, switch between **Active / Archived**; under **Filters**, choose "Sources" ("Conversation," "Trial" (created when trying an agent from its edit page), "From apps," "External systems" (called via API keys)), and, when there are several agents, "Answered by."

The row menu for a conversation in the sidebar has **Rename**, **Export JSON**, **Archive** (or **Unarchive**) and **Move to Trash**. The **⋯** (Conversation actions) at the top right of a conversation page has the stats at the top, **Share conversation…**, **View run trace**, **Export JSON**, **Archive** and **Move to Trash**. To rename on the conversation page, click the conversation name in the header ("Click to rename").

| Action | What it does | Who can do it |
|---|---|---|
| Stats (top of ⋯ on the conversation page) | "Turns: N · Tool calls: N" | Anyone who can see the conversation |
| Share conversation… (⋯ on the conversation page) | Opens sharing settings so colleagues can see the conversation; see [Sharing and permissions](/en/assets/share-permissions/) | People with manage rights on the conversation: its creator, and the workspace Owner for conversations that aren't private |
| View run trace (⋯ on the conversation page) | Time taken and status for every step of the run (sensitive information hidden) | Anyone who can see the conversation |
| Rename | Up to 120 characters | People with edit rights on the conversation |
| Export JSON | Downloads the whole conversation as one file | Owners and Editors with edit rights |
| Archive / Unarchive | Once archived, the conversation is read-only and says "This conversation is archived."; click **Unarchive to continue** to keep asking | People with edit rights on the conversation |
| Move to Trash | No confirmation dialog; the notice offers undo. Can be restored from Trash in the Library within 30 days | People with manage rights on the conversation |

While a conversation is running, **Archive** and **Move to Trash** are unavailable, and the menu says "This conversation is running. Stop the run first."

## Who can see your conversations

- New conversations are visible only to you by default. Not even the workspace Owner can see other people's private conversations that haven't been shared.
- With **Share conversation…** you can give workspace members view or edit access, and generate a workspace link; conversations can't have public links.
- When a workspace Viewer opens a conversation shared with them, the input box says "You're a viewer and can't send messages," and they can't handle confirmation cards or question cards. Confirmation cards and question cards can only be handled by the person who started that run.
- The content of assets you @-reference is written into the conversation; above the input box there's a reminder: "Referenced content is added to this conversation. Anyone who can see the conversation can see it too."
- When a member leaves the workspace, their conversations are archived rather than handed over to anyone; see [Transfer ownership and hand over](/en/assets/transfer/).

## How it helps Kumi understand you better next time

- **Conversation summaries go into memory**: some time after a conversation ends, Kumi organizes "About you" (your role, projects you're working on, preferences) and the conversation summary into your personal memory, visible only to you and deletable.
- **Good answers become assets**: click **Save to Library** under an answer, then reference it with **@** later, or let Kumi find it in the Library based on what you mean (the steps say "Search assets for "weekly report"").
- **Referenced assets travel with the conversation**: assets you @-referenced in this conversation can be read in later turns too; "Referenced in this conversation" in the header lets you view and remove them.

## Easy to mix up

- **A conversation isn't a chat history**: a chat history is just text; in a conversation, every number can be traced to its definition, fetch time and the rows used in the calculation, and confirmation cards record who allowed what and when.
- **A conversation isn't the same as a saved message**: conversations don't appear in the Library's "All types" list by default (it says "All types (excluding conversations)"); to see conversations, go to the "All conversations" page. An answer worth reusing should be saved as a "Message" asset.
- **Automation conversations**: each automation run also produces a conversation, marked "Automation" in the conversation list; see [Automations](/en/today/automations/).

## Next steps

- [Ask about your data in one sentence, and understand the definitions and evidence in the answer](/en/ask/ask-data/)
- [The input box: "+", @, /, thinking level and approval mode](/en/ask/composer/)
- [While Kumi is running: interject, queue, stop, regenerate, branch](/en/ask/running/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
