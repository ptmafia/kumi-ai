---
title: "What is a plan: think it through before you build the page"
description: A plan is the proposal you confirm step by step before building a landing page — Messaging, Outline and Wireframe. Kumi researches and drafts candidates, you compare and adopt, only what you adopt becomes final, and after the page is made the plan stays on as its background.
type: concept
audience: both
assets: [app, ontology]
capabilities: [P12]
philosophy: [you-decide, assets-as-context, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

A plan is the proposal you settle before building a landing page: who the page is for, what it says and why they'll believe it (**Messaging**), in what order it says it (**Outline**), and roughly what each section looks like with its final copy (**Wireframe**). Take a "CICA Repair Serum Singles' Day coupon page": the plan first pins down the reader — "a 28-year-old office worker whose skin flares up when seasons change and who found three serums stinging" — and the core value proposition, "a repair serum you can use every day, even when your skin is sensitive". Then it lays out seven sections (first view, empathy, ingredient evidence, customer voices, offer, FAQ, call to action) and draws a wireframe with final copy for each. When you **Make a page**, the landing page editor builds the whole page from the wireframe in one go.

The idea comes from how landing pages are made in Japan (企画: 訴求設計 → 構成 → ワイヤーフレーム) — the part you confirm with the client item by item before visual design starts. Many teams jump straight into a template and end up rewriting copy a dozen times, still arguing about "ingredients first or the offer first", because nobody settled who, what and why up front. A plan pulls that step out on its own. Kumi researches online and reads your ontology and assets, then drafts candidates; you make only the calls it can't — does this persona look like your customer, which copy to use, which to avoid (see [You only handle the checkpoints](/en/philosophy/you-decide/)). Once settled, it isn't thrown away: the landing page's AI conversation and publish page both read it, so it becomes the background for "why this page is built this way" (see [Assets are context](/en/philosophy/assets-as-context/)).

## What it's made of

| Part | What's inside | When you can move on |
|---|---|---|
| **Messaging** | 01 **Brief**: personas (five fields: the job to be done, push, pull, worries, habits), product, competitors (direct and indirect columns plus the category norm), traffic channels, data insights (only when there is measured data), conversion goal. 02 **Strategy**: appeal axes, reasons to choose. 03 **Value proposition**: batches of copy in three zones — **Use / Candidate / Avoid** — with one starred as core | At least 1 persona adopted |
| **Outline** | Core value proposition, why it works, audience analysis, and a list of sections. Each section has a role (first view, empathy, authority, customer voices, offer, call to action… 14 in all), 4 key points and final copy (eyebrow, headline, claim, body, button, note under the button). Plus generation settings (playbook, page preferences) | At least 3 sections |
| **Wireframe** | A low-fidelity layout for each section (black, white and gray; image slots describe the picture they need), matching the outline word for word; viewable on PC and mobile | At least 3 sections, each drawn |
| **Revisions** | Every AI adoption and every manual edit is a revision you can undo or restore to | — |
| **Pages made from it** | The landing pages made from this plan, and which version of the plan they were made from | — |

The **Progress** column on the list shows **Messaging / Outline / Wireframe / Completed**. A plan that has made a page is "Completed", but it isn't locked — you can keep editing it and make more pages.

## The core rule: AI drafts candidates, you adopt them

Everything Kumi writes — the first Messaging draft when you create the plan, an outline you asked it to change in the conversation, a regenerated wireframe — first shows up in the plan as **AI proposal · pending**. It never overwrites what you've already settled:

- **Messaging** is compared card by card: cards the proposal touches switch to the proposed version, marked added / changed / removed, and changed cards have **Show current**.
- **Outline** opens a diff review: added, changed and removed sections and order changes are listed one by one; checked = accept.
- **Wireframe** is compared section by section: changed sections show the proposed version, with **Show current**.

You can **Adopt all**, check some and adopt only those, or **Discard**. Adopting is one revision, and the toast offers **Withdraw** (⌘Z works too). If you change the same step elsewhere while reviewing, the proposal is voided ("This proposal is no longer valid") and you get **Regenerate** or **Discard** — an old proposal never overwrites your edits. Editing text on a card or dragging sections yourself writes straight into the final version; there's nothing to adopt.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Researches online first (competitors, category norms, how readers talk) and cites full URLs | Pick a starting point, fill a few blanks (product, audience, source, goal), attach the ad screenshot or earlier notes |
| Reads the ontology objects, context records and assets you picked, and treats them as the highest-priority facts | Check whether the persona looks like your customer; fix it or ask Kumi to |
| Writes personas, cards, appeal axes, reasons to choose and 20 copy lines; fills gaps for up to two rounds and marks what's still missing | Use, avoid, star the core copy |
| Builds the outline from Messaging with final copy; draws the wireframe from the outline | Reorder, delete sections, rename; set page preferences |
| Checks sources: labels each sentence as from your materials, web research, an earlier step, or inference | Fix inferred numbers or add materials |
| Reads the page as your persona (simulated user) and says where they'd leave | Decide whether to change it |
| Makes the page: builds it from the wireframe in one go, applies design guidelines, then runs a design pass | Review in the landing page editor and publish |

## Start with a sentence

Go to **Workspace → Built into Kumi → Plans** and click **New plan**, or use **+ → Create → New plan** in the home composer. You can also just say it in a conversation:

> Let's do a plan first: CICA Repair Serum Singles' Day coupon page, for sensitive skin that flares up when seasons change, traffic from social and Meta ads.

> I've uploaded a screenshot of our live ad — make a plan for a page that delivers on it.

> Turn these old LP notes into a plan and fill in what's missing.

> LP の企画を作って：30 代の敏感肌向け、Instagram 広告から流入。

You choose the output language when creating the plan (**Output language**); it doesn't change within a request, and product and brand names stay as written.

## How it fits your scenarios

A plan is the first half of scenarios like [Launching with context](/en/scenarios/launch-with-context/): the featured products, audience segments and live campaigns in your ontology are its inputs, and once the page is live its opens, clicks and submissions flow back into the ontology — so the next plan can cite "the last coupon page's submit rate" as evidence.

## How it helps Kumi understand you next time

- **Save to ontology**: persona, competitor, channel, goal and data cards in the Brief have **Save to ontology**. Once saved to the ontology's "Market & audience insights" context records, other plans and other agents can use them.
- **It stays on after handoff**: the landing page remembers which plan it came from. That page's AI conversation automatically reads the plan's brief (personas, product, channels, goal, core value proposition), so when you say "rework the first view" it knows who it's talking to. The publish page has a **Plan information** card.
- **Team playbooks**: the outline can follow one of 16 industry presets, or a playbook your team keeps as an ontology context record.

## Easy to confuse

- **A plan isn't a landing page**: plans aren't published and have no address; they produce a confirmed proposal. What goes live is the landing page you make from it.
- **A plan isn't a project plan or a subscription**: it has nothing to do with schedules or task assignments, nor with your billing **Plan**. The list is called Plans in English and 企画 in Japanese.
- **A plan isn't "build a page from a sentence"**: when you need a page fast, [build one from a sentence](/en/apps/landing-pages/) directly. Plans suit times when you need to agree on the message first, show your boss or client, or make several versions of a page.
- **Counter-example**: treating a plan as "have AI write all the copy and use it as is". A proposal that isn't adopted never enters the final version, the outline and wireframe can't build on it, and making a page only uses the adopted wireframe.

## Where you'll see it

- **Workspace → Built into Kumi → Plans**: the list (name, progress, owner, updated), with **Open / Make a copy / Share… / Move to Trash** under **⋯** at the end of each row.
- The Library: a plan is an asset you can put in folders, share and move to Trash.
- The "From the plan "X"" line at the top of the landing page editor, and the **Plan information** card on the publish page.
- Searching ⌘K for "plan", "messaging", "outline" or "wireframe" finds the list.

## Permissions and plans

- Creating, editing, adopting and making pages needs **Editor** or above, plus edit access to the plan. People with view access see "You can only view this plan" and have no AI panel.
- The workspace needs the Plans module turned on (the built-in modules under **Workspace settings → Kumi assistant**).
- AI research, drafting and the one-off tools (copy batches, rewrites, source checks, simulated user) use the model your workspace set for Kumi and count toward usage and credits per call. Without a usable model, the task fails with the reason and **Set up a model**.

## Next steps

- [Create a plan and adopt the Messaging](/en/apps/plans/)
- [Outline, wireframe and ask the simulated user](/en/apps/plan-outline-wireframe/)
- [Turn a plan into a landing page](/en/apps/plan-to-page/)
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
