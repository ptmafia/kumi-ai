---
title: "Learn this: teach Kumi a discussion or document"
description: Hand Kumi your review-meeting notes or strategy doc and say "learn this". Confirm one before-and-after card, and from then on answers and actions follow it — with the source shown, and every item can be undone.
type: how-to
audience: both
assets: [memory, ontology, file]
capabilities: [A07]
philosophy: [assets-as-context, one-gate]
roles: [owner, editor, member]
verified: 2026-10-26@feat-l-learn-this
---

After the review meeting, the team settled a few things: Meta goes up to 70% for the ten days of Singles' Day, promo ROAS is counted on your own orders, ad copy never says "lowest price", TikTok acquisition stops from 11/1, and three wool coats are the featured products. You used to repeat this at the weekly meeting and write a brief; now you hand the notes to Kumi and say "learn this". Kumi pulls out the points that differ from what it knows, shows a before-and-after card, and once you confirm, every answer and action follows the new version.

:::note[Before you start]
- **Who can do this**: owners, editors and members (team items a member learns need the owner's approval — see below). Viewers can't send messages.
- **What you need**: a discussion or a document. Kumi can read pasted text (chat logs, meeting notes), uploaded Word (.docx), text, Markdown and CSV files, pages and files in the library, and pages in a connected Notion or Google Docs.
- Background info (strategy, decision log, featured products) needs a shared ontology — that is, data connected at least once.
:::

## The fastest way: say it in a conversation

> Learn this — notes from yesterday's Singles' Day review meeting

Drop the notes into the composer or paste them, and say it. Kumi understands the meaning, so "remember this" or "follow this from now on" work too, in any language.

Not sure you can phrase it that way? Click **+** at the bottom left of the composer → **Learn this**. A blue **Learn this** tag appears above the composer, with the hint "Paste text, upload a doc, or name one". The difference from **Upload attachments**: an upload is used only in this conversation; Learn this makes Kumi follow it from now on.

## Steps

1. **Hand over the material**: paste it, upload it, or name the file in the library. For a Notion page, connect Notion in the conversation first; Kumi reads the page once connected.
2. **Review the card**: Kumi reads the original, checks the strategies, decisions and featured products already recorded, and lists only what differs (at most 8 items; items that already match show as "N more already match"). Each item shows:
   - **what it is**, with a category: New strategy, Decision, Featured, Watch out, New definition, Personal;
   - **where it goes**: Strategy & principles, Decision log, Featured this month, Team memory, Ontology definition, Your memory;
   - **Now → After**: when it replaces a record, "Now" is that record and the date it was saved; a new principle with an end date says it "temporarily replaces the current one for this period, then goes back";
   - **From now on**: how it will be used;
   - **Source**: the original wording and its paragraph. Kumi's quote must appear in the original, or no card is shown.
   Anything Kumi didn't understand is listed at the bottom and isn't saved.
3. **Choose**: everything is checked by default; uncheck what you don't want, and the main button changes to "Save these N". Keyboard: Tab to a checkbox, Space to toggle.
4. **Confirm**: click **Save these N**. To have Kumi split it differently, click **No, change it to…** and say how; to save nothing, click **No thanks**.
5. **See the result**: a result card lists each item, where it went and its status, with **View** and **Undo**. The original is saved to the library and can be opened.

On a phone the card stacks vertically: only the conflicting item and items that can't be saved are expanded; the rest collapse to one line — tap **Show** for details.

## Where each item goes

| Category | Goes to | Used for |
|---|---|---|
| New strategy | Background info "Strategy & principles" | Checked before any budget or targeting advice; conflicts are called out. A dated one stops applying after its end date |
| Decision | Background info "Decision log" | Answering "why did we do that?" |
| Featured | Background info "Featured this month" (one entry per product) | Today on the home page watches these products' stock |
| Watch out | Team memory | Avoided when writing copy and plans |
| New definition | Ontology definition, via an ontology change card | After the check and publishing, numbers use the new definition |
| Personal | Your personal memory | Affects only your own answers |

The first time a type of background info is written, Kumi creates it from the built-in template, and the card says "first time — this type is created too". Definitions are never changed directly: after you confirm, Kumi continues in the conversation with an ontology change card, checks it against benchmark questions, and it takes effect only after you publish. Until then the result card shows **Waiting for check and publish**; if no change card appears in the conversation, click **Ask Kumi to prepare the change card** on that row.

## Team items learned by a member

Members can't change the team's strategy, featured products, team memory or definitions directly. When a member uses Learn this, each item says who decides:

- **Team · goes to Nathan** (Nathan is the owner): in effect for the member right away as their own memory — when they ask, Kumi uses the new version and says it isn't decided yet — and sent to the owner to confirm. If the member's personal memory is off, it only goes to the owner.
- **Just for you · in effect now**: items only about the member.
- Definitions say **Goes to Nathan · the current definition applies until decided** and take effect for no one until then.

The owner opens **Waiting for you** in the sidebar and sees "Xiaolin wants the team to remember N things from …", with each item and anything it would replace listed in the recommendation. **Save N as recommended** writes the team version and removes the member's own copy; if there are definitions, Kumi opens a new conversation to prepare the ontology change card. **No thanks** keeps the member's copy, in effect only for them. The owner can undo a save later, and the item returns to the list.

## When it's used later

When an answer uses learned background info, a blue **Learned** tag appears in the **Used:** line above the answer. Open it to see where it went, which original it came from, when it was learned, and the quoted paragraph; with an original in the library you can **Open original**.

## Undo

- Each row of the result card has **Undo**: new entries are removed, a replaced entry goes back to how it was, team and personal memories are deleted.
- **Undo these N** undoes everything that can be undone, after a confirmation in place.
- If a replaced entry was changed by someone afterwards, it isn't overwritten automatically — you're asked to change it back on the ontology page.
- A definition already published is rolled back to the previous version on the ontology page.
- A team item the owner has already approved is undone by the owner, from the handled items in **Waiting for you**.

## FAQ

<details><summary>I pasted a web link and Kumi says it can't open it</summary>

Kumi can't read public web pages yet. Copy and paste the text instead; Notion and Google Docs can be read directly once connected.
</details>

<details><summary>Kumi can't read my PDF</summary>

Text in PDFs and images can't be read yet. Paste the text, or save it as Word (.docx) or a text file and upload that.
</details>

<details><summary>Kumi says "nothing new in this one"</summary>

Everything in the original matches what's already recorded, so there's no card; Kumi tells you which items matched.
</details>

<details><summary>I said "learn this" but no card appeared</summary>

Learn this needs material: paste it, upload it, or name the file in the library. If you only say "learn this", Kumi asks you for the material.
</details>

## Related articles

- [Memory and team instructions](/en/memory/memory/)
- [Background info and external signals](/en/ontology/context-signals/)
- [Confirmation cards](/en/ask/confirm-cards/)
- [Assets are context: Kumi gets to know you](/en/philosophy/assets-as-context/)
