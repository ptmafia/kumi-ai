---
title: "The input box: \"+\", @, /, thinking level and approval mode"
description: In the input box you can upload attachments, reference assets, use skills and templates, ask another agent to answer, have Kumi build an ontology or app, and adjust this message's thinking level, this conversation's approval mode and the send key.
type: how-to
audience: human
assets: [conversation, skill]
capabilities: [C08, C09, S04]
philosophy: [say-it, assets-as-context]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

The input box is the one way you talk to Kumi: whether you're asking for numbers, building an app, connecting data or using a method, it all starts with a sentence here. The **+** at the bottom left gathers everything you can bring into that sentence: uploading attachments, referencing assets from the Library, connecting data, using skills or templates, asking another agent to answer, and, under "Create," New ontology, New app and so on. The settings button next to it controls how deeply this message is thought through, whether write actions in this conversation ask you first, and which key sends. For example, Zhou, who runs paid media, wants to write this week's review in last week's format. Zhou types "Use the format of @Last week's ad review to write this week's," then picks a "Weekly report method" skill from **+**, and that one message spells out the format, the method and the requirements.

It's designed this way because Kumi's principle is "say it, and Kumi makes it" (see [Say it, and Kumi makes it](/en/philosophy/say-it/)): you don't have to configure capabilities on another page first or choose a bot first. You point out what you want used explicitly in the sentence; when you don't, Kumi decides what to use based on what you mean. The assets you reference and the skills you choose are Kumi's context for this turn, so answers fit your team's way of working more closely (see [Assets are context](/en/philosophy/assets-as-context/)). After reading this, you'll be able to use every entry point in the input box and know what happens when you change each setting.

:::note[Before you start]
- **Who can use it**: Owners, Editors and Members can send messages, upload attachments, reference assets and use skills. For Viewers the input box is read-only and says "You're a viewer and can't send messages."
- **Builds under "Create"**: New ontology, New app, New skill and New agent are only for Owners and Editors; Connect MCP is only for the workspace Owner. Items you don't have permission for don't appear in the menu.
- **Plans**: the input box itself isn't limited by plan; plan limits for capabilities such as building apps or writing back to ad platforms are listed on the relevant pages.
:::

## The fastest way: just say it

Most of the time you don't need to choose anything. Just say what you want, and Kumi decides which assets to read, which skill to use and whether to start a build:

> What was Meta's ROAS last week?

> Use the format of @Last week's ad review to write this week's.

> Make me a dashboard listing the campaigns I own and their daily spend.

> Split the members in this spreadsheet into three tiers by spend. (with the spreadsheet dragged into the input box)

The third sentence has Kumi start a "New app" build, and the header shows "Building app"; the spreadsheet in the fourth is sent with the message as an attachment.

## What Kumi does, what you do

| What you do in the input box | What Kumi does next |
|---|---|
| Write a sentence | Works out what you mean, pulls data and shows cards, or starts the matching build |
| Reference an asset with **@** | Reads its content, usable this turn and the next few |
| Choose a skill with **/** | Completes this message using that method, with what you wrote as additional requirements |
| Choose a template with **/** | Sends the template's content as the message; ones with parameters ask you to fill them in first |
| Choose an item under "Create" | Starts that kind of build once sent, and asks you step by step |
| Change the thinking level | Applies only to this message and resets to the default once sent |
| Change the approval mode | From the next action, confirms in the new way in this conversation |

## What's in the "+" menu

Click **+** at the bottom left of the input box. The first level is:

1. **Upload attachments** ("or paste / drag in" on the right): uploading starts as soon as you pick files, with progress shown above the input box. Up to 8 attachments per message; see [Upload attachments and spreadsheets](/en/ask/attachments/).
2. **Reference an asset** (shortcut **@**): opens the asset picker.
3. **Connect data**: once selected, a "Connect data" tag appears above the input box, and after you send the message Kumi starts a connect-data build (Owners and Editors only).
4. **Use a skill** (shortcut **/**): opens the skill list.
5. **Insert a template** (shortcut **/**): opens the template list; only appears when the current answerer has templates.
6. **Ask another agent** (shortcut **@**): has a published agent answer this message.
7. **Create ›**: switches in place to the "Have Kumi build" group: **New ontology**, **New app**, **New skill**, **New agent**, **Connect MCP**.

