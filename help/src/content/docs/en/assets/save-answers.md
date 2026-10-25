---
title: Save answers, cards and pages as assets
description: "Save a good answer, a card or a page Kumi made in a conversation to the Library: name it, put it in a folder, or update an existing asset with a new version. Afterwards you can find it, share it and have Kumi reference it."
type: how-to
audience: human
assets: [file, conversation]
capabilities: [L02]
philosophy: [everything-is-an-asset, assets-as-context]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Saving something as an asset means keeping, on its own, the part of a conversation worth using again and again: a review conclusion, a ROAS ranking table, a weekly report page Kumi made. Once saved, it appears in the Library with a name and its source conversation, and it can be shared. Next time you say "Use the format of @Last week's ad review to write this week's," Kumi can read it directly. For example, after asking "Which campaigns had the lowest ROAS last week, and why?", Zhou decides the conclusion will be needed again at next week's meeting and clicks **Save to Library** under the answer. The notice says "Saved to "Weekly reports" in Library," and the button changes to "Saved."

An answer left only in the chat history has to be asked and explained again from scratch next time. Saved as an asset, it becomes one of the team's past conclusions, can be combined into scenarios such as weekly reports and dashboards, and becomes context for Kumi's next answer (see [Everything is an asset](/en/philosophy/everything-is-an-asset/) and [Assets are context](/en/philosophy/assets-as-context/)). Following the steps in this article, you'll end up with an asset that can be found, shared and referenced by Kumi; when the same output changes, you can save it as a new version instead of piling up more copies.

:::note[Before you start]
- **Who can save**: Owners, Editors and Members. Viewers can't save.
- **Where it's saved**: answers and cards are saved by default to the folder you last moved something into in the Library (remembered in this device's browser), or to the top level if there isn't one. Pages Kumi made, saved through the "Save to Library" dialog, always go to the top level.
- **Who can see it**: assets saved at the top level are visible only to you by default; ones saved into a folder follow the folder's sharing. To show colleagues, share it; see [Sharing and permissions](/en/assets/share-permissions/).
:::

## The fastest way: just ask Kumi

> Turn this review into a one-page report and save it.

> Save that conclusion to the Library, and call it "Ad review, October week 3."

> Update the "Weekly ad report" page with this data.

Kumi organizes the content and saves it to the Library; the steps say "Save "Ad review, October week 3" to Library," and the answer gives a link to open it.

## What's worth saving, and as what

| What you have | Save it as | Why |
|---|---|---|
| A conclusion ("Last week's ROAS drop was mainly down to 3 retargeting campaigns") | Save an answer (message) | Quote it directly at the next meeting or in the weekly report |
| A ranking table or a trend chart | Save a card (message) | The card's numbers and source are kept together |
| A review you do every week | Have Kumi make it a page, then "Update" the same one every week | One asset, several versions, same link |
| A review that should come out automatically every week | Create an automation, with results saved to the Library automatically | No need to ask by hand every week; see [Automations](/en/today/automations/) |
| A method for writing the weekly report | Save it as a skill | Kumi follows it from then on; see [Skills](/en/skills/what-are-skills/) |
| A definition such as "how ROAS is calculated" | Write it into the ontology | Everyone and every conversation calculates it the same way; see [Define a metric](/en/ontology/define-metric/) |

A counterexample: copying a paragraph from an answer into another document. What you keep is just text, with no source conversation and no source for the numbers, and Kumi can't find it next time.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Making content | Writes conclusions, shows cards, makes pages | Decide what's worth keeping |
| Saving | Saves it itself when you say "save it"; files it generates and saves in the execution environment go into the Library automatically; pages previewed in a conversation need you to click **Save to Library** | Click **Save to Library**, or name it in the dialog |
| Filing | Records the source conversation; the asset's header says "From conversation ↗" | Put it in a suitable folder |
| Reusing | Later finds and reads it based on what you mean | Specify it with **@**, or share it with colleagues |

## Save an answer

1. In the action row under the answer, click **Save to Library**.
2. It's saved immediately, with nothing to fill in. The notice says "Saved to Library" or "Saved to "Weekly reports" in Library," with the asset's name on the second line; click **View** to open it.
3. The button changes to **Saved**; hovering shows "Open in Library," and clicking it again opens that copy rather than saving a second one.

A saved answer is a "Message" type asset in the Library; the second line in the list reads "Message · from {name of the agent that answered}."

## Save a card

1. Click **⋯ (Card actions) → Save to Library** at the top right of the card; if the card has a button such as "Save," you can click that directly.
2. Give it a name (the card title by default). Click **Save**.
3. Afterwards, that menu item becomes **Open saved card**, and the button says "Saved to Library."

A saved card is also a "Message" type; the asset detail page shows it with the same card styles, with its numbers and source intact.

## Save a page Kumi made, or update it as a new version

When Kumi makes an HTML page in a conversation (a report, a landing page draft), a preview opens to the right of or above the conversation, with **Save to Library** next to it:

1. Click **Save to Library** to open the "Save to Library" dialog: "Keep this output — you can find it later in the Library."
2. If a page has already been saved from this conversation, first choose "Save as":

   | Option | What it means | Can you undo it? |
   |---|---|---|
   | New asset | Saves it as a new asset | It can be deleted and restored from Trash within 30 days |
   | Update "Weekly ad report" | Saves it as a new version of that asset; the old versions are kept | Old versions can be viewed under versions on the asset detail page |

3. Fill in **Name** (required, up to 80 characters, the page title by default) and **Description** (optional, up to 500 characters: "Describe it in a sentence so it's easy to find later.").
4. Click **Save**. The notice says "Saved to Library" or "Saved as a new version."

## What each option means

| Option | Where | Default | What changes |
|---|---|---|---|
| Name | The save dialog for cards and pages | The card title / page title | The name shown in the Library, and what search matches |
| Description | The page save dialog; **Edit description** on the asset detail page | Empty | Search also matches the description; changing it on the detail page saves a new version |
| Save location | Automatic | Answers and cards: the folder you last moved something into; pages: the top level | To change it, use **Move to…** in the Library |
| Save as | The page save dialog (when a page has already been saved from the conversation) | New asset | Choosing "Update" saves it as a new version of an existing asset |

## What you'll see when it's done

- A new asset in the Library, owned by you; the Sharing column says "Private" if saved at the top level, or "Follows folder" if saved into a folder.
- The asset detail page header shows the version ("v1") and "Updated …," plus "From conversation ↗."
- The button in the conversation changes to "Saved" or "Open saved card."

## Common situations and limits

- **Last time's folder is gone**: if the folder you last moved something into has been deleted or you no longer have access, it's saved to the top level instead and that default folder is forgotten.
- **Page name too long**: names taken from the page title are cut off beyond 80 characters; you can change it in the dialog.
- **One copy per answer**: clicking an answer that's already been saved opens that copy rather than saving it again.
- **Saved, but the list didn't refresh**: the notice says "Saved, but the list couldn't refresh. Reload the page before continuing." Just reload the page; the asset is already saved.
- **Viewers**: don't see **Save to Library**. To keep something, ask the conversation's Owner to save it, or ask them to give you edit permission.

## If something goes wrong

If colleagues can't see what you saved, or you can't find an asset you saved, see [Can't see, can't edit, invite link not working, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [The Library: find, organize, preview, restore](/en/assets/library/)
- [Sharing and permissions](/en/assets/share-permissions/)
- [Interactive cards](/en/ask/cards/)
- [Scenario: the weekly review](/en/scenarios/weekly-review/)