Once you choose "Connect data" or an item under "Create," a matching tag appears above the input box (for example "New ontology"). Hovering shows "After you send this, Kumi switches to "New ontology" and walks you through it," and the input box hint changes to "Tell Kumi what you want to analyze — it will walk you through it." Click the same item again or the **×** on the tag to cancel. Not choosing is fine too: say "Build me an ontology for ad reviews," and Kumi starts the build just the same.

## Reference assets with @

1. Type **@** in the input box, or click **+ → Reference an asset**.
2. Find the asset in the list: "Recently used" is at the top; type a name to search ("Search assets: pages, files, messages, folders"); press **→** to enter a folder, and **Esc** to close.
3. Press **Enter** or click, and the asset becomes a tag above the input box. You can reference several in a row.
4. Send the message. Kumi reads the content of these assets, and the steps show "Read "Last week's ad review"."

A few things to know:

- Above the input box there's a reminder: "Referenced content is added to this conversation. Anyone who can see the conversation can see it too." Think about what you've referenced before sharing a conversation.
- Referenced assets go into "Referenced in this conversation" and can be read in later turns too. **Referenced in this conversation (N)** in the header lets you view and remove them; once removed, later turns can no longer read them, while content already written into the conversation stays.
- You can only reference assets you have permission to view. If an asset has been deleted or unshared by the time you send, its tag turns red.
- You don't have to @: Kumi searches the assets you have permission to view based on what you mean, and the steps show "Search assets for "review": 3 results." The workspace Owner can turn off "Read workspace assets" under **Workspace settings → Kumi assistant → Permissions & execution**; when off, Kumi only reads what you @.

## Choose skills or templates with /

1. Type **/** at the start of the input box, or click **+ → Use a skill** / **Insert a template**.
2. Search in "Available skills and templates" ("Search skills or templates") and press **Enter** to use one.
3. The chosen skill or template becomes a tag above the input box, for example "/Weekly report method."
4. Skills: write additional requirements after it (the hint reads "Additional instructions (optional), press Enter to run the skill"), then press Enter to send. Templates: ones without parameters are sent with Enter; ones with parameters open a form; fill it in and click **Done**, or follow the hint "Enter arguments in order, or click "Fill in arguments" on the tag."
5. With no text after the tag, press Backspace, or click **×** on the tag, to cancel the selection.

You can choose only one skill or template at a time; a new choice replaces the old one. Skills and templates can only be used while Kumi isn't running. Skills not bound to the current answerer can also be used temporarily; the tag says "Just this once," and it applies only to this message. For how to write and bind skills, see [Use skills in a conversation](/en/skills/use-skills/).

## Ask another agent to answer this message

1. Click **+ → Ask another agent**, or type **@** and choose from the "Hand off to an agent" group at the top.
2. The mentioned agent appears at the start of the input box, with "This message goes to Ad analysis" on a line above.
3. Once sent, this message is answered by that agent, with a "Mentioned" tag after its name on the answer; after that, answering goes back to Kumi automatically.

With the cursor at the start, press Backspace or click **×** to switch back to Kumi. The thinking level and approval mode follow the mentioned agent's own settings. The conversation's answerer itself can't be changed; the header always says "with Kumi."

## Settings for this message

The settings button at the bottom of the input box (slider icon) opens three rows, with the current value on the right:

| Setting | Options | Default | What changes | Scope |
|---|---|---|---|---|
| Thinking level | Use the default ({current default level}), Off, Minimal, Low, Medium, High, Extra high, Max | "Use the default (…)," where the brackets show the answerer's default level; Kumi's default is set under "Kumi assistant → Permissions & execution" | "Higher means longer thinking, slower answers, and higher cost." When changed, the button says "Thinking: High" | This message only; resets after sending |
| Approval mode | Always ask / Ask for important actions / Auto-run | Follows the default the workspace Owner set under "Kumi assistant → Permissions & execution" | See the table below; takes effect from the next action, with the note "Approval mode changed to "…"; it applies from the next action" | This conversation |
| Send key | Enter to send · Shift+Enter for a new line / ⌘+Enter to send · Enter for a new line (Ctrl on Windows) | Enter to send | Choose the second when writing long text, so Enter only adds a new line | All input boxes on this device |

The thinking level only appears when the current model supports thinking.

What the three approval modes mean:

| Approval mode | What happens | Good for |
|---|---|---|
| Always ask | Every action that needs confirmation asks you first, code execution included | The default; everyday Q&A and changing ads |
| Ask for important actions | Running code and changing files in the isolated execution environment happen directly; writing to external systems and anything that gets sent still asks you first | Building apps and processing files without clicking at every step |
| Auto-run | Doesn't stop to ask you; most actions run directly (including writing to external systems), and every step is recorded in the audit log. Always-confirmed actions still ask; see the list below | Running a whole task while you're away |

- Before switching to **Auto-run**, a dialog pops up, "Switch to auto-run?", stating "In this conversation, every action runs directly, including writing to external systems and sending messages, without asking you first. Each step is logged. You can switch back anytime." It only takes effect once you click **Switch to auto-run**. After that, the settings button turns to a warning color with "Writes run without asking you first" next to it.
- The most permissive level you can choose in Kumi conversations is decided by the workspace Owner. Looser levels aren't listed, and the bottom of the menu says "Looser modes are unlocked by the workspace owner in Kumi assistant → Permissions & execution." By default only "Always ask" is available.
- In conversations with an agent, only people who can edit that agent can change the approval mode; everyone else sees it read-only ("Approval mode · this conversation (only people who can edit this agent can change it)").
- In conversations with an agent, if the current agent can't run code, only "Always ask" and "Auto-run" are listed.
- **Confirmations even "Auto-run" can't skip**: the following always show a confirmation card, and the card has no "Run automatically from now on": changing ad platform settings through an integration (pausing, resuming, changing budgets), creating or changing automated rules, creating or changing automations, publishing the ontology, changing the layout, changing team memory, a skill script getting environment variables for the first time, importing data that contains personal information, connecting external signals, system-level installs in the execution environment, and actions marked in the ontology as always requiring confirmation.
- **Conversations fixed to "Always ask"**: conversations created by automated rules and those started by external AI clients through Kumi's MCP service have their approval mode fixed to Always ask, and it can't be loosened.
- "Auto-run" and "Run automatically from now on" on a confirmation card are two different things: the former applies to the whole conversation; the latter only to the kind of action you ticked. Ticking it in a Kumi conversation applies only to your own conversations, and it only appears when the workspace Owner has "Allow members to set actions to run automatically" turned on. Ticking it in a conversation with an agent writes it into that agent's settings, applies to everyone who uses that agent, and only people who can edit the agent can tick it. Always-confirmed actions such as changing team memory don't offer this option. See [Confirmation cards](/en/ask/confirm-cards/).

## What you'll see when it's done

- After sending, your message shows its attachments, referenced assets and skill tags above it; "Thinking…" appears after the answer's byline, followed by a work card.
- When a skill is used, the steps show its name directly (for example "Weekly report method"); when a referenced asset is read, they show "Read "name"."
- When a build starts, the header shows progress such as "Building ontology · Step 1 of 5" or "Building app," with **Finish building** on the right.

## Common situations and limits

- **Message too long**: a message can be up to 30,000 characters, and an interjection during a run up to 4,000. Beyond that the send button is unavailable, and the bottom bar says "Messages can be up to 30000 characters (currently 31200)."
- **Can't send until attachments finish**: the bottom bar says "Uploading attachments — you can send once they're done"; if an attachment fails, it says "Some attachments couldn't upload. Retry or remove them."
- **Built-in skills that aren't turned on**: if you type a skill the current answerer hasn't turned on, such as "/New app," the reason it can't be used appears below the input box; people who can change it see **Turn on** or **Open settings** next to it.
- **Pasting tables**: when copying from spreadsheet software or a web page, the clipboard has both text and a screenshot, and Kumi pastes the text; only images or files alone become attachments.
- **Bring back the last message**: with the input box empty, press **↑** to bring back your last message (along with any agent it mentioned).
- **Archived conversations**: the input box is replaced by "This conversation is archived." and **Unarchive to continue**.

## If something goes wrong

For issues with approval mode, interjecting and queueing, see [Confirmation cards expired, runs stuck, result unknown, queueing](/en/troubleshoot/confirm-runs/); if a skill can't be used, see [App and skill problems](/en/troubleshoot/apps-skills/).

## Related articles

- [Conversations: a conversation is an asset too](/en/ask/conversations/)
- [Upload attachments and spreadsheets: exact references and personal data masking](/en/ask/attachments/)
- [Use skills in a conversation](/en/skills/use-skills/)
- [Kumi assistant settings](/en/team/kumi-settings/)
